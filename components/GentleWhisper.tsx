'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'

interface WhisperPayload {
  id: string
  text: string
  actionLabel?: string
  actionHref?: string
}

const LONG_SESSION_SECONDS = 45 * 60 // 45 minutes of active visible usage
const IDLE_WINDOW_MS = 60_000

function todayKey(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function readSeen(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === '1'
  } catch {
    return false
  }
}

function markSeen(key: string): void {
  try {
    window.localStorage.setItem(key, '1')
  } catch {
    // Ignore private-mode storage errors.
  }
}

function pickTimeWhisper(now: Date): { storageKey: string; payload: WhisperPayload } | null {
  const hour = now.getHours()
  const day = now.getDay()
  const month = now.getMonth() + 1
  const date = now.getDate()
  const dKey = todayKey(now)

  // 1. Late-night gentle greeting + origami star link (23:00–05:00, once per night)
  if (hour >= 23 || hour < 5) {
    const storageKey = `hc-whisper-night:${dKey}`
    if (!readSeen(storageKey)) {
      return {
        storageKey,
        payload: {
          id: 'late-night',
          text: '夜深了，如果还没睡，可以顺手去摇一颗星星。',
          actionLabel: '摇一颗星星 →',
          actionHref: '/explore/stars',
        },
      }
    }
    return null
  }

  // 2. Rare seasonal / weekend quiet note (once per day)
  const eggKey = `hc-whisper-egg:${dKey}`
  if (readSeen(eggKey)) return null

  if ((month === 12 && date === 31) || (month === 1 && date === 1)) {
    return {
      storageKey: eggKey,
      payload: {
        id: 'new-year',
        text: '又到一年的交界处，去星星盒里折一颗给新年的自己或陌生人吧。',
        actionLabel: '去星星盒 →',
        actionHref: '/explore/stars',
      },
    }
  }

  if (day === 5 && hour >= 17 && hour < 22) {
    return {
      storageKey: eggKey,
      payload: {
        id: 'friday-eve',
        text: '周五傍晚了，这一周辛苦，慢慢收个尾吧。',
      },
    }
  }

  if ((day === 0 || day === 6) && hour >= 14 && hour < 17) {
    return {
      storageKey: eggKey,
      payload: {
        id: 'weekend-noon',
        text: '周末午后，适合安静翻翻别人的文字。',
      },
    }
  }

  return null
}

/**
 * Unobtrusive corner whisper ("不催促的提醒"):
 * - Never blocks input, never pops a modal, never counts down or scolds.
 * - Late night (23:00–05:00), long active session (45 min), or rare quiet date moments.
 * - Completely silent when disabled in Settings (`prefs.gentleReminders === false`).
 */
export function GentleWhisper({ enabled }: { enabled: boolean }) {
  const [whisper, setWhisper] = useState<WhisperPayload | null>(null)

  useEffect(() => {
    if (!enabled) {
      setWhisper(null)
      return
    }

    // Brief 4s settle delay after landing so it never competes with page transitions.
    const initialTimer = window.setTimeout(() => {
      const picked = pickTimeWhisper(new Date())
      if (picked) {
        markSeen(picked.storageKey)
        setWhisper(picked.payload)
      }
    }, 4000)

    // Track active visible session time for a single 45-minute rest nudge.
    let lastActiveAt = Date.now()
    let activeSeconds = 0
    let restShown = false

    const markActive = () => {
      lastActiveAt = Date.now()
    }

    const tick = window.setInterval(() => {
      if (restShown) return
      if (document.visibilityState !== 'visible') return
      if (Date.now() - lastActiveAt > IDLE_WINDOW_MS) return
      activeSeconds += 15
      if (activeSeconds >= LONG_SESSION_SECONDS) {
        restShown = true
        setWhisper({
          id: 'long-session',
          text: '已经在屏幕前待了一阵子，歇会儿眼睛、喝口水吧。',
        })
      }
    }, 15_000)

    window.addEventListener('scroll', markActive, { passive: true })
    window.addEventListener('pointerdown', markActive, { passive: true })
    window.addEventListener('keydown', markActive, { passive: true })

    return () => {
      window.clearTimeout(initialTimer)
      window.clearInterval(tick)
      window.removeEventListener('scroll', markActive)
      window.removeEventListener('pointerdown', markActive)
      window.removeEventListener('keydown', markActive)
    }
  }, [enabled])

  if (!enabled || !whisper) return null

  return (
    <aside className="hc-gentle-whisper" role="status" aria-live="polite">
      <p className="hc-gentle-whisper-text">{whisper.text}</p>
      <div className="hc-gentle-whisper-foot">
        {whisper.actionHref && whisper.actionLabel ? (
          <Link
            className="hc-gentle-whisper-link"
            href={whisper.actionHref}
            onClick={() => setWhisper(null)}
          >
            {whisper.actionLabel}
          </Link>
        ) : (
          <span />
        )}
        <button
          type="button"
          className="hc-gentle-whisper-close"
          onClick={() => setWhisper(null)}
          aria-label="收起提醒"
        >
          知道了
        </button>
      </div>
    </aside>
  )
}
