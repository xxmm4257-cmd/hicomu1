import type { Conversation } from './inbox'

type Listener = () => void

const listeners = new Map<string, Set<Listener>>()
const lastSignatures = new Map<string, string>()
let hydrated = false

function signatureOf(c: Conversation): string {
  const extra =
    c.kind === 'anon'
      ? `${c.revealed ? 1 : 0}:${c.hasPendingRequest ? 1 : 0}:${c.peerTags?.join(',') ?? ''}`
      : ''
  return `${c.lastAt}:${c.lastBody}:${c.unread}:${extra}`
}

/**
 * Notify active right-pane chat views (`DMChat`, `ChatRoom`, `AnonChat`) the exact
 * millisecond the left inbox SSE receives an updated snapshot for their conversation.
 * Prevents the jarring "left tab shows new message, right pane still empty" phase lag.
 */
export function emitInboxSnapshot(conversations: Conversation[]): void {
  const seen = new Set<string>()
  for (const conv of conversations) {
    seen.add(conv.id)
    const sig = signatureOf(conv)
    const prev = lastSignatures.get(conv.id)
    lastSignatures.set(conv.id, sig)
    if (hydrated && prev !== sig) {
      const subs = listeners.get(conv.id)
      if (subs) {
        for (const fn of subs) fn()
      }
    }
  }
  for (const id of [...lastSignatures.keys()]) {
    if (!seen.has(id)) lastSignatures.delete(id)
  }
  hydrated = true
}

export function subscribeConversationUpdate(conversationId: string, listener: Listener): () => void {
  let set = listeners.get(conversationId)
  if (!set) {
    set = new Set()
    listeners.set(conversationId, set)
  }
  set.add(listener)
  return () => {
    const current = listeners.get(conversationId)
    if (!current) return
    current.delete(listener)
    if (current.size === 0) listeners.delete(conversationId)
  }
}
