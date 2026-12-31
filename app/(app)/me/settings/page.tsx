import Link from 'next/link'
import { requireUser } from '@/lib/session'
import { isSiteAdmin } from '@/lib/users'
import { getPrefs } from '@/lib/prefs'
import { BackLink } from '@/components/BackLink'
import { AppearanceForm } from '@/components/AppearanceForm'

/** 设置: appearance (theme) and the 探索 feed switch. */
export default async function SettingsPage() {
  const user = await requireUser()
  const prefs = await getPrefs(user.username)
  return (
    <section>
      <div className="hc-page-head">
        <BackLink fallback="/me" label="我的" />
      </div>
      <h1 className="hc-page-title">设置</h1>
      {isSiteAdmin(user) ? (
        <div className="hc-list">
          <Link className="hc-list-row" href="/me/settings/site">
            <span className="hc-list-main">站点管理</span>
            <span className="hc-hint">数据、公告、邀请码与管理员</span>
            <span className="hc-list-arrow" aria-hidden="true">→</span>
          </Link>
        </div>
      ) : null}
      <AppearanceForm initial={prefs} />
    </section>
  )
}
