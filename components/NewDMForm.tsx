'use client'

import { useMemo, useState, type FormEvent } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Avatar } from './Avatar'

const ANON_BODY_MAX = 2000
const ANON_BATCH_MAX = 20

const STARTERS = [
  '这节信息课你在摸鱼还是赶作业？',
  '最近单曲循环最多的一首歌是什么？',
  '如果现在可以瞬移去一个地方，你想去哪？',
  '今天遇到一件最小但让你心情变好的事是什么？',
  '分享一个最近让你突然上头的小兴趣吧。',
  '晚上睡不着的时候，你通常都在想些什么？',
  '最近读过或看过哪部作品，觉得特别值得推荐？',
]

async function errorText(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { message?: unknown }
    if (typeof data.message === 'string' && data.message) return data.message
  } catch {
    // Non-JSON body — keep the fallback.
  }
  return fallback
}

type Contact = { username: string; displayName: string; avatarColor: string; avatarImage: string | null }
type CommunityOption = { id: string; name: string }
type AnonSendMode = 'random1' | 'random3' | 'pick'

/**
 * Single-layer dialog body for `/messages` compose (rendered inside `SurfaceDialog`):
 * - `dm`: pick a contact to open or jump into a real-identity DM.
 * - `anon`: 1 compact recipient row (`寄给：[范围 ▾] · [随机 1 人 | 随机 3 人 | 指定人]`),
 *   letter textarea, and balanced footer (`附上我的 tag` on left, `寄出` on right).
 */
export function NewDMForm({
  mode,
  contacts,
  friends = [],
  communities = [],
  userTags = [],
  onDone,
}: {
  mode: 'dm' | 'anon'
  contacts: Contact[]
  friends?: Contact[]
  communities?: CommunityOption[]
  userTags?: string[]
  onDone?: (notice?: string) => void
}) {
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')

  // Anonymous letter composer state
  const [sendMode, setSendMode] = useState<AnonSendMode>('random1')
  const [communitySpaceId, setCommunitySpaceId] = useState<string>('')
  const [pickedUsers, setPickedUsers] = useState<string[]>([])
  const [pickQuery, setPickQuery] = useState('')
  const [anonBody, setAnonBody] = useState('')
  const [revealMyTags, setRevealMyTags] = useState(userTags.length > 0)
  const [starterIdx, setStarterIdx] = useState(0)

  const router = useRouter()

  const friendSet = useMemo(() => new Set(friends.map((f) => f.username)), [friends])

  const pickableContacts = useMemo(() => {
    const seen = new Set<string>()
    const out: Contact[] = []
    for (const c of [...friends, ...contacts]) {
      if (seen.has(c.username)) continue
      seen.add(c.username)
      out.push(c)
    }
    return out
  }, [friends, contacts])

  const needle = query.trim().toLowerCase()
  const visibleContacts = needle
    ? contacts.filter(
        (contact) =>
          contact.displayName.toLowerCase().includes(needle) ||
          contact.username.toLowerCase().includes(needle),
      )
    : contacts

  const pickNeedle = pickQuery.trim().toLowerCase()
  const visiblePickable = pickNeedle
    ? pickableContacts.filter(
        (c) =>
          c.displayName.toLowerCase().includes(pickNeedle) ||
          c.username.toLowerCase().includes(pickNeedle),
      )
    : pickableContacts

  const pickedSet = useMemo(() => new Set(pickedUsers), [pickedUsers])

  function togglePicked(username: string) {
    setError('')
    setPickedUsers((prev) => {
      if (prev.includes(username)) return prev.filter((u) => u !== username)
      if (prev.length >= ANON_BATCH_MAX) {
        setError(`单次最多选 ${ANON_BATCH_MAX} 人`)
        return prev
      }
      return [...prev, username]
    })
  }

  async function openDM(contact: Contact) {
    if (busy) return
    setBusy(contact.username)
    setError('')
    try {
      const res = await fetch('/api/dm/create', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ to: contact.username }),
      })
      if (!res.ok) {
        setError(await errorText(res, '创建失败，请稍后再试'))
        return
      }
      const data = (await res.json()) as { threadId?: unknown }
      if (typeof data.threadId !== 'string') {
        setError('创建失败，请稍后再试')
        return
      }
      onDone?.()
      router.push(`/messages/${data.threadId}`)
    } catch {
      setError('网络异常，请稍后再试')
    } finally {
      setBusy(null)
    }
  }

  async function sendAnon(event: FormEvent) {
    event.preventDefault()
    if (busy || !anonBody.trim()) return
    if (sendMode === 'pick' && pickedUsers.length === 0) {
      setError('请至少选 1 位收信人')
      return
    }
    setBusy('anon')
    setError('')
    try {
      const payload =
        sendMode === 'pick'
          ? {
              mode: 'pick',
              targetUsernames: pickedUsers,
              body: anonBody.trim(),
              revealMyTags,
            }
          : {
              mode: 'random',
              count: sendMode === 'random3' ? 3 : 1,
              communitySpaceId: communitySpaceId || null,
              body: anonBody.trim(),
              revealMyTags,
            }
      const res = await fetch('/api/anon-dm', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!res.ok) {
        setError(await errorText(res, '寄出失败，请稍后再试'))
        return
      }
      const data = (await res.json()) as {
        thread?: { id?: unknown }
        count?: unknown
      }
      const id = typeof data.thread?.id === 'string' ? data.thread.id : ''
      const sentCount = typeof data.count === 'number' && data.count > 0 ? data.count : 1
      if (!id) {
        setError('寄出失败，请稍后再试')
        return
      }
      onDone?.(sentCount > 1 ? `已分别寄给 ${sentCount} 人` : undefined)
      router.push(`/messages/anon/${id}`)
      router.refresh()
    } catch {
      setError('网络异常，请稍后再试')
    } finally {
      setBusy(null)
    }
  }

  function insertStarter() {
    const line = STARTERS[starterIdx % STARTERS.length]
    setStarterIdx((i) => i + 1)
    setAnonBody(line)
  }

  const bodyLen = [...anonBody].length
  const canSendAnon =
    anonBody.trim().length > 0 &&
    bodyLen <= ANON_BODY_MAX &&
    (sendMode !== 'pick' || pickedUsers.length > 0)

  if (mode === 'dm') {
    return (
      <div className="hc-new-sheet-body">
        {contacts.length === 0 ? (
          <p className="hc-empty-line">还没有联系人，先寄封匿名信聊聊吧。</p>
        ) : (
          <>
            <input
              className="hc-input"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索联系人"
              aria-label="搜索联系人"
              autoFocus
            />
            <div className="hc-contact-list" role="listbox" aria-label="联系人">
              {visibleContacts.map((contact) => (
                <button
                  key={contact.username}
                  type="button"
                  role="option"
                  aria-selected="false"
                  className="hc-contact-row"
                  disabled={busy !== null}
                  onClick={() => void openDM(contact)}
                >
                  <Avatar
                    name={contact.displayName}
                    color={contact.avatarColor}
                    image={contact.avatarImage}
                    size={32}
                  />
                  <span className="hc-contact-name">{contact.displayName}</span>
                  <span className="hc-contact-id">@{contact.username}</span>
                </button>
              ))}
              {visibleContacts.length === 0 ? <p className="hc-empty-line">没有匹配的联系人</p> : null}
            </div>
          </>
        )}
        {error ? (
          <p className="hc-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    )
  }

  return (
    <form className="hc-new-sheet-body hc-anon-compose-form" onSubmit={sendAnon}>
      {/* Single-row recipient bar */}
      <div className="hc-anon-recipient-row">
        <span className="hc-anon-recipient-label">寄给</span>
        <select
          className="hc-anon-scope-select"
          aria-label="寄送范围"
          value={communitySpaceId}
          disabled={sendMode === 'pick'}
          onChange={(event) => {
            setCommunitySpaceId(event.target.value)
            setError('')
          }}
        >
          <option value="">全站</option>
          {communities.map((comm) => (
            <option key={comm.id} value={comm.id}>
              {comm.name}
            </option>
          ))}
        </select>
        <span className="hc-anon-recipient-dot" aria-hidden="true">
          ·
        </span>
        <div className="hc-anon-mode-seg" role="radiogroup" aria-label="匿名信寄送方式">
          <button
            type="button"
            role="radio"
            aria-checked={sendMode === 'random1'}
            className={`hc-anon-mode-btn${sendMode === 'random1' ? ' is-selected' : ''}`}
            onClick={() => {
              setSendMode('random1')
              setError('')
            }}
          >
            随机 1 人
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={sendMode === 'random3'}
            className={`hc-anon-mode-btn${sendMode === 'random3' ? ' is-selected' : ''}`}
            onClick={() => {
              setSendMode('random3')
              setError('')
            }}
          >
            随机 3 人
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={sendMode === 'pick'}
            className={`hc-anon-mode-btn${sendMode === 'pick' ? ' is-selected' : ''}`}
            onClick={() => {
              setSendMode('pick')
              setError('')
            }}
          >
            指定人{pickedUsers.length > 0 ? ` (${pickedUsers.length})` : ''}
          </button>
        </div>
      </div>

      {sendMode === 'pick' ? (
        <div className="hc-anon-friend-box">
          {pickableContacts.length === 0 ? (
            <span className="hc-hint">还没有好友或同社区成员，试试随机寄出吧。</span>
          ) : (
            <>
              <div className="hc-anon-pick-head">
                <input
                  className="hc-input hc-anon-friend-search"
                  value={pickQuery}
                  onChange={(event) => setPickQuery(event.target.value)}
                  placeholder="搜昵称或用户名…"
                  aria-label="搜索收信人"
                />
                {pickedUsers.length > 0 ? (
                  <button
                    type="button"
                    className="hc-text-button"
                    onClick={() => setPickedUsers([])}
                  >
                    清空 ({pickedUsers.length})
                  </button>
                ) : null}
              </div>
              <div className="hc-anon-friend-list" role="listbox" aria-multiselectable="true" aria-label="选择收信人">
                {visiblePickable.map((person) => {
                  const selected = pickedSet.has(person.username)
                  const isFriend = friendSet.has(person.username)
                  return (
                    <button
                      key={person.username}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      className={`hc-anon-friend-chip${selected ? ' is-selected' : ''}`}
                      onClick={() => togglePicked(person.username)}
                    >
                      <Avatar
                        name={person.displayName}
                        color={person.avatarColor}
                        image={person.avatarImage}
                        size={22}
                      />
                      <span>{person.displayName}</span>
                      {isFriend && pickableContacts.length > friends.length ? (
                        <span className="hc-anon-friend-tag">好友</span>
                      ) : null}
                    </button>
                  )
                })}
                {visiblePickable.length === 0 ? (
                  <span className="hc-hint">没找到匹配的联系人</span>
                ) : null}
              </div>
            </>
          )}
        </div>
      ) : null}

      <div className="hc-field">
        <div className="hc-anon-body-head">
          <span>写点什么</span>
          <div className="hc-anon-body-tools">
            <span className={`hc-anon-char-count${bodyLen > ANON_BODY_MAX * 0.85 ? ' is-warn' : ''}`}>
              {bodyLen} / {ANON_BODY_MAX}
            </span>
            <button type="button" className="hc-text-button" onClick={insertStarter}>
              换个开场白
            </button>
          </div>
        </div>
        <textarea
          className="hc-textarea"
          rows={5}
          maxLength={ANON_BODY_MAX}
          value={anonBody}
          onChange={(event) => {
            setAnonBody(event.target.value)
            if (error) setError('')
          }}
          placeholder="随便说两句，对方只看得到你的代号…"
          autoFocus
        />
      </div>

      {error ? (
        <p className="hc-error" role="alert">
          {error}
        </p>
      ) : null}

      {/* Balanced left/right footer */}
      <div className="hc-anon-compose-foot">
        <div className="hc-anon-tag-row">
          <label className="hc-checkbox hc-anon-tag-check">
            <input
              type="checkbox"
              checked={revealMyTags}
              disabled={userTags.length === 0}
              onChange={(event) => setRevealMyTags(event.target.checked)}
            />
            <span>
              附上我的 tag
              {userTags.length > 0
                ? `（${userTags.slice(0, 2).map((t) => `#${t}`).join(' ')}${userTags.length > 2 ? '…' : ''}）`
                : ''}
            </span>
          </label>
          {userTags.length === 0 ? (
            <Link
              href="/me"
              className="hc-anon-tag-setup"
              onClick={() => onDone?.()}
            >
              去设置
            </Link>
          ) : null}
        </div>
        <button
          type="submit"
          className="hc-button hc-new-comm-submit"
          disabled={busy !== null || !canSendAnon}
        >
          {busy === 'anon'
            ? '寄出中…'
            : sendMode === 'pick' && pickedUsers.length > 1
              ? `寄出 (${pickedUsers.length})`
              : '寄出'}
        </button>
      </div>
    </form>
  )
}
