import { notFound } from 'next/navigation'
import { requireUser } from '@/lib/session'
import { getCommunityBySlug, getMembership, loadMembers, loadSpaces } from '@/lib/communities'
import {
  currentApprovedVersion,
  effectivePublishTier,
  listCommunityPluginRecords,
  manifestForVersion,
} from '@/lib/community-plugins'
import { isCommunityPluginId } from '@/lib/plugin-catalog'
import { listInvites, listJoinRequests } from '@/lib/joins'
import { joinPluginId, loadCommunityManifest } from '@/lib/plugins/host'
import { listReports } from '@/lib/reports'
import { isSiteAdmin, loadUsers } from '@/lib/users'
import { CommunitySettings } from '@/components/CommunitySettings'
import { BackLink } from '@/components/BackLink'

/**
 * Space 管理后台. Owner/admin only — everyone else gets the same 404 as a bad slug, so
 * the page's existence (and the invite codes it loads) never leaks to a member.
 *
 * Invite codes are read here unconditionally because the gate above has already run. The
 * client component receives them only from this already-gated render.
 */
export default async function SettingsPage({ params }: { params: Promise<{ slug: string }> }) {
  const user = await requireUser()
  const { slug } = await params
  const community = await getCommunityBySlug(slug)
  if (!community || community.hiddenAt) notFound()

  const membership = await getMembership(community.id, user.username)
  if (!membership || (membership.role !== 'owner' && membership.role !== 'admin')) notFound()

  // One users read, joined in memory — `findUser` per member would re-read users.json N times.
  const users = new Map((await loadUsers()).map((entry) => [entry.username, entry]))
  const members = (await loadMembers(community.id)).map((member) => ({
    ...member,
    displayName: users.get(member.username)?.displayName ?? member.username,
  }))

  const manifest = await loadCommunityManifest(community.id)

  // The active join plugin drives which join section the settings page shows. A manifest
  // with no usable join install renders the queue but no active mode; switching fixes it.
  let activeJoinPlugin = ''
  try {
    activeJoinPlugin = joinPluginId(manifest)
  } catch {
    activeJoinPlugin = ''
  }
  const joinRequests = (await listJoinRequests(community.id)).map((request) => ({
    ...request,
    displayName: users.get(request.username)?.displayName ?? request.username,
  }))

  // Show all community/personal/public plugins installed in this community so admins can
  // enable, disable, upgrade, or uninstall them without loading the entire public catalog.
  const [records, spaces] = await Promise.all([
    listCommunityPluginRecords(),
    loadSpaces(),
  ])
  const recordById = new Map(records.map((record) => [record.id, record] as const))
  const spaceNames = new Map(spaces.map((space) => [space.id, space.name] as const))
  const pluginLibrary = manifest.plugins.flatMap((install) => {
    if (!isCommunityPluginId(install.id)) return []
    const record = recordById.get(install.id)
    if (!record || record.delistedAt) return []
    const tier = effectivePublishTier(record)
    const publicOnly = tier === 'site' && record.originSpaceId !== community.id
    const resolved = manifestForVersion(record, undefined, { publicOnly })
    const latestVersion =
      resolved?.version ?? currentApprovedVersion(record)?.version ?? install.version
    const meta = resolved ?? record.manifest
    return [
      {
        id: install.id,
        name: meta.name,
        description: meta.description,
        version: latestVersion,
        authorName: users.get(record.authorUsername)?.displayName ?? record.authorUsername,
        originName: spaceNames.get(record.originSpaceId) ?? '',
        tier,
        installed: true,
        enabled: install.enabled,
        installedVersion: install.autoUpdate === true ? latestVersion : install.version,
        updatable: install.autoUpdate !== true && install.version !== latestVersion,
      },
    ]
  })

  return (
    <section>
      <div className="hc-page-head">
        <BackLink fallback={`/c/${community.slug}`} label={community.name} />
      </div>
      <h1 className="hc-page-title">设置</h1>
      <CommunitySettings
        community={community}
        role={membership.role}
        inviteCodes={await listInvites(community.id)}
        joinPluginId={activeJoinPlugin}
        joinRequests={joinRequests}
        members={members}
        reports={await listReports(community.id)}
        siteAdmin={isSiteAdmin(user)}
        pluginLibrary={pluginLibrary}
      />
    </section>
  )
}
