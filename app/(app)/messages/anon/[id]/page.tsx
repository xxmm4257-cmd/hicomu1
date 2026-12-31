import type { Viewport } from 'next'
import { notFound } from 'next/navigation'
import { requireUser } from '@/lib/session'
import { getAnonThread } from '@/lib/anon-dm'
import { AnonChat } from '@/components/AnonChat'

export const viewport: Viewport = { interactiveWidget: 'resizes-content' }

export default async function AnonDMPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const user = await requireUser()
  const { id } = await params

  let thread
  try {
    thread = await getAnonThread({ threadId: id, viewer: user.username, markRead: true })
  } catch {
    notFound()
  }

  return <AnonChat initial={thread} />
}
