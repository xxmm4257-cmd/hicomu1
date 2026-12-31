'use client'

import { useEffect, useRef } from 'react'

export interface StayTrackerOptions {
  targetType: 'post' | 'home' | 'plugin'
  targetId: string
  spaceId?: string
  /** Set true when the viewer is the author/owner so self-visits are never tracked. */
  disabled?: boolean
}

const IDLE_WINDOW_MS = 60_000
const MIN_SESSION_SECONDS = 10
const MAX_SESSION_SECONDS = 1800
const FLUSH_INTERVAL_SECONDS = 25

function makeSessionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * Low-frequency valid stay duration tracker:
 * - Only accumulates while `document.visibilityState === 'visible'` AND user interacted
 *   within the last 60s (`scroll` / `pointerdown` / `keydown` / `touchstart`).
 * - Discards noisy visits < 10s; caps a single session at 1800s (30 min).
 * - Reports every ~25s and on `pagehide` / backgrounding using `sendBeacon` / `keepalive`.
 * - Never records scroll paths, pointer coordinates, or key values.
 */
export function useStayTracker({
  targetType,
  targetId,
  spaceId,
  disabled = false,
}: StayTrackerOptions) {
  const sessionIdRef = useRef<string>('')

  useEffect(() => {
    if (disabled || !targetId) return

    sessionIdRef.current = makeSessionId()
    let lastActivityAt = Date.now()
    let totalSeconds = 0
    let pendingDelta = 0

    function markActive() {
      lastActivityAt = Date.now()
    }

    function flush(useBeacon: boolean) {
      if (totalSeconds < MIN_SESSION_SECONDS || pendingDelta <= 0) return
      const deltaSeconds = Math.min(60, Math.max(1, pendingDelta))
      const sessionSeconds = Math.min(MAX_SESSION_SECONDS, totalSeconds)
      pendingDelta = 0

      const payload = JSON.stringify({
        targetType,
        targetId,
        ...(spaceId ? { spaceId } : {}),
        deltaSeconds,
        sessionSeconds,
        sessionId: sessionIdRef.current,
        localHour: new Date().getHours(),
      })

      if (useBeacon && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
        try {
          const blob = new Blob([payload], { type: 'application/json' })
          if (navigator.sendBeacon('/api/stay/heartbeat', blob)) return
        } catch {
          // Fall through to keepalive fetch.
        }
      }

      void fetch('/api/stay/heartbeat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: payload,
        keepalive: true,
      }).catch(() => {})
    }

    const tick = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return
      if (Date.now() - lastActivityAt > IDLE_WINDOW_MS) return
      if (totalSeconds >= MAX_SESSION_SECONDS) return
      totalSeconds += 1
      pendingDelta += 1
      if (pendingDelta >= FLUSH_INTERVAL_SECONDS && totalSeconds >= MIN_SESSION_SECONDS) {
        flush(false)
      }
    }, 1000)

    function onVisibilityChange() {
      if (document.visibilityState === 'hidden') {
        flush(true)
      } else {
        markActive()
      }
    }

    function onPageHide() {
      flush(true)
    }

    window.addEventListener('scroll', markActive, { passive: true })
    window.addEventListener('pointerdown', markActive, { passive: true })
    window.addEventListener('keydown', markActive, { passive: true })
    window.addEventListener('touchstart', markActive, { passive: true })
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('pagehide', onPageHide)

    return () => {
      window.clearInterval(tick)
      window.removeEventListener('scroll', markActive)
      window.removeEventListener('pointerdown', markActive)
      window.removeEventListener('keydown', markActive)
      window.removeEventListener('touchstart', markActive)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('pagehide', onPageHide)
      flush(true)
    }
  }, [disabled, spaceId, targetId, targetType])
}

/** Declarative wrapper so Server Components can mount `useStayTracker` cleanly. */
export function StayTracker(props: StayTrackerOptions) {
  useStayTracker(props)
  return null
}
