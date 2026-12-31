import { redirect } from 'next/navigation'
import { optionalUser } from '@/lib/session'
import { listEchoFeed } from '@/lib/stay'
import { BackLink } from '@/components/BackLink'
import { NotificationCenter } from '@/components/NotificationCenter'

export default async function NotificationsPage() {
  const user = await optionalUser()
  if (!user) redirect('/communities')
  const { events, companionText } = await listEchoFeed(user.username)

  return (
    <section className="hc-notif-pane">
      <header className="hc-dm-pane-head">
        <span className="hc-dm-pane-back">
          <BackLink fallback="/messages" label="消息" />
        </span>
        <h1 className="hc-dm-title">通知中心</h1>
      </header>
      <div className="hc-notif-pane-body">
        <NotificationCenter initialEvents={events} initialCompanionText={companionText} />
      </div>
    </section>
  )
}
