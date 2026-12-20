import { apiError, json } from '../../../../lib/http'
import { getGovernanceSnapshot } from '../../../../lib/governance'
import { requireUserFromRequest } from '../../../../lib/session'

/** Owner-only view of automated governance task logs and SQLite index summary. */
export async function GET(request: Request) {
  let user
  try {
    user = await requireUserFromRequest(request)
  } catch {
    return apiError('unauthorized', '未登录', 401)
  }
  if (user.siteRole !== 'owner') {
    return apiError('forbidden', '只有站长可以查看治理日志', 403)
  }

  try {
    const snapshot = await getGovernanceSnapshot(50)
    return json(snapshot, { headers: { 'Cache-Control': 'no-store' } })
  } catch {
    return apiError('internal_error', '加载治理日志失败', 500)
  }
}
