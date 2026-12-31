'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import type { QaPollState } from '@/lib/qa-polls'

/**
 * Interactive preset-option light poll for Q&A questions (2–4 choices):
 * - Click any option to vote and immediately view minimal progress bars & counts.
 * - After selecting, smoothly expands a lightweight optional supplementary reply box
 *   (supports anonymous reply) to lower participation friction.
 */
export function QaPollCard({
  spaceId,
  questionId,
  initial,
  signedIn,
  canReply,
}: {
  spaceId: string
  questionId: string
  initial: QaPollState
  signedIn: boolean
  canReply: boolean
}) {
  const [poll, setPoll] = useState<QaPollState>(initial)
  const [busyIdx, setBusyIdx] = useState<number | null>(null)
  const [showFollowUp, setShowFollowUp] = useState(initial.myChoice !== null)
  const [note, setNote] = useState('')
  const [anonymous, setAnonymous] = useState(false)
  const [sendingNote, setSendingNote] = useState(false)
  const [noteSent, setNoteSent] = useState(false)
  const [error, setError] = useState('')
  const router = useRouter()

  const revealed = poll.myChoice !== null || !signedIn

  async function pick(optionIndex: number) {
    if (!signedIn || busyIdx !== null) return
    setBusyIdx(optionIndex)
    setError('')
    try {
      const res = await fetch(`/api/communities/${spaceId}/qa/poll`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ questionId, optionIndex }),
      })
      const data = (await res.json().catch(() => null)) as {
        poll?: QaPollState
        message?: string
      } | null
      if (!res.ok || !data?.poll) {
        setError(data?.message || '提交失败，请稍后再试')
        return
      }
      setPoll(data.poll)
      setShowFollowUp(true)
    } catch {
      setError('网络异常，请稍后再试')
    } finally {
      setBusyIdx(null)
    }
  }

  async function sendSupplement(event: FormEvent) {
    event.preventDefault()
    const trimmed = note.trim()
    if (sendingNote || !trimmed) return
    setSendingNote(true)
    setError('')
    try {
      const res = await fetch(`/api/communities/${spaceId}/qa/answers`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          questionId,
          body: trimmed,
          anonymous,
          media: [],
        }),
      })
      if (!res.ok) {
        setError('补充发送失败，请稍后再试')
        return
      }
      setNote('')
      setNoteSent(true)
      router.refresh()
    } catch {
      setError('网络异常，请稍后再试')
    } finally {
      setSendingNote(false)
    }
  }

  return (
    <div className="hc-qa-poll">
      <div className="hc-qa-poll-options" role="radiogroup" aria-label="预制选项">
        {poll.options.map((opt) => {
          const picked = poll.myChoice === opt.index
          return (
            <button
              key={opt.index}
              type="button"
              role="radio"
              aria-checked={picked}
              className={`hc-qa-poll-opt${picked ? ' is-picked' : ''}${revealed ? ' is-revealed' : ''}`}
              disabled={!signedIn || busyIdx !== null}
              onClick={() => void pick(opt.index)}
            >
              {revealed ? (
                <span
                  className="hc-qa-poll-fill"
                  style={{ width: `${opt.percent}%` }}
                  aria-hidden="true"
                />
              ) : null}
              <span className="hc-qa-poll-label">{opt.label}</span>
              {revealed ? (
                <span className="hc-qa-poll-stat hc-tabular">
                  {opt.count} · {opt.percent}%
                </span>
              ) : null}
            </button>
          )
        })}
      </div>

      <div className="hc-qa-poll-meta">
        <span className="hc-tabular">
          {poll.totalVotes > 0 ? `已有 ${poll.totalVotes} 人选过` : '还没有人选过，点一项试试'}
        </span>
        {!signedIn ? <span>登录后可参与选择</span> : null}
      </div>

      {showFollowUp && canReply ? (
        <form className="hc-qa-poll-followup" onSubmit={sendSupplement}>
          <input
            type="text"
            className="hc-qa-poll-input"
            value={note}
            onChange={(event) => {
              setNote(event.target.value)
              if (noteSent) setNoteSent(false)
            }}
            placeholder="选好了，顺便补充一句吗？（可选）"
            aria-label="补充一句"
          />
          <label className="hc-qa-poll-anon">
            <input
              type="checkbox"
              checked={anonymous}
              onChange={(event) => setAnonymous(event.target.checked)}
            />
            <span>匿名</span>
          </label>
          <button
            type="submit"
            className="hc-qa-poll-send"
            disabled={sendingNote || !note.trim()}
          >
            {sendingNote ? '…' : '补充'}
          </button>
        </form>
      ) : null}

      {noteSent ? <p className="hc-qa-poll-sent">已补充到下方回答。</p> : null}
      {error ? (
        <p className="hc-error" role="alert" style={{ marginTop: 6 }}>
          {error}
        </p>
      ) : null}
    </div>
  )
}
