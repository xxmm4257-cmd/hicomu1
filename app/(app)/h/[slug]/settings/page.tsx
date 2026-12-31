import { notFound, redirect } from 'next/navigation'
import { requireUser } from '@/lib/session'
import { getHomeBySlug } from '@/lib/communities'
import { homeAccess } from '@/lib/visibility'

/**
 * Personal home settings are merged directly into the layout & appearance workbench
 * (`/h/<slug>/settings/layout`). Keep this owner-gated redirect so old links land cleanly
 * without leaking existence to non-owners.
 */
export default async function HomeSettingsPage({ params }: { params: Promise<{ slug: string }> }) {
  const user = await requireUser()
  const { slug } = await params
  const home = await getHomeBySlug(slug)
  if (!home || home.hiddenAt) notFound()
  if ((await homeAccess(home, user)) !== 'owner') notFound()
  redirect(`/h/${home.slug}/settings/layout`)
}
