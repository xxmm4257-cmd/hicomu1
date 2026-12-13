'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import type { ResolvedPersonalTab } from '@/lib/personal-plugins'
import type { CommunityRole, PublicUser, Space } from '@/lib/types'
import { Avatar } from './Avatar'
import { activeTab, NAV_TABS, NavIcon } from './BottomTabs'
import { CommunitySwitcher } from './CommunitySwitcher'

function SidebarToggleIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3.5" y="4.5" width="17" height="15" rx="3" />
      <path d="M9.5 4.5v15" />
    </svg>
  )
}

export function CreatorSparkleIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 3l2.1 5.9L20 11l-5.9 2.1L12 19l-2.1-5.9L4 11l5.9-2.1L12 3z" />
    </svg>
  )
}

function isPlainClick(event: React.MouseEvent<HTMLAnchorElement>): boolean {
  return !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
}

/**
 * Gemini-inspired collapsible wide-screen rail with a fixed left icon axis:
 * every icon and avatar stays locked to the exact same X position while the
 * rail width expands/collapses smoothly around it (zero horizontal jump).
 */
export function SideNav({
  current,
  communities,
  roles,
  routes,
  user = null,
  signedIn = true,
  showExplore = true,
  unreadMessages = 0,
  personalTabs = [],
  activePathname,
  communityHref,
  expanded = false,
  onToggleExpand,
  onSelectCommunity,
  onNavigateStart,
  creatorActive = false,
  creatorBusy = false,
  onToggleCreator,
}: {
  current: Space | null
  communities: Space[]
  roles: Record<string, CommunityRole>
  routes: Record<string, string[]>
  user?: PublicUser | null
  signedIn?: boolean
  showExplore?: boolean
  unreadMessages?: number
  personalTabs?: ResolvedPersonalTab[]
  activePathname?: string
  communityHref?: string
  expanded?: boolean
  onToggleExpand?: () => void
  onSelectCommunity?: (spaceId: string) => void
  onNavigateStart?: (href: string, spaceId?: string | null) => void
  creatorActive?: boolean
  creatorBusy?: boolean
  onToggleCreator?: () => void
}) {
  const pathname = usePathname() || ''
  const currentPath = activePathname ?? pathname
  const active = activeTab(currentPath)
  const tabs = NAV_TABS.filter((tab) => {
    if (!showExplore && tab.href === '/explore') return false
    if (!signedIn && (tab.href === '/messages' || tab.href === '/me')) return false
    return true
  })

  const creatorLabel = creatorBusy ? '创作中…' : '创作模式'
  const creatorTitle = creatorBusy ? '创作中…' : creatorActive ? '关闭创作模式' : '开启创作模式'
  const roleSubtitle = user
    ? user.siteRole === 'owner'
      ? '站长'
      : user.siteRole === 'admin'
        ? '管理员'
        : `@${user.username}`
    : ''

  return (
    <nav
      className="hc-side"
      data-expanded={expanded ? 'true' : 'false'}
      aria-label="主导航"
      onClick={(event) => {
        if ((event.target as Element | null)?.closest('a, button, [role="dialog"], [role="menu"], .hc-sheet-backdrop, .hc-switcher-popover, .hc-switcher-dismiss')) return
        onToggleExpand?.()
      }}
    >
      <div className="hc-side-head" data-tour="nav-switcher">
        {expanded ? (
          <>
            <div className="hc-side-head-main">
              {current ? (
                <CommunitySwitcher
                  current={current}
                  communities={communities}
                  roles={roles}
                  routes={routes}
                  onSelectCommunity={onSelectCommunity}
                  onNavigateStart={onNavigateStart}
                  avatarSize={32}
                />
              ) : (
                <Link
                  href="/communities"
                  className="hc-side-brand"
                  onClick={(event) => {
                    if (isPlainClick(event)) onNavigateStart?.('/communities')
                  }}
                >
                  <span className="hc-side-brand-mark" aria-hidden="true">H</span>
                  <span className="hc-side-brand-text">HiComu</span>
                </Link>
              )}
            </div>
            <button
              type="button"
              className="hc-side-toggle"
              onClick={onToggleExpand}
              aria-label="收起侧栏"
              aria-expanded={true}
              title="收起侧栏"
            >
              <SidebarToggleIcon />
            </button>
          </>
        ) : (
          <button
            type="button"
            className="hc-side-avatar-trigger"
            onClick={onToggleExpand}
            aria-label={current ? `展开侧栏（当前社区：${current.name}）` : '展开侧栏'}
            aria-expanded={false}
            title={current ? `展开侧栏 · ${current.name}` : '展开侧栏'}
          >
            {current ? (
              <Avatar
                className="hc-side-avatar-circle"
                name={current.name}
                color={current.theme.primary}
                image={current.avatarImage}
                size={32}
              />
            ) : (
              <span className="hc-side-brand-mark" aria-hidden="true">H</span>
            )}
          </button>
        )}
      </div>

      <div className="hc-side-scroll">
        <div className="hc-side-items">
          {tabs.map((tab) => {
            const on = tab === active
            const href = tab.href === '/communities' && communityHref ? communityHref : tab.href
            return (
              <Link
                key={tab.href}
                href={href}
                className={on ? 'hc-side-item hc-side-item-on' : 'hc-side-item'}
                aria-current={on ? 'page' : undefined}
                aria-label={tab.label}
                title={expanded ? undefined : tab.label}
                data-tour={`nav-${tab.icon}`}
                onClick={(event) => {
                  if (isPlainClick(event)) onNavigateStart?.(href)
                }}
              >
                <span className="hc-side-item-icon">
                  <NavIcon icon={tab.icon} />
                </span>
                <span className="hc-side-item-label">{tab.label}</span>
                {tab.href === '/messages' && unreadMessages > 0 ? (
                  <span className="hc-tab-badge">
                    {unreadMessages > 99 ? '99+' : unreadMessages}
                  </span>
                ) : null}
              </Link>
            )
          })}
          {personalTabs.map((pt) => {
            const on = currentPath === pt.href || currentPath.startsWith(`${pt.href}/`)
            return (
              <Link
                key={pt.id}
                href={pt.href}
                className={on ? 'hc-side-item hc-side-item-on' : 'hc-side-item'}
                aria-current={on ? 'page' : undefined}
                aria-label={pt.label}
                title={expanded ? undefined : pt.label}
                onClick={(event) => {
                  if (isPlainClick(event)) onNavigateStart?.(pt.href)
                }}
              >
                <span className="hc-side-item-icon">
                  <NavIcon icon="plugin" />
                </span>
                <span className="hc-side-item-label">{pt.label}</span>
              </Link>
            )
          })}
        </div>
      </div>

      <div className="hc-side-foot">
        {user ? (
          <>
            <button
              type="button"
              className={
                creatorActive
                  ? 'hc-side-item hc-side-foot-creator hc-side-foot-creator-on'
                  : 'hc-side-item hc-side-foot-creator'
              }
              onClick={onToggleCreator}
              aria-label={creatorTitle}
              aria-pressed={creatorActive}
              title={expanded ? undefined : creatorTitle}
              data-tour="nav-creator"
            >
              <span className="hc-side-item-icon">
                <CreatorSparkleIcon />
                {creatorBusy ? <span className="hc-side-creator-dot" aria-hidden="true" /> : null}
              </span>
              <span className="hc-side-item-label">{creatorLabel}</span>
            </button>
            <Link
              href="/me"
              className="hc-side-item hc-side-user-item"
              aria-label={`前往个人中心：${user.displayName}`}
              title={expanded ? undefined : user.displayName}
              data-tour="nav-user"
              onClick={(event) => {
                if (isPlainClick(event)) onNavigateStart?.('/me')
              }}
            >
              <span className="hc-side-item-icon">
                <Avatar
                  className="hc-side-avatar-circle"
                  name={user.displayName}
                  color={user.avatarColor}
                  image={user.avatarImage}
                  size={30}
                />
              </span>
              <span className="hc-side-user-meta">
                <span className="hc-side-user-name">{user.displayName}</span>
                <span className="hc-side-user-sub">{roleSubtitle}</span>
              </span>
            </Link>
          </>
        ) : (
          <Link
            href="/login"
            className="hc-side-item"
            aria-label="登录 / 注册"
            title={expanded ? undefined : '登录 / 注册'}
          >
            <span className="hc-side-item-icon">
              <NavIcon icon="me" />
            </span>
            <span className="hc-side-item-label">登录 / 注册</span>
          </Link>
        )}
      </div>
    </nav>
  )
}
