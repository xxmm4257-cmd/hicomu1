'use client'

import Link from 'next/link'
import { useEffect, useMemo, useState } from 'react'
import type { NotificationView } from '@/lib/notifications'
import { Avatar } from './Avatar'

function relTime(ts: number): string {
  if (!ts) return ''
  const diff = Date.now() - ts
  const minute = 60_000
  const hour = 3_600_000
  const day = 86_400_000
  if (diff < minute) return '刚刚'
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`
  if (diff < 30 * day) return `${Math.floor(diff / day)} 天前`
  return new Date(ts).toLocaleDateString()
}

type FilterKind = 'all' | 'blog_comment' | 'blog_like'

export function NotificationCenter({ initial }: { initial: NotificationView[] }) {
  const [items, setItems] = useState<NotificationView[]>(initial)
  const [filter, setFilter] = useState<FilterKind>('all')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let active = true
    async function refresh() {
      try {
        const res = await fetch('/api/notifications')
        if (!res.ok || !active) return
        const data = (await res.json()) as { notifications?: NotificationView[] }
        if (Array.isArray(data.notifications) && active) {
          setItems(data.notifications)
        }
      } catch {
        // Ignore transient network errors; next poll retries.
      }
    }
    const timer = setInterval(() => void refresh(), 4000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [])

  const unreadCount = useMemo(
    () => items.reduce((sum, item) => (item.readAt === null ? sum + 1 : sum), 0),
    [items],
  )

  const filtered = useMemo(() => {
    if (filter === 'all') return items
    return items.filter((item) => item.kind === filter)
  }, [items, filter])

  function markOneRead(item: NotificationView) {
    if (item.readAt !== null) return
    const now = Date.now()
    setItems((prev) => prev.map((entry) => (entry.id === item.id ? { ...entry, readAt: now } : entry)))
    void fetch('/api/notifications/read', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ids: [item.id] }),
      keepalive: true,
    }).catch(() => {})
  }

  async function markAllRead() {
    if (busy || unreadCount === 0) return
    setBusy(true)
    const now = Date.now()
    const snapshot = items
    setItems((prev) => prev.map((entry) => (entry.readAt === null ? { ...entry, readAt: now } : entry)))
    try {
      const res = await fetch('/api/notifications/read', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      })
      if (!res.ok) setItems(snapshot)
    } catch {
      setItems(snapshot)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="hc-notif-wrap">
      <div className="hc-notif-toolbar">
        <div className="hc-notif-filters" role="tablist" aria-label="通知筛选">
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
            aria-selected={filter === 'blog_comment'}
            className={filter === 'blog_comment' ? 'hc-notif-tab is-active' : 'hc-notif-tab'}
            onClick={() => setFilter('blog_comment')}
          >
            评论
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={filter === 'blog_like'}
            className={filter === 'blog_like' ? 'hc-notif-tab is-active' : 'hc-notif-tab'}
            onClick={() => setFilter('blog_like')}
          >
            点赞
          </button>
        </div>
        {unreadCount > 0 ? (
          <button
            type="button"
            className="hc-text-button hc-notif-read-all"
            disabled={busy}
            onClick={markAllRead}
          >
            全部已读 ({unreadCount})
          </button>
        ) : null}
      </div>

      {filtered.length === 0 ? (
        <div className="hc-empty">
          <p>
            {filter === 'all'
              ? '还没有收到博客评论或点赞通知。'
              : filter === 'blog_comment'
                ? '还没有收到评论通知。'
                : '还没有收到点赞通知。'}
          </p>
        </div>
      ) : (
        <div className="hc-list hc-notif-list">
          {filtered.map((item) => {
            const unread = item.readAt === null
            return (
              <Link
                key={item.id}
                href={item.href}
                className={unread ? 'hc-list-row hc-notif-row is-unread' : 'hc-list-row hc-notif-row'}
                onClick={() => markOneRead(item)}
              >
                <span className="hc-notif-avatar-wrap">
                  <Avatar
                    name={item.actorName}
                    color={item.actorAvatarColor}
                    image={item.actorAvatarImage}
                    size={40}
                  />
                  <span
                    className={
                      item.kind === 'blog_like' ? 'hc-notif-kind is-like' : 'hc-notif-kind is-comment'
                    }
                    aria-hidden="true"
                  >
                    {item.kind === 'blog_like' ? '♥' : '评'}
                  </span>
                </span>
                <span className="hc-list-main hc-notif-main">
                  <span className="hc-notif-title">
                    <strong>{item.actorName}</strong>{' '}
                    {item.kind === 'blog_like' ? '赞了你的文章' : '评论了你的文章'}《{item.postTitle}》
                  </span>
                  {item.kind === 'blog_comment' && item.commentExcerpt ? (
                    <span className="hc-notif-excerpt">“{item.commentExcerpt}”</span>
                  ) : null}
                  <span className="hc-notif-meta">
                    <span>{item.spaceName}</span>
                    <span>·</span>
                    <time dateTime={new Date(item.createdAt).toISOString()} suppressHydrationWarning>
                      {relTime(item.createdAt)}
                    </time>
                  </span>
                </span>
                {unread ? <span className="hc-notif-dot" aria-label="未读" /> : null}
              </Link>
            )
          })}
        </div>
      )}
    </div>
  )
}
