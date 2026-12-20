'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useRouter } from 'next/navigation'
import {
  PLUGIN_MESSAGE_BUS,
  PLUGIN_MESSAGE_CALL,
  PLUGIN_MESSAGE_CLOSE,
  PLUGIN_MESSAGE_CONFIG,
  PLUGIN_MESSAGE_ERROR,
  PLUGIN_MESSAGE_RESIZE,
  PLUGIN_MESSAGE_RESULT,
  PLUGIN_MESSAGE_ROOM,
  PLUGIN_MESSAGE_SKIN,
  PLUGIN_MESSAGE_THEME,
  buildPluginSrcDoc,
  formatThemeVarsCss,
  type PluginRenderMode,
} from '@/lib/plugin-runtime'
import { PLUGIN_LIB_CATALOG, isPluginLibId } from '@/lib/community-plugin-shared'
import type { Permission, PluginLibId, SpaceKind } from '@/lib/types'

const MIRRORED_THEME_VARS = [
  '--hc-primary',
  '--hc-primary-ink',
  '--hc-primary-soft',
  '--hc-primary-tint',
  '--hc-bg',
  '--hc-surface',
  '--hc-surface-elevated',
  '--hc-surface-subtle',
  '--hc-text',
  '--hc-ink-2',
  '--hc-ink-3',
  '--hc-border',
  '--hc-border-strong',
  '--hc-radius',
  '--hc-danger',
  '--hc-warn',
  '--hc-success',
]

interface HostThemeSnapshot {
  vars: Record<string, string>
  colorScheme: 'light' | 'dark'
  signature: string
}

function readHostTheme(): HostThemeSnapshot {
  if (typeof window === 'undefined') return { vars: {}, colorScheme: 'light', signature: 'light' }
  const root = document.querySelector('.hc-app') ?? document.documentElement
  const computed = window.getComputedStyle(root)
  const vars: Record<string, string> = {}
  let sig = ''
  for (const name of MIRRORED_THEME_VARS) {
    const val = computed.getPropertyValue(name).trim()
    if (val) {
      vars[name] = val
      sig += `${name}:${val};`
    }
  }
  const toneAttr = root.getAttribute('data-space-tone')
  const attr = toneAttr === 'dark' || toneAttr === 'light' ? toneAttr : root.getAttribute('data-theme')
  const colorScheme: 'light' | 'dark' =
    attr === 'dark' || attr === 'light'
      ? attr
      : window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light'
  return { vars, colorScheme, signature: `${colorScheme}|${sig}` }
}

// Shared singleton observer so N mounted plugin frames share one MutationObserver,
// one rAF-coalesced getComputedStyle read, and skip broadcasts when tokens are unchanged.
const hostThemeListeners = new Set<(snapshot: HostThemeSnapshot) => void>()
let hostThemeObserver: MutationObserver | null = null
let hostThemeMq: MediaQueryList | null = null
let hostThemeRaf: number | null = null
let lastHostThemeSig = ''

function scheduleHostThemeBroadcast() {
  if (hostThemeRaf !== null) return
  hostThemeRaf = window.requestAnimationFrame(() => {
    hostThemeRaf = null
    if (hostThemeListeners.size === 0) return
    const snapshot = readHostTheme()
    if (snapshot.signature === lastHostThemeSig) return
    lastHostThemeSig = snapshot.signature
    for (const listener of hostThemeListeners) {
      listener(snapshot)
    }
  })
}

function subscribeHostTheme(listener: (snapshot: HostThemeSnapshot) => void): () => void {
  if (typeof window === 'undefined') return () => {}
  hostThemeListeners.add(listener)
  if (hostThemeListeners.size === 1) {
    const root = document.querySelector('.hc-app') ?? document.documentElement
    lastHostThemeSig = readHostTheme().signature
    hostThemeObserver = new MutationObserver(scheduleHostThemeBroadcast)
    hostThemeObserver.observe(root, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-space-tone', 'data-space-immersed', 'style', 'class'],
    })
    hostThemeMq = window.matchMedia('(prefers-color-scheme: dark)')
    hostThemeMq.addEventListener('change', scheduleHostThemeBroadcast)
  }
  return () => {
    hostThemeListeners.delete(listener)
    if (hostThemeListeners.size === 0) {
      hostThemeObserver?.disconnect()
      hostThemeObserver = null
      hostThemeMq?.removeEventListener('change', scheduleHostThemeBroadcast)
      hostThemeMq = null
      if (hostThemeRaf !== null) {
        window.cancelAnimationFrame(hostThemeRaf)
        hostThemeRaf = null
      }
      lastHostThemeSig = ''
    }
  }
}

/**
 * Fast O(1)-bounded FNV-1a fingerprint so multi-MB HTML plugins (e.g. embedded GLB worlds)
 * never block the main thread with a multi-million character loop during render.
 */
function fastFingerprint(text: string, salt: string): number {
  let h = 2166136261
  const mix = (code: number) => {
    h ^= code
    h = Math.imul(h, 16777619)
  }
  mix(text.length)
  for (let i = 0; i < salt.length; i++) mix(salt.charCodeAt(i))
  const len = text.length
  if (len <= 4096) {
    for (let i = 0; i < len; i++) mix(text.charCodeAt(i))
    return h >>> 0
  }
  // Sample 128 evenly-spaced 16-char windows + head/tail (2048+ chars total, <0.05ms).
  const headEnd = Math.min(256, len)
  for (let i = 0; i < headEnd; i++) mix(text.charCodeAt(i))
  const tailStart = Math.max(headEnd, len - 256)
  for (let i = tailStart; i < len; i++) mix(text.charCodeAt(i))
  const span = tailStart - headEnd
  const samples = 128
  const step = Math.max(16, Math.floor(span / samples))
  for (let pos = headEnd; pos < tailStart; pos += step) {
    const end = Math.min(pos + 16, tailStart)
    for (let i = pos; i < end; i++) mix(text.charCodeAt(i))
  }
  return h >>> 0
}

const clientLibSourceCache = new Map<PluginLibId, string>()
const clientLibInflight = new Map<PluginLibId, Promise<string | null>>()

async function fetchClientPluginLib(id: PluginLibId): Promise<string | null> {
  const cached = clientLibSourceCache.get(id)
  if (cached !== undefined) return cached
  const inflight = clientLibInflight.get(id)
  if (inflight) return inflight
  const meta = PLUGIN_LIB_CATALOG[id]
  if (!meta) return null
  const promise = fetch(`/plugin-libs/${meta.file}`, { cache: 'force-cache' })
    .then((res) => (res.ok ? res.text() : null))
    .then((text) => {
      if (text) clientLibSourceCache.set(id, text)
      return text
    })
    .catch(() => null)
    .finally(() => {
      clientLibInflight.delete(id)
    })
  clientLibInflight.set(id, promise)
  return promise
}

function getCachedClientLibs(ids: readonly PluginLibId[]): string[] | null {
  const out: string[] = []
  for (const id of ids) {
    const cached = clientLibSourceCache.get(id)
    if (cached === undefined) return null
    out.push(cached)
  }
  return out
}

export interface PluginRpcLogEntry {
  id: number
  ts: number
  method: string
  params: Record<string, unknown>
  ok: boolean
  result?: unknown
  error?: string
}

export interface PluginRuntimeErrorInfo {
  message: string
  line: number
  col: number
  ts: number
}

interface PendingActionGate {
  frame: HTMLIFrameElement
  rid: number
  method: 'chat.send' | 'dm.send'
  params: Record<string, unknown>
  body: string
  recipients: string[]
}

/**
 * Runs one custom plugin in an opaque-origin iframe (`allow-scripts`, never `allow-same-origin`).
 *
 * Supports all Phase A surfaces:
 *   - `page` (full standalone plugin page under `/c|h/<slug>/p/<pluginId>`)
 *   - `widget` (embedded inline block inside portal with ResizeObserver auto-height)
 *   - `backdrop` (full-bleed space background layer)
 *   - `overlay` (floating interactive overlay / easter-egg)
 *
 * Also mirrors `--hc-*` host theme tokens live and forwards instance config changes via
 * postMessage without reloading the iframe.
 */
export default function CommunityPluginFrame({
  html,
  title,
  className,
  spaceId,
  spaceKind = 'community',
  pluginId,
  allowApi = true,
  mode = 'page',
  libs,
  libSources,
  embedDomains,
  instanceConfig,
  hostTheme,
  defaultHeight = 320,
  fixedHeight,
  lazy,
  deferActivation = false,
  permissions,
  allowExternalNav = false,
  mockHandler,
  onRuntimeError,
  onRpcLog,
  onClose,
  onSkinChange,
}: {
  html: string
  title: string
  className?: string
  spaceId?: string
  spaceKind?: SpaceKind | 'personal'
  pluginId?: string
  allowApi?: boolean
  mode?: PluginRenderMode
  /** Declared local library IDs fetched once from `/plugin-libs/*` and cached in memory. */
  libs?: PluginLibId[]
  /** Optional pre-inlined library sources (legacy / preview fallback). */
  libSources?: string[]
  embedDomains?: string[]
  instanceConfig?: Record<string, unknown>
  /** Explicit host light/dark tone when already known (avoids initial DOM race). */
  hostTheme?: 'light' | 'dark'
  defaultHeight?: number
  /** Explicit user-configured height (px) that overrides auto-resize for `widget` mode. */
  fixedHeight?: number
  /** Defer iframe boot until near the viewport (defaults to true for `widget` mode). */
  lazy?: boolean
  /** Require an explicit click before booting the iframe (used when a page mounts many widgets). */
  deferActivation?: boolean
  /** Declared plugin permissions (used to gate `allow-popups` / `hic.ui.open`). */
  permissions?: Permission[]
  /** Explicit override allowing `allow-popups` and `hic.ui.open`. */
  allowExternalNav?: boolean
  /** Optional local draft handler used by Studio preview so plugins work interactively. */
  mockHandler?: (method: string, params: Record<string, unknown>) => Promise<unknown> | unknown
  onRuntimeError?: (error: PluginRuntimeErrorInfo) => void
  onRpcLog?: (entry: PluginRpcLogEntry) => void
  onClose?: () => void
  /** Called when a `skin` or `backdrop` plugin invokes `hic.theme.setSkin(patch)`. */
  onSkinChange?: (patch: Record<string, unknown> | null) => void
}) {
  const router = useRouter()
  const frameRef = useRef<HTMLIFrameElement>(null)
  const canExternalNav = Boolean(allowExternalNav || permissions?.includes('nav.external'))
  const wrapRef = useRef<HTMLDivElement>(null)
  const initialConfigRef = useRef(instanceConfig)
  const [widgetHeight, setWidgetHeight] = useState<number>(defaultHeight)
  const [isCssFullscreen, setIsCssFullscreen] = useState(false)
  const [isNativeFullscreen, setIsNativeFullscreen] = useState(false)
  const isFullscreen = isCssFullscreen || isNativeFullscreen
  const [bridgeReady, setBridgeReady] = useState(false)
  const effectiveLazy = lazy ?? mode === 'widget'
  const [activated, setActivated] = useState<boolean>(() => !deferActivation)
  const [inView, setInView] = useState<boolean>(() => !effectiveLazy)
  const shouldBoot = activated && inView

  useEffect(() => {
    if (!deferActivation) setActivated(true)
  }, [deferActivation])

  useEffect(() => {
    if (!effectiveLazy || inView) return
    if (typeof window === 'undefined' || typeof IntersectionObserver === 'undefined') {
      setInView(true)
      return
    }
    const el = wrapRef.current
    if (!el) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setInView(true)
          observer.disconnect()
        }
      },
      { rootMargin: '240px 0px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [effectiveLazy, inView])
  const [runtimeError, setRuntimeError] = useState<PluginRuntimeErrorInfo | null>(null)
  const [pendingGate, setPendingGate] = useState<PendingActionGate | null>(null)
  const [previewMedia, setPreviewMedia] = useState<{
    url: string
    title: string
    kind: 'pdf' | 'image'
  } | null>(null)
  const [gateBusy, setGateBusy] = useState(false)
  const [gateErr, setGateErr] = useState('')
  const windowRef = useRef({ start: 0, count: 0 })
  const inflightRef = useRef(0)
  const logSeqRef = useRef(0)
  const roomEsRef = useRef<EventSource | null>(null)

  const initialTheme = useMemo(
    () => (bridgeReady ? readHostTheme() : { vars: {}, colorScheme: 'light' as const }),
    [bridgeReady],
  )
  const initialThemeModeRef = useRef<'light' | 'dark'>(hostTheme ?? initialTheme.colorScheme)
  if (hostTheme) {
    // Capture the first authoritative hostTheme before iframe finishes building.
    initialThemeModeRef.current = hostTheme
  }
  const requestedLibs = useMemo(
    () => (libs ?? []).filter((id): id is PluginLibId => isPluginLibId(id)),
    [libs],
  )
  const requestedLibsKey = requestedLibs.join(',')
  const hasInlineLibs = Boolean(libSources && libSources.length > 0)
  const [fetchedLibSources, setFetchedLibSources] = useState<string[] | null>(() => {
    if (hasInlineLibs || requestedLibs.length === 0) return []
    return getCachedClientLibs(requestedLibs)
  })

  useEffect(() => {
    if (!shouldBoot) return
    if (hasInlineLibs || requestedLibs.length === 0) {
      setFetchedLibSources([])
      return
    }
    const cached = getCachedClientLibs(requestedLibs)
    if (cached) {
      setFetchedLibSources(cached)
      return
    }
    let cancelled = false
    setFetchedLibSources(null)
    Promise.all(requestedLibs.map((id) => fetchClientPluginLib(id))).then((loaded) => {
      if (cancelled) return
      setFetchedLibSources(loaded.filter((s): s is string => Boolean(s)))
    })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shouldBoot, hasInlineLibs, requestedLibsKey])

  const effectiveLibSources = hasInlineLibs ? libSources! : fetchedLibSources
  const libsReady = effectiveLibSources !== null
  const libsKey = hasInlineLibs
    ? (libSources ?? []).map((s) => s.length).join(',')
    : requestedLibsKey
  const embedsKey = (embedDomains ?? []).join(',')

  const srcDoc = useMemo(() => {
    if (!shouldBoot || !bridgeReady || !libsReady) return ''
    const initialMode = initialThemeModeRef.current
    return buildPluginSrcDoc(html, {
      libSources: effectiveLibSources,
      embedDomains,
      themeVars: initialTheme.vars,
      // IMPORTANT: In Chromium, if an iframe's document color-scheme differs from the
      // embedder element's color-scheme, the browser forces an OPAQUE white/black canvas
      // backdrop instead of transparency! Keeping both the backdrop/widget iframe element
      // and its document at `color-scheme: normal` guarantees 100% transparency in all modes.
      colorScheme:
        mode === 'backdrop' || mode === 'widget' || mode === 'page' ? 'normal' : initialMode,
      themeMode: initialMode,
      instanceConfig: initialConfigRef.current,
      autoResize: mode === 'widget',
      mode,
      hostOrigin: typeof window !== 'undefined' ? window.location.origin : undefined,
    })
    // Intentionally exclude instanceConfig & hostTheme: live edits/theme changes push via postMessage without reload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shouldBoot, bridgeReady, libsReady, html, libsKey, embedsKey, initialTheme, mode])

  // Clear stale runtime error whenever a fresh document is built.
  useEffect(() => {
    setRuntimeError(null)
  }, [srcDoc])

  // Fast bounded content fingerprint so changing HTML/libs/embeds guarantees a clean iframe mount
  // without iterating over multi-MB srcDoc strings on the main thread.
  const frameKey = useMemo(() => {
    if (!bridgeReady || !libsReady) return `${mode}-ssr`
    const salt = `${libsKey}|${embedsKey}|${mode}`
    return `${mode}-${fastFingerprint(html, salt)}`
  }, [bridgeReady, libsReady, embedsKey, html, libsKey, mode])

  // Push live config changes into the running iframe without reloading it.
  useEffect(() => {
    initialConfigRef.current = instanceConfig
    const frame = frameRef.current
    if (!frame?.contentWindow || !instanceConfig) return
    frame.contentWindow.postMessage(
      { __hez_plugin: PLUGIN_MESSAGE_CONFIG, config: instanceConfig },
      '*',
    )
  }, [instanceConfig])

  const pushTheme = useCallback(
    (snapshot?: HostThemeSnapshot) => {
      const frame = frameRef.current
      if (!frame?.contentWindow) return
      const { vars, colorScheme: domScheme } = snapshot ?? readHostTheme()
      const colorScheme = hostTheme ?? domScheme
      const effectiveScheme =
        mode === 'backdrop' || mode === 'widget' || mode === 'page' ? 'normal' : colorScheme
      frame.contentWindow.postMessage(
        {
          __hez_plugin: PLUGIN_MESSAGE_THEME,
          colorScheme,
          vars,
          css: formatThemeVarsCss(vars, effectiveScheme),
        },
        '*',
      )
    },
    [hostTheme, mode],
  )

  // Immediately push when hostTheme prop changes (e.g. Studio light/dark toggle or space tone update).
  useEffect(() => {
    pushTheme()
  }, [pushTheme])

  // Keep mirrored `--hc-*` CSS vars & light/dark mode synchronized with the host shell via shared observer.
  useEffect(() => {
    return subscribeHostTheme((snapshot) => pushTheme(snapshot))
  }, [pushTheme])

  useEffect(() => {
    function reply(frame: HTMLIFrameElement, rid: number, body: Record<string, unknown>) {
      frame.contentWindow?.postMessage(
        { __hez_plugin: PLUGIN_MESSAGE_RESULT, rid, ...body },
        '*',
      )
    }

    function rateLimited(): boolean {
      const now = Date.now()
      const bucket = windowRef.current
      if (now - bucket.start > 10_000) {
        bucket.start = now
        bucket.count = 0
      }
      bucket.count += 1
      return bucket.count > 80
    }

    function onMessage(event: MessageEvent) {
      const frame = frameRef.current
      if (!frame || event.source !== frame.contentWindow) return
      const data = event.data as Record<string, unknown> | null
      if (!data || typeof data !== 'object') return

      if (data.__hez_plugin === PLUGIN_MESSAGE_RESIZE && mode === 'widget') {
        if (typeof fixedHeight === 'number' && fixedHeight > 0) return
        const h = typeof data.height === 'number' && Number.isFinite(data.height) ? data.height : 0
        if (h > 0) {
          setWidgetHeight(Math.max(64, Math.min(1600, Math.ceil(h))))
        }
        return
      }

      if (data.__hez_plugin === PLUGIN_MESSAGE_CLOSE) {
        onClose?.()
        return
      }

      if (data.__hez_plugin === PLUGIN_MESSAGE_SKIN && (mode === 'skin' || mode === 'backdrop')) {
        const patch = data.patch && typeof data.patch === 'object' ? (data.patch as Record<string, unknown>) : null
        onSkinChange?.(patch)
        return
      }

      if (data.__hez_plugin === PLUGIN_MESSAGE_BUS) {
        const topic = typeof data.topic === 'string' ? data.topic : ''
        if (topic) {
          window.dispatchEvent(
            new CustomEvent('hicomu:plugin-bus', { detail: { topic, payload: data.payload } }),
          )
        }
        return
      }

      if (data.__hez_plugin === PLUGIN_MESSAGE_ERROR) {
        const info: PluginRuntimeErrorInfo = {
          message: typeof data.message === 'string' ? data.message : '插件脚本运行出错',
          line: typeof data.line === 'number' ? data.line : 0,
          col: typeof data.col === 'number' ? data.col : 0,
          ts: Date.now(),
        }
        setRuntimeError(info)
        onRuntimeError?.(info)
        return
      }

      if (data.__hez_plugin !== PLUGIN_MESSAGE_CALL) return
      const rid = typeof data.rid === 'number' && Number.isFinite(data.rid) ? data.rid : -1
      if (rid < 0) return

      const method = typeof data.method === 'string' ? data.method : ''
      if (!method || method.length > 64) {
        reply(frame, rid, { ok: false, error: '接口名不对' })
        return
      }
      const params =
        typeof data.params === 'object' && data.params !== null && !Array.isArray(data.params)
          ? (data.params as Record<string, unknown>)
          : {}

      // Draft preview mock bridge (used in Studio so interactive plugins actually run).
      if (mockHandler) {
        void (async () => {
          const logId = ++logSeqRef.current
          try {
            const result = await mockHandler(method, params)
            reply(frame, rid, { ok: true, result })
            onRpcLog?.({ id: logId, ts: Date.now(), method, params, ok: true, result })
          } catch (err) {
            const msg = err instanceof Error ? err.message : '模拟调用失败'
            reply(frame, rid, { ok: false, error: msg })
            onRpcLog?.({ id: logId, ts: Date.now(), method, params, ok: false, error: msg })
          }
        })()
        return
      }

      if (!allowApi || !spaceId || !pluginId) {
        reply(frame, rid, { ok: false, error: '预览模式不能调用接口' })
        return
      }
      if (rateLimited()) {
        reply(frame, rid, { ok: false, error: '接口调用太频繁，请稍后再试' })
        return
      }
      if (inflightRef.current >= 12) {
        reply(frame, rid, { ok: false, error: '同时进行的接口调用太多' })
        return
      }

      let payload: string
      try {
        payload = JSON.stringify({ method, params })
      } catch {
        reply(frame, rid, { ok: false, error: '参数不对' })
        return
      }
      if (payload.length > 64 * 1024) {
        reply(frame, rid, { ok: false, error: '参数太大' })
        return
      }

      // High-risk writes (`chat.send` / `dm.send`) MUST pause for explicit human confirmation
      // in an unforgeable native host modal before minting a single-use Action Gate token.
      if (method === 'chat.send' || method === 'dm.send') {
        const msgBody = (
          typeof params.body === 'string'
            ? params.body
            : typeof params.text === 'string'
              ? params.text
              : ''
        ).trim()
        if (!msgBody) {
          reply(frame, rid, { ok: false, error: '消息内容不能为空' })
          return
        }
        const recipients =
          method === 'dm.send'
            ? [
                ...new Set(
                  (Array.isArray(params.to)
                    ? params.to.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
                    : typeof params.to === 'string' && params.to.trim()
                      ? [params.to.trim()]
                      : []
                  ).map((u) => u.trim()),
                ),
              ]
            : []
        if (method === 'dm.send' && recipients.length === 0) {
          reply(frame, rid, { ok: false, error: '请至少指定一位接收人' })
          return
        }
        setGateErr('')
        setPendingGate({ frame, rid, method, params, body: msgBody, recipients })
        return
      }

      // Real-time multiplayer room & presence channel (`hic.room`)
      if (method === 'room.join' || method === 'room.leave' || method === 'room.presence' || method === 'room.emit') {
        if (method === 'room.join') {
          if (!roomEsRef.current) {
            const esUrl = `/api/plugins/room?spaceId=${encodeURIComponent(spaceId)}&pluginId=${encodeURIComponent(pluginId)}`
            const es = new EventSource(esUrl)
            const forward = (ev: MessageEvent) => {
              try {
                const parsed = JSON.parse(ev.data) as Record<string, unknown>
                frame.contentWindow?.postMessage({ __hez_plugin: PLUGIN_MESSAGE_ROOM, ...parsed }, '*')
              } catch {
                // Ignore malformed SSE event
              }
            }
            es.addEventListener('snapshot', forward as EventListener)
            es.addEventListener('presence', forward as EventListener)
            es.addEventListener('leave', forward as EventListener)
            es.addEventListener('event', forward as EventListener)
            roomEsRef.current = es
          }
          reply(frame, rid, { ok: true, result: { joined: true } })
          return
        }
        if (method === 'room.leave') {
          roomEsRef.current?.close()
          roomEsRef.current = null
          void fetch('/api/plugins/room', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ spaceId, pluginId, action: 'leave' }),
          }).catch(() => {})
          reply(frame, rid, { ok: true, result: { left: true } })
          return
        }
        void (async () => {
          try {
            const res = await fetch('/api/plugins/room', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                spaceId,
                pluginId,
                action: method === 'room.presence' ? 'presence' : 'emit',
                ...(method === 'room.presence'
                  ? { state: params.state ?? {} }
                  : { eventType: params.eventType ?? 'message', payload: params.payload ?? null }),
              }),
            })
            const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
            if (res.ok && data?.ok) reply(frame, rid, { ok: true, result: data })
            else reply(frame, rid, { ok: false, error: (data?.message as string) || '房间操作失败' })
          } catch {
            reply(frame, rid, { ok: false, error: '网络异常' })
          }
        })()
        return
      }

      // User-initiated or plugin-triggered fullscreen toggle (`hic.ui.fullscreen`)
      if (method === 'ui.fullscreen') {
        const want = typeof params.enable === 'boolean' ? params.enable : !isCssFullscreen && document.fullscreenElement !== wrapRef.current
        if (!want) {
          if (document.fullscreenElement === wrapRef.current && document.exitFullscreen) {
            void document.exitFullscreen().catch(() => {})
          }
          setIsCssFullscreen(false)
          reply(frame, rid, { ok: true, result: { fullscreen: false } })
          return
        }
        const wrap = wrapRef.current
        if (wrap && typeof wrap.requestFullscreen === 'function') {
          void wrap
            .requestFullscreen()
            .then(() => {
              reply(frame, rid, { ok: true, result: { fullscreen: true } })
            })
            .catch(() => {
              setIsCssFullscreen(true)
              reply(frame, rid, { ok: true, result: { fullscreen: true } })
            })
        } else {
          setIsCssFullscreen(true)
          reply(frame, rid, { ok: true, result: { fullscreen: true } })
        }
        return
      }

      // Admin-permitted external or internal navigation (`hic.ui.open`)
      if (method === 'ui.open') {
        if (!canExternalNav) {
          reply(frame, rid, { ok: false, error: '插件未获得外部/站内跳转权限（nav.external）' })
          return
        }
        const rawUrl = typeof params.url === 'string' ? params.url.trim() : ''
        if (!rawUrl || rawUrl.length > 2048) {
          reply(frame, rid, { ok: false, error: '链接格式无效' })
          return
        }
        const isInternal = rawUrl.startsWith('/') && !rawUrl.startsWith('//')
        if (!isInternal) {
          try {
            const parsed = new URL(rawUrl)
            if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
              reply(frame, rid, { ok: false, error: '仅支持 http/https 或站内相对路径' })
              return
            }
          } catch {
            reply(frame, rid, { ok: false, error: '链接格式无效' })
            return
          }
          window.open(rawUrl, '_blank', 'noopener,noreferrer')
        } else {
          router.push(rawUrl)
        }
        reply(frame, rid, { ok: true, result: { ok: true, url: rawUrl, internal: isInternal } })
        return
      }

      // User-initiated media file picker & upload (`hic.media.upload`)
      if (method === 'media.upload') {
        const uploadEndpoint =
          spaceKind === 'home'
            ? `/api/homes/${encodeURIComponent(spaceId)}/media`
            : spaceKind === 'community'
              ? `/api/communities/${encodeURIComponent(spaceId)}/media`
              : spaceKind === 'explore'
                ? '/api/explore/media'
                : null
        if (!uploadEndpoint) {
          reply(frame, rid, { ok: false, error: '当前空间不支持媒体上传' })
          return
        }
        const input = document.createElement('input')
        input.type = 'file'
        input.accept =
          typeof params.accept === 'string' && params.accept.trim()
            ? params.accept.trim()
            : 'image/*,application/pdf,.pdf'
        let settled = false
        const finishCancel = () => {
          if (settled) return
          settled = true
          reply(frame, rid, { ok: true, result: null })
        }
        input.addEventListener('cancel', finishCancel)
        input.addEventListener('change', () => {
          if (settled) return
          settled = true
          const file = input.files?.[0]
          if (!file) {
            reply(frame, rid, { ok: true, result: null })
            return
          }
          void (async () => {
            try {
              const fd = new FormData()
              fd.set('file', file)
              const res = await fetch(uploadEndpoint, { method: 'POST', body: fd })
              const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
              if (res.ok && data) {
                const relUrl = typeof data.url === 'string' ? data.url : ''
                const fullUrl = relUrl ? new URL(relUrl, window.location.origin).href : undefined
                reply(frame, rid, {
                  ok: true,
                  result: {
                    ...data,
                    ...(fullUrl ? { fullUrl } : {}),
                    name: file.name,
                    mime: file.type,
                  },
                })
              } else {
                reply(frame, rid, { ok: false, error: (data?.message as string) || '上传失败' })
              }
            } catch {
              reply(frame, rid, { ok: false, error: '上传失败' })
            }
          })()
        })
        input.click()
        return
      }

      // Host-native media/PDF viewer modal (`hic.media.preview`)
      if (method === 'media.preview') {
        const rawUrl = typeof params.url === 'string' ? params.url.trim() : ''
        if (!rawUrl || rawUrl.length > 2048) {
          reply(frame, rid, { ok: false, error: '无效的文件地址' })
          return
        }
        let safePath = ''
        try {
          const parsed = new URL(rawUrl, window.location.origin)
          if (parsed.origin !== window.location.origin || !parsed.pathname.startsWith('/api/media/')) {
            reply(frame, rid, { ok: false, error: '仅支持预览本站空间内已上传的媒体文件' })
            return
          }
          safePath = parsed.pathname + parsed.search
        } catch {
          reply(frame, rid, { ok: false, error: '无效的文件地址' })
          return
        }
        const mime = typeof params.mime === 'string' ? params.mime.toLowerCase() : ''
        const isPdf = mime === 'application/pdf' || safePath.toLowerCase().split('?')[0].endsWith('.pdf')
        const previewTitle =
          typeof params.title === 'string' && params.title.trim()
            ? params.title.trim().slice(0, 120)
            : isPdf
              ? 'PDF 预览'
              : '图片预览'
        setPreviewMedia({ url: safePath, title: previewTitle, kind: isPdf ? 'pdf' : 'image' })
        reply(frame, rid, { ok: true, result: { opened: true } })
        return
      }

      const callUrl =
        spaceKind === 'personal'
          ? `/api/me/personal-plugins/${encodeURIComponent(pluginId)}/call`
          : spaceKind === 'explore'
            ? `/api/explore/plugins/${encodeURIComponent(pluginId)}/call`
            : `${spaceKind === 'home' ? '/api/homes' : '/api/communities'}/${encodeURIComponent(spaceId)}/plugins/${encodeURIComponent(pluginId)}/call`
      inflightRef.current += 1
      void (async () => {
        const logId = ++logSeqRef.current
        try {
          const res = await fetch(callUrl, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: payload,
            },
          )
          const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
          if (res.ok && body?.ok === true) {
            reply(frame, rid, { ok: true, result: body.result })
            onRpcLog?.({ id: logId, ts: Date.now(), method, params, ok: true, result: body.result })
          } else {
            const errMsg = typeof body?.error === 'string' ? body.error : '接口调用失败'
            reply(frame, rid, { ok: false, error: errMsg })
            onRpcLog?.({ id: logId, ts: Date.now(), method, params, ok: false, error: errMsg })
          }
        } catch {
          reply(frame, rid, { ok: false, error: '网络出错，请稍后再试' })
          onRpcLog?.({ id: logId, ts: Date.now(), method, params, ok: false, error: '网络出错' })
        } finally {
          inflightRef.current -= 1
        }
      })()
    }

    function onBusEvent(ev: Event) {
      const detail = (ev as CustomEvent<{ topic?: string; payload?: unknown }>).detail
      const frame = frameRef.current
      if (!frame?.contentWindow || !detail?.topic) return
      frame.contentWindow.postMessage(
        { __hez_plugin: PLUGIN_MESSAGE_BUS, topic: detail.topic, payload: detail.payload },
        '*',
      )
    }

    window.addEventListener('message', onMessage)
    window.addEventListener('hicomu:plugin-bus', onBusEvent)
    const onFsChange = () => {
      setIsNativeFullscreen(document.fullscreenElement === wrapRef.current)
    }
    document.addEventListener('fullscreenchange', onFsChange)
    setBridgeReady(true)
    return () => {
      window.removeEventListener('message', onMessage)
      window.removeEventListener('hicomu:plugin-bus', onBusEvent)
      document.removeEventListener('fullscreenchange', onFsChange)
      roomEsRef.current?.close()
      roomEsRef.current = null
    }
  }, [allowApi, canExternalNav, mockHandler, mode, onClose, onRpcLog, onRuntimeError, onSkinChange, pluginId, router, spaceId, spaceKind])

  function cancelActionGate() {
    if (!pendingGate || gateBusy) return
    pendingGate.frame.contentWindow?.postMessage(
      { __hez_plugin: PLUGIN_MESSAGE_RESULT, rid: pendingGate.rid, ok: false, error: '你取消了这次发送' },
      '*',
    )
    setPendingGate(null)
    setGateErr('')
  }

  async function confirmActionGate() {
    if (!pendingGate || gateBusy || !spaceId || !pluginId) return
    setGateBusy(true)
    setGateErr('')
    const { frame, rid, method, params } = pendingGate
    try {
      const gateRes = await fetch('/api/plugins/action-gate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ spaceId, pluginId, method, params }),
      })
      const gateData = (await gateRes.json().catch(() => null)) as {
        ok?: boolean
        token?: string
        message?: string
      } | null
      if (!gateRes.ok || !gateData?.ok || !gateData.token) {
        setGateErr(gateData?.message || '确认令牌获取失败')
        return
      }

      const callUrl =
        spaceKind === 'personal'
          ? `/api/me/personal-plugins/${encodeURIComponent(pluginId)}/call`
          : spaceKind === 'explore'
            ? `/api/explore/plugins/${encodeURIComponent(pluginId)}/call`
            : `${spaceKind === 'home' ? '/api/homes' : '/api/communities'}/${encodeURIComponent(spaceId)}/plugins/${encodeURIComponent(pluginId)}/call`

      const logId = ++logSeqRef.current
      const res = await fetch(callUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          method,
          params: { ...params, _actionToken: gateData.token },
        }),
      })
      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
      if (res.ok && body?.ok === true) {
        frame.contentWindow?.postMessage(
          { __hez_plugin: PLUGIN_MESSAGE_RESULT, rid, ok: true, result: body.result },
          '*',
        )
        onRpcLog?.({ id: logId, ts: Date.now(), method, params, ok: true, result: body.result })
        setPendingGate(null)
      } else {
        const errMsg = typeof body?.error === 'string' ? body.error : '发送失败'
        frame.contentWindow?.postMessage(
          { __hez_plugin: PLUGIN_MESSAGE_RESULT, rid, ok: false, error: errMsg },
          '*',
        )
        onRpcLog?.({ id: logId, ts: Date.now(), method, params, ok: false, error: errMsg })
        setPendingGate(null)
      }
    } catch {
      setGateErr('网络异常，请稍后再试')
    } finally {
      setGateBusy(false)
    }
  }

  const resolvedWidgetHeight =
    typeof fixedHeight === 'number' && Number.isFinite(fixedHeight) && fixedHeight > 0
      ? Math.max(64, Math.min(1600, Math.round(fixedHeight)))
      : widgetHeight

  const iframeStyle: React.CSSProperties | undefined = isFullscreen
    ? { width: '100%', height: '100%', border: 0, display: 'block', colorScheme: 'normal', background: 'transparent' }
    : mode === 'widget'
      ? { height: `${resolvedWidgetHeight}px`, minHeight: '64px', width: '100%', border: 0, display: 'block', colorScheme: 'normal' }
      : mode === 'backdrop'
        ? { width: '100%', height: '100%', border: 0, display: 'block', colorScheme: 'normal', background: 'transparent' }
        : mode === 'overlay'
          ? { flex: 1, width: '100%', height: '100%', minHeight: 0, border: 0, display: 'block', colorScheme: 'normal', background: 'transparent' }
          : mode === 'page'
            ? { colorScheme: 'normal', background: 'transparent' }
            : undefined

  return (
    <div
      ref={wrapRef}
      className={[
        mode === 'widget'
          ? 'hc-plugin-widget-wrap'
          : mode === 'backdrop'
            ? 'hc-plugin-backdrop-wrap'
            : mode === 'overlay'
              ? 'hc-plugin-overlay-wrap'
              : '',
        isCssFullscreen ? 'hc-plugin-fullscreen-wrap' : '',
      ]
        .filter(Boolean)
        .join(' ') || undefined}
    >
      {isCssFullscreen ? (
        <button
          type="button"
          className="hc-plugin-fullscreen-exit"
          onClick={() => setIsCssFullscreen(false)}
          title="退出全屏"
        >
          退出全屏 ✕
        </button>
      ) : null}
      {runtimeError && mode !== 'backdrop' ? (
        <div className="hc-plugin-error-bar" role="alert">
          <span>插件「{title}」运行出错：{runtimeError.message}</span>
          <button type="button" className="hc-text-button" onClick={() => setRuntimeError(null)}>
            忽略
          </button>
        </div>
      ) : null}
      {!shouldBoot ? (
        <div
          className="hc-card"
          style={{
            minHeight: !activated ? '110px' : `${Math.max(120, Math.min(resolvedWidgetHeight, 360))}px`,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '8px',
            padding: '16px',
            textAlign: 'center',
            margin: 0,
          }}
        >
          {!activated ? (
            <>
              <span className="hc-hint" style={{ margin: 0 }}>
                为保持页面流畅，插件「{title}」已按需休眠
              </span>
              <button
                type="button"
                className="hc-button"
                onClick={() => {
                  setActivated(true)
                  setInView(true)
                }}
              >
                点击运行
              </button>
            </>
          ) : (
            <span className="hc-hint" style={{ margin: 0 }}>
              滚动到此处自动加载插件「{title}」…
            </span>
          )}
        </div>
      ) : (bridgeReady && libsReady) || (mode !== 'backdrop' && mode !== 'skin') ? (
        <iframe
          key={frameKey}
          ref={frameRef}
          className={className}
          style={iframeStyle}
          title={title}
          srcDoc={bridgeReady && libsReady ? srcDoc : undefined}
          onLoad={() => pushTheme()}
          // Opaque origin: never add `allow-same-origin`.
          sandbox={
            canExternalNav
              ? 'allow-scripts allow-pointer-lock allow-popups allow-popups-to-escape-sandbox'
              : 'allow-scripts allow-pointer-lock'
          }
          allowFullScreen
          referrerPolicy="no-referrer"
        />
      ) : null}
      {pendingGate && typeof document !== 'undefined'
        ? createPortal(
            <div
              className="hc-plib-modal-mask"
              role="dialog"
              aria-modal="true"
              aria-label="确认插件敏感操作"
              onClick={(e) => {
                if (e.target === e.currentTarget) cancelActionGate()
              }}
            >
              <div className="hc-card hc-action-gate-card">
                <div className="hc-action-gate-head">
                  <strong>确认代表你发送消息</strong>
                  <span className="hc-plib-ver">{title}</span>
                </div>
                <p className="hc-hint" style={{ margin: 0 }}>
                  {pendingGate.method === 'chat.send'
                    ? '该插件请求以你的身份在当前社区群聊发送以下内容：'
                    : `该插件请求以你的身份向 ${pendingGate.recipients.length} 位用户发送以下私信：`}
                </p>
                {pendingGate.recipients.length > 0 ? (
                  <div className="hc-action-gate-targets">
                    {pendingGate.recipients.map((u) => (
                      <span key={u} className="hc-plib-tag">
                        @{u}
                      </span>
                    ))}
                  </div>
                ) : null}
                <pre className="hc-action-gate-body">{pendingGate.body}</pre>
                {gateErr ? (
                  <p className="hc-form-error" role="alert" style={{ margin: 0 }}>
                    {gateErr}
                  </p>
                ) : null}
                <div className="hc-plib-actions" style={{ justifyContent: 'flex-end', borderTop: 0, paddingTop: 0 }}>
                  <button
                    type="button"
                    className="hc-text-button"
                    disabled={gateBusy}
                    onClick={cancelActionGate}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="hc-button"
                    disabled={gateBusy}
                    onClick={() => void confirmActionGate()}
                  >
                    {gateBusy ? '发送中…' : '确认发送'}
                  </button>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
      {previewMedia && typeof document !== 'undefined'
        ? createPortal(
            <div
              className="hc-plib-modal-mask"
              role="dialog"
              aria-modal="true"
              aria-label={previewMedia.title}
              style={{ zIndex: 10000 }}
              onClick={(e) => {
                if (e.target === e.currentTarget) setPreviewMedia(null)
              }}
            >
              <div
                className="hc-card"
                style={{
                  width: previewMedia.kind === 'pdf' ? 'min(960px, 94vw)' : 'min(820px, 92vw)',
                  height: previewMedia.kind === 'pdf' ? 'min(86vh, 860px)' : 'auto',
                  maxHeight: '90vh',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                  padding: 14,
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    flexWrap: 'wrap',
                  }}
                >
                  <strong style={{ fontSize: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {previewMedia.title}
                  </strong>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <a
                      className="hc-text-button"
                      href={previewMedia.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      新窗口打开
                    </a>
                    <a
                      className="hc-text-button"
                      href={`${previewMedia.url}${previewMedia.url.includes('?') ? '&' : '?'}download=1`}
                      download={previewMedia.title}
                    >
                      下载
                    </a>
                    <button
                      type="button"
                      className="hc-button"
                      style={{ padding: '4px 12px', fontSize: 12 }}
                      onClick={() => setPreviewMedia(null)}
                    >
                      关闭
                    </button>
                  </div>
                </div>
                {previewMedia.kind === 'pdf' ? (
                  <iframe
                    src={previewMedia.url}
                    title={previewMedia.title}
                    style={{
                      flex: 1,
                      width: '100%',
                      border: '1px solid var(--hc-border)',
                      borderRadius: 10,
                      background: '#fff',
                    }}
                  />
                ) : (
                  <div style={{ overflow: 'auto', display: 'flex', justifyContent: 'center' }}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={previewMedia.url}
                      alt={previewMedia.title}
                      style={{ maxWidth: '100%', maxHeight: '76vh', borderRadius: 10, objectFit: 'contain' }}
                    />
                  </div>
                )}
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}
