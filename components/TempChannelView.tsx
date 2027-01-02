'use client'

import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
} from 'react'
import Link from 'next/link'
import {
  TEMP_MSG_MAX_LEN,
  type TempChannelSnapshot,
  type TempGlowLamp,
  type TempGlowSummary,
  type TempMessageView,
  type TempParticipantView,
} from '@/lib/temp-channel-shared'
import { normalizeUserTag, USER_TAG_MAX_LEN, USER_TAGS_MAX } from '@/lib/user-tags'
import { formatChatDividerTime, formatMessageTime } from '@/lib/chat-grouping'
import { Avatar } from './Avatar'
import { BackLink } from './BackLink'
import { SurfaceDialog } from './SurfaceDialog'

interface LetterTarget {
  ephemeralId: string
  alias: string
  tags: string[]
}

async function errorText(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { message?: unknown }
    if (typeof data.message === 'string' && data.message) return data.message
  } catch {
    // Non-JSON response
  }
  return fallback
}

function lampColor(hue: number): string {
  return `hsl(${hue} 44% 48%)`
}

function isGroupedTempMsg(prev: TempMessageView | undefined, cur: TempMessageView): boolean {
  if (!prev) return false
  if (prev.ephemeralId !== cur.ephemeralId) return false
  return cur.createdAt - prev.createdAt < 2 * 60 * 1000
}

function shouldShowDivider(prev: TempMessageView | undefined, cur: TempMessageView): boolean {
  if (!prev) return true
  return cur.createdAt - prev.createdAt >= 5 * 60 * 1000
}

/** Single-row horizontal strip with smooth edge fade when tags overflow. */
function FadeScrollRow({
  className,
  depsKey,
  children,
}: {
  className: string
  depsKey: string
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement | null>(null)
  const [fade, setFade] = useState<'none' | 'left' | 'right' | 'both'>('none')

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const sync = () => {
      const maxScroll = el.scrollWidth - el.clientWidth
      if (maxScroll <= 2) {
        setFade('none')
        return
      }
      const left = el.scrollLeft > 2
      const right = el.scrollLeft < maxScroll - 2
      setFade(left && right ? 'both' : right ? 'right' : left ? 'left' : 'none')
    }
    const onWheel = (event: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth) return
      if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
        event.preventDefault()
        el.scrollLeft += event.deltaY
      }
    }
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    el.addEventListener('scroll', sync, { passive: true })
    el.addEventListener('wheel', onWheel, { passive: false })
    sync()
    return () => {
      ro.disconnect()
      el.removeEventListener('scroll', sync)
      el.removeEventListener('wheel', onWheel)
    }
  }, [depsKey])

  return (
    <div ref={ref} className={className} data-fade={fade}>
      {children}
    </div>
  )
}

/**
 * Clean, minimal ephemeral anonymous group chat inside `/messages/channel`.
 * - Header shows the exact same unified online glow lamps as `/explore` and `/messages`.
 * - Only prompts a one-time tag dialog before chatting if the user has no personal tags yet.
 * - Messages render natively with sender alias + edge-faded personal tags + anonymous letter handoff.
 */
export function TempChannelView({
  initialSnapshot,
  initialProfileTags,
}: {
  initialSnapshot: TempChannelSnapshot
  initialProfileTags: string[]
}) {
  const [roundId, setRoundId] = useState(initialSnapshot.roundId)
  const [self, setSelf] = useState<TempParticipantView>(initialSnapshot.self)
  const [messages, setMessages] = useState<TempMessageView[]>(initialSnapshot.messages)
  const [emberTags, setEmberTags] = useState<string[]>(initialSnapshot.emberTags)
  const [lamps, setLamps] = useState<TempGlowLamp[]>(initialSnapshot.lamps)

  const [profileTags, setProfileTags] = useState<string[]>(initialProfileTags)

  // One-time pre-entry tag setup dialog ONLY when the user has zero personal tags.
  const [setupOpen, setSetupOpen] = useState(initialProfileTags.length === 0)
  const [setupPicked, setSetupPicked] = useState<string[]>([])
  const [setupDraft, setSetupDraft] = useState('')
  const [setupSaving, setSetupSaving] = useState(false)
  const [setupError, setSetupError] = useState('')
  const [suggestions, setSuggestions] = useState<Array<{ text: string; origin: 'site' | 'preset' }>>([])
  const [loadingSuggest, setLoadingSuggest] = useState(false)

  const [msgDraft, setMsgDraft] = useState('')
  const [sendingMsg, setSendingMsg] = useState(false)
  const [msgError, setMsgError] = useState('')

  const [letterTarget, setLetterTarget] = useState<LetterTarget | null>(null)
  const [letterBody, setLetterBody] = useState('')
  const [revealMyTags, setRevealMyTags] = useState(initialProfileTags.length > 0)
  const [sendingLetter, setSendingLetter] = useState(false)
  const [letterError, setLetterError] = useState('')
  const [sentThreadId, setSentThreadId] = useState<string | null>(null)

  const listRef = useRef<HTMLDivElement | null>(null)

  // Live SSE stream for ephemeral messages & silence extinguishing.
  useEffect(() => {
    const es = new EventSource('/api/temp-channel/stream')

    es.addEventListener('snapshot', (ev) => {
      try {
        const snap = JSON.parse((ev as MessageEvent).data) as TempChannelSnapshot
        setRoundId(snap.roundId)
        setSelf(snap.self)
        setMessages(snap.messages)
        setEmberTags(snap.emberTags)
        if (Array.isArray(snap.lamps)) setLamps(snap.lamps)
      } catch {
        // Ignore
      }
    })

    es.addEventListener('presence', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data) as {
          roundId: string
          self: TempParticipantView
          lamps?: TempGlowLamp[]
        }
        setRoundId(data.roundId)
        setSelf(data.self)
        if (Array.isArray(data.lamps)) setLamps(data.lamps)
      } catch {
        // Ignore
      }
    })

    es.addEventListener('message', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data) as { message: TempMessageView }
        if (!data?.message) return
        setMessages((prev) =>
          prev.some((m) => m.id === data.message.id) ? prev : [...prev, data.message].slice(-80),
        )
      } catch {
        // Ignore
      }
    })

    es.addEventListener('extinguished', (ev) => {
      try {
        const snap = JSON.parse((ev as MessageEvent).data) as TempChannelSnapshot
        setRoundId(snap.roundId)
        setSelf(snap.self)
        setMessages([])
        setEmberTags(snap.emberTags)
        if (Array.isArray(snap.lamps)) setLamps(snap.lamps)
        setLetterTarget(null)
      } catch {
        // Ignore
      }
    })

    return () => {
      es.close()
    }
  }, [])

  // Keep header lamps synced with unified site-wide online presence.
  useEffect(() => {
    let cancelled = false
    async function syncGlow() {
      if (document.visibilityState !== 'visible') return
      try {
        const res = await fetch('/api/temp-channel/glow', { cache: 'no-store' })
        if (!res.ok || cancelled) return
        const data = (await res.json()) as TempGlowSummary
        if (!cancelled && Array.isArray(data.lamps)) setLamps(data.lamps)
      } catch {
        // Ignore
      }
    }
    const timer = setInterval(() => void syncGlow(), 25_000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [])

  useEffect(() => {
    const el = listRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [messages.length])

  async function rollSuggestions(exclude: string[]) {
    if (loadingSuggest) return
    setLoadingSuggest(true)
    try {
      const qs = new URLSearchParams({ limit: '6' })
      if (exclude.length > 0) qs.set('exclude', exclude.join(','))
      const res = await fetch(`/api/tags/pool?${qs.toString()}`, { cache: 'no-store' })
      if (!res.ok) return
      const data = (await res.json()) as {
        tags?: Array<{ text?: unknown; origin?: unknown }>
      }
      if (Array.isArray(data.tags)) {
        setSuggestions(
          data.tags
            .filter((t): t is { text: string; origin: 'site' | 'preset' } => typeof t?.text === 'string')
            .map((t) => ({ text: t.text, origin: t.origin === 'site' ? 'site' : 'preset' })),
        )
      }
    } catch {
      // Non-fatal
    } finally {
      setLoadingSuggest(false)
    }
  }

  useEffect(() => {
    if (setupOpen && suggestions.length === 0) {
      void rollSuggestions(setupPicked)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setupOpen])

  function toggleSetupTag(raw: string) {
    const norm = normalizeUserTag(raw)
    if (!norm) return
    setSetupPicked((prev) => {
      if (prev.some((t) => t.toLowerCase() === norm.toLowerCase())) {
        return prev.filter((t) => t.toLowerCase() !== norm.toLowerCase())
      }
      if (prev.length >= USER_TAGS_MAX) return prev
      return [...prev, norm]
    })
  }

  function addSetupDraft() {
    const norm = normalizeUserTag(setupDraft)
    if (!norm) return
    setSetupDraft('')
    setSetupPicked((prev) => {
      if (prev.some((t) => t.toLowerCase() === norm.toLowerCase())) return prev
      if (prev.length >= USER_TAGS_MAX) return prev
      return [...prev, norm]
    })
  }

  async function saveSetupTags(event: FormEvent) {
    event.preventDefault()
    if (setupSaving) return
    const pending = normalizeUserTag(setupDraft)
    const finalTags =
      pending && !setupPicked.some((t) => t.toLowerCase() === pending.toLowerCase())
        ? [...setupPicked, pending].slice(0, USER_TAGS_MAX)
        : setupPicked

    if (finalTags.length === 0) {
      setSetupOpen(false)
      return
    }

    setSetupSaving(true)
    setSetupError('')
    try {
      const res = await fetch('/api/temp-channel/tags', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tags: finalTags, saveToProfile: true }),
      })
      if (!res.ok) {
        setSetupError(await errorText(res, '保存失败，请稍后再试'))
        return
      }
      const data = (await res.json()) as {
        self?: TempParticipantView
        profileTags?: string[]
      }
      if (data.self) setSelf(data.self)
      if (Array.isArray(data.profileTags)) {
        setProfileTags(data.profileTags)
        if (data.profileTags.length > 0) setRevealMyTags(true)
      }
      setSetupOpen(false)
    } catch {
      setSetupError('网络异常，请稍后再试')
    } finally {
      setSetupSaving(false)
    }
  }

  async function sendMessage(event?: FormEvent) {
    event?.preventDefault()
    const body = msgDraft.trim()
    if (!body || sendingMsg) return
    setSendingMsg(true)
    setMsgError('')
    try {
      const res = await fetch('/api/temp-channel/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ body }),
      })
      if (!res.ok) {
        setMsgError(await errorText(res, '发送失败，请稍后再试'))
        return
      }
      const data = (await res.json()) as { roundId?: string; message?: TempMessageView }
      if (data.roundId) setRoundId(data.roundId)
      if (data.message) {
        setMessages((prev) =>
          prev.some((m) => m.id === data.message!.id) ? prev : [...prev, data.message!].slice(-80),
        )
      }
      setMsgDraft('')
    } catch {
      setMsgError('网络异常，请稍后再试')
    } finally {
      setSendingMsg(false)
    }
  }

  async function sendAnonLetter(event: FormEvent) {
    event.preventDefault()
    if (!letterTarget || sendingLetter || !letterBody.trim()) return
    setSendingLetter(true)
    setLetterError('')
    try {
      const res = await fetch('/api/temp-channel/letter', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          roundId,
          targetEphemeralId: letterTarget.ephemeralId,
          body: letterBody.trim(),
          revealMyTags,
        }),
      })
      if (!res.ok) {
        setLetterError(await errorText(res, '寄出失败，请稍后再试'))
        return
      }
      const data = (await res.json()) as { thread?: { id?: string } }
      setSentThreadId(typeof data.thread?.id === 'string' ? data.thread.id : null)
      setLetterBody('')
      setLetterTarget(null)
    } catch {
      setLetterError('网络异常，请稍后再试')
    } finally {
      setSendingLetter(false)
    }
  }

  return (
    <section className="hc-dm-pane hc-anon-pane hc-temp-pane">
      {/* Minimal native chat pane header with unified online glow lamps */}
      <header className="hc-dm-pane-head hc-anon-head">
        <span className="hc-dm-pane-back">
          <BackLink fallback="/messages" label="消息" />
        </span>

        <div className="hc-anon-head-identity">
          <div className="hc-anon-head-titles">
            <h1 className="hc-dm-title hc-anon-title">
              <span className="hc-anon-title-name">暂时频道</span>
            </h1>
            <span className="hc-anon-self-alias">我：{self.alias}</span>
          </div>
        </div>

        <div className="hc-anon-head-actions">
          <span className="hc-temp-header-lamps" aria-hidden="true">
            {lamps.map((lamp) => (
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
        </div>
      </header>

      {sentThreadId ? (
        <div className="hc-anon-requests">
          <div className="hc-anon-req-card">
            <span className="hc-anon-req-text">匿名信已寄出</span>
            <div className="hc-anon-req-actions">
              <Link className="hc-anon-mini-pill hc-anon-mini-primary" href={`/messages/anon/${sentThreadId}`}>
                去看看 →
              </Link>
              <button
                type="button"
                className="hc-anon-mini-pill"
                onClick={() => setSentThreadId(null)}
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Native chat message stream */}
      <div className="hc-chat">
        <div ref={listRef} className="hc-messages hc-temp-messages-pane">
          {messages.length === 0 ? (
            <div className="hc-temp-empty">
              <p className="hc-temp-empty-lead">暂无消息</p>
              {emberTags.length > 0 ? (
                <div className="hc-temp-empty-tags">
                  {emberTags.map((tag) => (
                    <span key={tag} className="hc-anon-tag-chip">
                      <span aria-hidden="true">#</span>
                      <span>{tag}</span>
                    </span>
                  ))}
                </div>
              ) : null}
              <p className="hc-temp-empty-note">沉默 18 分钟无人说话后自动清空</p>
            </div>
          ) : (
            messages.map((message, index) => {
              const prev = index > 0 ? messages[index - 1] : undefined
              const mine = message.isSelf
              const grouped = isGroupedTempMsg(prev, message)

              return (
                <Fragment key={message.id}>
                  {shouldShowDivider(prev, message) ? (
                    <div className="hc-chat-time" suppressHydrationWarning>
                      {formatChatDividerTime(message.createdAt)}
                    </div>
                  ) : null}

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
                        mine ? (
                          <Avatar
                            className="hc-chat-avatar"
                            name="我"
                            color={lampColor(message.hue)}
                            image={null}
                            size={40}
                          />
                        ) : (
                          <button
                            type="button"
                            className="hc-temp-avatar-btn"
                            title={`给 ${message.alias} 寄匿名信`}
                            onClick={() => {
                              setLetterError('')
                              setLetterTarget({
                                ephemeralId: message.ephemeralId,
                                alias: message.alias,
                                tags: message.tags,
                              })
                            }}
                          >
                            <Avatar
                              className="hc-chat-avatar"
                              name={message.alias.slice(0, 1)}
                              color={lampColor(message.hue)}
                              image={null}
                              size={40}
                            />
                          </button>
                        )
                      ) : null}
                    </span>

                    <div className="hc-message-body">
                      {!grouped ? (
                        <div className={`hc-message-nick hc-temp-msg-nick${mine ? ' is-mine' : ''}`}>
                          <span className="hc-temp-msg-alias-text">
                            {mine ? `${message.alias}（我）` : message.alias}
                          </span>
                          {message.tags.length > 0 ? (
                            <FadeScrollRow
                              className="hc-temp-msg-tags hc-fade-strip"
                              depsKey={message.tags.join('|')}
                            >
                              {message.tags.map((tag) => (
                                <span key={tag} className="hc-temp-msg-tag-pill">
                                  #{tag}
                                </span>
                              ))}
                            </FadeScrollRow>
                          ) : null}
                        </div>
                      ) : null}

                      <div className="hc-message-bubble-wrap">
                        <div className={mine ? 'hc-message hc-message-mine' : 'hc-message'}>
                          <p>{message.body}</p>
                        </div>
                        <time
                          className={
                            grouped
                              ? 'hc-message-time hc-message-time-hover'
                              : 'hc-message-time'
                          }
                          dateTime={new Date(message.createdAt).toISOString()}
                          suppressHydrationWarning
                        >
                          {formatMessageTime(message.createdAt)}
                        </time>
                        {!mine ? (
                          <button
                            type="button"
                            className="hc-anon-recall-btn"
                            onClick={() => {
                              setLetterError('')
                              setLetterTarget({
                                ephemeralId: message.ephemeralId,
                                alias: message.alias,
                                tags: message.tags,
                              })
                            }}
                          >
                            寄匿名信
                          </button>
                        ) : null}
                      </div>
                    </div>
                  </div>
                </Fragment>
              )
            })
          )}
        </div>

        {/* Native bottom composer */}
        <div className="hc-chat-composer">
          {msgError ? (
            <p className="hc-error" role="alert" style={{ margin: '0 0 6px' }}>
              {msgError}
            </p>
          ) : null}
          <form className="hc-chat-composer-row" onSubmit={sendMessage}>
            <textarea
              className="hc-input hc-composer-input"
              rows={1}
              maxLength={TEMP_MSG_MAX_LEN}
              value={msgDraft}
              onChange={(event) => {
                setMsgDraft(event.target.value)
                if (msgError) setMsgError('')
              }}
              onKeyDown={(event) => {
                if (
                  event.key === 'Enter' &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing
                ) {
                  event.preventDefault()
                  void sendMessage()
                }
              }}
              placeholder="说点什么…"
            />
            <button
              type="submit"
              className="hc-button hc-new-comm-submit"
              disabled={sendingMsg || !msgDraft.trim()}
            >
              {sendingMsg ? '发送中…' : '发送'}
            </button>
          </form>
        </div>
      </div>

      {/* Pre-entry tag setup dialog — shown ONLY if user has no personal tags yet */}
      <SurfaceDialog
        open={setupOpen}
        onClose={() => setSetupOpen(false)}
        label="设置个人 tag"
        title="带几个个人 tag 进来？"
        subtitle="会同步保存为你的个人 tag，后续可在「我的」随时修改。"
      >
        <form className="hc-form" onSubmit={saveSetupTags}>
          {setupPicked.length > 0 ? (
            <div className="hc-profile-tags">
              {setupPicked.map((tag) => (
                <span key={tag} className="hc-me-tag-chip is-always-removable">
                  <span className="hc-me-tag-hash" aria-hidden="true">#</span>
                  <span className="hc-me-tag-text">{tag}</span>
                  <button
                    type="button"
                    className="hc-me-tag-remove"
                    onClick={() => toggleSetupTag(tag)}
                    aria-label={`移除 ${tag}`}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          ) : null}

          <div className="hc-profile-tag-input-row">
            <input
              className="hc-input"
              value={setupDraft}
              maxLength={USER_TAG_MAX_LEN}
              placeholder="输入自定义 tag，回车添加"
              onChange={(event) => setSetupDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  addSetupDraft()
                }
              }}
            />
            <button
              type="button"
              className="hc-text-button"
              disabled={!normalizeUserTag(setupDraft)}
              onClick={addSetupDraft}
            >
              添加
            </button>
          </div>

          <div className="hc-profile-tag-suggest-box">
            <div className="hc-tag-suggest-list">
              {suggestions.map((item) => {
                const on = setupPicked.some((t) => t.toLowerCase() === item.text.toLowerCase())
                return (
                  <button
                    key={item.text}
                    type="button"
                    className={`hc-tag-suggest-chip${on ? ' is-on' : ''}`}
                    onClick={() => toggleSetupTag(item.text)}
                  >
                    <span>{on ? `#${item.text}` : `+ ${item.text}`}</span>
                  </button>
                )
              })}
            </div>
            <button
              type="button"
              className="hc-tag-suggest-reroll"
              disabled={loadingSuggest}
              onClick={() =>
                void rollSuggestions([...setupPicked, ...suggestions.map((s) => s.text)])
              }
            >
              {loadingSuggest ? '…' : '换一批'}
            </button>
          </div>

          {setupError ? (
            <p className="hc-error" role="alert">
              {setupError}
            </p>
          ) : null}

          <div className="hc-form-actions">
            <button
              type="button"
              className="hc-text-button"
              disabled={setupSaving}
              onClick={() => setSetupOpen(false)}
            >
              先跳过
            </button>
            <button
              type="submit"
              className="hc-button"
              disabled={setupSaving}
            >
              {setupSaving ? '保存中…' : '进入'}
            </button>
          </div>
        </form>
      </SurfaceDialog>

      {/* Anonymous Letter Dialog */}
      <SurfaceDialog
        open={letterTarget !== null}
        onClose={() => setLetterTarget(null)}
        label={letterTarget ? `给 ${letterTarget.alias} 寄匿名信` : '寄匿名信'}
        title={letterTarget ? `给 ${letterTarget.alias} 寄匿名信` : '寄匿名信'}
        subtitle="会以当前匿名代号进入彼此的匿名信箱。"
      >
        <form className="hc-form" onSubmit={sendAnonLetter}>
          <textarea
            className="hc-textarea"
            rows={4}
            maxLength={2000}
            value={letterBody}
            onChange={(event) => {
              setLetterBody(event.target.value)
              if (letterError) setLetterError('')
            }}
            placeholder="写点什么…"
            autoFocus
          />
          {profileTags.length > 0 ? (
            <label className="hc-checkbox hc-anon-tag-check">
              <input
                type="checkbox"
                checked={revealMyTags}
                onChange={(event) => setRevealMyTags(event.target.checked)}
              />
              <span>
                附带我的个人 tag（{profileTags.slice(0, 3).map((t) => `#${t}`).join(' ')}）
              </span>
            </label>
          ) : null}
          {letterError ? (
            <p className="hc-error" role="alert">
              {letterError}
            </p>
          ) : null}
          <div className="hc-form-actions">
            <button
              type="submit"
              className="hc-button"
              disabled={sendingLetter || !letterBody.trim()}
            >
              {sendingLetter ? '寄出中…' : '寄出'}
            </button>
          </div>
        </form>
      </SurfaceDialog>
    </section>
  )
}
