import { apiError, assertSameOrigin, json } from '../../../../../lib/http'
import { requireUserFromRequest } from '../../../../../lib/session'
import { getCommunityById, getMembership } from '../../../../../lib/communities'
import { appendCommunityAudit } from '../../../../../lib/audit'
import {
  getInstalledPluginStates,
  installPlugin,
  loadSerializedPluginRuntime,
  setJoinPlugin,
  setPluginEnabled,
  uninstallPlugin,
  upgradePlugin,
} from '../../../../../lib/plugins/host'

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  let user
  try {
    user = await requireUserFromRequest(request)
  } catch {
    return apiError('unauthorized', '未登录', 401)
  }

  try {
    const { id } = await context.params
    const community = await getCommunityById(id)
    if (!community || community.hiddenAt) return apiError('not_found', '社区不存在', 404)
    if (!(await getMembership(id, user.username))) {
      if (community.visibility === 'private') return apiError('not_found', '社区不存在', 404)
      return apiError('not_a_member', '不是成员', 403)
    }
    return json({ plugins: await getInstalledPluginStates(id) })
  } catch (error) {
    if ((error as Error).message === 'invalid_community_id') return apiError('not_found', '社区不存在', 404)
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

  let body: {
    pluginId?: string
    enabled?: boolean
    install?: boolean
    uninstall?: boolean
    upgrade?: boolean
    joinPluginId?: string
  }
  try {
    const parsed = (await request.json()) as unknown
    if (!parsed || typeof parsed !== 'object') return apiError('invalid_input', '请求格式错误', 400)
    body = parsed as typeof body
  } catch {
    return apiError('invalid_input', '请求格式错误', 400)
  }

  try {
    const { id } = await context.params
    const community = await getCommunityById(id)
    if (!community || community.hiddenAt) return apiError('not_found', '社区不存在', 404)
    const membership = await getMembership(id, user.username)
    if (!membership) {
      if (community.visibility === 'private') return apiError('not_found', '社区不存在', 404)
      return apiError('not_a_member', '不是成员', 403)
    }
    const isBuilderAction = body.joinPluginId === undefined && body.uninstall !== true
    if (
      membership.role !== 'owner' &&
      membership.role !== 'admin' &&
      !(membership.role === 'builder' && isBuilderAction)
    ) {
      return apiError('forbidden', '没有权限', 403)
    }
    // Two shapes on one owner/admin-gated route: switch the join mechanism, or toggle a
    // regular plugin. They never run together.
    if (body.joinPluginId !== undefined) {
      if (typeof body.joinPluginId !== 'string' || !body.joinPluginId) {
        return apiError('invalid_input', '缺少字段', 400)
      }
      await setJoinPlugin(id, body.joinPluginId, user.username)
      return json({ ok: true, joinPluginId: body.joinPluginId })
    }
    if (!body.pluginId) return apiError('invalid_input', '缺少字段', 400)
    if (body.install === true) {
      await installPlugin(id, body.pluginId)
      await appendCommunityAudit(id, {
        actor: user.username,
        action: 'plugin.install',
        targetType: 'plugin',
        targetId: body.pluginId,
      })
      const runtime = await loadSerializedPluginRuntime(id, body.pluginId)
      return json({ ok: true, installed: body.pluginId, ...(runtime ? { runtime } : {}) })
    }
    if (body.uninstall === true) {
      await uninstallPlugin(id, body.pluginId, user.username)
      return json({ ok: true, uninstalled: body.pluginId })
    }
    if (body.upgrade === true) {
      const version = await upgradePlugin(id, body.pluginId)
      await appendCommunityAudit(id, {
        actor: user.username,
        action: 'plugin.upgrade',
        targetType: 'plugin',
        targetId: body.pluginId,
        meta: { version },
      })
      return json({ ok: true, version })
    }
    if (typeof body.enabled !== 'boolean') return apiError('invalid_input', '缺少字段', 400)
    await setPluginEnabled(id, body.pluginId, body.enabled)
    const runtime = body.enabled ? await loadSerializedPluginRuntime(id, body.pluginId) : null
    return json({ ok: true, ...(runtime ? { runtime } : {}) })
  } catch (error) {
    const code = (error as Error).message
    if (code === 'core_plugin') return apiError(code, '核心插件不能停用', 409)
    if (code === 'not_join_plugin') return apiError(code, '不是加入插件', 400)
    if (code === 'plugin_not_installed' || code === 'unknown_plugin') return apiError('not_found', '插件不存在', 404)
    if (code === 'invalid_community_id') return apiError('not_found', '社区不存在', 404)
    return apiError('internal_error', '修改失败', 500)
  }
}
