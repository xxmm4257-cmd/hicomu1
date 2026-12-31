import { apiError, assertSameOrigin, json } from '../../../../../../../lib/http'
import { requireUserFromRequest } from '../../../../../../../lib/session'
import { getHomeById, isHomePlugin } from '../../../../../../../lib/homes'
import { hideContent, loadContent, restoreContent, updateContent } from '../../../../../../../lib/content'
import { homeAccess } from '../../../../../../../lib/visibility'
import { syncBlogPlacements } from '../../../../../../../lib/blog-republish'
import { assertPluginEnabled } from '../../../../../../../lib/plugins/host'
import { isBlogCategory } from '../../../../../../../lib/blog-categories'
import type { ContentVisibility } from '../../../../../../../lib/types'

type Params = { id: string; plugin: string; contentId: string }

const PLUGIN_ID_RE = /^[a-z0-9-]{1,32}$/

async function findItem(spaceId: string, pluginId: string, contentId: string) {
  return (await loadContent(spaceId, pluginId)).find((item) => item.id === contentId) ?? null
}

/** Owner-only edits and hide/restore for home content. */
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
    const home = await getHomeById(id)
    if (!home || home.hiddenAt || home.ownerUsername !== user.username) {
      return apiError('not_found', '内容不存在', 404)
    }
    if (!PLUGIN_ID_RE.test(plugin) || !isHomePlugin(plugin)) {
      return apiError('not_found', '内容不存在', 404)
    }
    const enabledPlugin = await assertPluginEnabled(id, plugin)
    const item = await findItem(id, plugin, contentId)
    if (!item) return apiError('not_found', '内容不存在', 404)

    if (body.action === 'restore') {
      await restoreContent({ community: home, item, actor: user, membership: null })
      return json({ ok: true })
    }
    if (typeof body.body !== 'string' || !body.body.trim()) {
      return apiError('invalid_input', '内容为空', 400)
    }
    if (body.category !== undefined) {
      if (typeof body.category !== 'string') return apiError('invalid_input', '分类不正确', 400)
      if (plugin === 'blog' && !isBlogCategory(body.category)) return apiError('invalid_input', '分类不正确', 400)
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
      community: home,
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
    })
    if (plugin === 'blog') {
      await syncBlogPlacements({
        source: home,
        item,
        actor: user,
        title: updated.title ?? '',
        body: updated.body,
        ...(updated.category !== undefined ? { category: updated.category } : {}),
        ...(body.visibility !== undefined
          ? { visibility: body.visibility as ContentVisibility }
          : {}),
      })
    }
    return json({ item: updated })
  } catch (error) {
    const code = (error as Error).message
    if (code === 'forbidden') return apiError('forbidden', '没有权限', 403)
    if (code === 'plugin_disabled' || code === 'unknown_plugin') {
      return apiError('not_found', '内容不存在', 404)
    }
    if (code === 'content_too_long') return apiError(code, '内容过长', 400)
    if (code === 'empty_content') return apiError('invalid_input', '内容为空', 400)
    if (code === 'empty_title') return apiError('invalid_input', '标题不能为空', 400)
    if (code === 'title_too_long') return apiError(code, '标题过长', 400)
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
    const home = await getHomeById(id)
    if (!home || home.hiddenAt) {
      return apiError('not_found', '内容不存在', 404)
    }
    if (!PLUGIN_ID_RE.test(plugin) || !isHomePlugin(plugin)) {
      return apiError('not_found', '内容不存在', 404)
    }
    await assertPluginEnabled(id, plugin)
    const item = await findItem(id, plugin, contentId)
    if (!item) return apiError('not_found', '内容不存在', 404)
    const isOwner = home.ownerUsername === user.username
    const isOwnComment = Boolean(item.parentId) && item.authorUsername === user.username
    if (!isOwner && (!isOwnComment || (await homeAccess(home, user)) === 'none')) {
      return apiError('not_found', '内容不存在', 404)
    }
    await hideContent({ community: home, item, actor: user, membership: null })
    return json({ ok: true })
  } catch (error) {
    const code = (error as Error).message
    if (code === 'forbidden') return apiError('forbidden', '没有权限', 403)
    if (code === 'plugin_disabled' || code === 'unknown_plugin') {
      return apiError('not_found', '内容不存在', 404)
    }
    if (code === 'invalid_community_id') return apiError('not_found', '内容不存在', 404)
    return apiError('internal_error', '删除失败', 500)
  }
}
