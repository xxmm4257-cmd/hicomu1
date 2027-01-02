import { apiError, assertSameOrigin, json } from '../../../lib/http'
import { requireUserFromRequest } from '../../../lib/session'
import { findUser } from '../../../lib/users'
import { listThreads, quoteExcerpt, sendDM } from '../../../lib/dm'
import { sendChatMessage } from '../../../lib/chat'
import { listCommunitiesForUser, getMembership } from '../../../lib/communities'

/**
 * Forward one message into one or more conversations.
 *
 * Scope (matches HC's model, narrowed for M1): text only, and only messages the caller
 * could already see. Images are deliberately out of scope — forwarding a 9-image post
 * duplicates every byte on disk, which is exactly the failure that once pushed HC's data
 * file to 85MB in six minutes.
 *
 * The forwarded body is prefixed with who wrote it, because a forwarded quote must never
 * be mistaken for the forwarder's own words.
 */
const MAX_TARGETS = 10
const MAX_BODY = 4000

type Target = { kind: 'dm'; threadId: string } | { kind: 'group'; spaceId: string }

function parseTargets(raw: unknown): Target[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_TARGETS) return null
  const out: Target[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') return null
    const { kind, id } = item as { kind?: unknown; id?: unknown }
    if (typeof id !== 'string' || !id) return null
    if (kind === 'dm') out.push({ kind: 'dm', threadId: id })
    else if (kind === 'group') out.push({ kind: 'group', spaceId: id })
    else return null
  }
  return out
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request)
  } catch {
    return apiError('forbidden_origin', '来源不合法', 403)
  }

  let user
  try {
    user = await requireUserFromRequest(request)
  } catch {
    return apiError('unauthorized', '未登录', 401)
  }

  let body: { body?: unknown; from?: unknown; targets?: unknown }
  try {
    const parsed = (await request.json()) as unknown
    if (!parsed || typeof parsed !== 'object') return apiError('invalid_input', '请求格式错误', 400)
    body = parsed as typeof body
  } catch {
    return apiError('invalid_input', '请求格式错误', 400)
  }

  if (typeof body.body !== 'string' || !body.body.trim()) return apiError('invalid_input', '内容为空', 400)
  if (body.body.length > MAX_BODY) return apiError('message_too_long', '内容过长', 400)
  const targets = parseTargets(body.targets)
  if (!targets) return apiError('invalid_input', '转发目标不合法', 400)

  // The attribution line is built here, from a name the CLIENT supplies — so it is
  // clamped and flattened rather than trusted. It is presentation, not a security
  // boundary: a lie in this field is the same as lying in the message body.
  const origin = typeof body.from === 'string' ? body.from.replace(/\s+/g, ' ').trim().slice(0, 64) : ''
  const text = origin ? `【转发自 ${origin}】\n${body.body.trim()}` : body.body.trim()
  if (text.length > MAX_BODY) return apiError('message_too_long', '内容过长', 400)

  let sent = 0
  const failed: string[] = []

  for (const target of targets) {
    try {
      if (target.kind === 'dm') {
        // Re-derive the peer from the thread the caller actually belongs to; never let a
        // caller name an arbitrary recipient.
        const threads = await listThreads(user.username)
        const thread = threads.find((item) => item.id === target.threadId)
        if (!thread) throw new Error('forbidden')
        const peer = thread.a === user.username ? thread.b : thread.a
        await sendDM({ from: user.username, to: peer, body: text })
      } else {
        const membership = await getMembership(target.spaceId, user.username)
        if (!membership) throw new Error('not_a_member')
        await sendChatMessage({ spaceId: target.spaceId, username: user.username, body: text })
      }
      sent += 1
    } catch {
      failed.push(target.kind === 'dm' ? target.threadId : target.spaceId)
    }
  }

  if (sent === 0) return apiError('forward_failed', '转发失败，没有可用的目标', 400)
  return json({ sent, failed }, { status: 201 })
}

/**
 * The list of places the caller may forward TO: their own DM threads and the communities
 * they belong to. `exclude` removes the conversation the message is being forwarded
 * FROM — offering the origin as a destination reads like a mistake.
 */
export async function GET(request: Request) {
  let user
  try {
    user = await requireUserFromRequest(request)
  } catch {
    return apiError('unauthorized', '未登录', 401)
  }

  const url = new URL(request.url)
  const excludeGroup = url.searchParams.get('excludeGroup')
  const excludeThread = url.searchParams.get('excludeThread')

  try {
    const [threads, communities] = await Promise.all([
      listThreads(user.username),
      listCommunitiesForUser(user.username),
    ])
    const dms = []
    for (const thread of threads) {
      if (thread.id === excludeThread) continue
      const peer = thread.a === user.username ? thread.b : thread.a
      const peerUser = await findUser(peer)
      dms.push({
        kind: 'dm' as const,
        id: thread.id,
        peer,
        name: peerUser?.displayName ?? peer,
        lastAt: thread.lastMessageAt,
      })
    }
    const groups = communities
      .filter((community) => community.id !== excludeGroup)
      .map((community) => ({
        kind: 'group' as const,
        id: community.id,
        name: community.name,
        lastAt: 0,
      }))
    return json({ targets: [...groups, ...dms] })
  } catch {
    return apiError('internal_error', '加载失败', 500)
  }
}

/** Exposed for tests: the exact attribution line the route would send. */
function forwardText(body: string, from: string): string {
  const origin = from.replace(/\s+/g, ' ').trim().slice(0, 64)
  return origin ? `【转发自 ${origin}】\n${body.trim()}` : body.trim()
}

// Keep the excerpt helper reachable from the forward panel's preview code.
export { quoteExcerpt }
