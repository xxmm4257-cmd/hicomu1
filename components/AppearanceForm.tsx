'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import type { Prefs } from '@/lib/types'

async function errorText(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { message?: unknown }
    if (typeof data.message === 'string' && data.message) return data.message
  } catch {
    // Non-JSON body — keep the fallback.
  }
  return fallback
}

/**
 * Personal appearance. Each change is saved immediately, then `router.refresh()` makes
 * the shell re-read prefs so the whole page (not just this form) repaints in the new
 * theme. A rejected save rolls the control back to the server's last-known value.
 */
export function AppearanceForm({ initial }: { initial: Prefs }) {
  const [prefs, setPrefs] = useState(initial)
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved'>('idle')
  const [error, setError] = useState('')
  const router = useRouter()

  async function save(patch: Pick<Prefs, 'theme' | 'explore'>) {
    const previous = prefs
    const next: Prefs = { ...prefs, ...patch, density: 'comfortable' }
    setPrefs(next)
    setStatus('saving')
    setError('')
    try {
      // Send only the global fields: the server keeps `perSpace` untouched.
      const res = await fetch('/api/prefs', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          theme: next.theme,
          density: 'comfortable',
          explore: next.explore,
        }),
      })
      if (!res.ok) {
        setPrefs(previous)
        setStatus('idle')
        setError(await errorText(res, '保存失败，请稍后再试'))
        return
      }
      setStatus('saved')
      router.refresh()
    } catch {
      setPrefs(previous)
      setStatus('idle')
      setError('网络异常，请稍后再试')
    }
  }

  return (
    <section className="hc-card">
      <h2 className="hc-section-title">外观</h2>
      <label className="hc-field">
        主题
        <select
          className="hc-input"
          value={prefs.theme}
          disabled={status === 'saving'}
          onChange={(event) =>
            save({
              theme: event.target.value as Prefs['theme'],
              explore: prefs.explore,
            })
          }
        >
          <option value="system">跟随系统</option>
          <option value="light">浅色</option>
          <option value="dark">深色</option>
        </select>
      </label>
      <label className="hc-checkbox">
        <input
          type="checkbox"
          checked={prefs.explore}
          disabled={status === 'saving'}
          onChange={(event) =>
            save({
              theme: prefs.theme,
              explore: event.target.checked,
            })
          }
        />
        显示「探索」
      </label>
      <p className="hc-hint">只影响你自己的界面；关闭后导航里不再显示「探索」。</p>
      {status === 'saved' ? <p className="hc-hint">已保存。</p> : null}
      {error ? (
        <p className="hc-error" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  )
}
