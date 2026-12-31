import { apiError, assertSameOrigin, json } from '../../../../../../lib/http'
import { requireUserFromRequest } from '../../../../../../lib/session'
import { getCommunityById, getMembership } from '../../../../../../lib/communities'
import { assertPluginEnabled } from '../../../../../../lib/plugins/host'
import { getQaQuestion, publicQaReadable } from '../../../../../../lib/qa'
import { voteQaPoll } from '../../../../../../lib/qa-polls'

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    assertSameOrigin(request)
  } catch {
    return apiError('forbidden_origin', '来源不合法', 403)
  }

  let user
  try {
    user = await requireUserFromRequest(request)
  } catch {
    return apiError('unauthorized', '请先登录后再投票', 401)
  }

  let body: { questionId?: unknown; optionIndex?: unknown }
  try {
    const parsed = (await request.json()) as unknown
    if (!parsed || typeof parsed !== 'object') return apiError('invalid_input', '请求格式错误', 400)
    body = parsed as typeof body
  } catch {
    return apiError('invalid_input', '请求格式错误', 400)
  }

  const questionId = typeof body.questionId === 'string' ? body.questionId.trim() : ''
  if (!questionId || typeof body.optionIndex !== 'number') {
    return apiError('invalid_input', '缺少参数', 400)
  }

  try {
    const { id } = await context.params
    const community = await getCommunityById(id)
    if (!community || community.hiddenAt) return apiError('not_found', '社区不存在', 404)
    await assertPluginEnabled(community.id, 'qa')

    const question = await getQaQuestion(community.id, questionId)
    if (!question || question.hiddenAt || !question.pollOptions || question.pollOptions.length < 2) {
      return apiError('not_found', '该问题没有预制选项', 404)
    }

    const membership = await getMembership(community.id, user.username)
    if (!membership && !publicQaReadable(community, null, question)) {
      return community.visibility === 'private'
        ? apiError('not_found', '问题不存在', 404)
        : apiError('not_a_member', '加入社区后才能参与', 403)
    }

    const poll = await voteQaPoll({
      spaceId: community.id,
      questionId: question.id,
      options: question.pollOptions,
      username: user.username,
      optionIndex: body.optionIndex,
    })
    return json({ poll })
  } catch (error) {
    const code = (error as Error).message
    if (code === 'invalid_option') return apiError(code, '选项无效', 400)
    if (code === 'plugin_disabled' || code === 'invalid_community_id') {
      return apiError('not_found', '问题不存在', 404)
    }
    return apiError('internal_error', '提交失败，请稍后再试', 500)
  }
}
