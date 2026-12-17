'use client'

import { useEffect, useRef } from 'react'
import { usePathname } from 'next/navigation'

/**
 * The app scrolls inside `.hc-main`, not the window, so the browser's own back/forward
 * scroll restoration does nothing for lists. Save scrollTop per URL and restore it only
 * for a history traversal (popstate); a normal link navigation still starts at the top.
 */
const PREFIX = 'hicomu-scroll:'

function read(key: string): number | null {
  try {
    const raw = sessionStorage.getItem(PREFIX + key)
    const value = raw === null ? NaN : Number(raw)
    return Number.isFinite(value) ? value : null
  } catch {
    return null
  }
}

function write(key: string, value: number): void {
  try {
    sessionStorage.setItem(PREFIX + key, String(Math.max(0, Math.round(value))))
  } catch {
    // Storage unavailable: losing scroll restoration is better than breaking navigation.
  }
}

export function ScrollRestoration() {
  const pathname = usePathname() || ''
  const currentKey = useRef(pathname + (typeof window === 'undefined' ? '' : window.location.search))
  const scrollTop = useRef(0)
  const restoreNext = useRef(false)
  /** True from the click/back that leaves a page until the new route has committed. */
  const navigating = useRef(false)

  useEffect(() => {
    const main = document.querySelector<HTMLElement>('.hc-main')
    if (!main) return
    let frame = 0
    const onScroll = () => {
      // During a route transition the new (often shorter) page clamps scrollTop and
      // fires a scroll event. That is not the reader scrolling the old page; writing it
      // would destroy the saved list position before we get a chance to restore it.
      if (navigating.current) return
      scrollTop.current = main.scrollTop
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        write(currentKey.current, main.scrollTop)
      })
    }
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      const target = event.target as Element | null
      const anchor = target?.closest('a')
      const back = target?.closest('.hc-back')
      if (!anchor && !back) return
      if (anchor) {
        if (anchor.target === '_blank' || anchor.hasAttribute('download')) return
        const href = anchor.getAttribute('href')
        if (!href || href.startsWith('#')) return
        let url: URL
        try {
          url = new URL(href, window.location.href)
        } catch {
          return
        }
        if (url.origin !== window.location.origin) return
        if (url.pathname === window.location.pathname && url.search === window.location.search) return
      }
      navigating.current = true
      scrollTop.current = main.scrollTop
      write(currentKey.current, main.scrollTop)
    }
    main.addEventListener('scroll', onScroll, { passive: true })
    document.addEventListener('click', onClick, true)
    return () => {
      main.removeEventListener('scroll', onScroll)
      document.removeEventListener('click', onClick, true)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [])

  useEffect(() => {
    const onPopState = () => {
      const main = document.querySelector<HTMLElement>('.hc-main')
      if (main) write(currentKey.current, main.scrollTop)
      navigating.current = true
      restoreNext.current = true
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  useEffect(() => {
    const main = document.querySelector<HTMLElement>('.hc-main')
    if (!main) return
    // Link/back navigation already captured the outgoing position; only a programmatic
    // route change needs this fallback.
    if (!navigating.current) write(currentKey.current, scrollTop.current)
    const nextKey = pathname + window.location.search
    const target = restoreNext.current ? read(nextKey) : null
    const hash = restoreNext.current ? '' : window.location.hash
    restoreNext.current = false
    // Two frames: the first lets the route commit, the second lets fixed-aspect covers
    // settle before we set the final position.
    const first = requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (hash && hash.length > 1) {
          let element: HTMLElement | null = null
          try {
            element = document.getElementById(decodeURIComponent(hash.slice(1)))
          } catch {
            element = document.getElementById(hash.slice(1))
          }
          if (element) {
            element.scrollIntoView({ block: 'center', behavior: 'smooth' })
            scrollTop.current = main.scrollTop
            return
          }
        }
        main.scrollTop = target ?? 0
        scrollTop.current = main.scrollTop
      })
    })
    currentKey.current = nextKey
    navigating.current = false
    return () => cancelAnimationFrame(first)
  }, [pathname])

  return null
}
