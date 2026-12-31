import { apiError, assertSameOrigin, json } from '../../../../lib/http'
import { requireUserFromRequest } from '../../../../lib/session'
import { isSiteAdmin } from '../../../../lib/users'
import {
  GUESTBOOK_MAX_LEN,
  addGuestbookEntry,
  eraseGuestbookEntry,
  listGuestbookEntries,
} from '../../../../lib/explore-guestbook'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  let user
  try {
    user = await requireUserFromRequest(request)
  } catch {
    return apiError('unauthorized', '请先登录', 401)
  }
  try {
    const data = await listGuestbookEntries({
      viewerUsername: user.username,
      isSiteAdmin: isSiteAdmin(user),
    })
    return json(data)
  } catch {
    return apiError('internal_error', '加载失败', 500)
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
    return apiError('unauthorized', '请先登录再落笔留言', 401)
  }

  let body: { body?: unknown; font?: unknown }
  try {
    const parsed = (await request.json()) as unknown
    if (!parsed || typeof parsed !== 'object') return apiError('invalid_input', '请求格式错误', 400)
    body = parsed as { body?: unknown; font?: unknown }
  } catch {
    return apiError('invalid_input', '请求格式错误', 400)
  }

  if (typeof body.body !== 'string') return apiError('empty_body', '写点什么再留下吧', 400)

  try {
    const entry = await addGuestbookEntry({
      username: user.username,
      body: body.body,
      font: body.font === 'random' ? undefined : body.font,
      isSiteAdmin: isSiteAdmin(user),
    })
    return json({ entry }, { status: 201 })
  } catch (error) {
    const code = (error as Error).message
    if (code === 'empty_body') return apiError(code, '写点什么再留下吧', 400)
    if (code === 'body_too_long') {
      return apiError(code, `留言最多 ${GUESTBOOK_MAX_LEN} 字`, 400)
    }
    if (code === 'rate_limited') return apiError(code, '刚留下一笔，稍等片刻再写吧', 429)
    return apiError('internal_error', '落笔失败，请稍后再试', 500)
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

  const url = new URL(request.url)
  const id = url.searchParams.get('id')?.trim() ?? ''
  if (!id) return apiError('invalid_input', '缺少留言编号', 400)

  try {
    await eraseGuestbookEntry({
      id,
      actorUsername: user.username,
      isSiteAdmin: isSiteAdmin(user),
    })
    return json({ ok: true })
  } catch (error) {
    const code = (error as Error).message
    if (code === 'not_found') return apiError(code, '留言不存在', 404)
    if (code === 'forbidden') return apiError(code, '没有权限擦除这条留言', 403)
    return apiError('internal_error', '擦除失败', 500)
  }
}
