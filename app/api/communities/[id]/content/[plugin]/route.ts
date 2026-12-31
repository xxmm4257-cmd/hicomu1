import { apiError, assertSameOrigin, json } from '../../../../../../lib/http'
import { requireUserFromRequest } from '../../../../../../lib/session'
import { getCommunityById, getMembership } from '../../../../../../lib/communities'
import { isBlogCategory } from '../../../../../../lib/blog-categories'
import { isQACategory } from '../../../../../../lib/qa-categories'
import { assertPluginEnabled } from '../../../../../../lib/plugins/host'
import { createContent, listContentView } from '../../../../../../lib/content'
import type { Space } from '../../../../../../lib/types'

// `plugin` comes from a URL segment and feeds a filesystem path join; reject anything
// outside the id shape before any handler gets near `loadContent`.
const PLUGIN_ID_RE = /^[a-z0-9-]{1,32}$/

// Uploaded media is always local: `/api/media/<uuid>/<uuid>.<ext>`. Anything else
// (a foreign community's id, an external URL) would smuggle a reference we cannot gate.
const MEDIA_URL_RE = /^\/api\/media\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/[a-f0-9-]+\.(png|jpg|webp|gif)$/

/**
 * Non-members see a private community as non-existent (404) but a non-private one as
 * merely not-a-member (403), matching the existing invite routes.
 */
function nonMemberError(community: Space): Response {
  return community.visibility === 'private'
    ? apiError('not_found', '社区不存在', 404)
    : apiError('not_a_member', '不是成员', 403)
}

export async function GET(request: Request, context: { params: Promise<{ id: string; plugin: string }> }) {
  let user
  try {
    user = await requireUserFromRequest(request)
  } catch {
    return apiError('unauthorized', '未登录', 401)
  }

  try {
    const { id, plugin } = await context.params
    if (!PLUGIN_ID_RE.test(plugin)) return apiError('not_found', '社区不存在', 404)
    const community = await getCommunityById(id)
    if (!community || community.hiddenAt) return apiError('not_found', '社区不存在', 404)
    const membership = await getMembership(id, user.username)
    if (!membership) return nonMemberError(community)
    await assertPluginEnabled(id, plugin)
    const url = new URL(request.url)
    const before = url.searchParams.get('before')
    // A negative or non-finite `before` would silently empty the first page; treat it as
    // absent rather than erroring.
    const parsedBefore = before ? Number(before) : undefined
    const items = await listContentView({
      community,
      pluginId: plugin,
      viewer: user,
      membership,
      before:
        parsedBefore !== undefined && Number.isFinite(parsedBefore) && parsedBefore >= 0
          ? parsedBefore
          : undefined,
    })
    return json({ items })
  } catch (error) {
    const code = (error as Error).message
    if (code === 'plugin_disabled') return apiError(code, '插件未启用', 404)
    if (code === 'invalid_community_id') return apiError('not_found', '社区不存在', 404)
    return apiError('internal_error', '读取失败', 500)
  }
}

export async function POST(request: Request, context: { params: Promise<{ id: string; plugin: string }> }) {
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

  let body: {
    body?: string
    anonymous?: boolean
    visibility?: 'author' | 'members' | 'public'
    media?: string[]
    title?: string
    format?: 'plain' | 'markdown'
    category?: string
    pollOptions?: string[]
  }
  try {
    const parsed = (await request.json()) as unknown
    if (!parsed || typeof parsed !== 'object') return apiError('invalid_input', '请求格式错误', 400)
    body = parsed as typeof body
  } catch {
    return apiError('invalid_input', '请求格式错误', 400)
  }

  try {
    const { id, plugin } = await context.params
    if (!PLUGIN_ID_RE.test(plugin)) return apiError('not_found', '社区不存在', 404)
    const community = await getCommunityById(id)
    if (!community || community.hiddenAt) return apiError('not_found', '社区不存在', 404)
    const membership = await getMembership(id, user.username)
    if (!membership) return nonMemberError(community)
    const manifest = await assertPluginEnabled(id, plugin)
    const rawBody = typeof body.body === 'string' ? body.body : ''
    const rawTitle = typeof body.title === 'string' ? body.title.trim() : ''
    // Q&A questions may omit the detail body ("背景/试过什么") — fall back cleanly to title.
    const effectiveBody =
      plugin === 'qa' && !rawBody.trim() && rawTitle ? rawTitle : rawBody
    if (!effectiveBody.trim()) return apiError('invalid_input', '内容为空', 400)
    if (body.category !== undefined) {
      if (typeof body.category !== 'string') return apiError('invalid_input', '分类不正确', 400)
      if (plugin === 'blog' && !isBlogCategory(body.category)) return apiError('invalid_input', '分类不正确', 400)
      if (plugin === 'qa' && !isQACategory(body.category)) return apiError('invalid_input', '分类不正确', 400)
    }
    if (body.media !== undefined) {
      if (!Array.isArray(body.media)) return apiError('invalid_media', '附件不合规', 400)
      for (const entry of body.media) {
        const match = typeof entry === 'string' ? MEDIA_URL_RE.exec(entry) : null
        // The media must belong to *this* community — a valid URL shape from another
        // community would reference bytes the reader may not be allowed to fetch.
        if (!match || match[1].toLowerCase() !== id.toLowerCase()) {
          return apiError('invalid_media', '附件不合规', 400)
        }
      }
    }
    const item = await createContent({
      community,
      plugin: manifest,
      author: user,
      body: effectiveBody,
      media: body.media ?? [],
      anonymous: Boolean(body.anonymous),
      visibility:
        body.visibility === 'public'
          ? 'public'
          : body.visibility === 'author'
            ? 'author'
            : 'members',
      title: typeof body.title === 'string' ? body.title : undefined,
      format: body.format === 'markdown' ? 'markdown' : undefined,
      ...(typeof body.category === 'string' ? { category: body.category } : {}),
      ...(plugin === 'qa' && Array.isArray(body.pollOptions) && body.pollOptions.length > 0
        ? { pollOptions: body.pollOptions }
        : {}),
    })
    return json({ item }, { status: 201 })
  } catch (error) {
    const code = (error as Error).message
    if (code === 'plugin_disabled') return apiError(code, '插件未启用', 404)
    if (
      code === 'empty_content' ||
      code === 'content_too_long' ||
      code === 'too_many_media' ||
      code === 'invalid_media' ||
      code === 'anonymous_not_supported' ||
      code === 'invalid_title' ||
      code === 'empty_title' ||
      code === 'title_too_long' ||
      code === 'invalid_poll_options'
    ) {
      return apiError(code, '发布内容不合规', 400)
    }
    if (code === 'invalid_community_id') return apiError('not_found', '社区不存在', 404)
    return apiError('internal_error', '发布失败', 500)
  }
}
