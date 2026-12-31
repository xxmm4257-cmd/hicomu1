import { apiError, assertSameOrigin, json } from '@/lib/http'
import { requireUserFromRequest } from '@/lib/session'
import { getSpaceById } from '@/lib/communities'
import { getBlogPost } from '@/lib/blog'
import { setContentDriftBottle } from '@/lib/content'
import type { DriftBottleMode } from '@/lib/types'

export const dynamic = 'force-dynamic'

function parseMode(raw: unknown): DriftBottleMode | null {
  if (raw === 'none' || raw === 'named' || raw === 'anonymous') return raw
  return null
}

/**
 * Sets a blog post's drift-bottle mode (`none` | `named` | `anonymous`).
 * Author-only: lets a freshly published post join Explore's random flip pool
 * without publishing it into the public plaza list.
 */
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
    return apiError('unauthorized', '请先登录', 401)
  }

  let body: { spaceId?: unknown; postId?: unknown; mode?: unknown }
  try {
    const parsed = (await request.json()) as unknown
    if (!parsed || typeof parsed !== 'object') return apiError('invalid_input', '请求格式错误', 400)
    body = parsed as typeof body
  } catch {
    return apiError('invalid_input', '请求格式错误', 400)
  }

  const spaceId = typeof body.spaceId === 'string' ? body.spaceId.trim() : ''
  const postId = typeof body.postId === 'string' ? body.postId.trim() : ''
  const mode = parseMode(body.mode)
  if (!spaceId || !postId || !mode) {
    return apiError('invalid_input', '参数不完整', 400)
  }

  const space = await getSpaceById(spaceId)
  if (!space || space.hiddenAt) return apiError('not_found', '空间不存在', 404)

  const post = await getBlogPost(space.id, postId)
  if (!post || post.pluginId !== 'blog' || post.parentId || post.hiddenAt) {
    return apiError('not_found', '文章不存在', 404)
  }

  try {
    const updated = await setContentDriftBottle({
      community: space,
      item: post,
      actor: user,
      mode,
    })
    return json({ driftBottle: updated.driftBottle ?? 'none' })
  } catch (error) {
    if ((error as Error).message === 'forbidden') {
      return apiError('forbidden', '只有作者可以设置文章漂流瓶', 403)
    }
    return apiError('internal_error', '设置失败，请稍后再试', 500)
  }
}
