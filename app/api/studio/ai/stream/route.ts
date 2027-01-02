import { apiError, assertSameOrigin } from '../../../../../lib/http'
import { requireUserFromRequest } from '../../../../../lib/session'
import { ensureHomeForUser } from '../../../../../lib/communities'
import {
  canAuthorInSpace,
  currentApprovedVersion,
  currentSiteApprovedVersion,
  effectivePublishTier,
  getCommunityPluginCode,
  getCommunityPluginRecord,
  listCommunityPluginRecords,
  resolveReadablePluginVersion,
} from '../../../../../lib/community-plugins'
import { portalSnapshot } from '../../../../../lib/portal'
import { loadCommunityManifest } from '../../../../../lib/plugins/host'
import { loadPersonalPlugins } from '../../../../../lib/personal-plugins'
import {
  applySpaceAgentPlan,
  dispatchSpaceAgentPlan,
  resolveAiConnection,
  streamSpaceAgentModel,
} from '../../../../../lib/ai-space-agent'
import { assertSafeAiBaseUrl } from '../../../../../lib/ai-fetch'
import type { AiChatMessage } from '../../../../../lib/ai-plugin-gen'

export const maxDuration = 300

/**
 * True Server-Sent Events streaming endpoint for the bottom AI command bar.
 * Streams real-time status/reasoning/content progress from the model, applies the
 * resulting page mutations directly to the space, and pushes back live runtimes.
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

  const mode = body.mode === 'personal' ? 'personal' : 'space'
  const currentPath = typeof body.currentPath === 'string' ? body.currentPath.slice(0, 200) : undefined
  const spaceId = typeof body.spaceId === 'string' ? body.spaceId : ''

  let targetSpace: Awaited<ReturnType<typeof ensureHomeForUser>> | null = null
  if (mode === 'personal' || spaceId === 'personal') {
    targetSpace = await ensureHomeForUser(user.username, user.displayName)
  } else {
    const auth = await canAuthorInSpace(spaceId, user.username)
    if (!auth.ok || !auth.space) return apiError('forbidden', '没有这个空间的编辑权限', 403)
    targetSpace = auth.space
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
    if (code === 'missing_api_key') return apiError(code, '请先点右下角齿轮填写 API Key', 400)
    if (code === 'invalid_base_url') return apiError(code, '接口地址格式不对', 400)
    if (code === 'invalid_model') return apiError(code, '请选择或输入模型名', 400)
    return apiError(code, '站点未配置默认 AI 模型，请填入你自己的 API Key', 400)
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

  const messages = Array.isArray(body.messages) ? (body.messages as AiChatMessage[]) : []
  if (messages.length === 0) return apiError('empty_messages', '请输入想对页面做的修改', 400)

  const portal = portalSnapshot(await loadCommunityManifest(targetSpace.id), targetSpace.kind)
  let focusedPlugin: {
    id: string
    name: string
    code: string
    configSchema: Record<string, unknown>
  } | null = null
  const focusedPluginId = typeof body.focusedPluginId === 'string' ? body.focusedPluginId : ''
  if (focusedPluginId) {
    const rec = await getCommunityPluginRecord(focusedPluginId)
    if (rec && !rec.delistedAt) {
      const access = await resolveReadablePluginVersion(rec, user.username)
      if (!access.ok) {
        return apiError('forbidden', '没有这个插件的访问权限', 403)
      }
      const code = access.version
        ? (await getCommunityPluginCode(rec.id, access.version.version)) ?? ''
        : ''
      focusedPlugin = {
        id: rec.id,
        name: rec.manifest.name,
        code,
        configSchema: rec.manifest.configSchema,
      }
    }
  }

  const personalState = await loadPersonalPlugins(user.username)
  const allRecords = await listCommunityPluginRecords()
  const availablePlugins = allRecords
    .filter((rec) => {
      if (rec.delistedAt) return false
      const tier = effectivePublishTier(rec)
      if (tier === 'site') return Boolean(currentSiteApprovedVersion(rec))
      if (rec.originSpaceId === targetSpace.id || rec.authorUsername === user.username) {
        return Boolean(currentApprovedVersion(rec))
      }
      return false
    })
    .slice(0, 40)
    .map((rec) => ({
      id: rec.id,
      name: rec.manifest.name,
      description: rec.manifest.description.slice(0, 80),
      surfaces: rec.manifest.surfaces.map((s) => s.type),
      configKeys: Object.keys(rec.manifest.configSchema?.properties ?? {}),
    }))

  const ctx = {
    space: targetSpace,
    actor: user.username,
    portal,
    personalState,
    availablePlugins,
    mode: mode as 'space' | 'personal',
    currentPath,
    focusedPlugin,
  }

  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
        } catch {
          // Stream closed by client.
        }
      }

      const abort = new AbortController()
      let abortReason: 'client' | 'idle' | 'total' | null = null
      const onClientAbort = () => {
        abortReason = 'client'
        abort.abort()
      }
      request.signal.addEventListener('abort', onClientAbort)

      // Allow up to 6 minutes total while enforcing a 90s idle timeout if upstream stalls.
      const totalTimeout = setTimeout(() => {
        abortReason = 'total'
        abort.abort()
      }, 360_000)

      let idleTimeout = setTimeout(() => {
        abortReason = 'idle'
        abort.abort()
      }, 90_000)
      const resetIdle = () => {
        clearTimeout(idleTimeout)
        idleTimeout = setTimeout(() => {
          abortReason = 'idle'
          abort.abort()
        }, 90_000)
      }

      // Send SSE comment heartbeat every 10s so reverse proxies/CDNs do not drop long streams.
      const keepalive = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(': keepalive\n\n'))
        } catch {
          // Stream closed by client.
        }
      }, 10_000)

      let lastTick = 0
      try {
        send('status', { stage: 'connecting', text: `正在连接 ${conn.model}…` })
        const rawText = await streamSpaceAgentModel({
          connection: conn,
          ctx,
          messages,
          signal: abort.signal,
          onChunk: ({ kind, totalChars }) => {
            resetIdle()
            const now = Date.now()
            if (now - lastTick < 140) return
            lastTick = now
            send('status', {
              stage: kind === 'reasoning' ? 'thinking' : 'generating',
              chars: totalChars,
              text:
                kind === 'reasoning'
                  ? `正在思考方案（${totalChars} 字）…`
                  : `正在编写页面改动（已生成 ${totalChars} 字）…`,
            })
          },
        })

        const result = await dispatchSpaceAgentPlan(portal, rawText, { mode, kind: targetSpace.kind }, async (plan) => {
          send('status', { stage: 'applying', text: '正在将改动实时应用到页面…' })
          return applySpaceAgentPlan(ctx, plan)
        })
        if (result.type === 'layout_proposal') send('layout_proposal', result.proposal)
        else send('done', result.applied)
      } catch (err) {
        const msg = err instanceof Error ? err.message : '生成失败'
        if (err instanceof Error && err.name === 'AbortError') {
          send('error', {
            message:
              abortReason === 'idle'
                ? '模型长时间无响应（90秒超时），建议精简需求或先做基础骨架'
                : abortReason === 'total'
                  ? '单次生成超过 6 分钟上限，建议先做核心骨架再分步扩展'
                  : '已取消生成',
          })
        } else if (msg === 'ai_truncated_output') {
          send('error', {
            message: '单次输出过长被模型截断，建议先让 AI 做出核心骨架，再分步扩展功能',
          })
        } else if (msg === 'ai_layout_unavailable') {
          send('error', { message: '请先在支持双端布局的空间应用一个快速开始预设' })
        } else if (msg === 'ai_layout_mixed') {
          send('error', { message: '请一次只调整一个设备的布局，不要同时改动插件' })
        } else if (msg === 'ai_invalid_layout') {
          send('error', { message: '生成的布局超出边界或模块重叠，未保存任何改动' })
        } else if (msg === 'ai_invalid_output' || msg === 'ai_empty_actions') {
          send('error', { message: '模型输出未能解析为页面变更，换句话或换个模型再试试' })
        } else if (msg === 'blocked_base_url') {
          send('error', { message: '不允许访问内网或本机地址，请填写公网模型接口地址' })
        } else if (msg === 'ai_redirect_blocked') {
          send('error', { message: '模型接口不允许重定向，请填写最终的直连接口地址' })
        } else if (msg === 'network_error') {
          send('error', { message: '无法连接到该模型接口' })
        } else if (msg.startsWith('ai_upstream_error:')) {
          send('error', { message: msg.slice('ai_upstream_error:'.length) })
        } else if (msg === 'patch_not_matched') {
          send('error', {
            message: '未能精确定位到需要修补的代码片段，请再描述具体一点，或让 AI 重新生成该部分',
          })
        } else if (msg === 'patch_missing_target') {
          send('error', { message: '请先选择或聚焦一个要修改的插件' })
        } else if (msg === 'wrong_space') {
          send('error', { message: '目标插件属于其他空间，请重试让 AI 在当前空间生成定制版本' })
        } else if (msg === 'code_too_large') {
          send('error', { message: '生成的代码超出 5MB 限制，请让 AI 精简代码后重试' })
        } else if (msg === 'forbidden') {
          send('error', { message: '没有当前空间的编辑权限' })
        } else {
          send('error', { message: msg || 'AI 生成失败' })
        }
      } finally {
        clearTimeout(totalTimeout)
        clearTimeout(idleTimeout)
        clearInterval(keepalive)
        request.signal.removeEventListener('abort', onClientAbort)
        try {
          controller.close()
        } catch {
          // Already closed.
        }
      }
    },
  })

  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    },
  })
}
