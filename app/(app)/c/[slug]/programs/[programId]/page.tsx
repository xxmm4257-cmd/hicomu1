import { notFound } from 'next/navigation'
import { optionalUser } from '@/lib/session'
import { getCommunityBySlug, getMembership } from '@/lib/communities'
import { assertPluginEnabled } from '@/lib/plugins/host'
import { canRunProgram, getProgram, getProgramVersion } from '@/lib/programs'
import { publicProgramReadable } from '@/lib/program-public'
import { ProgramPlayer } from '@/components/ProgramPlayer'
import { StayTracker } from '@/components/StayTracker'

export default async function ProgramRunPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; programId: string }>
  searchParams: Promise<{ v?: string | string[] }>
}) {
  // Guests may run a program its community published to explore (a public community,
  // live and visible version). Every other case still needs membership.
  const user = await optionalUser()
  const { slug, programId } = await params
  const community = await getCommunityBySlug(slug)
  if (!community || community.hiddenAt) notFound()
  const membership = user ? await getMembership(community.id, user.username) : null
  const plugin = await assertPluginEnabled(community.id, 'programs').catch(() => null)
  if (!plugin) notFound()

  const program = await getProgram(community.id, programId)
  if (!program) notFound()
  if (!membership) {
    if (!(await publicProgramReadable(community.id, program)).ok) notFound()
  }
  const moderator = membership?.role === 'owner' || membership?.role === 'admin'
  if (membership && !canRunProgram(program, user!.username, moderator)) notFound()

  const { v } = await searchParams
  const slot = (Array.isArray(v) ? v[0] : v) === 'pending' ? 'pending' : 'live'
  // Pending previews are members-only, and never reachable from explore.
  if (slot === 'pending' && !membership) notFound()
  if (slot === 'pending' && program.owner !== user?.username && !moderator) notFound()
  if (slot === 'live' && !program.live && program.owner !== user?.username && !moderator) notFound()

  const version = await getProgramVersion(community.id, programId, slot)
  if (!version) notFound()

  const isMine = Boolean(user && program.owner === user.username)
  return (
    <>
      <StayTracker
        targetType="plugin"
        targetId={program.id}
        spaceId={community.id}
        disabled={isMine}
      />
      <ProgramPlayer
        spaceId={community.id}
        slug={community.slug}
        communityName={community.name}
        programId={program.id}
        title={version.title}
        slot={slot}
        mine={isMine}
      />
    </>
  )
}
