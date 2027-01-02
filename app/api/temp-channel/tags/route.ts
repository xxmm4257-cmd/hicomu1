import { apiError, assertSameOrigin, json } from '../../../../lib/http'
import { requireUserFromRequest } from '../../../../lib/session'
import { updateTempParticipantTags } from '../../../../lib/temp-channel'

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

  let body: { tags?: unknown; saveToProfile?: unknown }
  try {
    const parsed = (await request.json()) as unknown
    if (!parsed || typeof parsed !== 'object') return apiError('invalid_input', '请求格式错误', 400)
    body = parsed as { tags?: unknown; saveToProfile?: unknown }
  } catch {
    return apiError('invalid_input', '请求格式错误', 400)
  }

  try {
    const result = await updateTempParticipantTags({
      user,
      tags: body.tags,
      saveToProfile: body.saveToProfile === true,
    })
    return json({ ok: true, ...result })
  } catch (error) {
    const code = (error as Error).message
    if (code === 'invalid_tags') return apiError(code, 'tag 格式不对', 400)
    return apiError('internal_error', '更新 tag 失败，请稍后再试', 500)
  }
}
