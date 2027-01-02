'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import type { Conversation } from '@/lib/inbox'
import type { TempGlowSummary } from '@/lib/temp-channel-shared'
import { formatShortTime } from '@/lib/format-time'
import { Avatar } from './Avatar'
import { MessageMenu, useLongPress } from './MessageActions'
import { useInboxStream } from './useInboxStream'

function relTime(ts: number): string {
  if (!ts) return ''
  return formatShortTime(ts)
}

/**
 * The unified message list with instant search and a clear separation between
 * system notifications and real conversations (community group chats & DMs).
 */
export function InboxList({
  initial,
  initialUnread,
  onCompose,
}: {
  initial: Conversation[]
  initialUnread: number
  onCompose?: (mode: 'dm' | 'anon') => void
}) {
  const pathname = usePathname() || ''
  const { conversations, toggleLocal } = useInboxStream(initial, initialUnread)
  const [query, setQuery] = useState('')
  const [glow, setGlow] = useState<TempGlowSummary | null>(null)
  const [menu, setMenu] = useState<{ conversation: Conversation; point: { x: number; y: number } } | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    async function loadGlow() {
      if (document.visibilityState !== 'visible') return
      try {
        const res = await fetch('/api/temp-channel/glow', { cache: 'no-store' })
        if (!res.ok || cancelled) return
        const data = (await res.json()) as TempGlowSummary
        if (!cancelled && data && Array.isArray(data.lamps)) setGlow(data)
      } catch {
        // Non-fatal
      }
    }
    void loadGlow()
    const timer = setInterval(() => void loadGlow(), 30_000)
    const onVis = () => {
      if (document.visibilityState === 'visible') void loadGlow()
    }
    document.addEventListener('visibilitychange', onVis)
    return () => {
      cancelled = true
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [])

  async function toggle(id: string, field: 'pinned' | 'muted') {
    if (busy) return
    setBusy(true)
    toggleLocal(id, field)
    setMenu(null)
    try {
      const res = await fetch('/api/chat-prefs', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id, field }),
      })
      if (!res.ok) toggleLocal(id, field)
    } catch {
      toggleLocal(id, field)
    } finally {
      setBusy(false)
    }
  }

  const normalizedQuery = query.trim().toLowerCase()

  const { notifConversation, anonConversations, chatConversations } = useMemo(() => {
    let notif: Extract<Conversation, { kind: 'notifications' }> | null = null
    const anons: Array<Extract<Conversation, { kind: 'anon' }>> = []
    const chats: Array<Extract<Conversation, { kind: 'dm' | 'group' }>> = []
    for (const c of conversations) {
      if (c.kind === 'notifications') {
        notif = c
        continue
      }
      if (c.kind === 'anon') {
        if (normalizedQuery) {
          const tagsStr = (c.peerTags ?? []).join(' ')
          const hay = `${c.title} ${c.lastBody ?? ''} ${tagsStr}`.toLowerCase()
          if (!hay.includes(normalizedQuery)) continue
        }
        anons.push(c)
        continue
      }
      if (normalizedQuery) {
        const sender = c.kind === 'group' ? (c.lastFromName ?? '') : c.peerName
        const hay = `${c.title} ${c.lastBody ?? ''} ${sender}`.toLowerCase()
        if (!hay.includes(normalizedQuery)) continue
      }
      chats.push(c)
    }
    return { notifConversation: notif, anonConversations: anons, chatConversations: chats }
  }, [conversations, normalizedQuery])

  if (conversations.length === 0) {
    return (
      <div className="hc-empty" style={{ padding: '40px 16px' }}>
        <p>还没有聊天记录，进个社区或者寄封匿名信吧。</p>
        <p className="hc-auth-actions">
          <Link className="hc-button" href="/explore/communities">
            逛逛公开社区 →
          </Link>
          <Link className="hc-text-button" href="/communities/new">
            创建或加入社区
          </Link>
        </p>
      </div>
    )
  }

  const showNotif =
    notifConversation &&
    (!normalizedQuery ||
      `通知中心 ${notifConversation.lastBody ?? ''}`.toLowerCase().includes(normalizedQuery))

  return (
    <div className="hc-inbox-wrap">
      <div className="hc-inbox-search">
        <svg
          className="hc-inline-search-icon"
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        <input
          type="search"
          className="hc-inline-search-input"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索聊天…"
          aria-label="搜索聊天"
        />
      </div>

      {showNotif && notifConversation ? (
        <div className="hc-inbox-group">
          <div className="hc-inbox-group-label">系统通知</div>
          <div className="hc-inbox-group-list">
            <div className="hc-inbox-row-wrap">
              <InboxRow
                kind="notifications"
                href="/messages/notifications"
                active={pathname === '/messages/notifications'}
                title={notifConversation.title}
                avatarName={notifConversation.title}
                avatarColor={notifConversation.avatarColor}
                avatarImage={notifConversation.avatarImage}
                pinned={notifConversation.pinned}
                muted={notifConversation.muted}
                badge={notifConversation.muted ? 0 : notifConversation.unread}
                author=""
                preview={notifConversation.lastBody || '暂无互动通知'}
                time={relTime(notifConversation.lastAt)}
                onOpenMenu={(point) => setMenu({ conversation: notifConversation, point })}
              />
            </div>
          </div>
        </div>
      ) : null}

      <div className="hc-inbox-group">
        <div className="hc-inbox-group-head">
          <span className="hc-inbox-group-label">匿名</span>
          {onCompose ? (
            <button
              type="button"
              className="hc-inbox-group-action"
              onClick={() => onCompose('anon')}
            >
              + 寄一封
            </button>
          ) : null}
        </div>
        <div className="hc-inbox-group-list">
          {!normalizedQuery ||
          `暂时频道 匿名群聊 ${(glow?.emberTags ?? []).join(' ')}`.toLowerCase().includes(normalizedQuery) ? (
            <div className="hc-inbox-row-wrap">
              <Link
                href="/messages/channel"
                className={
                  pathname === '/messages/channel'
                    ? 'hc-inbox-item hc-inbox-item-active'
                    : 'hc-inbox-item'
                }
                aria-current={pathname === '/messages/channel' ? 'page' : undefined}
              >
                <span className="hc-inbox-lamp-box" aria-hidden="true">
                  {(glow?.lamps ?? [{ id: 'd0', hue: 212, brightness: 0.45, durationSec: 4.8, delaySec: 0 }])
                    .slice(0, 4)
                    .map((lamp) => (
                      <span
                        key={lamp.id}
                        className="hc-inbox-lamp-dot"
                        style={
                          {
                            '--hc-lamp-hue': String(lamp.hue),
                            '--hc-lamp-alpha': String(lamp.brightness),
                            '--hc-lamp-dur': `${lamp.durationSec}s`,
                            '--hc-lamp-delay': `-${lamp.delaySec}s`,
                          } as CSSProperties
                        }
                      />
                    ))}
                </span>
                <span className="hc-inbox-main">
                  <span className="hc-inbox-top">
                    <span className="hc-inbox-title">暂时频道</span>
                  </span>
                  <span className="hc-inbox-preview">
                    {glow && glow.emberTags.length > 0
                      ? glow.emberTags
                          .slice(0, 2)
                          .map((t) => `#${t}`)
                          .join(' ')
                      : '匿名群聊'}
                  </span>
                </span>
              </Link>
            </div>
          ) : null}

          {anonConversations.map((conversation) => {
            const href = `/messages/anon/${conversation.anonId}`
            const active = pathname === href
            const badge = conversation.muted ? 0 : conversation.unread
            const tagPrefix =
              conversation.peerTags && conversation.peerTags.length > 0
                ? `#${conversation.peerTags[0]} · `
                : ''
            const reqPrefix = conversation.hasPendingRequest ? '[新申请] ' : ''
            const preview = `${reqPrefix}${tagPrefix}${conversation.lastBody || '匿名来信'}`
            return (
              <div key={conversation.id} className="hc-inbox-row-wrap">
                <InboxRow
                  kind="anon"
                  href={href}
                  active={active}
                  title={conversation.title}
                  avatarName={conversation.revealed ? conversation.title : '匿'}
                  avatarColor={conversation.avatarColor}
                  avatarImage={conversation.avatarImage}
                  pinned={conversation.pinned}
                  muted={conversation.muted}
                  badge={badge}
                  author=""
                  preview={preview}
                  time={relTime(conversation.lastAt)}
                  onOpenMenu={(point) => setMenu({ conversation, point })}
                />
              </div>
            )
          })}
        </div>
        {anonConversations.length === 0 && !normalizedQuery && onCompose ? (
          <button
            type="button"
            className="hc-inbox-anon-empty"
            style={{ marginTop: 4 }}
            onClick={() => onCompose('anon')}
          >
            <span>写封匿名信，寄给好友或随机一人</span>
            <span aria-hidden="true">→</span>
          </button>
        ) : null}
      </div>

      <div className="hc-inbox-group">
        <div className="hc-inbox-group-head">
          <span className="hc-inbox-group-label">频道与私信</span>
          {onCompose ? (
            <button
              type="button"
              className="hc-inbox-group-action"
              onClick={() => onCompose('dm')}
            >
              + 私聊
            </button>
          ) : null}
        </div>
        {chatConversations.length === 0 ? (
          <p className="hc-empty-line" style={{ padding: '20px 8px', fontSize: 13 }}>
            {normalizedQuery ? '没有匹配的会话' : '还没有聊天会话'}
          </p>
        ) : (
          <div className="hc-inbox-group-list">
            {chatConversations.map((conversation) => {
              const href =
                conversation.kind === 'dm'
                  ? `/messages/${conversation.threadId}`
                  : `/messages/c/${conversation.slug}`
              const active = pathname === href
              const badge = conversation.muted ? 0 : conversation.unread
              const preview =
                conversation.lastBody ||
                (conversation.kind === 'group' ? '社区大群' : '还没有消息')
              const author =
                conversation.kind === 'group' && conversation.lastFrom
                  ? `${conversation.lastFromName ?? conversation.lastFrom}：`
                  : ''
              return (
                <div key={conversation.id} className="hc-inbox-row-wrap">
                  <InboxRow
                    kind={conversation.kind}
                    href={href}
                    active={active}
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
          </div>
        )}
      </div>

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

function NotificationBellAvatar() {
  return (
    <span className="hc-inbox-bell" aria-hidden="true">
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.85"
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
  active,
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
  active: boolean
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
  const avatarClass =
    kind === 'group' ? 'hc-inbox-avatar hc-inbox-avatar-space' : 'hc-inbox-avatar'

  return (
    <Link
      className={active ? 'hc-inbox-item hc-inbox-item-active' : 'hc-inbox-item'}
      href={href}
      aria-current={active ? 'page' : undefined}
      {...longPress}
    >
      {kind === 'notifications' ? (
        <NotificationBellAvatar />
      ) : (
        <Avatar
          className={avatarClass}
          name={avatarName}
          color={avatarColor}
          image={avatarImage}
          size={40}
        />
      )}
      <span className="hc-inbox-main">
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
        kind === 'notifications' ? (
          <span className="hc-notif-quiet-dot" aria-label="有新的回响" />
        ) : (
          <span className="hc-badge-dot" aria-label={`${badge} 条未读`}>
            {badge > 99 ? '99+' : badge}
          </span>
        )
      ) : null}
      {pinned ? <span className="hc-inbox-pin" aria-hidden="true" /> : null}
    </Link>
  )
}
