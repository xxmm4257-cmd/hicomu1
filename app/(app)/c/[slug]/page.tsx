import { notFound } from 'next/navigation'
import { requireUser } from '@/lib/session'
import { getCommunityBySlug, getMembership, loadMembers } from '@/lib/communities'
import { loadCommunityManifest, loadSpacePluginRuntimes } from '@/lib/plugins/host'
import { getAnonymousUnreadCount } from '@/lib/plugin-mailbox'
import { spacePluginMap } from '@/lib/community-plugins'
import { communityAccess, joinAccessFor } from '@/lib/visibility'
import { joinPluginForSpace } from '@/lib/joins'
import { getPrefs } from '@/lib/prefs'
import { loadPortalStreams, portalSnapshot, resolvePortalModules } from '@/lib/portal'
import { publishedPortalView } from '@/lib/portal-layout'
import { CommunityHome } from '@/components/CommunityHome'
import { JoinCard, type JoinMode } from '@/components/JoinCard'
import type { SerializedPluginRuntime } from '@/components/SpacePluginLayers'

/** The server knows which join plugin is active; the card only needs its UI shape. */
function toJoinMode(pluginId: string | null): JoinMode {
  return pluginId === 'invite-code' || pluginId === 'join-request' || pluginId === 'open-join'
    ? pluginId
    : 'none'
}

/**
 * Space home (portal). Access rules from the design spec §3.6:
 *   - private + non-member  → 404 (the community's existence stays hidden)
 *   - unlisted + non-member → minimal intro + join card (`?invite=` prefills the code)
 *   - public  + non-member  → minimal intro + join card (full public browse is M5)
 */
export default async function CommunityPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>
  searchParams: Promise<{ invite?: string | string[]; safe?: string | string[] }>
}) {
  const user = await requireUser()
  const { slug } = await params
  const community = await getCommunityBySlug(slug)
  if (!community || community.hiddenAt) notFound()

  const membership = await getMembership(community.id, user.username)
  const access = communityAccess(user, community, membership)
  const joinMode = membership ? 'none' : toJoinMode(await joinPluginForSpace(community.id))

  if (access === 'none') {
    // Private + non-member: only an invite link (`?invite=` with a code) is the
    // capability that reveals the community here — a bare slug still 404s.
    const { invite: privateInvite } = await searchParams
    if (joinAccessFor(community, privateInvite) !== 'join') notFound()
    const code = Array.isArray(privateInvite) ? privateInvite[0] : privateInvite
    return (
      <JoinCard
        spaceId={community.id}
        communityName={community.name}
        intro={community.intro}
        mode={joinMode}
        initialCode={typeof code === 'string' ? code.slice(0, 128) : ''}
        hint="这个社区未公开，需要邀请码才能加入。"
      />
    )
  }

  if (access !== 'member' || !membership) {
    const { invite: rawInvite } = await searchParams
    const invite = Array.isArray(rawInvite) ? rawInvite[0] : rawInvite
    return (
      <JoinCard
        spaceId={community.id}
        communityName={community.name}
        intro={community.intro}
        mode={joinMode}
        initialCode={typeof invite === 'string' ? invite.slice(0, 128) : ''}
        hint="这个社区需要邀请码才能加入。"
      />
    )
  }

  const resolvedSearch = await searchParams
  const safeMode = resolvedSearch.safe === '1'
  const manifest = await loadCommunityManifest(community.id)
  const communityPlugins = await spacePluginMap(community.id, user.username)
  const members = await loadMembers(community.id)
  const prefs = await getPrefs(user.username)
  const hiddenModules = prefs.perSpace[community.id]?.hiddenModules ?? []
  const allModules = resolvePortalModules(manifest, [], 'community', communityPlugins)
  const modules = resolvePortalModules(manifest, hiddenModules, 'community', communityPlugins)
  const blogEnabled = manifest.plugins.some((install) => install.id === 'blog' && install.enabled)
  const streams = await loadPortalStreams({
    community,
    viewer: user,
    membership,
    modules,
  })

  const portal = portalSnapshot(manifest, 'community')
  const published = publishedPortalView(portal, modules)
  const runtimeIds = new Set<string>()
  if (!safeMode) {
    for (const m of published.modules) {
      if (m.mode === 'widget') runtimeIds.add(m.plugin.id)
    }
  }
  const loadedRuntimes =
    runtimeIds.size > 0 ? await loadSpacePluginRuntimes(community.id, runtimeIds) : new Map()
  const pluginRuntimes: Record<string, SerializedPluginRuntime> = {}
  for (const [id, rt] of loadedRuntimes) {
    pluginRuntimes[id] = {
      pluginId: rt.plugin.id,
      name: rt.plugin.name,
      code: rt.code,
      libs: rt.plugin.libs ?? [],
      embedDomains: rt.plugin.embedDomains ?? [],
    }
  }

  const pluginBadges: Record<string, number> = {}
  const mailboxPluginIds = new Set<string>()
  for (const m of published.modules) {
    if (m.plugin.permissions.includes('mailbox.anon')) {
      mailboxPluginIds.add(m.plugin.id)
    }
  }
  await Promise.all(
    [...mailboxPluginIds].map(async (pid) => {
      try {
        const unread = await getAnonymousUnreadCount({
          spaceId: community.id,
          pluginId: pid,
          viewer: user.username,
        })
        if (unread > 0) pluginBadges[pid] = unread
      } catch {
        // Non-critical badge lookup; ignore transient errors.
      }
    }),
  )

  return (
    <CommunityHome
      community={community}
      membership={membership}
      memberCount={members.length}
      modules={published.modules}
      allModules={allModules}
      layouts={published.layout === 'grid' ? portal.layouts : undefined}
      contentAlign={portal.contentAlign}
      streams={streams}
      prefs={prefs}
      blogEnabled={blogEnabled}
      pluginRuntimes={pluginRuntimes}
      pluginBadges={pluginBadges}
      safeMode={safeMode}
    />
  )
}
