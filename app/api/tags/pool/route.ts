import { apiError, json } from '../../../../lib/http'
import { requireUserFromRequest } from '../../../../lib/session'
import { sampleSiteTagPool } from '../../../../lib/tag-pool'

/**
 * Sample 4–12 reference tags from the unified site tag pool (real member tags +
 * temp-channel tags + cross-dimensional curated seeds). Strictly anonymous — never
 * reveals who authored any tag.
 */
export async function GET(request: Request) {
  try {
    await requireUserFromRequest(request)
  } catch {
    return apiError('unauthorized', '未登录', 401)
  }

  const url = new URL(request.url)
  const rawExclude = url.searchParams.get('exclude') ?? ''
  const exclude = rawExclude
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 60)
  const rawLimit = Number(url.searchParams.get('limit') ?? '6')
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(12, Math.floor(rawLimit))) : 6

  try {
    const tags = await sampleSiteTagPool({ exclude, limit })
    return json({ tags })
  } catch {
    return apiError('internal_error', '加载参考词失败', 500)
  }
}
