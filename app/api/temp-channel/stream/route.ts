import { apiError } from '../../../../lib/http'
import { requireUserFromRequest } from '../../../../lib/session'
import { encodeEvent, startHeartbeat } from '../../../../lib/sse'
import {
  buildTempChannelSnapshot,
  connectTempChannelStream,
  projectTempMessage,
  type TempChannelEvent,
} from '../../../../lib/temp-channel'

export const dynamic = 'force-dynamic'

/**
 * Live SSE stream for the ephemeral temp channel.
 * Tracks presence while connected and pushes `snapshot`, `presence`, `message`,
 * and `extinguished` events without ever exposing real usernames.
 */
export async function GET(request: Request) {
  let user
  try {
    user = await requireUserFromRequest(request)
  } catch {
    return apiError('unauthorized', '请先登录再进入暂时频道', 401)
  }

  let cleanup: (() => void) | null = null

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false
      const safeEnqueue = (chunk: Uint8Array) => {
        if (closed) return
        try {
          controller.enqueue(chunk)
        } catch {
          closed = true
          cleanup?.()
        }
      }

      let disconnect: (() => void) | null = null
      let stopBeat: (() => void) | null = null
      const tearDown = () => {
        if (closed) return
        closed = true
        stopBeat?.()
        disconnect?.()
        try {
          controller.close()
        } catch {
          // Already closed
        }
      }
      cleanup = tearDown

      request.signal.addEventListener('abort', tearDown, { once: true })

      const onEvent = (event: TempChannelEvent) => {
        if (closed) return
        if (event.type === 'message') {
          safeEnqueue(
            encodeEvent('message', {
              message: projectTempMessage(event.message, user.username),
            }),
          )
        } else if (event.type === 'extinguished') {
          void buildTempChannelSnapshot(user).then((snap) => {
            safeEnqueue(encodeEvent('extinguished', snap))
          })
        } else if (event.type === 'presence') {
          void buildTempChannelSnapshot(user).then((snap) => {
            safeEnqueue(
              encodeEvent('presence', {
                roundId: snap.roundId,
                self: snap.self,
                participants: snap.participants,
                lamps: snap.lamps,
                dimming: snap.dimming,
              }),
            )
          })
        }
      }

      const conn = await connectTempChannelStream(user, onEvent)
      disconnect = conn.disconnect
      safeEnqueue(encodeEvent('snapshot', conn.snapshot))
      stopBeat = startHeartbeat(controller, tearDown)
    },
    cancel() {
      cleanup?.()
    },
  })

  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    },
  })
}
