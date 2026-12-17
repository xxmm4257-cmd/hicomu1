import { apiError, json } from '../../../lib/http'
import { requireUserFromRequest } from '../../../lib/session'
import { listNotifications } from '../../../lib/notifications'

export async function GET(request: Request) {
  let user
  try {
    user = await requireUserFromRequest(request)
  } catch {
    return apiError('unauthorized', '未登录', 401)
  }

  try {
    const notifications = await listNotifications(user.username)
    const unread = notifications.reduce((sum, item) => (item.readAt === null ? sum + 1 : sum), 0)
    return json({ notifications, unread })
  } catch {
    return apiError('internal_error', '加载失败', 500)
  }
}
