import { apiError, assertSameOrigin, json } from '../../../../../../../lib/http'
import { requireUserFromRequest } from '../../../../../../../lib/session'
import { getCommunityById, getMembership } from '../../../../../../../lib/communities'
import { hideContent, loadContent, restoreContent, setContentFeatured, updateContent } from '../../../../../../../lib/content'
import { isBlogCategory } from '../../../../../../../lib/blog-categories'
import { isQACategory } from '../../../../../../../lib/qa-categories'
import { syncBlogPlacements } from '../../../../../../../lib/blog-republish'
import { assertPluginEnabled } from '../../../../../../../lib/plugins/host'
import type { ContentVisibility } from '../../../../../../../lib/types'

type Params = { id: string; plugin: string; contentId: string }

// `plugin` comes straight from a URL segment and ends up in a filesystem path
// (`p.spaceContent`); anything outside this shape is rejected before any join.
const PLUGIN_ID_RE = /^[a-z0-9-]{1,32}$/

function validPluginId(plugin: string): boolean {
  return PLUGIN_ID_RE.test(plugin)
}

async function findItem(spaceId: string, pluginId: string, contentId: string) {
  return (await loadContent(spaceId, pluginId)).find((item) => item.id === contentId) ?? null
}

export async function PATCH(request: Request, context: { params: Promise<Params> }) {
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
    body?: unknown
    title?: unknown
    format?: unknown
    category?: unknown
    visibility?: unknown
    anonymous?: unknown
    action?: unknown
  }
  try {
    const parsed = (await request.json()) as unknown
    if (!parsed || typeof parsed !== 'object') return apiError('invalid_input', '请求格式错误', 400)
    body = parsed as typeof body
  } catch {
    return apiError('invalid_input', '请求格式错误', 400)
  }

  try {
    const { id, plugin, contentId } = await context.params
    const community = await getCommunityById(id)
    if (!community || community.hiddenAt) return apiError('not_found', '内容不存在', 404)
    if (!validPluginId(plugin)) return apiError('not_found', '内容不存在', 404)
    const enabledPlugin = await assertPluginEnabled(id, plugin)
    const item = await findItem(id, plugin, contentId)
    // Non-members and missing items both look like "no such content": the item's very
    // existence inside a private community is not something an outsider may confirm.
    if (!item) return apiError('not_found', '内容不存在', 404)
    const membership = await getMembership(id, user.username)
    if (!membership) return apiError('not_found', '内容不存在', 404)
    // Restore is a moderation action, so it shares this route but not the edit contract:
    // it needs no new body, and only owners/admins may call it (enforced in the lib).
    if (body.action === 'restore') {
      await restoreContent({ community, item, actor: user, membership })
      return json({ ok: true })
    }
    if (body.action === 'feature' || body.action === 'unfeature') {
      await setContentFeatured({
        community,
        item,
        actor: user,
        membership,
        featured: body.action === 'feature',
      })
      return json({ ok: true, featured: body.action === 'feature' })
    }
    if (typeof body.body !== 'string' || !body.body.trim()) return apiError('invalid_input', '内容为空', 400)
    if (body.category !== undefined) {
      if (typeof body.category !== 'string') return apiError('invalid_input', '分类不正确', 400)
      if (plugin === 'blog' && !isBlogCategory(body.category)) return apiError('invalid_input', '分类不正确', 400)
      if (plugin === 'qa' && !isQACategory(body.category)) return apiError('invalid_input', '分类不正确', 400)
    }
    if (
      body.visibility !== undefined &&
      body.visibility !== 'author' &&
      body.visibility !== 'members' &&
      body.visibility !== 'public'
    ) {
      return apiError('invalid_input', '可见性不正确', 400)
    }
    const updated = await updateContent({
      community,
      item,
      actor: user,
      body: body.body,
      title: typeof body.title === 'string' ? body.title : undefined,
      format: body.format === 'markdown' ? 'markdown' : undefined,
      ...(typeof body.category === 'string' ? { category: body.category } : {}),
      plugin: enabledPlugin,
      ...(body.visibility !== undefined
        ? { visibility: body.visibility as ContentVisibility }
        : {}),
      ...(plugin === 'blog' && typeof body.anonymous === 'boolean'
        ? { anonymous: body.anonymous }
        : {}),
    })
    if (plugin === 'blog') {
      await syncBlogPlacements({
        source: community,
        item,
        actor: user,
        title: updated.title ?? '',
        body: updated.body,
        ...(updated.category !== undefined ? { category: updated.category } : {}),
        ...(body.visibility !== undefined
          ? { visibility: body.visibility as ContentVisibility }
          : {}),
        ...(typeof body.anonymous === 'boolean' ? { anonymous: body.anonymous } : {}),
      })
    }
    return json({ item: updated })
  } catch (error) {
    const code = (error as Error).message
    if (code === 'forbidden') return apiError('forbidden', '没有权限', 403)
    if (code === 'plugin_disabled' || code === 'unknown_plugin') return apiError('not_found', '内容不存在', 404)
    if (code === 'content_too_long') return apiError(code, '内容过长', 400)
    if (code === 'empty_content') return apiError('invalid_input', '内容为空', 400)
    if (code === 'empty_title') return apiError('invalid_input', '标题不能为空', 400)
    if (code === 'title_too_long') return apiError(code, '标题过长', 400)
    if (code === 'invalid_category') return apiError('invalid_input', '分类不正确', 400)
    if (code === 'invalid_visibility') return apiError('invalid_input', '可见性不正确', 400)
    if (code === 'invalid_community_id') return apiError('not_found', '内容不存在', 404)
    return apiError('internal_error', '修改失败', 500)
  }
}

export async function DELETE(request: Request, context: { params: Promise<Params> }) {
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

  try {
    const { id, plugin, contentId } = await context.params
    const community = await getCommunityById(id)
    if (!community || community.hiddenAt) return apiError('not_found', '内容不存在', 404)
    if (!validPluginId(plugin)) return apiError('not_found', '内容不存在', 404)
    await assertPluginEnabled(id, plugin)
    const item = await findItem(id, plugin, contentId)
    if (!item) return apiError('not_found', '内容不存在', 404)
    const membership = await getMembership(id, user.username)
    if (!membership) return apiError('not_found', '内容不存在', 404)
    await hideContent({ community, item, actor: user, membership })
    return json({ ok: true })
  } catch (error) {
    const code = (error as Error).message
    if (code === 'forbidden') return apiError('forbidden', '没有权限', 403)
    if (code === 'plugin_disabled' || code === 'unknown_plugin') return apiError('not_found', '内容不存在', 404)
    if (code === 'invalid_community_id') return apiError('not_found', '内容不存在', 404)
    return apiError('internal_error', '删除失败', 500)
  }
}
