import type { Viewport } from 'next'
import { requireUser } from '@/lib/session'
import { buildTempChannelSnapshot } from '@/lib/temp-channel'
import { TempChannelView } from '@/components/TempChannelView'

export const dynamic = 'force-dynamic'
export const viewport: Viewport = { interactiveWidget: 'resizes-content' }

export default async function MessagesTempChannelPage() {
  const user = await requireUser()
  const snapshot = await buildTempChannelSnapshot(user)

  return (
    <TempChannelView
      initialSnapshot={snapshot}
      initialProfileTags={Array.isArray(user.tags) ? user.tags : []}
    />
  )
}
