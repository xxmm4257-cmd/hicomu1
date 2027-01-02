import { officialPlugins } from './plugins/registry'

function newUuid(): string {
  return globalThis.crypto.randomUUID()
}
import { textBlockText } from './text-block'
import { parsePortalLayouts } from './portal-layout'
import {
  DEFAULT_PORTAL_LIMIT,
  MAX_MODULE_CONFIG_BYTES,
  MAX_MODULE_TITLE,
  MAX_PORTAL_LIMIT,
  MAX_PORTAL_MODULES,
  MODULE_ID_RE,
  PORTAL_PRESETS,
  clampPortalLimit,
  defaultModuleConfig,
  isPortalModuleMode,
  isPortalPreset,
  isValidModulePlugin,
  layoutFromPortal,
  makeModule,
  moduleModesFor,
  pluginHasModule,
  starterModules,
} from './portal-modules'
import type {
  PluginManifest,
  PortalConfig,
  PortalModule,
  PortalModuleMode,
  PortalPreset,
  SpaceBackdropConfig,
  SpaceManifest,
  SpaceOverlayConfig,
  SpaceSkinConfig,
} from './types'
import { isCommunityPluginId } from './plugin-catalog'

/**
 * Persistence/validation for space home modules. The ordered instance list is the truth;
 * `preset` only records which starter produced it. Legacy manifests (`layout: string[]`
 * or M2.6 modules without ids) are converted in memory with deterministic ids so an
 * inline edit can find the same instance it rendered.
 */

export type ResolvedPortalModuleKind = 'community' | 'home' | 'explore'

export interface ResolvedPortalModule {
  id: string
  plugin: PluginManifest
  mode: PortalModuleMode
  title?: string
  limit: number
  config: Record<string, unknown>
}

export function isRegisteredOnlyModule(module: Pick<PortalModule, 'config'>): boolean {
  return module.config?.registeredOnly === true
}

/**
 * Explore allows marking individual modules as registered-only previews. Unauthenticated
 * visitors never receive those modules or their backing data from the server.
 */
export function filterExploreModulesForViewer<T extends Pick<PortalModule, 'config'>>(
  modules: T[],
  signedIn: boolean,
): T[] {
  if (signedIn) return modules
  return modules.filter((module) => !isRegisteredOnlyModule(module))
}

export {
  DEFAULT_PORTAL_LIMIT,
  MAX_PORTAL_LIMIT,
  MAX_PORTAL_MODULES,
  PORTAL_PRESETS,
  clampPortalLimit,
  defaultModuleConfig,
  isPortalPreset,
  layoutFromPortal,
  makeModule,
  moduleModesFor,
  starterModules,
}
export type { PortalPreset }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function configBytes(value: unknown): number {
  try {
    return JSON.stringify(value).length
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

function parseModule(raw: unknown, seenIds: Set<string>): PortalModule {
  if (!isRecord(raw)) throw new Error('invalid_portal')
  const pluginId = raw.pluginId
  if (typeof pluginId !== 'string' || !isValidModulePlugin(pluginId)) {
    throw new Error('invalid_portal')
  }

  const modes = moduleModesFor(pluginId)
  const requested = isPortalModuleMode(raw.mode) ? raw.mode : undefined
  const mode: PortalModuleMode = requested && modes.includes(requested) ? requested : modes[0]

  let id: string
  if (typeof raw.id === 'string' && MODULE_ID_RE.test(raw.id) && !seenIds.has(raw.id)) {
    id = raw.id
  } else {
    id = newUuid()
  }
  seenIds.add(id)

  if (raw.title !== undefined && typeof raw.title !== 'string') throw new Error('invalid_portal')
  if (typeof raw.title === 'string' && [...raw.title].length > MAX_MODULE_TITLE) {
    throw new Error('invalid_portal')
  }
  if (raw.config !== undefined && !isRecord(raw.config)) throw new Error('invalid_portal')
  if (raw.config !== undefined && configBytes(raw.config) > MAX_MODULE_CONFIG_BYTES) {
    throw new Error('invalid_portal')
  }

  const config = {
    ...defaultModuleConfig(pluginId, mode),
    ...(isRecord(raw.config) ? raw.config : {}),
  }
  const title = typeof raw.title === 'string' ? raw.title.trim() : ''

  return {
    id,
    pluginId,
    mode,
    ...(title ? { title } : {}),
    limit: clampPortalLimit(raw.limit),
    config,
  }
}

function parseBackdrop(raw: unknown): SpaceBackdropConfig | null | undefined {
  if (raw === undefined) return undefined
  if (raw === null) return null
  if (!isRecord(raw)) throw new Error('invalid_portal')
  if (typeof raw.pluginId !== 'string' || !isCommunityPluginId(raw.pluginId)) {
    throw new Error('invalid_portal')
  }
  if (raw.config !== undefined && (!isRecord(raw.config) || configBytes(raw.config) > MAX_MODULE_CONFIG_BYTES)) {
    throw new Error('invalid_portal')
  }
  const themeMode =
    raw.themeMode === 'all' || raw.themeMode === 'dark' || raw.themeMode === 'light'
      ? raw.themeMode
      : undefined
  return {
    pluginId: raw.pluginId,
    enabled: raw.enabled !== false,
    ...(raw.interactive === true ? { interactive: true } : {}),
    ...(themeMode ? { themeMode } : {}),
    ...(isRecord(raw.config) ? { config: raw.config } : {}),
  }
}

function parseOverlays(raw: unknown): SpaceOverlayConfig[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw) || raw.length > 8) throw new Error('invalid_portal')
  const seen = new Set<string>()
  const out: SpaceOverlayConfig[] = []
  for (const item of raw) {
    if (!isRecord(item)) throw new Error('invalid_portal')
    if (typeof item.pluginId !== 'string' || !isCommunityPluginId(item.pluginId)) {
      throw new Error('invalid_portal')
    }
    const id =
      typeof item.id === 'string' && MODULE_ID_RE.test(item.id) && !seen.has(item.id)
        ? item.id
        : newUuid()
    seen.add(id)
    const trigger =
      item.trigger === 'always' || item.trigger === 'hotkey' || item.trigger === 'button'
        ? item.trigger
        : 'button'
    const hotkey = typeof item.hotkey === 'string' ? item.hotkey.trim().slice(0, 64) : undefined
    const label = typeof item.label === 'string' ? item.label.trim().slice(0, 24) : undefined
    if (item.config !== undefined && (!isRecord(item.config) || configBytes(item.config) > MAX_MODULE_CONFIG_BYTES)) {
      throw new Error('invalid_portal')
    }
    out.push({
      id,
      pluginId: item.pluginId,
      enabled: item.enabled !== false,
      trigger,
      ...(hotkey ? { hotkey } : {}),
      ...(label ? { label } : {}),
      ...(isRecord(item.config) ? { config: item.config } : {}),
    })
  }
  return out
}

export const ALLOWED_SKIN_CSS_VARS = new Set([
  '--hc-primary',
  '--hc-primary-ink',
  '--hc-primary-soft',
  '--hc-primary-tint',
  '--hc-bg',
  '--hc-surface',
  '--hc-surface-elevated',
  '--hc-surface-subtle',
  '--hc-text',
  '--hc-ink-2',
  '--hc-ink-3',
  '--hc-border',
  '--hc-border-strong',
  '--hc-radius',
  '--hc-shadow',
  '--hc-shadow-sm',
  '--hc-danger',
  '--hc-warn',
  '--hc-success',
])

const UNSAFE_CSS_RE = /[;{}<>\\]|url\s*\(|expression\s*\(|@import/i

function sanitizeCssScalar(raw: unknown, maxLen: number): string | null | undefined {
  if (raw === null) return null
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.length > maxLen || UNSAFE_CSS_RE.test(trimmed)) return undefined
  return trimmed
}

function sanitizeSkinVars(raw: unknown): Record<string, string> | null | undefined {
  if (raw === null) return null
  if (!isRecord(raw)) return undefined
  const out: Record<string, string> = {}
  let count = 0
  for (const [k, v] of Object.entries(raw)) {
    if (!ALLOWED_SKIN_CSS_VARS.has(k) || typeof v !== 'string') continue
    const clean = sanitizeCssScalar(v, 120)
    if (!clean) continue
    out[k] = clean
    count++
    if (count >= 20) break
  }
  return count > 0 ? out : null
}

/** Sanitize a partial or full `SpaceSkinConfig` object (shared by storage parser & live SDK bridge). */
export function sanitizeSpaceSkin(raw: Record<string, unknown>): SpaceSkinConfig {
  const out: SpaceSkinConfig = {}
  const bgImage = sanitizeCssScalar(raw.bgImage, 512)
  if (bgImage !== undefined) out.bgImage = bgImage
  const bgGradient = sanitizeCssScalar(raw.bgGradient, 300)
  if (bgGradient !== undefined) out.bgGradient = bgGradient
  const bgImageDark = sanitizeCssScalar(raw.bgImageDark, 512)
  if (bgImageDark !== undefined) out.bgImageDark = bgImageDark
  const bgGradientDark = sanitizeCssScalar(raw.bgGradientDark, 300)
  if (bgGradientDark !== undefined) out.bgGradientDark = bgGradientDark

  if (typeof raw.surfaceOpacity === 'number' && Number.isFinite(raw.surfaceOpacity)) {
    out.surfaceOpacity = Math.max(0.15, Math.min(1, Number(raw.surfaceOpacity.toFixed(2))))
  }
  if (typeof raw.blurPx === 'number' && Number.isFinite(raw.blurPx)) {
    out.blurPx = Math.max(0, Math.min(32, Math.round(raw.blurPx)))
  }
  const fontFamily = sanitizeCssScalar(raw.fontFamily, 120)
  if (fontFamily !== undefined) out.fontFamily = fontFamily
  if (typeof raw.radius === 'number' && Number.isFinite(raw.radius)) {
    out.radius = Math.max(0, Math.min(32, Math.round(raw.radius)))
  }
  const primary = sanitizeCssScalar(raw.primary, 64)
  if (primary !== undefined) out.primary = primary

  const customVars = sanitizeSkinVars(raw.customVars)
  if (customVars !== undefined) out.customVars = customVars
  const customVarsDark = sanitizeSkinVars(raw.customVarsDark)
  if (customVarsDark !== undefined) out.customVarsDark = customVarsDark

  if (raw.tone === 'auto' || raw.tone === 'light' || raw.tone === 'dark' || raw.tone === null) {
    out.tone = raw.tone
  }
  if (raw.chromeLayout === 'sidebar' || raw.chromeLayout === 'topbar' || raw.chromeLayout === null) {
    out.chromeLayout = raw.chromeLayout
  }
  if (typeof raw.heroMode === 'boolean' || raw.heroMode === null) {
    out.heroMode = raw.heroMode
  }
  if (raw.pluginId === null) out.pluginId = null
  else if (typeof raw.pluginId === 'string' && isCommunityPluginId(raw.pluginId)) {
    out.pluginId = raw.pluginId
  }
  return out
}

function parseSkin(raw: unknown): SpaceSkinConfig | null | undefined {
  if (raw === undefined) return undefined
  if (raw === null) return null
  if (!isRecord(raw)) throw new Error('invalid_portal')
  return sanitizeSpaceSkin(raw)
}

/** Strict parser for writes. Unknown plugins/modes fail the whole config. */
export function parsePortalConfig(raw: unknown, readStored = false): PortalConfig {
  if (!isRecord(raw)) throw new Error('invalid_portal')
  if (raw.preset !== undefined && !isPortalPreset(raw.preset)) throw new Error('invalid_portal')
  if (!Array.isArray(raw.modules) || raw.modules.length > MAX_PORTAL_MODULES) {
    throw new Error('invalid_portal')
  }
  const seenIds = new Set<string>()
  const modules = raw.modules.map((module) => parseModule(module, seenIds))
  // A space has one music player, not a playlist of duplicate players.
  if (modules.filter((module) => module.pluginId === 'music').length > 1) {
    throw new Error('invalid_portal')
  }
  // The site-wide public feed is a single stream, not a repeated block.
  if (modules.filter((module) => module.pluginId === 'explore').length > 1) {
    throw new Error('invalid_portal')
  }
  const backdrop = parseBackdrop(raw.backdrop)
  const overlays = parseOverlays(raw.overlays)
  const skin = parseSkin(raw.skin)
  let layouts: PortalConfig['layouts']
  if (raw.layouts !== undefined) {
    try {
      layouts = parsePortalLayouts(raw.layouts, modules, readStored)
    } catch (error) {
      if (!readStored) throw error
    }
  }
  const published = raw.publishedLayout
  if (!readStored && published !== undefined && published !== 'legacy' && published !== 'grid') throw new Error('invalid_portal')
  const rawAlign = raw.contentAlign
  if (!readStored && rawAlign !== undefined && rawAlign !== 'top' && rawAlign !== 'center') {
    throw new Error('invalid_portal')
  }
  const contentAlign = rawAlign === 'center' ? ('center' as const) : undefined
  const rawSync = raw.layoutSync
  if (
    !readStored &&
    rawSync !== undefined &&
    rawSync !== 'linked' &&
    rawSync !== 'content' &&
    rawSync !== 'independent'
  ) {
    throw new Error('invalid_portal')
  }
  const layoutSync =
    rawSync === 'linked' || rawSync === 'content' || rawSync === 'independent' ? rawSync : undefined
  const snapshot = raw.legacySnapshot
  let legacySnapshot: PortalConfig['legacySnapshot']
  if (snapshot !== undefined) {
    if (isRecord(snapshot) && (snapshot.source === 'pre_grid' || snapshot.source === 'compatibility') &&
      Array.isArray(snapshot.moduleIds) && snapshot.moduleIds.length <= MAX_PORTAL_MODULES &&
      snapshot.moduleIds.every((id) => typeof id === 'string' && MODULE_ID_RE.test(id))) {
      legacySnapshot = { source: snapshot.source, moduleIds: [...new Set<string>(snapshot.moduleIds)] }
    } else if (!readStored) throw new Error('invalid_portal')
  }
  return {
    ...(isPortalPreset(raw.preset) ? { preset: raw.preset } : {}),
    modules,
    ...(published === 'legacy' || (published === 'grid' && layouts) ? { publishedLayout: published } : {}),
    ...(legacySnapshot ? { legacySnapshot } : {}),
    ...(layoutSync ? { layoutSync } : {}),
    ...(contentAlign ? { contentAlign } : {}),
    ...(backdrop !== undefined ? { backdrop } : {}),
    ...(overlays !== undefined ? { overlays } : {}),
    ...(skin !== undefined ? { skin } : {}),
    ...(layouts !== undefined ? { layouts } : {}),
  }
}

/** Tolerant loader for manifests/templates: a malformed config falls back to legacy. */
export function normalizePortalConfig(raw: unknown): PortalConfig | null {
  try {
    return parsePortalConfig(raw, true)
  } catch {
    return null
  }
}

/** New-format manifests carry instance ids; M2.6 and earlier do not. */
export function isStoredPortal(raw: unknown): raw is PortalConfig {
  return (
    isRecord(raw) &&
    Array.isArray(raw.modules) &&
    raw.modules.every(
      (module) => isRecord(module) && typeof module.id === 'string' && MODULE_ID_RE.test(module.id),
    )
  )
}

interface LegacyModuleLike {
  pluginId: string
  mode?: unknown
  limit?: unknown
}

/**
 * Convert a legacy home into module instances with stable ids. The header/chat cards used
 * to be preset-driven chrome; here they become ordinary modules so the first save (or
 * inline text edit) turns the whole page into the explicit list model.
 */
export function legacyPortalModules(
  manifest: SpaceManifest,
  kind: ResolvedPortalModuleKind,
): PortalModule[] {
  const preset = manifest.portal?.preset ?? 'entry'
  const modules: PortalModule[] = []

  modules.push(
    makeModule({
      id: 'legacy-space-header',
      pluginId: 'space-header',
      mode: 'header',
      config: { style: preset === 'hc' ? 'hc' : 'hero' },
    }),
  )
  if (
    kind === 'community' &&
    manifest.plugins.some((install) => install.id === 'chat' && install.enabled)
  ) {
    modules.push(makeModule({ id: 'legacy-chat', pluginId: 'chat', mode: 'chat' }))
  }

  const source: LegacyModuleLike[] = Array.isArray(manifest.portal?.modules)
    ? manifest.portal.modules
    : manifest.layout.map((pluginId) => ({ pluginId, mode: 'entry', limit: DEFAULT_PORTAL_LIMIT }))

  let textAdded = false
  source.forEach((raw, index) => {
    if (typeof raw.pluginId !== 'string' || !officialPlugins[raw.pluginId]) return
    if (raw.pluginId === 'chat' || raw.pluginId === 'space-header') return
    const plugin = officialPlugins[raw.pluginId]
    if (!pluginHasModule(plugin)) return

    if (raw.pluginId === 'text-block') {
      const install = manifest.plugins.find((entry) => entry.id === 'text-block')
      modules.push(
        makeModule({
          id: `legacy-text-${index}`,
          pluginId: 'text-block',
          mode: 'text',
          limit: clampPortalLimit(raw.limit),
          config: { text: textBlockText(install?.config) },
        }),
      )
      textAdded = true
      return
    }

    const modes = moduleModesFor(raw.pluginId)
    // A legacy home always showed the personal blog as a stream, not an entry link.
    const stream =
      (raw.mode === 'stream' || (kind === 'home' && raw.pluginId === 'blog')) &&
      modes.includes('stream')
    modules.push(
      makeModule({
        id: `legacy-${index}-${raw.pluginId}`,
        pluginId: raw.pluginId,
        mode: stream ? 'stream' : 'entry',
        limit: clampPortalLimit(raw.limit),
        config: stream
          ? { layout: preset === 'grid' || (preset === 'hc' && raw.pluginId === 'blog') ? 'grid' : 'list' }
          : {},
      }),
    )
  })

  // M2.5 rendered an installed text block even when it was not part of the legacy layout.
  if (!textAdded) {
    const install = manifest.plugins.find((entry) => entry.id === 'text-block' && entry.enabled)
    if (install) {
      modules.push(
        makeModule({
          id: 'legacy-text-install',
          pluginId: 'text-block',
          mode: 'text',
          config: { text: textBlockText(install.config) },
        }),
      )
    }
  }

  // The old home always drew header → text block(s) → blog stream, regardless of layout.
  if (kind === 'home') {
    const header = modules.filter((module) => module.pluginId === 'space-header')
    const text = modules.filter((module) => module.pluginId === 'text-block')
    const rest = modules.filter(
      (module) => module.pluginId !== 'space-header' && module.pluginId !== 'text-block',
    )
    return [...header, ...text, ...rest]
  }
  return modules
}

/**
 * Effective, renderable modules for a space home: installed + enabled, ordered exactly
 * as saved, with personal hidden instances removed. A stored module list is never
 * auto-appended to — adding modules is an explicit edit.
 */
/**
 * The list the settings editor starts from. Unlike the render path it keeps modules of
 * installed-but-disabled plugins, so saving an unrelated layout change does not silently
 * delete them; the resolver hides them from the page until the plugin is re-enabled.
 */
export function portalModulesForEdit(
  manifest: SpaceManifest,
  kind: ResolvedPortalModuleKind = 'community',
): PortalModule[] {
  const stored = isStoredPortal(manifest.portal) ? normalizePortalConfig(manifest.portal) : null
  return stored?.modules ?? legacyPortalModules(manifest, kind)
}

export function resolvePortalModules(
  manifest: SpaceManifest,
  hiddenModules: string[] = [],
  kind: ResolvedPortalModuleKind = 'community',
  /** Approved community plugins (already filtered to this space's kind by the caller). */
  communityPlugins?: Map<string, PluginManifest>,
): ResolvedPortalModule[] {
  const stored = isStoredPortal(manifest.portal) ? normalizePortalConfig(manifest.portal) : null
  const source = stored?.modules ?? legacyPortalModules(manifest, kind)
  const hidden = new Set(hiddenModules)
  const out: ResolvedPortalModule[] = []

  source.forEach((module, index) => {
    // Personal hiding used to key on pluginId; keep that working for all instances, and
    // allow hiding a single instance by its id.
    if (hidden.has(module.id) || hidden.has(module.pluginId)) return
    const install = manifest.plugins.find((entry) => entry.id === module.pluginId)
    if (install && !install.enabled) return
    // The header predates its plugin install; a legacy page must keep its identity even
    // before the owner saves once. Explore hosts official content/block plugins without
    // requiring per-plugin install rows in its manifest.
    if (
      !install &&
      module.pluginId !== 'space-header' &&
      !(kind === 'explore' && officialPlugins[module.pluginId])
    ) {
      return
    }
    const plugin = officialPlugins[module.pluginId] ?? communityPlugins?.get(module.pluginId)
    if (!plugin || !pluginHasModule(plugin)) return
    const modes = moduleModesFor(module.pluginId)
    const mode: PortalModuleMode = modes.includes(module.mode) ? module.mode : modes[0]
    out.push({
      id: MODULE_ID_RE.test(module.id) ? module.id : `legacy-${index}-${module.pluginId}`,
      plugin,
      mode,
      ...(module.title ? { title: module.title } : {}),
      limit: clampPortalLimit(module.limit),
      config: module.config,
    })
  })

  return out
}

export function effectivePreset(manifest: SpaceManifest): PortalPreset {
  return manifest.portal?.preset ?? 'entry'
}
