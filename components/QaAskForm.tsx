'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { QA_CATEGORIES, QA_DEFAULT_CATEGORY } from '@/lib/qa-categories'
import { ImageUploader } from './ImageUploader'

const ANONYMITY_PROMISE = '社区成员不会看到你的名字；站点管理保留最终查看权。'
const MAX_TITLE = 120

export function QaAskForm({
  spaceId,
  slug,
  supportsPublic,
}: {
  spaceId: string
  slug: string
  supportsPublic: boolean
}) {
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [usePoll, setUsePoll] = useState(false)
  const [pollOptions, setPollOptions] = useState<string[]>(['', ''])
  const [anonymous, setAnonymous] = useState(false)
  const [category, setCategory] = useState(QA_DEFAULT_CATEGORY)
  const [media, setMedia] = useState<string[]>([])
  const [shared, setShared] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const router = useRouter()

  const validPollOptions = usePoll
    ? pollOptions.map((opt) => opt.trim()).filter(Boolean)
    : []
  const pollReady = !usePoll || validPollOptions.length >= 2
  const canSubmit = Boolean(title.trim()) && pollReady

  async function submit() {
    if (busy || !canSubmit) return
    if (!pollReady) {
      setError('预制选项至少填写 2 项')
      return
    }
    setError('')
    setBusy(true)
    try {
      const effectiveBody = body.trim() || title.trim()
      const res = await fetch(`/api/communities/${spaceId}/content/qa`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          title,
          body: effectiveBody,
          anonymous,
          category,
          media,
          visibility: shared ? 'public' : 'members',
          ...(usePoll && validPollOptions.length >= 2 ? { pollOptions: validPollOptions } : {}),
        }),
      })
      if (!res.ok) {
        setError(res.status === 400 ? '发布失败：标题或正文不合规' : '发布失败，请稍后再试')
        return
      }
      const data = (await res.json().catch(() => null)) as { item?: { id?: string } } | null
      setMedia([])
      const id = data?.item?.id
      router.push(id ? `/c/${slug}/qa/${id}` : `/c/${slug}/qa`)
      router.refresh()
    } catch {
      setError('发布失败，请稍后再试')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="hc-card hc-qa-ask">
      <input
        className="hc-qa-ask-title"
        value={title}
        onChange={(event) => setTitle(event.target.value.slice(0, MAX_TITLE))}
        placeholder="一句话说清你想问什么"
        aria-label="问题"
      />
      <textarea
        className="hc-qa-ask-body"
        value={body}
        onChange={(event) => setBody(event.target.value)}
        placeholder="补充背景或细节（选填）…"
        aria-label="补充"
      />

      <div className="hc-qa-poll-builder">
        <label className="hc-checkbox">
          <input
            type="checkbox"
            checked={usePoll}
            onChange={(event) => setUsePoll(event.target.checked)}
          />
          <span>附带预制选项（2–4 个，点一下就能参与）</span>
        </label>
        {usePoll ? (
          <div className="hc-qa-poll-builder-list">
            {pollOptions.map((opt, idx) => (
              <div key={idx} className="hc-qa-poll-builder-row">
                <input
                  type="text"
                  className="hc-input"
                  maxLength={40}
                  value={opt}
                  placeholder={`选项 ${idx + 1}`}
                  aria-label={`选项 ${idx + 1}`}
                  onChange={(event) =>
                    setPollOptions((prev) =>
                      prev.map((item, i) => (i === idx ? event.target.value : item)),
                    )
                  }
                />
                {pollOptions.length > 2 ? (
                  <button
                    type="button"
                    className="hc-text-button"
                    onClick={() =>
                      setPollOptions((prev) => prev.filter((_, i) => i !== idx))
                    }
                  >
                    删
                  </button>
                ) : null}
              </div>
            ))}
            {pollOptions.length < 4 ? (
              <button
                type="button"
                className="hc-text-button"
                style={{ alignSelf: 'flex-start' }}
                onClick={() => setPollOptions((prev) => [...prev, ''])}
              >
                + 加一个选项
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      <ImageUploader spaceId={spaceId} media={media} onChange={setMedia} />
      <div className="hc-qa-form-actions">
        <label className="hc-qa-form-category">
          分类
          <select value={category} onChange={(event) => setCategory(event.target.value)}>
            {QA_CATEGORIES.map((item) => (
              <option key={item.key} value={item.key}>{item.label}</option>
            ))}
          </select>
        </label>
        <label className="hc-checkbox">
          <input
            type="checkbox"
            checked={anonymous}
            onChange={(event) => setAnonymous(event.target.checked)}
          />
          匿名提问
        </label>
        {supportsPublic ? (
          <label className="hc-checkbox">
            <input
              type="checkbox"
              checked={shared}
              onChange={(event) => setShared(event.target.checked)}
            />
            公开到探索
          </label>
        ) : null}
        <button
          className="hc-qa-submit"
          type="button"
          onClick={submit}
          disabled={busy || !canSubmit}
        >
          {busy ? '发布中…' : '发布问题'}
        </button>
      </div>
      {anonymous ? <p className="hc-hint hc-hint-strong">{ANONYMITY_PROMISE}</p> : null}
      {error ? <p className="hc-error">{error}</p> : null}
    </section>
  )
}
