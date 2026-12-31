'use client'

import { useState, type FormEvent } from 'react'
import type { StarView } from '@/lib/stars'

const MAX_LEN = 120

function OrigamiStarIcon({ size = 28 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m12 3 2.5 5.2 5.7.8-4.1 4 1 5.7L12 16l-5.1 2.7 1-5.7-4.1-4 5.7-.8Z" />
    </svg>
  )
}

/**
 * "折星星" — Quiet origami star box for genuine encouragement between real people:
 * - Shake out a star written by someone else (never forces you to write back).
 * - Gently suggests folding one back in when you feel like it.
 * - No moderation friction, no leaderboards; silent eraser for your own stars.
 */
export function StarBoxView({
  initialBoxCount,
  initialMyStars,
}: {
  initialBoxCount: number
  initialMyStars: StarView[]
}) {
  const [boxCount, setBoxCount] = useState(initialBoxCount)
  const [myStars, setMyStars] = useState<StarView[]>(initialMyStars)
  const [picked, setPicked] = useState<StarView | null>(null)
  const [seenIds, setSeenIds] = useState<string[]>([])
  const [shaking, setShaking] = useState(false)
  const [folding, setFolding] = useState(false)
  const [foldAnimating, setFoldAnimating] = useState(false)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [erasingId, setErasingId] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  async function shakeOne() {
    if (shaking) return
    setShaking(true)
    setError('')
    setNotice('')
    try {
      const qs =
        seenIds.length > 0
          ? `?mode=shake&exclude=${encodeURIComponent(seenIds.join(','))}`
          : '?mode=shake'
      const res = await fetch(`/api/stars${qs}`, { cache: 'no-store' })
      const data = (await res.json().catch(() => null)) as {
        star?: StarView | null
        boxCount?: number
        cycled?: boolean
        message?: string
      } | null
      if (!res.ok) {
        setError(data?.message || '摇盒子失败，请稍后再试')
        return
      }
      if (typeof data?.boxCount === 'number') setBoxCount(data.boxCount)
      if (!data?.star) {
        setError(
          (data?.boxCount ?? 0) === 0
            ? '盒子里还是空的，来折第一颗星星放进去吧。'
            : '盒子里眼下只有你自己折的星星，等别人放几颗进来吧。',
        )
        return
      }
      setPicked(data.star)
      setSeenIds((prev) => (data.cycled ? [data.star!.id] : [...prev, data.star!.id]))
    } catch {
      setError('网络异常，请稍后再试')
    } finally {
      setShaking(false)
    }
  }

  async function submitStar(event: FormEvent) {
    event.preventDefault()
    const trimmed = draft.trim()
    if (saving || !trimmed) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const res = await fetch('/api/stars', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ body: trimmed }),
      })
      const data = (await res.json().catch(() => null)) as {
        star?: StarView
        boxCount?: number
        message?: string
      } | null
      if (!res.ok || !data?.star) {
        setError(data?.message || '放进盒子失败，请稍后再试')
        return
      }
      setMyStars((prev) => [data.star!, ...prev])
      if (typeof data.boxCount === 'number') setBoxCount(data.boxCount)
      setDraft('')
      setFolding(false)
      setFoldAnimating(true)
      window.setTimeout(() => {
        setFoldAnimating(false)
        setNotice('已经折好放进盒子里了，哪天会被某个人摇出来。')
      }, 2150)
    } catch {
      setError('网络异常，请稍后再试')
    } finally {
      setSaving(false)
    }
  }

  async function eraseOne(id: string) {
    if (erasingId) return
    setErasingId(id)
    setError('')
    try {
      const res = await fetch(`/api/stars?id=${encodeURIComponent(id)}`, { method: 'DELETE' })
      if (!res.ok) {
        setError('擦除失败，请稍后再试')
        return
      }
      setMyStars((prev) => prev.filter((item) => item.id !== id))
      setBoxCount((c) => Math.max(0, c - 1))
      if (picked?.id === id) setPicked(null)
    } catch {
      setError('网络异常，请稍后再试')
    } finally {
      setErasingId(null)
    }
  }

  return (
    <div className="hc-star-stage">
      <div className="hc-star-hero">
        <div className={`hc-star-emblem${shaking ? ' is-shaking' : ''}${foldAnimating ? ' is-receiving' : ''}`}>
          <OrigamiStarIcon size={28} />
        </div>
        <h1 className="hc-star-title">折星星</h1>
        <p className="hc-star-sub">
          把一句给陌生人的话折进盒子里，也可以随时摇出一颗。
        </p>

        {foldAnimating ? (
          <div className="hc-star-fold-stage" role="status" aria-live="polite">
            <div className="hc-origami-scene" aria-hidden="true">
              {/* Phase 1: Two-panel paper strip folding along diagonal crease */}
              <div className="hc-origami-strip">
                <span className="hc-origami-flap hc-origami-flap-l" />
                <span className="hc-origami-flap hc-origami-flap-c" />
                <span className="hc-origami-flap hc-origami-flap-r" />
              </div>

              {/* Phase 2: Pentagon -> pinched 5-facet origami star with real crease lines */}
              <svg
                className="hc-origami-star-svg"
                viewBox="0 0 120 120"
                width="84"
                height="84"
                fill="none"
              >
                {/* Base pentagon that shrinks as star tips pinch out */}
                <polygon
                  className="hc-origami-pentagon"
                  points="60,24 94,49 81,89 39,89 26,49"
                />
                {/* 5 alternating shaded origami facets */}
                <g className="hc-origami-facets">
                  <polygon className="hc-origami-facet-light" points="60,12 72,44 60,60" />
                  <polygon className="hc-origami-facet-shade" points="60,12 60,60 48,44" />

                  <polygon className="hc-origami-facet-light" points="106,45 79,66 60,60" />
                  <polygon className="hc-origami-facet-shade" points="106,45 60,60 72,44" />

                  <polygon className="hc-origami-facet-light" points="88,99 60,79 60,60" />
                  <polygon className="hc-origami-facet-shade" points="88,99 60,60 79,66" />

                  <polygon className="hc-origami-facet-light" points="32,99 41,66 60,60" />
                  <polygon className="hc-origami-facet-shade" points="32,99 60,60 60,79" />

                  <polygon className="hc-origami-facet-light" points="14,45 48,44 60,60" />
                  <polygon className="hc-origami-facet-shade" points="14,45 60,60 41,66" />
                </g>
                {/* Outer star silhouette & mountain crease lines */}
                <polygon
                  className="hc-origami-outline"
                  points="60,12 72,44 106,45 79,66 88,99 60,79 32,99 41,66 14,45 48,44"
                />
                <g className="hc-origami-creases">
                  <line x1="60" y1="60" x2="60" y2="12" />
                  <line x1="60" y1="60" x2="106" y2="45" />
                  <line x1="60" y1="60" x2="88" y2="99" />
                  <line x1="60" y1="60" x2="32" y2="99" />
                  <line x1="60" y1="60" x2="14" y2="45" />
                </g>
              </svg>

              <span className="hc-star-fold-ring" />
            </div>
            <p className="hc-star-fold-caption">正在把纸条折成一颗星星…</p>
          </div>
        ) : null}

        {picked && !foldAnimating ? (
          <article key={picked.id} className="hc-star-card" aria-live="polite">
            <p className="hc-star-card-body hc-hand-wenkai">{picked.body}</p>
            <div className="hc-star-card-foot">
              <span className="hc-star-card-note">
                来自站内某位折星星的人 · 盒子里眼下共有 {boxCount} 颗
              </span>
              {picked.canErase ? (
                <button
                  type="button"
                  className="hc-book-erase-btn"
                  disabled={erasingId === picked.id}
                  onClick={() => void eraseOne(picked.id)}
                >
                  {erasingId === picked.id ? '擦除中…' : '擦除'}
                </button>
              ) : null}
            </div>
          </article>
        ) : null}

        {picked && !folding && !foldAnimating ? (
          <p className="hc-star-nudge">
            如果此刻心里也有句话，可以顺手折一颗放回去。
          </p>
        ) : null}

        {foldAnimating ? null : folding ? (
          <form className="hc-star-form" onSubmit={submitStar}>
            <textarea
              className="hc-star-input hc-hand-wenkai"
              rows={3}
              maxLength={MAX_LEN}
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value)
                if (error) setError('')
              }}
              placeholder="写一句想给某个陌生人的话，不用署名…"
              aria-label="折一颗星星"
              autoFocus
            />
            <div className="hc-star-form-foot">
              <span className="hc-star-count hc-tabular">
                {[...draft].length} / {MAX_LEN}
              </span>
              <div className="hc-star-form-actions">
                <button
                  type="button"
                  className="hc-star-btn-secondary"
                  disabled={saving}
                  onClick={() => {
                    setFolding(false)
                    setError('')
                  }}
                >
                  算了
                </button>
                <button
                  type="submit"
                  className="hc-book-roam-cta"
                  disabled={saving || !draft.trim()}
                >
                  {saving ? '折纸中…' : '折好放进去'}
                </button>
              </div>
            </div>
          </form>
        ) : (
          <div className="hc-star-actions">
            <button
              type="button"
              className="hc-book-roam-cta"
              disabled={shaking}
              onClick={() => void shakeOne()}
            >
              <span>{shaking ? '摇晃中…' : picked ? '再摇一颗' : '摇一颗星星'}</span>
              <span aria-hidden="true">→</span>
            </button>
            <button
              type="button"
              className="hc-star-btn-secondary"
              onClick={() => {
                setFolding(true)
                setError('')
                setNotice('')
              }}
            >
              {picked ? '顺手折一颗' : '折一颗放进去'}
            </button>
          </div>
        )}

        {notice ? <p className="hc-star-notice">{notice}</p> : null}
        {error ? (
          <p className="hc-book-quote-err" role="alert">
            {error}
          </p>
        ) : null}
      </div>

      {myStars.length > 0 ? (
        <section className="hc-star-mine" aria-label="我折过的星星">
          <h2 className="hc-star-mine-title">我折过的星星</h2>
          <ul className="hc-star-mine-list">
            {myStars.map((star) => (
              <li key={star.id} className="hc-star-mine-row">
                <span className="hc-star-mine-body hc-hand-wenkai">{star.body}</span>
                <button
                  type="button"
                  className="hc-book-erase-btn"
                  disabled={erasingId === star.id}
                  onClick={() => void eraseOne(star.id)}
                >
                  {erasingId === star.id ? '…' : '擦除'}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  )
}
