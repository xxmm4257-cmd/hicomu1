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
    <section>
      <div className="hc-page-head">
        <BackLink fallback="/messages" />
      </div>
      <h1 className="hc-page-title">通知中心</h1>
      <NotificationCenter initial={notifications} />
    </section>
  )
}
