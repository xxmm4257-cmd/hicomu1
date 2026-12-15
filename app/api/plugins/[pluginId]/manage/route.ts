import { apiError, assertSameOrigin, json } from '../../../../../lib/http'
import { requireUserFromRequest } from '../../../../../lib/session'
import {
  canManagePluginRecord,
  currentApprovedVersion,
  currentSiteApprovedVersion,
  effectivePublishTier,
  getCommunityPluginCode,
  getCommunityPluginRecord,
  latestSubmittedVersion,
  rollbackAuthorPlugin,
  suggestNextPluginVersion,
  updatePluginInLibrary,
} from '../../../../../lib/community-plugins'
import { loadPluginLibSources } from '../../../../../lib/plugin-libs'
import { loadCommunityManifest, upgradePlugin } from '../../../../../lib/plugins/host'
import { appendSiteAudit } from '../../../../../lib/audit'
import type { PluginSurfaceKind } from '../../../../../lib/community-plugin-shared'

const VALID_SURFACE_KINDS = new Set<PluginSurfaceKind>([
  'home-widget',
  'space-backdrop',
  'space-overlay',
  'page',
  'theme-skin',
])

/**
 * Load full editable metadata, version history, and HTML code for a plugin.
 * Optional `?version=X.Y.Z` loads a specific historical snapshot into the editor.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ pluginId: string }> },
) {
  let user
  try {
    user = await requireUserFromRequest(request)
  } catch {
    return apiError('unauthorized', '未登录', 401)
  }

  const { pluginId } = await context.params
  const record = await getCommunityPluginRecord(pluginId)
  if (!record) return apiError('not_found', '插件不存在', 404)

  const perm = await canManagePluginRecord(record, user.username)
  if (!perm.ok) return apiError('forbidden', '没有编辑这个插件的权限', 403)

  const url = new URL(request.url)
  const requestedVer = url.searchParams.get('version')?.trim() || ''
  const defaultVer =
    latestSubmittedVersion(record)?.version ??
    currentApprovedVersion(record)?.version ??
    currentSiteApprovedVersion(record)?.version ??
    ''
  const activeVersion =
    requestedVer && record.versions.some((v) => v.version === requestedVer)
      ? requestedVer
      : defaultVer

  const code = activeVersion ? (await getCommunityPluginCode(record.id, activeVersion)) ?? '' : ''
  const libSources = await loadPluginLibSources(record.manifest.libs)

  return json({
    pluginId: record.id,
    name: record.manifest.name,
    description: record.manifest.description,
    icon: record.manifest.icon,
    originSpaceId: record.originSpaceId,
    publishTier: effectivePublishTier(record),
    surfaces: record.manifest.surfaces,
    permissions: record.manifest.permissions,
    libs: record.manifest.libs ?? [],
    embedDomains: record.manifest.embedDomains ?? [],
    configSchema: record.manifest.configSchema,
    versions: [...record.versions].reverse().map((v) => ({
      version: v.version,
      status: v.status,
      siteApproved: v.siteApproved,
      submittedAt: v.submittedAt,
      reviewedAt: v.reviewedAt ?? null,
      note: v.note ?? '',
    })),
    activeVersion,
    publicVersion: currentSiteApprovedVersion(record)?.version ?? '',
    suggestedNextVersion: suggestNextPluginVersion(record),
    hasPendingVersion: record.versions.some((v) => v.status === 'pending'),
    code,
    libSources,
    isSiteAdmin: perm.isSiteAdmin,
  })
}

/**
 * Save edits to plugin name, version, description, surfaces, libs, embedDomains, configSchema,
 * and HTML code — or roll back to a selected historical version.
 */
export async function PATCH(
  request: Request,
  context: { params: Promise<{ pluginId: string }> },
) {
  try {
    assertSameOrigin(request)
  } catch {
    return apiError('forbidden_origin', '来源不合法', 403)
  }

  const length = Number(request.headers.get('content-length') ?? '0')
  if (Number.isFinite(length) && length > 1600 * 1024) {
    return apiError('too_large', '提交内容太大', 413)
  }

  let user
  try {
    user = await requireUserFromRequest(request)
  } catch {
    return apiError('unauthorized', '未登录', 401)
  }

  let body: Record<string, unknown>
  try {
    const parsed = (await request.json()) as unknown
    if (!parsed || typeof parsed !== 'object') return apiError('invalid_input', '请求格式错误', 400)
    body = parsed as Record<string, unknown>
  } catch {
    return apiError('invalid_input', '请求格式错误', 400)
  }

  const { pluginId } = await context.params

  try {
    if (body.action === 'rollback') {
      const targetVersion = typeof body.targetVersion === 'string' ? body.targetVersion.trim() : ''
      if (!targetVersion) return apiError('invalid_version', '请选择要恢复的版本', 400)
      const record = await getCommunityPluginRecord(pluginId)
      if (!record) return apiError('not_found', '插件不存在', 404)
      const perm = await canManagePluginRecord(record, user.username)
      if (!perm.ok) return apiError('forbidden', '没有编辑这个插件的权限', 403)

      const rolled = await rollbackAuthorPlugin({
        pluginId,
        targetVersion,
        actor: user.username,
      })
      // Keep origin space synced if installed.
      try {
        const originManifest = await loadCommunityManifest(record.originSpaceId)
        if (originManifest.plugins.some((p) => p.id === pluginId)) {
          await upgradePlugin(record.originSpaceId, pluginId)
        }
      } catch {
        // Non-fatal if origin space no longer exists.
      }
      return json({ ok: true, ...rolled })
    }

    const surfaceKinds = Array.isArray(body.surfaceKinds)
      ? body.surfaceKinds.filter(
          (s): s is PluginSurfaceKind =>
            typeof s === 'string' && VALID_SURFACE_KINDS.has(s as PluginSurfaceKind),
        )
      : undefined

    const saved = await updatePluginInLibrary({
      pluginId,
      actor: user.username,
      name: typeof body.name === 'string' ? body.name : undefined,
      description: typeof body.description === 'string' ? body.description : undefined,
      version: typeof body.version === 'string' ? body.version : undefined,
      surfaceKinds: surfaceKinds && surfaceKinds.length > 0 ? surfaceKinds : undefined,
      permissions: body.permissions,
      libs: body.libs,
      embedDomains: body.embedDomains,
      configSchema: body.configSchema,
      code: typeof body.code === 'string' ? body.code : '',
      note: typeof body.note === 'string' ? body.note : undefined,
      publishPublic: body.publishPublic === true,
    })

    // Sync origin space pinned install so the author immediately sees the updated version there.
    const updatedRecord = await getCommunityPluginRecord(pluginId)
    if (updatedRecord && saved.status === 'approved') {
      try {
        const originManifest = await loadCommunityManifest(updatedRecord.originSpaceId)
        if (originManifest.plugins.some((p) => p.id === pluginId)) {
          await upgradePlugin(updatedRecord.originSpaceId, pluginId)
        }
      } catch {
        // Non-fatal.
      }
    }

    if (body.publishPublic === true) {
      await appendSiteAudit({
        actor: user.username,
        action: saved.siteApproved ? 'plugin.edit_publish_direct' : 'plugin.edit_submit_public',
        targetType: 'plugin',
        targetId: saved.pluginId,
        meta: { version: saved.version },
      })
    }

    return json({ ok: true, ...saved })
  } catch (error) {
    const code = (error as Error).message
    if (code === 'unknown_plugin') return apiError(code, '插件不存在', 404)
    if (code === 'unknown_version') return apiError(code, '目标版本不存在', 404)
    if (code === 'forbidden') return apiError(code, '没有编辑这个插件的权限', 403)
    if (code === 'version_exists') return apiError(code, '这个版本号已经存在，请换一个版本号', 409)
    if (code === 'version_pending') return apiError(code, '已有版本正在审核中，请先等待审核或取消勾选提交公共库', 409)
    if (code === 'too_many_versions') return apiError(code, '版本数量已达上限', 409)
    if (code === 'empty_code') return apiError(code, 'HTML 代码不能为空', 400)
    if (code === 'code_too_large') return apiError(code, '代码不能超过 5MB', 413)
    if (code === 'invalid_version') return apiError(code, '版本号格式应为 1.0.0 这样的三段数字', 400)
    if (code === 'invalid_name') return apiError(code, '插件名称不能为空且不能太长', 400)
    if (code === 'invalid_description') return apiError(code, '插件简介不能为空且不能太长', 400)
    console.warn('[plugins/manage] PATCH failed:', error)
    return apiError('internal_error', '保存失败，请稍后再试', 500)
  }
}
