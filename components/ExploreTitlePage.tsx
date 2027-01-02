'use client'

import { useEffect, useState, type FormEvent } from 'react'
import Link from 'next/link'
import type { DailyQuoteView } from '@/lib/explore-daily-quote'

const MAX_QUOTE_LEN = 80

function greetingForHour(hour: number): string {
  if (hour < 6) return '夜深了'
  if (hour < 11) return '早安'
  if (hour < 14) return '午安'
  if (hour < 18) return '下午好'
  if (hour < 23) return '晚上好'
  return '夜安'
}

function formatHourMinute(ts: number): string {
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

function PencilIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  )
}

export interface SlipBookmark {
  label: string
  sub: string
  href: string
  external?: boolean
  download?: boolean
}

/**
 * Explore "扉页" (Title Page):
 * - Quiet greeting + admin layout link
 * - Editable handwritten "今日一句" (anyone logged in can edit inline, rate-limited)
 * - 3 slim horizontal slip bookmarks tucked along the bottom of the title page
 */
export function ExploreTitlePage({
  viewerName,
  signedIn,
  isSiteAdmin,
  showRoam = false,
  initialQuote,
  slips,
}: {
  viewerName: string | null
  signedIn: boolean
  isSiteAdmin: boolean
  showRoam?: boolean
  initialQuote: DailyQuoteView
  slips: SlipBookmark[]
}) {
  const [greeting, setGreeting] = useState('你好')
  const [quote, setQuote] = useState<DailyQuoteView>(initialQuote)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(initialQuote.text)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    setGreeting(greetingForHour(new Date().getHours()))
  }, [])

  async function saveQuote(event: FormEvent) {
    event.preventDefault()
    const trimmed = draft.trim()
    if (saving || !trimmed) return
    setSaving(true)
    setError('')
    try {
      const res = await fetch('/api/explore/daily-quote', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: trimmed }),
      })
      const data = (await res.json().catch(() => null)) as {
        quote?: DailyQuoteView
        message?: string
      } | null
      if (!res.ok || !data?.quote) {
        setError(data?.message || '保存失败，请稍后再试')
        return
      }
      setQuote(data.quote)
      setDraft(data.quote.text)
      setEditing(false)
    } catch {
      setError('网络异常，请稍后再试')
    } finally {
      setSaving(false)
    }
  }

  return (
    <header id="explore-title-page" className="hc-book-titlepage">
      <div className="hc-book-titlepage-top">
        <p className="hc-book-greeting" suppressHydrationWarning>
          {viewerName ? `${greeting}，${viewerName}` : '翻开这一页'}
        </p>
        <div className="hc-book-titlepage-tools">
          {!signedIn ? (
            <span className="hc-book-guest-note">
              游客浏览 ·{' '}
              <Link className="hc-book-inline-link" href="/login">
                登录
              </Link>
              {' / '}
              <Link className="hc-book-inline-link" href="/register">
                注册
              </Link>
            </span>
          ) : null}
          {isSiteAdmin ? (
            <Link className="hc-book-admin-link" href="/explore/settings/layout">
              编排此页
            </Link>
          ) : null}
        </div>
      </div>

      {/* Vertically centered Title Page hero: Wordmark + Editable Quote + Primary Inverted CTA */}
      <div className="hc-book-titlepage-hero">
        <h1 className="hc-book-wordmark">Hicomu</h1>

        <div className="hc-book-quote-wrap">
          {editing ? (
            <form className="hc-book-quote-form" onSubmit={saveQuote}>
              <input
                type="text"
                className="hc-book-quote-input"
                value={draft}
                maxLength={MAX_QUOTE_LEN}
                onChange={(event) => {
                  setDraft(event.target.value)
                  if (error) setError('')
                }}
                placeholder="写一句留给今天翻书人的话…"
                aria-label="编辑今日一句"
                autoFocus
              />
              <div className="hc-book-quote-form-actions">
                <button
                  type="submit"
                  className="hc-book-quote-btn is-primary"
                  disabled={saving || !draft.trim()}
                >
                  {saving ? '落笔中…' : '保存'}
                </button>
                <button
                  type="button"
                  className="hc-book-quote-btn"
                  disabled={saving}
                  onClick={() => {
                    setEditing(false)
                    setDraft(quote.text)
                    setError('')
                  }}
                >
                  取消
                </button>
              </div>
            </form>
          ) : (
            <div className="hc-book-quote-display">
              <blockquote
                className={`hc-book-quote-text${signedIn ? ' is-editable' : ''}`}
                onClick={
                  signedIn
                    ? () => {
                        setDraft(quote.text)
                        setError('')
                        setEditing(true)
                      }
                    : undefined
                }
                title={signedIn ? '点击改写扉页语录' : undefined}
              >
                {quote.text}
              </blockquote>
              {signedIn ? (
                <button
                  type="button"
                  className="hc-book-quote-edit-btn"
                  title="改写扉页语录"
                  aria-label="改写扉页语录"
                  onClick={() => {
                    setDraft(quote.text)
                    setError('')
                    setEditing(true)
                  }}
                >
                  <PencilIcon />
                  <span>改写</span>
                </button>
              ) : null}
            </div>
          )}
          {error ? (
            <p className="hc-book-quote-meta">
              <span className="hc-book-quote-err" role="alert">
                {error}
              </span>
            </p>
          ) : null}
        </div>

        {showRoam ? (
          <div className="hc-book-hero-cta-wrap">
            <Link className="hc-book-roam-cta" href="/roam">
              <span>随手翻一页</span>
              <span aria-hidden="true">→</span>
            </Link>
          </div>
        ) : null}
      </div>

      {/* Subdued minimalist bottom row of 3 quick links */}
      {slips.length > 0 ? (
        <nav className="hc-book-slips-row" aria-label="快捷入口">
          {slips.map((slip) =>
            slip.external || slip.download ? (
              <a
                key={slip.href + slip.label}
                href={slip.href}
                className="hc-book-slip-lite"
                target={slip.external ? '_blank' : undefined}
                rel={slip.external ? 'noopener noreferrer' : undefined}
                download={slip.download || undefined}
              >
                <span>{slip.label}</span>
                <span className="hc-book-slip-lite-arrow" aria-hidden="true">
                  {slip.download ? '↓' : '↗'}
                </span>
              </a>
            ) : (
              <Link key={slip.href + slip.label} href={slip.href} className="hc-book-slip-lite">
                <span>{slip.label}</span>
                <span className="hc-book-slip-lite-arrow" aria-hidden="true">
                  →
                </span>
              </Link>
            ),
          )}
        </nav>
      ) : null}
    </header>
  )
}
