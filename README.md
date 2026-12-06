# HelpDesk

[![CI](https://github.com/mdjayedgazi/HelpDesk/actions/workflows/ci.yml/badge.svg)](https://github.com/mdjayedgazi/HelpDesk/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-black)](LICENSE)
[![Live demo](https://img.shields.io/badge/demo-Railway%20college%20demo-black)](https://helpdesk-web-production-d96f8e2b.up.railway.app)

A role-based support ticketing system: customers raise requests, agents work a
shared queue, administrators run the desk, and a single Owner controls accounts.

| | |
| --- | --- |
| **Web** | <https://helpdesk-web-production-d96f8e2b.up.railway.app> |
| **API** | <https://helpdesk-api-production-1dc9dd39.up.railway.app> (`/health/live`, `/health/ready`) |
| **API docs** | Disabled in production by design (`/docs` returns 404) |

![HelpDesk marketing homepage](docs/screenshots/marketing-home.png)

The app's `/sign-in` route embeds the Clerk sign-in component:

![Sign-in page on the live demo](docs/screenshots/sign-in.png)

The marketing and sign-in images above are captured from the live deployment.
The role screenshots further down are rendered by the repository's browser
harness and are labelled as such.

## Live demo — and what it is not

The deployment above is a **college demo**, not a product you can rely on. It
runs two Railway services on the Free plan with an external Neon PostgreSQL
database, an Upstash Redis instance, a **Clerk development** instance, and
attachments disabled.

What that means in practice:

- **Cold starts.** Both services sleep when idle. The first request after a
  pause can take several seconds and may return a single Railway `502`; retry
  once.
- **Development identity provider.** Sign-in is real, but Clerk is running in
  development mode (the widget shows a "Development mode" banner), so
  development-instance behaviour applies.
- **No attachments.** `ATTACHMENTS_ENABLED=false` rejects uploads before the
  request body is parsed. There is no ClamAV and no upload volume in this
  profile, so the scanning path described below is **not exercised live**.
- **One replica, no HA.** No horizontal scaling, no canary rollout, no
  zero-downtime guarantee.
- **Coarse anonymous rate limiting.** Because the Railway proxy range is not
  verified for this service, unauthenticated callers share one conservative
  bucket; authenticated writes are still keyed per user.
- **Demo data is shared data.** Do not enter anything sensitive. A new account
  created through Clerk is provisioned as a **customer**; staff and
  administrative roles are granted by the Owner.

Full runbook and trade-offs: [docs/RAILWAY_COLLEGE_DEMO.md](docs/RAILWAY_COLLEGE_DEMO.md).

## What it is

HelpDesk is a single-tenant support desk. Every request becomes a ticket with a
human-readable number (`#10001`, `#10002`, …), a status, a priority derived from
the customer's stated impact, a category, and at most one assignee.

Around the ticket live the things a support team actually needs: a public
conversation the customer can see, private internal notes, an audit trail, file
attachments that are quarantined and malware-scanned before publication,
notifications, customer satisfaction feedback, private staff-to-staff messaging,
the Owner Inbox for announcements, and a structured account-management
escalation workflow for privileged account actions.

Authorization is decided by the backend from the **stored role in PostgreSQL**
on every request. The frontend only shapes navigation; it is never the security
boundary.

## Features by role

**Customer**

- Open a ticket with title, description, category, impact, and an optional
  contact phone number that staff-only endpoints can read.
- Track their own tickets and read the public conversation.
- Edit title, description and phone while the ticket is still open, in
  progress, or waiting on them.
- Submit one 1–5 rating (with an optional comment) once the ticket is resolved.
- Receive notifications for replies, status changes and resolution.

**Agent**

- Work a two-tab queue: unassigned tickets they may claim, and tickets already
  assigned to them.
- Update status, priority, category and ticket text for tickets they can see.
- Write internal notes that customers never receive, and read the ticket's
  audit history.
- Open account-management requests for a customer on a ticket they can see.
- Hold private 1:1 conversations with any other staff member, with `@mentions`.

**Administrator**

- See every ticket, assign or unassign it to an active agent, and edit it.
- Use the support dashboard: 14-day created/resolved trend, status, priority and
  category totals, aging tickets, unassigned-over-24h, and per-agent workload.
- Review and decide account-management requests (never their own).
- Read the user directory, but not change roles or account status.

**Owner**

- Everything an administrator can do, plus exclusive user management: change
  ordinary users' roles and activate/deactivate accounts.
- Compose internal messages to everyone (all agents and admins), all agents,
  all admins, or one employee; read the sent folder and the replies addressed
  to them.
- Cannot be demoted or deactivated through the API, and no normal request can
  create a second Owner. At most one Owner can exist, enforced by a partial
  unique index; the configured Owner is provisioned by the application.

## Role walkthrough

The screenshots below are rendered by the repository's own browser harness
(`frontend/harness.html`, `npm run dev:harness`) against fixture HTTP responses
and a test Clerk stand-in. They show the real routes, guards, pages and
components — **not** the live database, and no real accounts.

### Customer: raise a request

The form asks for a category and an impact level, not a priority. The backend
maps impact to priority, so a customer cannot self-assign urgency that the
support policy did not grant.

![New ticket form](docs/screenshots/new-ticket.png)

### Agent: claim from the queue

Agents see the unassigned queue and their own assigned tickets. Claiming takes a
row lock, so two simultaneous claims cannot both succeed.

![Agent queue](docs/screenshots/agent-queue.png)

### Staff: work a ticket

A ticket detail page carries the public conversation, the internal-note switch,
attachments, assignment and status controls, private staff channels, and the
audit trail.

![Ticket detail](docs/screenshots/ticket-detail.png)

The administrative list is filterable by status, priority, assignee and free
text, and is paginated server-side.

![Ticket list](docs/screenshots/ticket-list.png)

### Administrator and Owner: run the desk

The dashboard answers one question: what needs attention now?

![Owner dashboard](docs/screenshots/owner-dashboard.png)

The Owner's user directory is the only place roles and account status can be
changed.

![User directory](docs/screenshots/users.png)

### Owner: the private inbox

Any two staff members can hold a 1:1 conversation. The Owner additionally has
the Owner Inbox: broadcast to everyone, all agents or all admins, or write to
one employee.

![Owner inbox](docs/screenshots/owner-inbox.png)

### Everyone: the notification feed

Notifications are stored per recipient and polled by the client; the tabs
separate ticket events, private messages and account requests.

![Notification feed](docs/screenshots/notifications.png)

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    SPA["React SPA<br/>Vite build, Nginx :8080"]
  end

  Clerk["Clerk<br/>identity provider"]

  subgraph API["FastAPI (Uvicorn, $PORT)"]
    MW["Middleware<br/>CORS, body limits,<br/>security headers,<br/>attachments kill-switch"]
    Routers["12 routers<br/>/api/v1/*"]
    Services["Services<br/>ticket policy, assignment,<br/>scanning, notifications,<br/>messaging"]
  end

  PG[("PostgreSQL<br/>SQLModel + Alembic")]
  Redis[("Redis<br/>rate limits<br/>optional read cache")]
  Clam["ClamAV clamd<br/>TCP :3310"]
  Disk[("Upload volume<br/>UPLOAD_DIR")]

  SPA -->|"HTTPS + Bearer token"| MW
  SPA -.->|"sign-in, session token"| Clerk
  MW --> Routers
  Routers --> Services
  Routers -.->|"verify session token"| Clerk
  Services --> PG
  Services --> Redis
  Services -->|"INSTREAM scan"| Clam
  Services --> Disk
```

- The frontend **never proxies** API traffic. The compiled bundle calls the
  public API origin directly; that origin is allowed by CORS and by the Nginx
  `connect-src` policy.
- The API is stateless apart from PostgreSQL, Redis and the upload volume. It
  can run multiple replicas only when uploads are disabled or moved to shared
  storage (see [docs/PRODUCTION_READINESS.md](docs/PRODUCTION_READINESS.md)).
- `GET /health/live` proves the process answers HTTP (the demo uses it for the
  Railway health check). `GET /health/ready` checks `database`, `schema`,
  `redis` and `clamav` and returns `503` when a required dependency is
  unusable; it is the recommended production health check.

## Authentication and request authorization

Clerk owns identity. The backend verifies the session token on every request,
then reads the local user row — including the role — from PostgreSQL.

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant C as Clerk
  participant A as FastAPI
  participant D as PostgreSQL

  B->>C: Sign in with the hosted Clerk component
  C-->>B: Session token (JWT)
  B->>A: Request with Authorization: Bearer token
  A->>C: Verify signature, expiry and authorized party

  alt token missing or invalid
    A-->>B: 401 Unauthorized
  else token valid
    A->>D: SELECT users WHERE clerk_id = token subject
    alt local profile exists
      D-->>A: user row (stored role is authoritative)
    else first authenticated request
      A->>C: Fetch profile and verified primary email
      A->>D: INSERT user with role = customer
      opt email matches OWNER_EMAIL
        A->>D: Promote to OWNER (previous Owner becomes ADMIN)
      end
    end
    A->>A: require_roles(...) dependency check
    A-->>B: 200 with data, or 403 if the role is not allowed
  end
```

- Ordinary roles never come from the request body or from Clerk metadata.
- A local profile is created on first authenticated request and always starts
  as `CUSTOMER`. Provisioning requires a **verified** Clerk primary email; an
  unverified address is rejected with `403`.
- Ownership is reconciled against the **verified Clerk primary email** and the
  configured `OWNER_EMAIL`: when the configured address signs in, it is
  promoted and the previous Owner is demoted to `ADMIN`. The transfer is
  atomic (advisory lock plus the single-owner partial unique index), and a
  reconciliation failure keeps the stored role rather than breaking sign-in.
- Inactive local users get `403` before any business logic runs.
- `credentials: 'omit'` on the client and the token in an Authorization header
  (not a cookie), so there is no cookie-driven CSRF path to exploit.

## Ticket lifecycle

Status transitions are enforced by one table in
[`backend/app/services/tickets.py`](backend/app/services/tickets.py). `CLOSED`
is terminal: no transition leaves it, by staff or otherwise.

```mermaid
stateDiagram-v2
  [*] --> OPEN: customer creates a ticket
  OPEN --> IN_PROGRESS
  OPEN --> CLOSED
  IN_PROGRESS --> WAITING_ON_CUSTOMER
  IN_PROGRESS --> RESOLVED
  IN_PROGRESS --> CLOSED
  WAITING_ON_CUSTOMER --> IN_PROGRESS
  WAITING_ON_CUSTOMER --> RESOLVED
  WAITING_ON_CUSTOMER --> CLOSED
  RESOLVED --> IN_PROGRESS: reopen, clears resolved_at
  RESOLVED --> CLOSED: keeps resolved_at
  CLOSED --> [*]
```

- A skipped transition (for example `OPEN → RESOLVED`) returns `409`.
- Setting `RESOLVED` stamps `resolved_at`. Closing a resolved ticket keeps it;
  reopening clears it.
- Customers cannot change status, priority or category at all. They may only
  edit text and the contact phone, and only while the ticket is `OPEN`,
  `IN_PROGRESS` or `WAITING_ON_CUSTOMER`.
- Every status, priority, category, assignment and ticket-text change is
  appended to `ticket_history` with old and new values. History is
  **staff-only**.
- Account-management requests have their own smaller state machine:
  `PENDING` can move to `IN_REVIEW`, `APPROVED` or `REJECTED`; `IN_REVIEW` to
  `APPROVED` or `REJECTED`; `APPROVED` to `COMPLETED`. `REJECTED` and
  `COMPLETED` are terminal. A rejection requires a reason, and the creator can
  never decide their own request.

## Automatic assignment

A new ticket is assigned by a deterministic ranking over **current database
rows**, never by frontend input and never by randomness
([`backend/app/services/assignment.py`](backend/app/services/assignment.py)).

1. **Eligibility.** Only active users with the `AGENT` role. Customers, admins,
   the Owner and inactive agents are excluded.
2. **Weighted unresolved workload, ascending.** Only `OPEN`, `IN_PROGRESS` and
   `WAITING_ON_CUSTOMER` tickets count. Each is weighted by priority:

   | Priority | Weight |
   | --- | ---: |
   | `LOW` | 1 |
   | `NORMAL` | 2 |
   | `HIGH` | 4 |
   | `URGENT` | 8 |

3. **Fairness rotation, ascending.** The agent whose most recent assignment is
   oldest wins; an agent who has never been assigned sorts first.
4. **Recent resolution speed, ascending median.** Used only when steps 2 and 3
   tie. It applies to agents with at least 3 tickets resolved in the last 90
   days, measured from `assigned_at` (falling back to `created_at`) to
   `resolved_at`; an agent below that threshold sorts after one with a
   measurement.
5. **Stable tie-break.** Agent UUID, ascending.

The chosen agent is re-read under a row lock and re-verified before the
assignment is persisted. On PostgreSQL the decision runs under a
transaction-scoped advisory lock, so two simultaneous creations cannot both
decide from stale workload data.

If no agent is eligible, the ticket is still created (unassigned) and the active
administrators receive a `TICKET_NEEDS_ASSIGNMENT` notification — a request is
never silently lost. Assignment runs in a savepoint, so an unexpected failure
degrades to "unassigned", not to a failed ticket creation.

## Attachments and malware scanning

The upload path is **synchronous and fail-closed**. There is no
"scanner disabled means clean" branch.

```mermaid
flowchart TD
  A["POST /api/v1/tickets/{id}/attachments"] --> B{"ATTACHMENTS_ENABLED?"}
  B -- no --> B1["503, rejected before multipart parsing"]
  B -- yes --> C["Lock ticket row; check file count and byte quotas"]
  C -->|"count or bytes at limit"| C1["422 (count) or 413 (bytes)"]
  C --> D{"Declared content type allowed?"}
  D -- no --> D1["415, nothing written"]
  D -- yes --> E{"First 1 KiB match the declared type?"}
  E -- no --> E1["415, nothing written"]
  E -- yes --> F["Stream into UPLOAD_DIR/.quarantine,<br/>enforcing per-file and ticket caps"]
  F -->|"size exceeded"| F1["413, quarantined file deleted"]
  F --> G{"ClamAV INSTREAM result"}
  G -- CLEAN --> H["Move into UPLOAD_DIR, insert row with scan_status=CLEAN, 201"]
  G -- INFECTED --> I["Delete quarantined file, 422"]
  G -- "unavailable, timeout, unknown" --> J["Delete quarantined file, 503 with Retry-After"]
```

- Allowed types: PNG, JPEG, GIF, WebP, PDF, plain text, CSV, ZIP, DOC, DOCX,
  XLSX.
- Limits: 5 MiB per file, 20 files and 50 MiB per ticket, 1 MB JSON bodies.
  Limits are defaults from `backend/.env.example` and are configurable.
- Legacy `PENDING` rows are rescanned on download and served only after an
  explicit `CLEAN` result. `INFECTED` bytes are deleted and reported as "not
  found".
- The quarantine directory is never used as an attachment `storage_key`, so the
  download endpoint cannot serve a quarantined file.
- The live college demo has this feature turned off; the diagram describes the
  standard profile.

### Rate limiting

Selected write endpoints are protected by a Redis-backed fixed-window limiter,
not by an in-process counter. It is **off by default** and requires
`RATE_LIMIT_ENABLED=true` plus `RATE_LIMIT_REDIS_URL`; production refuses to
start if the configured Redis is unreachable.
A Redis timeout during a request returns `503` rather than allowing the write.
Authenticated requests are keyed by user id; anonymous requests use the
resolved client IP, except in the college-demo profile where they share one
global bucket because Railway's proxy range is not trusted. Limits cover
ticket creation, comments, uploads, feedback, account requests, staff and Owner
messages, and notification polling; other reads are not limited.

## Data model

Sixteen tables. `users` and `tickets` are the spine; everything else hangs off a
ticket, a user, or a private conversation.

```mermaid
erDiagram
  USERS ||--o{ TICKETS : "creates"
  USERS |o--o{ TICKETS : "is assigned"
  TICKETS ||--o{ COMMENTS : "has"
  TICKETS ||--o{ ATTACHMENTS : "has"
  TICKETS ||--o{ TICKET_HISTORY : "is audited by"
  TICKETS ||--o| TICKET_FEEDBACK : "is rated by"
  USERS ||--o{ NOTIFICATIONS : "receives"
  TICKETS |o--o{ NOTIFICATIONS : "may reference"
```

```mermaid
erDiagram
  USERS ||--o{ STAFF_CONVERSATIONS : "is participant"
  STAFF_CONVERSATIONS ||--o{ STAFF_MESSAGES : "contains"
  STAFF_MESSAGES ||--o{ STAFF_MESSAGE_MENTIONS : "mentions"
  USERS ||--o{ INTERNAL_MESSAGES : "sends"
  INTERNAL_MESSAGES ||--o{ INTERNAL_MESSAGE_RECIPIENTS : "is delivered to"
  INTERNAL_MESSAGES ||--o{ INTERNAL_MESSAGE_MENTIONS : "mentions"
  USERS ||--o{ ACCOUNT_MANAGEMENT_REQUESTS : "requests or targets"
  TICKETS |o--o{ ACCOUNT_MANAGEMENT_REQUESTS : "may originate from"
  ACCOUNT_MANAGEMENT_REQUESTS ||--o{ ACCOUNT_MANAGEMENT_REQUEST_COMMENTS : "has"
  ACCOUNT_MANAGEMENT_REQUESTS ||--o{ ACCOUNT_MANAGEMENT_REQUEST_EVENTS : "has"
```

Some edges summarise several foreign keys (for example `users` is referenced by
conversation participants as well as by actor, uploader and sender columns).
Edges that add no explanatory value are omitted; the table notes below name the
actual keys.

| Table | Purpose | Notable constraints |
| --- | --- | --- |
| `users` | Local profile, role, activation state | unique `clerk_id`, `username`, `email`; lowercase-email check; partial unique index `uq_users_single_owner` on `role = 'OWNER'` |
| `tickets` | The request itself | unique `ticket_number`; partial unique `(created_by_user_id, client_request_id)` for idempotent creation; indexes on `created_at`, creator and assignee |
| `comments` | Public replies and internal notes | `is_internal` hides the row from customers at the API layer |
| `attachments` | File metadata and scan state | unique `storage_key`; `scan_status` defaults to `PENDING`; size non-negative check |
| `ticket_history` | Audit trail of ticket events | JSON `old_value` / `new_value`; staff-only read |
| `ticket_feedback` | One rating per resolved ticket | unique `ticket_id`; rating 1–5 check |
| `notifications` | Per-recipient notification feed | composite index `(recipient_user_id, created_at)`; optional FKs to ticket, conversation, internal message, account request |
| `staff_conversations` | 1:1 private staff threads | participants stored in canonical order; unique ordered pair; distinct-participant check |
| `staff_messages` | Messages in a staff thread | non-empty body check; read timestamp per message |
| `staff_message_mentions` | Structured `@mentions` | one row per mentioned user per message |
| `internal_messages` | Owner Inbox messages | audience enum; non-empty body; recipient count |
| `internal_message_recipients` | One delivery row per recipient | unique `(message_id, recipient_user_id)`; role/name/email snapshots |
| `internal_message_mentions` | `@mentions` in Owner messages | one row per mentioned user per message |
| `account_management_requests` | Privileged account escalation | status enum; target snapshots; decider/completer FKs |
| `account_management_request_comments` | Discussion on an escalation | non-empty body check |
| `account_management_request_events` | Escalation audit trail | JSON old/new values |

**Alembic head:** `0012_staff_mentions` (linear history from
`0001_initial`). Schema is owned by Alembic; `AUTO_CREATE_TABLES` is a local
convenience and is rejected in production. `/health/ready` compares the live
`alembic_version` with the revision shipped in the image.

Full history and per-migration notes: [backend/migrations/README.md](backend/migrations/README.md).

## Permission matrix

Backend enforcement lives in
[`backend/app/core/permissions.py`](backend/app/core/permissions.py) and the
FastAPI dependencies in [`backend/app/core/auth.py`](backend/app/core/auth.py).

| Capability | Customer | Agent | Admin | Owner |
| --- | :---: | :---: | :---: | :---: |
| Open a ticket | ✅ | — | — | — |
| List own tickets | ✅ | — | — | — |
| Agent queue (unassigned + assigned to me) | — | ✅ | — | — |
| List every ticket | — | — | ✅ | ✅ |
| Claim an unassigned ticket | — | ✅ | — | — |
| Assign or unassign a ticket | — | — | ✅ | ✅ |
| Edit ticket text | own, in an editable status | visible tickets | any | any |
| Change status / priority / category | — | visible tickets | any | any |
| Internal notes | — | ✅ | ✅ | ✅ |
| Ticket history | — | ✅ | ✅ | ✅ |
| Submit feedback | own, `RESOLVED` | — | — | — |
| Private staff messaging | — | ✅ | ✅ | ✅ |
| Create account-management request | — | ✅ | ✅ | — |
| Review / decide account request | — | — | ✅ | ✅ |
| Org-wide analytics (`/api/v1/admin/analytics`) | — | — | ✅ | ✅ |
| Read user directory | — | — | ✅ | ✅ |
| Change roles / activate or deactivate users | — | — | — | ✅ |
| Compose Owner Inbox messages | — | — | — | ✅ |

Notes:

- "Visible tickets" for an agent means tickets assigned to them plus the
  unassigned queue. Everyone else gets `404`, not `403`, so the API never
  reveals that another customer's ticket exists.
- Admins have read access to the user directory but every mutation is
  Owner-only.
- The Owner account itself cannot be demoted or deactivated through the API,
  by anyone; the role-change endpoint also refuses to assign `OWNER`.
- The Owner holds no ticket permission beyond the administrator set.
- Every role has a `/dashboard` page. Customers and agents see only the tickets
  they are allowed to read; the org-wide aggregate is the admin/owner endpoint
  in the table above.

## Technology stack

| Layer | Technology | Version |
| --- | --- | --- |
| Backend | Python (pinned in CI) | 3.13.1 |
| | FastAPI | 0.162.0 |
| | SQLModel / SQLAlchemy (async) | ≥ 0.0.47 / 2.1.6 |
| | Alembic | 1.20.1 |
| | psycopg (v3, async) | ≥ 3.3.6 |
| | Pydantic / pydantic-settings | ≥ 2.14.1 / 2.16.1 |
| | clerk-backend-api | ≥ 7.0.0 |
| | redis-py (asyncio) | ≥ 6.0 |
| Frontend | React / React DOM | 19.3.1 |
| | TypeScript | ~6.0.2 |
| | react-router-dom | 7.18.7 |
| | TanStack Query | 5.104.3 |
| | Chakra UI / Tailwind CSS | 3.37.0 / 4.3.3 |
| | Vite Plus | 1.2.0 |
| | Zod / react-hook-form | 4.6.7 / 7.90.0 |
| | @clerk/react | 6.17.8 |
| Toolchain | Node.js / npm | ≥ 24.15 <25 / ≥ 12.2 <13 |
| Data | PostgreSQL | 18 (CI `postgres:18-alpine`; Neon 18.7 in the demo) |
| | Redis | 7 in CI (`redis:7-alpine`); Upstash managed instance in the demo |
| | ClamAV | clamd over TCP `:3310` |
| Ops | Docker, GitHub Actions, Railway, optional Helm chart | Helm 3.14+ |

Exact pins: [backend/pyproject.toml](backend/pyproject.toml),
[frontend/package.json](frontend/package.json).

## Project structure

```text
backend/
  app/
    api/routers/       12 routers, all serving /api/v1 paths (tickets, users,
                       comments, attachments, notifications, messaging, admin,
                       analytics)
    core/              auth, permissions, config, rate limiting, middleware, health
    enums/enums.py     roles, statuses, priorities, categories, scan and
                       escalation enums
    models/            16 SQLModel tables
    schemas/           request/response models
    services/          ticket policy, assignment, scanning, notifications,
                       messaging, owner identity
    commands/          bootstrap_owner, reconcile_owner, scan_attachments,
                       demo + QA seeders
  migrations/versions/ Alembic 0001 … 0012
  tests/               pytest suite; SQLite by default, PostgreSQL opt-in
frontend/
  src/pages/           role-specific screens
  src/components/      app shell, tables, charts, marketing sections
  src/hooks/           React Query data hooks
  scripts/             browser-verify.mjs (Playwright matrix)
  vite.harness.config.ts  self-contained harness: fixture HTTP + Clerk stand-in
docs/                  deployment, demo, backup, monitoring and readiness runbooks
helm/helpdesk/         optional Kubernetes chart
```

## Local development

### Prerequisites

| Tool | Version | Needed for |
| --- | --- | --- |
| Python | 3.13.1 | Backend |
| [uv](https://docs.astral.sh/uv/) | current | Backend dependencies and commands |
| Node.js / npm | ≥ 24.15 <25 / ≥ 12.2 <13 | Frontend |
| PostgreSQL | 18 (matches CI and the demo) | Local database |
| Docker | current | Disposable PostgreSQL for the opt-in suites |
| Redis, ClamAV | 7, any | Rate limiting and uploads, optional locally |

You also need a Clerk application: the backend verifies real session tokens, so
there is no offline "mock login" for normal development. Use a development
instance and its test secret and publishable keys.

Full environment-variable reference and production requirements:
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

### Backend

```bash
cd backend
uv sync
cp .env.example .env      # then set DATABASE_URL, CLERK_SECRET_KEY, FRONTEND_URL
uv run alembic upgrade head
uv run fastapi dev app/main.py
```

Serves on `http://127.0.0.1:8000`. The project targets PostgreSQL; the runtime
normalises `postgres://` and `postgresql://` to the psycopg driver, and
production refuses any other scheme. `AUTO_CREATE_TABLES=true` exists for quick
experiments, but the schema is owned by Alembic.

Optional owner setup: set `OWNER_EMAIL` to the address of the Clerk account that
should hold the permanent Owner role. The account is promoted the first time it
signs in with a **verified** Clerk primary email. A one-time manual
`uv run python -m app.commands.bootstrap_owner` is also available.

### Frontend

```bash
cd frontend
npm ci
cp .env.example .env      # then set VITE_API_URL and VITE_CLERK_PUBLISHABLE_KEY
npm run dev
```

Serves on `http://localhost:5173` and calls the API origin from
`VITE_API_URL`. `VITE_ATTACHMENTS_ENABLED=false` hides upload controls for
scanner-free deployments; the backend independently rejects uploads.

### Tests and checks

```bash
# Backend (SQLite and a stubbed Clerk; no external services)
cd backend
uv run pytest -q
uv run ruff check .
uv run ruff format --check .
uv run pyrefly check

# Frontend
cd frontend
npm run typecheck
npm run lint
npm test
npm run build             # requires an HTTPS VITE_API_URL and a Clerk key
npm run test:coverage
```

The opt-in PostgreSQL suites need a disposable database whose name contains
`test`, `verify`, `ci`, `demo`, or `disposable`:

```bash
HD_TEST_POSTGRES_URL='<disposable-postgres-url>' uv run pytest -q
```

See [backend/README.md](backend/README.md) for a copyable disposable-database
example. The database name must contain `test`, `verify`, `ci`, `demo`, or
`disposable`, otherwise the PostgreSQL suites refuse to run.

The browser matrix renders the real app through the fixture harness:

```bash
cd frontend
npm run dev:harness        # terminal 1, 127.0.0.1:5183
npm run test:browser       # terminal 2
```

GitHub Actions runs all of the above plus: the browser matrix, an Alembic
migration check, PostgreSQL integration tests, a dependency audit, Docker image
builds with a Trivy scan, Helm lint/render, gitleaks and CodeQL, and a guard
that fails if `data.md` is emptied. Backend coverage has a `fail_under = 75`
gate; the frontend enforces explicit line/branch/function thresholds.

## Deployment

**Railway (primary).** Two services from this repository: `backend/` builds
`backend/Dockerfile` (Uvicorn on `$PORT`, default 8000) and `frontend/` builds
`frontend/Dockerfile` (Nginx on 8080). The backend runs as an unprivileged user
and exposes `/health/live` (process liveness) and `/health/ready` (dependency
readiness). It expects PostgreSQL, Redis and (unless attachments are disabled)
ClamAV to be reachable.

**College demo profile.** `DEPLOYMENT_PROFILE=college-demo` is the only profile
that accepts a Clerk development secret. ClamAV is required only while
attachments are enabled, so the demo disables both together. The profile never
relaxes HTTPS, CORS, database, Redis, role-authorization or documentation
checks.

**Kubernetes (optional).** The chart deploys the same two components with
health probes, resource limits, persistent storage and optional Ingress with
TLS. PostgreSQL, Redis, ClamAV and Clerk stay external.

Runbooks: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) ·
[docs/RAILWAY_COLLEGE_DEMO.md](docs/RAILWAY_COLLEGE_DEMO.md) ·
[helm/helpdesk/README.md](helm/helpdesk/README.md)

## Status and roadmap

**This is a college demo on a free tier, not a production-ready service.** The
code is deliberately strict about configuration, but several production
concerns live outside this repository and are not claimed as done:

| Area | Status |
| --- | --- |
| Application, tests, migrations, CI | Implemented and exercised by GitHub Actions |
| Attachments and malware scanning | Implemented, fail-closed; **disabled in the demo** |
| Clerk production instance | Not configured — demo uses a development instance |
| Backup / PITR / restore drill | Runbook exists; **no restore has been verified** |
| Alerting | Not configured; signals are exposed but no alerts are wired |
| Object storage for uploads | Not implemented; single-volume assumption remains |
| Horizontal scaling | Single replica; uploads require shared storage or disabled attachments |
| Real-time notifications | Not real-time: the client polls the unread count every 30 s |
| SLA metrics | Not computed; absent rather than estimated |

Next steps in rough order: a production Clerk instance, verified backups, real
alerting, object storage for uploads, then a deploy with attachments and ClamAV
enabled. See [docs/PRODUCTION_READINESS.md](docs/PRODUCTION_READINESS.md) for the
external items and [docs/MONITORING_AND_ALERTING.md](docs/MONITORING_AND_ALERTING.md)
for the proposed alert catalogue.

## Documentation

| Document | What it covers |
| --- | --- |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Standard Railway production deployment |
| [docs/RAILWAY_COLLEGE_DEMO.md](docs/RAILWAY_COLLEGE_DEMO.md) | The public demo profile and its trade-offs |
| [docs/PRODUCTION_READINESS.md](docs/PRODUCTION_READINESS.md) | Items that require external accounts |
| [docs/PRODUCTION_RELEASE_RUNBOOK.md](docs/PRODUCTION_RELEASE_RUNBOOK.md) | Release checklist |
| [docs/DATABASE_BACKUP_RESTORE.md](docs/DATABASE_BACKUP_RESTORE.md) | Backup and restore procedure |
| [docs/MONITORING_AND_ALERTING.md](docs/MONITORING_AND_ALERTING.md) | Signals, alert catalogue, response |
| [backend/README.md](backend/README.md) | Backend setup, scanning, rate limiting, health |
| [backend/migrations/README.md](backend/migrations/README.md) | Alembic workflow and data-affecting migrations |
| [docs/demo-data-seeding.md](docs/demo-data-seeding.md) | Demo dataset design and operator runbook |
| [helm/helpdesk/README.md](helm/helpdesk/README.md) | Kubernetes chart |
| [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md) | Long-form, source-verified project context |
| [data.md](data.md) | Detailed audit and remediation record |

## License

[MIT](LICENSE) © 2026 Md. Jayed Gazi
