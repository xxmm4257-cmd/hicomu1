import { apiError, json } from '../../../../lib/http'
import { requireUserFromRequest } from '../../../../lib/session'
import { pickNextRoamHome } from '../../../../lib/roam'

export async function GET(request: Request) {
  let user
  try {
    user = await requireUserFromRequest(request)
  } catch {
    return apiError('unauthorized', '未登录', 401)
  }

  const url = new URL(request.url)
  const rawExclude = url.searchParams.get('exclude') ?? ''
  const excludeSlugs = rawExclude
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 60)

  try {
    const result = await pickNextRoamHome({ viewer: user, excludeSlugs })
    return json(result)
  } catch {
    return apiError('internal_error', '加载失败', 500)
  }
}
