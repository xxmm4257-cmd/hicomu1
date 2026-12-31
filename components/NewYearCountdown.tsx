'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'

type CountdownPhase =
  | { kind: 'hidden' }
  | { kind: 'countdown'; targetYear: number; hours: string; minutes: string; seconds: string; finalTen: boolean }
  | { kind: 'newyear'; year: number }

function computePhase(now: Date): CountdownPhase {
  const month = now.getMonth() + 1
  const day = now.getDate()
  const year = now.getFullYear()

  if (month === 12 && day === 31) {
    const targetYear = year + 1
    const target = new Date(targetYear, 0, 1, 0, 0, 0, 0).getTime()
    const diffMs = Math.max(0, target - now.getTime())
    if (diffMs === 0) {
      return { kind: 'newyear', year: targetYear }
    }
    const totalSec = Math.ceil(diffMs / 1000)
    const hh = Math.floor(totalSec / 3600)
    const mm = Math.floor((totalSec % 3600) / 60)
    const ss = totalSec % 60
    return {
      kind: 'countdown',
      targetYear,
      hours: String(hh).padStart(2, '0'),
      minutes: String(mm).padStart(2, '0'),
      seconds: String(ss).padStart(2, '0'),
      finalTen: totalSec <= 10,
    }
  }

  if (month === 1 && day === 1) {
    return { kind: 'newyear', year }
  }

  return { kind: 'hidden' }
}

function SparkIcon({ size = 12 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 3l1.9 6.1L20 11l-6.1 1.9L12 19l-1.9-6.1L4 11l6.1-1.9L12 3z" />
    </svg>
  )
}

const CELEBRATION_SPECKS = Array.from({ length: 22 }, (_, i) => ({
  id: i,
  left: `${4 + ((i * 37) % 92)}%`,
  delay: `${((i * 170) % 1200)}ms`,
  duration: `${2600 + ((i * 290) % 1500)}ms`,
  size: i % 3 === 0 ? 6 : 4,
  tone: i % 3 === 0 ? 'gold' : i % 2 === 0 ? 'blue' : 'paper',
}))

/**
 * Quiet New Year countdown ("冰山理论" — appears only on Dec 31 & Jan 1,
 * auto-hides from Jan 2 onward):
 * - `hero`: centered above Hicomu wordmark on /explore, clickable for a zero-shift popover
 *   linking to 折星星 & 末页留言本; triggers a brief low-saturation speck shower at 00:00:00.
 * - `guest`: read-only quiet countdown above Hicomu wordmark on the guest landing page.
 * - `sidebar`: compact footer link in SideNav (adapts to expanded/collapsed width).
 */
export function NewYearCountdown({
  variant,
  expanded = true,
  onNavigateStart,
}: {
  variant: 'hero' | 'guest' | 'sidebar'
  expanded?: boolean
  onNavigateStart?: (href: string) => void
}) {
  const [phase, setPhase] = useState<CountdownPhase>({ kind: 'hidden' })
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [celebrating, setCelebrating] = useState(false)
  const prevKindRef = useRef<CountdownPhase['kind']>('hidden')
  const wrapRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const tick = () => {
      const next = computePhase(new Date())
      if (prevKindRef.current === 'countdown' && next.kind === 'newyear') {
        setCelebrating(true)
      }
      prevKindRef.current = next.kind
      setPhase(next)
    }
    tick()
    const id = window.setInterval(tick, 1000)
    return () => window.clearInterval(id)
  }, [])

  useEffect(() => {
    if (!celebrating) return
    const timer = window.setTimeout(() => setCelebrating(false), 4600)
    return () => window.clearTimeout(timer)
  }, [celebrating])

  useEffect(() => {
    if (!popoverOpen) return
    const onPointerDown = (event: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setPopoverOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPopoverOpen(false)
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [popoverOpen])

  if (phase.kind === 'hidden') return null

  const timeText =
    phase.kind === 'countdown' ? `${phase.hours}:${phase.minutes}:${phase.seconds}` : ''
  const shortLabel =
    phase.kind === 'countdown' ? `距 ${phase.targetYear}` : `${phase.year} 新年好`
  const fullLabel =
    phase.kind === 'countdown'
      ? `距 ${phase.targetYear} · ${timeText}`
      : `${phase.year} · 新年好`

  if (variant === 'sidebar') {
    const title =
      phase.kind === 'countdown'
        ? `${fullLabel} · 去折一颗新年星星`
        : `${fullLabel} · 去折一颗新年星星`
    return (
      <Link
        href="/explore/stars"
        className={
          phase.kind === 'countdown' && phase.finalTen
            ? 'hc-side-item hc-ny-side is-final'
            : 'hc-side-item hc-ny-side'
        }
        aria-label={title}
        title={expanded ? '去折一颗新年星星' : title}
        onClick={(event) => {
          if (
            !event.defaultPrevented &&
            event.button === 0 &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.shiftKey &&
            !event.altKey
          ) {
            onNavigateStart?.('/explore/stars')
          }
        }}
      >
        <span className="hc-side-item-icon">
          <SparkIcon size={15} />
        </span>
        <span className="hc-side-item-label hc-ny-side-label">
          <span className="hc-ny-side-prefix">{shortLabel}</span>
          {timeText ? <span className="hc-ny-digits">{timeText}</span> : null}
        </span>
      </Link>
    )
  }

  if (variant === 'guest') {
    return (
      <div
        className={
          phase.kind === 'countdown' && phase.finalTen
            ? 'hc-ny-guest is-final'
            : 'hc-ny-guest'
        }
        aria-live="off"
      >
        <SparkIcon size={12} />
        <span>
          {phase.kind === 'countdown' ? (
            <>
              距 {phase.targetYear} · <span className="hc-ny-digits">{timeText}</span>
            </>
          ) : (
            `${phase.year} · 新年好`
          )}
        </span>
      </div>
    )
  }

  return (
    <div className="hc-ny-hero-wrap" ref={wrapRef}>
      {celebrating ? (
        <div className="hc-ny-celebrate" aria-hidden="true">
          {CELEBRATION_SPECKS.map((s) => (
            <span
              key={s.id}
              className={`hc-ny-speck is-${s.tone}`}
              style={{
                left: s.left,
                width: `${s.size}px`,
                height: `${s.size}px`,
                animationDelay: s.delay,
                animationDuration: s.duration,
              }}
            />
          ))}
        </div>
      ) : null}

      <button
        type="button"
        className={
          phase.kind === 'countdown' && phase.finalTen
            ? 'hc-ny-hero-pill is-final'
            : 'hc-ny-hero-pill'
        }
        aria-expanded={popoverOpen}
        onClick={() => setPopoverOpen((prev) => !prev)}
      >
        <SparkIcon size={12} />
        <span>
          {phase.kind === 'countdown' ? (
            <>
              距 {phase.targetYear} · <span className="hc-ny-digits">{timeText}</span>
            </>
          ) : (
            `${phase.year} · 新年好`
          )}
        </span>
      </button>

      {popoverOpen ? (
        <div className="hc-ny-popover" role="dialog" aria-label="新年小纸条">
          <p className="hc-ny-popover-copy">
            {phase.kind === 'countdown'
              ? `新的一年快到了，想留一句话给 ${phase.targetYear} 吗？`
              : `${phase.year} 的第一天，祝你在自己的节奏里慢慢走。`}
          </p>
          <div className="hc-ny-popover-links">
            <Link
              href="/explore/stars"
              className="hc-ny-popover-link"
              onClick={() => setPopoverOpen(false)}
            >
              <span>折一颗新年星星</span>
              <span aria-hidden="true">→</span>
            </Link>
            <Link
              href="/explore/guestbook"
              className="hc-ny-popover-link"
              onClick={() => setPopoverOpen(false)}
            >
              <span>去末页留一句话</span>
              <span aria-hidden="true">→</span>
            </Link>
          </div>
        </div>
      ) : null}
    </div>
  )
}
