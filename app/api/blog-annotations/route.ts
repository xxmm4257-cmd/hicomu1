import { apiError, assertSameOrigin, json } from '../../../lib/http'
import { requireUserFromRequest } from '../../../lib/session'
import { getMembership, getSpaceById } from '../../../lib/communities'
import { getBlogPost, publicBlogReadable } from '../../../lib/blog'
import { canViewContent, homeAccess } from '../../../lib/visibility'
import { isSiteAdmin } from '../../../lib/users'
import {
  BLOG_ANNOTATION_MAX_LEN,
  addBlogAnnotation,
  eraseBlogAnnotation,
  listBlogAnnotations,
} from '../../../lib/blog-annotations'
import { addNoteEchoEvent } from '../../../lib/stay'
import type { Membership, Space, User } from '../../../lib/types'

export const dynamic = 'force-dynamic'

async function resolveReadablePost(
  spaceId: string,
  postId: string,
  viewer: User | null,
): Promise<{
  space: Space
  post: NonNullable<Awaited<ReturnType<typeof getBlogPost>>>
  membership: Membership | null
  canModerate: boolean
} | null> {
  const space = await getSpaceById(spaceId)
  if (!space || space.hiddenAt) return null
  const post = await getBlogPost(space.id, postId)
  if (!post || post.pluginId !== 'blog' || post.parentId) return null

  const membership =
    space.kind === 'community' && viewer ? await getMembership(space.id, viewer.username) : null
  const canModerate = Boolean(
    isSiteAdmin(viewer) ||
      (space.kind === 'home' && viewer && space.ownerUsername === viewer.username) ||
      (membership && (membership.role === 'owner' || membership.role === 'admin')),
  )
  if (post.hiddenAt && !canModerate) return null

  let readable = false
  if (post.driftBottle && post.driftBottle !== 'none' && !post.hiddenAt) {
    readable = true
  } else if (space.kind === 'home') {
    const access = await homeAccess(space, viewer)
    readable = access !== 'none' && (post.visibility !== 'author' || access === 'owner')
  } else if (membership) {
    readable = Boolean(viewer) && canViewContent(post, viewer!)
  } else {
    readable = publicBlogReadable(space, null, post)
  }
  if (!readable) return null

  return { space, post, membership, canModerate }
}

export async function GET(request: Request) {
  let viewer
  try {
    viewer = await requireUserFromRequest(request)
  } catch {
    return apiError('unauthorized', '请先登录', 401)
  }
  const url = new URL(request.url)
  const spaceId = url.searchParams.get('spaceId')?.trim() ?? ''
  const postId = url.searchParams.get('postId')?.trim() ?? ''
  if (!spaceId || !postId) return apiError('invalid_input', '缺少参数', 400)

  const resolved = await resolveReadablePost(spaceId, postId, viewer)
  if (!resolved) return apiError('not_found', '文章不存在', 404)

  try {
    const annotations = await listBlogAnnotations({
      spaceId: resolved.space.id,
      postId: resolved.post.id,
      postAuthorUsername: resolved.post.authorUsername,
      viewerUsername: viewer.username,
      canModerate: resolved.canModerate,
    })
    return json({ annotations })
  } catch {
    return apiError('internal_error', '加载失败', 500)
  }
}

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
    return apiError('unauthorized', '请先登录后再添加批注', 401)
  }

  let body: {
    spaceId?: unknown
    postId?: unknown
    paragraphIndex?: unknown
    quote?: unknown
    quotePrefix?: unknown
    quoteSuffix?: unknown
    quoteOffset?: unknown
    body?: unknown
    anonymous?: unknown
    font?: unknown
  }
  try {
    const parsed = (await request.json()) as unknown
    if (!parsed || typeof parsed !== 'object') return apiError('invalid_input', '请求格式错误', 400)
    body = parsed as typeof body
  } catch {
    return apiError('invalid_input', '请求格式错误', 400)
  }

  const spaceId = typeof body.spaceId === 'string' ? body.spaceId.trim() : ''
  const postId = typeof body.postId === 'string' ? body.postId.trim() : ''
  if (!spaceId || !postId) return apiError('invalid_input', '缺少参数', 400)
  if (typeof body.body !== 'string') return apiError('empty_body', '写点什么再落笔吧', 400)
  if (typeof body.paragraphIndex !== 'number') {
    return apiError('invalid_paragraph', '段落位置无效', 400)
  }

  const resolved = await resolveReadablePost(spaceId, postId, user)
  if (!resolved) return apiError('not_found', '文章不存在', 404)

  try {
    const annotation = await addBlogAnnotation({
      spaceId: resolved.space.id,
      postId: resolved.post.id,
      paragraphIndex: body.paragraphIndex,
      ...(typeof body.quote === 'string' ? { quote: body.quote } : {}),
      ...(typeof body.quotePrefix === 'string' ? { quotePrefix: body.quotePrefix } : {}),
      ...(typeof body.quoteSuffix === 'string' ? { quoteSuffix: body.quoteSuffix } : {}),
      ...(typeof body.quoteOffset === 'number' ? { quoteOffset: body.quoteOffset } : {}),
      body: body.body,
      anonymous: body.anonymous === true,
      font: body.font,
      authorUsername: user.username,
      authorDisplayName: user.displayName,
      postAuthorUsername: resolved.post.authorUsername,
      canModerate: resolved.canModerate,
    })
    if (resolved.post.authorUsername && resolved.post.authorUsername !== user.username) {
      const prefix = resolved.space.kind === 'home' ? '/h' : '/c'
      const targetHref = `${prefix}/${encodeURIComponent(resolved.space.slug)}/blog/${encodeURIComponent(resolved.post.id)}`
      await addNoteEchoEvent({
        recipientUserId: resolved.post.authorUsername,
        actorUserId: user.username,
        isAnonymous: body.anonymous === true,
        targetType: 'post',
        targetId: resolved.post.id,
        targetTitle: resolved.post.title ?? '无标题文章',
        targetHref,
        excerpt: annotation.body,
        now: annotation.createdAt,
      }).catch(() => {})
    }
    return json({ annotation }, { status: 201 })
  } catch (error) {
    const code = (error as Error).message
    if (code === 'empty_body') return apiError(code, '写点什么再落笔吧', 400)
    if (code === 'body_too_long') {
      return apiError(code, `页内批注最多 ${BLOG_ANNOTATION_MAX_LEN} 字`, 400)
    }
    if (code === 'invalid_paragraph') return apiError(code, '段落位置无效', 400)
    return apiError('internal_error', '保存批注失败', 500)
  }
}

export async function DELETE(request: Request) {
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

  const url = new URL(request.url)
  const spaceId = url.searchParams.get('spaceId')?.trim() ?? ''
  const postId = url.searchParams.get('postId')?.trim() ?? ''
  const id = url.searchParams.get('id')?.trim() ?? ''
  if (!spaceId || !postId || !id) return apiError('invalid_input', '缺少参数', 400)

  const resolved = await resolveReadablePost(spaceId, postId, user)
  if (!resolved) return apiError('not_found', '文章不存在', 404)

  try {
    await eraseBlogAnnotation({
      spaceId: resolved.space.id,
      postId: resolved.post.id,
      annotationId: id,
      postAuthorUsername: resolved.post.authorUsername,
      actorUsername: user.username,
      canModerate: resolved.canModerate,
    })
    return json({ ok: true })
  } catch (error) {
    const code = (error as Error).message
    if (code === 'not_found') return apiError(code, '批注不存在', 404)
    if (code === 'forbidden') return apiError(code, '没有权限擦除这条批注', 403)
    return apiError('internal_error', '擦除失败', 500)
  }
}
