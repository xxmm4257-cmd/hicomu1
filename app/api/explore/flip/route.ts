import { apiError, json } from '@/lib/http'
import { requireUserFromRequest } from '@/lib/session'
import { pickExploreFlipSlice } from '@/lib/explore-flip'

export const dynamic = 'force-dynamic'

/**
 * GET /api/explore/flip?exclude=k1,k2,...
 * Draws one random slice from the site-wide Explore pool
 * (homes, article drift bottles, public Q&A, mounted community plugins).
 */
export async function GET(request: Request) {
  let viewer
  try {
    viewer = await requireUserFromRequest(request)
  } catch {
    return apiError('unauthorized', '请先登录', 401)
  }
  const url = new URL(request.url)
  const rawExclude = url.searchParams.get('exclude') ?? ''
  const excludeKeys = rawExclude
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(-80)

  try {
    const result = await pickExploreFlipSlice({ viewer, excludeKeys })
    return json(result)
  } catch {
    return apiError('internal_error', '暂时无法抽取内容，请稍后再试', 500)
  }
}
