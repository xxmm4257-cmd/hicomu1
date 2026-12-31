'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'

export interface BookmarkNavItem {
  id: string
  label: string
}

/**
 * Minimal edge bookmark strip protruding slightly outside the book page margin.
 * Highlights the active section with a 2px accent strip and tucks "随机串门" into a
 * slim "随手翻一页" ribbon bookmark.
 */
export function ExploreBookmarks({
  items,
  showRoam,
}: {
  items: BookmarkNavItem[]
  showRoam: boolean
}) {
  const [activeId, setActiveId] = useState<string>(items[0]?.id ?? '')

  useEffect(() => {
    if (items.length === 0) return
    const elements = items
      .map((item) => document.getElementById(item.id))
      .filter((el): el is HTMLElement => Boolean(el))
    if (elements.length === 0) return

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)
        if (visible.length > 0 && visible[0].target.id) {
          setActiveId(visible[0].target.id)
        }
      },
      { rootMargin: '-18% 0px -65% 0px', threshold: 0 },
    )
    for (const el of elements) observer.observe(el)
    return () => observer.disconnect()
  }, [items])

  function jumpTo(id: string) {
    const el = document.getElementById(id)
    if (!el) return
    setActiveId(id)
    el.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  return (
    <nav className="hc-book-bookmarks" aria-label="电子书签导航">
      <div className="hc-book-bookmarks-inner">
        {items.map((item) => {
          const active = activeId === item.id
          return (
            <button
              key={item.id}
              type="button"
              className={`hc-book-bookmark${active ? ' is-active' : ''}`}
              aria-current={active ? 'location' : undefined}
              onClick={() => jumpTo(item.id)}
            >
              <span>{item.label}</span>
            </button>
          )
        })}
        {showRoam ? (
          <Link href="/roam" className="hc-book-bookmark hc-book-bookmark-ribbon">
            <span>随手翻一页</span>
            <span className="hc-book-bookmark-arrow" aria-hidden="true">
              →
            </span>
          </Link>
        ) : null}
      </div>
    </nav>
  )
}
