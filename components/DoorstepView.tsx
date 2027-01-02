'use client'

import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import type { DoorstepCard } from '@/lib/types'
import { Avatar } from './Avatar'
import { SurfaceDialog } from './SurfaceDialog'

async function errorText(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { message?: unknown }
    if (typeof data.message === 'string' && data.message) return data.message
  } catch {
    // Non-JSON response
  }
  return fallback
}

/**
 * Tactile "家门口" doorstep nameplate card shared by:
 * - `/roam` (interactive random roaming with `下一家 →` and zero-shift in-place transitions)
 * - `/h/[slug]` (when a non-friend visits a `friends`-visibility home)
 *
 * Every vertical band (header, 2-line signature, single-row scrolling tags, action footer)
 * has a locked height so flipping through homes never shifts card boundaries.
 */
export function DoorstepView({
  initialCard,
  mode,
  userTags = [],
  totalPool = 0,
  onNext,
  nextLabel,
  nextBusy = false,
  onBackCover,
}: {
  initialCard: DoorstepCard | null
  mode: 'roam' | 'standalone'
  userTags?: string[]
  totalPool?: number
  /** Optional custom "next" handler (used when embedded inside Explore's 随手翻一页). */
  onNext?: () => void
  nextLabel?: string
  nextBusy?: boolean
  onBackCover?: () => void
}) {
  const [card, setCard] = useState<DoorstepCard | null>(initialCard)
  const [seenSlugs, setSeenSlugs] = useState<string[]>(initialCard ? [initialCard.slug] : [])
  const [loadingNext, setLoadingNext] = useState(false)
  const [cycledNote, setCycledNote] = useState(false)
  const [composeOpen, setComposeOpen] = useState(false)
  const [letterBody, setLetterBody] = useState('')
  const [revealMyTags, setRevealMyTags] = useState(userTags.length > 0)
  const [sending, setSending] = useState(false)
  const [sentThreadId, setSentThreadId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const tagsRef = useRef<HTMLDivElement | null>(null)
  const router = useRouter()

  useEffect(() => {
    setCard(initialCard)
    setSentThreadId(null)
    setError('')
    setComposeOpen(false)
  }, [initialCard])

  useEffect(() => {
    const el = tagsRef.current
    if (!el) return
    el.scrollLeft = 0
  }, [card?.slug])

  async function nextHome() {
    if (loadingNext || mode !== 'roam') return
    setLoadingNext(true)
    setError('')
    setSentThreadId(null)
    try {
      const qs = seenSlugs.length > 0 ? `?exclude=${encodeURIComponent(seenSlugs.join(','))}` : ''
      const res = await fetch(`/api/roam/next${qs}`, { cache: 'no-store' })
      if (!res.ok) {
        setError(await errorText(res, '暂时无法加载下一家'))
        return
      }
      const data = (await res.json()) as {
        card?: DoorstepCard | null
        cycled?: boolean
      }
      if (!data.card) {
        setCard(null)
        return
      }
      setCard(data.card)
      setCycledNote(Boolean(data.cycled))
      setSeenSlugs((prev) => (data.cycled ? [data.card!.slug] : [...prev, data.card!.slug]))
    } catch {
      setError('网络异常，请稍后再试')
    } finally {
      setLoadingNext(false)
    }
  }

  async function sendDoorstepLetter(event: FormEvent) {
    event.preventDefault()
    if (!card || sending || !letterBody.trim()) return
    setSending(true)
    setError('')
    try {
      const res = await fetch('/api/anon-dm', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          mode: 'doorstep',
          targetSlug: card.slug,
          body: letterBody.trim(),
          revealMyTags,
        }),
      })
      if (!res.ok) {
        setError(await errorText(res, '寄出失败，请稍后再试'))
        return
      }
      const data = (await res.json()) as { thread?: { id?: unknown } }
      const id = typeof data.thread?.id === 'string' ? data.thread.id : null
      setLetterBody('')
      setComposeOpen(false)
      setSentThreadId(id)
      router.refresh()
    } catch {
      setError('网络异常，请稍后再试')
    } finally {
      setSending(false)
    }
  }

  if (!card) {
    return (
      <div className="hc-doorstep-stage">
        <article className="hc-card hc-doorstep-card hc-doorstep-empty">
          <h2 className="hc-me-tile-title">眼下还没有可以串门的家</h2>
          <p className="hc-hint">
            去「我的」写句签名或加几个 tag，别人就能逛到你家门口。
          </p>
          <div className="hc-doorstep-empty-actions">
            <Link className="hc-button" href="/me">
              回我的主页 →
            </Link>
            <Link className="hc-text-button" href="/explore">
              返回探索
            </Link>
          </div>
        </article>
      </div>
    )
  }

  const statusLabel =
    card.visibility === 'public'
      ? '公开'
      : card.isFriend
        ? '好友的家'
        : '朋友可见'

  const enterHref = mode === 'roam' ? `/h/${card.slug}?from=roam` : `/h/${card.slug}`

  return (
    <div
      className="hc-doorstep-stage"
      style={{ '--hc-roam-glow': card.themePrimary } as CSSProperties}
    >
      <article className="hc-doorstep-card" aria-busy={loadingNext || nextBusy}>
        <div className="hc-doorstep-glow" aria-hidden="true" />

        <div className="hc-doorstep-head">
          <div className="hc-doorstep-identity">
            <Avatar
              className="hc-doorstep-avatar"
              name={card.displayName}
              color={card.avatarColor}
              image={card.avatarImage}
              size={54}
            />
            <div className="hc-doorstep-names">
              <div className="hc-doorstep-name-row">
                <h2 className="hc-doorstep-name">{card.displayName}</h2>
                <span
                  className={`hc-doorstep-status${card.canEnter ? ' is-open' : ''}`}
                >
                  {statusLabel}
                </span>
              </div>
              <span className="hc-doorstep-plate hc-tabular">
                {card.homeName} · /h/{card.slug}
              </span>
            </div>
          </div>

          {onBackCover ? (
            <button type="button" className="hc-flip-back-cover" onClick={onBackCover}>
              回扉页
            </button>
          ) : mode === 'roam' && totalPool > 1 ? (
            <span className="hc-doorstep-counter hc-tabular">
              {cycledNote ? '新一轮漫游' : `可逛 ${totalPool} 户`}
            </span>
          ) : null}
        </div>

        {/* Fixed 2-line signature slot */}
        <div className="hc-doorstep-intro-slot">
          <p className={`hc-doorstep-intro${card.intro ? '' : ' is-empty'}`}>
            {card.intro || '主人还没写签名。'}
          </p>
        </div>

        {/* Fixed single-row tag slot */}
        <div className="hc-doorstep-tags-slot">
          {card.tags.length > 0 ? (
            <div ref={tagsRef} className="hc-doorstep-tags-row" aria-label="主人个人 tag">
              {card.tags.map((tag) => (
                <span key={tag} className="hc-doorstep-tag">
                  <span aria-hidden="true">#</span>
                  <span>{tag}</span>
                </span>
              ))}
            </div>
          ) : (
            <span className="hc-doorstep-tags-empty">还没挂 tag</span>
          )}
        </div>

        {/* Layer guidance note — fixed single line */}
        <div className="hc-doorstep-layer-line">
          {card.canEnter ? (
            <span>门开着，可以进去坐坐。</span>
          ) : (
            <span>屋里只对朋友开放，可以在门口留封匿名信。</span>
          )}
        </div>

        {/* Fixed-height bottom action bar */}
        <div className="hc-doorstep-foot">
          <div className="hc-doorstep-foot-left">
            {card.canEnter ? (
              <Link
                className="hc-button hc-doorstep-cta"
                href={enterHref}
                data-world-kind="home"
                data-world-name={card.homeName}
                data-world-icon={card.avatarImage ?? ''}
                data-world-color={card.avatarColor}
              >
                进家看看 →
              </Link>
            ) : null}

            {card.canSendAnon ? (
              <button
                type="button"
                className={
                  card.canEnter
                    ? 'hc-doorstep-ghost-btn'
                    : 'hc-button hc-doorstep-cta'
                }
                onClick={() => {
                  setError('')
                  setComposeOpen(true)
                }}
              >
                留封匿名信
              </button>
            ) : !card.canEnter ? (
              <span className="hc-doorstep-closed-note">主人暂不收匿名信</span>
            ) : null}
          </div>

          <div className="hc-doorstep-foot-right">
            {onNext ? (
              <button
                type="button"
                className="hc-doorstep-next-btn"
                disabled={nextBusy}
                onClick={onNext}
              >
                {nextLabel || (nextBusy ? '翻页中…' : '再翻一页 →')}
              </button>
            ) : mode === 'roam' ? (
              <button
                type="button"
                className="hc-doorstep-next-btn"
                disabled={loadingNext}
                onClick={() => void nextHome()}
              >
                {loadingNext ? '走去下一家…' : '下一家 →'}
              </button>
            ) : (
              <Link className="hc-doorstep-next-btn" href="/roam">
                去随机串门 →
              </Link>
            )}
          </div>
        </div>

        {/* Floating status strip — outside flow so card height never shifts */}
        {sentThreadId ? (
          <div className="hc-doorstep-toast" role="status">
            <span>信投进去了</span>
            <Link href={`/messages/anon/${sentThreadId}`}>去看看 →</Link>
          </div>
        ) : error && !composeOpen ? (
          <div className="hc-doorstep-toast is-error" role="alert">
            <span>{error}</span>
          </div>
        ) : null}
      </article>

      <SurfaceDialog
        open={composeOpen}
        onClose={() => setComposeOpen(false)}
        label={`给 ${card.displayName} 留封匿名信`}
        title={`在「${card.homeName}」门口留封匿名信`}
        subtitle="对方只看得到你的代号，和实名私聊分开。"
      >
        <form className="hc-form" onSubmit={sendDoorstepLetter}>
          <textarea
            className="hc-textarea"
            rows={4}
            maxLength={2000}
            value={letterBody}
            onChange={(event) => {
              setLetterBody(event.target.value)
              if (error) setError('')
            }}
            placeholder="路过门口，留句话给主人…"
            autoFocus
          />
          <label className="hc-checkbox hc-anon-tag-check">
            <input
              type="checkbox"
              checked={revealMyTags}
              onChange={(event) => setRevealMyTags(event.target.checked)}
            />
            <span>
              附上我的 tag
              {userTags.length > 0
                ? `（${userTags.slice(0, 3).map((t) => `#${t}`).join(' ')}${userTags.length > 3 ? '…' : ''}）`
                : '（还没填写）'}
            </span>
          </label>
          {error ? (
            <p className="hc-error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="hc-anon-compose-foot">
            <button
              type="submit"
              className="hc-button hc-new-comm-submit"
              disabled={sending || !letterBody.trim()}
            >
              {sending ? '投递中…' : '投入信箱'}
            </button>
          </div>
        </form>
      </SurfaceDialog>
    </div>
  )
}
