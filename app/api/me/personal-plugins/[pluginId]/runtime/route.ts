import { NextResponse } from 'next/server'
import { optionalUser } from '@/lib/session'
import { resolvePersonalPluginRuntime } from '@/lib/personal-plugins'

export async function GET(
  _req: Request,
  context: { params: Promise<{ pluginId: string }> },
) {
  const user = await optionalUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  const { pluginId } = await context.params
  const rt = await resolvePersonalPluginRuntime(user.username, pluginId, undefined, {
    includeLibSources: false,
  })
  if (!rt) return NextResponse.json({ error: 'not_found' }, { status: 404 })

  return NextResponse.json({
    pluginId,
    name: rt.manifest.name,
    code: rt.code,
    libs: rt.manifest.libs ?? [],
    embedDomains: rt.manifest.embedDomains ?? [],
  })
}
