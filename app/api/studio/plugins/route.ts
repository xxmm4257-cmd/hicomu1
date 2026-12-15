import { apiError, assertSameOrigin, json } from '../../../../lib/http'
import { requireUserFromRequest } from '../../../../lib/session'
import {
  canAuthorInSpace,
  effectivePublishTier,
  getCommunityPluginCode,
  latestSubmittedVersion,
  listCommunityPluginRecords,
  saveAuthorPlugin,
} from '../../../../lib/community-plugins'
import type { PluginSurfaceKind } from '../../../../lib/community-plugin-shared'

export async function GET(request: Request) {
  let user
  try {
    user = await requireUserFromRequest(request)
  } catch {
    return apiError('unauthorized', '未登录', 401)
  }

  const url = new URL(request.url)
  const spaceId = url.searchParams.get('spaceId') ?? ''
  if (!spaceId) return apiError('invalid_input', '缺少 spaceId', 400)

  const auth = await canAuthorInSpace(spaceId, user.username)
  if (!auth.ok || !auth.space) return apiError('forbidden', '没有这个空间的开发权限', 403)

  const records = await listCommunityPluginRecords()
  const filtered = records.filter(
    (record) =>
      !record.delistedAt &&
      (record.originSpaceId === spaceId ||
        (effectivePublishTier(record) === 'private' && record.authorUsername === user.username)),
  )

  const plugins = await Promise.all(
    filtered.map(async (record) => {
      const latest = latestSubmittedVersion(record)
      const code = latest ? (await getCommunityPluginCode(record.id, latest.version)) ?? '' : ''
      return {
        id: record.id,
        originSpaceId: record.originSpaceId,
        authorUsername: record.authorUsername,
        publishTier: effectivePublishTier(record),
        manifest: record.manifest,
        latestVersion: latest?.version ?? '',
        versions: [...record.versions].reverse().slice(0, 20),
        code,
      }
    }),
  )

  return json({ plugins })
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request)
  } catch {
    return apiError('forbidden_origin', '来源不合法', 403)
  }

  const length = Number(request.headers.get('content-length') ?? '0')
  if (Number.isFinite(length) && length > 2 * 1024 * 1024) {
    return apiError('too_large', '代码太大', 413)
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

  try {
    const result = await saveAuthorPlugin({
      actor: user.username,
      spaceId: typeof body.spaceId === 'string' ? body.spaceId : '',
      ...(typeof body.pluginId === 'string' && body.pluginId ? { pluginId: body.pluginId } : {}),
      publishTier: body.publishTier === 'private' ? 'private' : 'space',
      name: typeof body.name === 'string' ? body.name : '',
      description: typeof body.description === 'string' ? body.description : '',
      icon: typeof body.icon === 'string' ? body.icon : 'puzzle',
      ...(typeof body.version === 'string' && body.version ? { version: body.version } : {}),
      permissions: body.permissions,
      configSchema: body.configSchema,
      libs: body.libs,
      embedDomains: body.embedDomains,
      surfaceKinds: Array.isArray(body.surfaceKinds)
        ? (body.surfaceKinds as PluginSurfaceKind[])
        : undefined,
      surfaces: body.surfaces,
      code: typeof body.code === 'string' ? body.code : '',
      note: typeof body.note === 'string' ? body.note : undefined,
    })
    return json({ ok: true, ...result })
  } catch (error) {
    const code = (error as Error).message
    if (code === 'forbidden') return apiError(code, '没有这个空间的开发权限', 403)
    if (code === 'unknown_plugin') return apiError(code, '插件不存在', 404)
    if (code === 'wrong_space') return apiError(code, '插件不属于这个空间', 400)
    if (code === 'version_exists') return apiError(code, '版本号已存在', 409)
    if (code === 'empty_code') return apiError(code, '代码不能为空', 400)
    if (code === 'code_too_large') return apiError(code, '代码超出 2MB 限制', 413)
    if (code.startsWith('invalid_')) return apiError(code, '参数格式不对', 400)
    console.warn('[studio/plugins] save failed:', error)
    return apiError('internal_error', '保存失败', 500)
  }
}
