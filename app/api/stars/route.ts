import { apiError, assertSameOrigin, json } from '@/lib/http'
import { requireUserFromRequest } from '@/lib/session'
import { isSiteAdmin } from '@/lib/users'
import {
  STAR_MAX_LEN,
  eraseStar,
  foldStar,
  getStarBoxOverview,
  shakeStar,
} from '@/lib/stars'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  let user
  try {
    user = await requireUserFromRequest(request)
  } catch {
    return apiError('unauthorized', '请先登录', 401)
  }

  const url = new URL(request.url)
  const mode = url.searchParams.get('mode')
  const admin = isSiteAdmin(user)

  try {
    if (mode === 'shake') {
      const rawExclude = url.searchParams.get('exclude') ?? ''
      const excludeIds = rawExclude
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(-60)
      const result = await shakeStar({
        viewerUsername: user.username,
        isSiteAdmin: admin,
        excludeIds,
      })
      return json(result)
    }
    const overview = await getStarBoxOverview({
      viewerUsername: user.username,
      isSiteAdmin: admin,
    })
    return json(overview)
  } catch {
    return apiError('internal_error', '打开星星盒失败，请稍后再试', 500)
  }
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request)
  } catch {
    return apiError('forbidden_origin', '来源不合法', 403)
  }

  let user
  try {
    user = await requireUserFromRequest(request)
  } catch {
    return apiError('unauthorized', '请先登录', 401)
  }

  let body: { body?: unknown }
  try {
    const parsed = (await request.json()) as unknown
    if (!parsed || typeof parsed !== 'object') return apiError('invalid_input', '请求格式错误', 400)
    body = parsed as { body?: unknown }
  } catch {
    return apiError('invalid_input', '请求格式错误', 400)
  }

  if (typeof body.body !== 'string') return apiError('empty_body', '写点什么再折进去吧', 400)

  try {
    const result = await foldStar({
      authorUsername: user.username,
      isSiteAdmin: isSiteAdmin(user),
      body: body.body,
    })
    return json(result, { status: 201 })
  } catch (error) {
    const code = (error as Error).message
    if (code === 'empty_body') return apiError(code, '写点什么再折进去吧', 400)
    if (code === 'body_too_long') {
      return apiError(code, `每颗星星最多 ${STAR_MAX_LEN} 字`, 400)
    }
    return apiError('internal_error', '放入失败，请稍后再试', 500)
  }
}

export async function DELETE(request: Request) {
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

  const id = new URL(request.url).searchParams.get('id')?.trim() ?? ''
  if (!id) return apiError('invalid_input', '缺少参数', 400)

  try {
    await eraseStar({ id, actorUsername: user.username, isSiteAdmin: isSiteAdmin(user) })
    return json({ ok: true })
  } catch (error) {
    const code = (error as Error).message
    if (code === 'not_found') return apiError(code, '这颗星星不见了', 404)
    if (code === 'forbidden') return apiError(code, '没有权限擦除', 403)
    return apiError('internal_error', '擦除失败', 500)
  }
}
