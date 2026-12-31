'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { SurfaceDialog } from './SurfaceDialog'

type Target = { kind: 'dm' | 'group'; id: string; peer?: string; name?: string }

async function errorText(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { message?: unknown }
    if (typeof data.message === 'string' && data.message) return data.message
  } catch {
    // keep the fallback
  }
  return fallback
}

/**
 * Pick where a message goes, then send it.
 *
 * Text only, on purpose: forwarding images would duplicate every byte on disk, which is
 * the exact failure that once pushed HC's data file to 85MB in six minutes. Multiple
 * targets are allowed because that is how people actually use forward.
 *
 * The target list comes from the server (`GET /api/forward`), so the picker never has
 * to re-implement the join rules to know where the caller may post.
 */
export function ForwardSheet({
  text,
  from,
  onClose,
  exclude,
}: {
  text: string
  from: string
  onClose: () => void
  /** The conversation being forwarded FROM; offering it as a destination reads like a mistake. */
  exclude?: { kind: 'dm' | 'group'; id: string }
}) {
  const [targets, setTargets] = useState<Target[] | null>(null)
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const router = useRouter()

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const params = new URLSearchParams()
        if (exclude?.kind === 'group') params.set('excludeGroup', exclude.id)
        if (exclude?.kind === 'dm') params.set('excludeThread', exclude.id)
        const res = await fetch(`/api/forward${params.size ? `?${params}` : ''}`)
        if (!res.ok) throw new Error('load')
        const data = (await res.json()) as { targets?: Target[] }
        if (!cancelled) setTargets(Array.isArray(data.targets) ? data.targets : [])
      } catch {
        if (!cancelled) setTargets([])
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  function toggle(target: Target) {
    const key = `${target.kind}:${target.id}`
    const next = new Set(chosen)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    setChosen(next)
  }

  async function send() {
    if (busy || chosen.size === 0) return
    setError('')
    setBusy(true)
    try {
      const payload = [...chosen].map((key) => {
        const [kind, id] = key.split(':')
        return { kind, id }
      })
      const res = await fetch('/api/forward', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ body: text, from, targets: payload }),
      })
      if (!res.ok) {
        setError(await errorText(res, '转发失败，请稍后再试'))
        return
      }
      onClose()
      router.refresh()
    } catch {
      setError('网络异常，请稍后再试')
    } finally {
      setBusy(false)
    }
  }

  return (
    <SurfaceDialog open onClose={onClose} label="转发到" title="转发到" size="sm">
      <p className="hc-hint hc-forward-preview">
        【转发自 {from}】{text.slice(0, 60)}
        {text.length > 60 ? '…' : ''}
      </p>
      {targets === null ? <p className="hc-hint">加载中…</p> : null}
      {targets !== null && targets.length === 0 ? (
        <p className="hc-hint">还没有可以转发的地方。</p>
      ) : null}
      <div className="hc-forward-list">
        {(targets ?? []).map((target) => {
          const key = `${target.kind}:${target.id}`
          const on = chosen.has(key)
          return (
            <label key={key} className={on ? 'hc-forward-item hc-forward-item-on' : 'hc-forward-item'}>
              <input type="checkbox" checked={on} onChange={() => toggle(target)} />
              <span>{target.kind === 'group' ? `# ${target.name ?? ''}` : target.name ?? target.peer ?? ''}</span>
            </label>
          )
        })}
      </div>
      {error ? (
        <p className="hc-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="hc-composer-row">
        <button type="button" className="hc-text-button" onClick={onClose}>
          取消
        </button>
        <button type="button" className="hc-button" onClick={send} disabled={busy || chosen.size === 0}>
          {busy ? '转发中…' : `转发（${chosen.size}）`}
        </button>
      </div>
    </SurfaceDialog>
  )
}
