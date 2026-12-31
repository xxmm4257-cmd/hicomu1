import { requireUser } from '@/lib/session'
import { ensureHomeForUser } from '@/lib/communities'
import { BackLink } from '@/components/BackLink'
import { ProfileEditor } from '@/components/ProfileEditor'

/** The profile editor has its own URL so it is not dumped inline on 我的. */
export default async function ProfilePage() {
  const user = await requireUser()
  const home = await ensureHomeForUser(user.username, user.displayName)
  return (
    <section>
      <div className="hc-page-head">
        <BackLink fallback="/me" label="我的" />
      </div>
      <h1 className="hc-page-title">编辑资料</h1>
      <ProfileEditor
        initial={{
          username: user.username,
          displayName: user.displayName,
          avatarColor: user.avatarColor,
          avatarImage: user.avatarImage ?? null,
          signature: home.intro ?? '',
          tags: user.tags ?? [],
        }}
      />
    </section>
  )
}
