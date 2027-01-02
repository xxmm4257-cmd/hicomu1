'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { normalizeUserTag, USER_TAG_MAX_LEN, USER_TAGS_MAX } from '@/lib/user-tags'

/**
 * Inline personal tag strip inside the `/me` Hero card.
 *
 * When empty, shows a quiet dashed tactile capsule hinting that users can add custom
 * personal tags (used in semi-anonymous roaming cards and anonymous letters).
 * Adding/removing tags persists directly through `PATCH /api/auth/me`.
 */
export function PersonalTagEditor({ initialTags }: { initialTags: string[] }) {
  const [tags, setTags] = useState<string[]>(initialTags)
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [fade, setFade] = useState<'none' | 'left' | 'right' | 'both'>('none')
  const [suggestions, setSuggestions] = useState<Array<{ text: string; origin: 'site' | 'preset' }>>([])
  const [loadingSuggest, setLoadingSuggest] = useState(false)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const rowRef = useRef<HTMLDivElement | null>(null)
  const router = useRouter()

  async function loadSuggestions(excludeList: string[]) {
    if (loadingSuggest) return
    setLoadingSuggest(true)
    try {
      const qs = new URLSearchParams({ limit: '5' })
      if (excludeList.length > 0) qs.set('exclude', excludeList.join(','))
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
      // Non-fatal: users can always type their own tag directly.
    } finally {
      setLoadingSuggest(false)
    }
  }

  function syncFade() {
    const el = rowRef.current
    if (!el) {
      setFade('none')
      return
    }
    const maxScroll = el.scrollWidth - el.clientWidth
    if (maxScroll <= 2) {
      setFade('none')
      return
    }
    const hasLeft = el.scrollLeft > 2
    const hasRight = el.scrollLeft < maxScroll - 2
    setFade(hasLeft && hasRight ? 'both' : hasRight ? 'right' : hasLeft ? 'left' : 'none')
  }

  useEffect(() => {
    setTags(initialTags)
  }, [initialTags])

  useEffect(() => {
    if (adding) {
      inputRef.current?.focus()
      if (suggestions.length === 0) {
        void loadSuggestions(tags)
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adding])

  useEffect(() => {
    const el = rowRef.current
    if (!el) {
      setFade('none')
      return
    }
    const onWheel = (event: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth) return
      if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
        event.preventDefault()
        el.scrollLeft += event.deltaY
      }
    }
    const onScroll = () => syncFade()
    const ro = new ResizeObserver(() => syncFade())
    ro.observe(el)
    el.addEventListener('wheel', onWheel, { passive: false })
    el.addEventListener('scroll', onScroll, { passive: true })
    syncFade()
    return () => {
      ro.disconnect()
      el.removeEventListener('wheel', onWheel)
      el.removeEventListener('scroll', onScroll)
    }
  }, [tags.length, adding])

  async function persist(nextTags: string[], prevTags: string[]): Promise<boolean> {
    setSaving(true)
    setError('')
    try {
      const res = await fetch('/api/auth/me', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tags: nextTags }),
      })
      if (!res.ok) {
        let msg = '保存失败，请稍后再试'
        try {
          const data = (await res.json()) as { message?: unknown }
          if (typeof data.message === 'string' && data.message) msg = data.message
        } catch {
          // Non-JSON response — keep fallback.
        }
        setTags(prevTags)
        setError(msg)
        return false
      }
      const data = (await res.json()) as { user?: { tags?: unknown } }
      if (Array.isArray(data.user?.tags)) {
        setTags(data.user.tags.filter((item): item is string => typeof item === 'string'))
      }
      router.refresh()
      return true
    } catch {
      setTags(prevTags)
      setError('网络异常，请稍后再试')
      return false
    } finally {
      setSaving(false)
    }
  }

  async function addSpecificTag(rawTag: string) {
    if (saving) return
    const normalized = normalizeUserTag(rawTag)
    if (!normalized) return
    if (tags.length >= USER_TAGS_MAX) {
      setError(`最多添加 ${USER_TAGS_MAX} 个个人 tag`)
      return
    }
    if (tags.some((item) => item.toLowerCase() === normalized.toLowerCase())) {
      setError('已经有这个 tag 了')
      return
    }
    const prev = tags
    const next = [...tags, normalized]
    setTags(next)
    setSuggestions((cur) => cur.filter((s) => s.text.toLowerCase() !== normalized.toLowerCase()))
    requestAnimationFrame(() => {
      if (rowRef.current) {
        rowRef.current.scrollLeft = rowRef.current.scrollWidth
        syncFade()
      }
    })
    const ok = await persist(next, prev)
    if (ok && next.length >= USER_TAGS_MAX) {
      setAdding(false)
    }
  }

  async function commitDraft() {
    if (saving) return
    const normalized = normalizeUserTag(draft)
    if (!normalized) {
      setDraft('')
      setAdding(false)
      setError('')
      return
    }
    if (tags.length >= USER_TAGS_MAX) {
      setError(`最多添加 ${USER_TAGS_MAX} 个个人 tag`)
      return
    }
    if (tags.some((item) => item.toLowerCase() === normalized.toLowerCase())) {
      setError('已经有这个 tag 了')
      return
    }
    const prev = tags
    const next = [...tags, normalized]
    setTags(next)
    setDraft('')
    setSuggestions((cur) => cur.filter((s) => s.text.toLowerCase() !== normalized.toLowerCase()))
    requestAnimationFrame(() => {
      if (rowRef.current) {
        rowRef.current.scrollLeft = rowRef.current.scrollWidth
        syncFade()
      }
    })
    const ok = await persist(next, prev)
    if (ok) {
      if (next.length >= USER_TAGS_MAX) {
        setAdding(false)
      } else {
        inputRef.current?.focus()
      }
    }
  }

  async function removeTag(target: string) {
    if (saving) return
    const prev = tags
    const next = tags.filter((item) => item !== target)
    setTags(next)
    await persist(next, prev)
  }

  function closeEditor() {
    setAdding(false)
    setDraft('')
    setError('')
  }

  const normalizedDraft = normalizeUserTag(draft)
  const canAddMore = tags.length < USER_TAGS_MAX

  return (
    <div
      className={`hc-me-tags${adding ? ' is-editing' : ''}${tags.length === 0 ? ' is-empty' : ''}`}
      aria-label="个人 tag"
    >
      {tags.length > 0 ? (
        <div ref={rowRef} className="hc-me-tags-row" data-fade={fade}>
          {tags.map((tag) => (
            <span key={tag} className="hc-me-tag-chip">
              <span className="hc-me-tag-hash" aria-hidden="true">#</span>
              <span className="hc-me-tag-text">{tag}</span>
              <button
                type="button"
                className="hc-me-tag-remove"
                disabled={saving}
                onClick={() => void removeTag(tag)}
                aria-label={`移除个人 tag ${tag}`}
                title="移除"
              >
                ×
              </button>
            </span>
          ))}
        </div>
      ) : null}

      <div className="hc-me-tags-action">
        {adding ? (
          <span className="hc-me-tag-composer">
            <input
              ref={inputRef}
              type="text"
              className="hc-me-tag-input"
              value={draft}
              maxLength={USER_TAG_MAX_LEN}
              disabled={saving}
              placeholder="输入 tag，回车添加"
              aria-label="输入自定义个人 tag"
              onChange={(event) => {
                setDraft(event.target.value)
                if (error) setError('')
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  void commitDraft()
                } else if (event.key === 'Escape') {
                  event.preventDefault()
                  closeEditor()
                }
              }}
            />
            <button
              type="button"
              className="hc-me-tag-commit"
              disabled={saving || !normalizedDraft}
              onClick={() => void commitDraft()}
            >
              {saving ? '…' : '添加'}
            </button>
            <button
              type="button"
              className="hc-me-tag-cancel"
              disabled={saving}
              onClick={closeEditor}
              aria-label="收起个人 tag 输入框"
            >
              ×
            </button>
          </span>
        ) : tags.length === 0 ? (
          <button
            type="button"
            className="hc-me-tag-empty"
            onClick={() => {
              setError('')
              setAdding(true)
            }}
          >
            <span className="hc-me-tag-empty-plus" aria-hidden="true">+</span>
            <span className="hc-me-tag-empty-label">添加个人 tag</span>
          </button>
        ) : canAddMore ? (
          <button
            type="button"
            className="hc-me-tag-add"
            onClick={() => {
              setError('')
              setAdding(true)
            }}
            aria-label="添加个人 tag"
            title="添加自定义个人 tag"
          >
            <span aria-hidden="true">+</span>
            <span>tag</span>
          </button>
        ) : null}
      </div>

      {adding && canAddMore ? (
        <div className="hc-me-tag-suggest-tray" role="region" aria-label="站内参考 tag">
          <span className="hc-tag-suggest-label">参考</span>
          <div className="hc-tag-suggest-list">
            {suggestions.map((item) => (
              <button
                key={item.text}
                type="button"
                className="hc-tag-suggest-chip"
                disabled={saving}
                onClick={() => void addSpecificTag(item.text)}
              >
                <span aria-hidden="true">+</span>
                <span>{item.text}</span>
              </button>
            ))}
          </div>
          <button
            type="button"
            className="hc-tag-suggest-reroll"
            disabled={loadingSuggest || saving}
            onClick={() => void loadSuggestions([...tags, ...suggestions.map((s) => s.text)])}
          >
            {loadingSuggest ? '…' : '换一批'}
          </button>
        </div>
      ) : null}

      {error ? (
        <p className="hc-me-tag-note is-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}
