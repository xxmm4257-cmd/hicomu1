'use client'

import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import type { BlogPoolItem } from '@/lib/blog-republish'

/**
 * "从博客池添加" on a space's blog index. The pool is fetched only when the dialog opens;
 * picking a blog attaches that same article here instead of copying it into a new one.
 */
export function BlogPoolPicker({
  spaceId,
  spaceName,
}: {
  spaceId: string
  spaceName: string
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [items, setItems] = useState<BlogPoolItem[]>([])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [query, setQuery] = useState('')

  async function openPool() {
    setOpen(true)
    setLoading(true)
    setError('')
    setSelected(new Set())
    setQuery('')
    try {
      const res = await fetch(`/api/blog/pool?targetSpaceId=${encodeURIComponent(spaceId)}`)
      const data = (await res.json().catch(() => null)) as
        | { items?: BlogPoolItem[]; message?: string }
        | null
      if (!res.ok || !Array.isArray(data?.items)) {
        throw new Error(data?.message || '博客池读取失败')
      }
      setItems(data.items)
    } catch (err) {
      setError((err as Error).message || '博客池读取失败')
    } finally {
      setLoading(false)
    }
  }

  function close() {
    if (busy) return
    setOpen(false)
    setError('')
  }

  function toggle(item: BlogPoolItem) {
    if (item.here) return
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(item.originalId)) next.delete(item.originalId)
      else next.add(item.originalId)
      return next
    })
  }

  async function attach() {
    const picked = items.filter((item) => selected.has(item.originalId))
    if (picked.length === 0) return
    setBusy(true)
    setError('')
    try {
      const res = await fetch('/api/blog/pool/attach', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          targetSpaceId: spaceId,
          items: picked.map((item) => ({
            spaceId: item.sourceSpaceId,
            contentId: item.contentId,
          })),
        }),
      })
      const data = (await res.json().catch(() => null)) as
        | { attached?: number; message?: string }
        | null
      if (!res.ok) throw new Error(data?.message || '挂载失败')
      if (!data?.attached) throw new Error('这些博客已经在当前空间里了')
      setOpen(false)
      router.refresh()
    } catch (err) {
      setError((err as Error).message || '挂载失败')
    } finally {
      setBusy(false)
    }
  }

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    if (!keyword) return items
    return items.filter((item) => {
      const haystack = [
        item.title ?? '',
        item.excerpt,
        ...item.locations.map((location) => location.name),
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(keyword)
    })
  }, [items, query])

  return (
    <>
      <button
        type="button"
        className="hc-button hc-button-secondary hc-pool-trigger"
        aria-haspopup="dialog"
        onClick={openPool}
      >
        从博客池添加
      </button>

      {open ? (
        <div
          className="hc-pool-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) close()
          }}
        >
          <div
            className="hc-pool-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="hc-pool-title"
          >
            <div className="hc-pool-head">
              <div>
                <h2 id="hc-pool-title">博客池</h2>
                <p className="hc-pool-hint">
                  选几篇已有的博客挂到「{spaceName}」。新建的博客仍留在创建它的地方。
                </p>
              </div>
              <button
                type="button"
                className="hc-pool-close"
                aria-label="关闭"
                onClick={close}
                disabled={busy}
              >
                ×
              </button>
            </div>

            <input
              className="hc-input hc-pool-search"
              type="search"
              value={query}
              placeholder="搜索标题、正文或位置"
              onChange={(event) => setQuery(event.target.value)}
            />

            <div className="hc-pool-list">
              {loading ? (
                <p className="hc-pool-state">正在读取…</p>
              ) : error && items.length === 0 ? (
                <p className="hc-pool-state">{error}</p>
              ) : filtered.length === 0 ? (
                <p className="hc-pool-state">
                  {items.length === 0
                    ? '博客池里还没有其它博客。先去写一篇吧。'
                    : '没有匹配的博客。'}
                </p>
              ) : (
                filtered.map((item) => {
                  const checked = selected.has(item.originalId)
                  const visibleLocations = item.locations
                    .filter((location) => location.visible)
                    .map((location) => location.name)
                  return (
                    <label
                      key={item.originalId}
                      className={`hc-pool-row${checked ? ' is-selected' : ''}${
                        item.here ? ' is-here' : ''
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={item.here || busy}
                        onChange={() => toggle(item)}
                      />
                      <span className="hc-pool-row-main">
                        <span className="hc-pool-row-title">
                          {item.title || '无标题'}
                          {item.here ? (
                            <span className="hc-pool-chip">
                              {item.hereVisible ? '已在这里' : '已在这里（隐藏）'}
                            </span>
                          ) : null}
                        </span>
                        {item.excerpt ? (
                          <span className="hc-pool-row-excerpt">{item.excerpt}</span>
                        ) : null}
                        <span className="hc-pool-row-meta">
                          {visibleLocations.join(' · ')}
                        </span>
                      </span>
                    </label>
                  )
                })
              )}
            </div>

            <div className="hc-pool-foot">
              <span className="hc-pool-foot-note">
                {error && items.length > 0 ? error : `已选 ${selected.size} 篇`}
              </span>
              <span className="hc-pool-actions">
                <button type="button" className="hc-text-button" onClick={close} disabled={busy}>
                  取消
                </button>
                <button
                  type="button"
                  className="hc-button"
                  onClick={attach}
                  disabled={busy || selected.size === 0}
                >
                  {busy ? '挂载中…' : `挂到「${spaceName}」`}
                </button>
              </span>
            </div>
          </div>
        </div>
      ) : null}
    </>
  )
}
