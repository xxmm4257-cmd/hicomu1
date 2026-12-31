'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import type { ResolvedPersonalTab } from '@/lib/personal-plugins'
import type { CommunityRole, PublicUser, Space } from '@/lib/types'
import { Avatar } from './Avatar'
import { activeTab, NAV_TABS, NavIcon } from './BottomTabs'
import { CommunitySwitcher } from './CommunitySwitcher'
import { NewYearCountdown } from './NewYearCountdown'

export interface SpaceNavItem {
  id: string
  label: string
  route: string
  icon: string
}

function SidebarToggleIcon() {
  return (
    <svg
      width="17"
      height="17"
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

function SubNavIcon({ kind }: { kind: string }) {
  const p = {
    width: 15,
    height: 15,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.75,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  }
  switch (kind) {
    case 'portal':
      return (
        <svg {...p}>
          <rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
          <rect x="13.5" y="3.5" width="7" height="7" rx="1.5" />
          <rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
          <rect x="13.5" y="13.5" width="7" height="7" rx="1.5" />
        </svg>
      )
    case 'chat':
      return (
        <svg {...p}>
          <path d="M21 15a2 2 0 0 1-2 2H8l-4 3V5a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2z" />
        </svg>
      )
    case 'blog':
      return (
        <svg {...p}>
          <path d="M5 4h11l3 3v13H5z" />
          <path d="M9 10h6M9 14h6M9 18h4" />
        </svg>
      )
    case 'qa':
      return (
        <svg {...p}>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M9.5 9.5a2.5 2.5 0 0 1 4.8.8c0 1.6-2.3 2-2.3 3.4" />
          <circle cx="12" cy="17" r=".6" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'feed':
      return (
        <svg {...p}>
          <path d="M4 7h16M4 12h12M4 17h8" />
        </svg>
      )
    case 'programs':
      return (
        <svg {...p}>
          <path d="m9 8-4 4 4 4M15 8l4 4-4 4" />
        </svg>
      )
    case 'layout':
      return (
        <svg {...p}>
          <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
          <path d="M3.5 10h17M10.5 10v9.5" />
        </svg>
      )
    case 'settings':
      return (
        <svg {...p}>
          <circle cx="12" cy="12" r="3" />
          <path d="M12 3.5v2M12 18.5v2M4.9 6.5l1.6 1.2M17.5 16.3l1.6 1.2M3.5 12h2M18.5 12h2M4.9 17.5l1.6-1.2M17.5 7.7l1.6-1.2" />
        </svg>
      )
    case 'home':
      return (
        <svg {...p}>
          <path d="M4 10.5 12 4l8 6.5V19.5a1 1 0 0 1-1 1h-5v-5.5h-4v5.5H5a1 1 0 0 1-1-1z" />
        </svg>
      )
    default:
      return (
        <svg {...p}>
          <rect x="4.5" y="4.5" width="15" height="15" rx="3" />
          <path d="M9 12h6" />
        </svg>
      )
  }
}

function isPlainClick(event: React.MouseEvent<HTMLAnchorElement>): boolean {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  )
}

/**
 * Collapsible wide-screen workspace rail with a fixed left icon axis:
 * every top-level icon and avatar stays locked to the exact same X position while the
 * rail width expands/collapses smoothly around it (zero horizontal jump).
 * When expanded, the active community's enabled modules appear directly underneath
 * so members jump between 主页 / 群聊 / 博客 / 问答 / 动态 in a single click.
 */
export function SideNav({
  current,
  communities,
  roles,
  routes,
  spaceNavItems = {},
  homeSpace = null,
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
  spaceNavItems?: Record<string, SpaceNavItem[]>
  homeSpace?: Space | null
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

  const currentRole = current ? roles[current.id] : undefined
  const currentModules = current ? spaceNavItems[current.id] ?? [] : []
  const isAdmin = currentRole === 'owner' || currentRole === 'admin'
  const isBuilder = currentRole === 'builder'
  const spaceBase = current ? `/c/${current.slug}` : ''
  const chatBase = current ? `/messages/c/${current.slug}` : ''
  const inCurrentCommunity = Boolean(
    spaceBase &&
      (currentPath === spaceBase ||
        currentPath.startsWith(`${spaceBase}/`) ||
        currentPath === chatBase ||
        currentPath.startsWith(`${chatBase}/`)),
  )
  const homeHref = user ? `/h/${homeSpace?.slug ?? user.username}` : ''
  const onOwnHome = Boolean(homeHref && (currentPath === homeHref || currentPath.startsWith(`${homeHref}/`)))

  return (
    <nav
      className="hc-side"
      data-expanded={expanded ? 'true' : 'false'}
      aria-label="主导航"
      onClick={(event) => {
        if (
          (event.target as Element | null)?.closest(
            'a, button, [role="dialog"], [role="menu"], .hc-sheet-backdrop, .hc-switcher-popover, .hc-switcher-dismiss',
          )
        )
          return
        onToggleExpand?.()
      }}
    >
      <div className="hc-side-head">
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
                  avatarSize={30}
                />
              ) : (
                <Link
                  href="/communities"
                  className="hc-side-brand"
                  onClick={(event) => {
                    if (isPlainClick(event)) onNavigateStart?.('/communities')
                  }}
                >
                  <span className="hc-side-brand-mark" aria-hidden="true">
                    H
                  </span>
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
                className="hc-side-space-avatar"
                name={current.name}
                color={current.theme.primary}
                image={current.avatarImage}
                size={30}
              />
            ) : (
              <span className="hc-side-brand-mark" aria-hidden="true">
                H
              </span>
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

        {expanded && signedIn && current && inCurrentCommunity ? (
          <div className="hc-side-section" aria-label={`${current.name} 模块导航`}>
            <div className="hc-side-section-label">{current.name}</div>
            <div className="hc-side-subitems">
              <Link
                href={spaceBase}
                className={
                  currentPath === spaceBase
                    ? 'hc-side-subitem hc-side-subitem-on'
                    : 'hc-side-subitem'
                }
                aria-current={currentPath === spaceBase ? 'page' : undefined}
                onClick={(event) => {
                  if (isPlainClick(event)) onNavigateStart?.(spaceBase, current.id)
                }}
              >
                <span className="hc-side-subitem-icon">
                  <SubNavIcon kind="portal" />
                </span>
                <span className="hc-side-subitem-label">主页</span>
              </Link>

              {currentModules.map((mod) => {
                const isChat = mod.route === 'chat'
                const href = isChat ? `/messages/c/${current.slug}` : `${spaceBase}/${mod.route}`
                const on = currentPath === href || currentPath.startsWith(`${href}/`)
                return (
                  <Link
                    key={mod.route}
                    href={href}
                    className={on ? 'hc-side-subitem hc-side-subitem-on' : 'hc-side-subitem'}
                    aria-current={on ? 'page' : undefined}
                    onClick={(event) => {
                      if (isPlainClick(event)) onNavigateStart?.(href, current.id)
                    }}
                  >
                    <span className="hc-side-subitem-icon">
                      <SubNavIcon kind={mod.icon} />
                    </span>
                    <span className="hc-side-subitem-label">{mod.label}</span>
                  </Link>
                )
              })}

              {isAdmin || isBuilder ? (
                <>
                  <Link
                    href={`${spaceBase}/settings/layout`}
                    className={
                      currentPath.startsWith(`${spaceBase}/settings/layout`)
                        ? 'hc-side-subitem hc-side-subitem-on'
                        : 'hc-side-subitem hc-side-subitem-muted'
                    }
                    onClick={(event) => {
                      if (isPlainClick(event))
                        onNavigateStart?.(`${spaceBase}/settings/layout`, current.id)
                    }}
                  >
                    <span className="hc-side-subitem-icon">
                      <SubNavIcon kind="layout" />
                    </span>
                    <span className="hc-side-subitem-label">布局与装扮</span>
                  </Link>
                  {isAdmin ? (
                    <Link
                      href={`${spaceBase}/settings`}
                      className={
                        currentPath === `${spaceBase}/settings`
                          ? 'hc-side-subitem hc-side-subitem-on'
                          : 'hc-side-subitem hc-side-subitem-muted'
                      }
                      onClick={(event) => {
                        if (isPlainClick(event))
                          onNavigateStart?.(`${spaceBase}/settings`, current.id)
                      }}
                    >
                      <span className="hc-side-subitem-icon">
                        <SubNavIcon kind="settings" />
                      </span>
                      <span className="hc-side-subitem-label">空间管理</span>
                    </Link>
                  ) : null}
                </>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>

      <div className="hc-side-foot">
        {user ? (
          <>
            <NewYearCountdown
              variant="sidebar"
              expanded={expanded}
              onNavigateStart={(href) => onNavigateStart?.(href)}
            />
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
            >
              <span className="hc-side-item-icon">
                <CreatorSparkleIcon />
                {creatorBusy ? <span className="hc-side-creator-dot" aria-hidden="true" /> : null}
              </span>
              <span className="hc-side-item-label">{creatorLabel}</span>
            </button>
            <div className="hc-side-user-row">
              <Link
                href="/me"
                className="hc-side-item hc-side-user-item"
                aria-label={`前往个人中心：${user.displayName}`}
                title={expanded ? undefined : user.displayName}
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
                    size={28}
                  />
                </span>
                <span className="hc-side-user-meta">
                  <span className="hc-side-user-name">{user.displayName}</span>
                  <span className="hc-side-user-sub">{roleSubtitle}</span>
                </span>
              </Link>
              {expanded && homeHref ? (
                <Link
                  href={homeHref}
                  className={
                    onOwnHome ? 'hc-side-home-btn hc-side-home-btn-on' : 'hc-side-home-btn'
                  }
                  aria-label="进入我的家"
                  title="我的家"
                  onClick={(event) => {
                    if (isPlainClick(event)) onNavigateStart?.(homeHref)
                  }}
                >
                  <SubNavIcon kind="home" />
                </Link>
              ) : null}
            </div>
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
