'use client'

import Link from 'next/link'
import { useState } from 'react'
import type { Conversation } from '@/lib/inbox'
import { Avatar } from './Avatar'
import { MessageMenu, useLongPress } from './MessageActions'
import { useInboxStream } from './useInboxStream'

/** "3 分钟前" style, matching how the rest of the app talks about time. */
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

/**
 * The unified message list: DMs and community group chats together, pinned first.
 *
 * State arrives over SSE (see useInboxStream) — badges, previews and timestamps update
 * live, and a conversation read elsewhere clears its badge here without a reload.
 *
 * Long-press (and right-click) opens the per-row menu for pin/mute. Those are personal
 * settings, so they are toggled here rather than hidden in a settings page the user
 * would have to go find.
 */
export function InboxList({
  initial,
  initialUnread,
}: {
  initial: Conversation[]
  initialUnread: number
}) {
  const { conversations, toggleLocal } = useInboxStream(initial, initialUnread)
  const [menu, setMenu] = useState<{ conversation: Conversation; point: { x: number; y: number } } | null>(null)
  const [busy, setBusy] = useState(false)

  async function toggle(id: string, field: 'pinned' | 'muted') {
    if (busy) return
    setBusy(true)
    // Optimistic: move the row now, ask the server afterwards. `router.refresh()` here
    // re-ran the whole inbox read (every group chat file) and made pin/unpin feel like
    // several seconds. The SSE snapshot remains the authority and corrects this state
    // on the next poll.
    toggleLocal(id, field)
    setMenu(null)
    try {
      const res = await fetch('/api/chat-prefs', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id, field }),
      })
      // Revert on a known failure; a network error lands in the catch below.
      if (!res.ok) toggleLocal(id, field)
    } catch {
      toggleLocal(id, field)
    } finally {
      setBusy(false)
    }
  }

  if (conversations.length === 0) {
    return (
      <div className="hc-empty">
        <p>还没有会话。加入一个社区，就能在群聊或私信里和成员交流。</p>
        <p className="hc-auth-actions">
          <Link className="hc-button" href="/explore/communities">
            去发现社区 →
          </Link>
          <Link className="hc-text-button" href="/communities/new">
            创建或加入社区
          </Link>
        </p>
      </div>
    )
  }

  return (
    <div className="hc-list">
      {conversations.map((conversation) => {
        const href =
          conversation.kind === 'notifications'
            ? '/messages/notifications'
            : conversation.kind === 'dm'
              ? `/messages/${conversation.threadId}`
              : `/c/${conversation.slug}/chat`
        const badge = conversation.muted ? 0 : conversation.unread
        const preview =
          conversation.lastBody ||
          (conversation.kind === 'group'
            ? '社区大群'
            : conversation.kind === 'notifications'
              ? '暂无博客互动通知'
              : '还没有消息')
        const author =
          conversation.kind === 'group' && conversation.lastFrom
            ? `${conversation.lastFromName ?? conversation.lastFrom}：`
            : ''
        return (
          <div key={conversation.id} className="hc-inbox-row-wrap">
            <InboxRow
              kind={conversation.kind}
              href={href}
              title={conversation.kind === 'group' ? `# ${conversation.title}` : conversation.title}
              avatarName={conversation.title}
              avatarColor={conversation.avatarColor}
              avatarImage={conversation.avatarImage}
              pinned={conversation.pinned}
              muted={conversation.muted}
              badge={badge}
              author={author}
              preview={preview}
              time={relTime(conversation.lastAt)}
              onOpenMenu={(point) => setMenu({ conversation, point })}
            />
          </div>
        )
      })}
      {menu ? (
        <MessageMenu
          point={menu.point}
          onClose={() => setMenu(null)}
          actions={[
            {
              label: menu.conversation.pinned ? '取消置顶' : '置顶',
              onSelect: () => toggle(menu.conversation.id, 'pinned'),
            },
            {
              label: menu.conversation.muted ? '取消免打扰' : '免打扰',
              onSelect: () => toggle(menu.conversation.id, 'muted'),
            },
          ]}
        />
      ) : null}
    </div>
  )
}

/**
 * One inbox row. Split out so the long-press handlers are not rebuilt on every render of
 * the list, and so the menu opens at the pointer rather than at a fixed offset — the
 * previous version always placed it 44px below the row's top-right corner, which could
 * put it nowhere near what the user pressed.
 */
function NotificationBellAvatar() {
  return (
    <span className="hc-inbox-bell" aria-hidden="true">
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
        <path d="M13.73 21a2 2 0 0 1-3.46 0" />
      </svg>
    </span>
  )
}

function InboxRow({
  kind,
  href,
  title,
  avatarName,
  avatarColor,
  avatarImage,
  pinned,
  muted,
  badge,
  author,
  preview,
  time,
  onOpenMenu,
}: {
  kind: Conversation['kind']
  href: string
  title: string
  avatarName: string
  avatarColor: string
  avatarImage: string | null
  pinned: boolean
  muted: boolean
  badge: number
  author: string
  preview: string
  time: string
  onOpenMenu: (point: { x: number; y: number }) => void
}) {
  const longPress = useLongPress(onOpenMenu)
  return (
    <Link
      className="hc-list-row hc-inbox-row"
      href={href}
      {...longPress}
    >
      {kind === 'notifications' ? (
        <NotificationBellAvatar />
      ) : (
        <Avatar className="hc-inbox-avatar" name={avatarName} color={avatarColor} image={avatarImage} size={44} />
      )}
      <span className="hc-list-main hc-inbox-main">
        <span className="hc-inbox-top">
          <span className="hc-inbox-title">{title}</span>
          <span className="hc-inbox-time">{time}</span>
        </span>
        <span className="hc-inbox-preview">
          {muted ? <span className="hc-inbox-muted">静音</span> : null}
          {author}
          {preview}
        </span>
      </span>
      {badge > 0 ? (
        <span className="hc-badge-dot" aria-label={`${badge} 条未读`}>
          {badge > 99 ? '99+' : badge}
        </span>
      ) : null}
      {/* Pinned marker: a yellow corner triangle, same language as HC. Not an emoji —
          emoji render differently per OS and sit inside the title text. */}
      {pinned ? <span className="hc-inbox-pin" aria-hidden="true" /> : null}
    </Link>
  )
}
