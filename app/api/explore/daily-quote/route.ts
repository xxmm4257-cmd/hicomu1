import { apiError, assertSameOrigin, json } from '../../../../lib/http'
import { requireUserFromRequest } from '../../../../lib/session'
import {
  DAILY_QUOTE_MAX_LEN,
  getDailyQuote,
  updateDailyQuote,
} from '../../../../lib/explore-daily-quote'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  try {
    await requireUserFromRequest(request)
  } catch {
    return apiError('unauthorized', '请先登录', 401)
  }
  try {
    return json({ quote: await getDailyQuote() })
  } catch {
    return apiError('internal_error', '读取失败', 500)
  }
}

export async function PATCH(request: Request) {
  try {
    assertSameOrigin(request)
  } catch {
    return apiError('forbidden_origin', '来源不合法', 403)
  }

  let user
  try {
    user = await requireUserFromRequest(request)
  } catch {
    return apiError('unauthorized', '请先登录再写下今日一句', 401)
  }

  let body: { text?: unknown }
  try {
    const parsed = (await request.json()) as unknown
    if (!parsed || typeof parsed !== 'object') return apiError('invalid_input', '请求格式错误', 400)
    body = parsed as { text?: unknown }
  } catch {
    return apiError('invalid_input', '请求格式错误', 400)
  }

  if (typeof body.text !== 'string') return apiError('empty_quote', '内容不能为空', 400)

  try {
    const quote = await updateDailyQuote({ username: user.username, text: body.text })
    return json({ quote })
  } catch (error) {
    const code = (error as Error).message
    if (code === 'empty_quote') return apiError(code, '写点什么再保存吧', 400)
    if (code === 'quote_too_long') {
      return apiError(code, `今日一句最多 ${DAILY_QUOTE_MAX_LEN} 字`, 400)
    }
    if (code === 'rate_limited') return apiError(code, '刚改过一句，稍等半分钟再写吧', 429)
    return apiError('internal_error', '保存失败，请稍后再试', 500)
  }
}
