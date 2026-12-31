import { apiError, json } from '../../../../../lib/http'
import { requireUserFromRequest } from '../../../../../lib/session'
import { isSiteAdmin } from '../../../../../lib/users'
import {
  canAuthorInSpace,
  currentApprovedVersion,
  currentSiteApprovedVersion,
  getCommunityPluginCode,
  getCommunityPluginRecord,
  latestSubmittedVersion,
} from '../../../../../lib/community-plugins'
import { loadPluginLibSources } from '../../../../../lib/plugin-libs'

/**
 * Returns the sandboxed code & metadata of a plugin for live preview in the Public Plugin
 * Library (or author's own "My Plugins" tab). Never exposes host RPC or real space data.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ pluginId: string }> },
) {
  let user
  try {
    user = await requireUserFromRequest(request)
  } catch {
    return apiError('unauthorized', '请先登录', 401)
  }
  const { pluginId } = await context.params
  const record = await getCommunityPluginRecord(pluginId)
  if (!record) return apiError('not_found', '插件不存在', 404)

  const publicVer = currentSiteApprovedVersion(record)

  let chosenVersion = publicVer?.version ?? null
  if (!chosenVersion) {
    if (!user) return apiError('not_found', '插件不存在', 404)
    const isAdmin = isSiteAdmin(user)
    const isAuthor = record.authorUsername === user.username
    const spaceAuth = isAdmin || isAuthor ? { ok: true } : await canAuthorInSpace(record.originSpaceId, user.username)
    if (!spaceAuth.ok) return apiError('not_found', '插件不存在', 404)
    chosenVersion = (currentApprovedVersion(record) ?? latestSubmittedVersion(record))?.version ?? null
  }

  if (!chosenVersion) return apiError('not_found', '插件代码不存在', 404)
  const code = await getCommunityPluginCode(record.id, chosenVersion)
  if (!code) return apiError('not_found', '插件代码不存在', 404)

  const libSources = await loadPluginLibSources(record.manifest.libs)
  return json({
    pluginId: record.id,
    name: record.manifest.name,
    description: record.manifest.description,
    version: chosenVersion,
    surfaces: record.manifest.surfaces,
    permissions: record.manifest.permissions,
    configSchema: record.manifest.configSchema,
    embedDomains: record.manifest.embedDomains ?? [],
    libs: record.manifest.libs ?? [],
    libSources,
    code,
  })
}
