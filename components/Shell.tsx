'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import type { Space, CommunityRole, Prefs, PublicUser, SpaceBackdropConfig, SpaceSkinConfig } from '@/lib/types'
import type { ResolvedPersonalDock, ResolvedPersonalTab } from '@/lib/personal-plugins'
import { installImageRescue } from '@/lib/image-rescue'
import { triggerWorldTransition, worldKeyOf } from '@/lib/world-transition'
import CommunityPluginFrame from './CommunityPluginFrame'
import { SpacePluginLayers, type SerializedPluginRuntime } from './SpacePluginLayers'
import { GlobalCreatorDialog, type CreatorEditableSpace } from './GlobalCreatorDialog'
import { activeTab, BottomTabs, NAV_TABS } from './BottomTabs'
import { CreatorSparkleIcon, SideNav, type SpaceNavItem } from './SideNav'
import { Avatar } from './Avatar'
import { CommunitySwitcher } from './CommunitySwitcher'
import { MessageBanner } from './MessageBanner'
import { NavCounter } from './NavCounter'
import { ImageLightbox } from './ImageLightbox'
import { SiteAnnouncement } from './SiteAnnouncement'
import { ScrollRestoration } from './ScrollRestoration'
import { RefreshOnReturn } from './RefreshOnReturn'
import { GentleWhisper } from './GentleWhisper'

// Unified HiComu system palette ("雾蓝白纸 + 深海蓝") for Explore / Messages / Me.
const PERSONAL_BG = { light: '#F4F7FA', dark: '#111822' }
const PERSONAL_SURFACE = { light: '#EBF0F6', dark: '#182230' }
const PERSONAL_TEXT = { light: '#162538', dark: '#E2ECF5' }
const PERSONAL_PRIMARY = { light: '#1E3A5F', dark: '#7AA7E0' }
const PERSONAL_PRIMARY_FG = { light: '#F4F7FA', dark: '#0F1722' }

type CssVars = React.CSSProperties & Record<`--hc-${string}`, string>

/**
 * App shell.
 *
 * Two layouts share one navigation model (see NAV_TABS in BottomTabs):
 *   · narrow — top bar with the community switcher, content, bottom tabs;
 *   · wide   — a 200px rail on the left carrying the switcher and the tabs, a slimmer
 *              top bar, and a wider content column. The bottom tabs are hidden by CSS.
 *
 * The switch is a CONTAINER query, not a media query: this app is meant to be embedded
 * in another page's iframe, where the window is wide but our frame is not. Matching on
 * the container keeps the layout honest in both cases (the same trap HC hit).
 *
 * The current community is derived from the URL (`/c/<slug>`) on the client — the
 * server layout can't read the pathname, so the community list is passed in and matched
 * here. This keeps the wallpaper honest even when the "last visited" cookie is stale.
 */
export function Shell({
  user,
  communities,
  roles,
  routes,
  spaceNavItems = {},
  prefs,
  selectedSpaceId,
  exploreSpace = null,
  homeSpace = null,
  isSiteAdmin = false,
  siteAiDefault = { configured: false },
  unreadMessages = 0,
  personalTabs = [],
  personalDocks = [],
  personalSkin = null,
  personalBackdrop = null,
  personalRuntimes = {},
  children,
}: {
  user: PublicUser | null
  communities: Space[]
  roles: Record<string, CommunityRole>
  routes: Record<string, string[]>
  spaceNavItems?: Record<string, SpaceNavItem[]>
  prefs: Prefs
  /** The community chosen in the switcher; DMs wear its colours. */
  selectedSpaceId?: string | null
  /** The site explore Space; `/explore` wears its colours instead of the last community's. */
  exploreSpace?: Space | null
  /** User's personal home Space when created. */
  homeSpace?: Space | null
  /** Whether the signed-in user is a site admin (can edit `/explore`). */
  isSiteAdmin?: boolean
  /** Server-configured default AI summary. */
  siteAiDefault?: { configured: boolean; providerId?: string; model?: string }
  /** Unread conversations/messages (excluding muted) for the nav badge. */
  unreadMessages?: number
  /** User-pinned `shell-tab` personal navigation tabs. */
  personalTabs?: ResolvedPersonalTab[]
  /** User-pinned `shell-dock` persistent floating widgets across all pages. */
  personalDocks?: ResolvedPersonalDock[]
  /** Personal site-wide fallback skin (yields to any space that defines its own skin/backdrop). */
  personalSkin?: SpaceSkinConfig | null
  /** Personal site-wide fallback backdrop (yields to any space that defines its own skin/backdrop). */
  personalBackdrop?: SpaceBackdropConfig | null
  personalRuntimes?: Record<string, SerializedPluginRuntime>
  children: React.ReactNode
}) {
  const pathname = usePathname() || ''
  const router = useRouter()
  const appRef = useRef<HTMLDivElement>(null)
  // Start light so the server HTML and first client render agree; the effect fixes it.
  const [systemDark, setSystemDark] = useState(false)
  const [liveUnread, setLiveUnread] = useState(unreadMessages)
  useEffect(() => {
    setLiveUnread(unreadMessages)
  }, [unreadMessages])
  const knownCommunityIdsKey = communities
    .map((c) => c.id)
    .sort()
    .join(',')
  const knownCommunityIdsRef = useRef(knownCommunityIdsKey)
  knownCommunityIdsRef.current = knownCommunityIdsKey
  const lastRefreshKeyRef = useRef('')
  const [openDockId, setOpenDockId] = useState<string | null>(null)
  const [dockRuntimes, setDockRuntimes] = useState<
    Record<string, { code: string; libs: import('@/lib/types').PluginLibId[]; embedDomains: string[] }>
  >({})
  const [dockErrorId, setDockErrorId] = useState<string | null>(null)
  const pendingOpenDockPluginRef = useRef<string | null>(null)
  const [creatorMode, setCreatorMode] = useState(false)
  const [creatorOpen, setCreatorOpen] = useState(false)
  const [creatorBusy, setCreatorBusy] = useState(false)
  const [spaceCreatorOpen, setSpaceCreatorOpen] = useState(false)
  const [creatorFocus, setCreatorFocus] = useState<{ id: string; name: string } | null>(null)
  const [sideExpanded, setSideExpanded] = useState(false)
  const [rememberedSpaceId, setRememberedSpaceId] = useState<string | null>(selectedSpaceId ?? communities[0]?.id ?? null)
  const [pendingNav, setPendingNav] = useState<{ href: string; spaceId?: string | null } | null>(null)
  const pendingTimerRef = useRef<number | null>(null)
  const [toneVeil, setToneVeil] = useState<{
    dir: 'dark-to-light' | 'light-to-dark'
    seq: number
  } | null>(null)

  function clearPendingTimer() {
    if (pendingTimerRef.current !== null) {
      window.clearTimeout(pendingTimerRef.current)
      pendingTimerRef.current = null
    }
  }

  function startNavigate(href: string, spaceId?: string | null) {
    const targetPath = href.split(/[?#]/)[0] || href
    if (targetPath === pathname && (!spaceId || spaceId === rememberedSpaceId)) return
    clearPendingTimer()
    setPendingNav({ href: targetPath, spaceId })

    // Trigger cross-world curtain with destination metadata when crossing worlds.
    const toWorld = worldKeyOf(targetPath)
    if (toWorld !== worldKeyOf(pathname)) {
      const targetCommunity =
        (spaceId ? communities.find((c) => c.id === spaceId) : null) ??
        communities.find((c) => targetPath === `/c/${c.slug}` || targetPath.startsWith(`/c/${c.slug}/`))
      if (targetCommunity) {
        triggerWorldTransition({
          href: targetPath,
          name: targetCommunity.name,
          iconUrl: targetCommunity.avatarImage ?? null,
          iconColor: targetCommunity.theme.primary,
          iconKind: 'community',
          bgColor: dark ? undefined : targetCommunity.theme.bg,
        })
      } else if (
        homeSpace &&
        (targetPath === `/h/${homeSpace.slug}` || targetPath.startsWith(`/h/${homeSpace.slug}/`))
      ) {
        triggerWorldTransition({
          href: targetPath,
          name: homeSpace.name,
          iconUrl: user?.avatarImage ?? null,
          iconColor: user?.avatarColor ?? homeSpace.theme.primary,
          iconKind: 'home',
          bgColor: dark ? undefined : homeSpace.theme.bg,
        })
      } else if (toWorld === 'site:hicomu') {
        triggerWorldTransition({
          href: targetPath,
          name: 'HiComu',
          iconKind: 'site',
          bgColor: dark ? '#111822' : '#F4F7FA',
          textColor: dark ? '#E2ECF5' : '#162538',
        })
      } else {
        triggerWorldTransition({ href: targetPath })
      }
    }

    pendingTimerRef.current = window.setTimeout(() => {
      setPendingNav(null)
      pendingTimerRef.current = null
    }, 4000)
  }

  useEffect(() => {
    clearPendingTimer()
    setPendingNav(null)
  }, [pathname])

  useEffect(() => () => clearPendingTimer(), [])

  useEffect(() => {
    try {
      const storedExpand = localStorage.getItem('hc-side-expanded')
      if (storedExpand === '1') {
        setSideExpanded(true)
      } else if (storedExpand === null && window.innerWidth >= 1024) {
        setSideExpanded(true)
      }
      const storedCommunityId = localStorage.getItem('hicomu_current_community')
      if (storedCommunityId && communities.some((community) => community.id === storedCommunityId)) {
        setRememberedSpaceId(storedCommunityId)
      }
    } catch {
      // Ignore storage errors.
    }
  }, [communities])

  useEffect(() => {
    if (selectedSpaceId && communities.some((community) => community.id === selectedSpaceId)) {
      setRememberedSpaceId(selectedSpaceId)
    }
  }, [selectedSpaceId, communities])

  function rememberCommunity(spaceId: string) {
    setRememberedSpaceId(spaceId)
    try {
      localStorage.setItem('hicomu_current_community', spaceId)
    } catch {
      // Ignore storage errors.
    }
    const isHttps = typeof window !== 'undefined' && window.location.protocol === 'https:'
    document.cookie = `hicomu_current_community=${encodeURIComponent(spaceId)}; Path=/; ${isHttps ? 'SameSite=None; Secure' : 'SameSite=Lax'}; Max-Age=${30 * 24 * 60 * 60}`
  }

  function toggleSideExpanded() {
    setSideExpanded((prev) => {
      const next = !prev
      try {
        localStorage.setItem('hc-side-expanded', next ? '1' : '0')
      } catch {
        // Ignore storage errors.
      }
      return next
    })
  }

  // 图片兜底（见 lib/image-rescue.ts）：有些内嵌壳只拦 <img>，fetch 仍通。
  // 挂在壳上而不是每个组件里 —— 头像、动态图、聊天图都是裸 <img>，一处覆盖全部。
  useEffect(() => installImageRescue(), [])

  // Hydrate persisted Creation Mode & listen for cross-component open requests.
  useEffect(() => {
    if (!user) return
    try {
      if (localStorage.getItem('hicomu-creator-mode') === '1') {
        setCreatorMode(true)
      }
    } catch {
      // Ignore storage errors.
    }
    const onOpenCreator = (ev: Event) => {
      const detail = (ev as CustomEvent<{ pluginId?: string; pluginName?: string }>).detail
      setCreatorMode(true)
      setCreatorOpen(true)
      try {
        localStorage.setItem('hicomu-creator-mode', '1')
      } catch {
        // Ignore storage errors.
      }
      if (detail?.pluginId && detail?.pluginName) {
        setCreatorFocus({ id: detail.pluginId, name: detail.pluginName })
      }
    }
    window.addEventListener('hicomu:open-creator', onOpenCreator)
    return () => window.removeEventListener('hicomu:open-creator', onOpenCreator)
  }, [user])

  // Auto-open newly mounted dock once router.refresh() brings it into personalDocks.
  useEffect(() => {
    const pendingPluginId = pendingOpenDockPluginRef.current
    if (!pendingPluginId) return
    const found = personalDocks.find((d) => d.pluginId === pendingPluginId)
    if (found) {
      setOpenDockId(found.id)
      pendingOpenDockPluginRef.current = null
    }
  }, [personalDocks])

  // Lazy-load personal dock HTML runtime only when the user actually opens a dock.
  useEffect(() => {
    if (!openDockId) return
    const dock = personalDocks.find((d) => d.id === openDockId)
    if (!dock || dockRuntimes[dock.pluginId]) return
    let cancelled = false
    setDockErrorId(null)
    fetch(`/api/me/personal-plugins/${encodeURIComponent(dock.pluginId)}/runtime`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { code?: string; libs?: import('@/lib/types').PluginLibId[]; embedDomains?: string[] } | null) => {
        if (cancelled) return
        if (data && typeof data.code === 'string') {
          setDockRuntimes((prev) => ({
            ...prev,
            [dock.pluginId]: {
              code: data.code!,
              libs: Array.isArray(data.libs) ? data.libs : [],
              embedDomains: Array.isArray(data.embedDomains) ? data.embedDomains : [],
            },
          }))
        } else {
          setDockErrorId(dock.pluginId)
        }
      })
      .catch(() => {
        if (!cancelled) setDockErrorId(dock.pluginId)
      })
    return () => {
      cancelled = true
    }
  }, [openDockId, personalDocks, dockRuntimes])

  useEffect(() => {
    const onState = (e: Event) => {
      const detail = (e as CustomEvent<{ open?: boolean }>).detail
      if (typeof detail?.open === 'boolean') setSpaceCreatorOpen(detail.open)
    }
    window.addEventListener('hicomu:space-creator-state', onState)
    return () => window.removeEventListener('hicomu:space-creator-state', onState)
  }, [])

  function toggleCreatorMode() {
    if (inLayoutStudio) {
      window.dispatchEvent(new CustomEvent('hicomu:toggle-space-creator'))
      return
    }
    if (creatorMode && !creatorOpen) {
      setCreatorOpen(true)
      return
    }
    setCreatorMode((prev) => {
      const next = !prev
      if (next) setCreatorOpen(true)
      try {
        localStorage.setItem('hicomu-creator-mode', next ? '1' : '0')
      } catch {
        // Ignore storage errors.
      }
      return next
    })
  }

  function openDockByPluginId(pluginId: string) {
    const found = personalDocks.find((d) => d.pluginId === pluginId)
    if (found) {
      setOpenDockId(found.id)
    } else {
      pendingOpenDockPluginRef.current = pluginId
    }
  }

  // Derive editable current space from URL for context-aware Creation Mode.
  let editableSpace: CreatorEditableSpace | null = null
  if (user) {
    const commMatch = /^\/c\/([^/]+)/.exec(pathname)
    if (commMatch) {
      const c = communities.find((x) => x.slug === commMatch[1])
      if (c && (roles[c.id] === 'owner' || roles[c.id] === 'admin')) {
        editableSpace = { id: c.id, name: c.name, kind: 'community' }
      }
    } else if (/^\/h\/([^/]+)/.test(pathname) && homeSpace) {
      const hSlug = /^\/h\/([^/]+)/.exec(pathname)?.[1]
      if (hSlug === homeSpace.slug || hSlug === user.username) {
        editableSpace = { id: homeSpace.id, name: homeSpace.name, kind: 'home' }
      }
    } else if (pathname.startsWith('/explore') && isSiteAdmin && exploreSpace) {
      editableSpace = { id: exploreSpace.id, name: exploreSpace.name, kind: 'explore' }
    }
  }

  // Single global source of truth for smooth cross-tone transitions across ALL pages
  // (dark home <-> light /me <-> light community <-> dark community), avoiding stale
  // sessionStorage state when passing through non-space routes like `/me` or `/messages`.
  useEffect(() => {
    const el = appRef.current
    if (!el) return
    const readTone = (): 'light' | 'dark' => {
      const spaceTone = el.getAttribute('data-space-tone')
      if (spaceTone === 'dark' || spaceTone === 'light') return spaceTone
      return el.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'
    }
    let prevTone = readTone()
    const mountedAt = Date.now()
    let seq = 0
    let timer: number | null = null

    const observer = new MutationObserver(() => {
      const nextTone = readTone()
      if (nextTone === prevTone) return
      const prev = prevTone
      prevTone = nextTone
      // Skip initial system-theme hydration and Studio preview-tab toggling.
      if (Date.now() - mountedAt < 180) return
      if (el.getAttribute('data-space-previewing') === 'true') return
      seq += 1
      const dir = prev === 'dark' && nextTone === 'light' ? 'dark-to-light' : 'light-to-dark'
      setToneVeil({ dir, seq })
      if (timer !== null) window.clearTimeout(timer)
      timer = window.setTimeout(() => setToneVeil(null), 520)
    })
    observer.observe(el, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-space-tone'],
    })
    return () => {
      observer.disconnect()
      if (timer !== null) window.clearTimeout(timer)
    }
  }, [])

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const update = () => setSystemDark(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])

  const effectivePathname = pendingNav?.href ?? pathname
  const slug = effectivePathname.match(/^\/(?:c|messages\/c)\/([^/]+)/)?.[1] ?? null
  const current = slug ? communities.find((community) => community.slug === slug) ?? null : null
  const realSlug = pathname.match(/^\/(?:c|messages\/c)\/([^/]+)/)?.[1] ?? null
  const realCurrent = realSlug ? communities.find((community) => community.slug === realSlug) ?? null : null
  const insideCommunity = Boolean(realSlug) && Boolean(realCurrent)

  // A community page always uses its own theme. 探索 has its own Space theme. Everywhere
  // else — messages, 我的 — the last confirmed community carries its colours, unless no
  // community was chosen. Optimistically follows `pendingNav` so clicking 消息 / 社区
  // pre-renders the destination theme & ambient edge glow on the current page immediately.
  const activeSelectedId = pendingNav?.spaceId ?? rememberedSpaceId ?? selectedSpaceId ?? communities[0]?.id ?? null
  const selected = activeSelectedId
    ? communities.find((community) => community.id === activeSelectedId) ?? communities[0] ?? null
    : null
  const switchSpace = current ?? selected
  const isExplore = effectivePathname === '/explore' || effectivePathname.startsWith('/explore/')
  const inMessageDetail = effectivePathname.startsWith('/messages/')
  const inLayoutStudio = /^\/(?:c\/[^/]+|h\/[^/]+|explore)\/settings\/layout(?:\/|$)/.test(pathname || '')
  const styleSpace = isExplore && exploreSpace ? exploreSpace : switchSpace
  const communityHref = user && switchSpace ? `/c/${switchSpace.slug}` : '/communities'

  // Entering a community confirms it: persist it so the theme & header community name
  // follow on the personal pages (消息 / 探索 / 我的) too, including inside HTTPS iframes.
  useEffect(() => {
    if (!insideCommunity || !realCurrent) return
    if (rememberedSpaceId !== realCurrent.id) {
      rememberCommunity(realCurrent.id)
    }
    if (selectedSpaceId === realCurrent.id) return
    const isHttps = window.location.protocol === 'https:'
    document.cookie = `hicomu_current_community=${encodeURIComponent(realCurrent.id)}; Path=/; ${isHttps ? 'SameSite=None; Secure' : 'SameSite=Lax'}; Max-Age=${30 * 24 * 60 * 60}`
    void fetch('/api/prefs/current-community', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ spaceId: realCurrent.id }),
    }).catch(() => undefined)
  }, [insideCommunity, realCurrent, rememberedSpaceId, selectedSpaceId])

  const dark = prefs.theme === 'dark' || (prefs.theme === 'system' && systemDark)

  // "骨相归系统，天色包整屏":
  // Inside a community page (/c/[slug]) or community group chat (/messages/c/[slug]),
  // that community's theme wraps the whole shell. Outside communities (探索 / 消息 / 我的),
  // HiComu's unified Mist Blue + Deep Sea Blue palette owns the chrome.
  const vars: CssVars = current
    ? {
        '--hc-primary': current.theme.primary,
        '--hc-primary-fg': '#ffffff',
        '--hc-bg': dark ? PERSONAL_BG.dark : current.theme.bg,
        '--hc-surface': dark ? PERSONAL_SURFACE.dark : current.theme.surface,
        '--hc-text': dark ? PERSONAL_TEXT.dark : current.theme.text,
        '--hc-radius': `${current.theme.radius}px`,
      }
    : {
        '--hc-primary': dark ? PERSONAL_PRIMARY.dark : PERSONAL_PRIMARY.light,
        '--hc-primary-fg': dark ? PERSONAL_PRIMARY_FG.dark : PERSONAL_PRIMARY_FG.light,
        '--hc-bg': dark ? PERSONAL_BG.dark : PERSONAL_BG.light,
        '--hc-surface': dark ? PERSONAL_SURFACE.dark : PERSONAL_SURFACE.light,
        '--hc-text': dark ? PERSONAL_TEXT.dark : PERSONAL_TEXT.light,
        '--hc-radius': '14px',
      }

  return (
    <div
      ref={appRef}
      className="hc-app"
      data-theme={dark ? 'dark' : 'light'}
      data-world-transition={prefs.worldTransition === false ? 'off' : 'on'}
      data-density="comfortable"
      data-side-expanded={sideExpanded ? 'true' : 'false'}
      data-personal-chrome={personalSkin?.chromeLayout === 'topbar' ? 'topbar' : undefined}
      style={vars}
    >
      {toneVeil ? (
        <div
          key={toneVeil.seq}
          className={`hc-tone-veil hc-tone-veil-${toneVeil.dir}`}
          aria-hidden="true"
        />
      ) : null}
      {/* Global: a message from anywhere slides down over whatever page you are on.
          Lives above the frame so it is not clipped by the scroll container. */}
      {user ? (
        <MessageBanner
          currentUserId={user.username}
          onUnreadChange={setLiveUnread}
          onCommunitiesSync={(spaceIds) => {
            const nextKey = [...spaceIds].sort().join(',')
            if (nextKey !== knownCommunityIdsRef.current && lastRefreshKeyRef.current !== nextKey) {
              lastRefreshKeyRef.current = nextKey
              router.refresh()
            }
          }}
        />
      ) : null}
      {user ? <NavCounter /> : null}
      <ImageLightbox />
      <ScrollRestoration />
      <RefreshOnReturn />
      {user ? <SiteAnnouncement /> : null}
      {user ? <GentleWhisper enabled={prefs.gentleReminders !== false} /> : null}
      <div className="hc-frame">
        <SideNav
          current={switchSpace}
          communities={communities}
          roles={roles}
          routes={routes}
          spaceNavItems={spaceNavItems}
          homeSpace={homeSpace}
          user={user}
          signedIn={Boolean(user)}
          showExplore={prefs.explore}
          unreadMessages={liveUnread}
          personalTabs={personalTabs}
          activePathname={effectivePathname}
          communityHref={communityHref}
          expanded={sideExpanded}
          onToggleExpand={toggleSideExpanded}
          onSelectCommunity={rememberCommunity}
          onNavigateStart={startNavigate}
          creatorActive={inLayoutStudio ? spaceCreatorOpen : creatorMode}
          creatorBusy={creatorBusy && (!creatorMode || !creatorOpen)}
          onToggleCreator={toggleCreatorMode}
        />
        <div className="hc-col">
          <header className="hc-topbar" data-signed-in={user ? 'true' : 'false'}>
            <div className="hc-topbar-left">
              {/* The switcher is the top bar's job on narrow screens OR when a space skin uses `topbar` chrome. */}
              <span className="hc-topbar-switcher">
                {switchSpace ? (
                  <CommunitySwitcher
                    current={switchSpace}
                    communities={communities}
                    roles={roles}
                    routes={routes}
                    onSelectCommunity={rememberCommunity}
                    onNavigateStart={startNavigate}
                    avatarSize={32}
                  />
                ) : (
                  <span className="hc-brand">HiComu</span>
                )}
              </span>
              <nav className="hc-topbar-nav" aria-label="顶部导航">
                {NAV_TABS.filter((tab) => {
                  if (!prefs.explore && tab.href === '/explore') return false
                  if (!user && (tab.href === '/messages' || tab.href === '/me')) return false
                  return true
                }).map((tab) => {
                  const active = activeTab(effectivePathname) === tab
                  const href = tab.href === '/communities' ? communityHref : tab.href
                  return (
                    <Link
                      key={tab.href}
                      href={href}
                      className={active ? 'hc-topbar-link hc-topbar-link-on' : 'hc-topbar-link'}
                      onClick={(event) => {
                        if (!event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
                          startNavigate(href)
                        }
                      }}
                    >
                      {tab.label}
                    </Link>
                  )
                })}
                {personalTabs.map((pt) => {
                  const on = effectivePathname === pt.href || effectivePathname.startsWith(`${pt.href}/`)
                  return (
                    <Link
                      key={pt.id}
                      href={pt.href}
                      className={on ? 'hc-topbar-link hc-topbar-link-on' : 'hc-topbar-link'}
                      onClick={(event) => {
                        if (!event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
                          startNavigate(pt.href)
                        }
                      }}
                    >
                      {pt.label}
                    </Link>
                  )
                })}
              </nav>
            </div>
            {user ? (
              <div className="hc-topbar-right">
                <button
                  type="button"
                  className={
                    (inLayoutStudio ? spaceCreatorOpen : creatorMode)
                      ? 'hc-topbar-icon-btn hc-topbar-creator-on'
                      : 'hc-topbar-icon-btn'
                  }
                  onClick={toggleCreatorMode}
                  aria-label={
                    creatorBusy && (!creatorMode || !creatorOpen)
                      ? '创作中…'
                      : (inLayoutStudio ? spaceCreatorOpen : creatorMode)
                        ? '关闭创作模式'
                        : '开启创作模式'
                  }
                  aria-pressed={inLayoutStudio ? spaceCreatorOpen : creatorMode}
                  title={
                    creatorBusy && (!creatorMode || !creatorOpen)
                      ? '创作中…'
                      : (inLayoutStudio ? spaceCreatorOpen : creatorMode)
                        ? '关闭创作模式'
                        : '开启创作模式'
                  }
                >
                  <CreatorSparkleIcon />
                  {creatorBusy && (!creatorMode || !creatorOpen) ? (
                    <span className="hc-topbar-creator-dot" aria-hidden="true" />
                  ) : null}
                </button>
                <Link
                  href="/me"
                  className="hc-topbar-avatar-link"
                  aria-label={`前往个人中心：${user.displayName}`}
                  title={user.displayName}
                  onClick={(event) => {
                    if (
                      !event.defaultPrevented &&
                      event.button === 0 &&
                      !event.metaKey &&
                      !event.ctrlKey &&
                      !event.shiftKey &&
                      !event.altKey
                    ) {
                      startNavigate('/me')
                    }
                  }}
                >
                  <Avatar
                    className="hc-topbar-avatar-circle"
                    name={user.displayName}
                    color={user.avatarColor}
                    image={user.avatarImage}
                    size={30}
                  />
                </Link>
              </div>
            ) : (
              <span className="hc-user hc-user-guest">
                <Link href="/login">登录</Link>
                <Link href="/register">注册</Link>
              </span>
            )}
          </header>
          <main className="hc-main">
            {user && (personalSkin || personalBackdrop) ? (
              <SpacePluginLayers
                spaceId={`personal:${user.username}`}
                spaceKind="home"
                skin={personalSkin}
                backdrop={personalBackdrop}
                runtimes={personalRuntimes}
                isPersonalFallback
              >
                {children}
              </SpacePluginLayers>
            ) : (
              children
            )}
          </main>
          {!inMessageDetail ? (
            <BottomTabs
              signedIn={Boolean(user)}
              showExplore={prefs.explore}
              unreadMessages={liveUnread}
              personalTabs={personalTabs}
              activePathname={effectivePathname}
              communityHref={communityHref}
              onNavigateStart={startNavigate}
            />
          ) : null}
        </div>
      </div>
      {user && personalDocks.length > 0 ? (
        <div className="hc-shell-dock-wrap" aria-label="个人常驻挂件">
          {personalDocks.map((dock) => {
            const isOpen = openDockId === dock.id
            return (
              <div key={dock.id} className="hc-shell-dock-item">
                {isOpen ? (
                  <div className="hc-card hc-shell-dock-drawer" role="region" aria-label={dock.label}>
                    <div className="hc-shell-dock-head">
                      <strong>{dock.label}</strong>
                      <button
                        type="button"
                        className="hc-text-button"
                        onClick={() => setOpenDockId(null)}
                      >
                        收起 ✕
                      </button>
                    </div>
                    {dockRuntimes[dock.pluginId] ? (
                      <CommunityPluginFrame
                        html={dockRuntimes[dock.pluginId].code}
                        title={dock.label}
                        spaceId={`personal:${user.username}`}
                        spaceKind="personal"
                        pluginId={dock.pluginId}
                        mode="widget"
                        defaultHeight={dock.defaultHeight}
                        libs={dockRuntimes[dock.pluginId].libs}
                        embedDomains={dockRuntimes[dock.pluginId].embedDomains}
                        instanceConfig={dock.config}
                      />
                    ) : dockErrorId === dock.pluginId ? (
                      <p className="hc-hint" style={{ padding: '12px' }}>挂件加载失败，请稍后重试。</p>
                    ) : (
                      <p className="hc-hint" style={{ padding: '12px' }}>加载挂件中…</p>
                    )}
                  </div>
                ) : null}
                <button
                  type="button"
                  className={`hc-layer-pill${isOpen ? ' hc-layer-pill-active' : ''}`}
                  onClick={() => setOpenDockId(isOpen ? null : dock.id)}
                >
                  {dock.label}
                </button>
              </div>
            )
          })}
        </div>
      ) : null}
      {user && !inLayoutStudio ? (
        <GlobalCreatorDialog
          active={creatorMode}
          open={creatorOpen}
          pathname={pathname}
          editableSpace={editableSpace}
          homeSpaceId={homeSpace?.id ?? null}
          isSiteAdmin={isSiteAdmin}
          siteAiDefault={siteAiDefault}
          focusedPlugin={creatorFocus}
          onFocusPlugin={setCreatorFocus}
          onOpenDockByPluginId={openDockByPluginId}
          onBusyChange={setCreatorBusy}
          onExpand={() => setCreatorOpen(true)}
          onMinimize={() => setCreatorOpen(false)}
          onExitCreatorMode={() => {
            setCreatorMode(false)
            try {
              localStorage.setItem('hicomu-creator-mode', '0')
            } catch {
              // Ignore storage errors.
            }
          }}
        />
      ) : null}
    </div>
  )
}
