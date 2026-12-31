import { requireUser } from '@/lib/session'
import { pickNextRoamHome } from '@/lib/roam'
import { BackLink } from '@/components/BackLink'
import { DoorstepView } from '@/components/DoorstepView'

export default async function RoamPage() {
  const user = await requireUser()
  const { card, totalPool } = await pickNextRoamHome({ viewer: user })

  return (
    <div className="hc-book-explore hc-book-roam">
      <div className="hc-book-stage">
        <div className="hc-book-subpage-top">
          <BackLink fallback="/explore" label="探索" />
          <span className="hc-book-subpage-title">随手翻一页 · 串门</span>
        </div>
        <div className="hc-book-roam-body">
          <DoorstepView
            initialCard={card}
            mode="roam"
            userTags={user.tags ?? []}
            totalPool={totalPool}
          />
        </div>
      </div>
    </div>
  )
}
