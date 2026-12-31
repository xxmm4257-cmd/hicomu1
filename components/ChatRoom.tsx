'use client'

import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react'
import type { DMMessage, MessageRef } from '@/lib/types'
import { ForwardSheet } from './ForwardSheet'
import { MentionPicker, mentionCandidates, mentionStateAt, type MentionState } from './MentionPicker'
import { MessageMenu, useLongPress, type MessageAction } from './MessageActions'
import { useAutoGrow } from './useAutoGrow'
import { JumpBar, type JumpData } from './JumpBar'
import { ChatTools } from './ChatTools'
import { EmojiPicker } from './EmojiPicker'
import { useChatImageUpload } from './useChatImageUpload'
import { useChatPosition } from './useChatPosition'
import { mergeMessagePages } from '@/lib/chat-position'
import { readChatCache, writeChatCache } from '@/lib/chat-cache'
import { subscribeConversationUpdate } from '@/lib/inbox-events'
import { displayBody } from '@/lib/mentions-display'
import { isCommunityMediaUrl } from '@/lib/media-url'
import {
  formatChatDividerTime,
  formatMessageTime,
  isGroupedMessage,
  isSameMinuteGrouped,
  shouldShowTimeDivider,
} from '@/lib/chat-grouping'
import Link from 'next/link'
import { Avatar } from './Avatar'
import CommunityPluginFrame from './CommunityPluginFrame'

export interface ChatToolPlugin {
  pluginId: string
  label: string
  name: string
  code: string
  libs?: import('@/lib/types').PluginLibId[]
  libSources?: string[]
  embedDomains: string[]
  config: Record<string, unknown>
}

export interface ChatMember {
  username: string
  name: string
  avatarColor: string
  avatarImage: string | null
}

// Modest refresh cadence: fast enough to feel alive, cheap enough for a file-backed store.
const POLL_MS = 3000

/** Same body cap as `lib/chat.ts`; the server remains the authority. */
const MAX_BODY = 4000

async function loadChat(spaceId: string): Promise<DMMessage[] | null> {
  try {
    const res = await fetch(`/api/communities/${spaceId}/chat`, { cache: 'no-store' })
    if (!res.ok) return null
    const data = (await res.json()) as { messages?: DMMessage[] }
    return Array.isArray(data.messages) ? data.messages : null
  } catch {
    return null
  }
}

/** The API answers `{error, message}`; `message` is already user-facing Chinese. */
async function errorText(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { message?: unknown }
    if (typeof data.message === 'string' && data.message) return data.message
  } catch {
    // Non-JSON body (proxy page, dropped connection) — keep the fallback.
  }
  return fallback
}

/** Snapshot a message for quoting. The excerpt is clamped server-side too. */
function toQuote(message: DMMessage, authorName: string): MessageRef {
  const text = message.body.replace(/\s+/g, ' ').trim()
  // An image-only message still needs something readable in the quote bar.
  const excerpt = text ? text.slice(0, 120) : message.media?.length ? '[图片]' : ''
  return { id: message.id, author: authorName, excerpt }
}

export function ChatRoom({
  spaceId,
  communitySlug,
  initial,
  initialHasMore,
  initialReadAt,
  currentUser,
  members,
  chatTools = [],
}: {
  spaceId: string
  communitySlug?: string
  initial: DMMessage[]
  /** Whether the server has older messages than this first page. */
  initialHasMore: boolean
  /** Server read mark at render time; without it the client cannot tell new from old. */
  initialReadAt: number
  currentUser: string
  /**
   * Who can be mentioned — the server enforces the same membership rule. Names are
   * display names: the @ picker shows them, and inserting a mention still writes the
   * @username form the server matches on.
   */
  members: ChatMember[]
  chatTools?: ChatToolPlugin[]
}) {
  const cacheKey = `chat:${currentUser}:${spaceId}`
  /** A back/forward restore reuses the first RSC payload; the cache knows better. */
  const [messages, setMessages] = useState<DMMessage[]>(() =>
    mergeMessagePages(readChatCache(cacheKey), initial),
  )
  const [body, setBody] = useState('')
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const [quoting, setQuoting] = useState<DMMessage | null>(null)
  const [forwarding, setForwarding] = useState<DMMessage | null>(null)
  const [menu, setMenu] = useState<{ message: DMMessage; point: { x: number; y: number } } | null>(null)
  const [dismissed, setDismissed] = useState<Set<string>>(new Set())
  const [mention, setMention] = useState<MentionState | null>(null)
  const [mentionActive, setMentionActive] = useState(0)
  const [emojiOpen, setEmojiOpen] = useState(false)
  const [activeToolId, setActiveToolId] = useState<string | null>(null)
  const [hasMore, setHasMore] = useState(initialHasMore)
  const loadingEarlierRef = useRef(false)
  /** Ignore top-scroll fetches during the entry jump; the reader did not scroll there. */
  const earlierReadyAt = useRef(Date.now() + 800)
  /** scrollHeight right before an earlier page is inserted, for the scrollTop补偿. */
  const prependHeightRef = useRef<number | null>(null)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  useAutoGrow(inputRef, body)

  const validateMedia = useCallback(
    (url: unknown) => isCommunityMediaUrl(url, spaceId),
    [spaceId],
  )
  const images = useChatImageUpload({
    uploadUrl: `/api/communities/${spaceId}/media`,
    validateUrl: validateMedia,
  })

  // You cannot @ yourself — a self-mention notifies nobody and just makes the picker
  // feel broken. The server would still accept it, so filter it here.
  const mentionable = members.filter((member) => member.username !== currentUser)
  const candidates = mention ? mentionCandidates(mentionable, mention.query) : []
  /** Display name for attribution; falls back to the username we were given. */
  const nameOf = useCallback(
    (username: string) => members.find((member) => member.username === username)?.name ?? username,
    [members],
  )
  /** The author's own avatar for message attribution, never the community colour. */
  const profileOf = useCallback(
    (username: string): ChatMember =>
      members.find((member) => member.username === username) ?? {
        username,
        name: username,
        avatarColor: '#64748b',
        avatarImage: null,
      },
    [members],
  )

  /** Re-read the caret and decide whether an @ panel should be open. */
  function syncMention() {
    const el = inputRef.current
    if (!el) return
    const state = mentionStateAt(el.value, el.selectionStart ?? el.value.length)
    setMention(state)
    if (!state) setMentionActive(0)
  }

  /**
   * Replace the half-typed `@query` with the picked person.
   *
   * The picker shows display names, but what lands in the text is the @username form —
   * that is what the server matches mentions against. `@显示名` would look friendlier
   * and never notify anyone.
   */
  function pickMention(person: { username: string; name: string }) {
    const el = inputRef.current
    if (!el || !mention) return
    const caret = el.selectionStart ?? body.length
    const next = `${body.slice(0, mention.at)}@${person.username} ${body.slice(caret)}`
    setBody(next)
    setMention(null)
    requestAnimationFrame(() => {
      el.focus()
      const pos = mention.at + person.username.length + 2
      el.selectionStart = el.selectionEnd = pos
    })
  }

  /** Insert an emoji at the caret, not at the end: people correct mid-sentence. */
  function insertEmoji(emoji: string) {
    const el = inputRef.current
    const start = el?.selectionStart ?? body.length
    const end = el?.selectionEnd ?? body.length
    const next = `${body.slice(0, start)}${emoji}${body.slice(end)}`
    setBody(next)
    setMention(null)
    requestAnimationFrame(() => {
      if (!el) return
      el.focus()
      const pos = Math.min(start + emoji.length, next.length)
      el.selectionStart = el.selectionEnd = pos
    })
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // The @ panel is open: arrows move, Enter picks, Escape closes.
    if (mention && candidates.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setMentionActive((i) => (i + 1) % candidates.length)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setMentionActive((i) => (i - 1 + candidates.length) % candidates.length)
        return
      }
      if (event.key === 'Enter') {
        event.preventDefault()
        pickMention(candidates[mentionActive] ?? candidates[0])
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setMention(null)
        return
      }
    }
    // Otherwise Enter sends, Shift+Enter makes a newline. isComposing guards the CJK
    // IME, where Enter confirms a candidate rather than finishing the line.
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void send(event as unknown as FormEvent)
    }
  }

  // A fresh RSC payload arrives as a new `initial`; merge, never replace.
  useEffect(() => {
    setMessages((current) => mergeMessagePages(current, initial))
  }, [initial])

  // Keep the memory cache current so browser back/forward does not rewind the room.
  useEffect(() => {
    writeChatCache(cacheKey, messages)
  }, [cacheKey, messages])

  useEffect(() => {
    let cancelled = false
    let seq = 0

    async function tick() {
      if (cancelled) return
      const mine = ++seq
      const next = await loadChat(spaceId)
      if (!next || cancelled || mine !== seq) return
      // Merge, never replace: the poll only knows the newest page, and a replace would
      // throw away earlier pages the reader loaded by scrolling up.
      setMessages((current) => mergeMessagePages(current, next))
    }

    // Correct a stale back/forward payload now rather than after the first interval.
    void tick()
    const unsubInbox = subscribeConversationUpdate(`group:${spaceId}`, () => void tick())
    const timer = window.setInterval(tick, POLL_MS)
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void tick()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      cancelled = true
      unsubInbox()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [spaceId])


  const markUpTo = useCallback(
    async (messageId: string): Promise<boolean> => {
      try {
        const res = await fetch(`/api/communities/${spaceId}/chat`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ upTo: messageId }),
          // Survives a page unload: leaving the conversation fires this on the way out.
          keepalive: true,
        })
        return res.ok
      } catch {
        // Offline: the next visit can still position itself.
        return false
      }
    },
    [spaceId],
  )
  const { listRef, jumps, follow, goToBottom, markAllRead } = useChatPosition({
    messages,
    currentUser,
    initialReadAt,
    markUpTo,
  })
  const jumpsAsData: JumpData[] = jumps.map((j) => ({ where: j.where, kind: j.kind, label: j.label, messageId: j.messageId }))

  // Leaving the conversation marks what was on screen as read, so the list outside does
  // not keep showing a badge for messages the user has already been through.
  //
  // Held in a ref because `markAllRead` is recreated whenever a message arrives; an
  // empty-dep effect would capture the FIRST version and mark the wrong (stale) point.
  const markAllReadRef = useRef(markAllRead)
  markAllReadRef.current = markAllRead
  useEffect(() => {
    // `pagehide` fires for real unloads (including the tab being closed), where a
    // component unmount may never get a chance to run.
    const onHide = () => markAllReadRef.current()
    window.addEventListener('pagehide', onHide)
    document.addEventListener('visibilitychange', onHide)
    return () => {
      window.removeEventListener('pagehide', onHide)
      document.removeEventListener('visibilitychange', onHide)
      markAllReadRef.current()
    }
  }, [])

  /**
   * Fetch the page older than the oldest message currently on screen.
   *
   * The scroll compensation is HC's rule: prepending grows `scrollHeight` above the
   * viewport, so without adding the delta to `scrollTop` the content the reader was
   * looking at jumps down by the height of the inserted page.
   */
  const loadEarlier = useCallback(async () => {
    if (loadingEarlierRef.current || !hasMore) return
    const oldest = messages[0]
    if (!oldest) return
    loadingEarlierRef.current = true
    try {
      const res = await fetch(
        `/api/communities/${spaceId}/chat?before=${encodeURIComponent(oldest.id)}`,
      )
      if (!res.ok) return
      const data = (await res.json()) as { messages?: DMMessage[]; hasMore?: unknown }
      const earlier = Array.isArray(data.messages) ? data.messages : []
      if (earlier.length === 0) {
        setHasMore(false)
        return
      }
      const list = listRef.current
      prependHeightRef.current = list ? list.scrollHeight : null
      setMessages((current) => {
        const known = new Set(current.map((message) => message.id))
        const fresh = earlier.filter((message) => !known.has(message.id))
        return fresh.length > 0 ? [...fresh, ...current] : current
      })
      setHasMore(Boolean(data.hasMore))
    } catch {
      // Leave `hasMore` alone: reaching the top again retries.
    } finally {
      loadingEarlierRef.current = false
    }
  }, [spaceId, hasMore, listRef, messages])

  // Reaching the top asks for one earlier page. The request dedupe lives in the ref,
  // because scroll fires far more often than the network can answer.
  useEffect(() => {
    const list = listRef.current
    if (!list) return
    const onScroll = () => {
      if (Date.now() < earlierReadyAt.current) return
      if (list.scrollTop <= 40) void loadEarlier()
    }
    list.addEventListener('scroll', onScroll, { passive: true })
    return () => list.removeEventListener('scroll', onScroll)
  }, [listRef, loadEarlier])

  // Runs after the prepended page is committed, before paint: keep the same content
  // under the reader's eyes instead of letting it slide down.
  useLayoutEffect(() => {
    const list = listRef.current
    const before = prependHeightRef.current
    if (!list || before === null) return
    prependHeightRef.current = null
    const delta = list.scrollHeight - before
    if (delta > 0) list.scrollTop += delta
  }, [listRef, messages])

  async function send(event: FormEvent) {
    event.preventDefault()
    if (sending || images.busy || (!body.trim() && images.images.length === 0)) return
    setError('')
    setSending(true)
    try {
      const payload: { body: string; media?: string[]; quote?: MessageRef } = { body }
      if (images.images.length > 0) payload.media = images.images
      if (quoting) payload.quote = toQuote(quoting, quoting.legacyFrom ?? nameOf(quoting.from))
      const res = await fetch(`/api/communities/${spaceId}/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!res.ok) {
        setError(await errorText(res, '发送失败，请稍后再试'))
        return
      }
      setBody('')
      setQuoting(null)
      images.clear()
      // The composer is a "keep talking here" action: land on the new tail, not where
      // the reader happened to be before sending.
      const next = await loadChat(spaceId)
      if (next) {
        setMessages((current) => mergeMessagePages(current, next))
        goToBottom(next)
      }
    } catch {
      setError('网络异常，请稍后再试')
    } finally {
      setSending(false)
    }
  }

  async function recallMessage(target: DMMessage) {
    setError('')
    try {
      const res = await fetch(`/api/communities/${spaceId}/chat`, {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ messageId: target.id }),
      })
      if (!res.ok) {
        setError(await errorText(res, '撤回失败'))
        return
      }
      const data = (await res.json()) as { message: DMMessage }
      setMessages((current) => current.map((m) => (m.id === data.message.id ? data.message : m)))
    } catch {
      setError('网络错误，无法撤回')
    }
  }

  return (
    <section className="hc-chat">
      <div className="hc-messages" ref={listRef}>
        {messages.length === 0 ? <p className="hc-empty-line">还没有人发言，来说第一句吧。</p> : null}
        {messages.map((message, index) => {
          const prev = messages[index - 1]
          const mine = message.from === currentUser
          const mentionedMe = message.mentions?.includes(currentUser)
          return (
            <Fragment key={message.id}>
              {shouldShowTimeDivider(prev, message) ? (
                <div className="hc-chat-time" suppressHydrationWarning>
                  {formatChatDividerTime(message.ts)}
                </div>
              ) : null}
              <Bubble
                message={message}
                mine={mine}
                mentionedMe={Boolean(mentionedMe)}
                grouped={isGroupedMessage(prev, message)}
                hoverTime={isSameMinuteGrouped(prev, message)}
                spaceId={spaceId}
                onOpenMenu={(point) => {
                  if (!message.recalledAt) setMenu({ message, point })
                }}
                nameOf={nameOf}
                profileOf={profileOf}
                communitySlug={communitySlug}
              />
            </Fragment>
          )
        })}
      </div>
      <div className="hc-chat-composer">
        {quoting ? (
          <div className="hc-quote-bar">
            <span className="hc-quote-bar-text">
              引用 <b>{quoting.legacyFrom ?? nameOf(quoting.from)}</b>：{quoting.body.slice(0, 40) || '[图片]'}
              {quoting.body.length > 40 ? '…' : ''}
            </span>
            <button type="button" className="hc-quote-bar-close" aria-label="取消引用" onClick={() => setQuoting(null)}>
              ×
            </button>
          </div>
        ) : null}
        {mention ? (
          <MentionPicker
            people={candidates}
            active={mentionActive}
            onPick={pickMention}
            onHover={setMentionActive}
          />
        ) : null}
        {images.images.length > 0 ? (
          <div className="hc-chat-media">
            {images.images.map((url) => (
              <span key={url} className="hc-chat-media-item">
                <img src={url} alt="" className="hc-chat-media-thumb" data-hc-lightbox />
                <button
                  type="button"
                  className="hc-chat-media-remove"
                  aria-label="移除图片"
                  onClick={() => images.remove(url)}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        ) : null}
        {images.error ? (
          <p className="hc-error" role="alert">
            {images.error}
          </p>
        ) : null}
        {/* The below chip lives in the composer's flow, directly above the input row.
            The above chip is still absolutely positioned against `.hc-chat`. */}
        <JumpBar data={jumpsAsData} onJump={follow} />
        {/* Tools sit ABOVE the input row: the three icons belong to the composer, not to
            a separate strip under it. The emoji card opens upward above all of it. */}
        {activeToolId
          ? (() => {
              const tool = chatTools.find((t) => t.pluginId === activeToolId)
              if (!tool) return null
              return (
                <div className="hc-card hc-chat-tool-drawer" role="region" aria-label={tool.label}>
                  <div className="hc-shell-dock-head">
                    <strong>{tool.label}</strong>
                    <button
                      type="button"
                      className="hc-text-button"
                      onClick={() => setActiveToolId(null)}
                    >
                      收起 ✕
                    </button>
                  </div>
                  <CommunityPluginFrame
                    html={tool.code}
                    title={tool.name}
                    spaceId={spaceId}
                    spaceKind="community"
                    pluginId={tool.pluginId}
                    mode="widget"
                    defaultHeight={220}
                    libs={tool.libs}
                    libSources={tool.libSources}
                    embedDomains={tool.embedDomains}
                    instanceConfig={tool.config}
                  />
                </div>
              )
            })()
          : null}
        <div className="hc-chat-tools-bar">
          <ChatTools
            emojiOpen={emojiOpen}
            onEmoji={() => {
              setEmojiOpen((open) => !open)
              setMention(null)
            }}
            onFiles={(files) => void images.addFiles(files)}
            imagesBusy={images.busy}
            imageCount={images.images.length}
          />
          {chatTools.length > 0 ? (
            <div className="hc-chat-plugin-pills">
              {chatTools.map((tool) => (
                <button
                  key={tool.pluginId}
                  type="button"
                  className={`hc-layer-tab${activeToolId === tool.pluginId ? ' hc-layer-tab-active' : ''}`}
                  onClick={() =>
                    setActiveToolId((prev) => (prev === tool.pluginId ? null : tool.pluginId))
                  }
                >
                  {tool.label}
                </button>
              ))}
            </div>
          ) : null}
        </div>
        {emojiOpen ? (
          <>
            <div className="hc-emoji-backdrop" onClick={() => setEmojiOpen(false)} aria-hidden="true" />
            <EmojiPicker onPick={insertEmoji} />
          </>
        ) : null}
        <form className="hc-chat-composer-row" onSubmit={send}>
          <textarea
            ref={inputRef}
            className="hc-input hc-composer-input"
            value={body}
            onChange={(event) => {
              setBody(event.target.value)
              // Read the caret on the next frame: React has not written the new value
              // into the DOM yet, so selectionStart would still describe the old text.
              requestAnimationFrame(syncMention)
            }}
            onKeyDown={onKeyDown}
            onClick={syncMention}
            onPaste={images.onPaste}
            onBlur={() => window.setTimeout(() => setMention(null), 120)}
            placeholder="发消息…（@ 可提醒成员）"
            aria-label="消息内容"
            maxLength={MAX_BODY}
            rows={1}
          />
          <button
            className="hc-button"
            type="submit"
            disabled={sending || images.busy || (!body.trim() && images.images.length === 0)}
          >
            {sending ? '发送中…' : images.busy ? '图片处理中…' : '发送'}
          </button>
        </form>
        {error ? (
          <p className="hc-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      {forwarding ? (
        <ForwardSheet
          text={forwarding.body}
          from={forwarding.from}
          exclude={{ kind: 'group', id: spaceId }}
          onClose={() => setForwarding(null)}
        />
      ) : null}
      {menu ? (
        <MessageMenu
          point={menu.point}
          onClose={() => setMenu(null)}
          actions={[
            { label: '引用', onSelect: () => setQuoting(menu.message) },
            // Forwarding carries text only; an image-only message has nothing to send.
            ...(menu.message.body.trim()
              ? [{ label: '转发', onSelect: () => setForwarding(menu.message) }]
              : []),
            ...(menu.message.from === currentUser &&
            !menu.message.recalledAt &&
            Date.now() - menu.message.ts <= 5 * 60 * 1000
              ? [{ label: '撤回', danger: true, onSelect: () => void recallMessage(menu.message) }]
              : []),
          ]}
        />
      ) : null}
    </section>
  )
}

/**
 * One message bubble. Long-press or right-click opens the action menu at the pointer.
 *
 * Kept a separate component so the per-message long-press handlers are not re-created
 * on every keystroke in the composer above.
 */
function Bubble({
  message,
  mine,
  mentionedMe,
  grouped,
  hoverTime,
  spaceId,
  onOpenMenu,
  nameOf,
  profileOf,
  communitySlug,
}: {
  message: DMMessage
  mine: boolean
  mentionedMe: boolean
  grouped: boolean
  hoverTime: boolean
  spaceId: string
  onOpenMenu: (point: { x: number; y: number }) => void
  nameOf: (username: string) => string
  profileOf: (username: string) => ChatMember
  communitySlug?: string
}) {
  const longPress = useLongPress(onOpenMenu)
  const images = (message.media ?? []).filter((url) => isCommunityMediaUrl(url, spaceId))
  // Imported chat keeps the old display name even though storage points at the archive
  // account. It is a label only; avatars use a neutral colour.
  const senderName = message.legacyFrom ?? nameOf(message.from)
  if (message.recalledAt) {
    return (
      <div data-message-id={message.id} className="hc-message-recalled">
        {mine ? '你撤回了一条消息' : `${senderName} 撤回了一条消息`}
      </div>
    )
  }
  const profile = message.legacyFrom
    ? { username: message.from, name: message.legacyFrom, avatarColor: '#94a3b8', avatarImage: null }
    : profileOf(message.from)
  const showAvatar = !grouped
  const showNick = !mine && !grouped
  return (
    <div
      data-message-id={message.id}
      className={[
        'hc-message-row',
        mine ? 'hc-message-row-mine' : '',
        grouped ? 'hc-message-row-grouped' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <span className="hc-message-avatar-slot">
        {showAvatar ? (
          <Avatar
            className="hc-chat-avatar"
            name={profile.name}
            color={profile.avatarColor}
            image={profile.avatarImage}
            size={40}
            href={message.legacyFrom ? undefined : `/h/${profile.username}`}
          />
        ) : null}
      </span>
      <div className="hc-message-body">
        {showNick ? <span className="hc-message-nick">{senderName}</span> : null}
        <div className="hc-message-bubble-wrap">
          <div
            className={['hc-message', mine ? 'hc-message-mine' : '', mentionedMe && !mine ? 'hc-message-mention' : '']
              .filter(Boolean)
              .join(' ')}
            {...longPress}
          >
            {message.quote ? (
              <div className="hc-message-quote">
                <span className="hc-message-quote-author">{nameOf(message.quote.author)}</span>
                <span className="hc-message-quote-text">{message.quote.excerpt}</span>
              </div>
            ) : null}
            {images.length > 0 ? (
              <div className={`hc-message-media hc-message-media-${Math.min(images.length, 9)}`}>
                {images.map((url) => (
                  <button
                    key={url}
                    type="button"
                    className="hc-message-media-link"
                    aria-label="查看大图"
                    data-hc-lightbox
                  >
                    <img
                      src={url}
                      alt="聊天图片"
                      loading="lazy"
                      className="hc-message-media-img"
                      data-hc-lightbox
                    />
                  </button>
                ))}
              </div>
            ) : null}
            {/* React text node only — user text is never interpreted as HTML. An image-only
                message has no body, so do not render an empty paragraph. */}
            {message.body ? <p>{displayBody(message, nameOf)}</p> : null}
            {message.card ? (
              <div className="hc-chat-card">
                <strong className="hc-chat-card-title">{message.card.title}</strong>
                {message.card.summary ? (
                  <p className="hc-chat-card-summary">{message.card.summary}</p>
                ) : null}
                {communitySlug ? (
                  <Link
                    className="hc-text-button"
                    href={`/c/${communitySlug}/p/${encodeURIComponent(message.card.pluginId)}`}
                  >
                    打开插件 →
                  </Link>
                ) : null}
              </div>
            ) : null}
          </div>
          <time
            className={hoverTime ? 'hc-message-time hc-message-time-hover' : 'hc-message-time'}
            dateTime={new Date(message.ts).toISOString()}
            suppressHydrationWarning
          >
            {formatMessageTime(message.ts)}
          </time>
        </div>
      </div>
    </div>
  )
}
