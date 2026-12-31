'use client'

import { Fragment, useEffect, useRef, useState, type FormEvent } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  formatChatDividerTime,
  formatMessageTime,
  isGroupedMessage,
  isSameMinuteGrouped,
  shouldShowTimeDivider,
} from '@/lib/chat-grouping'
import { subscribeConversationUpdate } from '@/lib/inbox-events'
import type { AnonMessageView, AnonThreadDetail } from '@/lib/types'
import { Avatar } from './Avatar'
import { BackLink } from './BackLink'

const MAX_BODY = 2000
const RECALL_WINDOW_MS = 5 * 60 * 1000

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
 * Semi-anonymous DM conversation pane (`/messages/anon/[id]`).
 *
 * Lives strictly separate from real-identity DMs, with fixed-height header & tag sub-bar
 * (zero layout shift across tag reveal / tag request / friend reveal transitions).
 */
export function AnonChat({ initial }: { initial: AnonThreadDetail }) {
  const [thread, setThread] = useState<AnonThreadDetail>(initial)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [actionBusy, setActionBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const listRef = useRef<HTMLDivElement | null>(null)
  const prevCountRef = useRef(initial.messages.length)
  const router = useRouter()

  useEffect(() => {
    setThread(initial)
    prevCountRef.current = initial.messages.length
  }, [initial])

  useEffect(() => {
    const el = listRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [thread.id])

  useEffect(() => {
    const el = listRef.current
    if (!el) return
    if (thread.messages.length > prevCountRef.current) {
      el.scrollTop = el.scrollHeight
    }
    prevCountRef.current = thread.messages.length
  }, [thread.messages.length])

  // Sync live immediately on left-inbox SSE updates, plus a gentle fallback poll.
  useEffect(() => {
    let active = true
    const sync = async () => {
      if (!active || document.visibilityState === 'hidden') return
      try {
        const res = await fetch(`/api/anon-dm/${thread.id}`, { cache: 'no-store' })
        if (!res.ok) return
        const data = (await res.json()) as { thread?: AnonThreadDetail }
        if (active && data.thread) setThread(data.thread)
      } catch {
        // Retry on next tick.
      }
    }
    void sync()
    const unsubInbox = subscribeConversationUpdate(`anon:${thread.id}`, () => void sync())
    const timer = setInterval(() => void sync(), 4000)
    return () => {
      active = false
      unsubInbox()
      clearInterval(timer)
    }
  }, [thread.id])

  async function send(event?: FormEvent) {
    event?.preventDefault()
    const body = draft.trim()
    if (sending || !body) return
    setSending(true)
    setError('')
    try {
      const res = await fetch(`/api/anon-dm/${thread.id}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ body }),
      })
      if (!res.ok) {
        setError(await errorText(res, '发送失败，请稍后再试'))
        return
      }
      const data = (await res.json()) as { message?: AnonMessageView; thread?: AnonThreadDetail }
      setDraft('')
      if (data.message) {
        setThread((prev) => ({
          ...prev,
          ...(data.thread ?? {}),
          messages: [...prev.messages, data.message!],
        }))
      }
      router.refresh()
    } catch {
      setError('网络异常，请稍后再试')
    } finally {
      setSending(false)
    }
  }

  async function runAction(key: string, payload: Record<string, unknown>) {
    if (actionBusy) return
    setActionBusy(key)
    setError('')
    try {
      const res = await fetch(`/api/anon-dm/${thread.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!res.ok) {
        setError(await errorText(res, '操作失败，请稍后再试'))
        return
      }
      const data = (await res.json()) as { thread?: AnonThreadDetail }
      if (data.thread) setThread(data.thread)
      router.refresh()
    } catch {
      setError('网络异常，请稍后再试')
    } finally {
      setActionBusy(null)
    }
  }

  async function removeThread() {
    if (actionBusy) return
    setActionBusy('hide')
    try {
      const res = await fetch(`/api/anon-dm/${thread.id}`, { method: 'DELETE' })
      if (res.ok) {
        router.push('/messages')
        router.refresh()
      }
    } finally {
      setActionBusy(null)
    }
  }

  const revealed = thread.revealedPeer
  const now = Date.now()

  return (
    <section className="hc-dm-pane hc-anon-pane">
      <header className="hc-dm-pane-head hc-anon-head">
        <span className="hc-dm-pane-back">
          <BackLink fallback="/messages" label="消息" />
        </span>

        <div className="hc-anon-head-identity">
          <Avatar
            className="hc-anon-head-avatar"
            name={revealed ? revealed.displayName : '匿'}
            color={revealed ? revealed.avatarColor : thread.peerAlias.color}
            image={revealed ? revealed.avatarImage : null}
            size={30}
          />
          <div className="hc-anon-head-titles">
            <h1 className="hc-dm-title hc-anon-title">
              <span className="hc-anon-title-name">
                {revealed ? revealed.displayName : thread.peerAlias.name}
              </span>
              {revealed ? <span className="hc-anon-badge">已揭面</span> : null}
            </h1>
            <span className="hc-anon-self-alias">我：{thread.selfAlias.name}</span>
          </div>
        </div>

        <div className="hc-anon-head-actions">
          {revealed ? (
            <>
              <Link className="hc-anon-pill-btn" href={`/h/${revealed.homeSlug}`}>
                TA 的家
              </Link>
              {revealed.dmThreadId ? (
                <Link
                  className="hc-anon-pill-btn hc-anon-pill-primary"
                  href={`/messages/${revealed.dmThreadId}`}
                >
                  实名私聊
                </Link>
              ) : null}
            </>
          ) : thread.friendRequestState === 'none' ? (
            <button
              type="button"
              className="hc-anon-pill-btn hc-anon-pill-primary"
              disabled={actionBusy !== null}
              onClick={() => void runAction('friend_request', { action: 'friend_request' })}
            >
              申请私友
            </button>
          ) : thread.friendRequestState === 'sent' ? (
            <span className="hc-anon-pill-btn is-muted">已申请</span>
          ) : (
            <span className="hc-anon-pill-btn is-on">收到申请</span>
          )}
          <button
            type="button"
            className="hc-anon-pill-btn hc-anon-pill-quiet"
            disabled={actionBusy !== null}
            onClick={() => void removeThread()}
            title="从列表里收起"
          >
            移出
          </button>
        </div>
      </header>

      {/* Fixed-height tag sub-bar — strictly locked height for zero layout shift */}
      <div className="hc-anon-tagbar">
        <div className="hc-anon-tagbar-peer">
          <span className="hc-anon-tagbar-label">对方 tag</span>
          {thread.peerTagRevealed ? (
            thread.peerTags && thread.peerTags.length > 0 ? (
              <div className="hc-anon-tagbar-chips">
                {thread.peerTags.map((tag) => (
                  <span key={tag} className="hc-anon-tag-chip">
                    <span aria-hidden="true">#</span>
                    <span>{tag}</span>
                  </span>
                ))}
              </div>
            ) : (
              <span className="hc-anon-tagbar-muted">还没写</span>
            )
          ) : (
            <div className="hc-anon-tagbar-locked">
              <span className="hc-anon-tagbar-muted">未公开</span>
              {thread.selfRequestedPeerTags ? (
                <span className="hc-anon-mini-pill is-muted">已询问</span>
              ) : (
                <button
                  type="button"
                  className="hc-anon-mini-pill"
                  disabled={actionBusy !== null}
                  onClick={() => void runAction('tag_request', { action: 'tag_request' })}
                >
                  想看
                </button>
              )}
            </div>
          )}
        </div>
        {!revealed ? (
          <button
            type="button"
            className={`hc-anon-mini-pill hc-anon-tagbar-self${thread.selfTagRevealed ? ' is-on' : ''}`}
            disabled={actionBusy !== null}
            onClick={() =>
              void runAction('tag_reveal', {
                action: 'tag_reveal',
                revealed: !thread.selfTagRevealed,
              })
            }
          >
            {thread.selfTagRevealed ? '已展示我的 tag' : '展示我的 tag'}
          </button>
        ) : null}
      </div>

      {/* Explicit lightweight invitation cards */}
      {thread.peerRequestedSelfTags || thread.friendRequestState === 'received' ? (
        <div className="hc-anon-requests">
          {thread.peerRequestedSelfTags ? (
            <div className="hc-anon-req-card">
              <span className="hc-anon-req-text">
                对方想看看你的 tag
                {thread.selfTags.length > 0
                  ? `（${thread.selfTags.slice(0, 3).map((t) => `#${t}`).join(' ')}）`
                  : ''}
              </span>
              <div className="hc-anon-req-actions">
                <button
                  type="button"
                  className="hc-anon-mini-pill hc-anon-mini-primary"
                  disabled={actionBusy !== null}
                  onClick={() =>
                    void runAction('tag_accept', { action: 'tag_reveal', revealed: true })
                  }
                >
                  展示我的 tag
                </button>
                <button
                  type="button"
                  className="hc-anon-mini-pill"
                  disabled={actionBusy !== null}
                  onClick={() => void runAction('tag_dismiss', { action: 'tag_dismiss' })}
                >
                  先不展示
                </button>
              </div>
            </div>
          ) : null}

          {thread.friendRequestState === 'received' ? (
            <div className="hc-anon-req-card hc-anon-req-friend">
              <span className="hc-anon-req-text">
                对方想和你亮明身份，加为私友
              </span>
              <div className="hc-anon-req-actions">
                <button
                  type="button"
                  className="hc-anon-mini-pill hc-anon-mini-primary"
                  disabled={actionBusy !== null}
                  onClick={() =>
                    void runAction('friend_accept', { action: 'friend_respond', accept: true })
                  }
                >
                  同意
                </button>
                <button
                  type="button"
                  className="hc-anon-mini-pill"
                  disabled={actionBusy !== null}
                  onClick={() =>
                    void runAction('friend_decline', { action: 'friend_respond', accept: false })
                  }
                >
                  先不亮明
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="hc-chat">
        <div ref={listRef} className="hc-messages">
          {thread.messages.map((message, index) => {
            const prev = index > 0 ? thread.messages[index - 1] : undefined
            const mine = message.from === 'me'
            const grouped = isGroupedMessage(prev, message)
            const hoverTime = isSameMinuteGrouped(prev, message)
            const canRecall =
              mine && !message.recalledAt && now - message.ts <= RECALL_WINDOW_MS

            return (
              <Fragment key={message.id}>
                {shouldShowTimeDivider(prev, message) ? (
                  <div className="hc-chat-time" suppressHydrationWarning>
                    {formatChatDividerTime(message.ts)}
                  </div>
                ) : null}

                {message.recalledAt ? (
                  <div className="hc-message-recalled">
                    {mine ? '你撤回了一条匿名消息' : '对方撤回了一条匿名消息'}
                  </div>
                ) : (
                  <div
                    className={[
                      'hc-message-row',
                      mine ? 'hc-message-row-mine' : '',
                      grouped ? 'hc-message-row-grouped' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                  >
                    <span className="hc-message-avatar-slot">
                      {!grouped ? (
                        <Avatar
                          className="hc-chat-avatar"
                          name={
                            mine
                              ? '我'
                              : revealed
                                ? revealed.displayName
                                : '匿'
                          }
                          color={
                            mine
                              ? thread.selfAlias.color
                              : revealed
                                ? revealed.avatarColor
                                : thread.peerAlias.color
                          }
                          image={!mine && revealed ? revealed.avatarImage : null}
                          size={40}
                          href={!mine && revealed ? `/h/${revealed.homeSlug}` : undefined}
                        />
                      ) : null}
                    </span>
                    <div className="hc-message-body">
                      <div className="hc-message-bubble-wrap">
                        <div className={mine ? 'hc-message hc-message-mine' : 'hc-message'}>
                          <p>{message.body}</p>
                        </div>
                        <time
                          className={hoverTime ? 'hc-message-time hc-message-time-hover' : 'hc-message-time'}
                          dateTime={new Date(message.ts).toISOString()}
                          suppressHydrationWarning
                        >
                          {formatMessageTime(message.ts)}
                        </time>
                        {canRecall ? (
                          <button
                            type="button"
                            className="hc-anon-recall-btn"
                            disabled={actionBusy !== null}
                            onClick={() =>
                              void runAction(`recall:${message.id}`, {
                                action: 'recall',
                                messageId: message.id,
                              })
                            }
                          >
                            撤回
                          </button>
                        ) : null}
                      </div>
                    </div>
                  </div>
                )}
              </Fragment>
            )
          })}
        </div>

        <div className="hc-chat-composer">
          {error ? (
            <p className="hc-error" role="alert" style={{ margin: '0 0 6px' }}>
              {error}
            </p>
          ) : null}
          <form className="hc-chat-composer-row" onSubmit={send}>
            <textarea
              className="hc-input hc-composer-input"
              rows={1}
              maxLength={MAX_BODY}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key === 'Enter' &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing
                ) {
                  event.preventDefault()
                  void send()
                }
              }}
              placeholder={
                revealed
                  ? `回复 ${revealed.displayName}…`
                  : '写点什么…'
              }
            />
            <button
              type="submit"
              className="hc-button hc-new-comm-submit"
              disabled={sending || !draft.trim()}
            >
              {sending ? '发送中…' : '发送'}
            </button>
          </form>
        </div>
      </div>
    </section>
  )
}
