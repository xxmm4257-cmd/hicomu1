'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

/** Plain-text comment composer; comments are child Content rows on the server. */
export function BlogCommentForm({
  spaceId,
  apiBase,
  postId,
}: {
  spaceId: string
  apiBase?: string
  postId: string
}) {
  const [body, setBody] = useState('')
  const [anonymous, setAnonymous] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const router = useRouter()
  const endpointBase = apiBase ?? `/api/communities/${spaceId}`

  async function submit() {
    if (busy || !body.trim()) return
    setBusy(true)
    setError('')
    try {
      const res = await fetch(`${endpointBase}/blog/comments`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ postId, body, anonymous }),
      })
      if (!res.ok) {
        setError(res.status === 400 ? '评论不能为空或太长' : '发表失败，请稍后再试')
        return
      }
      setBody('')
      router.refresh()
    } catch {
      setError('网络异常，请稍后再试')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="hc-comment-form">
      <textarea
        className="hc-input"
        value={body}
        onChange={(event) => setBody(event.target.value)}
        placeholder={anonymous ? '留一张未署名的纸条…' : '说点什么…'}
        aria-label="评论"
      />
      <div className="hc-comment-form-foot">
        <label className="hc-comment-anon">
          <input
            type="checkbox"
            checked={anonymous}
            disabled={busy}
            onChange={(event) => setAnonymous(event.target.checked)}
          />
          <span>匿名（未署名纸条）</span>
        </label>
        <div className="hc-comment-form-actions">
          {error ? <span className="hc-error">{error}</span> : null}
          <button className="hc-button" type="button" disabled={busy || !body.trim()} onClick={() => void submit()}>
            {busy ? '发表中…' : anonymous ? '留下纸条' : '发表评论'}
          </button>
        </div>
      </div>
    </div>
  )
}
