import { apiError, assertSameOrigin, json } from '../../../../lib/http'
import { requireUserFromRequest } from '../../../../lib/session'
import { isSiteAdmin } from '../../../../lib/users'
import { ensureExploreSpace } from '../../../../lib/communities'
import { isExplorePlugin } from '../../../../lib/plugin-catalog'
import {
  installPlugin,
  loadSerializedPluginRuntime,
  setPluginEnabled,
  uninstallPlugin,
  upgradePlugin,
} from '../../../../lib/plugins/host'

/**
 * Site owner/admin plugin toggles for the explore Space. The catalog is narrower than a
 * community's: only explore/text/image/music module plugins may be installed.
 */
export async function PATCH(request: Request) {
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
  if (!isSiteAdmin(user)) return apiError('forbidden', '没有权限', 403)

  let body: {
    pluginId?: string
    enabled?: boolean
    install?: boolean
    uninstall?: boolean
    upgrade?: boolean
  }
  try {
    const parsed = (await request.json()) as unknown
    if (!parsed || typeof parsed !== 'object') return apiError('invalid_input', '请求格式错误', 400)
    body = parsed as typeof body
  } catch {
    return apiError('invalid_input', '请求格式错误', 400)
  }

  if (!body.pluginId || !isExplorePlugin(body.pluginId)) {
    return apiError('invalid_input', '这个插件不能用在探索页', 400)
  }

  try {
    const space = await ensureExploreSpace()
    if (body.install === true) {
      await installPlugin(space.id, body.pluginId)
      const runtime = await loadSerializedPluginRuntime(space.id, body.pluginId)
      return json({ ok: true, installed: body.pluginId, ...(runtime ? { runtime } : {}) })
    }
    if (body.uninstall === true) {
      await uninstallPlugin(space.id, body.pluginId, user.username)
      return json({ ok: true, uninstalled: body.pluginId })
    }
    if (body.upgrade === true) {
      const version = await upgradePlugin(space.id, body.pluginId)
      return json({ ok: true, version })
    }
    if (typeof body.enabled !== 'boolean') return apiError('invalid_input', '缺少字段', 400)
    await setPluginEnabled(space.id, body.pluginId, body.enabled)
    const runtime = body.enabled ? await loadSerializedPluginRuntime(space.id, body.pluginId) : null
    return json({ ok: true, ...(runtime ? { runtime } : {}) })
  } catch (error) {
    const code = (error as Error).message
    if (code === 'core_plugin') return apiError(code, '核心插件不能停用', 409)
    if (code === 'plugin_not_installed' || code === 'unknown_plugin') {
      return apiError('not_found', '插件不存在', 404)
    }
    return apiError('internal_error', '修改失败', 500)
  }
}
