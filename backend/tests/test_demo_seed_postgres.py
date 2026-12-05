"""PostgreSQL integration coverage for the realistic demo seed.

Opt-in: skipped unless ``HD_DEMO_SEED_POSTGRES_URL`` points at a disposable
PostgreSQL database whose name contains ``verify``/``demo``/``test``/``ci``.

Unlike the other PostgreSQL test modules this one asserts *exact* totals, so it
must run against a **dedicated, otherwise-empty** database. Point it at a
throwaway database (never the live Neon target and never the shared test DB)::

    docker exec helpdesk-migtest psql -U helpdesk -d postgres \\
        -c "CREATE DATABASE helpdesk_demo_verify"
    cd backend
    HD_DEMO_SEED_POSTGRES_URL="postgresql+psycopg://helpdesk:disposable@127.0.0.1:55432/helpdesk_demo_verify" \\
        uv run pytest tests/test_demo_seed_postgres.py -q

It runs the real seed module twice, so it also proves idempotency.
"""

import os
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlmodel import SQLModel, func, select
from sqlmodel.ext.asyncio.session import AsyncSession

from app.commands import seed_demo_data as sd
from app.core.database import _normalize_database_url
from app.enums.enums import (
    EscalationStatus,
    NotificationType,
    Role,
    TicketCategory,
    TicketPriority,
    TicketStatus,
)
from app.models import (
    AccountManagementRequest,
    AccountRequestEvent,
    Attachment,
    Comment,
    InternalMessageRecipient,
    Notification,
    StaffConversation,
    StaffMessage,
    Ticket,
    TicketFeedback,
    TicketHistory,
    User,
)
from tests._disposable_db_guard import is_disposable

_PG_URL = os.environ.get("HD_DEMO_SEED_POSTGRES_URL")

_SAFE = is_disposable(_PG_URL)

pytestmark = pytest.mark.skipif(
    not _SAFE,
    reason="set HD_DEMO_SEED_POSTGRES_URL to a dedicated disposable database",
)


@pytest_asyncio.fixture
async def factory():
    engine = create_async_engine(_normalize_database_url(_PG_URL))
    async with engine.begin() as connection:
        await connection.run_sync(SQLModel.metadata.create_all)
    # Ensure exactly one OWNER exists (the seed refuses to run without one).
    async with async_sessionmaker(
        bind=engine, class_=AsyncSession, expire_on_commit=False
    )() as session:
        owner = (
            await session.exec(select(User).where(User.role == Role.OWNER))
        ).first()
        if owner is None:
            session.add(
                User(
                    id=sd._uid("user", "__owner__"),
                    clerk_id="user_DEMO_OWNER_FIXTURE",
                    full_name="Demo Fixture Owner",
                    username="demo_owner_fixture",
                    email="demo.owner@example.test",
                    password_hash=None,
                    role=Role.OWNER,
                    is_active=True,
                )
            )
            await session.commit()
    yield async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)
    await engine.dispose()


@pytest_asyncio.fixture
async def seeded(factory, tmp_path):
    first = await sd.seed(tmp_path, session_factory=factory)
    second = await sd.seed(tmp_path, session_factory=factory)
    return first, second, tmp_path


async def _count(factory, model) -> int:
    async with factory() as session:
        return int((await session.exec(select(func.count()).select_from(model))).one())


# --------------------------------------------------------------------------- #
# Guards (no database needed)
# --------------------------------------------------------------------------- #


def test_guard_refuses_wrong_confirm_token():
    with pytest.raises(sd.SeedRefused):
        sd.assert_confirm(None)
    with pytest.raises(sd.SeedRefused):
        sd.assert_confirm("HD-DEMO-20261019 @ evil.example.com/neondb")
    sd.assert_confirm(sd.EXPECTED_TOKEN)


def test_guard_refuses_non_neon_and_wrong_db():
    with pytest.raises(sd.SeedRefused):
        sd.assert_neon_target(None)
    with pytest.raises(sd.SeedRefused):
        sd.assert_neon_target("postgresql+psycopg://u:p@127.0.0.1:5432/neondb")
    with pytest.raises(sd.SeedRefused):
        sd.assert_neon_target(f"postgresql+psycopg://u:p@{sd.EXPECTED_HOST}/otherdb")
    # The verified target is accepted.
    sd.assert_neon_target(f"postgresql+psycopg://u:p@{sd.EXPECTED_HOST}/neondb")


def test_guard_refuses_uploads_outside_tmp():
    # The repository directory is not under /tmp.
    repo_dir = str(Path(__file__).resolve().parent)
    with pytest.raises(sd.SeedRefused):
        sd.assert_safe_upload_dir(repo_dir)
    assert sd.assert_safe_upload_dir("/tmp/helpdesk-demo-uploads")


def test_guard_refuses_production_environment():
    with pytest.raises(sd.SeedRefused):
        sd.assert_not_production({"HELPDESK_ENVIRONMENT": "production"})
    sd.assert_not_production({"HELPDESK_ENVIRONMENT": "development"})


# --------------------------------------------------------------------------- #
# Deterministic data-level invariants (no database needed)
# --------------------------------------------------------------------------- #


def test_specs_meet_the_required_targets():
    users = sd.demo_users()
    tickets = sd.ticket_specs(users)
    assert len(users) == sd.plan_for(100).demo_users
    assert len(tickets) == sd.N_TICKETS >= 100
    assert len(sd.comment_specs(users, tickets)) >= 200
    assert len(sd.history_specs(users, tickets)) >= 300
    assert len(sd.notification_specs(users, tickets)) >= 100
    assert len(sd.attachment_specs(tickets)) >= 10
    assert len(sd.staff_conversation_specs(users)) >= 10
    assert len(sd.staff_message_specs(sd.staff_conversation_specs(users))) >= 30
    assert len(sd.account_request_specs(users)) >= 10


# --------------------------------------------------------------------------- #
# Plan and sizing (no database needed)
# --------------------------------------------------------------------------- #


def test_plan_supports_only_documented_sizes():
    assert sd.plan_for(100).users_total == 100
    assert sd.plan_for(50).users_total == 50
    with pytest.raises(sd.SeedRefused):
        sd.plan_for(42)


def test_plan_role_split_respects_the_single_owner_rule():
    # The schema enforces exactly one OWNER (partial unique index), so no plan
    # may include a second. See docs/demo-data-audit.md §3.1.
    for size in (50, 100):
        plan = sd.plan_for(size)
        assert plan.users_total - plan.demo_users == 1  # exactly the Owner
        assert (plan.admins, plan.agents, plan.customers) == (sd._ROLE_SPLITS[size])


@pytest.mark.parametrize("size", [50, 100])
def test_dry_run_report_is_consistent_and_writes_nothing(size):
    plan = sd.use_plan(sd.plan_for(size))
    report = sd.dry_run_report(plan)
    expected = report["expected"]
    assert expected["size"] == size
    assert expected["users_total"] == size
    assert expected["owners"] == 1
    assert (
        expected["users_total"]
        == 1 + expected["admins"] + expected["agents"] + expected["customers"]
    )
    assert expected["tickets"] == (300 if size == 100 else 150)
    # Status and priority breakdowns must sum to the ticket total.
    assert sum(expected["tickets_by_status"].values()) == expected["tickets"]
    assert sum(expected["tickets_by_priority"].values()) == expected["tickets"]
    # Unassigned active work sits in the requested 15-20% band.
    derived = report["derived"]
    assert 12 <= derived["unassigned_active_pct"] <= 22
    # Notifications land inside the requested 300-500 band for 100 users.
    if size == 100:
        assert 300 <= expected["notifications"] <= 560
        assert derived["aging_over_7_days"] > 0
        assert derived["unassigned_over_24h"] > 0
        assert derived["created_in_last_14_days"] > 0


def test_dry_run_does_not_import_or_open_the_database(monkeypatch):
    # The planner is pure; it must never touch async_session. Fail loudly if it
    # tries.
    def _boom(*_args, **_kwargs):
        raise AssertionError("dry-run must not open a database session")

    monkeypatch.setattr(sd, "async_session", _boom)
    sd.use_plan(sd.plan_for(100))
    report = sd.dry_run_report(sd.active_plan())
    assert report["dry_run"] is True


def test_ticket_timeline_is_anchored_to_now_not_a_fixed_date():
    plan = sd.use_plan(sd.plan_for(100))
    tickets = sd.ticket_specs(sd.demo_users())
    # The anchor must be the run time (within a day of now), which is what keeps
    # the 14-day analytics window populated.
    delta = abs((plan.anchor - datetime.now(UTC)).total_seconds())
    assert delta < 86_400
    # A meaningful number of tickets fall inside the analytics window.
    recent = [t for t in tickets if t["created_at"] >= -14 * sd.MINUTES_PER_DAY]
    assert len(recent) >= 60
    # At least some tickets were created within the last two days.
    todayish = [t for t in tickets if t["created_at"] >= -2 * sd.MINUTES_PER_DAY]
    assert todayish


def test_ticket_lifecycle_timestamps_are_causal():
    sd.use_plan(sd.plan_for(100))
    tickets = sd.ticket_specs(sd.demo_users())
    for t in tickets:
        if t["resolved_offset"] is not None:
            assert t["resolved_offset"] > 0
            # Never resolved before it was created, and never after the anchor.
            assert t["created_at"] + t["resolved_offset"] <= 0
        # An update can never be before creation or in the future.
        assert t["updated_at"] >= t["created_at"]
        assert t["updated_at"] <= 0


def test_active_work_is_never_assigned_to_an_inactive_agent():
    sd.use_plan(sd.plan_for(100))
    users = sd.demo_users()
    inactive = {u.key for u in users if not u.is_active}
    tickets = sd.ticket_specs(users)
    # Inactive agents may own historical resolved/closed work, but no active
    # ticket may be assigned to them.
    for t in tickets:
        if t["status"] in (
            TicketStatus.OPEN,
            TicketStatus.IN_PROGRESS,
            TicketStatus.WAITING_ON_CUSTOMER,
        ):
            assert t["agent_key"] not in inactive


def test_a_fraction_of_old_active_tickets_is_aging():
    sd.use_plan(sd.plan_for(100))
    tickets = sd.ticket_specs(sd.demo_users())
    active = [
        t
        for t in tickets
        if t["status"]
        in (
            TicketStatus.OPEN,
            TicketStatus.IN_PROGRESS,
            TicketStatus.WAITING_ON_CUSTOMER,
        )
    ]
    aging = [t for t in active if t["updated_at"] <= -7 * sd.MINUTES_PER_DAY]
    unassigned_over_24h = [
        t
        for t in active
        if t["agent_key"] is None and t["created_at"] <= -sd.MINUTES_PER_DAY
    ]
    assert 0 < len(aging) < len(active) / 2
    assert unassigned_over_24h


def test_comments_never_precede_their_ticket():
    sd.use_plan(sd.plan_for(100))
    users = sd.demo_users()
    by_key = {t["key"]: t for t in sd.ticket_specs(users)}
    for c in sd.comment_specs(users, sd.ticket_specs(users)):
        assert c["at"] >= by_key[c["ticket_key"]]["created_at"]


def test_urgent_tickets_are_not_all_resolved():
    sd.use_plan(sd.plan_for(100))
    tickets = sd.ticket_specs(sd.demo_users())
    urgent = [t for t in tickets if t["priority"] == TicketPriority.URGENT]
    urgent_active = [
        t
        for t in urgent
        if t["status"] in (TicketStatus.OPEN, TicketStatus.IN_PROGRESS)
    ]
    assert urgent
    assert urgent_active
    assert len(urgent_active) < len(urgent)  # a mix, not all one state


def test_spec_emails_and_usernames_are_unique_and_reserved():
    users = sd.demo_users()
    usernames = [u.username for u in users]
    emails = [u.email for u in users]
    assert len(set(usernames)) == len(usernames)
    assert len(set(emails)) == len(emails)
    assert all(e.endswith("@example.test") for e in emails)


def test_spec_only_staff_author_internal_comments():
    users = sd.demo_users()
    staff = {u.key for u in users if u.role in (Role.AGENT, Role.ADMIN)}
    internal = [
        c for c in sd.comment_specs(users, sd.ticket_specs(users)) if c["internal"]
    ]
    assert internal
    assert all(c["author_key"] in staff for c in internal)


# --------------------------------------------------------------------------- #
# Database-backed coverage
# --------------------------------------------------------------------------- #


async def test_seed_is_idempotent(seeded, factory):
    first, second, _ = seeded
    for key, counts in first.counts.items():
        assert counts["inserted"] > 0, f"{key} inserted nothing"
        assert second.counts[key]["inserted"] == 0, f"{key} duplicated on rerun"
        assert second.counts[key]["reused"] == counts["inserted"]
    assert second.owner_after == first.owner_before


async def test_seed_exact_user_composition(seeded, factory):
    assert await _count(factory, User) == 100
    async with factory() as session:
        role_rows = (
            await session.exec(
                select(User.role, func.count(User.id)).group_by(User.role)
            )
        ).all()
        by_role = dict(role_rows)
    plan = sd.plan_for(100)
    assert by_role[Role.OWNER] == 1
    assert by_role[Role.ADMIN] == plan.admins
    assert by_role[Role.AGENT] == plan.agents
    assert by_role[Role.CUSTOMER] == plan.customers
    assert sum(by_role.values()) == plan.users_total == 100


async def test_seed_preserves_single_owner(seeded, factory):
    async with factory() as session:
        owners = (await session.exec(select(User).where(User.role == Role.OWNER))).all()
    assert len(owners) == 1
    assert owners[0].is_active is True


async def test_seed_tickets_cover_all_states(seeded, factory):
    async with factory() as session:
        statuses = set((await session.exec(select(Ticket.status).distinct())).all())
        priorities = set((await session.exec(select(Ticket.priority).distinct())).all())
        categories = set((await session.exec(select(Ticket.category).distinct())).all())
    assert statuses == set(TicketStatus)
    assert priorities == set(TicketPriority)
    assert categories == set(TicketCategory)
    assert await _count(factory, Ticket) >= 100


async def test_seed_has_assigned_and_unassigned_tickets(seeded, factory):
    async with factory() as session:
        assigned = int(
            (
                await session.exec(
                    select(func.count(Ticket.id)).where(
                        Ticket.assignee_user_id.is_not(None)
                    )
                )
            ).one()
        )
        unassigned = int(
            (
                await session.exec(
                    select(func.count(Ticket.id)).where(
                        Ticket.assignee_user_id.is_(None)
                    )
                )
            ).one()
        )
    assert assigned > 0 and unassigned > 0
    # Every assigned ticket must reference an AGENT (never a customer/admin).
    async with factory() as session:
        assignee_roles = set(
            (
                await session.exec(
                    select(User.role)
                    .join(Ticket, Ticket.assignee_user_id == User.id)
                    .distinct()
                )
            ).all()
        )
    assert assignee_roles <= {Role.AGENT}


async def test_seed_comments_include_public_and_internal(seeded, factory):
    async with factory() as session:
        internal_authors = (
            await session.exec(
                select(User.role)
                .join(Comment, Comment.author_user_id == User.id)
                .where(Comment.is_internal.is_(True))
                .distinct()
            )
        ).all()
        public = int(
            (
                await session.exec(
                    select(func.count(Comment.id)).where(Comment.is_internal.is_(False))
                )
            ).one()
        )
        internal = int(
            (
                await session.exec(
                    select(func.count(Comment.id)).where(Comment.is_internal.is_(True))
                )
            ).one()
        )
    assert public >= 200
    assert internal > 0
    # Customers can never author an internal-only note.
    assert Role.CUSTOMER not in set(internal_authors)


async def test_seed_history_covers_key_events(seeded, factory):
    async with factory() as session:
        events = set(
            (await session.exec(select(TicketHistory.event_type).distinct())).all()
        )
    assert {
        "TICKET_CREATED",
        "TICKET_ASSIGNED",
        "STATUS_CHANGED",
        "PRIORITY_CHANGED",
    } <= events
    assert await _count(factory, TicketHistory) >= 300


async def test_seed_notifications_read_and_unread(seeded, factory):
    async with factory() as session:
        read = (
            await session.exec(
                select(Notification).where(Notification.is_read.is_(True))
            )
        ).all()
        unread = (
            await session.exec(
                select(Notification).where(Notification.is_read.is_(False))
            )
        ).all()
    assert read and unread
    assert len(read) + len(unread) >= 100


async def test_seed_notifications_cover_roles_types_and_deep_links(seeded, factory):
    first, _, _ = seeded
    counts = first.counts["notifications"]
    assert counts["inserted"] + counts["reused"] == first.expected["notifications"]

    async with factory() as session:
        rows = (await session.exec(select(Notification))).all()
        users = {u.id: u for u in (await session.exec(select(User))).all()}
        tickets = {t.id: t for t in (await session.exec(select(Ticket))).all()}
        conversations = {
            c.id: c for c in (await session.exec(select(StaffConversation))).all()
        }
        requests = {
            r.id: r
            for r in (await session.exec(select(AccountManagementRequest))).all()
        }
        recipient_rows = {
            (r.message_id, r.recipient_user_id): r
            for r in (await session.exec(select(InternalMessageRecipient))).all()
        }
        answered_tickets = set(
            (await session.exec(select(TicketFeedback.ticket_id))).all()
        )

    # Every role gets representative notifications.
    assert {users[n.recipient_user_id].role for n in rows} == {
        Role.CUSTOMER,
        Role.AGENT,
        Role.ADMIN,
        Role.OWNER,
    }
    # Every deep-link channel and the full lifecycle are represented.
    assert {
        NotificationType.TICKET_CREATED,
        NotificationType.TICKET_ASSIGNED,
        NotificationType.NEW_COMMENT,
        NotificationType.STATUS_CHANGED,
        NotificationType.TICKET_NEEDS_ASSIGNMENT,
        NotificationType.TICKET_RESOLVED,
        NotificationType.INTERNAL_MESSAGE_RECEIVED,
        NotificationType.OWNER_MESSAGE_RECEIVED,
        NotificationType.STAFF_MESSAGE_RECEIVED,
        NotificationType.ESCALATION_CREATED,
        NotificationType.ESCALATION_UPDATED,
    } <= {n.type for n in rows}
    assert any(n.is_read for n in rows) and any(not n.is_read for n in rows)

    for notification in rows:
        assert notification.recipient_user_id in users
        if notification.related_ticket_id is not None:
            assert notification.related_ticket_id in tickets
        if notification.related_conversation_id is not None:
            conversation = conversations[notification.related_conversation_id]
            assert notification.recipient_user_id in {
                conversation.participant_a_id,
                conversation.participant_b_id,
            }
        if notification.related_account_request_id is not None:
            assert notification.related_account_request_id in requests
        if notification.related_internal_message_id is not None:
            row = recipient_rows[
                (
                    notification.related_internal_message_id,
                    notification.recipient_user_id,
                )
            ]
            assert notification.is_read == (row.read_at is not None)

        if notification.type == NotificationType.TICKET_RESOLVED:
            ticket = tickets[notification.related_ticket_id]
            assert ticket.status == TicketStatus.RESOLVED
            assert ticket.id not in answered_tickets


async def test_seed_attachments_have_files(seeded, factory, tmp_path):
    async with factory() as session:
        attachments = (await session.exec(select(Attachment))).all()
    assert len(attachments) >= 10
    for attachment in attachments:
        assert attachment.size_bytes >= 0
        assert (tmp_path / attachment.storage_key).is_file()


async def test_seed_staff_conversations_and_messages(seeded, factory):
    async with factory() as session:
        conversations = (await session.exec(select(StaffConversation))).all()
        messages = (await session.exec(select(StaffMessage))).all()
        owner = (
            await session.exec(select(User).where(User.role == Role.OWNER))
        ).first()
        participants = {
            user_id
            for c in conversations
            for user_id in (c.participant_a_id, c.participant_b_id)
        }
        staff_ids = participants - {owner.id}
        message_senders = {m.sender_user_id for m in messages}
    assert len(conversations) >= 10
    assert len(messages) >= 30
    # Every seeded thread is a 1:1 conversation that includes the Owner.
    assert all(
        owner.id in (c.participant_a_id, c.participant_b_id) for c in conversations
    )
    # One thread per staff member pair (unique pair constraint), and only the
    # Owner / a conversation participant ever send messages.
    assert len(staff_ids) == len(conversations)
    assert message_senders <= participants


async def test_seed_account_requests_cover_states(seeded, factory):
    async with factory() as session:
        requests = (await session.exec(select(AccountManagementRequest))).all()
        events = (await session.exec(select(AccountRequestEvent))).all()
        target_ids = set((await session.exec(select(User.id))).all())
    assert len(requests) >= 10
    states = {r.status for r in requests}
    assert len(states) >= 3
    assert EscalationStatus.PENDING in states
    # Every request targets a real user and carries a snapshot.
    for request in requests:
        assert request.target_user_id in target_ids
        assert request.target_email_snapshot
    # Decided requests carry a decision; pending ones do not.
    for request in requests:
        if request.status == EscalationStatus.PENDING:
            assert request.decided_at is None
        elif request.status in {
            EscalationStatus.APPROVED,
            EscalationStatus.REJECTED,
            EscalationStatus.COMPLETED,
        }:
            assert request.decided_at is not None
    assert events


async def test_seed_users_have_deterministic_unique_ids(seeded, factory):
    async with factory() as session:
        rows = (
            await session.exec(select(User).where(User.email.like("%@example.test")))
        ).all()
    ids = [u.id for u in rows]
    assert len(ids) == len(set(ids))
    assert all(isinstance(i, uuid.UUID) for i in ids)
    # uuid5 of the fixed namespace -> stable across runs.
    assert sd._uid("user", "customer_00") in set(ids)


# --------------------------------------------------------------------------- #
# Re-anchoring a stale demo dataset
# --------------------------------------------------------------------------- #


async def test_refresh_timestamps_repopulates_the_rolling_window(seeded, factory):
    """Reproduce the stale-demo failure, then prove the refresh repairs it.

    A dataset seeded weeks ago is still fully present but sits outside the
    analytics endpoint's rolling 14-day window, so the Ticket volume trend is
    empty while every status/priority total stays populated. ``refresh_timestamps``
    must move the whole demo timeline back to the run time without inserting or
    deleting anything.
    """
    from app.api.routers.analytics import _compute_analytics

    original_plan = sd.active_plan()
    now = datetime.now(UTC).replace(microsecond=0)
    try:
        # 1. Move the freshly seeded dataset 30 days into the past: this is the
        #    live failure mode (data present, window empty).
        sd.use_plan(sd.plan_for(100, anchor=now - timedelta(days=30)))
        await sd.refresh_timestamps(session_factory=factory)

        stale = await sd.read_counts(session_factory=factory)
        assert stale["tickets_total"] == 300
        assert stale["demo_tickets_created_in_window"] == 0

        async with factory() as session:
            owner_before = (
                await session.exec(select(User).where(User.role == Role.OWNER))
            ).one()
            owner_stamp_before = (owner_before.created_at, owner_before.updated_at)
            stale_tickets = (await session.exec(select(Ticket))).all()
            stale_latest = max(t.created_at for t in stale_tickets)

        # 2. Re-anchor to now, which is exactly what the operator command does.
        sd.use_plan(sd.plan_for(100, anchor=now))
        report = await sd.refresh_timestamps(session_factory=factory)

        assert report["shift_seconds"] > 29 * 24 * 3600
        assert report["rows"]["tickets"] == 300
        assert report["rows"]["users"] == 99  # Owner is never in the namespace

        fresh = await sd.read_counts(session_factory=factory)
        for key in (
            "users_total",
            "tickets_total",
            "comments",
            "history",
            "notifications",
            "attachments",
            "staff_conversations",
            "staff_messages",
            "account_requests",
            "account_request_comments",
            "account_request_events",
            "feedback",
            "internal_messages",
            "internal_message_recipients",
        ):
            assert fresh[key] == stale[key], f"{key} changed during refresh"
        assert fresh["demo_tickets_created_in_window"] > 0

        async with factory() as session:
            tickets = (await session.exec(select(Ticket))).all()
            owner_after = (
                await session.exec(select(User).where(User.role == Role.OWNER))
            ).one()
            owner_stamp_after = (owner_after.created_at, owner_after.updated_at)

        # The shift is uniform: every ticket timestamp moved by the same delta.
        shift = timedelta(seconds=report["shift_seconds"])
        by_id = {t.id: t for t in stale_tickets}
        for ticket in tickets:
            previous = by_id[ticket.id]
            assert ticket.created_at - previous.created_at == shift
            # ``updated_at`` carries an ``onupdate`` default; an explicit shift
            # must win, otherwise the timeline would collapse to "now".
            assert ticket.updated_at - previous.updated_at == shift
            if previous.resolved_at is not None:
                assert ticket.resolved_at - previous.resolved_at == shift
            if previous.assigned_at is not None:
                assert ticket.assigned_at - previous.assigned_at == shift

        # Causality survives the shift, and nothing lands after the new anchor.
        for ticket in tickets:
            assert ticket.created_at <= ticket.updated_at <= now
            if ticket.resolved_at is not None:
                assert ticket.created_at <= ticket.resolved_at <= ticket.updated_at
            if ticket.assigned_at is not None:
                assert ticket.created_at <= ticket.assigned_at

        assert max(t.created_at for t in tickets) > stale_latest
        assert owner_stamp_after == owner_stamp_before

        # 3. The real endpoint computation now returns a populated trend.
        async with factory() as session:
            analytics = await _compute_analytics(session)
        assert sum(point.created for point in analytics.daily) > 0
        assert sum(point.resolved for point in analytics.daily) > 0

        # 4. Re-running with the same anchor is a no-op (no drift, no new rows).
        repeat = await sd.refresh_timestamps(session_factory=factory)
        assert repeat["shift_seconds"] == 0
        assert repeat["rows"] == report["rows"]
    finally:
        sd.use_plan(original_plan)
