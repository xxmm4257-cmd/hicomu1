import { redirect } from 'next/navigation'
import { optionalUser } from '@/lib/session'
import { listContacts } from '@/lib/contacts'
import { listCommunitiesForUser } from '@/lib/communities'
import { listInbox } from '@/lib/inbox'
import { MessagesShell } from '@/components/MessagesShell'

/**
 * Persistent split-pane layout for `/messages`, `/messages/[threadId]`,
 * `/messages/anon/[id]`, `/messages/c/[slug]`, and `/messages/notifications`.
 */
export default async function MessagesLayout({ children }: { children: React.ReactNode }) {
  const user = await optionalUser()
  if (!user) redirect('/communities')

  const [conversations, contacts, communities] = await Promise.all([
    listInbox(user.username),
    listContacts(user.username),
    listCommunitiesForUser(user.username),
  ])
  const friends = contacts.friends.map((contact) => ({
    username: contact.username,
    displayName: contact.displayName,
    avatarColor: contact.avatarColor,
    avatarImage: contact.avatarImage,
  }))
  const candidates = [...contacts.friends, ...contacts.communityMembers].map((contact) => ({
    username: contact.username,
    displayName: contact.displayName,
    avatarColor: contact.avatarColor,
    avatarImage: contact.avatarImage,
  }))
  const communityOptions = communities.map((community) => ({
    id: community.id,
    name: community.name,
  }))
  const unread = conversations.reduce((sum, c) => (c.muted ? sum : sum + c.unread), 0)

  return (
    <MessagesShell
      initialConversations={conversations}
      initialUnread={unread}
      contacts={candidates}
      friends={friends}
      communities={communityOptions}
      userTags={user.tags ?? []}
    >
      {children}
    </MessagesShell>
  )
}
