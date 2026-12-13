import { officialPlugins } from './plugins/registry'
import type {
  PluginManifest,
  PortalConfig,
  PortalModule,
  PortalModuleMode,
  PortalPreset,
  SpaceKind,
} from './types'

/**
 * Pure module rules shared by the server and the settings editor. No Node imports: both
 * sides need to know which modes a plugin offers and how a starter layout is built.
 */

export const PORTAL_PRESETS: PortalPreset[] = ['entry', 'stream', 'grid', 'hc']
export const DEFAULT_PORTAL_LIMIT = 5
export const MAX_PORTAL_LIMIT = 20
export const MAX_PORTAL_MODULES = 60
export const MAX_MODULE_TITLE = 80
export const MAX_MODULE_CONFIG_BYTES = 16 * 1024
/** A page never loads more than this many rows per plugin, even with many streams. */
export const MAX_TOTAL_STREAM_ITEMS = 120

export const MODULE_ID_RE = /^[a-zA-Z0-9-]{1,64}$/
const PLUGIN_ID_RE = /^[a-z0-9-]{1,32}$/
/** Same shape as lib/plugin-catalog's community ids; kept local so this file stays pure. */
const COMMUNITY_PLUGIN_ID_RE = /^cp-[a-f0-9]{12}$/
const STREAM_PLUGIN_IDS = new Set(['feed', 'blog', 'qa', 'programs', 'communities'])

export function isPortalPreset(value: unknown): value is PortalPreset {
  return value === 'entry' || value === 'stream' || value === 'grid' || value === 'hc'
}

export function isPortalModuleMode(value: unknown): value is PortalModuleMode {
  return (
    value === 'entry' ||
    value === 'stream' ||
    value === 'widget' ||
    value === 'header' ||
    value === 'chat' ||
    value === 'text' ||
    value === 'image' ||
    value === 'music' ||
    value === 'explore'
  )
}

export function pluginHasModule(plugin: PluginManifest): boolean {
  return plugin.surfaces.some(
    (surface) => surface.type === 'home-module' || surface.type === 'home-widget',
  )
}

/**
 * Which render shapes a plugin can take. `space-header`, `chat` and `text-block` are
 * single-purpose; content plugins can be an entry link or an embedded stream; custom
 * authored plugins (`cp-*`) can be rendered inline as a live `widget` or as an `entry`.
 */
export function moduleModesFor(pluginId: string): PortalModuleMode[] {
  if (pluginId === 'space-header') return ['header']
  if (pluginId === 'chat') return ['chat']
  if (pluginId === 'text-block') return ['text']
  if (pluginId === 'image-block') return ['image']
  if (pluginId === 'music') return ['music']
  if (pluginId === 'explore') return ['explore']
  if (STREAM_PLUGIN_IDS.has(pluginId)) return ['stream', 'entry']
  if (COMMUNITY_PLUGIN_ID_RE.test(pluginId)) return ['widget', 'entry']
  return ['entry']
}

export function isStreamablePlugin(pluginId: string): boolean {
  return STREAM_PLUGIN_IDS.has(pluginId)
}

export function clampPortalLimit(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_PORTAL_LIMIT
  return Math.max(1, Math.min(MAX_PORTAL_LIMIT, Math.floor(value)))
}

export function defaultModuleConfig(
  pluginId: string,
  mode: PortalModuleMode,
): Record<string, unknown> {
  if (pluginId === 'space-header') {
    return { style: 'hero', showIntro: true, showMemberCount: true, showCompose: true }
  }
  if (pluginId === 'text-block') {
    return { text: '', align: 'left', color: null }
  }
  if (pluginId === 'image-block') {
    return { src: null, alt: '', caption: '' }
  }
  if (pluginId === 'music') {
    return { src: null, title: '', artist: '' }
  }
  if (mode === 'stream') return { layout: 'list' }
  return {}
}

export function makeModule(input: {
  id: string
  pluginId: string
  mode?: PortalModuleMode
  title?: string
  limit?: number
  config?: Record<string, unknown>
}): PortalModule {
  const modes = moduleModesFor(input.pluginId)
  const requested = input.mode && modes.includes(input.mode) ? input.mode : modes[0]
  const config = {
    ...defaultModuleConfig(input.pluginId, requested),
    ...(input.config ?? {}),
  }
  const title = input.title?.trim()
  return {
    id: input.id,
    pluginId: input.pluginId,
    mode: requested,
    ...(title ? { title } : {}),
    limit: clampPortalLimit(input.limit),
    config,
  }
}

/** Every plugin id that can be placed as a module. */
export function modulePluginIds(): string[] {
  return Object.values(officialPlugins)
    .filter((plugin) => pluginHasModule(plugin) && !plugin.surfaces.some((s) => s.type === 'join'))
    .map((plugin) => plugin.id)
}

export function isValidModulePlugin(pluginId: string): boolean {
  if (!PLUGIN_ID_RE.test(pluginId)) return false
  if (COMMUNITY_PLUGIN_ID_RE.test(pluginId)) return true
  return Boolean(officialPlugins[pluginId]) && pluginHasModule(officialPlugins[pluginId])
}

/**
 * A starter is a one-click arrangement, not a rendering mode. The saved module list is
 * authoritative; applying a starter replaces it locally until the owner saves.
 */
export function starterModules(
  preset: PortalPreset,
  installedIds: Iterable<string>,
  kind: SpaceKind,
  makeId: () => string,
): PortalModule[] {
  const installed = new Set(installedIds)
  const modules: PortalModule[] = []
  const add = (
    pluginId: string,
    mode: PortalModuleMode,
    options: { title?: string; limit?: number; config?: Record<string, unknown> } = {},
  ) => {
    if (!installed.has(pluginId) || !officialPlugins[pluginId]) return
    modules.push(makeModule({ id: makeId(), pluginId, mode, ...options }))
  }

  // The identity header is always part of a community/home starter. A legacy space that
  // never installed its plugin must not lose it. Explore has fixed page chrome and no
  // header module in its catalog.
  if (kind !== 'explore' && officialPlugins['space-header']) {
    modules.push(
      makeModule({
        id: makeId(),
        pluginId: 'space-header',
        mode: 'header',
        config: { style: preset === 'hc' ? 'hc' : 'hero' },
      }),
    )
  }
  if (kind === 'explore') {
    const addExplore = (
      pluginId: string,
      mode: PortalModuleMode,
      options: { title?: string; limit?: number; config?: Record<string, unknown> } = {},
    ) => {
      if (!officialPlugins[pluginId]) return
      modules.push(makeModule({ id: makeId(), pluginId, mode, ...options }))
    }
    addExplore('communities', 'stream', { limit: 6, title: '推荐社区' })
    addExplore('blog', 'stream', { config: { layout: 'grid' }, limit: 6, title: '公开博客' })
    addExplore('qa', 'stream', { limit: 6, title: '公开问答' })
    addExplore('programs', 'stream', { limit: 6, title: '公开小程序' })
    addExplore('feed', 'stream', { limit: 5, title: '公开动态' })
    return modules
  }
  if (kind === 'community' && preset !== 'hc') add('chat', 'chat')

  if (preset === 'entry') {
    for (const pluginId of ['feed', 'blog', 'qa']) add(pluginId, 'entry')
    return modules
  }

  if (preset === 'stream' || preset === 'grid') {
    for (const pluginId of ['feed', 'blog', 'qa']) {
      add(pluginId, 'stream', { config: { layout: preset === 'grid' ? 'grid' : 'list' } })
    }
    return modules
  }

  // HC-shaped starter: 6 blog cards → Q&A shelf → 6 more → programs shelf → rest.
  add('blog', 'stream', { config: { layout: 'grid' }, limit: 6, title: '最新文章' })
  add('qa', 'stream', { limit: 8, title: '问答 · 大家在问' })
  add('blog', 'stream', { config: { layout: 'grid' }, limit: 6, title: '继续阅读' })
  add('programs', 'stream', { limit: 8, title: '小程序' })
  add('blog', 'stream', { config: { layout: 'grid' }, limit: 20, title: '更多文章' })
  add('chat', 'chat')
  return modules
}

export function layoutFromPortal(portal: PortalConfig): string[] {
  return [...new Set(portal.modules.map((module) => module.pluginId))]
}

export function moduleTitle(module: PortalModule, pluginName: string): string {
  return module.title?.trim() || pluginName
}
