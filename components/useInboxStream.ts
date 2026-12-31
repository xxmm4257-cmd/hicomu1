'use client'

import { useCallback, useEffect, useState } from 'react'
import type { Conversation } from '@/lib/inbox'
import { emitInboxSnapshot } from '@/lib/inbox-events'

/**
 * Same ordering as the server's `sortConversations` in `lib/inbox.ts`: pinned first,
 * then most recent. Kept local because importing that module would pull server-only
 * filesystem code into the client bundle.
 */
function sortConversations(list: Conversation[]): Conversation[] {
  return [...list].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
    return b.lastAt - a.lastAt
  })
}

function flipped(conversation: Conversation, field: 'pinned' | 'muted'): Conversation {
  return field === 'pinned'
    ? { ...conversation, pinned: !conversation.pinned }
    : { ...conversation, muted: !conversation.muted }
}

/**
 * Live inbox state over SSE.
 *
 * The server pushes a full snapshot whenever anything the UI renders changes; the client
 * just replaces its state. No merge logic, nothing to drift — the bug class where a read
 * mark lands but the badge never clears lived exactly in that kind of merge code.
 *
 * Falls back to nothing on error: the server-rendered list stays visible, and
 * EventSource retries on its own.
 */
export function useInboxStream(initial: Conversation[], initialUnread: number) {
  const [conversations, setConversations] = useState(initial)
  const [unread, setUnread] = useState(initialUnread)

  useEffect(() => {
    const source = new EventSource('/api/inbox/stream')
    source.addEventListener('inbox', (event) => {
      try {
        const data = JSON.parse((event as MessageEvent).data) as {
          conversations: Conversation[]
          unread: number
        }
        setConversations(data.conversations)
        setUnread(data.unread)
        emitInboxSnapshot(data.conversations)
      } catch {
        // A malformed frame is skipped; the next snapshot replaces everything anyway.
      }
    })
    return () => source.close()
  }, [])

  /**
   * Flip one pin/mute flag locally, now.
   *
   * The POST is authoritative and the next SSE snapshot replaces this state anyway, so
   * this is a pure optimistic echo. Pin/unpin used to wait for `router.refresh()`, which
   * re-ran the whole inbox read (every community's chat file) before the row moved —
   * several seconds on a busy account.
   */
  const toggleLocal = useCallback((id: string, field: 'pinned' | 'muted') => {
    setConversations((current) =>
      sortConversations(current.map((conversation) => (conversation.id === id ? flipped(conversation, field) : conversation))),
    )
  }, [])

  return { conversations, unread, toggleLocal }
}
