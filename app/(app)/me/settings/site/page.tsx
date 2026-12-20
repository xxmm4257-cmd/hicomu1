import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requireUser } from '@/lib/session'
import { isSiteAdmin, listSiteAdmins, loadUsers } from '@/lib/users'
import { listSiteInvites } from '@/lib/site-invites'
import { loadSpaces } from '@/lib/communities'
import {
  currentSiteApprovedVersion,
  effectivePublishTier,
  listCommunityPluginRecords,
} from '@/lib/community-plugins'
import { BackLink } from '@/components/BackLink'
import { SiteAdminPanel } from '@/components/SiteAdminPanel'
import { SiteStatsPanel } from '@/components/SiteStatsPanel'
import { SiteDiscoveryPanel } from '@/components/SiteDiscoveryPanel'
import { PluginReviewPanel } from '@/components/PluginReviewPanel'
import { AnnouncementEditor } from '@/components/AnnouncementEditor'
import { SiteFeedbackPanel } from '@/components/SiteFeedbackPanel'
import { SiteGovernancePanel } from '@/components/SiteGovernancePanel'
import { computeSiteStats } from '@/lib/site-stats'
import { listDiscoveryAdminRows } from '@/lib/community-discovery'
import { getAnnouncement } from '@/lib/announcement'
import { listFeedback } from '@/lib/feedback'
import { getGovernanceSnapshot } from '@/lib/governance'

/** Site management: invite codes for every site admin, admin editing for the owner. */
export default async function SiteSettingsPage() {
  const user = await requireUser()
  if (!isSiteAdmin(user)) notFound()

  const now = Date.now()
  const [invites, admins, records, spaces, users, stats, announcement, discoveryRows, feedbackItems, governance] = await Promise.all([
    listSiteInvites(),
    listSiteAdmins(),
    listCommunityPluginRecords(),
    loadSpaces(),
    loadUsers(),
    computeSiteStats(now),
    getAnnouncement(),
    listDiscoveryAdminRows(),
    listFeedback(),
    user.siteRole === 'owner' ? getGovernanceSnapshot(50) : Promise.resolve(null),
  ])
  const spaceNames = new Map(spaces.map((space) => [space.id, space.name] as const))
  const userNames = new Map(users.map((entry) => [entry.username, entry.displayName] as const))
  const pluginRows = records
    .filter(
      (record) =>
        effectivePublishTier(record) === 'site' ||
        record.versions.some((version) => version.status === 'pending'),
    )
    .map((record) => ({
      id: record.id,
      name: record.manifest.name,
      description: record.manifest.description,
      authorName: userNames.get(record.authorUsername) ?? record.authorUsername,
      originName: spaceNames.get(record.originSpaceId) ?? '',
      approvedVersion: currentSiteApprovedVersion(record)?.version ?? '',
      pending: record.versions
        .filter((version) => version.status === 'pending')
        .map((version) => ({ version: version.version, submittedAt: version.submittedAt })),
      delisted: Boolean(record.delistedAt),
    }))
    .sort((a, b) => Number(b.pending.length > 0) - Number(a.pending.length > 0))
  return (
    <section>
      <div className="hc-page-head">
        <BackLink fallback="/me/settings" label="设置" />
      </div>
      <h1 className="hc-page-title">站点管理</h1>
      <SiteStatsPanel stats={stats} />
      {governance ? <SiteGovernancePanel initial={governance} /> : null}
      <SiteDiscoveryPanel initial={discoveryRows} />
      <section className="hc-card">
        <h2 className="hc-section-title">探索页</h2>
        <p className="hc-hint">编排全站公开内容页的模块、名称、简介与主题色。</p>
        <Link className="hc-button" href="/explore/settings/layout">
          打开探索页设置 →
        </Link>
      </section>
      <section className="hc-card" id="site-announcement">
        <h2 className="hc-section-title">站点公告</h2>
        <AnnouncementEditor initial={announcement} />
      </section>
      <SiteFeedbackPanel initial={feedbackItems} />
      <PluginReviewPanel rows={pluginRows} />
      <SiteAdminPanel
        viewer={{
          username: user.username,
          displayName: user.displayName,
          siteRole: user.siteRole,
        }}
        initialInvites={invites}
        initialAdmins={admins.map((admin) => ({
          username: admin.username,
          displayName: admin.displayName,
          siteRole: admin.siteRole,
        }))}
        now={now}
      />
    </section>
  )
}
