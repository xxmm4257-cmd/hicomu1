import { requireUser } from '@/lib/session'
import { BackLink } from '@/components/BackLink'
import { CreateCommunityForm } from '@/components/CreateCommunityForm'
import { JoinByCode } from '@/components/JoinByCode'

/**
 * The landing page behind the switcher's "创建或加入社区".
 *
 * It must serve BOTH halves of that label. It used to offer only creation, so anyone
 * handed a bare invite code had nowhere to type it — the join card lived on a
 * community page they could not reach without already knowing the slug.
 *
 * Joining is deliberately two panels, not one form: the code identifies a community,
 * and that community page owns the actual join (which may be private). `?code=` lets a
 * link prefill the box without the link having to know the slug either.
 */
export default async function NewCommunityPage({
  searchParams,
}: {
  searchParams: Promise<{ code?: string | string[] }>
}) {
  await requireUser()
  const raw = (await searchParams).code
  const code = (Array.isArray(raw) ? raw[0] : raw)?.slice(0, 64) ?? ''

  return (
    <section className="hc-new-comm-page">
      <div className="hc-page-head">
        <BackLink fallback="/communities" label="社区" />
        <h1 className="hc-page-title">创建或加入社区</h1>
      </div>
      <JoinByCode initialCode={code} />
      <CreateCommunityForm />
    </section>
  )
}
