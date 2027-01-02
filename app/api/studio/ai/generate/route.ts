import { apiError, assertSameOrigin, json } from '../../../../../lib/http'
import { requireUserFromRequest } from '../../../../../lib/session'
import { canAuthorInSpace } from '../../../../../lib/community-plugins'
import { generatePluginWithAi, type AiChatMessage, type PluginDraftPayload } from '../../../../../lib/ai-plugin-gen'
import type { PluginSurfaceKind } from '../../../../../lib/community-plugin-shared'

/**
 * Stateless AI proxy for the Plugin Studio.
 * User BYOK API keys arrive per request from browser localStorage and are NEVER written
 * to disk or logged.
 */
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

  let body: Record<string, unknown>
  try {
    const parsed = (await request.json()) as unknown
    if (!parsed || typeof parsed !== 'object') return apiError('invalid_input', '请求格式错误', 400)
    body = parsed as Record<string, unknown>
  } catch {
    return apiError('invalid_input', '请求格式错误', 400)
  }

  const spaceId = typeof body.spaceId === 'string' ? body.spaceId : ''
  let spaceName = ''
  let spaceKind = 'home'
  if (spaceId) {
    const auth = await canAuthorInSpace(spaceId, user.username)
    if (!auth.ok || !auth.space) return apiError('forbidden', '没有这个空间的开发权限', 403)
    spaceName = auth.space.name
    spaceKind = auth.space.kind
  }

  const messages = Array.isArray(body.messages) ? (body.messages as AiChatMessage[]) : []
  const currentDraft =
    typeof body.currentDraft === 'object' && body.currentDraft !== null
      ? (body.currentDraft as Partial<PluginDraftPayload>)
      : undefined
  const targetSurface =
    typeof body.targetSurface === 'string' ? (body.targetSurface as PluginSurfaceKind) : 'home-widget'

  try {
    const result = await generatePluginWithAi({
      providerId: typeof body.providerId === 'string' ? body.providerId : undefined,
      baseUrl: typeof body.baseUrl === 'string' ? body.baseUrl : undefined,
      model: typeof body.model === 'string' ? body.model : undefined,
      apiKey: typeof body.apiKey === 'string' ? body.apiKey : undefined,
      useSiteDefault: body.useSiteDefault === true,
      messages,
      currentDraft,
      targetSurface,
      spaceName,
      spaceKind,
    })
    return json({ ok: true, ...result })
  } catch (error) {
    const code = (error as Error).message
    if (code === 'site_ai_not_configured') {
      return apiError(code, '站点未配置默认 AI 模型，请填入你自己的 API Key（仅存本机浏览器）', 400)
    }
    if (code === 'missing_api_key') return apiError(code, '请先填写 API Key', 400)
    if (code === 'invalid_base_url') return apiError(code, '接口地址格式不对', 400)
    if (code === 'blocked_base_url') {
      return apiError(code, '不允许访问内网或本机地址，请填写公网模型接口地址', 400)
    }
    if (code === 'ai_redirect_blocked') {
      return apiError(code, '模型接口不允许重定向，请填写最终的直连接口地址', 502)
    }
    if (code === 'network_error') return apiError(code, '无法连接到该模型接口', 502)
    if (code === 'invalid_model') return apiError(code, '请选择或输入模型名', 400)
    if (code === 'empty_messages') return apiError(code, '请输入你的需求描述', 400)
    if (code === 'ai_invalid_output') return apiError(code, 'AI 返回的内容无法解析为插件代码，请换句话再试一次', 502)
    if (code.startsWith('ai_upstream_error:')) {
      return apiError('ai_upstream_error', code.slice('ai_upstream_error:'.length), 502)
    }
    return apiError('internal_error', 'AI 生成失败，请稍后重试', 500)
  }
}
