import { optionalUser } from '@/lib/session'
import { isSiteAdmin, loadUsers } from '@/lib/users'
import {
  ensureExploreSpace,
  ensureHomeForUser,
  getMembership,
  listCommunitiesForUser,
  loadSpaces,
} from '@/lib/communities'
import {
  currentApprovedVersion,
  currentSiteApprovedVersion,
  effectivePublishTier,
  listCommunityPluginRecords,
  listPublicPluginInstallCounts,
} from '@/lib/community-plugins'
import { loadCommunityManifest } from '@/lib/plugins/host'
import { loadPersonalPlugins } from '@/lib/personal-plugins'
import { BackLink } from '@/components/BackLink'
import {
  PublicPluginLibrary,
  type AuthoredPluginItem,
  type ManageableSpaceItem,
  type PublicPluginItem,
} from '@/components/PublicPluginLibrary'
import type { PluginSurface } from '@/lib/types'

function surfaceKindsOf(surfaces: PluginSurface[]): string[] {
  const out = new Set<string>()
  for (const s of surfaces) {
    if (s.type === 'space-backdrop') out.add('space-backdrop')
    else if (s.type === 'space-overlay') out.add('space-overlay')
    else if (s.type === 'theme-skin') out.add('theme-skin')
    else if (s.type === 'home-widget' || s.type === 'home-module') out.add('home-widget')
    else if (s.type === 'nav') out.add('page')
  }
  if (out.size === 0) out.add('home-widget')
  return [...out]
}

function spaceStudioPath(space: { kind: string; slug: string }): string {
  if (space.kind === 'home') return `/h/${space.slug}/settings/layout`
  if (space.kind === 'explore') return '/explore/settings/layout'
  return `/c/${space.slug}/settings/layout`
}

function spaceViewPath(space: { kind: string; slug: string }): string {
  if (space.kind === 'home') return `/h/${space.slug}`
  if (space.kind === 'explore') return '/explore'
  return `/c/${space.slug}`
}

export default async function PublicPluginsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; spaceId?: string }>
}) {
  const [user, resolvedSearch, records, installCounts, allSpaces, allUsers] = await Promise.all([
    optionalUser(),
    searchParams,
    listCommunityPluginRecords(),
    listPublicPluginInstallCounts(),
    loadSpaces(),
    loadUsers(),
  ])

  const userNames = new Map(allUsers.map((u) => [u.username, u.displayName] as const))
  const spaceById = new Map(allSpaces.map((s) => [s.id, s] as const))
  const viewerIsAdmin = isSiteAdmin(user)

  // Manageable spaces & authored plugins for signed-in user
  const manageableSpaces: ManageableSpaceItem[] = []
  const manageableIds = new Set<string>()
  const authoredPlugins: AuthoredPluginItem[] = []

  if (user) {
    const home = await ensureHomeForUser(user.username, user.displayName)
    const communities = await listCommunitiesForUser(user.username)
    const candidateSpaces = [home]

    const memberships = await Promise.all(
      communities.map((community) => getMembership(community.id, user.username)),
    )
    for (let i = 0; i < communities.length; i++) {
      const m = memberships[i]
      if (m && (m.role === 'owner' || m.role === 'admin' || m.role === 'builder')) {
        candidateSpaces.push(communities[i])
      }
    }
    if (viewerIsAdmin) {
      candidateSpaces.push(await ensureExploreSpace())
    }

    const manifests = await Promise.all(candidateSpaces.map((s) => loadCommunityManifest(s.id)))
    for (let i = 0; i < candidateSpaces.length; i++) {
      const s = candidateSpaces[i]
      const m = manifests[i]
      manageableIds.add(s.id)
      const installed: Record<string, { version: string; enabled: boolean }> = {}
      for (const item of m.plugins) {
        installed[item.id] = { version: item.version, enabled: item.enabled }
      }
      manageableSpaces.push({
        id: s.id,
        name: s.name,
        kind: s.kind,
        studioUrl: spaceStudioPath(s),
        viewUrl: spaceViewPath(s),
        installed,
      })
    }

    for (const record of records) {
      if (record.authorUsername !== user.username && !manageableIds.has(record.originSpaceId)) {
        continue
      }
      const tier = effectivePublishTier(record)
      const pubVer = currentSiteApprovedVersion(record)
      const localVer = currentApprovedVersion(record)
      const pendingVer = record.versions.find((v) => v.status === 'pending') ?? null
      const rejectedVer = [...record.versions].reverse().find((v) => v.status === 'rejected') ?? null
      const origin = spaceById.get(record.originSpaceId)
      authoredPlugins.push({
        id: record.id,
        name: record.manifest.name,
        description: record.manifest.description,
        surfaces: surfaceKindsOf(record.manifest.surfaces),
        originSpaceId: record.originSpaceId,
        originSpaceName: origin?.name ?? '',
        originStudioUrl: origin ? spaceStudioPath(origin) : '/me',
        publishTier: tier,
        localVersion: localVer?.version ?? '',
        publicVersion: pubVer?.version ?? '',
        pendingVersion: pendingVer?.version ?? '',
        lastRejectedNote: !pendingVer && rejectedVer?.note ? rejectedVer.note : '',
        hasUnpublishedLocal: Boolean(
          pubVer && localVer && localVer.version !== pubVer.version && localVer.siteApproved === false,
        ),
        delisted: Boolean(record.delistedAt),
        installCount: installCounts.get(record.id) ?? 0,
        createdAt: record.createdAt,
      })
    }
  }

  // Publicly approved plugins
  const publicPlugins: PublicPluginItem[] = []
  for (const record of records) {
    const pubVer = currentSiteApprovedVersion(record)
    if (!pubVer) continue
    const origin = spaceById.get(record.originSpaceId)
    const canEdit = Boolean(
      user &&
        (viewerIsAdmin ||
          record.authorUsername === user.username ||
          manageableIds.has(record.originSpaceId)),
    )
    publicPlugins.push({
      id: record.id,
      name: record.manifest.name,
      description: record.manifest.description,
      version: pubVer.version,
      authorUsername: record.authorUsername,
      authorName: userNames.get(record.authorUsername) ?? record.authorUsername,
      originName: origin?.name ?? '',
      surfaces: surfaceKindsOf(record.manifest.surfaces),
      permissions: record.manifest.permissions,
      libs: record.manifest.libs ?? [],
      installCount: installCounts.get(record.id) ?? 0,
      updatedAt: pubVer.reviewedAt ?? pubVer.submittedAt ?? record.createdAt,
      forkedFromName: record.forkedFrom?.name ?? null,
      canEdit,
    })
  }

  const personalConfig = user ? await loadPersonalPlugins(user.username) : { tabs: [], docks: [] }
  const recordNameById = new Map(records.map((r) => [r.id, r.manifest.name] as const))
  const resolveName = (id: string) => recordNameById.get(id) ?? id
  const personalTabIds = personalConfig.tabs.filter((t) => t.enabled).map((t) => t.pluginId)
  const personalDockIds = personalConfig.docks.filter((d) => d.enabled).map((d) => d.pluginId)
  const personalTabItems = personalTabIds.map((id) => ({ pluginId: id, name: resolveName(id) }))
  const personalDockItems = personalDockIds.map((id) => ({ pluginId: id, name: resolveName(id) }))
  const personalSkinId = personalConfig.skin?.pluginId ?? personalConfig.backdrop?.pluginId ?? null
  const personalSkinName = personalSkinId ? resolveName(personalSkinId) : null
  const initialTab = resolvedSearch.tab === 'mine' && user ? 'mine' : 'public'

  return (
    <section>
      <div className="hc-page-head">
        <BackLink fallback="/me" label="返回" />
      </div>
      <PublicPluginLibrary
        signedIn={Boolean(user)}
        isSiteAdmin={isSiteAdmin(user)}
        initialTab={initialTab}
        initialSpaceId={resolvedSearch.spaceId}
        publicPlugins={publicPlugins}
        authoredPlugins={authoredPlugins}
        spaces={manageableSpaces}
        personalTabIds={personalTabIds}
        personalDockIds={personalDockIds}
        personalTabItems={personalTabItems}
        personalDockItems={personalDockItems}
        personalSkinId={personalSkinId}
        personalSkinName={personalSkinName}
      />
    </section>
  )
}
