import { apiError, assertSameOrigin, json } from '../../../../lib/http'
import { requireUserFromRequest } from '../../../../lib/session'
import { postTempMessage, TEMP_MSG_MAX_LEN } from '../../../../lib/temp-channel'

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

  let body: { body?: unknown }
  try {
    const parsed = (await request.json()) as unknown
    if (!parsed || typeof parsed !== 'object') return apiError('invalid_input', '请求格式错误', 400)
    body = parsed as { body?: unknown }
  } catch {
    return apiError('invalid_input', '请求格式错误', 400)
  }

  if (typeof body.body !== 'string') {
    return apiError('empty_message', '消息不能为空', 400)
  }

  try {
    const result = await postTempMessage({ user, body: body.body })
    return json({ ok: true, ...result }, { status: 201 })
  } catch (error) {
    const code = (error as Error).message
    if (code === 'empty_message') return apiError(code, '写点什么再发送吧', 400)
    if (code === 'message_too_long') {
      return apiError(code, `单条消息最多 ${TEMP_MSG_MAX_LEN} 字`, 400)
    }
    if (code === 'rate_limited') return apiError(code, '慢一点，歇一秒再发', 429)
    return apiError('internal_error', '发送失败，请稍后再试', 500)
  }
}
