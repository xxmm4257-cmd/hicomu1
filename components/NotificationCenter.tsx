'use client'

import Link from 'next/link'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { EchoEventView } from '@/lib/stay'
import { Avatar } from './Avatar'

type FilterTab = 'all' | 'note' | 'stay'

function EchoGlyph({ kind }: { kind: EchoEventView['kind'] }) {
  if (kind === 'star_echo') {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m12 3 2.6 5.3 5.9.9-4.3 4.2 1 5.9L12 16.5l-5.2 2.8 1-5.9-4.3-4.2 5.9-.9Z" />
      </svg>
    )
  }
  if (kind === 'late_night') {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />
      </svg>
    )
  }
  if (kind === 'revisit') {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20" />
      </svg>
    )
  }
  if (kind === 'deep_stay') {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v5l3 2" />
      </svg>
    )
  }
  // Anonymous note icon
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
      <path d="M14 2v6h6" />
      <path d="M8 13h8" />
      <path d="M8 17h5" />
    </svg>
  )
}

function isStayOrStar(kind: EchoEventView['kind']): boolean {
  return kind === 'deep_stay' || kind === 'revisit' || kind === 'late_night' || kind === 'star_echo'
}

function kindTag(kind: EchoEventView['kind']): string {
  if (kind === 'note') return '纸条'
  if (kind === 'star_echo') return '回音'
  return '久留'
}

/**
 * Quiet "回响" Notification Center:
 * - Silently marks released unread echoes as read on open (no red badge / KPI anxiety).
 * - Optional calm companion duration card when cumulative stay >= 5 minutes.
 * - Paper-styled light event cards for notes, delayed stays, and reserved star echoes.
 */
export function NotificationCenter({
  initialEvents,
  initialCompanionText,
}: {
  initialEvents: EchoEventView[]
  initialCompanionText: string | null
}) {
  const [events, setEvents] = useState<EchoEventView[]>(initialEvents)
  const [companionText, setCompanionText] = useState<string | null>(initialCompanionText)
  const [filter, setFilter] = useState<FilterTab>('all')
  const markedOnceRef = useRef(false)

  // Silently mark all currently visible unread echoes as read upon entering the page.
  useEffect(() => {
    if (markedOnceRef.current) return
    const hasUnread = initialEvents.some((item) => item.readAt === null)
    if (!hasUnread) return
    markedOnceRef.current = true
    const now = Date.now()
    void fetch('/api/notifications/read', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
      keepalive: true,
    })
      .then((res) => {
        if (!res.ok) return
        setEvents((prev) =>
          prev.map((item) => (item.readAt === null ? { ...item, readAt: now } : item)),
        )
      })
      .catch(() => {})
  }, [initialEvents])

  // Gentle periodic refresh while viewing Notification Center.
  useEffect(() => {
    let active = true
    async function refresh() {
      try {
        const res = await fetch('/api/notifications', { cache: 'no-store' })
        if (!res.ok || !active) return
        const data = (await res.json()) as {
          events?: EchoEventView[]
          companionText?: string | null
        }
        if (Array.isArray(data.events) && active) {
          setEvents(data.events)
          if (data.companionText !== undefined) setCompanionText(data.companionText)
        }
      } catch {
        // Ignore transient network errors.
      }
    }
    const timer = window.setInterval(() => void refresh(), 8000)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [])

  const filtered = useMemo(() => {
    if (filter === 'all') return events
    if (filter === 'note') return events.filter((e) => e.kind === 'note')
    return events.filter((e) => isStayOrStar(e.kind))
  }, [events, filter])

  return (
    <div className="hc-notif-wrap hc-echo-wrap">
      {/* Low-frequency companion duration card (shown only when >= 5 min total stay) */}
      {companionText ? (
        <aside className="hc-echo-companion-card" aria-label="陪伴时长">
          <p className="hc-echo-companion-text">{companionText}</p>
        </aside>
      ) : null}

      <div className="hc-notif-toolbar">
        <div className="hc-notif-filters" role="tablist" aria-label="回响筛选">
          <button
            type="button"
            role="tab"
            aria-selected={filter === 'all'}
            className={filter === 'all' ? 'hc-notif-tab is-active' : 'hc-notif-tab'}
            onClick={() => setFilter('all')}
          >
            全部
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={filter === 'note'}
            className={filter === 'note' ? 'hc-notif-tab is-active' : 'hc-notif-tab'}
            onClick={() => setFilter('note')}
          >
            纸条
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={filter === 'stay'}
            className={filter === 'stay' ? 'hc-notif-tab is-active' : 'hc-notif-tab'}
            onClick={() => setFilter('stay')}
          >
            久留
          </button>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="hc-echo-empty">
          <p>暂时很安静，有人停下来时这里会留个记号。</p>
        </div>
      ) : (
        <div className="hc-echo-list">
          {filtered.map((item) => {
            const isNote = item.kind === 'note'
            const cardBody = (
              <>
                <span className="hc-echo-icon-slot">
                  {isNote && !item.isAnonymous && item.actorName ? (
                    <Avatar
                      name={item.actorName}
                      color={item.actorAvatarColor ?? '#5C6F84'}
                      image={item.actorAvatarImage ?? null}
                      size={36}
                    />
                  ) : (
                    <span className="hc-echo-glyph-box">
                      <EchoGlyph kind={item.kind} />
                    </span>
                  )}
                </span>

                <span className="hc-echo-main">
                  {isNote ? (
                    <>
                      <span className="hc-echo-title">
                        {item.isAnonymous ? (
                          <strong>一张未署名的纸条</strong>
                        ) : item.noteSubKind === 'blog_like' ? (
                          <>
                            <strong>{item.actorName}</strong> 赞了《{item.targetTitle}》
                          </>
                        ) : item.noteSubKind === 'blog_comment' ? (
                          <>
                            <strong>{item.actorName}</strong> 评论了《{item.targetTitle}》
                          </>
                        ) : (
                          <>
                            <strong>{item.actorName}</strong> 在《{item.targetTitle}》留了张纸条
                          </>
                        )}
                      </span>
                      {item.excerpt ? (
                        <span className="hc-echo-excerpt">“{item.excerpt}”</span>
                      ) : null}
                    </>
                  ) : (
                    <span className="hc-echo-title">{item.message}</span>
                  )}

                  <span className="hc-echo-meta">
                    <span className="hc-echo-tag">{kindTag(item.kind)}</span>
                    {item.spaceName ? (
                      <>
                        <span>·</span>
                        <span>{item.spaceName}</span>
                      </>
                    ) : null}
                    <span>·</span>
                    <span>{item.fuzzyTime}</span>
                  </span>
                </span>
              </>
            )

            if (isNote && item.targetHref) {
              return (
                <Link key={item.id} href={item.targetHref} className="hc-echo-card is-link">
                  {cardBody}
                </Link>
              )
            }

            return (
              <div key={item.id} className="hc-echo-card">
                {cardBody}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
