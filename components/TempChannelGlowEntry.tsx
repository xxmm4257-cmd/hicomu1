'use client'

import { useEffect, useState, type CSSProperties } from 'react'
import Link from 'next/link'
import type { TempGlowSummary } from '@/lib/temp-channel-shared'

/**
 * Quiet, text-free glowing lamp cluster for the Explore page.
 * Reflects site-wide online presence purely through breathing radial lamps;
 * clicking enters the ephemeral channel in `/messages/channel`.
 */
export function TempChannelGlowEntry({
  initialGlow,
  signedIn,
}: {
  initialGlow: TempGlowSummary
  signedIn: boolean
}) {
  const [glow, setGlow] = useState<TempGlowSummary>(initialGlow)

  useEffect(() => {
    let cancelled = false
    async function refresh() {
      if (document.visibilityState !== 'visible') return
      try {
        const res = await fetch('/api/temp-channel/glow', { cache: 'no-store' })
        if (!res.ok || cancelled) return
        const data = (await res.json()) as TempGlowSummary
        if (!cancelled && data && Array.isArray(data.lamps)) {
          setGlow(data)
        }
      } catch {
        // Keep last ambient state.
      }
    }

    const timer = setInterval(() => void refresh(), 25_000)
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  const href = signedIn ? '/messages/channel' : '/login?next=%2Fmessages%2Fchannel'

  return (
    <Link
      href={href}
      className={`hc-glow-entry is-${glow.level}`}
      aria-label="进入暂时频道"
      title="进入暂时频道"
    >
      <span className="hc-glow-lamps" aria-hidden="true">
        {glow.lamps.map((lamp) => (
          <span
            key={lamp.id}
            className="hc-glow-lamp"
            style={
              {
                '--hc-lamp-hue': String(lamp.hue),
                '--hc-lamp-alpha': String(lamp.brightness),
                '--hc-lamp-dur': `${lamp.durationSec}s`,
                '--hc-lamp-delay': `-${lamp.delaySec}s`,
              } as CSSProperties
            }
          />
        ))}
      </span>
    </Link>
  )
}
