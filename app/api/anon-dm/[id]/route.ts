import { apiError, assertSameOrigin, json } from '../../../../lib/http'
import { requireUserFromRequest } from '../../../../lib/session'
import {
  ANON_BODY_MAX,
  dismissAnonTagRequest,
  getAnonThread,
  hideAnonThread,
  recallAnonMessage,
  requestAnonFriend,
  requestAnonTagReveal,
  respondAnonFriend,
  sendAnonMessage,
  setAnonTagReveal,
} from '../../../../lib/anon-dm'

export const dynamic = 'force-dynamic'

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  let user
  try {
    user = await requireUserFromRequest(request)
  } catch {
    return apiError('unauthorized', '未登录', 401)
  }

  const { id } = await context.params
  try {
    const thread = await getAnonThread({ threadId: id, viewer: user.username, markRead: true })
    return json({ thread })
  } catch (error) {
    if ((error as Error).message === 'not_found') return apiError('not_found', '会话不存在', 404)
    return apiError('internal_error', '加载失败', 500)
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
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

  const { id } = await context.params
  let body: { body?: unknown }
  try {
    const parsed = (await request.json()) as unknown
    if (!parsed || typeof parsed !== 'object') return apiError('invalid_input', '请求格式错误', 400)
    body = parsed as typeof body
  } catch {
    return apiError('invalid_input', '请求格式错误', 400)
  }

  if (typeof body.body !== 'string') return apiError('empty_message', '消息不能为空', 400)

  try {
    const result = await sendAnonMessage({
      threadId: id,
      viewer: user.username,
      body: body.body,
    })
    return json(result, { status: 201 })
  } catch (error) {
    const code = (error as Error).message
    if (code === 'not_found') return apiError(code, '会话不存在', 404)
    if (code === 'empty_message') return apiError(code, '消息不能为空', 400)
    if (code === 'message_too_long') return apiError(code, `消息不能超过 ${ANON_BODY_MAX} 字`, 400)
    return apiError('internal_error', '发送失败', 500)
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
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

  const { id } = await context.params
  let body: {
    action?: unknown
    messageId?: unknown
    revealed?: unknown
    accept?: unknown
  }
  try {
    const parsed = (await request.json()) as unknown
    if (!parsed || typeof parsed !== 'object') return apiError('invalid_input', '请求格式错误', 400)
    body = parsed as typeof body
  } catch {
    return apiError('invalid_input', '请求格式错误', 400)
  }

  try {
    switch (body.action) {
      case 'recall': {
        if (typeof body.messageId !== 'string' || !body.messageId) {
          return apiError('invalid_input', '缺少消息 ID', 400)
        }
        const thread = await recallAnonMessage({
          threadId: id,
          viewer: user.username,
          messageId: body.messageId,
        })
        return json({ thread })
      }
      case 'tag_reveal': {
        const thread = await setAnonTagReveal({
          threadId: id,
          viewer: user.username,
          revealed: body.revealed === true,
        })
        return json({ thread })
      }
      case 'tag_request': {
        const thread = await requestAnonTagReveal({ threadId: id, viewer: user.username })
        return json({ thread })
      }
      case 'tag_dismiss': {
        const thread = await dismissAnonTagRequest({ threadId: id, viewer: user.username })
        return json({ thread })
      }
      case 'friend_request': {
        const thread = await requestAnonFriend({ threadId: id, viewer: user.username })
        return json({ thread })
      }
      case 'friend_respond': {
        const thread = await respondAnonFriend({
          threadId: id,
          viewer: user.username,
          accept: body.accept === true,
        })
        return json({ thread })
      }
      default:
        return apiError('invalid_input', '未知操作', 400)
    }
  } catch (error) {
    const code = (error as Error).message
    if (code === 'not_found' || code === 'message_not_found') {
      return apiError(code, '对象不存在', 404)
    }
    if (code === 'forbidden') return apiError(code, '无权操作', 403)
    if (code === 'recall_expired') return apiError(code, '超过 5 分钟无法撤回', 409)
    return apiError('internal_error', '操作失败', 500)
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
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

  const { id } = await context.params
  try {
    await hideAnonThread({ threadId: id, viewer: user.username })
    return json({ ok: true })
  } catch (error) {
    if ((error as Error).message === 'not_found') return apiError('not_found', '会话不存在', 404)
    return apiError('internal_error', '移除失败', 500)
  }
}
