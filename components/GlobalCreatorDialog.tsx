'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { AI_PROVIDER_PRESETS, findAiPreset } from '@/lib/ai-presets'
import { PluginEditModal } from './PluginEditModal'

interface StoredAiSettings {
  useSiteDefault: boolean
  providerId: string
  baseUrl: string
  model: string
  keysByProvider: Record<string, string>
}

export interface CreatorEditableSpace {
  id: string
  name: string
  kind: 'home' | 'community' | 'explore'
}

export interface CreatorTouchedPlugin {
  id: string
  name: string
  surface?: 'shell-dock' | 'shell-tab' | 'chat-tool' | 'content-addon'
}

export interface CreatorChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  targetMode?: 'personal' | 'space'
  patchCount?: number
  nextSteps?: string[]
  touchedPlugins?: CreatorTouchedPlugin[]
}

const SETTINGS_STORAGE_KEY = 'hicomu-ai-bar-settings-v2'
const CHAT_STORAGE_KEY = 'hicomu-creator-messages-v1'

const PERSONAL_STARTERS = [
  '做一个全局悬浮番茄钟，支持开始暂停和统计今日次数',
  '做一个常驻灵感便签挂件，数据保存在个人存储里',
  '做一个独立导航页，展示我的个人每日待办清单',
  '做一个聊天工具卡片，方便在聊天室里快速发起投票',
]

const SPACE_STARTERS = [
  '把页面换成温暖的晚霞毛玻璃风格，自动适配亮暗模式',
  '添加一个柔和的星空 Canvas 动态背景',
  '添加一个极简的每日一句与打卡小部件',
]

function defaultAiSettings(siteDefaultConfigured: boolean): StoredAiSettings {
  return {
    useSiteDefault: siteDefaultConfigured,
    providerId: 'deepseek',
    baseUrl: findAiPreset('deepseek')?.baseUrl ?? 'https://api.deepseek.com/v1',
    model: findAiPreset('deepseek')?.defaultModel ?? 'deepseek-chat',
    keysByProvider: {},
  }
}

function readAiSettings(siteDefaultConfigured: boolean): StoredAiSettings {
  const fallback = defaultAiSettings(siteDefaultConfigured)
  if (typeof window === 'undefined') return fallback
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as Partial<StoredAiSettings>
    return {
      useSiteDefault:
        typeof parsed.useSiteDefault === 'boolean'
          ? parsed.useSiteDefault && siteDefaultConfigured
          : fallback.useSiteDefault,
      providerId: typeof parsed.providerId === 'string' ? parsed.providerId : fallback.providerId,
      baseUrl: typeof parsed.baseUrl === 'string' ? parsed.baseUrl : fallback.baseUrl,
      model: typeof parsed.model === 'string' ? parsed.model : fallback.model,
      keysByProvider:
        parsed.keysByProvider && typeof parsed.keysByProvider === 'object'
          ? parsed.keysByProvider
          : {},
    }
  } catch {
    return fallback
  }
}

function readStoredMessages(): CreatorChatMessage[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = localStorage.getItem(CHAT_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter(
        (m): m is CreatorChatMessage =>
          Boolean(m && typeof m.id === 'string' && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string'),
      )
      .slice(-24)
  } catch {
    return []
  }
}

export function GlobalCreatorDialog({
  active,
  open,
  pathname,
  editableSpace,
  homeSpaceId,
  isSiteAdmin,
  siteAiDefault,
  focusedPlugin,
  onFocusPlugin,
  onOpenDockByPluginId,
  onBusyChange,
  onExpand,
  onMinimize,
  onExitCreatorMode,
}: {
  active: boolean
  open: boolean
  pathname: string
  editableSpace: CreatorEditableSpace | null
  homeSpaceId: string | null
  isSiteAdmin: boolean
  siteAiDefault: { configured: boolean; providerId?: string; model?: string }
  focusedPlugin: { id: string; name: string } | null
  onFocusPlugin: (plugin: { id: string; name: string } | null) => void
  onOpenDockByPluginId: (pluginId: string) => void
  onBusyChange?: (busy: boolean) => void
  onExpand: () => void
  onMinimize: () => void
  onExitCreatorMode: () => void
}) {
  const router = useRouter()
  const [targetMode, setTargetMode] = useState<'personal' | 'space'>('personal')
  const [settings, setSettings] = useState<StoredAiSettings>(() =>
    defaultAiSettings(siteAiDefault.configured),
  )
  const [activeDrawer, setActiveDrawer] = useState<'none' | 'chat' | 'config' | 'mcp'>('none')
  const [mcpTab, setMcpTab] = useState<'json' | 'cli' | 'prompt'>('json')
  const [mcpToken, setMcpToken] = useState('')
  const [mcpBusy, setMcpBusy] = useState(false)
  const [mcpCopied, setMcpCopied] = useState('')
  const [mcpTokens, setMcpTokens] = useState<Array<{ id: string; name: string; prefix: string; lastUsedAt: number | null }>>([])
  const [messages, setMessages] = useState<CreatorChatMessage[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [statusText, setStatusText] = useState('')
  const [noticeText, setNoticeText] = useState('')
  const [errorText, setErrorText] = useState('')
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState('')
  const [editingPluginId, setEditingPluginId] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const anchorRef = useRef<HTMLDivElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const noticeTimerRef = useRef<number | null>(null)
  const hydratedRef = useRef(false)

  // If user leaves an editable space, fall back cleanly to personal global mode.
  const effectiveMode: 'personal' | 'space' =
    targetMode === 'space' && editableSpace ? 'space' : 'personal'

  useEffect(() => {
    setSettings(readAiSettings(siteAiDefault.configured))
    setMessages(readStoredMessages())
    hydratedRef.current = true
  }, [siteAiDefault.configured])

  useEffect(() => {
    if (!hydratedRef.current) return
    try {
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings))
    } catch {
      // Ignore storage errors.
    }
  }, [settings])

  useEffect(() => {
    if (!hydratedRef.current) return
    try {
      localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(messages.slice(-24)))
    } catch {
      // Ignore storage errors.
    }
  }, [messages])

  useEffect(() => {
    if (activeDrawer === 'chat' && listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight
    }
  }, [activeDrawer, messages.length, busy])

  useEffect(() => {
    if (activeDrawer === 'none') return
    function onPointerDown(event: PointerEvent) {
      if (editingPluginId) return
      if (event.target instanceof Node && !anchorRef.current?.contains(event.target)) {
        setActiveDrawer('none')
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (editingPluginId || event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      setActiveDrawer('none')
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [activeDrawer, editingPluginId])

  useEffect(() => {
    onBusyChange?.(busy)
  }, [busy, onBusyChange])

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
      if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current)
    }
  }, [])

  const activePreset = findAiPreset(settings.providerId)
  const currentKey = settings.keysByProvider[settings.providerId] ?? ''

  async function runConnectionTest() {
    if (testing) return
    setTesting(true)
    setTestResult('')
    setErrorText('')
    try {
      const res = await fetch('/api/studio/ai/test', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          useSiteDefault: settings.useSiteDefault,
          providerId: settings.providerId,
          baseUrl: settings.baseUrl,
          model: settings.model,
          apiKey: settings.useSiteDefault ? undefined : currentKey,
        }),
      })
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean
        latencyMs?: number
        model?: string
        message?: string
      }
      if (res.ok && data.ok) {
        setTestResult(`连接正常 · ${data.model} (${data.latencyMs}ms)`)
      } else {
        setTestResult(data.message || '连接失败，请检查配置')
      }
    } catch {
      setTestResult('网络异常，无法连接')
    } finally {
      setTesting(false)
    }
  }

  async function loadMcpTokens() {
    try {
      const res = await fetch('/api/me/tokens')
      if (!res.ok) return
      const data = (await res.json().catch(() => null)) as {
        tokens?: Array<{ id: string; name: string; prefix: string; lastUsedAt: number | null }>
      } | null
      if (Array.isArray(data?.tokens)) setMcpTokens(data.tokens)
    } catch {
      // Ignore network errors.
    }
  }

  async function mintMcpToken() {
    if (mcpBusy) return
    setMcpBusy(true)
    setErrorText('')
    try {
      const res = await fetch('/api/me/tokens', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: `Antigravity MCP (${new Date().toLocaleDateString()})` }),
      })
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean
        token?: string
        message?: string
      } | null
      if (!res.ok || !data?.ok || !data.token) {
        setErrorText(data?.message || '生成绑定令牌失败')
        return
      }
      setMcpToken(data.token)
      await loadMcpTokens()
    } catch {
      setErrorText('网络异常，无法生成令牌')
    } finally {
      setMcpBusy(false)
    }
  }

  async function revokeMcpToken(id: string) {
    try {
      const res = await fetch(`/api/me/tokens?id=${encodeURIComponent(id)}`, { method: 'DELETE' })
      if (res.ok) await loadMcpTokens()
    } catch {
      // Ignore errors.
    }
  }

  function mcpEndpointUrl(): string {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000'
    return `${origin}/api/mcp`
  }

  function buildMcpConfigJson(tokenValue: string): string {
    const tok = tokenValue || '<点击上方生成绑定令牌>'
    return JSON.stringify(
      {
        mcpServers: {
          hicomu: {
            url: mcpEndpointUrl(),
            headers: {
              Authorization: `Bearer ${tok}`,
            },
          },
        },
      },
      null,
      2,
    )
  }

  function buildMcpCliText(tokenValue: string): string {
    const url = mcpEndpointUrl()
    const tok = tokenValue || '<你的令牌>'
    return [
      '# Claude Code 一键绑定：',
      `claude mcp add --transport http hicomu "${url}" --header "Authorization: Bearer ${tok}"`,
      '',
      '# Codex / 其他支持远程 HTTP MCP 的 CLI：',
      `# URL: ${url}`,
      `# Header: Authorization: Bearer ${tok}`,
    ].join('\n')
  }

  function buildUniversalPromptText(): string {
    return [
      '请帮我写一个可以在 HiComu 中直接运行的单文件 HTML 插件（包含 <!doctype html>、<style> 和 <script>）。',
      '要求：',
      '1. 不使用外部 CDN，所有样式和逻辑写在同一份 HTML 内。',
      '2. 界面适配宿主变量：var(--hc-text), var(--hc-surface), var(--hc-border), var(--hc-primary), var(--hc-radius)。',
      '3. 可使用宿主 SDK（window.hic，均为异步 Promise）：',
      '   - hic.me.get() / hic.space.get()',
      '   - hic.store.get(key) / hic.store.set(key, stringValue)',
      '   - hic.content.list({ limit }) / hic.content.create({ title, body, anonymous })',
      '   - hic.config.get() / hic.config.onChange(cb)',
      '4. 我想做的插件需求是：',
      '（在这里写下你的想法，写完把整段 HTML 复制回 HiComu「公共插件库 -> 新建插件」粘贴即可）',
    ].join('\n')
  }

  function currentMcpSnippet(): string {
    if (mcpTab === 'cli') return buildMcpCliText(mcpToken)
    if (mcpTab === 'prompt') return buildUniversalPromptText()
    return buildMcpConfigJson(mcpToken)
  }

  async function copyMcpConfig() {
    const text = currentMcpSnippet()
    try {
      await navigator.clipboard.writeText(text)
      setMcpCopied('已复制到剪贴板')
      window.setTimeout(() => setMcpCopied(''), 3000)
    } catch {
      setMcpCopied('请手动选中下方内容复制')
    }
  }

  function stopStreaming() {
    abortRef.current?.abort()
    abortRef.current = null
    setBusy(false)
    setStatusText('')
  }

  async function sendPrompt(promptText: string) {
    const text = promptText.trim()
    if (!text || busy) return

    if (!settings.useSiteDefault && activePreset?.requiresKey && !currentKey.trim()) {
      setActiveDrawer('config')
      setErrorText('请先填写你的 API Key（仅保存在本机浏览器）')
      return
    }

    const userMsg: CreatorChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: text,
      targetMode: effectiveMode,
    }
    const nextMessages = [...messages, userMsg].slice(-24)
    setMessages(nextMessages)
    setInput('')
    setBusy(true)
    setErrorText('')
    setStatusText(
      `正在连接 ${settings.useSiteDefault ? siteAiDefault.model || 'AI' : settings.model}…`,
    )

    const controller = new AbortController()
    abortRef.current = controller

    try {
      const res = await fetch('/api/studio/ai/stream', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          mode: effectiveMode,
          spaceId: effectiveMode === 'space' && editableSpace ? editableSpace.id : 'personal',
          currentPath: pathname,
          focusedPluginId: focusedPlugin?.id,
          useSiteDefault: settings.useSiteDefault,
          providerId: settings.providerId,
          baseUrl: settings.baseUrl,
          model: settings.model,
          apiKey: settings.useSiteDefault ? undefined : currentKey,
          messages: nextMessages.slice(-10).map((m) => ({ role: m.role, content: m.content })),
        }),
        signal: controller.signal,
      })

      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { message?: string }
        setErrorText(errData.message || `请求失败 (${res.status})`)
        setInput(text)
        return
      }

      if (!res.body) {
        setErrorText('服务端未返回流式响应')
        setInput(text)
        return
      }

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const parts = buffer.split('\n\n')
        buffer = parts.pop() ?? ''

        for (const chunk of parts) {
          let ev = 'message'
          let dataLine = ''
          for (const line of chunk.split('\n')) {
            if (line.startsWith('event:')) ev = line.slice(6).trim()
            else if (line.startsWith('data:')) dataLine += line.slice(5).trim()
          }
          if (!dataLine) continue
          let parsed: Record<string, unknown>
          try {
            parsed = JSON.parse(dataLine) as Record<string, unknown>
          } catch {
            continue
          }

          if (ev === 'status') {
            if (typeof parsed.text === 'string') setStatusText(parsed.text)
          } else if (ev === 'error') {
            setErrorText(typeof parsed.message === 'string' ? parsed.message : '生成失败')
          } else if (ev === 'done') {
            const summary =
              typeof parsed.summary === 'string' ? parsed.summary : '已完成更新。'
            const patchCount = typeof parsed.patchCount === 'number' ? parsed.patchCount : 0
            const nextSteps = Array.isArray(parsed.nextSteps)
              ? parsed.nextSteps.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
              : []
            const plugins = Array.isArray(parsed.plugins)
              ? (parsed.plugins as Array<{ id: string; name: string }>)
              : []
            const mounted = Array.isArray(parsed.mountedPersonal)
              ? (parsed.mountedPersonal as Array<{
                  pluginId: string
                  surface: 'shell-dock' | 'shell-tab' | 'chat-tool' | 'content-addon'
                }>)
              : []
            const touched: CreatorTouchedPlugin[] = plugins.map((p) => {
              const m = mounted.find((x) => x.pluginId === p.id)
              return { id: p.id, name: p.name, ...(m ? { surface: m.surface } : {}) }
            })
            setMessages((prev) => [
              ...prev.slice(-23),
              {
                id: `a-${Date.now()}`,
                role: 'assistant',
                content: summary,
                targetMode: effectiveMode,
                ...(patchCount > 0 ? { patchCount } : {}),
                ...(nextSteps.length > 0 ? { nextSteps } : {}),
                touchedPlugins: touched,
              },
            ])
            if (touched.length > 0) {
              const last = touched[touched.length - 1]
              onFocusPlugin({ id: last.id, name: last.name })
              if (last.surface === 'shell-dock') {
                onOpenDockByPluginId(last.id)
              }
            }
            const noAction = parsed.noAction === true
            if (!noAction) {
              window.dispatchEvent(new CustomEvent('hicomu:creator-applied', { detail: parsed }))
              router.refresh()
            }
          }
        }
      }
    } catch (err) {
      if (!(err instanceof Error && err.name === 'AbortError')) {
        setErrorText('网络中断，请稍后重试')
      }
    } finally {
      abortRef.current = null
      setBusy(false)
      setStatusText('')
    }
  }

  const starters = effectiveMode === 'personal' ? PERSONAL_STARTERS : SPACE_STARTERS

  const visible = active && open
  const chatOpen = activeDrawer === 'chat'
  const configOpen = activeDrawer === 'config'
  const mcpOpen = activeDrawer === 'mcp'

  if (!visible) {
    return (
      <>
        {active && !open ? (
          <button
            type="button"
            className="hc-creator-fab"
            onClick={onExpand}
            title="展开悬浮创作栏"
          >
            {busy ? <span className="hc-aibar-dot" aria-hidden="true" style={{ marginRight: 6 }} /> : null}
            {busy ? '✦ 创作中…' : '✦ 创作对话'}
          </button>
        ) : null}
        {editingPluginId ? (
          <PluginEditModal
            pluginId={editingPluginId}
            defaultSpaceId={editableSpace?.id ?? homeSpaceId ?? undefined}
            isSiteAdmin={isSiteAdmin}
            onClose={() => setEditingPluginId(null)}
            onSaved={() => router.refresh()}
          />
        ) : null}
      </>
    )
  }

  return (
    <>
      <div className="hc-aibar-anchor" ref={anchorRef} role="dialog" aria-label="全局创作模式">
        {/* Subtle floating status / feedback bar directly above the command bar */}
        {!chatOpen && busy && statusText ? (
          <div className="hc-aibar-toast hc-aibar-toast-live" role="status">
            <span className="hc-aibar-dot" aria-hidden="true" />
            <span>{statusText}</span>
          </div>
        ) : !chatOpen && errorText ? (
          <div className="hc-aibar-toast hc-aibar-toast-err" role="alert">
            <span>{errorText}</span>
            <button type="button" className="hc-aibar-dismiss" onClick={() => setErrorText('')}>
              关闭
            </button>
          </div>
        ) : !chatOpen && noticeText ? (
          <div className="hc-aibar-toast hc-aibar-toast-ok" role="status">
            <span>{noticeText}</span>
          </div>
        ) : null}

        {!chatOpen && focusedPlugin ? (
          <div className="hc-aibar-focus-bar">
            <span>
              当前聚焦插件：<strong>{focusedPlugin.name}</strong>
            </span>
            <button
              type="button"
              className="hc-text-button"
              onClick={() => onFocusPlugin(null)}
            >
              退出聚焦
            </button>
          </div>
        ) : null}

        {/* Expandable Creator Conversation Drawer */}
        {chatOpen ? (
          <div className="hc-aibar-panel" role="region" aria-label="创作对话记录">
            <div className="hc-aibar-popover-head">
              <div className="hc-creator-title">
                <span className="hc-creator-badge">创作对话</span>
                <span className="hc-hint" style={{ margin: 0 }}>
                  {effectiveMode === 'personal' ? '目标：个人全局' : `目标：${editableSpace?.name}`}
                </span>
              </div>
              <div className="hc-creator-head-actions">
                <button
                  type="button"
                  className="hc-text-button"
                  disabled={busy}
                  onClick={() => {
                    setMessages([])
                    onFocusPlugin(null)
                    setErrorText('')
                  }}
                >
                  新对话
                </button>
                <button
                  type="button"
                  className="hc-text-button"
                  onClick={() => {
                    setActiveDrawer('mcp')
                    void loadMcpTokens()
                  }}
                  title="生成 Antigravity / Claude Code 等外部 IDE 的 MCP 连接配置"
                >
                  MCP 绑定
                </button>
                <button
                  type="button"
                  className="hc-text-button"
                  onClick={() => setActiveDrawer('none')}
                >
                  收起
                </button>
              </div>
            </div>

            {editableSpace ? (
              <div className="hc-creator-targets">
                <button
                  type="button"
                  className={`hc-layer-tab${effectiveMode === 'personal' ? ' hc-layer-tab-active' : ''}`}
                  onClick={() => setTargetMode('personal')}
                >
                  个人全局插件
                </button>
                <button
                  type="button"
                  className={`hc-layer-tab${effectiveMode === 'space' ? ' hc-layer-tab-active' : ''}`}
                  onClick={() => setTargetMode('space')}
                >
                  当前：{editableSpace.name}
                </button>
              </div>
            ) : null}

            {focusedPlugin ? (
              <div className="hc-creator-focus">
                <span>
                  正在修改插件：<strong>{focusedPlugin.name}</strong>
                </span>
                <button
                  type="button"
                  className="hc-text-button"
                  onClick={() => onFocusPlugin(null)}
                >
                  退出聚焦
                </button>
              </div>
            ) : null}

            <div className="hc-creator-messages" ref={listRef}>
              {messages.length === 0 ? (
                <div className="hc-creator-empty">
                  <p className="hc-hint" style={{ margin: 0 }}>
                    {effectiveMode === 'personal'
                      ? '在任何页面都可以直接对话打造你的全局插件（悬浮挂件、独立导航、聊天工具等），改完立即生效。'
                      : `正在对「${editableSpace?.name}」进行实时装扮与插件创作，对话结果将直接应用到当前空间。`}
                  </p>
                  <div className="hc-creator-starters">
                    {starters.map((s) => (
                      <button
                        key={s}
                        type="button"
                        className="hc-creator-starter"
                        onClick={() => void sendPrompt(s)}
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                messages.map((m) => (
                  <div key={m.id} className={`hc-creator-msg hc-creator-msg-${m.role}`}>
                    <div className="hc-creator-bubble">
                      {m.patchCount && m.patchCount > 0 ? (
                        <span className="hc-hint hc-tabular" style={{ display: 'block', margin: '0 0 4px', fontSize: 11 }}>
                          局部精确修补 {m.patchCount} 处（未重写整份代码）
                        </span>
                      ) : null}
                      {m.content}
                    </div>
                    {m.touchedPlugins && m.touchedPlugins.length > 0 ? (
                      <div className="hc-creator-msg-actions">
                        {m.touchedPlugins.map((tp) => (
                          <div key={tp.id} className="hc-creator-plugin-chip">
                            <span>{tp.name}</span>
                            {tp.surface === 'shell-dock' ? (
                              <button
                                type="button"
                                className="hc-text-button"
                                onClick={() => onOpenDockByPluginId(tp.id)}
                              >
                                打开挂件
                              </button>
                            ) : tp.surface === 'shell-tab' ? (
                              <button
                                type="button"
                                className="hc-text-button"
                                onClick={() => router.push(`/me/p/${tp.id}`)}
                              >
                                打开页面
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="hc-text-button"
                              onClick={() => onFocusPlugin({ id: tp.id, name: tp.name })}
                            >
                              继续改
                            </button>
                            <button
                              type="button"
                              className="hc-text-button"
                              onClick={() => setEditingPluginId(tp.id)}
                            >
                              源码
                            </button>
                          </div>
                        ))}
                      </div>
                    ) : null}
                    {m.nextSteps && m.nextSteps.length > 0 ? (
                      <div className="hc-creator-next-steps">
                        {m.nextSteps.map((step) => (
                          <button
                            key={step}
                            type="button"
                            className="hc-layer-tab"
                            disabled={busy}
                            onClick={() => void sendPrompt(step)}
                          >
                            {step}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ))
              )}
              {busy && statusText ? (
                <div className="hc-creator-status">
                  <span className="hc-aibar-dot" aria-hidden="true" />
                  <span>{statusText}</span>
                </div>
              ) : null}
              {errorText ? (
                <div className="hc-creator-error">
                  <span>{errorText}</span>
                  <button type="button" className="hc-text-button" onClick={() => setErrorText('')}>
                    关闭
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* Dedicated MCP Binding Drawer (mutually exclusive with Chat & Config) */}
        {mcpOpen ? (
          <div className="hc-aibar-popover" role="dialog" aria-label="外部 AI 工具 MCP 绑定">
            <div className="hc-aibar-popover-head">
              <strong>外部 AI 工具连接（免装本地脚本）</strong>
              <div className="hc-aibar-inline-actions">
                <button
                  type="button"
                  className="hc-button hc-button-sm"
                  disabled={mcpBusy}
                  onClick={() => void mintMcpToken()}
                >
                  {mcpBusy ? '生成中…' : mcpToken ? '重新生成令牌' : '生成绑定令牌'}
                </button>
                <button type="button" className="hc-text-button" onClick={() => setActiveDrawer('chat')}>
                  返回对话
                </button>
                <button type="button" className="hc-text-button" onClick={() => setActiveDrawer('none')}>
                  关闭
                </button>
              </div>
            </div>
            <div className="hc-aibar-mcp-box">
              <div className="hc-aibar-mcp-tabs">
                <button
                  type="button"
                  className={`hc-layer-tab${mcpTab === 'json' ? ' hc-layer-tab-active' : ''}`}
                  onClick={() => setMcpTab('json')}
                >
                  Antigravity / Trae / Cursor
                </button>
                <button
                  type="button"
                  className={`hc-layer-tab${mcpTab === 'cli' ? ' hc-layer-tab-active' : ''}`}
                  onClick={() => setMcpTab('cli')}
                >
                  Claude / Codex
                </button>
                <button
                  type="button"
                  className={`hc-layer-tab${mcpTab === 'prompt' ? ' hc-layer-tab-active' : ''}`}
                  onClick={() => setMcpTab('prompt')}
                >
                  DeepSeek / WorkBuddy / 网页 AI
                </button>
              </div>
              <p className="hc-hint" style={{ margin: 0 }}>
                {mcpTab === 'prompt'
                  ? '如果使用的工具不支持远程 MCP，直接复制这段提示词发给任意 AI，拿到 HTML 后到「公共插件库 -> 新建插件」粘贴即可。'
                  : '无需下载任何代码仓库。先点右上角生成令牌，再把下方配置/命令粘贴到对应 AI 工具的 MCP 设置里即可直连。'}
              </p>
              <pre className="hc-aibar-mcp-code">{currentMcpSnippet()}</pre>
              <div className="hc-aibar-popover-foot">
                <button type="button" className="hc-text-button" onClick={() => void copyMcpConfig()}>
                  {mcpTab === 'prompt' ? '复制开发提示词' : '一键复制'}
                </button>
                {mcpCopied ? <span className="hc-hint" style={{ margin: 0 }}>{mcpCopied}</span> : null}
              </div>
              {mcpTokens.length > 0 ? (
                <div className="hc-creator-mcp-tokens">
                  <span className="hc-hint hc-tabular" style={{ margin: 0, fontSize: 11.5 }}>
                    已签发令牌（{mcpTokens.length}）：
                  </span>
                  {mcpTokens.slice(0, 4).map((t) => (
                    <div key={t.id} className="hc-creator-mcp-token-row">
                      <span>
                        {t.name} (<code>{t.prefix}…</code>)
                      </span>
                      <button
                        type="button"
                        className="hc-text-button hc-text-button-confirm"
                        onClick={() => void revokeMcpToken(t.id)}
                      >
                        吊销
                      </button>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* Clean Model Config Popover (mutually exclusive with Chat & MCP) */}
        {configOpen ? (
          <div className="hc-aibar-popover" role="dialog" aria-label="AI 模型配置">
            <div className="hc-aibar-popover-head">
              <strong>模型设置</strong>
              <button type="button" className="hc-text-button" onClick={() => setActiveDrawer('none')}>
                完成
              </button>
            </div>

            {siteAiDefault.configured ? (
              <label className="hc-checkbox">
                <input
                  type="checkbox"
                  checked={settings.useSiteDefault}
                  onChange={(e) => setSettings((s) => ({ ...s, useSiteDefault: e.target.checked }))}
                />
                使用站点默认模型（{siteAiDefault.model}）
              </label>
            ) : null}

            {!settings.useSiteDefault ? (
              <div className="hc-aibar-popover-fields">
                <label className="hc-field">
                  服务商
                  <select
                    className="hc-input"
                    value={settings.providerId}
                    onChange={(e) => {
                      const nextId = e.target.value
                      const p = findAiPreset(nextId)
                      setSettings((s) => ({
                        ...s,
                        providerId: nextId,
                        baseUrl: p?.baseUrl ?? s.baseUrl,
                        model: p?.defaultModel ?? s.model,
                      }))
                      setTestResult('')
                    }}
                  >
                    {AI_PROVIDER_PRESETS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="hc-field">
                  模型名（可直接输入任意最新模型）
                  <input
                    className="hc-input"
                    list="hc-aibar-models"
                    value={settings.model}
                    placeholder="例如 deepseek-chat / gpt-5 / claude-sonnet-4-5"
                    onChange={(e) => setSettings((s) => ({ ...s, model: e.target.value }))}
                  />
                  <datalist id="hc-aibar-models">
                    {(activePreset?.models ?? []).map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                </label>

                <label className="hc-field">
                  API Key（仅存本机浏览器）
                  <input
                    className="hc-input"
                    type="password"
                    placeholder={activePreset?.requiresKey ? 'sk-...' : '本地模型可留空'}
                    value={currentKey}
                    onChange={(e) =>
                      setSettings((s) => ({
                        ...s,
                        keysByProvider: { ...s.keysByProvider, [s.providerId]: e.target.value },
                      }))
                    }
                  />
                </label>

                <label className="hc-field">
                  接口地址
                  <input
                    className="hc-input"
                    value={settings.baseUrl}
                    placeholder="https://api.deepseek.com/v1"
                    onChange={(e) => setSettings((s) => ({ ...s, baseUrl: e.target.value }))}
                  />
                </label>
              </div>
            ) : null}

            <div className="hc-aibar-popover-foot">
              <button
                type="button"
                className="hc-text-button"
                disabled={testing}
                onClick={() => void runConnectionTest()}
              >
                {testing ? '测试中…' : '测试连接'}
              </button>
              {testResult ? <span className="hc-hint hc-tabular" style={{ margin: 0 }}>{testResult}</span> : null}
            </div>
          </div>
        ) : null}

        {/* Minimalist Fixed Bottom Command Bar */}
        <form
          className="hc-aibar"
          onSubmit={(e) => {
            e.preventDefault()
            void sendPrompt(input)
          }}
        >
          <input
            className="hc-aibar-input"
            type="text"
            disabled={busy}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={
              focusedPlugin
                ? `告诉 AI 如何修改「${focusedPlugin.name}」…`
                : effectiveMode === 'personal'
                  ? '描述你想做的全局插件（如：悬浮待办清单、灵感便签挂件）'
                  : `告诉 AI 你想怎样改变「${editableSpace?.name}」…`
            }
          />

          <button
            type="button"
            className={`hc-aibar-icon-btn${chatOpen ? ' hc-aibar-icon-btn-active' : ''}`}
            aria-expanded={chatOpen}
            onClick={() => setActiveDrawer((d) => (d === 'chat' ? 'none' : 'chat'))}
            title="展开/收起创作对话记录与快捷灵感"
          >
            对话{messages.length > 0 ? ` (${messages.length})` : ''}
          </button>

          <button
            type="button"
            className={`hc-aibar-icon-btn${configOpen ? ' hc-aibar-icon-btn-active' : ''}`}
            aria-expanded={configOpen}
            onClick={() => setActiveDrawer((d) => (d === 'config' ? 'none' : 'config'))}
            title="配置 AI 模型与 API Key"
          >
            模型
          </button>

          <button
            type="button"
            className="hc-aibar-icon-btn"
            onClick={() => {
              setActiveDrawer('none')
              onExitCreatorMode()
            }}
            title="退出创作模式"
          >
            退出
          </button>

          {busy ? (
            <button type="button" className="hc-aibar-send hc-aibar-stop" onClick={stopStreaming}>
              停止
            </button>
          ) : (
            <button type="submit" className="hc-aibar-send" disabled={!input.trim()}>
              应用
            </button>
          )}
        </form>
      </div>

      {editingPluginId ? (
        <PluginEditModal
          pluginId={editingPluginId}
          defaultSpaceId={editableSpace?.id ?? homeSpaceId ?? undefined}
          isSiteAdmin={isSiteAdmin}
          onClose={() => setEditingPluginId(null)}
          onSaved={() => router.refresh()}
        />
      ) : null}
    </>
  )
}
