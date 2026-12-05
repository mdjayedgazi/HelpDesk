import { useMemo } from 'react'
import { useSearchParams } from 'react-router-dom'

import type { StaffConversation } from '../lib/types.ts'

/**
 * The shared list/conversation selection state for every staff messaging view.
 *
 * The `conversation` search parameter is the single source of truth so a deep
 * link always opens the same thread and the phone layout can switch between the
 * list and one conversation without viewport listeners. Desktop still falls
 * back to the first conversation when no id is present; the phone layout only
 * shows the panel when the parameter is set.
 */
export function useConversationSelection(conversations: StaffConversation[]) {
  const [searchParams, setSearchParams] = useSearchParams()
  const requested = searchParams.get('conversation')

  const activeId = useMemo(() => {
    if (requested && conversations.some((conversation) => conversation.id === requested)) {
      return requested
    }
    return conversations[0]?.id
  }, [requested, conversations])

  const select = (id: string) => {
    const next = new URLSearchParams(searchParams)
    next.set('conversation', id)
    setSearchParams(next, { replace: true })
  }

  const clear = () => {
    const next = new URLSearchParams(searchParams)
    next.delete('conversation')
    setSearchParams(next, { replace: true })
  }

  return {
    activeId,
    select,
    clear,
    showConversationOnMobile: Boolean(requested),
  }
}
