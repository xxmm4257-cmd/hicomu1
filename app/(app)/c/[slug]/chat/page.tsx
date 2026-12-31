import { notFound, redirect } from 'next/navigation'
import { requireUser } from '@/lib/session'
import { getCommunityBySlug, getMembership } from '@/lib/communities'

/**
 * Legacy `/c/[slug]/chat` entry now redirects directly into the unified `/messages/c/[slug]`
 * split-pane chat framework (preserving the same membership/privacy 404 guard).
 */
export default async function LegacyCommunityChatRedirect({
  params,
}: {
  params: Promise<{ slug: string }>
}) {
  const user = await requireUser()
  const { slug } = await params
  const community = await getCommunityBySlug(slug)
  if (!community || community.hiddenAt) notFound()

  const membership = await getMembership(community.id, user.username)
  if (!membership) notFound()

  redirect(`/messages/c/${encodeURIComponent(community.slug)}`)
}
