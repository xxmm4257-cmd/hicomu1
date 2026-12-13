import { apiError, assertSameOrigin, json } from '../../../../../lib/http'
import { requireUserFromRequest } from '../../../../../lib/session'
import { getHomeById, isHomePlugin } from '../../../../../lib/homes'
import {
  getInstalledPluginStates,
  installPlugin,
  loadSerializedPluginRuntime,
  setPluginEnabled,
  uninstallPlugin,
  upgradePlugin,
} from '../../../../../lib/plugins/host'

const HOME_PLUGIN_ERROR = '这个家还不能安装这个插件'

async function ownedHome(id: string, username: string) {
  const home = await getHomeById(id)
  if (!home || home.hiddenAt || home.ownerUsername !== username) return null
  return home
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  let user
  try {
    user = await requireUserFromRequest(request)
  } catch {
    return apiError('unauthorized', '未登录', 401)
  }

  try {
    const { id } = await context.params
    if (!(await ownedHome(id, user.username))) return apiError('not_found', '家不存在', 404)
    const plugins = (await getInstalledPluginStates(id)).filter((state) => isHomePlugin(state.plugin.id))
    return json({ plugins })
  } catch {
    return apiError('internal_error', '加载失败', 500)
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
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

  let body: { pluginId?: unknown; enabled?: unknown; install?: unknown; uninstall?: unknown; upgrade?: unknown }
  try {
    const parsed = (await request.json()) as unknown
    if (!parsed || typeof parsed !== 'object') return apiError('invalid_input', '请求格式错误', 400)
    body = parsed as typeof body
  } catch {
    return apiError('invalid_input', '请求格式错误', 400)
  }

  try {
    const { id } = await context.params
    if (!(await ownedHome(id, user.username))) return apiError('not_found', '家不存在', 404)
    if (typeof body.pluginId !== 'string' || !isHomePlugin(body.pluginId)) {
      return apiError('invalid_plugin', HOME_PLUGIN_ERROR, 400)
    }
    if (body.install === true) {
      await installPlugin(id, body.pluginId)
      const runtime = await loadSerializedPluginRuntime(id, body.pluginId)
      return json({ ok: true, installed: body.pluginId, ...(runtime ? { runtime } : {}) })
    }
    if (body.uninstall === true) {
      await uninstallPlugin(id, body.pluginId, user.username)
      return json({ ok: true, uninstalled: body.pluginId })
    }
    if (body.upgrade === true) {
      const version = await upgradePlugin(id, body.pluginId)
      return json({ ok: true, version })
    }
    if (typeof body.enabled !== 'boolean') return apiError('invalid_input', '缺少字段', 400)
    await setPluginEnabled(id, body.pluginId, body.enabled)
    const runtime = body.enabled ? await loadSerializedPluginRuntime(id, body.pluginId) : null
    return json({ ok: true, ...(runtime ? { runtime } : {}) })
  } catch (error) {
    const code = (error as Error).message
    if (code === 'plugin_not_installed' || code === 'unknown_plugin') {
      return apiError('not_found', '插件不存在', 404)
    }
    if (code === 'invalid_community_id') return apiError('not_found', '家不存在', 404)
    return apiError('internal_error', '修改失败', 500)
  }
}
