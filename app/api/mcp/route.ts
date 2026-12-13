import { randomUUID } from 'node:crypto'
import { apiError, json } from '../../../lib/http'
import { requireAuthorUser } from '../../../lib/pat'
import { buildHiComuSdkGuide } from '../../../lib/ai-plugin-gen'
import { applyCodeEdits } from '../../../lib/ai-space-agent'
import {
  canAuthorInSpace,
  effectivePublishTier,
  getCommunityPluginCode,
  getCommunityPluginRecord,
  latestSubmittedVersion,
  listCommunityPluginRecords,
  rollbackAuthorPlugin,
  saveAuthorPlugin,
} from '../../../lib/community-plugins'
import type { PluginSurfaceKind } from '../../../lib/community-plugin-shared'
import {
  ensureExploreSpace,
  ensureHomeForUser,
  getMembership,
  listCommunitiesForUser,
} from '../../../lib/communities'
import { loadPersonalPlugins, resolvePersonalPluginRuntime, savePersonalPlugins } from '../../../lib/personal-plugins'
import { loadEditablePortal, savePortalConfig } from '../../../lib/portal'
import { sanitizeSpaceSkin } from '../../../lib/portal-config'
import { parsePortalLayouts } from '../../../lib/portal-layout'
import { isPortalModuleMode, moduleModesFor } from '../../../lib/portal-modules'
import { deployPluginToSpace } from '../../../lib/plugin-deploy'
import { loadCommunityManifest } from '../../../lib/plugins/host'
import { isSiteAdmin } from '../../../lib/users'
import type { SpaceOverlayConfig, User } from '../../../lib/types'

const SERVER_INFO = {
  name: 'hicomu-plugin-mcp',
  version: '0.2.0',
}

const MCP_TOOLS = [
  {
    name: 'hicomu_get_sdk_guide',
    description:
      'Fetch the HiComu plugin SDK contract, design tokens (--hc-*), available local libraries (such as Three.js), allowlisted embed domains, and configSchema rules. Always call this before writing a new plugin.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'hicomu_list_spaces',
    description:
      'List all spaces (your personal Home and every Community where you are owner/admin/builder) that you are authorized to author and deploy plugins to.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'hicomu_list_plugins',
    description: 'List custom plugins belonging to a specific spaceId (or your private drafts).',
    inputSchema: {
      type: 'object',
      properties: {
        spaceId: { type: 'string', description: 'Target space ID from hicomu_list_spaces' },
      },
      required: ['spaceId'],
    },
  },
  {
    name: 'hicomu_get_plugin',
    description: 'Fetch a plugin’s full source code, manifest, configSchema, and recent version snapshots.',
    inputSchema: {
      type: 'object',
      properties: {
        pluginId: { type: 'string', description: 'Custom plugin ID (cp-...)' },
        version: { type: 'string', description: 'Optional specific version to read' },
      },
      required: ['pluginId'],
    },
  },
  {
    name: 'hicomu_upsert_plugin',
    description:
      'Create a new plugin or save a new instant version snapshot of an existing plugin for a home, community, or personal global shell.',
    inputSchema: {
      type: 'object',
      properties: {
        spaceId: { type: 'string', description: 'Target space ID (use your Home ID for personal global plugins)' },
        pluginId: { type: 'string', description: 'Optional existing pluginId (cp-...) to update' },
        publishTier: { type: 'string', enum: ['space', 'private'] },
        name: { type: 'string' },
        description: { type: 'string' },
        icon: { type: 'string' },
        surfaceKinds: {
          type: 'array',
          items: {
            type: 'string',
            enum: [
              'home-widget',
              'space-backdrop',
              'space-overlay',
              'page',
              'theme-skin',
              'shell-dock',
              'shell-tab',
              'chat-tool',
              'content-addon',
            ],
          },
        },
        libs: { type: 'array', items: { type: 'string' } },
        embedDomains: { type: 'array', items: { type: 'string' } },
        permissions: { type: 'array', items: { type: 'string' } },
        configSchema: { type: 'object' },
        code: { type: 'string', description: 'Complete self-contained single-file HTML/CSS/JS document' },
        note: { type: 'string' },
      },
      required: ['spaceId', 'name', 'code'],
    },
  },
  {
    name: 'hicomu_patch_plugin',
    description:
      'Apply targeted search-and-replace edits to an existing plugin without rewriting the entire HTML document.',
    inputSchema: {
      type: 'object',
      properties: {
        pluginId: { type: 'string', description: 'Existing pluginId (cp-...)' },
        edits: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              find: { type: 'string' },
              replace: { type: 'string' },
            },
            required: ['find', 'replace'],
          },
        },
        note: { type: 'string' },
      },
      required: ['pluginId', 'edits'],
    },
  },
  {
    name: 'hicomu_deploy_plugin',
    description:
      'Deploy a plugin onto a space (home-widget, space-backdrop, space-overlay, page, theme-skin) OR mount it globally in your personal shell (shell-dock, shell-tab).',
    inputSchema: {
      type: 'object',
      properties: {
        spaceId: { type: 'string', description: 'Target space ID (optional for shell-dock / shell-tab)' },
        pluginId: { type: 'string' },
        surface: {
          type: 'string',
          enum: ['home-widget', 'space-backdrop', 'space-overlay', 'page', 'theme-skin', 'shell-dock', 'shell-tab'],
        },
        title: { type: 'string' },
        label: { type: 'string' },
        config: { type: 'object' },
        interactive: { type: 'boolean' },
        trigger: { type: 'string', enum: ['button', 'hotkey', 'always'] },
        hotkey: { type: 'string' },
      },
      required: ['pluginId', 'surface'],
    },
  },
  {
    name: 'hicomu_rollback_plugin',
    description: 'Rollback a plugin to a previous version snapshot.',
    inputSchema: {
      type: 'object',
      properties: {
        pluginId: { type: 'string' },
        targetVersion: { type: 'string' },
      },
      required: ['pluginId', 'targetVersion'],
    },
  },
  {
    name: 'hicomu_get_layout',
    description:
      'Inspect the current UI layout of a space (modules, dual-device grid layouts, contentAlign, layoutSync, backdrop, overlays, skin including chromeLayout/heroMode) or your personal shell mounts (tabs, docks, skin, backdrop) when spaceId is omitted.',
    inputSchema: {
      type: 'object',
      properties: {
        spaceId: { type: 'string', description: 'Target space ID (omit to inspect personal shell mounts)' },
      },
    },
  },
  {
    name: 'hicomu_manage_layout',
    description:
      'Control and adjust UI layout on a space or personal shell: update/reorder/remove modules (including mode, hideTitle borderless widget mode, widgetHeight), set dual-device grid layouts (desktop 12-col / mobile 4-col), update page settings (contentAlign top/center, layoutSync linked/content/independent), patch or remove skin (chromeLayout sidebar/topbar, heroMode, gradients, blur, radius, tone, customVars), toggle/remove backdrop and overlays, or manage personal tabs/docks.',
    inputSchema: {
      type: 'object',
      properties: {
        spaceId: { type: 'string', description: 'Target space ID (omit for personal shell actions)' },
        action: {
          type: 'string',
          enum: [
            'remove_module',
            'reorder_modules',
            'update_module',
            'set_device_layout',
            'update_page_settings',
            'update_skin',
            'remove_backdrop',
            'toggle_backdrop',
            'remove_overlay',
            'toggle_overlay',
            'remove_skin',
            'remove_personal_tab',
            'remove_personal_dock',
          ],
        },
        moduleId: { type: 'string', description: 'Portal module ID for remove_module / update_module' },
        moduleIds: { type: 'array', items: { type: 'string' }, description: 'Ordered module IDs for reorder_modules' },
        pluginId: { type: 'string', description: 'Plugin ID for remove_module / update_module / remove_overlay / toggle_overlay / personal mounts' },
        overlayId: { type: 'string', description: 'Overlay ID for remove_overlay / toggle_overlay' },
        title: { type: 'string', description: 'New title for update_module' },
        mode: {
          type: 'string',
          enum: ['widget', 'entry', 'stream', 'header', 'chat', 'text', 'image', 'music', 'explore'],
          description: 'Module render mode for update_module (e.g. widget vs entry for custom plugins)',
        },
        enabled: { type: 'boolean', description: 'Enable/disable flag for toggle_backdrop / toggle_overlay' },
        config: {
          type: 'object',
          description:
            'Partial config patch for update_module (e.g. { hideTitle: true } for borderless expand mode, { widgetHeight: 360 } or { widgetHeight: null } for auto height)',
        },
        skin: {
          type: ['object', 'null'],
          description:
            'Skin patch object for update_skin (bgGradient, bgGradientDark, bgImage, bgImageDark, surfaceOpacity, blurPx, radius, primary, fontFamily, tone, chromeLayout: "sidebar"|"topbar", heroMode: boolean, customVars, customVarsDark), or null to reset',
        },
        contentAlign: {
          type: 'string',
          enum: ['top', 'center'],
          description: 'Page alignment mode for update_page_settings (top or centered Bento layout)',
        },
        layoutSync: {
          type: 'string',
          enum: ['linked', 'content', 'independent'],
          description: 'Desktop-mobile sync mode for update_page_settings',
        },
        device: {
          type: 'string',
          enum: ['desktop', 'mobile'],
          description: 'Target device for set_device_layout (desktop: 12 cols, mobile: 4 cols)',
        },
        placements: {
          type: 'array',
          description: 'Full non-overlapping placement list for set_device_layout',
          items: {
            type: 'object',
            properties: {
              moduleId: { type: 'string' },
              x: { type: 'integer' },
              y: { type: 'integer' },
              w: { type: 'integer' },
              h: { type: 'integer' },
              presentation: { type: 'string', enum: ['entry'] },
            },
            required: ['moduleId', 'x', 'y', 'w', 'h'],
          },
        },
      },
      required: ['action'],
    },
  },
]

function rpcOk(id: unknown, result: unknown) {
  return json({ jsonrpc: '2.0', id: id ?? null, result })
}

function rpcErr(id: unknown, code: number, message: string) {
  return json({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })
}

function toolText(data: unknown) {
  return {
    content: [
      {
        type: 'text',
        text: typeof data === 'string' ? data : JSON.stringify(data, null, 2),
      },
    ],
  }
}

async function listSpacesForAuthor(user: User) {
  const home = await ensureHomeForUser(user.username, user.displayName)
  const homeManifest = await loadCommunityManifest(home.id)
  const spaces = [
    {
      id: home.id,
      slug: home.slug,
      name: home.name,
      kind: home.kind,
      role: 'owner',
      url: `/h/${home.slug}`,
      installedPlugins: homeManifest.plugins.map((p) => ({
        id: p.id,
        version: p.version,
        enabled: p.enabled,
      })),
    },
  ]

  const communities = await listCommunitiesForUser(user.username)
  for (const community of communities) {
    const membership = await getMembership(community.id, user.username)
    if (!membership) continue
    if (membership.role !== 'owner' && membership.role !== 'admin' && membership.role !== 'builder') continue
    const manifest = await loadCommunityManifest(community.id)
    spaces.push({
      id: community.id,
      slug: community.slug,
      name: community.name,
      kind: community.kind,
      role: membership.role,
      url: `/c/${community.slug}`,
      installedPlugins: manifest.plugins.map((p) => ({
        id: p.id,
        version: p.version,
        enabled: p.enabled,
      })),
    })
  }

  if (isSiteAdmin(user)) {
    const explore = await ensureExploreSpace()
    const exploreManifest = await loadCommunityManifest(explore.id)
    spaces.push({
      id: explore.id,
      slug: explore.slug,
      name: explore.name,
      kind: explore.kind,
      role: 'admin',
      url: '/explore',
      installedPlugins: exploreManifest.plugins.map((p) => ({
        id: p.id,
        version: p.version,
        enabled: p.enabled,
      })),
    })
  }

  return spaces
}

async function handleToolCall(user: User, name: string, args: Record<string, unknown>) {
  switch (name) {
    case 'hicomu_get_sdk_guide':
      return toolText(buildHiComuSdkGuide())

    case 'hicomu_list_spaces':
      return toolText({ spaces: await listSpacesForAuthor(user) })

    case 'hicomu_list_plugins': {
      const spaceId = typeof args.spaceId === 'string' ? args.spaceId.trim() : ''
      if (!spaceId) throw new Error('缺少 spaceId')
      const auth = await canAuthorInSpace(spaceId, user.username)
      if (!auth.ok) throw new Error('没有这个空间的开发权限')
      const records = (await listCommunityPluginRecords()).filter(
        (record) =>
          !record.delistedAt &&
          (record.originSpaceId === spaceId ||
            (effectivePublishTier(record) === 'private' && record.authorUsername === user.username)),
      )
      return toolText({
        plugins: records.map((record) => ({
          id: record.id,
          originSpaceId: record.originSpaceId,
          publishTier: effectivePublishTier(record),
          name: record.manifest.name,
          description: record.manifest.description,
          surfaces: record.manifest.surfaces,
          libs: record.manifest.libs ?? [],
          permissions: record.manifest.permissions,
          latestVersion: latestSubmittedVersion(record)?.version ?? '',
        })),
      })
    }

    case 'hicomu_get_plugin': {
      const pluginId = typeof args.pluginId === 'string' ? args.pluginId.trim() : ''
      if (!pluginId) throw new Error('缺少 pluginId')
      const record = await getCommunityPluginRecord(pluginId)
      if (!record || record.delistedAt) throw new Error('插件不存在')
      const auth = await canAuthorInSpace(record.originSpaceId, user.username)
      if (record.authorUsername !== user.username && !auth.ok && effectivePublishTier(record) !== 'site') {
        throw new Error('没有权限读取这个插件')
      }
      const ver =
        typeof args.version === 'string' && args.version.trim()
          ? args.version.trim()
          : latestSubmittedVersion(record)?.version ?? ''
      const code = ver ? await getCommunityPluginCode(record.id, ver) : ''
      return toolText({
        pluginId: record.id,
        originSpaceId: record.originSpaceId,
        version: ver,
        manifest: record.manifest,
        code: code ?? '',
        versions: record.versions.map((v) => ({ version: v.version, status: v.status, note: v.note })),
      })
    }

    case 'hicomu_upsert_plugin': {
      const spaceId = typeof args.spaceId === 'string' ? args.spaceId.trim() : ''
      const nameStr = typeof args.name === 'string' ? args.name.trim() : ''
      const code = typeof args.code === 'string' ? args.code : ''
      if (!spaceId || !nameStr || !code.trim()) throw new Error('缺少 spaceId / name / code')
      const saved = await saveAuthorPlugin({
        actor: user.username,
        spaceId,
        ...(typeof args.pluginId === 'string' && args.pluginId ? { pluginId: args.pluginId } : {}),
        publishTier: args.publishTier === 'private' ? 'private' : 'space',
        name: nameStr,
        description: typeof args.description === 'string' && args.description.trim() ? args.description : nameStr,
        icon: typeof args.icon === 'string' ? args.icon : 'puzzle',
        surfaceKinds: Array.isArray(args.surfaceKinds) ? (args.surfaceKinds as PluginSurfaceKind[]) : undefined,
        libs: args.libs,
        embedDomains: args.embedDomains,
        permissions: args.permissions,
        configSchema: args.configSchema,
        code,
        note: typeof args.note === 'string' ? args.note : undefined,
      })
      return toolText(saved)
    }

    case 'hicomu_patch_plugin': {
      const pluginId = typeof args.pluginId === 'string' ? args.pluginId.trim() : ''
      const rawEdits = Array.isArray(args.edits) ? args.edits : []
      const edits = rawEdits.filter(
        (e): e is { find: string; replace: string } =>
          Boolean(e && typeof e === 'object' && typeof (e as { find?: unknown }).find === 'string' && typeof (e as { replace?: unknown }).replace === 'string'),
      )
      if (!pluginId || edits.length === 0) throw new Error('缺少 pluginId 或有效 edits')
      const rec = await getCommunityPluginRecord(pluginId)
      if (!rec || rec.delistedAt) throw new Error('插件不存在')
      const latestVer = latestSubmittedVersion(rec)
      const currentCode = latestVer ? await getCommunityPluginCode(rec.id, latestVer.version) : null
      if (!currentCode) throw new Error('插件源码为空')
      const patched = applyCodeEdits(currentCode, edits)
      if (patched.appliedCount === 0) throw new Error('未能匹配到需要修改的代码片段')
      const saved = await saveAuthorPlugin({
        actor: user.username,
        spaceId: rec.originSpaceId,
        pluginId: rec.id,
        name: rec.manifest.name,
        description: rec.manifest.description,
        icon: rec.manifest.icon,
        permissions: rec.manifest.permissions,
        libs: rec.manifest.libs,
        embedDomains: rec.manifest.embedDomains,
        configSchema: rec.manifest.configSchema,
        code: patched.code,
        note: typeof args.note === 'string' ? args.note : `MCP 局部修补 ${patched.appliedCount} 处`,
      })
      return toolText({ ...saved, appliedCount: patched.appliedCount })
    }

    case 'hicomu_deploy_plugin': {
      const pluginId = typeof args.pluginId === 'string' ? args.pluginId.trim() : ''
      const surface = typeof args.surface === 'string' ? args.surface : 'home-widget'
      if (!pluginId) throw new Error('缺少 pluginId')

      if (surface === 'shell-dock' || surface === 'shell-tab') {
        const rt = await resolvePersonalPluginRuntime(user.username, pluginId)
        if (!rt) throw new Error('找不到或无权挂载这个个人插件')
        const current = await loadPersonalPlugins(user.username)
        const label =
          typeof args.label === 'string' && args.label.trim()
            ? args.label.trim().slice(0, 16)
            : rt.manifest.name.slice(0, 16)
        if (surface === 'shell-tab') {
          const exists = current.tabs.some((t) => t.pluginId === pluginId)
          const tabs = exists
            ? current.tabs.map((t) => (t.pluginId === pluginId ? { ...t, label, enabled: true } : t))
            : [...current.tabs, { id: randomUUID(), pluginId, label, enabled: true }]
          const saved = await savePersonalPlugins(user.username, { ...current, tabs })
          return toolText({ ok: true, surface, ...saved })
        }
        const exists = current.docks.some((d) => d.pluginId === pluginId)
        const docks = exists
          ? current.docks.map((d) => (d.pluginId === pluginId ? { ...d, label, enabled: true } : d))
          : [...current.docks, { id: randomUUID(), pluginId, label, enabled: true, defaultHeight: 260 }]
        const saved = await savePersonalPlugins(user.username, { ...current, docks })
        return toolText({ ok: true, surface, ...saved })
      }

      const spaceId = typeof args.spaceId === 'string' ? args.spaceId.trim() : ''
      if (!spaceId && (surface === 'theme-skin' || surface === 'space-backdrop')) {
        const rt = await resolvePersonalPluginRuntime(user.username, pluginId)
        if (!rt) throw new Error('找不到或无权挂载这个个人皮肤/背景插件')
        const current = await loadPersonalPlugins(user.username)
        const cfgObj =
          typeof args.config === 'object' && args.config !== null && !Array.isArray(args.config)
            ? (args.config as Record<string, unknown>)
            : {}
        if (surface === 'theme-skin') {
          const skin = { ...sanitizeSpaceSkin(cfgObj), pluginId }
          const saved = await savePersonalPlugins(user.username, { ...current, skin })
          return toolText({ ok: true, scope: 'personal', surface, skin: saved.skin })
        }
        const backdrop = {
          pluginId,
          enabled: true,
          interactive: args.interactive === true,
          ...(Object.keys(cfgObj).length > 0 ? { config: cfgObj } : {}),
        }
        const saved = await savePersonalPlugins(user.username, { ...current, backdrop })
        return toolText({ ok: true, scope: 'personal', surface, backdrop: saved.backdrop })
      }
      if (!spaceId) throw new Error('部署到空间时缺少 spaceId')
      const deployed = await deployPluginToSpace({
        actor: user.username,
        spaceId,
        pluginId,
        surface: surface as PluginSurfaceKind,
        title: typeof args.title === 'string' ? args.title : undefined,
        config:
          typeof args.config === 'object' && args.config !== null && !Array.isArray(args.config)
            ? (args.config as Record<string, unknown>)
            : undefined,
        interactive: args.interactive === true,
        trigger:
          args.trigger === 'always' || args.trigger === 'hotkey' || args.trigger === 'button'
            ? (args.trigger as SpaceOverlayConfig['trigger'])
            : undefined,
        hotkey: typeof args.hotkey === 'string' ? args.hotkey : undefined,
        label: typeof args.label === 'string' ? args.label : undefined,
      })
      return toolText(deployed)
    }

    case 'hicomu_rollback_plugin': {
      const pluginId = typeof args.pluginId === 'string' ? args.pluginId.trim() : ''
      const targetVersion = typeof args.targetVersion === 'string' ? args.targetVersion.trim() : ''
      if (!pluginId || !targetVersion) throw new Error('缺少 pluginId 或 targetVersion')
      return toolText(await rollbackAuthorPlugin({ pluginId, targetVersion, actor: user.username }))
    }

    case 'hicomu_get_layout': {
      const spaceId = typeof args.spaceId === 'string' ? args.spaceId.trim() : ''
      if (!spaceId) {
        return toolText({ scope: 'personal', ...(await loadPersonalPlugins(user.username)) })
      }
      const auth = await canAuthorInSpace(spaceId, user.username)
      if (!auth.ok || !auth.space) throw new Error('没有这个空间的管理权限')
      const portal = await loadEditablePortal(spaceId, auth.space.kind)
      return toolText({ scope: 'space', spaceId, spaceName: auth.space.name, portal })
    }

    case 'hicomu_manage_layout': {
      const spaceId = typeof args.spaceId === 'string' ? args.spaceId.trim() : ''
      const action = typeof args.action === 'string' ? args.action : ''
      const pluginId = typeof args.pluginId === 'string' ? args.pluginId.trim() : ''
      if (!action) throw new Error('缺少 action')

      if (!spaceId) {
        const current = await loadPersonalPlugins(user.username)
        if (action === 'update_skin') {
          if (args.skin === null) {
            const saved = await savePersonalPlugins(user.username, { ...current, skin: undefined })
            return toolText({ ok: true, scope: 'personal', ...saved })
          }
          if (typeof args.skin !== 'object' || !args.skin || Array.isArray(args.skin)) {
            throw new Error('update_skin 需要 skin 对象或 null')
          }
          const nextSkin = sanitizeSpaceSkin({
            ...(current.skin ?? {}),
            ...(args.skin as Record<string, unknown>),
          })
          const saved = await savePersonalPlugins(user.username, {
            ...current,
            skin: nextSkin ?? undefined,
          })
          return toolText({ ok: true, scope: 'personal', ...saved })
        }
        if (action === 'remove_skin') {
          const saved = await savePersonalPlugins(user.username, { ...current, skin: undefined })
          return toolText({ ok: true, scope: 'personal', ...saved })
        }
        if (action === 'remove_backdrop') {
          const saved = await savePersonalPlugins(user.username, { ...current, backdrop: undefined })
          return toolText({ ok: true, scope: 'personal', ...saved })
        }
        if (action === 'remove_personal_tab' && pluginId) {
          const saved = await savePersonalPlugins(user.username, {
            ...current,
            tabs: current.tabs.filter((t) => t.pluginId !== pluginId),
          })
          return toolText({ ok: true, scope: 'personal', ...saved })
        }
        if (action === 'remove_personal_dock' && pluginId) {
          const saved = await savePersonalPlugins(user.username, {
            ...current,
            docks: current.docks.filter((d) => d.pluginId !== pluginId),
          })
          return toolText({ ok: true, scope: 'personal', ...saved })
        }
        throw new Error('个人壳层仅支持 update_skin / remove_skin / remove_backdrop / remove_personal_tab / remove_personal_dock')
      }

      const auth = await canAuthorInSpace(spaceId, user.username)
      if (!auth.ok || !auth.space) throw new Error('没有这个空间的管理权限')
      const portal = await loadEditablePortal(spaceId, auth.space.kind)

      if (action === 'remove_module') {
        const moduleId = typeof args.moduleId === 'string' ? args.moduleId.trim() : ''
        if (!moduleId && !pluginId) throw new Error('remove_module 需要 moduleId 或 pluginId')
        portal.modules = portal.modules.filter((m) =>
          moduleId ? m.id !== moduleId : m.pluginId !== pluginId,
        )
      } else if (action === 'reorder_modules') {
        const ids = Array.isArray(args.moduleIds) ? args.moduleIds.filter((x): x is string => typeof x === 'string') : []
        const byId = new Map(portal.modules.map((m) => [m.id, m] as const))
        const reordered = ids.map((id) => byId.get(id)).filter((m): m is NonNullable<typeof m> => Boolean(m))
        const seen = new Set(reordered.map((m) => m.id))
        for (const m of portal.modules) {
          if (!seen.has(m.id)) reordered.push(m)
        }
        portal.modules = reordered
      } else if (action === 'update_module') {
        const moduleId = typeof args.moduleId === 'string' ? args.moduleId.trim() : ''
        const idx = portal.modules.findIndex((m) => (moduleId ? m.id === moduleId : m.pluginId === pluginId))
        if (idx < 0) throw new Error('找不到目标模块')
        const targetMod = portal.modules[idx]
        const patchCfg =
          typeof args.config === 'object' && args.config !== null && !Array.isArray(args.config)
            ? (args.config as Record<string, unknown>)
            : null
        const mergedCfg = patchCfg ? { ...targetMod.config, ...patchCfg } : targetMod.config
        if (patchCfg && patchCfg.widgetHeight === null) {
          delete mergedCfg.widgetHeight
        }
        const allowedModes = moduleModesFor(targetMod.pluginId)
        const nextMode =
          isPortalModuleMode(args.mode) && allowedModes.includes(args.mode) ? args.mode : targetMod.mode
        portal.modules[idx] = {
          ...targetMod,
          mode: nextMode,
          ...(typeof args.title === 'string' && args.title.trim() ? { title: args.title.trim() } : {}),
          config: mergedCfg,
        }
      } else if (action === 'set_device_layout') {
        const device = args.device === 'desktop' || args.device === 'mobile' ? args.device : null
        if (!device || !Array.isArray(args.placements)) {
          throw new Error('set_device_layout 需要 device ("desktop"|"mobile") 与 placements 数组')
        }
        const existingLayouts = portal.layouts ?? { desktop: [], mobile: [] }
        const parsed = parsePortalLayouts(
          {
            ...existingLayouts,
            [device]: args.placements,
          },
          portal.modules,
        )
        if (!parsed) throw new Error('排布坐标不合法或存在重叠')
        portal.layouts = parsed
        portal.publishedLayout = 'grid'
      } else if (action === 'update_page_settings') {
        let changed = false
        if (args.contentAlign === 'top' || args.contentAlign === 'center') {
          portal.contentAlign = args.contentAlign
          changed = true
        }
        if (args.layoutSync === 'linked' || args.layoutSync === 'content' || args.layoutSync === 'independent') {
          portal.layoutSync = args.layoutSync
          changed = true
        }
        if (!changed) {
          throw new Error('update_page_settings 需要 contentAlign ("top"|"center") 或 layoutSync ("linked"|"content"|"independent")')
        }
      } else if (action === 'update_skin') {
        if (args.skin === null) {
          portal.skin = null
        } else if (typeof args.skin === 'object' && args.skin && !Array.isArray(args.skin)) {
          portal.skin = sanitizeSpaceSkin({
            ...(portal.skin ?? {}),
            ...(args.skin as Record<string, unknown>),
          })
        } else {
          throw new Error('update_skin 需要 skin 对象或 null')
        }
      } else if (action === 'remove_backdrop') {
        portal.backdrop = null
      } else if (action === 'toggle_backdrop') {
        if (!portal.backdrop) throw new Error('当前空间未配置动态背景')
        portal.backdrop = {
          ...portal.backdrop,
          enabled: typeof args.enabled === 'boolean' ? args.enabled : !portal.backdrop.enabled,
        }
      } else if (action === 'remove_overlay') {
        const overlayId = typeof args.overlayId === 'string' ? args.overlayId.trim() : ''
        portal.overlays = (portal.overlays ?? []).filter((o) =>
          overlayId ? o.id !== overlayId : o.pluginId !== pluginId,
        )
      } else if (action === 'toggle_overlay') {
        const overlayId = typeof args.overlayId === 'string' ? args.overlayId.trim() : ''
        portal.overlays = (portal.overlays ?? []).map((o) => {
          const match = overlayId ? o.id === overlayId : o.pluginId === pluginId
          return match
            ? { ...o, enabled: typeof args.enabled === 'boolean' ? args.enabled : !o.enabled }
            : o
        })
      } else if (action === 'remove_skin') {
        portal.skin = null
      } else {
        throw new Error(`不支持的 action: ${action}`)
      }

      const saved = await savePortalConfig(spaceId, portal, user.username)
      return toolText({ ok: true, scope: 'space', spaceId, portal: saved })
    }

    default:
      throw new Error(`未知工具: ${name}`)
  }
}

export async function GET() {
  return json({
    ok: true,
    ...SERVER_INFO,
    transport: 'streamable-http',
    auth: 'Authorization: Bearer <HICOMU_PAT>',
  })
}

export async function POST(request: Request) {
  let user: User
  try {
    user = await requireAuthorUser(request)
  } catch {
    return apiError('unauthorized', '请在请求头提供有效的 Authorization: Bearer hicomu_pat_... 令牌', 401)
  }

  let body: { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown }
  try {
    const parsed = (await request.json()) as unknown
    if (!parsed || typeof parsed !== 'object') return rpcErr(null, -32700, 'Parse error')
    body = parsed as typeof body
  } catch {
    return rpcErr(null, -32700, 'Parse error')
  }

  const method = typeof body.method === 'string' ? body.method : ''
  const params =
    body.params && typeof body.params === 'object' && !Array.isArray(body.params)
      ? (body.params as Record<string, unknown>)
      : {}

  if (method === 'initialize') {
    return rpcOk(body.id, {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {}, resources: {} },
      serverInfo: SERVER_INFO,
    })
  }
  if (method === 'notifications/initialized') {
    return new Response(null, { status: 202 })
  }
  if (method === 'ping') {
    return rpcOk(body.id, {})
  }
  if (method === 'tools/list') {
    return rpcOk(body.id, { tools: MCP_TOOLS })
  }
  if (method === 'resources/list') {
    return rpcOk(body.id, {
      resources: [
        {
          uri: 'hicomu://sdk/guide',
          name: 'HiComu Plugin SDK & Design Tokens Guide',
          mimeType: 'text/markdown',
        },
      ],
    })
  }
  if (method === 'resources/read') {
    if (params.uri === 'hicomu://sdk/guide') {
      return rpcOk(body.id, {
        contents: [
          {
            uri: 'hicomu://sdk/guide',
            mimeType: 'text/markdown',
            text: buildHiComuSdkGuide(),
          },
        ],
      })
    }
    return rpcErr(body.id, -32602, 'Unknown resource URI')
  }
  if (method === 'tools/call') {
    const toolName = typeof params.name === 'string' ? params.name : ''
    const toolArgs =
      params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
        ? (params.arguments as Record<string, unknown>)
        : {}
    try {
      return rpcOk(body.id, await handleToolCall(user, toolName, toolArgs))
    } catch (err) {
      return rpcOk(body.id, {
        isError: true,
        content: [{ type: 'text', text: (err as Error).message || '工具调用失败' }],
      })
    }
  }

  return rpcErr(body.id, -32601, `Method not found: ${method}`)
}
