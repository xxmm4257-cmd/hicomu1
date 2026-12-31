import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { optionalUser } from '@/lib/session'
import { listCommunitiesForUser, getMembership, getExploreSpace, getHomeForUser } from '@/lib/communities'
import { getPrefs } from '@/lib/prefs'
import { getEnabledPlugins, loadCommunityManifest } from '@/lib/plugins/host'
import { loadResolvedPersonalShell } from '@/lib/personal-plugins'
import { hasSiteDefaultAiConfig } from '@/lib/ai-plugin-gen'
import { isSiteAdmin, publicUser } from '@/lib/users'
import { listInbox } from '@/lib/inbox'
import { Shell } from '@/components/Shell'
import type { SpaceNavItem } from '@/components/SideNav'
import type { CommunityRole, Prefs } from '@/lib/types'

const GUEST_PREFS: Prefs = {
  theme: 'system',
  density: 'comfortable',
  explore: true,
  perSpace: {},
}

/**
 * Server shell for the main screens. It no longer requires a session: guests can walk
 * the shell (社区 feed / 消息 / 我的), while each page decides what a guest may see.
 * The selected-community cookie is passed down so DMs can wear that community's colours
 * even though the DM URL itself is personal.
 */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await optionalUser()
  if (!user) {
    redirect('/')
  }
  const communities = await listCommunitiesForUser(user.username)
  const prefs = await getPrefs(user.username)

  const roles: Record<string, CommunityRole> = {}
  /** Which plugin nav routes the switcher may preserve when changing community. */
  const routes: Record<string, string[]> = {}
  /** Enabled module navigation items per community for direct wide-screen sidebar access. */
  const spaceNavItems: Record<string, SpaceNavItem[]> = {}
  if (user) {
    await Promise.all(
      communities.map(async (community) => {
        const [membership, pluginsResult, manifest] = await Promise.all([
          getMembership(community.id, user.username),
          getEnabledPlugins(community.id).catch(() => null),
          loadCommunityManifest(community.id).catch(() => null),
        ])
        if (membership) roles[community.id] = membership.role
        const pluginById = new Map((pluginsResult ?? []).map((plugin) => [plugin.id, plugin]))
        const allNavRoutes = new Set<string>()
        if (pluginsResult) {
          for (const plugin of pluginsResult) {
            for (const surface of plugin.surfaces) {
              if (surface.type === 'nav') allNavRoutes.add(surface.route)
            }
          }
        }
        routes[community.id] = [...allNavRoutes]

        // Only expose modules that are actually mounted on the community portal (never
        // background/unmounted plugins or pure skin/backdrop/overlay layers).
        const mountedOrder: string[] = manifest?.portal?.modules?.length
          ? manifest.portal.modules.map((mod) => mod.pluginId)
          : (manifest?.layout ?? [])
        const navItems: SpaceNavItem[] = []
        const seenRoutes = new Set<string>()
        for (const pluginId of mountedOrder) {
          const plugin = pluginById.get(pluginId)
          if (!plugin) continue
          const navSurface = plugin.surfaces.find((surface) => surface.type === 'nav')
          if (!navSurface || navSurface.type !== 'nav' || seenRoutes.has(navSurface.route)) continue
          seenRoutes.add(navSurface.route)
          const matchedModule = manifest?.portal?.modules?.find((mod) => mod.pluginId === pluginId)
          navItems.push({
            id: plugin.id,
            label: matchedModule?.title?.trim() || navSurface.label || plugin.name,
            route: navSurface.route,
            icon: plugin.icon || plugin.id,
          })
        }
        spaceNavItems[community.id] = navItems
      }),
    )
  }

  // The explore page is its own Space with its own colours; the shell cannot read the
  // pathname, so it receives the theme here and switches on `/explore` client-side.
  const exploreSpace = await getExploreSpace()
  const cookieSpaceId = (await cookies()).get('hicomu_current_community')?.value ?? null
  const selectedSpaceId =
    (cookieSpaceId && communities.some((community) => community.id === cookieSpaceId)
      ? cookieSpaceId
      : communities[0]?.id) ?? null
  const unreadMessages = user
    ? (await listInbox(user.username)).reduce((sum, c) => (c.muted ? sum : sum + c.unread), 0)
    : 0
  const personalShell = user
    ? await loadResolvedPersonalShell(user.username)
    : { tabs: [], docks: [], skin: null, backdrop: null, runtimes: {} }
  const homeSpace = user ? await getHomeForUser(user.username) : null
  const adminFlag = user ? isSiteAdmin(user) : false
  const siteAiDefault = hasSiteDefaultAiConfig()

  return (
    <Shell
      user={user ? publicUser(user) : null}
      communities={communities}
      roles={roles}
      routes={routes}
      spaceNavItems={spaceNavItems}
      prefs={prefs}
      selectedSpaceId={selectedSpaceId}
      exploreSpace={exploreSpace}
      homeSpace={homeSpace}
      isSiteAdmin={adminFlag}
      siteAiDefault={siteAiDefault}
      unreadMessages={unreadMessages}
      personalTabs={personalShell.tabs}
      personalDocks={personalShell.docks}
      personalSkin={personalShell.skin}
      personalBackdrop={personalShell.backdrop}
      personalRuntimes={personalShell.runtimes}
    >
      {children}
    </Shell>
  )
}
