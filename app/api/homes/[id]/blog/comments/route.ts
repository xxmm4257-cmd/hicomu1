import { apiError, assertSameOrigin, json } from '../../../../../../lib/http'
import { requireUserFromRequest } from '../../../../../../lib/session'
import { getHomeById } from '../../../../../../lib/homes'
import { assertPluginEnabled } from '../../../../../../lib/plugins/host'
import { loadContent } from '../../../../../../lib/content'
import { canViewContent, homeAccess } from '../../../../../../lib/visibility'
import { createBlogComment } from '../../../../../../lib/blog'
import { addNotification } from '../../../../../../lib/notifications'
import { addNoteEchoEvent } from '../../../../../../lib/stay'

/** Post a comment on a Home blog article (owner, friends for `friends` homes, or any signed-in user for `public` homes). */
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
  let body: { postId?: unknown; body?: unknown; anonymous?: unknown }
  try {
    const parsed = (await request.json()) as unknown
    if (!parsed || typeof parsed !== 'object') return apiError('invalid_input', '请求格式错误', 400)
    body = parsed as typeof body
  } catch {
    return apiError('invalid_input', '请求格式错误', 400)
  }
  const postId = typeof body.postId === 'string' ? body.postId : ''
  if (!postId) return apiError('invalid_input', '缺少文章', 400)
  if (typeof body.body !== 'string' || !body.body.trim()) return apiError('invalid_input', '评论不能为空', 400)

  const { id } = await context.params
  const home = await getHomeById(id)
  if (!home || home.hiddenAt) return apiError('not_found', '空间不存在', 404)
  if ((await homeAccess(home, user)) === 'none') return apiError('not_found', '文章不存在', 404)

  let plugin
  try {
    plugin = await assertPluginEnabled(id, 'blog')
  } catch {
    return apiError('plugin_disabled', '插件未启用', 404)
  }
  const post = (await loadContent(id, 'blog')).find((item) => item.id === postId && !item.parentId)
  if (!post || post.hiddenAt || !canViewContent(post, user)) {
    return apiError('not_found', '文章不存在', 404)
  }

  const anonymous = body.anonymous === true

  try {
    const item = await createBlogComment({
      community: home,
      plugin,
      author: user,
      post,
      viewer: user,
      membership: null,
      body: body.body,
      anonymous,
    })
    if (post.authorUsername && post.authorUsername !== user.username) {
      try {
        const excerpt = body.body.replace(/\s+/g, ' ').trim().slice(0, 100)
        if (anonymous) {
          await addNoteEchoEvent({
            recipientUserId: post.authorUsername,
            actorUserId: user.username,
            isAnonymous: true,
            targetType: 'post',
            targetId: post.id,
            targetTitle: post.title ?? '无标题文章',
            targetHref: `/h/${encodeURIComponent(home.slug)}/blog/${encodeURIComponent(post.id)}#comment-${encodeURIComponent(item.id)}`,
            excerpt,
            now: item.createdAt,
          })
        } else {
          await addNotification({
            kind: 'blog_comment',
            recipient: post.authorUsername,
            actor: user.username,
            spaceId: home.id,
            spaceKind: 'home',
            spaceSlug: home.slug,
            spaceName: home.name,
            postId: post.id,
            postTitle: post.title ?? '无标题文章',
            commentId: item.id,
            commentExcerpt: excerpt,
            createdAt: item.createdAt,
          })
        }
      } catch {
        // Notification delivery should not fail the comment itself.
      }
    }
    return json({ item }, { status: 201 })
  } catch (error) {
    const code = (error as Error).message
    if (code === 'empty_content') return apiError('invalid_input', '评论不能为空', 400)
    if (code === 'content_too_long') return apiError(code, '评论太长', 400)
    if (code === 'forbidden') return apiError('forbidden', '没有权限', 403)
    return apiError('internal_error', '发表失败', 500)
  }
}
