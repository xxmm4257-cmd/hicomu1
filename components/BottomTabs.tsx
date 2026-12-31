'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import type { ResolvedPersonalTab } from '@/lib/personal-plugins'

export type NavTab = {
  href: string
  label: string
  icon: 'community' | 'messages' | 'explore' | 'me' | 'plugin'
  match: (pathname: string) => boolean
}

export function NavIcon({ icon }: { icon: NavTab['icon'] }) {
  const p = {
    width: 20,
    height: 20,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  }
  switch (icon) {
    case 'community':
      return <svg {...p}><path d="M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-5v-6h-4v6H5a1 1 0 0 1-1-1z" /></svg>
    case 'messages':
      return <svg {...p}><path d="M4 5.5h16v11H9l-5 3z" /></svg>
    case 'explore':
      return <svg {...p}><circle cx="12" cy="12" r="8.5" /><path d="m15.5 8.5-2 5-5 2 2-5z" /></svg>
    case 'me':
      return <svg {...p}><circle cx="12" cy="8" r="3.5" /><path d="M5 20c.8-3.6 3.5-5.5 7-5.5s6.2 1.9 7 5.5" /></svg>
    case 'plugin':
      return <svg {...p}><rect x="4" y="4" width="7" height="7" rx="1.5" /><rect x="13" y="4" width="7" height="7" rx="1.5" /><rect x="4" y="13" width="7" height="7" rx="1.5" /><rect x="13" y="13" width="7" height="7" rx="1.5" /></svg>
  }
}

/**
 * The single source of navigation truth, shared by the bottom tabs (narrow) and the
 * sidebar (wide). Both render from this list so the active state can never disagree
 * between the two layouts — a second copy of the matching rules would drift the moment
 * a new route lands.
 */
export const NAV_TABS: NavTab[] = [
  {
    href: '/communities',
    label: '社区',
    icon: 'community',
    match: (pathname) =>
      pathname === '/communities' ||
      pathname.startsWith('/communities/') ||
      pathname.startsWith('/c/'),
  },
  {
    href: '/messages',
    label: '消息',
    icon: 'messages',
    match: (pathname) => pathname === '/messages' || pathname.startsWith('/messages/'),
  },
  {
    href: '/explore',
    label: '探索',
    icon: 'explore',
    match: (pathname) =>
      pathname === '/explore' ||
      pathname.startsWith('/explore/') ||
      pathname === '/roam' ||
      pathname.startsWith('/roam/'),
  },
  {
    href: '/me',
    label: '我的',
    icon: 'me',
    match: (pathname) =>
      pathname === '/me' || (pathname.startsWith('/me/') && !pathname.startsWith('/me/p/')),
  },
]

export function activeTab(pathname: string): NavTab | null {
  return NAV_TABS.find((tab) => tab.match(pathname)) ?? null
}

function isPlainClick(event: React.MouseEvent<HTMLAnchorElement>): boolean {
  return !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
}

/**
 * Three persistent tabs, narrow screens only. They stay mounted for the whole `(app)`
 * lifetime; wide screens hide them via CSS and show the sidebar instead.
 */
export function BottomTabs({
  signedIn = true,
  showExplore = true,
  unreadMessages = 0,
  personalTabs = [],
  activePathname,
  communityHref,
  onNavigateStart,
}: {
  signedIn?: boolean
  showExplore?: boolean
  unreadMessages?: number
  personalTabs?: ResolvedPersonalTab[]
  activePathname?: string
  communityHref?: string
  onNavigateStart?: (href: string) => void
}) {
  const pathname = usePathname() || ''
  const currentPath = activePathname ?? pathname
  const active = activeTab(currentPath)
  const tabs = NAV_TABS.filter((tab) => {
    if (!showExplore && tab.href === '/explore') return false
    if (!signedIn && (tab.href === '/messages' || tab.href === '/me')) return false
    return true
  })
  return (
    <nav className="hc-tabs" aria-label="主导航">
      {tabs.map((tab) => {
        const on = tab === active
        const href = tab.href === '/communities' && communityHref ? communityHref : tab.href
        return (
          <Link
            key={tab.href}
            href={href}
            className={on ? 'hc-tab hc-tab-active' : 'hc-tab'}
            aria-current={on ? 'page' : undefined}
            data-tour={`nav-${tab.icon}`}
            onClick={(event) => {
              if (isPlainClick(event)) onNavigateStart?.(href)
            }}
          >
            <NavIcon icon={tab.icon} />
            <span>{tab.label}</span>
            {tab.href === '/messages' && unreadMessages > 0 ? (
              <span className="hc-tab-badge">{unreadMessages > 99 ? '99+' : unreadMessages}</span>
            ) : null}
          </Link>
        )
      })}
      {personalTabs.slice(0, 2).map((pt) => {
        const on = currentPath === pt.href || currentPath.startsWith(`${pt.href}/`)
        return (
          <Link
            key={pt.id}
            href={pt.href}
            className={on ? 'hc-tab hc-tab-active' : 'hc-tab'}
            aria-current={on ? 'page' : undefined}
            onClick={(event) => {
              if (isPlainClick(event)) onNavigateStart?.(pt.href)
            }}
          >
            <NavIcon icon="plugin" />
            <span>{pt.label}</span>
          </Link>
        )
      })}
    </nav>
  )
}
