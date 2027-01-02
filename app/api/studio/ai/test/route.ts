import { apiError, assertSameOrigin, json } from '../../../../../lib/http'
import { requireUserFromRequest } from '../../../../../lib/session'
import { resolveAiConnection } from '../../../../../lib/ai-space-agent'
import { assertSafeAiBaseUrl, formatAiUpstreamError, safeAiFetch } from '../../../../../lib/ai-fetch'

/**
 * Quick 10-second connectivity ping for the user's selected AI preset + API key.
 * Keys are never stored or logged on the server.
 */
export async function POST(request: Request) {
  try {
    assertSameOrigin(request)
  } catch {
    return apiError('forbidden_origin', '来源不合法', 403)
  }

  try {
    await requireUserFromRequest(request)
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

  let conn: ReturnType<typeof resolveAiConnection>
  try {
    conn = resolveAiConnection({
      providerId: typeof body.providerId === 'string' ? body.providerId : undefined,
      baseUrl: typeof body.baseUrl === 'string' ? body.baseUrl : undefined,
      model: typeof body.model === 'string' ? body.model : undefined,
      apiKey: typeof body.apiKey === 'string' ? body.apiKey : undefined,
      useSiteDefault: body.useSiteDefault === true,
    })
  } catch (err) {
    const code = (err as Error).message
    if (code === 'missing_api_key') return apiError(code, '请先填写 API Key', 400)
    if (code === 'invalid_base_url') return apiError(code, '接口地址格式不对', 400)
    if (code === 'invalid_model') return apiError(code, '请填写模型名称', 400)
    return apiError(code, '站点未配置默认 AI 模型', 400)
  }

  try {
    await assertSafeAiBaseUrl(conn.baseUrl, { allowPrivate: conn.allowPrivate })
  } catch (err) {
    const code = (err as Error).message
    if (code === 'blocked_base_url') {
      return apiError(code, '不允许访问内网或本机地址，请填写公网模型接口地址', 400)
    }
    if (code === 'invalid_base_url') return apiError(code, '接口地址格式不对', 400)
    return apiError('network_error', '无法解析该模型接口地址', 502)
  }

  const startedAt = Date.now()
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 12_000)

  try {
    let res: Response
    if (conn.protocol === 'anthropic') {
      res = await safeAiFetch(
        `${conn.baseUrl}/messages`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': conn.apiKey,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model: conn.model,
            max_tokens: 12,
            messages: [{ role: 'user', content: 'ping' }],
          }),
          signal: controller.signal,
        },
        { allowPrivate: conn.allowPrivate },
      )
    } else {
      const headers: Record<string, string> = { 'content-type': 'application/json' }
      if (conn.apiKey) headers.authorization = `Bearer ${conn.apiKey}`
      res = await safeAiFetch(
        `${conn.baseUrl}/chat/completions`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: conn.model,
            max_tokens: 12,
            messages: [{ role: 'user', content: 'ping' }],
          }),
          signal: controller.signal,
        },
        { allowPrivate: conn.allowPrivate },
      )
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '')
      console.warn(`[ai/test] upstream error (${res.status}):`, errText.slice(0, 160))
      return apiError('upstream_error', formatAiUpstreamError(res.status), 502)
    }
    return json({ ok: true, latencyMs: Date.now() - startedAt, model: conn.model })
  } catch (err) {
    const code = err instanceof Error ? err.message : ''
    if (code === 'blocked_base_url') {
      return apiError(code, '不允许访问内网或本机地址，请填写公网模型接口地址', 400)
    }
    if (code === 'ai_redirect_blocked') {
      return apiError(code, '模型接口不允许重定向，请填写最终的直连接口地址', 502)
    }
    const aborted = err instanceof Error && err.name === 'AbortError'
    return apiError('network_error', aborted ? '连接超时（12秒），请检查接口地址或网络' : '无法连接到该模型接口', 502)
  } finally {
    clearTimeout(timeout)
  }
}
