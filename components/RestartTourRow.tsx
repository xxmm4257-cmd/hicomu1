'use client'

import { useState } from 'react'

/** Restarts the guided onboarding tour from `/me`. */
export function RestartTourRow({ compact = false }: { compact?: boolean }) {
  const [busy, setBusy] = useState(false)

  async function restart() {
    if (busy) return
    setBusy(true)
    try {
      await fetch('/api/prefs', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ onboardingDone: false }),
      })
    } catch {
      // Even if persisting fails, still open the tour locally.
    } finally {
      setBusy(false)
      window.dispatchEvent(new CustomEvent('hicomu:start-tour'))
    }
  }

  if (compact) {
    return (
      <button
        type="button"
        className="hc-me-util-link"
        disabled={busy}
        onClick={() => void restart()}
      >
        {busy ? '准备引导…' : '新手引导'}
      </button>
    )
  }

  return (
    <button
      type="button"
      className="hc-list-row"
      style={{ width: '100%', textAlign: 'left', color: 'inherit', cursor: 'pointer', font: 'inherit' }}
      disabled={busy}
      onClick={() => void restart()}
    >
      <span className="hc-list-main">新手引导</span>
      <span className="hc-hint hc-me-prefs">{busy ? '准备中…' : '重新介绍家、社区、插件与反馈'}</span>
      <span className="hc-list-arrow" aria-hidden="true">
        →
      </span>
    </button>
  )
}
