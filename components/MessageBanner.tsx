'use client'

import { useEffect, useRef, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import type { Conversation } from '@/lib/inbox'
import { Avatar } from './Avatar'

/** How long a banner lingers before sliding away on its own. */
const VISIBLE_MS = 5000

/**
 * The top banner: when a message arrives from a conversation you are NOT looking at, a
 * card slides down showing who said what; tapping it opens that conversation.
 *
 * Rules settled with the user:
 *   · 消息 page — no banner; that page IS the live list via SSE.
 *   · Inside a conversation — the conversation you are reading never raises a banner;
 *     OTHER conversations do.
 *   · Muted conversations never interrupt.
 *
 * It shares the SSE stream with the messages page, so both update from the SAME snapshot
 * at the SAME moment — no second polling loop with a different view of the world.
 */
export function MessageBanner({
  currentUserId,
  onUnreadChange,
  onCommunitiesSync,
}: {
  currentUserId: string
  onUnreadChange?: (unread: number) => void
  onCommunitiesSync?: (spaceIds: string[]) => void
}) {
  const router = useRouter()
  const pathname = usePathname() || ''
  const [shown, setShown] = useState<Conversation | null>(null)
  // Snapshot of unread counts from the last push, used to detect "just arrived", rather
  // than timestamps: timestamps include my own sends and old unread on first connect.
  const prevUnread = useRef<Map<string, number> | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pathRef = useRef(pathname)
  pathRef.current = pathname
  const onUnreadChangeRef = useRef(onUnreadChange)
  onUnreadChangeRef.current = onUnreadChange
  const onCommunitiesSyncRef = useRef(onCommunitiesSync)
  onCommunitiesSyncRef.current = onCommunitiesSync

  useEffect(() => {
    const source = new EventSource('/api/inbox/stream')

    source.addEventListener('inbox', (event) => {
      try {
        const data = JSON.parse((event as MessageEvent).data) as {
          conversations?: Conversation[]
          unread?: number
        }
        if (typeof data.unread === 'number') onUnreadChangeRef.current?.(data.unread)
        const list = data.conversations ?? []
        onCommunitiesSyncRef.current?.(
          list.filter((c) => c.kind === 'group').map((c) => c.spaceId),
        )
        const snapshot = new Map(list.map((c) => [c.id, c.unread]))

        // First push is the baseline: everything already unread is history, not an arrival.
        if (prevUnread.current === null) {
          prevUnread.current = snapshot
          return
        }

        const path = pathRef.current
        // 消息页不需要横幅 —— SSE 已经把列表更新了，再弹一条只是重复。
        if (path === '/messages' || path.startsWith('/messages/')) {
          prevUnread.current = snapshot
          return
        }
        if (document.visibilityState === 'hidden') {
          prevUnread.current = snapshot
          return
        }

        // Which conversation am I inside right now? Its own messages must not banner.
        const dmThread = path.match(/^\/messages\/([^/]+)/)?.[1] ?? null
        const groupSlug = path.match(/^\/messages\/c\/([^/]+)/)?.[1] ?? null

        let hit: Conversation | null = null
        for (const item of list) {
          const before = prevUnread.current.get(item.id) ?? 0
          if (item.unread <= before) continue
          if (item.muted) continue
          if (dmThread && item.kind === 'dm' && item.threadId === dmThread) continue
          if (path === '/messages/notifications' && item.kind === 'notifications') continue
          if (groupSlug && item.kind === 'group' && item.slug === groupSlug) continue
          if (item.lastFrom === currentUserId) continue
          // Several arrived at once: newest wins.
          if (!hit || item.lastAt > hit.lastAt) hit = item
        }
        prevUnread.current = snapshot
        if (!hit) return

        setShown(hit)
        if (timer.current) clearTimeout(timer.current)
        timer.current = setTimeout(() => setShown(null), VISIBLE_MS)
      } catch {
        // Malformed frame: skip, the next snapshot is authoritative anyway.
      }
    })

    return () => {
      source.close()
      if (timer.current) clearTimeout(timer.current)
    }
  }, [currentUserId])

  if (!shown) return null

  const href =
    shown.kind === 'notifications'
      ? '/messages/notifications'
      : shown.kind === 'dm'
        ? `/messages/${shown.threadId}`
        : shown.kind === 'anon'
          ? `/messages/anon/${shown.anonId}`
          : `/messages/c/${shown.slug}`

  const preview = shown.lastBody.length > 60 ? `${shown.lastBody.slice(0, 60)}…` : shown.lastBody
  // Display name, never the raw username — a username is an identifier, not a label.
  const speaker =
    shown.kind === 'group'
      ? (shown.lastFromName ?? shown.lastFrom)
      : shown.kind === 'dm'
        ? (shown.peerName ?? shown.lastFrom)
        : ''

  // HC's shape: a floating card, not a full-width strip. Main area and the close button
  // are SIBLING buttons — a <button> cannot nest another one (the tap would bubble).
  return (
    <div className="hc-banner" role="status" aria-live="polite">
      <button
        type="button"
        className="hc-banner-main"
        onClick={() => {
          setShown(null)
          router.push(href)
          router.refresh()
        }}
      >
        <Avatar
          className="hc-banner-avatar"
          name={shown.title}
          color={shown.avatarColor}
          image={shown.avatarImage}
        />
        <span className="hc-banner-body">
          <span className="hc-banner-title">
            {shown.kind === 'group'
              ? `# ${shown.title}`
              : shown.kind === 'anon' && !shown.revealed
                ? `匿名信 · ${shown.title}`
                : shown.title}
          </span>
          <span className="hc-banner-preview">
            {shown.kind === 'group' && speaker ? `${speaker}：` : ''}
            {preview}
          </span>
        </span>
      </button>
      <button type="button" className="hc-banner-close" aria-label="忽略这条提醒" onClick={() => setShown(null)}>
        ×
      </button>
    </div>
  )
}
