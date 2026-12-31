'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import type { Prefs } from '@/lib/types'

export interface ViewModule {
  id: string
  pluginId: string
  title: string
}

/**
 * Per-community "我的视图" panel: which home module instances this viewer sees. Only the
 * viewer's own prefs are written — the community's configuration is never touched.
 * Legacy prefs stored plugin ids; those still hide every instance of that plugin.
 */
export function CommunityViewSettings({
  spaceId,
  modules,
  initialPrefs,
}: {
  spaceId: string
  modules: ViewModule[]
  initialPrefs: Prefs
}) {
  const [hidden, setHidden] = useState<string[]>(
    initialPrefs.perSpace[spaceId]?.hiddenModules ?? [],
  )
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const router = useRouter()

  function isHidden(module: ViewModule): boolean {
    return hidden.includes(module.id) || hidden.includes(module.pluginId)
  }

  async function toggle(module: ViewModule, shown: boolean) {
    const previous = hidden
    const next = shown
      ? previous.filter((id) => id !== module.id && id !== module.pluginId)
      : [...new Set([...previous, module.id])]
    setHidden(next)
    setStatus('saving')
    try {
      const res = await fetch('/api/prefs', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        // Send only this community's entry: the server shallow-merges per community, so
        // sibling communities and this one's theme setting survive untouched.
        body: JSON.stringify({ perSpace: { [spaceId]: { hiddenModules: next } } }),
      })
      if (!res.ok) {
        setHidden(previous)
        setStatus('error')
        return
      }
      setStatus('saved')
      router.refresh()
    } catch {
      setHidden(previous)
      setStatus('error')
    }
  }

  return (
    <details className="hc-view-settings">
      <summary>我的视图</summary>
      <div className="hc-view-settings-panel">
        {modules.length === 0 ? (
          <p className="hc-hint" style={{ marginTop: 0 }}>这个社区还没有可隐藏的模块。</p>
        ) : (
          <>
            <p className="hc-hint" style={{ marginTop: 0 }}>隐藏不想显示的模块（仅对你自己生效）。</p>
            {modules.map((module) => (
              <label key={module.id} className="hc-checkbox hc-view-option">
                <input
                  type="checkbox"
                  checked={!isHidden(module)}
                  onChange={(event) => void toggle(module, event.target.checked)}
                  disabled={status === 'saving'}
                />
                显示「{module.title}」
              </label>
            ))}
          </>
        )}
        {status === 'saved' ? <p className="hc-hint">已保存。</p> : null}
        {status === 'error' ? <p className="hc-error">保存失败，请稍后再试。</p> : null}
      </div>
    </details>
  )
}
