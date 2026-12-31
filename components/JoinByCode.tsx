'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'

/** The API answers `{error, message}`; `message` is the readable text. */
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
 * Compact single-row invite-code join bar at the top of `/communities/new`.
 * Resolves the code to a community slug first so a typo never consumes an invite use.
 */
export function JoinByCode({ initialCode = '' }: { initialCode?: string }) {
  const [code, setCode] = useState(initialCode)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const router = useRouter()

  const ready = code.trim().length > 0

  async function submit(event: FormEvent) {
    event.preventDefault()
    const trimmed = code.trim()
    if (busy || !trimmed) return
    setError('')
    setBusy(true)
    try {
      const res = await fetch('/api/join-lookup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: trimmed }),
      })
      if (!res.ok) {
        setError(await errorText(res, '邀请码无效或已过期'))
        return
      }
      const data = (await res.json()) as { community?: { slug?: unknown } }
      const slug = typeof data.community?.slug === 'string' ? data.community.slug : ''
      if (!slug) {
        setError('邀请码无效或已过期')
        return
      }
      router.push(`/c/${encodeURIComponent(slug)}?invite=${encodeURIComponent(trimmed)}`)
      router.refresh()
    } catch {
      setError('网络异常，请稍后再试')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="hc-card hc-join-bar-card">
      <form className="hc-join-bar" onSubmit={submit}>
        <span className="hc-join-bar-label">加入社区</span>
        <input
          className="hc-input hc-join-bar-input"
          value={code}
          onChange={(event) => {
            setCode(event.target.value)
            if (error) setError('')
          }}
          placeholder="输入社区邀请码直接加入"
          aria-label="社区邀请码"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={64}
        />
        <button
          className="hc-button hc-new-comm-submit"
          type="submit"
          disabled={busy || !ready}
        >
          {busy ? '查找中…' : '查找并加入'}
        </button>
      </form>
      {error ? (
        <p className="hc-error hc-join-bar-error" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  )
}
