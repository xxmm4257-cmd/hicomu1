'use client'

import { useState } from 'react'

/** Like control for a blog article. Server pages pass the initial state. */
export function BlogSocialBar({
  spaceId,
  apiBase,
  postId,
  initialLiked,
  initialLikeCount,
}: {
  spaceId: string
  apiBase?: string
  postId: string
  initialLiked: boolean
  initialLikeCount: number
}) {
  const [liked, setLiked] = useState(initialLiked)
  const [likeCount, setLikeCount] = useState(initialLikeCount)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const endpointBase = apiBase ?? `/api/communities/${spaceId}`

  async function toggleLike() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const res = await fetch(`${endpointBase}/blog/likes`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          contentId: postId,
          action: liked ? 'unlike' : 'like',
        }),
      })
      const data = (await res.json().catch(() => null)) as
        | { count?: unknown; liked?: unknown }
        | null
      if (!res.ok) {
        setError('操作失败，请稍后再试')
        return
      }
      setLiked(data?.liked === true)
      if (typeof data?.count === 'number') setLikeCount(data.count)
    } catch {
      setError('网络异常，请稍后再试')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="hc-blog-social">
      <button
        type="button"
        className={liked ? 'hc-blog-social-btn hc-blog-social-on' : 'hc-blog-social-btn'}
        disabled={busy}
        onClick={() => void toggleLike()}
        aria-pressed={liked}
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill={liked ? 'currentColor' : 'none'}
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12 20.5s-7-4.4-9-8.8C1.5 8.4 3.7 5 7 5c2 0 3.6 1.1 5 2.8C13.4 6.1 15 5 17 5c3.3 0 5.5 3.4 4 6.7-2 4.4-9 8.8-9 8.8z" />
        </svg>
        <span className="hc-tabular">{likeCount}</span>
      </button>
      {error ? <span className="hc-error">{error}</span> : null}
    </div>
  )
}
