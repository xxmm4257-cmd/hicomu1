import { redirect } from 'next/navigation'
import { optionalUser } from '@/lib/session'
import { listNotifications } from '@/lib/notifications'
import { BackLink } from '@/components/BackLink'
import { NotificationCenter } from '@/components/NotificationCenter'

export default async function NotificationsPage() {
  const user = await optionalUser()
  if (!user) redirect('/communities')
  const notifications = await listNotifications(user.username)

  return (
    <section className="hc-notif-pane">
      <header className="hc-dm-pane-head">
        <span className="hc-dm-pane-back">
          <BackLink fallback="/messages" label="消息" />
        </span>
        <h1 className="hc-dm-title">通知中心</h1>
      </header>
      <div className="hc-notif-pane-body">
        <NotificationCenter initial={notifications} />
      </div>
    </section>
  )
}
