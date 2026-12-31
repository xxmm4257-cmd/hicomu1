import { apiError, assertSameOrigin, json } from '../../../lib/http'
import { requireUserFromRequest } from '../../../lib/session'
import { getHomeBySlug } from '../../../lib/communities'
import { findUser } from '../../../lib/users'
import { ANON_BATCH_MAX, ANON_BODY_MAX, createAnonThreads, listAnonThreads } from '../../../lib/anon-dm'

export async function GET(request: Request) {
  let user
  try {
    user = await requireUserFromRequest(request)
  } catch {
    return apiError('unauthorized', '未登录', 401)
  }

  try {
    return json({ threads: await listAnonThreads(user.username) })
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
    return apiError('unauthorized', '未登录', 401)
  }

  let body: {
    mode?: unknown
    body?: unknown
    revealMyTags?: unknown
    count?: unknown
    communitySpaceId?: unknown
    targetSlug?: unknown
    targetUsername?: unknown
    targetUsernames?: unknown
  }
  try {
    const parsed = (await request.json()) as unknown
    if (!parsed || typeof parsed !== 'object') return apiError('invalid_input', '请求格式错误', 400)
    body = parsed as typeof body
  } catch {
    return apiError('invalid_input', '请求格式错误', 400)
  }

  const mode =
    body.mode === 'doorstep'
      ? 'doorstep'
      : body.mode === 'friend'
        ? 'friend'
        : body.mode === 'pick'
          ? 'pick'
          : 'random'
  if (typeof body.body !== 'string') return apiError('empty_message', '消息不能为空', 400)

  let targetUsername: string | null = null
  let targetUsernames: string[] | null = null
  if (mode === 'doorstep') {
    const slug = typeof body.targetSlug === 'string' ? body.targetSlug.trim() : ''
    if (!slug) return apiError('invalid_input', '缺少收信对象', 400)
    const home = await getHomeBySlug(slug)
    if (home && !home.hiddenAt && home.visibility !== 'self') {
      targetUsername = home.ownerUsername
    } else {
      const targetUser = await findUser(slug)
      if (targetUser) targetUsername = targetUser.username
    }
    if (!targetUsername) return apiError('user_not_found', '找不到对方的主页', 404)
  } else if (mode === 'friend') {
    const raw = typeof body.targetUsername === 'string' ? body.targetUsername.trim() : ''
    if (!raw) return apiError('invalid_input', '请选择要寄信的好友', 400)
    targetUsername = raw
  } else if (mode === 'pick') {
    if (!Array.isArray(body.targetUsernames)) {
      return apiError('no_recipients', '请至少选择 1 位收信人', 400)
    }
    targetUsernames = body.targetUsernames
      .filter((u): u is string => typeof u === 'string')
      .map((u) => u.trim())
      .filter(Boolean)
    if (targetUsernames.length === 0) {
      return apiError('no_recipients', '请至少选择 1 位收信人', 400)
    }
  }

  const communitySpaceId =
    mode === 'random' && typeof body.communitySpaceId === 'string' && body.communitySpaceId.trim()
      ? body.communitySpaceId.trim()
      : null

  const count =
    mode === 'random' && typeof body.count === 'number' && Number.isFinite(body.count)
      ? Math.max(1, Math.min(ANON_BATCH_MAX, Math.floor(body.count)))
      : 1

  try {
    const threads = await createAnonThreads({
      from: user.username,
      mode,
      body: body.body,
      revealMyTags: body.revealMyTags === true,
      count,
      communitySpaceId,
      targetUsername,
      targetUsernames,
    })
    return json({ thread: threads[0], threads, count: threads.length }, { status: 201 })
  } catch (error) {
    const code = (error as Error).message
    if (code === 'empty_message') return apiError(code, '信件内容不能为空', 400)
    if (code === 'message_too_long') return apiError(code, `内容不能超过 ${ANON_BODY_MAX} 字`, 400)
    if (code === 'cannot_dm_self') return apiError(code, '不能给自己寄匿名信', 400)
    if (code === 'anon_disabled') return apiError(code, '对方暂不接收匿名信', 403)
    if (code === 'not_friends') return apiError(code, '只能指定寄给自己的好友', 403)
    if (code === 'forbidden_recipient') return apiError(code, '只能指定寄给好友或同社区成员', 403)
    if (code === 'no_recipients') return apiError(code, '请至少选择 1 位收信人', 400)
    if (code === 'too_many_recipients') {
      return apiError(code, `单次最多寄给 ${ANON_BATCH_MAX} 人`, 400)
    }
    if (code === 'forbidden_community') return apiError(code, '只能向自己已加入的社区寄信', 403)
    if (code === 'no_active_recipients') {
      return apiError(code, '该范围内近 7 日暂没有可寄送的活跃用户', 409)
    }
    if (code === 'user_not_found') return apiError(code, '找不到收信对象', 404)
    return apiError('internal_error', '寄出失败，请稍后再试', 500)
  }
}
