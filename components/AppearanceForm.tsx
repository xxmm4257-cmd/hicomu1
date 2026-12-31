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

  async function save(
    patch: Partial<
      Pick<
        Prefs,
        'theme' | 'explore' | 'allowRoam' | 'allowAnonLetters' | 'worldTransition' | 'gentleReminders'
      >
    >,
  ) {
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
          allowRoam: next.allowRoam ?? true,
          allowAnonLetters: next.allowAnonLetters ?? true,
          worldTransition: next.worldTransition ?? true,
          gentleReminders: next.gentleReminders ?? true,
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
      <p className="hc-hint">关掉后，导航栏里就不显示「探索」了。</p>

      <label className="hc-checkbox" style={{ marginTop: 10 }}>
        <input
          type="checkbox"
          checked={prefs.worldTransition !== false}
          disabled={status === 'saving'}
          onChange={(event) => save({ worldTransition: event.target.checked })}
        />
        跨世界转场幕布
      </label>
      <p className="hc-hint">
        在社区、个人主页和探索之间切换时展示过渡幕布；关掉后平时静默秒切，仅加载偏慢时才会出现。
      </p>

      <label className="hc-checkbox" style={{ marginTop: 10 }}>
        <input
          type="checkbox"
          checked={prefs.gentleReminders !== false}
          disabled={status === 'saving'}
          onChange={(event) => save({ gentleReminders: event.target.checked })}
        />
        不催促的温和提醒
      </label>
      <p className="hc-hint">
        深夜进入或连续停留较久时，在角落轻放一句问候或星星入口；关掉后完全静默。
      </p>

      <h2 className="hc-section-title" style={{ marginTop: 22 }}>
        串门与匿名信
      </h2>
      <label className="hc-checkbox">
        <input
          type="checkbox"
          checked={prefs.allowRoam !== false}
          disabled={status === 'saving'}
          onChange={(event) => save({ allowRoam: event.target.checked })}
        />
        允许别人随机串门到我家门口
      </label>
      <p className="hc-hint">
        仅自己可见的家本来就不会被抽到；关掉后，其他状态的家也不会出现在串门里。
      </p>
      <label className="hc-checkbox" style={{ marginTop: 10 }}>
        <input
          type="checkbox"
          checked={prefs.allowAnonLetters !== false}
          disabled={status === 'saving'}
          onChange={(event) => save({ allowAnonLetters: event.target.checked })}
        />
        允许接收匿名信
      </label>
      <p className="hc-hint">关掉后，不会再收到新的陌生匿名信。</p>
      {status === 'saved' ? <p className="hc-hint">已保存。</p> : null}
      {error ? (
        <p className="hc-error" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  )
}
