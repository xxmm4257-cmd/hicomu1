import { apiError, json } from '../../../lib/http'
import { requireUserFromRequest } from '../../../lib/session'
import { listEchoFeed } from '../../../lib/stay'

export async function GET(request: Request) {
  let user
  try {
    user = await requireUserFromRequest(request)
  } catch {
    return apiError('unauthorized', '未登录', 401)
  }

  try {
    const { events, unreadCount, companionText } = await listEchoFeed(user.username)
    return json({
      events,
      unreadCount,
      companionText,
      unread: unreadCount,
    })
  } catch {
    return apiError('internal_error', '加载失败', 500)
  }
}
