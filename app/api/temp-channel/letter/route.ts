import { apiError, assertSameOrigin, json } from '../../../../lib/http'
import { requireUserFromRequest } from '../../../../lib/session'
import { ANON_BODY_MAX } from '../../../../lib/anon-dm'
import { sendTempChannelLetter } from '../../../../lib/temp-channel'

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

  let body: {
    roundId?: unknown
    targetEphemeralId?: unknown
    body?: unknown
    revealMyTags?: unknown
  }
  try {
    const parsed = (await request.json()) as unknown
    if (!parsed || typeof parsed !== 'object') return apiError('invalid_input', '请求格式错误', 400)
    body = parsed as typeof body
  } catch {
    return apiError('invalid_input', '请求格式错误', 400)
  }

  const roundId = typeof body.roundId === 'string' ? body.roundId.trim() : ''
  const targetEphemeralId =
    typeof body.targetEphemeralId === 'string' ? body.targetEphemeralId.trim() : ''
  if (!roundId || !targetEphemeralId) {
    return apiError('invalid_input', '缺少收信对象信息', 400)
  }
  if (typeof body.body !== 'string') {
    return apiError('empty_message', '信件内容不能为空', 400)
  }

  try {
    const thread = await sendTempChannelLetter({
      fromUsername: user.username,
      roundId,
      targetEphemeralId,
      body: body.body,
      revealMyTags: body.revealMyTags === true,
    })
    return json({ ok: true, thread }, { status: 201 })
  } catch (error) {
    const code = (error as Error).message
    if (code === 'round_extinguished') {
      return apiError(code, '刚才那一轮已经熄灯散场了，没法再寄出信件', 410)
    }
    if (code === 'not_in_channel') {
      return apiError(code, '请先进入当前暂时频道', 403)
    }
    if (code === 'participant_gone') {
      return apiError(code, '对方已经离开这一轮了', 404)
    }
    if (code === 'cannot_dm_self') return apiError(code, '不能给自己寄匿名信', 400)
    if (code === 'anon_disabled') return apiError(code, '对方暂不接收匿名信', 403)
    if (code === 'empty_message') return apiError(code, '信件内容不能为空', 400)
    if (code === 'message_too_long') {
      return apiError(code, `内容不能超过 ${ANON_BODY_MAX} 字`, 400)
    }
    return apiError('internal_error', '寄出失败，请稍后再试', 500)
  }
}
