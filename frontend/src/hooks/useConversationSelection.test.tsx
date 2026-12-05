import { act, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter, useSearchParams } from 'react-router-dom'
import { describe, expect, it } from 'vite-plus/test'

import { useConversationSelection } from './useConversationSelection.ts'
import type { StaffConversation } from '../lib/types.ts'

function conversation(id: string): StaffConversation {
  return {
    id,
    subject: `Subject ${id}`,
    participant_a_id: 'u-owner',
    participant_b_id: 'u-agent',
    counterpart_user_id: 'u-agent',
    counterpart_full_name: 'Avery Bennett',
    counterpart_role: 'agent',
    counterpart_image_url: null,
    created_at: '2026-01-01T00:00:00Z',
    last_message_at: '2026-01-01T00:00:00Z',
    message_count: 1,
    unread_count: 0,
    last_message_preview: 'Hello',
    last_message_sender_user_id: 'u-agent',
    last_received_preview: 'Hello',
    last_received_at: '2026-01-01T00:00:00Z',
  }
}

const items = [conversation('conv-1'), conversation('conv-2')]

function useSubject(conversations: StaffConversation[]) {
  const selection = useConversationSelection(conversations)
  const [searchParams] = useSearchParams()
  return { ...selection, searchParams }
}

function wrapper(initialEntry: string) {
  return ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={[initialEntry]}>{children}</MemoryRouter>
  )
}

describe('useConversationSelection', () => {
  it('falls back to the first conversation and the list on mobile', () => {
    const { result } = renderHook(() => useSubject(items), {
      wrapper: wrapper('/messages'),
    })

    expect(result.current.activeId).toBe('conv-1')
    expect(result.current.showConversationOnMobile).toBe(false)
  })

  it('opens the requested conversation and shows it on mobile', () => {
    const { result } = renderHook(() => useSubject(items), {
      wrapper: wrapper('/messages?conversation=conv-2'),
    })

    expect(result.current.activeId).toBe('conv-2')
    expect(result.current.showConversationOnMobile).toBe(true)
  })

  it('ignores an unknown id instead of selecting nothing', () => {
    const { result } = renderHook(() => useSubject(items), {
      wrapper: wrapper('/messages?conversation=missing'),
    })

    expect(result.current.activeId).toBe('conv-1')
    expect(result.current.showConversationOnMobile).toBe(true)
  })

  it('selects and clears only the conversation parameter', () => {
    const { result } = renderHook(() => useSubject(items), {
      wrapper: wrapper('/messages?tab=compose'),
    })

    act(() => result.current.select('conv-2'))

    expect(result.current.searchParams.get('conversation')).toBe('conv-2')
    expect(result.current.searchParams.get('tab')).toBe('compose')
    expect(result.current.activeId).toBe('conv-2')

    act(() => result.current.clear())

    expect(result.current.searchParams.get('conversation')).toBeNull()
    expect(result.current.searchParams.get('tab')).toBe('compose')
    expect(result.current.activeId).toBe('conv-1')
  })
})
