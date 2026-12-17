import { apiError, assertSameOrigin, json } from '../../../../lib/http'
import { requireUserFromRequest } from '../../../../lib/session'
import { markNotificationsRead } from '../../../../lib/notifications'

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

  let ids: string[] | undefined
  try {
    const raw = (await request.json().catch(() => ({}))) as { ids?: unknown }
    if (Array.isArray(raw?.ids)) {
      ids = raw.ids.filter((item): item is string => typeof item === 'string' && item.length > 0)
    }
  } catch {
    // Empty body means mark all as read.
  }

  try {
    const unread = await markNotificationsRead(user.username, ids)
    return json({ ok: true, unread })
  } catch {
    return apiError('internal_error', '操作失败', 500)
  }
}
