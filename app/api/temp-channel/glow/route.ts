import { json } from '../../../../lib/http'
import { getTempChannelGlow } from '../../../../lib/temp-channel'

export const dynamic = 'force-dynamic'

/**
 * Public-safe glow lamp status for Explore.
 * Returns only discrete glow tiers, ambient lamp descriptors, and ember tags —
 * NEVER returns raw online user counts or usernames.
 */
export async function GET() {
  const glow = await getTempChannelGlow()
  return json(glow, {
    headers: { 'cache-control': 'no-store' },
  })
}
