import { fireEvent, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import { NewTicketPage } from './NewTicketPage.tsx'
import { renderPage } from '../test/renderPage.tsx'
import type { Ticket, User } from '../lib/types.ts'

const { useMeMock, useCreateTicketMock } = vi.hoisted(() => ({
  useMeMock: vi.fn(),
  useCreateTicketMock: vi.fn(),
}))

vi.mock('../hooks/useMe.ts', () => ({ useMe: useMeMock }))
vi.mock('../hooks/useTickets.ts', () => ({ useCreateTicket: useCreateTicketMock }))

const customer: User = {
  id: 'customer-1',
  full_name: 'Casey Customer',
  username: 'casey',
  email: 'casey@example.test',
  role: 'customer',
  is_active: true,
  image_url: null,
  created_at: '2026-11-01T00:00:00Z',
  updated_at: '2026-11-01T00:00:00Z',
}

function createdTicket(overrides: Partial<Ticket> = {}): Ticket {
  return {
    id: 'ticket-1',
    ticket_number: 4822,
    title: 'Cannot sign in',
    description: 'I cannot sign in to my account',
    status: 'OPEN',
    priority: 'HIGH',
    category: 'ACCOUNT_ACCESS',
    created_by_user_id: customer.id,
    assignee_user_id: null,
    created_at: '2026-12-06T10:00:00Z',
    updated_at: '2026-12-06T10:00:00Z',
    assigned_at: null,
    resolved_at: null,
    ...overrides,
  }
}

function fillCommonFields() {
  fireEvent.change(screen.getByLabelText(/^Title/), {
    target: { value: 'Cannot sign in' },
  })
  fireEvent.change(screen.getByLabelText(/^Description/), {
    target: { value: 'I cannot sign in to my account' },
  })
}

describe('NewTicketPage', () => {
  beforeEach(() => {
    useMeMock.mockReset()
    useCreateTicketMock.mockReset()
    useMeMock.mockReturnValue({ data: customer })
    useCreateTicketMock.mockReturnValue({
      mutateAsync: vi.fn().mockResolvedValue(createdTicket()),
      isPending: false,
    })
  })

  it('shows the plain-language category error when none is chosen', async () => {
    useCreateTicketMock.mockReturnValue({ mutateAsync: vi.fn(), isPending: false })
    renderPage(<NewTicketPage />, { route: '/tickets/new' })

    fillCommonFields()
    fireEvent.click(screen.getByRole('button', { name: /Submit ticket/i }))

    expect(
      await screen.findByText('Pick the closest option, or “I’m not sure” if none fits.'),
    ).toBeInTheDocument()
    expect(useCreateTicketMock().mutateAsync).not.toHaveBeenCalled()
  })

  it('sends the chosen category and impact, not the default impact', async () => {
    renderPage(<NewTicketPage />, { route: '/tickets/new' })

    fillCommonFields()
    fireEvent.change(screen.getByLabelText(/^Category/), {
      target: { value: 'ACCOUNT_ACCESS' },
    })
    fireEvent.change(screen.getByLabelText(/^Impact/), {
      target: { value: 'HIGH' },
    })
    fireEvent.click(screen.getByRole('button', { name: /Submit ticket/i }))

    await waitFor(() => {
      expect(useCreateTicketMock().mutateAsync).toHaveBeenCalledTimes(1)
    })
    const payload = useCreateTicketMock().mutateAsync.mock.calls[0]![0]
    expect(payload).toMatchObject({ category: 'ACCOUNT_ACCESS', impact: 'HIGH' })
    expect(
      screen.queryByText('Pick the closest option, or “I’m not sure” if none fits.'),
    ).not.toBeInTheDocument()
  })

  it('explains the selected category and offers the catch-all before a choice', async () => {
    renderPage(<NewTicketPage />, { route: '/tickets/new' })

    expect(
      screen.getByText('Not sure? Choose “I’m not sure / something else”.'),
    ).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText(/^Category/), {
      target: { value: 'BILLING' },
    })

    expect(
      await screen.findByText('Charges, invoices, refunds or a subscription problem.'),
    ).toBeInTheDocument()
  })
})
