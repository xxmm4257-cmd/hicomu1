'use client'

import { useCallback, useEffect, useState, type ReactNode } from 'react'

export interface ExploreBookPageDef {
  num: number
  code: string
  title: string
}

export const EXPLORE_BOOK_PAGES: readonly ExploreBookPageDef[] = [
  { num: 1, code: '01', title: '扉页' },
  { num: 2, code: '02', title: '目录' },
  { num: 3, code: '03', title: '选段' },
  { num: 4, code: '04', title: '末页' },
] as const

export function clampExplorePage(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isFinite(n)) return 1
  return Math.min(4, Math.max(1, Math.floor(n)))
}

function isEditableElement(el: Element | null): boolean {
  if (!el || !(el instanceof HTMLElement)) return false
  const tag = el.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (el.isContentEditable) return true
  return Boolean(el.closest('[contenteditable="true"]'))
}

/**
 * Single-screen 4-page book shell for /explore:
 * - Renders exactly one page at a time (01 扉页 / 02 目录 / 03 选段 / 04 末页).
 * - Syncs active page with `?page=1..4` via history.replaceState.
 * - Supports ArrowLeft / ArrowRight keyboard turning (auto-disabled inside inputs).
 * - 180ms lightweight opacity + translateX transition (no 3D flip).
 */
export function ExploreBookPager({
  initialPage,
  pages,
}: {
  initialPage: number
  pages: [ReactNode, ReactNode, ReactNode, ReactNode]
}) {
  const [page, setPage] = useState<number>(() => clampExplorePage(initialPage))
  const [dir, setDir] = useState<'next' | 'prev' | 'none'>('none')

  const goToPage = useCallback((nextRaw: number) => {
    const target = clampExplorePage(nextRaw)
    setPage((cur) => {
      if (target === cur) return cur
      setDir(target > cur ? 'next' : 'prev')
      if (typeof window !== 'undefined') {
        const url = new URL(window.location.href)
        url.searchParams.set('page', String(target))
        window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
      }
      return target
    })
  }, [])

  // Sync if user navigates via browser history.
  useEffect(() => {
    function onPopState() {
      const params = new URLSearchParams(window.location.search)
      const fromUrl = clampExplorePage(params.get('page') ?? 1)
      setDir('none')
      setPage(fromUrl)
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  // Keyboard ArrowLeft / ArrowRight page turning (disabled while typing).
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
      if (isEditableElement(document.activeElement) || isEditableElement(event.target as Element | null)) {
        return
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        goToPage(page - 1)
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        goToPage(page + 1)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [goToPage, page])

  const meta = EXPLORE_BOOK_PAGES[page - 1]
  const animClass =
    dir === 'next' ? 'is-turn-next' : dir === 'prev' ? 'is-turn-prev' : 'is-turn-idle'

  return (
    <div className="hc-book-pager-shell">
      <div className="hc-book-viewport">
        <div
          key={page}
          className={`hc-book-page-panel hc-book-page-${page} ${animClass}`}
          role="region"
          aria-label={`${meta.code} ${meta.title}`}
        >
          {pages[page - 1]}
        </div>
      </div>

      <nav className="hc-book-pager-bar" aria-label="探索页码导航">
        <button
          type="button"
          className="hc-book-pager-step"
          disabled={page <= 1}
          onClick={() => goToPage(page - 1)}
        >
          <span aria-hidden="true">←</span>
          <span>上一页</span>
        </button>

        <div className="hc-book-pager-center">
          <span className="hc-book-pager-status hc-tabular">
            {meta.code} / 04 · {meta.title}
          </span>
          <span className="hc-book-pager-sep" aria-hidden="true">
            |
          </span>
          <div className="hc-book-pager-jumps" role="tablist" aria-label="跳转页码">
            {EXPLORE_BOOK_PAGES.map((item) => {
              const active = item.num === page
              return (
                <button
                  key={item.num}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  title={`${item.code} · ${item.title}`}
                  className={`hc-book-pager-num hc-tabular${active ? ' is-active' : ''}`}
                  onClick={() => goToPage(item.num)}
                >
                  {item.code}
                </button>
              )
            })}
          </div>
        </div>

        <button
          type="button"
          className="hc-book-pager-step"
          disabled={page >= 4}
          onClick={() => goToPage(page + 1)}
        >
          <span>下一页</span>
          <span aria-hidden="true">→</span>
        </button>
      </nav>
    </div>
  )
}
