import { apiError, assertSameOrigin, json } from '../../../../../../lib/http'
import { requireUserFromRequest } from '../../../../../../lib/session'
import { getCommunityById, getMembership } from '../../../../../../lib/communities'
import { assertPluginEnabled } from '../../../../../../lib/plugins/host'
import { loadContent } from '../../../../../../lib/content'
import { canViewContent } from '../../../../../../lib/visibility'
import { setLiked } from '../../../../../../lib/blog-social'
import { publicBlogReadable } from '../../../../../../lib/blog'
import { addNotification, removeUnreadLikeNotification } from '../../../../../../lib/notifications'

/** Like/unlike one blog post; only members who can actually read it may react. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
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
  let body: { contentId?: unknown; action?: unknown }
  try {
    const parsed = (await request.json()) as unknown
    if (!parsed || typeof parsed !== 'object') return apiError('invalid_input', '请求格式错误', 400)
    body = parsed as typeof body
  } catch {
    return apiError('invalid_input', '请求格式错误', 400)
  }
  const contentId = typeof body.contentId === 'string' ? body.contentId : ''
  if (!contentId || (body.action !== 'like' && body.action !== 'unlike')) {
    return apiError('invalid_input', '请求格式错误', 400)
  }

  const { id } = await context.params
  const community = await getCommunityById(id)
  if (!community || community.hiddenAt) return apiError('not_found', '社区不存在', 404)
  const membership = await getMembership(id, user.username)
  try {
    await assertPluginEnabled(id, 'blog')
  } catch {
    return apiError('plugin_disabled', '插件未启用', 404)
  }
  const post = (await loadContent(id, 'blog')).find((item) => item.id === contentId && !item.parentId)
  if (!post || post.hiddenAt) return apiError('not_found', '文章不存在', 404)
  // Public readers may like a public post without joining; members keep the old rules.
  const readable = membership
    ? canViewContent(post, user)
    : publicBlogReadable(community, membership, post)
  if (!readable) return apiError('not_found', '文章不存在', 404)

  const result = await setLiked({
    spaceId: id,
    postId: contentId,
    username: user.username,
    liked: body.action === 'like',
  })
  if (post.authorUsername && post.authorUsername !== user.username) {
    try {
      if (body.action === 'like') {
        await addNotification({
          kind: 'blog_like',
          recipient: post.authorUsername,
          actor: user.username,
          spaceId: community.id,
          spaceSlug: community.slug,
          spaceName: community.name,
          postId: post.id,
          postTitle: post.title ?? '无标题文章',
        })
      } else {
        await removeUnreadLikeNotification({
          recipient: post.authorUsername,
          actor: user.username,
          postId: post.id,
        })
      }
    } catch {
      // Notification delivery should not fail the like itself.
    }
  }
  return json(result)
}
