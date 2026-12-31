import { requireUser } from '@/lib/session'
import { pickNextRoamHome } from '@/lib/roam'
import { BackLink } from '@/components/BackLink'
import { DoorstepView } from '@/components/DoorstepView'

export default async function RoamPage() {
  const user = await requireUser()
  const { card, totalPool } = await pickNextRoamHome({ viewer: user })

  return (
    <section className="hc-roam-page">
      <div className="hc-page-head hc-roam-head">
        <BackLink fallback="/explore" label="探索" />
        <h1 className="hc-page-title">随机串门</h1>
      </div>
      <DoorstepView
        initialCard={card}
        mode="roam"
        userTags={user.tags ?? []}
        totalPool={totalPool}
      />
    </section>
  )
}
