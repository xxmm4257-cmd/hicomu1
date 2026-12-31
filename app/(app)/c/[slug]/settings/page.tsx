import { notFound } from 'next/navigation'
import { requireUser } from '@/lib/session'
import { getCommunityBySlug, getMembership, loadMembers } from '@/lib/communities'
import { listInvites, listJoinRequests } from '@/lib/joins'
import { joinPluginId, loadCommunityManifest } from '@/lib/plugins/host'
import { listReports } from '@/lib/reports'
import { loadUsers } from '@/lib/users'
import { CommunitySettings } from '@/components/CommunitySettings'
import { BackLink } from '@/components/BackLink'

/**
 * Community Space Management (governance only: Join & Invites, Members, Reports).
 * Layout, theme, plugins, and template export live in `/c/<slug>/settings/layout`.
 * Owner/admin only — everyone else gets the same 404 as a bad slug.
 */
export default async function SettingsPage({ params }: { params: Promise<{ slug: string }> }) {
  const user = await requireUser()
  const { slug } = await params
  const community = await getCommunityBySlug(slug)
  if (!community || community.hiddenAt) notFound()

  const membership = await getMembership(community.id, user.username)
  if (!membership || (membership.role !== 'owner' && membership.role !== 'admin')) notFound()

  const [usersList, rawMembers, manifest, rawJoinRequests, inviteCodes, reports] = await Promise.all([
    loadUsers(),
    loadMembers(community.id),
    loadCommunityManifest(community.id),
    listJoinRequests(community.id),
    listInvites(community.id),
    listReports(community.id),
  ])
  const users = new Map(usersList.map((entry) => [entry.username, entry]))
  const members = rawMembers.map((member) => ({
    ...member,
    displayName: users.get(member.username)?.displayName ?? member.username,
  }))
  const joinRequests = rawJoinRequests.map((request) => ({
    ...request,
    displayName: users.get(request.username)?.displayName ?? request.username,
  }))

  let activeJoinPlugin = ''
  try {
    activeJoinPlugin = joinPluginId(manifest)
  } catch {
    activeJoinPlugin = ''
  }

  return (
    <section>
      <div className="hc-page-head">
        <BackLink fallback={`/c/${community.slug}`} label={community.name} />
      </div>
      <h1 className="hc-page-title">空间管理</h1>
      <CommunitySettings
        community={community}
        role={membership.role}
        inviteCodes={inviteCodes}
        joinPluginId={activeJoinPlugin}
        joinRequests={joinRequests}
        members={members}
        reports={reports}
      />
    </section>
  )
}
