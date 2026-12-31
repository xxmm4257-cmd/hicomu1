import type { Viewport } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requireUser } from '@/lib/session'
import { getCommunityBySlug, getMembership, loadMembers } from '@/lib/communities'
import { loadUsers } from '@/lib/users'
import { chatReadAt, listChatMessagesPage } from '@/lib/chat'
import {
  getEnabledPlugins,
  loadCommunityManifest,
  loadSpacePluginRuntimes,
} from '@/lib/plugins/host'
import { ChatRoom, type ChatToolPlugin } from '@/components/ChatRoom'
import { BackLink } from '@/components/BackLink'
import { Avatar } from '@/components/Avatar'
import { SpacePluginLayers, type SerializedPluginRuntime } from '@/components/SpacePluginLayers'

export const viewport: Viewport = { interactiveWidget: 'resizes-content' }

/**
 * Community group chat rendered inside the `/messages` split-pane framework while
 * preserving the community's own theme, skin, dynamic backdrop, and translucency.
 */
export default async function MessagesCommunityChatPage({
  params,
}: {
  params: Promise<{ slug: string }>
}) {
  const user = await requireUser()
  const { slug } = await params
  const community = await getCommunityBySlug(slug)
  if (!community || community.hiddenAt) notFound()

  const membership = await getMembership(community.id, user.username)
  if (!membership) notFound()

  const [page, members, readAt, enabledPlugins, manifest] = await Promise.all([
    listChatMessagesPage({ spaceId: community.id, username: user.username }),
    loadMembers(community.id),
    chatReadAt({ spaceId: community.id, username: user.username }),
    getEnabledPlugins(community.id),
    loadCommunityManifest(community.id),
  ])

  const backdrop = manifest.portal?.backdrop ?? null
  const overlays = manifest.portal?.overlays ?? []
  const skin = manifest.portal?.skin ?? null

  const toolPlugins = enabledPlugins.filter((plugin) =>
    plugin.surfaces.some((s) => s.type === 'chat-tool'),
  )
  const runtimeIds = new Set<string>(toolPlugins.map((p) => p.id))
  if (backdrop?.enabled) runtimeIds.add(backdrop.pluginId)
  if (skin?.pluginId) runtimeIds.add(skin.pluginId)
  for (const ov of overlays) {
    if (ov.enabled) runtimeIds.add(ov.pluginId)
  }

  const loadedRuntimes =
    runtimeIds.size > 0
      ? await loadSpacePluginRuntimes(community.id, [...runtimeIds])
      : new Map()

  const layerRuntimes: Record<string, SerializedPluginRuntime> = {}
  for (const [id, rt] of loadedRuntimes) {
    layerRuntimes[id] = {
      pluginId: rt.plugin.id,
      name: rt.plugin.name,
      code: rt.code,
      libs: rt.plugin.libs ?? [],
      embedDomains: rt.plugin.embedDomains ?? [],
    }
  }

  const chatTools: ChatToolPlugin[] = []
  for (const plugin of toolPlugins) {
    const rt = loadedRuntimes.get(plugin.id)
    if (!rt) continue
    const surface = plugin.surfaces.find((s) => s.type === 'chat-tool')
    chatTools.push({
      pluginId: plugin.id,
      label: surface && surface.type === 'chat-tool' ? surface.label : plugin.name,
      name: plugin.name,
      code: rt.code,
      libs: rt.plugin.libs ?? [],
      libSources: [],
      embedDomains: plugin.embedDomains ?? [],
      config: rt.install.config,
    })
  }

  const users = new Map((await loadUsers()).map((u) => [u.username, u] as const))
  const nameOf = new Map<string, string>()
  for (const member of members) {
    nameOf.set(member.username, users.get(member.username)?.displayName ?? member.username)
  }

  return (
    <SpacePluginLayers
      spaceId={community.id}
      spaceKind="community"
      backdrop={backdrop}
      overlays={overlays}
      skin={skin}
      runtimes={layerRuntimes}
    >
      <section className="hc-dm-pane hc-group-chat-pane">
        <header className="hc-dm-pane-head">
          <span className="hc-dm-pane-back">
            <BackLink fallback="/messages" label="消息" />
          </span>
          <h1 className="hc-dm-title">
            <Avatar
              className="hc-inbox-avatar-space"
              name={community.name}
              color={community.theme.primary}
              image={community.avatarImage}
              size={28}
            />
            <span># {community.name}</span>
          </h1>
          <Link className="hc-dm-pane-link" href={`/c/${community.slug}`}>
            进入社区 →
          </Link>
        </header>
        <ChatRoom
          key={community.id}
          spaceId={community.id}
          communitySlug={community.slug}
          initial={page.messages}
          initialHasMore={page.hasMore}
          initialReadAt={readAt}
          currentUser={user.username}
          chatTools={chatTools}
          members={members.map((member) => {
            const profile = users.get(member.username)
            return {
              username: member.username,
              name: nameOf.get(member.username) ?? member.username,
              avatarColor: profile?.avatarColor ?? '#64748b',
              avatarImage: profile?.avatarImage ?? null,
            }
          })}
        />
      </section>
    </SpacePluginLayers>
  )
}
