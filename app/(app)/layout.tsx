import { cookies } from 'next/headers'
import { optionalUser } from '@/lib/session'
import { listCommunitiesForUser, getMembership, getExploreSpace, getHomeForUser } from '@/lib/communities'
import { getPrefs } from '@/lib/prefs'
import { getEnabledPlugins } from '@/lib/plugins/host'
import { loadResolvedPersonalShell } from '@/lib/personal-plugins'
import { hasSiteDefaultAiConfig } from '@/lib/ai-plugin-gen'
import { isSiteAdmin, publicUser } from '@/lib/users'
import { listInbox } from '@/lib/inbox'
import { Shell } from '@/components/Shell'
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
  const communities = user ? await listCommunitiesForUser(user.username) : []
  const prefs = user ? await getPrefs(user.username) : GUEST_PREFS

  const roles: Record<string, CommunityRole> = {}
  /** Which plugin nav routes the switcher may preserve when changing community. */
  const routes: Record<string, string[]> = {}
  if (user) {
    await Promise.all(
      communities.map(async (community) => {
        const [membership, pluginsResult] = await Promise.all([
          getMembership(community.id, user.username),
          getEnabledPlugins(community.id).catch(() => null),
        ])
        if (membership) roles[community.id] = membership.role
        routes[community.id] = pluginsResult
          ? [
              ...new Set(
                pluginsResult.flatMap((plugin) =>
                  plugin.surfaces.flatMap((surface) => (surface.type === 'nav' ? [surface.route] : [])),
                ),
              ),
            ]
          : []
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
