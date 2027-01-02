'use client'

import { useState, type FormEvent } from 'react'
import Link from 'next/link'
import type { DailyQuoteView } from '@/lib/explore-daily-quote'
import type { ExploreFlipSlice } from '@/lib/explore-flip'
import type { TempGlowSummary } from '@/lib/temp-channel-shared'
import { DoorstepView } from '@/components/DoorstepView'
import { NewYearCountdown } from '@/components/NewYearCountdown'
import { TempChannelGlowEntry } from '@/components/TempChannelGlowEntry'

const MAX_QUOTE_LEN = 80

function coverStyleForFont(index: number): 'editorial' | 'handwritten' | 'deco' | 'mono' | 'pixel' {
  if (index === 8 || index === 9) return 'pixel'
  if (index === 4) return 'mono'
  if (index === 2 || index === 7) return 'handwritten'
  if (index === 3 || index === 5) return 'deco'
  return 'editorial'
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

const INDEX_LINKS = [
  { label: '全部社区', href: '/explore/communities' },
  { label: '公共插件库', href: '/plugins' },
  { label: '公开文章', href: '/explore/blog' },
  { label: '问答', href: '/explore/qa' },
  { label: '折星星', href: '/explore/stars' },
  { label: '末页留言本', href: '/explore/guestbook' },
] as const

/**
 * Explore main stage:
 * - Single centered visual focused on "随手翻一页 →" (in-place random slice draw from
 *   roamable homes, article drift bottles, public Q&A, and mounted community plugins).
 * - Editable site-wide handwritten "今日一句" on the cover state.
 * - Quiet single-row "慢慢找" text index anchored along the bottom edge.
 */
export function ExploreFlipStage({
  signedIn,
  initialQuote,
  initialGlow,
  wordmarkFontIndex = 0,
  userTags = [],
}: {
  signedIn: boolean
  initialQuote: DailyQuoteView
  initialGlow?: TempGlowSummary
  wordmarkFontIndex?: number
  userTags?: string[]
}) {
  const [quote, setQuote] = useState<DailyQuoteView>(initialQuote)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(initialQuote.text)
  const [savingQuote, setSavingQuote] = useState(false)
  const [quoteError, setQuoteError] = useState('')

  const [slice, setSlice] = useState<ExploreFlipSlice | null>(null)
  const [seenKeys, setSeenKeys] = useState<string[]>([])
  const [flipping, setFlipping] = useState(false)
  const [flipError, setFlipError] = useState('')
  const [emptyPool, setEmptyPool] = useState(false)

  async function saveQuote(event: FormEvent) {
    event.preventDefault()
    const trimmed = draft.trim()
    if (savingQuote || !trimmed) return
    setSavingQuote(true)
    setQuoteError('')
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
        setQuoteError(data?.message || '保存失败，请稍后再试')
        return
      }
      setQuote(data.quote)
      setDraft(data.quote.text)
      setEditing(false)
    } catch {
      setQuoteError('网络异常，请稍后再试')
    } finally {
      setSavingQuote(false)
    }
  }

  async function flipNext() {
    if (flipping) return
    setFlipping(true)
    setFlipError('')
    setEmptyPool(false)
    try {
      const qs = seenKeys.length > 0 ? `?exclude=${encodeURIComponent(seenKeys.join(','))}` : ''
      const res = await fetch(`/api/explore/flip${qs}`, { cache: 'no-store' })
      const data = (await res.json().catch(() => null)) as {
        slice?: ExploreFlipSlice | null
        cycled?: boolean
        message?: string
      } | null
      if (!res.ok) {
        setFlipError(data?.message || '暂时翻不开这一页，请稍后再试')
        return
      }
      if (!data?.slice) {
        setEmptyPool(true)
        setSlice(null)
        return
      }
      setSlice(data.slice)
      setSeenKeys((prev) => (data.cycled ? [data.slice!.key] : [...prev, data.slice!.key]))
    } catch {
      setFlipError('网络异常，请稍后再试')
    } finally {
      setFlipping(false)
    }
  }

  return (
    <div className="hc-flip-shell">
      {/* Quiet top "慢慢找" index bar (desktop single row, mobile 3x2 grid) */}
      <div className="hc-explore-index-bar">
        <nav className="hc-explore-index" aria-label="慢慢找">
          {INDEX_LINKS.map((item, idx) => (
            <span key={item.href} className="hc-explore-index-item">
              {idx > 0 ? (
                <span className="hc-explore-index-dot" aria-hidden="true">
                  ·
                </span>
              ) : null}
              <Link className="hc-explore-index-link" href={item.href}>
                {item.label}
              </Link>
            </span>
          ))}
        </nav>
      </div>

      {/* Centered single main visual */}
      <div className="hc-flip-center">
        {slice && slice.kind === 'home' && slice.doorstep ? (
          <div key={slice.key} className="hc-flip-doorstep-wrap" aria-live="polite">
            <DoorstepView
              initialCard={slice.doorstep}
              mode="roam"
              userTags={userTags}
              onNext={() => void flipNext()}
              nextBusy={flipping}
              nextLabel={flipping ? '翻页中…' : '再翻一页 →'}
              onBackCover={() => {
                setSlice(null)
                setFlipError('')
              }}
            />
            {flipError ? (
              <p className="hc-book-quote-err" role="alert">
                {flipError}
              </p>
            ) : null}
          </div>
        ) : slice ? (
          <article key={slice.key} className="hc-flip-card" aria-live="polite">
            <div className="hc-flip-card-head">
              <span className="hc-flip-kind">{slice.kindLabel}</span>
              <button
                type="button"
                className="hc-flip-back-cover"
                onClick={() => {
                  setSlice(null)
                  setFlipError('')
                }}
              >
                回扉页
              </button>
            </div>

            <h2 className="hc-flip-title">{slice.title}</h2>
            <p className="hc-flip-excerpt">{slice.excerpt}</p>

            {slice.tags && slice.tags.length > 0 ? (
              <div className="hc-flip-tags" aria-label="标签">
                {slice.tags.map((tag) => (
                  <span key={tag} className="hc-flip-tag">
                    {tag}
                  </span>
                ))}
              </div>
            ) : null}

            <p className="hc-flip-meta">{slice.meta}</p>

            {flipError ? (
              <p className="hc-book-quote-err" role="alert">
                {flipError}
              </p>
            ) : null}

            <div className="hc-flip-actions">
              <Link
                className="hc-flip-open-link"
                href={slice.href}
                data-world-kind={slice.kind === 'home' ? 'home' : 'site'}
                data-world-name={slice.kind === 'home' ? slice.title : 'HiComu'}
                data-world-icon={slice.iconUrl ?? ''}
                data-world-color={slice.iconColor ?? ''}
              >
                {slice.ctaLabel}
              </Link>
              <button
                type="button"
                className="hc-book-roam-cta"
                disabled={flipping}
                onClick={() => void flipNext()}
              >
                <span>{flipping ? '翻页中…' : '再翻一页'}</span>
                <span aria-hidden="true">→</span>
              </button>
            </div>
          </article>
        ) : (
          <div
            className="hc-book-titlepage-hero"
            data-cover-style={coverStyleForFont(wordmarkFontIndex)}
          >
            <NewYearCountdown variant="hero" />
            <h1 className="hc-book-wordmark" data-wordmark-font={wordmarkFontIndex}>
              Hicomu
            </h1>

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
                      if (quoteError) setQuoteError('')
                    }}
                    placeholder="写一句留给今天翻书人的话…"
                    aria-label="编辑今日一句"
                    autoFocus
                  />
                  <div className="hc-book-quote-form-actions">
                    <button
                      type="submit"
                      className="hc-book-quote-btn is-primary"
                      disabled={savingQuote || !draft.trim()}
                    >
                      {savingQuote ? '落笔中…' : '保存'}
                    </button>
                    <button
                      type="button"
                      className="hc-book-quote-btn"
                      disabled={savingQuote}
                      onClick={() => {
                        setEditing(false)
                        setDraft(quote.text)
                        setQuoteError('')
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
                            setQuoteError('')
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
                        setQuoteError('')
                        setEditing(true)
                      }}
                    >
                      <PencilIcon />
                      <span>改写</span>
                    </button>
                  ) : null}
                </div>
              )}
              {quoteError ? (
                <p className="hc-book-quote-meta">
                  <span className="hc-book-quote-err" role="alert">
                    {quoteError}
                  </span>
                </p>
              ) : null}
            </div>

            <div className="hc-book-hero-cta-wrap">
              <button
                type="button"
                className="hc-book-roam-cta"
                disabled={flipping}
                onClick={() => void flipNext()}
              >
                <span>{flipping ? '翻页中…' : '随手翻一页'}</span>
                <span aria-hidden="true">→</span>
              </button>
            </div>

            {initialGlow ? (
              <div className="hc-glow-entry-wrap">
                <TempChannelGlowEntry initialGlow={initialGlow} signedIn={signedIn} />
              </div>
            ) : null}

            {flipError ? (
              <p className="hc-book-quote-err" role="alert">
                {flipError}
              </p>
            ) : emptyPool ? (
              <p className="hc-book-quote-meta">
                全站随机池暂时还是空的，可以先去下面慢慢逛，或发一篇文章放进漂流瓶。
              </p>
            ) : null}
          </div>
        )}
      </div>
    </div>
  )
}
