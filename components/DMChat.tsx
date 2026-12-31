'use client'

import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react'
import type { DMMessage, MessageRef } from '@/lib/types'
import { ForwardSheet } from './ForwardSheet'
import { MessageMenu, useLongPress } from './MessageActions'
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
import { isThreadMediaUrl } from '@/lib/media-url'
import {
  formatChatDividerTime,
  formatMessageTime,
  isGroupedMessage,
  isSameMinuteGrouped,
  shouldShowTimeDivider,
} from '@/lib/chat-grouping'
import { Avatar } from './Avatar'

const POLL_MS = 3000
const MAX_BODY = 4000

async function loadThread(threadId: string): Promise<DMMessage[] | null> {
  try {
    const res = await fetch(`/api/dm/${threadId}`, { cache: 'no-store' })
    if (!res.ok) return null
    const data = (await res.json()) as { messages?: DMMessage[] }
    return Array.isArray(data.messages) ? data.messages : null
  } catch {
    return null
  }
}

async function errorText(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { message?: unknown }
    if (typeof data.message === 'string' && data.message) return data.message
  } catch {
    // Non-JSON body — keep the fallback.
  }
  return fallback
}

function toQuote(message: DMMessage, authorName: string): MessageRef {
  const text = message.body.replace(/\s+/g, ' ').trim()
  return {
    id: message.id,
    author: authorName,
    excerpt: text ? text.slice(0, 120) : message.media?.length ? '[图片]' : '',
  }
}

export function DMChat({
  threadId,
  initial,
  initialHasMore,
  initialReadAt,
  currentUser,
  selfName,
  selfAvatarColor,
  selfAvatarImage,
  peerName,
  peerUsername,
  peerAvatarColor,
  peerAvatarImage,
}: {
  threadId: string
  initial: DMMessage[]
  /** Whether the server has messages older than this first page. */
  initialHasMore: boolean
  /** Server read mark at render time; the client needs it to know where "new" starts. */
  initialReadAt: number
  currentUser: string
  /** Display names and avatars for both sides — identities, not community styling. */
  selfName: string
  selfAvatarColor: string
  selfAvatarImage: string | null
  peerName: string
  peerUsername: string
  peerAvatarColor: string
  peerAvatarImage: string | null
}) {
  // Identity -> display name. The viewer and the peer are the only people in a DM, so a
  // two-entry map is the whole truth — no per-message user lookups on the client.
  const nameOf = (username: string) =>
    username === currentUser ? selfName : username === peerUsername ? peerName : username
  const profileOf = (username: string) =>
    username === currentUser
      ? { username, name: selfName, avatarColor: selfAvatarColor, avatarImage: selfAvatarImage }
      : username === peerUsername
        ? { username, name: peerName, avatarColor: peerAvatarColor, avatarImage: peerAvatarImage }
        : { username, name: username, avatarColor: '#64748b', avatarImage: null }
  const cacheKey = `dm:${currentUser}:${threadId}`
  // The first render may be a browser-back restore of a stale RSC payload. Start from
  // what this client last showed, then merge the server's first screenful into it.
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
  const [emojiOpen, setEmojiOpen] = useState(false)
  const [hasMore, setHasMore] = useState(initialHasMore)
  const loadingEarlierRef = useRef(false)
  /** Ignore top-scroll fetches during the entry jump; the reader did not scroll there. */
  const earlierReadyAt = useRef(Date.now() + 800)
  const prependHeightRef = useRef<number | null>(null)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  useAutoGrow(inputRef, body)

  const validateMedia = useCallback((url: unknown) => isThreadMediaUrl(url, threadId), [threadId])
  const images = useChatImageUpload({
    uploadUrl: `/api/dm-media/${threadId}`,
    validateUrl: validateMedia,
  })

  // RSC refreshes (a new server payload for this route) arrive as a new `initial`.
  // Merge instead of replacing so pages the reader scrolled back for are kept.
  useEffect(() => {
    setMessages((current) => mergeMessagePages(current, initial))
  }, [initial])

  // Keep the memory cache current so a back/forward restore does not rewind the list.
  useEffect(() => {
    writeChatCache(cacheKey, messages)
  }, [cacheKey, messages])

  // Same visibility-gated polling as the group chat; the thread id in the deps means a
  // route change to another conversation restarts the timer instead of leaking it.
  useEffect(() => {
    let cancelled = false
    let seq = 0

    async function refresh() {
      if (document.visibilityState === 'hidden') return
      const mine = ++seq
      const next = await loadThread(threadId)
      if (!next || cancelled || mine !== seq) return
      // Merge, never replace: keep earlier pages the reader loaded by scrolling up.
      setMessages((current) => mergeMessagePages(current, next))
    }

    // A back/forward restore can hand us a stale cached first screenful. Do not wait
    // POLL_MS before correcting it; one immediate read is the same request the timer
    // would have made.
    void refresh()
    const unsubInbox = subscribeConversationUpdate(`dm:${threadId}`, () => void refresh())
    const timer = window.setInterval(refresh, POLL_MS)
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      cancelled = true
      unsubInbox()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [threadId])


  const markUpTo = useCallback(
    async (messageId: string): Promise<boolean> => {
      try {
        const res = await fetch(`/api/dm/${threadId}`, {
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
    [threadId],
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
   * Fetch the page older than the oldest message on screen. Same scroll compensation as
   * the group chat: prepending raises `scrollHeight`, so `scrollTop` must absorb the
   * delta or the reader's content slides down by one page.
   */
  const loadEarlier = useCallback(async () => {
    if (loadingEarlierRef.current || !hasMore) return
    const oldest = messages[0]
    if (!oldest) return
    loadingEarlierRef.current = true
    try {
      const res = await fetch(
        `/api/dm/${threadId}?before=${encodeURIComponent(oldest.id)}`,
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
  }, [hasMore, listRef, messages, threadId])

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

  useLayoutEffect(() => {
    const list = listRef.current
    const before = prependHeightRef.current
    if (!list || before === null) return
    prependHeightRef.current = null
    const delta = list.scrollHeight - before
    if (delta > 0) list.scrollTop += delta
  }, [listRef, messages])

  /** Insert an emoji at the caret, not at the end. */
  function insertEmoji(emoji: string) {
    const el = inputRef.current
    const start = el?.selectionStart ?? body.length
    const end = el?.selectionEnd ?? body.length
    const next = `${body.slice(0, start)}${emoji}${body.slice(end)}`
    setBody(next)
    requestAnimationFrame(() => {
      if (!el) return
      el.focus()
      const pos = Math.min(start + emoji.length, next.length)
      el.selectionStart = el.selectionEnd = pos
    })
  }

  async function send(event: FormEvent) {
    event.preventDefault()
    if (sending || images.busy || (!body.trim() && images.images.length === 0)) return
    setError('')
    setSending(true)
    try {
      const payload: { body: string; media?: string[]; quote?: MessageRef } = { body }
      if (images.images.length > 0) payload.media = images.images
      if (quoting) payload.quote = toQuote(quoting, nameOf(quoting.from))
      const res = await fetch(`/api/dm/${threadId}`, {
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
      // Sending is a "keep talking here" action: jump to the new tail.
      const next = await loadThread(threadId)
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
      const res = await fetch(`/api/dm/${threadId}`, {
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
        {messages.length === 0 ? <p className="hc-empty-line">还没有消息，打个招呼吧。</p> : null}
        {messages.map((message, index) => {
          const prev = messages[index - 1]
          return (
            <Fragment key={message.id}>
              {shouldShowTimeDivider(prev, message) ? (
                <div className="hc-chat-time" suppressHydrationWarning>
                  {formatChatDividerTime(message.ts)}
                </div>
              ) : null}
              <DMBubble
                message={message}
                mine={message.from === currentUser}
                grouped={isGroupedMessage(prev, message)}
                hoverTime={isSameMinuteGrouped(prev, message)}
                threadId={threadId}
                nameOf={nameOf}
                profileOf={profileOf}
                onOpenMenu={(point) => {
                  if (!message.recalledAt) setMenu({ message, point })
                }}
              />
            </Fragment>
          )
        })}
      </div>
      <div className="hc-chat-composer">
        {quoting ? (
          <div className="hc-quote-bar">
            <span className="hc-quote-bar-text">
              引用 <b>{nameOf(quoting.from)}</b>：{quoting.body.slice(0, 40) || '[图片]'}
              {quoting.body.length > 40 ? '…' : ''}
            </span>
            <button
              type="button"
              className="hc-quote-bar-close"
              aria-label="取消引用"
              onClick={() => setQuoting(null)}
            >
              ×
            </button>
          </div>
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
        {/* Flow item, right above the input row — see ChatRoom for the same placement. */}
        <JumpBar data={jumpsAsData} onJump={follow} />
        {/* Tools sit ABOVE the input row; the emoji card opens upward above all of it. */}
        <ChatTools
          emojiOpen={emojiOpen}
          onEmoji={() => setEmojiOpen((open) => !open)}
          onFiles={(files) => void images.addFiles(files)}
          imagesBusy={images.busy}
          imageCount={images.images.length}
        />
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
            onChange={(event) => setBody(event.target.value)}
            onPaste={images.onPaste}
            onKeyDown={(event) => {
              // Enter sends, Shift+Enter makes a newline. isComposing guards the CJK
              // IME, where Enter confirms a candidate rather than finishing the line.
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                void send(event)
              }
            }}
            placeholder="发消息…（Shift+回车 换行）"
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
          exclude={{ kind: 'dm', id: threadId }}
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

function DMBubble({
  message,
  mine,
  grouped,
  hoverTime,
  threadId,
  nameOf,
  profileOf,
  onOpenMenu,
}: {
  message: DMMessage
  mine: boolean
  grouped: boolean
  hoverTime: boolean
  threadId: string
  nameOf: (username: string) => string
  profileOf: (username: string) => {
    username: string
    name: string
    avatarColor: string
    avatarImage: string | null
  }
  onOpenMenu: (point: { x: number; y: number }) => void
}) {
  const longPress = useLongPress(onOpenMenu)
  if (message.recalledAt) {
    return (
      <div data-message-id={message.id} className="hc-message-recalled">
        {mine ? '你撤回了一条消息' : `${nameOf(message.from)} 撤回了一条消息`}
      </div>
    )
  }
  const images = (message.media ?? []).filter((url) => isThreadMediaUrl(url, threadId))
  const profile = profileOf(message.from)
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
            href={`/h/${profile.username}`}
          />
        ) : null}
      </span>
      <div className="hc-message-body">
        {showNick ? <span className="hc-message-nick">{nameOf(message.from)}</span> : null}
        <div className="hc-message-bubble-wrap">
          <div className={mine ? 'hc-message hc-message-mine' : 'hc-message'} {...longPress}>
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
            {/* Image-only messages have no text; do not render an empty paragraph. */}
            {message.body ? <p>{displayBody(message, nameOf)}</p> : null}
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
