import { apiError, assertSameOrigin, json } from '../../../../lib/http'
import { requireUserFromRequest } from '../../../../lib/session'
import { listDMMessagesPage, listThreads, markThreadRead, markThreadReadUpTo, recallDMMessage, sendDM } from '../../../../lib/dm'
import { parseQuote } from '../../../../lib/quote'

export const dynamic = 'force-dynamic'

function dmError(error: unknown): Response {
  const code = (error as Error).message
  if (code === 'empty_message') return apiError(code, '消息为空', 400)
  if (code === 'message_too_long') return apiError(code, '消息过长', 400)
  if (code === 'invalid_media' || code === 'too_many_media') return apiError(code, '图片不合规', 400)
  if (code === 'quote_too_long') return apiError(code, '引用内容过长', 400)
  if (code === 'cannot_dm_self') return apiError(code, '不能给自己发消息', 400)
  if (code === 'dm_not_allowed') return apiError(code, '你们还不能私聊', 403)
  if (code === 'user_not_found') return apiError(code, '用户不存在', 404)
  if (code === 'message_not_found') return apiError(code, '消息不存在', 404)
  if (code === 'forbidden') return apiError(code, '只能撤回自己发送的消息', 403)
  if (code === 'recall_expired') return apiError(code, '发送超过 5 分钟，无法撤回', 400)
  return apiError('internal_error', '操作失败', 500)
}

export async function GET(request: Request, context: { params: Promise<{ threadId: string }> }) {
  let user
  try {
    user = await requireUserFromRequest(request)
  } catch {
    return apiError('unauthorized', '未登录', 401)
  }

  try {
    const { threadId } = await context.params
    const url = new URL(request.url)
    const before = url.searchParams.get('before')
    const requestedLimit = Number(url.searchParams.get('limit'))
    const page = await listDMMessagesPage({
      threadId,
      viewer: user.username,
      beforeMessageId: before,
      limit: Number.isFinite(requestedLimit) && requestedLimit > 0 ? requestedLimit : undefined,
    })
    return json({ messages: page.messages, hasMore: page.hasMore })
  } catch (error) {
    const code = (error as Error).message
    if (code === 'forbidden') return apiError('forbidden', '无权查看', 403)
    if (code === 'message_not_found') return apiError(code, '消息不存在', 400)
    return apiError('internal_error', '加载失败', 500)
  }
}

export async function POST(request: Request, context: { params: Promise<{ threadId: string }> }) {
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

  try {
    const { threadId } = await context.params
    const threads = await listThreads(user.username)
    const thread = threads.find((item) => item.id === threadId)
    if (!thread) return apiError('forbidden', '无权发送', 403)
    // Empty body is allowed only when the message carries images; `sendDM` enforces that.
    if (typeof body.body !== 'string') return apiError('invalid_input', '消息格式不正确', 400)

    const quote = parseQuote(body.quote)
    if (quote === 'invalid') return apiError('invalid_input', '引用格式不正确', 400)

    const peer = thread.a === user.username ? thread.b : thread.a
    const message = await sendDM({
      from: user.username,
      to: peer,
      body: body.body,
      media: body.media,
      quote,
    })
    return json({ message }, { status: 201 })
  } catch (error) {
    return dmError(error)
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ threadId: string }> }) {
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
    body = parsed && typeof parsed === 'object' ? (parsed as typeof body) : {}
  } catch {
    body = {}
  }

  try {
    const { threadId } = await context.params
    if (typeof body.upTo === 'string' && body.upTo) {
      const at = await markThreadReadUpTo(threadId, user.username, body.upTo)
      return json({ ok: true, readAt: at })
    }
    await markThreadRead(threadId, user.username)
    return json({ ok: true })
  } catch (error) {
    if ((error as Error).message === 'forbidden') return apiError('forbidden', '无权操作', 403)
    return apiError('internal_error', '操作失败', 500)
  }
}

/** Recall one's own DM message within 5 minutes of sending. */
export async function DELETE(request: Request, context: { params: Promise<{ threadId: string }> }) {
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

  try {
    const { threadId } = await context.params
    const message = await recallDMMessage({ threadId, username: user.username, messageId })
    return json({ message })
  } catch (error) {
    return dmError(error)
  }
}
