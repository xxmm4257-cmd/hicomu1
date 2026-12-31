'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

/** Delete/restore one comment through the generic blog content route. */
export function BlogCommentActions({
  spaceId,
  apiBase,
  commentId,
  mine,
  canModerate,
  hidden,
}: {
  spaceId: string
  apiBase?: string
  commentId: string
  mine: boolean
  canModerate: boolean
  hidden: boolean
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const router = useRouter()
  const endpointBase = apiBase ?? `/api/communities/${spaceId}`

  async function request(method: 'DELETE' | 'PATCH') {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const res = await fetch(`${endpointBase}/content/blog/${commentId}`, {
        method,
        ...(method === 'PATCH'
          ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'restore' }) }
          : {}),
      })
      if (!res.ok) {
        setError('操作失败')
        return
      }
      router.refresh()
    } catch {
      setError('网络异常')
    } finally {
      setBusy(false)
    }
  }

  if (hidden && canModerate) {
    return (
      <button className="hc-text-button" type="button" disabled={busy} onClick={() => void request('PATCH')}>
        {busy ? '恢复中…' : '恢复'}
      </button>
    )
  }
  if (hidden || (!mine && !canModerate)) return error ? <span className="hc-error">{error}</span> : null
  return (
    <button className="hc-text-button" type="button" disabled={busy} onClick={() => void request('DELETE')}>
      {busy ? '处理中…' : mine ? '删除' : '隐藏'}
    </button>
  )
}
