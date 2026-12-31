import { apiError, assertSameOrigin, json } from '../../../../../lib/http'
import { requireUserFromRequest } from '../../../../../lib/session'
import { getCommunityById } from '../../../../../lib/communities'
import {
  listChatMessagesPage,
  markChatRead,
  markChatReadUpTo,
  recallChatMessage,
  sendChatMessage,
  unreadCount,
  unreadMentions,
} from '../../../../../lib/chat'
import { parseQuote } from '../../../../../lib/quote'
import type { Space } from '../../../../../lib/types'

export const dynamic = 'force-dynamic'

/** A private community looks non-existent to outsiders; other visibilities read as 403. */
function memberError(community: Space): Response {
  return community.visibility === 'private'
    ? apiError('not_found', '社区不存在', 404)
    : apiError('not_a_member', '不是成员', 403)
}

function chatError(error: unknown, community: Space | null): Response {
  const code = (error as Error).message
  if (code === 'not_a_member') return community ? memberError(community) : apiError('not_a_member', '不是成员', 403)
  if (code === 'empty_message' || code === 'message_too_long') return apiError(code, '消息不合规', 400)
  if (code === 'invalid_media' || code === 'too_many_media') return apiError(code, '图片不合规', 400)
  if (code === 'message_not_found') return apiError(code, '消息不存在', 404)
  if (code === 'forbidden') return apiError(code, '只能撤回自己发送的消息', 403)
  if (code === 'recall_expired') return apiError(code, '发送超过 5 分钟，无法撤回', 400)
  if (code === 'quote_too_long') return apiError(code, '引用内容过长', 400)
  if (code === 'invalid_community_id') return apiError('not_found', '社区不存在', 404)
  return apiError('internal_error', '操作失败', 500)
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  let user
  try {
    user = await requireUserFromRequest(request)
  } catch {
    return apiError('unauthorized', '未登录', 401)
  }

  let community: Space | null = null
  try {
    const { id } = await context.params
    community = await getCommunityById(id)
    if (!community || community.hiddenAt) return apiError('not_found', '社区不存在', 404)
    const url = new URL(request.url)
    const before = url.searchParams.get('before')
    const requestedLimit = Number(url.searchParams.get('limit'))
    const page = await listChatMessagesPage({
      spaceId: id,
      username: user.username,
      beforeMessageId: before,
      limit: Number.isFinite(requestedLimit) && requestedLimit > 0 ? requestedLimit : undefined,
    })
    const unread = await unreadCount({ spaceId: id, username: user.username })
    const mentions = await unreadMentions({ spaceId: id, username: user.username })
    return json({ messages: page.messages, hasMore: page.hasMore, unread, mentions })
  } catch (error) {
    return chatError(error, community)
  }
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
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

  let body: { body?: unknown; media?: unknown; quote?: unknown }
  try {
    const parsed = (await request.json()) as unknown
    if (!parsed || typeof parsed !== 'object') return apiError('invalid_input', '请求格式错误', 400)
    body = parsed as typeof body
  } catch {
    return apiError('invalid_input', '请求格式错误', 400)
  }

  let community: Space | null = null
  try {
    const { id } = await context.params
    community = await getCommunityById(id)
    if (!community || community.hiddenAt) return apiError('not_found', '社区不存在', 404)
    // Empty body is allowed only when the message carries images; the lib enforces that.
    if (typeof body.body !== 'string') return apiError('invalid_input', '消息格式不正确', 400)
    const quote = parseQuote(body.quote)
    if (quote === 'invalid') return apiError('invalid_input', '引用格式不正确', 400)
    const message = await sendChatMessage({
      spaceId: id,
      username: user.username,
      body: body.body,
      media: body.media,
      quote,
    })
    return json({ message }, { status: 201 })
  } catch (error) {
    return chatError(error, community)
  }
}

/** Mark the room read for this member. */
export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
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
  let body: { upTo?: unknown }
  try {
    const parsed = (await request.json().catch(() => ({}))) as unknown
    if (parsed && typeof parsed === 'object') body = parsed as typeof body
    else body = {}
  } catch {
    body = {}
  }

  let community: Space | null = null
  try {
    const { id } = await context.params
    community = await getCommunityById(id)
    if (!community || community.hiddenAt) return apiError('not_found', '社区不存在', 404)
    if (typeof body.upTo === 'string' && body.upTo) {
      // One deliberate "I jumped here" action — not one acknowledgement per message.
      const at = await markChatReadUpTo({ spaceId: id, username: user.username, messageId: body.upTo })
      return json({ ok: true, readAt: at })
    }
    await markChatRead({ spaceId: id, username: user.username })
    return json({ ok: true })
  } catch (error) {
    return chatError(error, community)
  }
}

/** Recall one's own message within 5 minutes of sending. */
export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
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

  const url = new URL(request.url)
  let messageId = url.searchParams.get('messageId') ?? ''
  if (!messageId) {
    try {
      const parsed = (await request.json().catch(() => ({}))) as { messageId?: unknown }
      if (typeof parsed?.messageId === 'string') messageId = parsed.messageId
    } catch {
      // Ignore invalid body; checked below.
    }
  }
  if (!messageId) return apiError('invalid_input', '缺少消息 ID', 400)

  let community: Space | null = null
  try {
    const { id } = await context.params
    community = await getCommunityById(id)
    if (!community || community.hiddenAt) return apiError('not_found', '社区不存在', 404)
    const message = await recallChatMessage({ spaceId: id, username: user.username, messageId })
    return json({ message })
  } catch (error) {
    return chatError(error, community)
  }
}
