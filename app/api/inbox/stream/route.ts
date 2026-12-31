import { requireUserFromRequest } from '../../../../lib/session'
import type { User } from '../../../../lib/types'
import { listInbox } from '../../../../lib/inbox'
import { encodeEvent, startHeartbeat } from '../../../../lib/sse'
import type { Conversation } from '../../../../lib/inbox'

export const dynamic = 'force-dynamic'

/**
 * Server-sent events for the message tab: unread counts, previews and timestamps stay
 * live without the page polling.
 *
 * The stream PUSHES A FULL SNAPSHOT every time anything changes, not a diff. The
 * payloads are small (a handful of conversations), and snapshots make the client
 * trivially correct — no apply/merge logic that can drift out of sync. HC's chat streams
 * taught the cost of getting this wrong: one missed decrement and a counter is wrong
 * forever.
 *
 * Change detection compares the fields the UI renders, so a read mark update that
 * changes nothing visible does not wake the client.
 */
export async function GET(request: Request) {
  let user: User
  try {
    user = await requireUserFromRequest(request)
  } catch {
    return new Response('Unauthorized', { status: 401 })
  }

  const encoder = new TextEncoder()

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false

      const stopHeartbeatRef: { current: (() => void) | null } = { current: null }
      const close = () => {
        if (closed) return
        closed = true
        stopHeartbeatRef.current?.()
        try {
          controller.close()
        } catch {
          // Already closed by the platform.
        }
      }

      let lastKey = ''

      const snapshotKey = (conversations: Conversation[]): string =>
        JSON.stringify(
          conversations.map((c) => [
            c.id,
            c.unread,
            c.lastAt,
            c.lastBody,
            c.pinned,
            c.muted,
            c.kind === 'anon' ? [c.revealed, c.hasPendingRequest, c.peerTags?.join(',') ?? null] : null,
          ]),
        )

      async function push() {
        if (closed) return
        try {
          const conversations = await listInbox(user.username)
          const key = snapshotKey(conversations)
          if (key === lastKey) return
          lastKey = key
          const unread = conversations.reduce(
            (sum, c) => (c.muted ? sum : sum + c.unread),
            0,
          )
          controller.enqueue(encodeEvent('inbox', { conversations, unread }))
        } catch {
          // A transient read failure must not kill the stream; the next tick retries.
        }
      }

      // First snapshot immediately — the client renders from this instead of an empty list.
      await push()

      stopHeartbeatRef.current = startHeartbeat(controller, close)

      // Poll the backing files at a responsive cadence and push only on change.
      const interval = setInterval(() => void push(), 1500)

      // The request's abort signal fires when the client disconnects.
      request.signal.addEventListener('abort', () => {
        clearInterval(interval)
        close()
      })
    },
  })

  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    },
  })
}
