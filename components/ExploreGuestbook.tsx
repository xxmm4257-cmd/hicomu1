'use client'

import { useState, type FormEvent } from 'react'
import Link from 'next/link'
import type { GuestbookEntryView, HandFontKey } from '@/lib/explore-guestbook'

const MAX_LEN = 120

const FONT_OPTIONS: Array<{ key: 'random' | HandFontKey; label: string }> = [
  { key: 'random', label: '随机笔迹' },
  { key: 'wenkai', label: '文楷' },
  { key: 'brush', label: '行草' },
  { key: 'casual', label: '随笔' },
]

function shortMonthDay(ts: number): string {
  const d = new Date(ts)
  return `${d.getMonth() + 1}月${d.getDate()}日`
}

/**
 * Explore colophon / 末页: purely one-way anonymous handwritten guestbook.
 * No avatars, no likes, no threaded replies — just short handwritten traces
 * left by readers who reached the last page, with an "擦除" eraser for authors & admins.
 */
export function ExploreGuestbook({
  initialEntries,
  signedIn,
}: {
  initialEntries: GuestbookEntryView[]
  signedIn: boolean
}) {
  const [entries, setEntries] = useState<GuestbookEntryView[]>(initialEntries)
  const [body, setBody] = useState('')
  const [font, setFont] = useState<'random' | HandFontKey>('random')
  const [busy, setBusy] = useState(false)
  const [erasingId, setErasingId] = useState<string | null>(null)
  const [error, setError] = useState('')

  async function submit(event: FormEvent) {
    event.preventDefault()
    const trimmed = body.trim()
    if (busy || !trimmed) return
    setBusy(true)
    setError('')
    try {
      const res = await fetch('/api/explore/guestbook', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ body: trimmed, font }),
      })
      const data = (await res.json().catch(() => null)) as {
        entry?: GuestbookEntryView
        message?: string
      } | null
      if (!res.ok || !data?.entry) {
        setError(data?.message || '落笔失败，请稍后再试')
        return
      }
      setEntries((prev) => [data.entry!, ...prev].slice(0, 20))
      setBody('')
    } catch {
      setError('网络异常，请稍后再试')
    } finally {
      setBusy(false)
    }
  }

  async function erase(id: string) {
    if (erasingId) return
    setErasingId(id)
    setError('')
    try {
      const res = await fetch(`/api/explore/guestbook?id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
      })
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { message?: string } | null
        setError(data?.message || '擦除失败')
        return
      }
      setEntries((prev) => prev.filter((item) => item.id !== id))
    } catch {
      setError('网络异常，请稍后再试')
    } finally {
      setErasingId(null)
    }
  }

  return (
    <section id="explore-guestbook" className="hc-book-section hc-book-guestbook">
      <header className="hc-book-section-head">
        <div>
          <h2 className="hc-book-section-title">末页留言本</h2>
          <p className="hc-book-section-sub">无署名、无回复，只留一笔给下一位翻到这里的人</p>
        </div>
        <span className="hc-book-section-note hc-tabular">保留最近 20 条</span>
      </header>

      {signedIn ? (
        <form className="hc-book-gb-form" onSubmit={submit}>
          <textarea
            className={`hc-book-gb-input hc-hand-${font === 'random' ? 'wenkai' : font}`}
            rows={2}
            maxLength={MAX_LEN}
            value={body}
            onChange={(event) => {
              setBody(event.target.value)
              if (error) setError('')
            }}
            placeholder="写一句留在书页末尾的话…"
            aria-label="写下匿名留言"
          />
          <div className="hc-book-gb-foot">
            <div className="hc-book-gb-fonts" role="radiogroup" aria-label="选择手写字体">
              {FONT_OPTIONS.map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  role="radio"
                  aria-checked={font === opt.key}
                  className={`hc-book-gb-font-btn${font === opt.key ? ' is-selected' : ''}`}
                  onClick={() => setFont(opt.key)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <div className="hc-book-gb-submit-wrap">
              <span className="hc-book-gb-count hc-tabular">
                {[...body].length} / {MAX_LEN}
              </span>
              <button
                type="submit"
                className="hc-book-gb-submit"
                disabled={busy || !body.trim()}
              >
                {busy ? '落笔中…' : '落笔'}
              </button>
            </div>
          </div>
          {error ? (
            <p className="hc-book-quote-err" role="alert">
              {error}
            </p>
          ) : null}
        </form>
      ) : (
        <p className="hc-book-gb-guest">
          <Link className="hc-book-inline-link" href="/login">
            登录
          </Link>
          后也可以在这里留下一笔。
        </p>
      )}

      {entries.length === 0 ? (
        <p className="hc-book-gb-empty">这一页还空着，等第一笔落下。</p>
      ) : (
        <ul className="hc-book-gb-list">
          {entries.map((entry) => (
            <li key={entry.id} className="hc-book-gb-item">
              <p className={`hc-book-gb-body hc-hand-${entry.font}`}>{entry.body}</p>
              <div className="hc-book-gb-meta">
                <span suppressHydrationWarning>
                  第 {entry.seq} 位翻到这里的读者 · {shortMonthDay(entry.createdAt)}
                </span>
                {entry.canErase ? (
                  <button
                    type="button"
                    className="hc-book-erase-btn"
                    disabled={erasingId === entry.id}
                    onClick={() => void erase(entry.id)}
                  >
                    {erasingId === entry.id ? '擦除中…' : '擦除'}
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
