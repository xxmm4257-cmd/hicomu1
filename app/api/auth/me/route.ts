import { apiError, assertSameOrigin, json } from '../../../../lib/http'
import { userFromRequest } from '../../../../lib/session'
import { ensureHomeForUser, updateSpace } from '../../../../lib/communities'
import { publicUser, updateProfile } from '../../../../lib/users'

export async function GET(request: Request) {
  try {
    const user = await userFromRequest(request)
    if (!user) return apiError('unauthorized', '未登录', 401)
    return json({ user: publicUser(user) })
  } catch {
    return apiError('internal_error', '加载失败', 500)
  }
}

/** Edit 用户名 (displayName) / avatar colour. The image is uploaded through /api/avatars. */
export async function PATCH(request: Request) {
  try {
    assertSameOrigin(request)
  } catch {
    return apiError('forbidden_origin', '来源不合法', 403)
  }

  let actor
  try {
    actor = await userFromRequest(request)
    if (!actor) return apiError('unauthorized', '未登录', 401)
  } catch {
    return apiError('unauthorized', '未登录', 401)
  }

  let body: { displayName?: unknown; avatarColor?: unknown; signature?: unknown; tags?: unknown }
  try {
    const parsed = (await request.json()) as unknown
    if (!parsed || typeof parsed !== 'object') return apiError('invalid_input', '请求格式错误', 400)
    body = parsed as typeof body
  } catch {
    return apiError('invalid_input', '请求格式错误', 400)
  }

  try {
    const updated = await updateProfile(actor.username, {
      displayName: body.displayName,
      avatarColor: body.avatarColor,
      tags: body.tags,
    })
    if (typeof body.signature === 'string') {
      const nextIntro = body.signature.trim().slice(0, 200)
      const home = await ensureHomeForUser(actor.username, updated.displayName)
      await updateSpace(home.id, (space) => {
        space.intro = nextIntro
      })
    }
    return json({ user: publicUser(updated) })
  } catch (error) {
    const code = (error as Error).message
    if (code === 'invalid_display_name') return apiError(code, '用户名要 1-32 个字', 400)
    if (code === 'display_name_taken') return apiError(code, '用户名已被占用', 409)
    if (code === 'invalid_avatar_color') return apiError(code, '颜色不合规', 400)
    if (code === 'invalid_tags') return apiError(code, '个人 tag 格式不合规', 400)
    return apiError('internal_error', '保存失败', 500)
  }
}
