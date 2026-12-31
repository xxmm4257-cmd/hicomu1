import { NextResponse } from 'next/server'
import { apiError, assertSameOrigin } from '@/lib/http'
import { requireUserFromRequest } from '@/lib/session'
import { getHomeBySlug, getSpaceById } from '@/lib/communities'
import { getBlogPost } from '@/lib/blog'
import { getCommunityPluginRecord } from '@/lib/community-plugins'
import { loadPrograms } from '@/lib/programs'
import { recordStayHeartbeat, type StayTargetType } from '@/lib/stay'

export const dynamic = 'force-dynamic'

function parseTargetType(raw: unknown): StayTargetType | null {
  if (raw === 'post' || raw === 'home' || raw === 'plugin') return raw
  return null
}

async function resolveTargetOwner(input: {
  targetType: StayTargetType
  targetId: string
  spaceId?: string
}): Promise<{ ownerUserId: string; targetTitle: string; canonicalId: string } | null> {
  if (input.targetType === 'home') {
    const home =
      (await getHomeBySlug(input.targetId)) ?? (await getSpaceById(input.targetId))
    if (!home || home.kind !== 'home' || home.hiddenAt) return null
    return {
      ownerUserId: home.ownerUsername,
      targetTitle: home.name || '我的家',
      canonicalId: home.id,
    }
  }

  if (input.targetType === 'post') {
    if (!input.spaceId) return null
    const space = await getSpaceById(input.spaceId)
    if (!space || space.hiddenAt) return null
    const post = await getBlogPost(space.id, input.targetId)
    if (!post || post.hiddenAt || post.parentId) return null
    return {
      ownerUserId: post.authorUsername,
      targetTitle: post.title?.trim() || '无标题文章',
      canonicalId: `${space.id}:${post.id}`,
    }
  }

  // plugin / mini-program
  const plugin = await getCommunityPluginRecord(input.targetId).catch(() => null)
  if (plugin && !plugin.delistedAt) {
    return {
      ownerUserId: plugin.authorUsername,
      targetTitle: plugin.manifest.name || '小工具',
      canonicalId: plugin.id,
    }
  }
  if (input.spaceId) {
    const programs = await loadPrograms(input.spaceId).catch(() => [])
    const prog = programs.find((item) => item.id === input.targetId && !item.hiddenAt)
    if (prog) {
      return {
        ownerUserId: prog.owner,
        targetTitle: prog.live?.title || '小程序',
        canonicalId: `${input.spaceId}:${prog.id}`,
      }
    }
  }
  return null
}

/**
 * POST /api/stay/heartbeat
 * Authenticated-only low-frequency valid stay heartbeat (returns 401 when signed out).
 * Only records logged-in, non-author visits. Never exposes stay_visit_states or visitor identity.
 */
export async function POST(request: Request) {
  try {
    assertSameOrigin(request)
  } catch {
    return apiError('forbidden_origin', '来源不合法', 403)
  }

  let viewer
  try {
    viewer = await requireUserFromRequest(request)
  } catch {
    return apiError('unauthorized', '请先登录', 401)
  }

  let body: {
    targetType?: unknown
    targetId?: unknown
    spaceId?: unknown
    deltaSeconds?: unknown
    sessionSeconds?: unknown
    sessionId?: unknown
    localHour?: unknown
  }
  try {
    const parsed = (await request.json()) as unknown
    if (!parsed || typeof parsed !== 'object') return apiError('invalid_input', '请求格式错误', 400)
    body = parsed as typeof body
  } catch {
    return apiError('invalid_input', '请求格式错误', 400)
  }

  const targetType = parseTargetType(body.targetType)
  const targetId = typeof body.targetId === 'string' ? body.targetId.trim() : ''
  const spaceId = typeof body.spaceId === 'string' ? body.spaceId.trim() : undefined
  const deltaRaw = typeof body.deltaSeconds === 'number' ? body.deltaSeconds : NaN
  const sessionRaw = typeof body.sessionSeconds === 'number' ? body.sessionSeconds : NaN
  const localHourRaw = typeof body.localHour === 'number' ? body.localHour : new Date().getHours()
  const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim().slice(0, 64) : undefined

  if (!targetType || !targetId || !Number.isFinite(deltaRaw) || !Number.isFinite(sessionRaw)) {
    return apiError('invalid_input', '参数不完整', 400)
  }
  // Discard noisy visits under 10s total session time.
  if (sessionRaw < 10) {
    return NextResponse.json({ ok: true, ignored: true })
  }

  const deltaSeconds = Math.min(60, Math.max(1, Math.round(deltaRaw)))
  const sessionSeconds = Math.min(1800, Math.max(deltaSeconds, Math.round(sessionRaw)))
  const localHour = Math.min(23, Math.max(0, Math.floor(localHourRaw)))

  const resolved = await resolveTargetOwner({ targetType, targetId, spaceId })
  if (!resolved || viewer.username === resolved.ownerUserId) {
    return NextResponse.json({ ok: true, ignored: true })
  }

  try {
    await recordStayHeartbeat({
      visitorUserId: viewer.username,
      ownerUserId: resolved.ownerUserId,
      targetType,
      targetId: resolved.canonicalId,
      targetTitle: resolved.targetTitle,
      deltaSeconds,
      sessionSeconds,
      sessionId,
      localHour,
    })
  } catch {
    return apiError('internal_error', '记录失败', 500)
  }

  return NextResponse.json({ ok: true })
}
