'use client'

import {
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from 'react'
import { usePathname, useSearchParams } from 'next/navigation'
import {
  WORLD_TRANSITION_EVENT,
  worldKeyOf,
  worldKindOf,
  type WorldKind,
  type WorldTransitionTarget,
} from '@/lib/world-transition'

const MIN_HOLD_MS = 200
const FADE_OUT_MS = 200
const SLOW_THRESHOLD_MS = 600
const TIMEOUT_MS = 8000

interface CurtainState {
  phase: 'idle' | 'entering' | 'fading'
  name: string
  iconUrl: string | null
  iconColor: string | null
  iconKind: WorldKind
  bgColor: string
  textColor: string
  barColor: string
  slow: boolean
  timedOut: boolean
}

interface VeilRect {
  left: number
  top: number
  width: number
  height: number
}

function readCurrentPalette(): { bg: string; ink: string; bar: string } {
  const host = document.querySelector<HTMLElement>('.hc-app') ?? document.body
  const cs = getComputedStyle(host)
  const isDark =
    host.getAttribute('data-theme') === 'dark' ||
    host.getAttribute('data-space-tone') === 'dark'
  const bg =
    cs.getPropertyValue('--bg-canvas').trim() ||
    cs.getPropertyValue('--hc-bg').trim() ||
    cs.backgroundColor ||
    '#f6f4ef'
  const ink =
    cs.getPropertyValue('--text-primary').trim() ||
    cs.getPropertyValue('--hc-text').trim() ||
    cs.color ||
    '#162538'
  const bar = isDark ? '#60A5FA' : '#3B82F6'
  return { bg, ink, bar }
}

function isWorldTransitionEnabled(): boolean {
  const el = document.querySelector<HTMLElement>('.hc-app')
  return el?.getAttribute('data-world-transition') !== 'off'
}

function readMainRect(): VeilRect | null {
  const col = document.querySelector<HTMLElement>('.hc-col')
  if (!col) return null
  const r = col.getBoundingClientRect()
  if (r.width <= 0 || r.height <= 0) return null
  return { left: r.left, top: r.top, width: r.width, height: r.height }
}

function parseTargetPathname(href?: string): string | null {
  if (!href) return null
  try {
    const url = new URL(href, window.location.href)
    if (url.origin !== window.location.origin) return null
    return url.pathname
  } catch {
    return null
  }
}

function isInternalNavigationLink(anchor: HTMLAnchorElement): URL | null {
  if (anchor.target && anchor.target !== '_self') return null
  if (anchor.hasAttribute('download')) return null
  const rawHref = anchor.getAttribute('href')
  if (
    !rawHref ||
    rawHref.startsWith('#') ||
    rawHref.startsWith('mailto:') ||
    rawHref.startsWith('tel:')
  ) {
    return null
  }
  let targetUrl: URL
  try {
    targetUrl = new URL(anchor.href, window.location.href)
  } catch {
    return null
  }
  if (targetUrl.origin !== window.location.origin) return null
  if (
    targetUrl.pathname === window.location.pathname &&
    targetUrl.search === window.location.search
  ) {
    return null
  }
  return targetUrl
}

function initialChar(name: string): string {
  const trimmed = name.trim()
  return trimmed ? [...trimmed][0].toUpperCase() : 'H'
}

function HiCLogoMark() {
  return (
    <svg
      className="hc-curtain-hic-svg"
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 512 512"
      width="56"
      height="56"
      role="img"
      aria-label="HiComu"
    >
      <rect width="512" height="512" rx="115" fill="currentColor" />
      <g fill="var(--hc-rt-bg, var(--bg-canvas, var(--hc-bg, #f6f4ef)))">
        <rect x="56" y="128" width="60" height="256" />
        <rect x="172" y="128" width="60" height="256" />
        <rect x="56" y="224" width="176" height="64" />
        <rect x="252" y="128" width="56" height="56" />
        <rect x="252" y="224" width="56" height="160" />
        <rect x="344" y="128" width="120" height="64" />
        <rect x="344" y="320" width="120" height="64" />
        <rect x="344" y="128" width="60" height="256" />
      </g>
    </svg>
  )
}

function RouteTransitionInner() {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const routeKey = `${pathname}?${searchParams?.toString() ?? ''}`

  const [barState, setBarState] = useState<'idle' | 'loading' | 'finishing'>('idle')
  const [barProgress, setBarProgress] = useState(0)
  const [barColor, setBarColor] = useState('#3B82F6')
  const [veilRect, setVeilRect] = useState<VeilRect | null>(null)
  const [curtain, setCurtain] = useState<CurtainState>({
    phase: 'idle',
    name: 'HiComu',
    iconUrl: null,
    iconColor: null,
    iconKind: 'site',
    bgColor: '#F4F7FA',
    textColor: '#162538',
    barColor: '#1E3A5F',
    slow: false,
    timedOut: false,
  })

  const activeRef = useRef(false)
  const curtainOpenRef = useRef(false)
  const shownAtRef = useRef(0)
  const prevRouteKeyRef = useRef(routeKey)

  const trickleTimerRef = useRef<number | null>(null)
  const holdTimerRef = useRef<number | null>(null)
  const fadeTimerRef = useRef<number | null>(null)
  const slowTimerRef = useRef<number | null>(null)
  const timeoutTimerRef = useRef<number | null>(null)
  const barFinishTimerRef = useRef<number | null>(null)

  const clearAllTimers = useCallback(() => {
    for (const ref of [
      trickleTimerRef,
      holdTimerRef,
      fadeTimerRef,
      slowTimerRef,
      timeoutTimerRef,
      barFinishTimerRef,
    ]) {
      if (ref.current !== null) {
        window.clearTimeout(ref.current)
        window.clearInterval(ref.current)
        ref.current = null
      }
    }
  }, [])

  const dismissCurtainNow = useCallback(() => {
    clearAllTimers()
    activeRef.current = false
    curtainOpenRef.current = false
    setCurtain((prev) => (prev.phase === 'idle' ? prev : { ...prev, phase: 'fading', timedOut: false }))
    setBarProgress(100)
    setBarState((cur) => (cur === 'idle' ? 'idle' : 'finishing'))
    fadeTimerRef.current = window.setTimeout(() => {
      setCurtain((prev) => ({ ...prev, phase: 'idle', slow: false, timedOut: false }))
      setBarState('idle')
      setBarProgress(0)
    }, FADE_OUT_MS)
  }, [clearAllTimers])

  const finishNavigation = useCallback(() => {
    if (!activeRef.current) return
    activeRef.current = false

    if (trickleTimerRef.current !== null) {
      window.clearInterval(trickleTimerRef.current)
      trickleTimerRef.current = null
    }
    if (slowTimerRef.current !== null) {
      window.clearTimeout(slowTimerRef.current)
      slowTimerRef.current = null
    }
    if (timeoutTimerRef.current !== null) {
      window.clearTimeout(timeoutTimerRef.current)
      timeoutTimerRef.current = null
    }

    setBarProgress(100)
    setBarState((cur) => (cur === 'idle' ? 'idle' : 'finishing'))
    barFinishTimerRef.current = window.setTimeout(() => {
      setBarState('idle')
      setBarProgress(0)
    }, 220)

    if (!curtainOpenRef.current) return

    const elapsed = Date.now() - shownAtRef.current
    const remainingHold = Math.max(0, MIN_HOLD_MS - elapsed)

    holdTimerRef.current = window.setTimeout(() => {
      curtainOpenRef.current = false
      setCurtain((prev) => ({ ...prev, phase: 'fading', timedOut: false }))
      fadeTimerRef.current = window.setTimeout(() => {
        setCurtain((prev) => ({ ...prev, phase: 'idle', slow: false, timedOut: false }))
      }, FADE_OUT_MS)
    }, remainingHold)
  }, [])

  const beginTransition = useCallback(
    (target: WorldTransitionTarget) => {
      const targetPath = parseTargetPathname(target.href)
      const fromWorld = worldKeyOf(window.location.pathname)
      const toWorld = targetPath ? worldKeyOf(targetPath) : null
      const crossWorld = toWorld !== null ? fromWorld !== toWorld : Boolean(target.name)

      const live = readCurrentPalette()

      // Same world: stay silent with no curtain (just subtle 2px progress bar if loading).
      if (!crossWorld) {
        if (curtainOpenRef.current) return
        clearAllTimers()
        activeRef.current = true
        curtainOpenRef.current = false
        setBarColor(live.bar)
        setBarState('loading')
        setBarProgress(22)
        trickleTimerRef.current = window.setInterval(() => {
          setBarProgress((cur) => (cur >= 84 ? cur : Math.min(84, cur + 8)))
        }, 180)
        timeoutTimerRef.current = window.setTimeout(() => finishNavigation(), TIMEOUT_MS)
        return
      }

      const resolvedKind: WorldKind =
        target.iconKind ?? (toWorld ? worldKindOf(toWorld) : 'site')
      const resolvedName =
        target.name?.trim() ||
        (resolvedKind === 'site' ? 'HiComu' : resolvedKind === 'community' ? '进入社区' : '前往主页')
      const resolvedBg = target.bgColor?.trim() || live.bg
      const resolvedText = target.textColor?.trim() || live.ink
      const resolvedBar = target.iconColor?.trim() || live.bar

      const curtainEnabled = isWorldTransitionEnabled()

      // If curtain was ALREADY opened on this exact click (e.g. capture click + explicit trigger),
      // enrich its metadata in-place without resetting timers.
      if (curtainOpenRef.current && Date.now() - shownAtRef.current < 80) {
        setCurtain((prev) => ({
          ...prev,
          name: target.name?.trim() || prev.name,
          iconUrl: target.iconUrl !== undefined ? (target.iconUrl || null) : prev.iconUrl,
          iconColor: target.iconColor !== undefined ? (target.iconColor || null) : prev.iconColor,
          iconKind: target.iconKind ?? prev.iconKind,
          bgColor: target.bgColor?.trim() || prev.bgColor,
          textColor: target.textColor?.trim() || prev.textColor,
        }))
        return
      }

      clearAllTimers()
      activeRef.current = true
      setVeilRect(readMainRect())
      setBarColor(resolvedBar)
      setBarState('loading')
      setBarProgress(20)

      const nextCurtainState: CurtainState = {
        phase: 'entering',
        name: resolvedName,
        iconUrl: target.iconUrl || null,
        iconColor: target.iconColor || null,
        iconKind: resolvedKind,
        bgColor: resolvedBg,
        textColor: resolvedText,
        barColor: resolvedBar,
        slow: false,
        timedOut: false,
      }

      if (curtainEnabled) {
        curtainOpenRef.current = true
        shownAtRef.current = Date.now()
        setCurtain(nextCurtainState)
      } else {
        // User turned off the transition curtain: stay silent on fast switches,
        // and only reveal the curtain if the route actually stalls (> 600ms).
        curtainOpenRef.current = false
        setCurtain((prev) => (prev.phase === 'idle' ? prev : { ...prev, phase: 'idle', slow: false, timedOut: false }))
      }

      trickleTimerRef.current = window.setInterval(() => {
        setBarProgress((cur) => {
          if (cur >= 86) return cur
          const step = cur < 50 ? 11 : cur < 72 ? 5 : 2
          return Math.min(86, cur + step)
        })
      }, 180)

      // > 600ms: activate gentle breathing pulse + "正在进入…" hint (even when user opted out of fast curtains)
      slowTimerRef.current = window.setTimeout(() => {
        if (!activeRef.current) return
        if (!curtainOpenRef.current) {
          curtainOpenRef.current = true
          shownAtRef.current = Date.now()
          setVeilRect(readMainRect())
          setCurtain({ ...nextCurtainState, slow: true })
        } else {
          setCurtain((prev) => ({ ...prev, slow: true }))
        }
      }, SLOW_THRESHOLD_MS)

      // > 8s: offer Cancel / Refresh fallback
      timeoutTimerRef.current = window.setTimeout(() => {
        if (activeRef.current && curtainOpenRef.current) {
          setCurtain((prev) => ({ ...prev, slow: true, timedOut: true }))
        }
      }, TIMEOUT_MS)
    },
    [clearAllTimers, finishNavigation],
  )

  // Commit completion when Next.js route changes.
  useEffect(() => {
    if (prevRouteKeyRef.current !== routeKey) {
      prevRouteKeyRef.current = routeKey
      finishNavigation()
    }
  }, [routeKey, finishNavigation])

  // Global listeners: capture-phase <a> clicks + explicit triggerWorldTransition + popstate.
  useEffect(() => {
    function onDocumentClick(event: MouseEvent) {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return
      }
      const target = event.target as HTMLElement | null
      const anchor = target?.closest<HTMLAnchorElement>('a[href]')
      if (!anchor) return
      const url = isInternalNavigationLink(anchor)
      if (!url) return

      const ds = anchor.dataset
      const iconKind =
        ds.worldKind === 'community' || ds.worldKind === 'home' || ds.worldKind === 'site'
          ? ds.worldKind
          : undefined

      beginTransition({
        href: `${url.pathname}${url.search}`,
        ...(ds.worldName ? { name: ds.worldName } : {}),
        ...(ds.worldIcon ? { iconUrl: ds.worldIcon } : {}),
        ...(ds.worldColor ? { iconColor: ds.worldColor } : {}),
        ...(iconKind ? { iconKind } : {}),
        ...(ds.worldBg ? { bgColor: ds.worldBg } : {}),
        ...(ds.worldText ? { textColor: ds.worldText } : {}),
      })
    }

    function onWorldEvent(event: Event) {
      const detail = (event as CustomEvent<WorldTransitionTarget>).detail
      if (detail) beginTransition(detail)
    }

    function onPopState() {
      beginTransition({ href: window.location.pathname })
    }

    document.addEventListener('click', onDocumentClick, true)
    window.addEventListener(WORLD_TRANSITION_EVENT, onWorldEvent)
    window.addEventListener('popstate', onPopState)
    return () => {
      document.removeEventListener('click', onDocumentClick, true)
      window.removeEventListener(WORLD_TRANSITION_EVENT, onWorldEvent)
      window.removeEventListener('popstate', onPopState)
      clearAllTimers()
    }
  }, [beginTransition, clearAllTimers])

  const barStyle = {
    '--hc-rt-bar': barColor,
    transform: `scaleX(${barProgress / 100})`,
  } as unknown as CSSProperties

  const veilStyle = {
    '--hc-rt-bg': curtain.bgColor,
    '--hc-rt-ink': curtain.textColor,
    ...(veilRect
      ? {
          left: veilRect.left,
          top: veilRect.top,
          width: veilRect.width,
          height: veilRect.height,
        }
      : { inset: 0 }),
  } as unknown as CSSProperties

  const showCurtain = curtain.phase !== 'idle'
  const isVisible = curtain.phase === 'entering'

  return (
    <>
      {barState !== 'idle' ? (
        <div
          className={`hc-route-progress${barState === 'finishing' ? ' is-finishing' : ''}`}
          aria-hidden="true"
        >
          <div className="hc-route-progress-bar" style={barStyle} />
        </div>
      ) : null}

      {showCurtain ? (
        <div
          className={[
            'hc-route-veil',
            isVisible ? 'is-visible' : '',
            curtain.timedOut ? 'is-interactive' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          style={veilStyle}
          role="status"
          aria-live="polite"
        >
          <div className="hc-curtain-inner">
            <div
              className={[
                'hc-curtain-icon-wrap',
                curtain.iconKind === 'home' ? 'is-circle' : 'is-rounded',
                curtain.slow ? 'is-pulsing' : '',
              ]
                .filter(Boolean)
                .join(' ')}
            >
              {curtain.iconKind === 'site' ? (
                <HiCLogoMark />
              ) : curtain.iconUrl ? (
                <img
                  src={curtain.iconUrl}
                  alt=""
                  className="hc-curtain-icon-img"
                  width={56}
                  height={56}
                />
              ) : (
                <span
                  className="hc-curtain-icon-fallback"
                  style={curtain.iconColor ? { background: curtain.iconColor } : undefined}
                >
                  {initialChar(curtain.name)}
                </span>
              )}
            </div>

            <p className="hc-curtain-name">{curtain.name}</p>

            <p className={`hc-curtain-hint${curtain.slow ? ' is-shown' : ''}`}>
              {curtain.timedOut ? '页面响应偏慢' : '正在进入…'}
            </p>

            {curtain.timedOut ? (
              <div className="hc-curtain-fallback-actions">
                <button
                  type="button"
                  className="hc-curtain-fallback-btn"
                  onClick={dismissCurtainNow}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="hc-curtain-fallback-btn is-primary"
                  onClick={() => window.location.reload()}
                >
                  刷新
                </button>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  )
}

export function GlobalRouteTransition() {
  return (
    <Suspense fallback={null}>
      <RouteTransitionInner />
    </Suspense>
  )
}
