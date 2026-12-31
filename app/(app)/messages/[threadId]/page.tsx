import type { Viewport } from 'next'
import { notFound } from 'next/navigation'
import { requireUser } from '@/lib/session'
import { findUser } from '@/lib/users'
import { listDMMessagesPage, listThreads } from '@/lib/dm'
import { DMChat } from '@/components/DMChat'
import { BackLink } from '@/components/BackLink'
import { Avatar } from '@/components/Avatar'

// Same keyboard rule as the group chat: the layout viewport must shrink, not the visual
// one, or the `100dvh` box's composer hides under the soft keyboard.
export const viewport: Viewport = { interactiveWidget: 'resizes-content' }

/**
 * One conversation. The thread must appear in the viewer's own list — that check is the
 * same participant check `listDMMessages` enforces, but done first so outsiders get a
 * 404 rather than a 500 from the thrown `forbidden`.
 */
export default async function DMThreadPage({ params }: { params: Promise<{ threadId: string }> }) {
  const user = await requireUser()
  const { threadId } = await params
  const threads = await listThreads(user.username)
  const thread = threads.find((item) => item.id === threadId)
  if (!thread) notFound()

  // First screenful only; earlier pages load when the reader reaches the top.
  const page = await listDMMessagesPage({ threadId, viewer: user.username })
  const peer = thread.a === user.username ? thread.b : thread.a
  const peerUser = await findUser(peer)
  // A username is an identifier (like a WeChat ID), never a display label.
  const peerName = peerUser?.displayName ?? peer

  return (
    <section className="hc-dm-pane">
      <header className="hc-dm-pane-head">
        <span className="hc-dm-pane-back">
          <BackLink fallback="/messages" label="消息" />
        </span>
        <h1 className="hc-dm-title">
          <Avatar
            name={peerName}
            color={peerUser?.avatarColor ?? '#64748b'}
            image={peerUser?.avatarImage ?? null}
            size={28}
            href={`/h/${peer}`}
          />
          <span>{peerName}</span>
        </h1>
      </header>
      <DMChat
        key={threadId}
        threadId={threadId}
        initial={page.messages}
        initialHasMore={page.hasMore}
        initialReadAt={thread.readAt?.[user.username] ?? 0}
        currentUser={user.username}
        selfName={user.displayName}
        selfAvatarColor={user.avatarColor}
        selfAvatarImage={user.avatarImage ?? null}
        peerName={peerName}
        peerUsername={peer}
        peerAvatarColor={peerUser?.avatarColor ?? '#64748b'}
        peerAvatarImage={peerUser?.avatarImage ?? null}
      />
    </section>
  )
}
