'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import type { ContentView } from '@/lib/types'
import { formatFullTime, formatShortTime } from '@/lib/format-time'
import { isLocalMedia } from './FeedComposer'
import { Avatar } from './Avatar'

/**
 * Author line. The read projection nulls `authorUsername` for anyone who must not learn
 * the author of an anonymous post, so `null` means exactly "匿名" — never an id fallback.
 * An anonymous post is marked as such for everyone: the author sees 「我（匿名）」 so they
 * can tell it apart from their named posts, without their name being shown (spec §6.2).
 */
function authorLabel(item: ContentView): string {
  if (item.anonymous) return item.mine ? '我（匿名）' : '匿名'
  if (item.authorUsername === null) return '匿名'
  // Display name from the kernel projection. The username is an identifier, not a label.
  const name = item.authorName ?? item.authorUsername
  return item.mine ? `${name}（我）` : name
}

function isAnonymousPost(item: ContentView): boolean {
  return item.anonymous || item.authorUsername === null
}

function publishedAt(ts: number): string {
  return formatShortTime(ts)
}

export function FeedList({
  spaceId,
  items,
  canModerate,
}: {
  spaceId: string
  items: ContentView[]
  canModerate: boolean
}) {
  const router = useRouter()
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState('')

  async function hide(contentId: string) {
    if (busyId) return
    setError('')
    setBusyId(contentId)
    try {
      const res = await fetch(`/api/communities/${spaceId}/content/feed/${contentId}`, {
        method: 'DELETE',
      })
      if (!res.ok) {
        setError('操作失败，请稍后再试')
        return
      }
      router.refresh()
    } catch {
      setError('操作失败，请稍后再试')
    } finally {
      setBusyId(null)
    }
  }

  /** Undo a hide. Only moderators are offered this button (the server enforces it). */
  async function restore(contentId: string) {
    if (busyId) return
    setError('')
    setBusyId(contentId)
    try {
      const res = await fetch(`/api/communities/${spaceId}/content/feed/${contentId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'restore' }),
      })
      if (!res.ok) {
        setError(res.status === 403 ? '只有站长/管理员可以恢复' : '操作失败，请稍后再试')
        return
      }
      router.refresh()
    } catch {
      setError('操作失败，请稍后再试')
    } finally {
      setBusyId(null)
    }
  }

  if (items.length === 0) {
    return <p className="hc-empty-line">还没有动态。</p>
  }

  return (
    <div className="hc-feed">
      {error ? <p className="hc-error">{error}</p> : null}
      {items.map((item) => {
        const images = item.media.filter((url) => isLocalMedia(url, spaceId))
        return (
          <article key={item.id} className={item.hiddenAt ? 'hc-post hc-post-hidden' : 'hc-post'}>
            <header className="hc-post-head">
              <span className={isAnonymousPost(item) ? 'hc-post-author hc-post-anon' : 'hc-post-author'}>
                {!isAnonymousPost(item) ? (
                  <Avatar
                    name={item.authorName ?? item.authorUsername ?? '匿名'}
                    color={item.authorColor ?? '#64748b'}
                    image={item.authorImage}
                    size={22}
                    href={item.authorUsername ? `/h/${item.authorUsername}` : undefined}
                  />
                ) : null}
                {authorLabel(item)}
              </span>
              <time
                className="hc-post-time hc-tabular"
                dateTime={new Date(item.createdAt).toISOString()}
                title={formatFullTime(item.createdAt)}
                suppressHydrationWarning
              >
                {publishedAt(item.createdAt)}
              </time>
            </header>
            <p className="hc-post-body">{item.body}</p>
            {images.length > 0 ? (
              <div className="hc-post-media">
                {images.map((url) => (
                  <img key={url} src={url} alt="" className="hc-post-image" loading="lazy" data-hc-lightbox />
                ))}
              </div>
            ) : null}
            <footer className="hc-post-foot">
              {item.visibility === 'public' ? <span className="hc-badge">公开</span> : null}
              {item.hiddenAt ? <span className="hc-badge">已隐藏</span> : null}
              {item.hiddenAt && canModerate ? (
                <button
                  type="button"
                  className="hc-text-button"
                  disabled={busyId === item.id}
                  onClick={() => restore(item.id)}
                >
                  {busyId === item.id ? '恢复中…' : '恢复'}
                </button>
              ) : null}
              {!item.hiddenAt && (item.mine || canModerate) ? (
                <button
                  type="button"
                  className="hc-text-button"
                  disabled={busyId === item.id}
                  onClick={() => hide(item.id)}
                >
                  {item.mine ? '删除' : '隐藏'}
                </button>
              ) : null}
            </footer>
          </article>
        )
      })}
    </div>
  )
}
