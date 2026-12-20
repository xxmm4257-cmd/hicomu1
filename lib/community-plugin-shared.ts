import type {
  ConfigFieldSchema,
  ConfigFieldType,
  Permission,
  PluginConfigSchema,
  PluginLibId,
  PluginPublishTier,
  PluginScope,
  PluginSurface,
} from './types'

/**
 * Constants and pure validators shared by the server registry and the browser
 * authoring/sandbox code. Keep this file free of Node imports: `lib/community-plugins.ts`
 * (server) re-exports these, and client components import them directly.
 */

export const COMMUNITY_PLUGIN_ID_RE = /^cp-[a-f0-9]{12}$/
export const COMMUNITY_PLUGIN_VERSION_RE = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/
/** One submitted HTML document (5 MB supports rich 3D worlds with embedded GLB models). */
export const COMMUNITY_PLUGIN_CODE_MAX = 5 * 1024 * 1024
/** Declared storage ceiling for a community plugin inside one space. */
export const COMMUNITY_PLUGIN_STORAGE_BYTES = 5 * 1024 * 1024

export const COMMUNITY_PLUGIN_NAME_MAX = 40
export const COMMUNITY_PLUGIN_DESCRIPTION_MAX = 120

/** Icons a community plugin may pick. Anything else would render inconsistently. */
export const COMMUNITY_PLUGIN_ICONS = [
  'puzzle',
  'star',
  'heart',
  'vote',
  'calendar',
  'link',
  'chat',
  'book',
  'image',
  'music',
  'game',
  'tool',
  'feed',
  'qa',
] as const

/** Join plugins (members.admit) are deliberately not open to community code yet. */
export const COMMUNITY_PLUGIN_PERMISSIONS: Permission[] = [
  'members.read',
  'content.read',
  'content.write',
  'media.write',
  'blog.read',
  'qa.read',
  'chat.read',
  'friends.read',
  'chat.send',
  'dm.send',
  'mailbox.anon',
  'visitor.write',
  'nav.external',
]

export const PLUGIN_PERMISSION_LABELS: Record<string, string> = {
  'members.read': '读取成员目录',
  'content.read': '读取本插件内容',
  'content.write': '写入本插件内容',
  'media.write': '上传媒体',
  'blog.read': '读取空间博客',
  'qa.read': '读取空间问答',
  'chat.read': '读取社区群聊',
  'friends.read': '读取我的私友列表',
  'chat.send': '在群聊发送消息（需确认）',
  'dm.send': '向私友/成员发私信（需确认）',
  'mailbox.anon': '使用社区匿名信箱（服务端隔离，仅收发双方可见）',
  'visitor.write': '允许访客写入互动/留言（家 / 浏览页）',
  'nav.external': '允许打开外部链接与站内跳转（仅管理员可授予）',
}

export const PLUGIN_SCOPES: PluginScope[] = ['home', 'community', 'personal', 'both']
export const PLUGIN_PUBLISH_TIERS: PluginPublishTier[] = ['private', 'space', 'site']

export interface PluginLibMeta {
  id: PluginLibId
  name: string
  file: string
  globalName: string
  description: string
}

/**
 * Host-bundled libraries living under `public/plugin-libs/`.
 * Injected locally into sandbox srcdoc so plugins stay fast, offline-ready, and CSP-safe.
 */
export const PLUGIN_LIB_CATALOG: Record<PluginLibId, PluginLibMeta> = {
  three: {
    id: 'three',
    name: 'Three.js (3D / WebGL)',
    file: 'three.min.js',
    globalName: 'THREE',
    description: '3D 场景、粒子背景与 WebGL 渲染库（全局变量 window.THREE）',
  },
  chart: {
    id: 'chart',
    name: 'Chart.js (数据图表)',
    file: 'chart.umd.min.js',
    globalName: 'Chart',
    description: '折线图、柱状图、饼图与雷达图等可视化图表（全局变量 window.Chart）',
  },
  marked: {
    id: 'marked',
    name: 'Marked (Markdown 解析)',
    file: 'marked.min.js',
    globalName: 'marked',
    description: '将 Markdown 文本渲染为结构化 HTML（全局变量 window.marked）',
  },
  matter: {
    id: 'matter',
    name: 'Matter.js (2D 物理引擎)',
    file: 'matter.min.js',
    globalName: 'Matter',
    description: '刚体碰撞、重力、弹球与物理互动小游戏引擎（全局变量 window.Matter）',
  },
  confetti: {
    id: 'confetti',
    name: 'Canvas Confetti (庆祝礼花)',
    file: 'confetti.browser.min.js',
    globalName: 'confetti',
    description: '轻量五彩纸屑礼花粒子特效（全局变量 window.confetti）',
  },
}

export const PLUGIN_LIB_IDS = Object.keys(PLUGIN_LIB_CATALOG) as PluginLibId[]

export function isPluginLibId(value: unknown): value is PluginLibId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(PLUGIN_LIB_CATALOG, value)
}

export function normalizePluginLibs(raw: unknown): PluginLibId[] {
  if (!Array.isArray(raw)) return []
  const out: PluginLibId[] = []
  for (const item of raw) {
    if (isPluginLibId(item) && !out.includes(item)) out.push(item)
  }
  return out
}

/** Default allowlisted third-party media/music iframe domains. */
export const DEFAULT_EMBED_DOMAINS = [
  'music.163.com',
  'player.bilibili.com',
  'open.spotify.com',
  'y.qq.com',
  'i.y.qq.com',
  'embed.music.apple.com',
  'w.soundcloud.com',
  'www.youtube-nocookie.com',
] as const

const DOMAIN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/

/** Normalize a domain or URL into a bare lowercase hostname for CSP `frame-src`. */
export function normalizeEmbedDomain(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  let host = raw.trim().toLowerCase()
  if (!host) return null
  if (host.includes('://')) {
    try {
      host = new URL(host).hostname.toLowerCase()
    } catch {
      return null
    }
  } else {
    host = host.split('/')[0].split(':')[0]
  }
  if (!DOMAIN_RE.test(host)) return null
  return host
}

export function normalizeEmbedDomains(raw: unknown, max = 12): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const item of raw) {
    const domain = normalizeEmbedDomain(item)
    if (domain && !out.includes(domain)) {
      out.push(domain)
      if (out.length >= max) break
    }
  }
  return out
}

const CONFIG_FIELD_TYPES = new Set<ConfigFieldType>([
  'string',
  'textarea',
  'number',
  'boolean',
  'color',
  'select',
  'image',
  'audio',
  'url',
])

const FIELD_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Normalize a plugin's `configSchema` into a safe, strongly-typed schema used by the
 * 普通模式 (zero-code) SchemaForm editor. Invalid/unknown properties are dropped cleanly.
 */
export function parseConfigSchema(raw: unknown): PluginConfigSchema {
  const properties: Record<string, ConfigFieldSchema> = {}
  if (!isRecord(raw) || !isRecord(raw.properties)) {
    return { type: 'object', properties }
  }
  let count = 0
  for (const [key, value] of Object.entries(raw.properties)) {
    if (count >= 40) break
    if (!FIELD_KEY_RE.test(key) || !isRecord(value)) continue
    const type = value.type
    if (typeof type !== 'string' || !CONFIG_FIELD_TYPES.has(type as ConfigFieldType)) continue
    const label =
      typeof value.label === 'string' && value.label.trim()
        ? value.label.trim().slice(0, 48)
        : key
    const field: ConfigFieldSchema = {
      type: type as ConfigFieldType,
      label,
    }
    if (typeof value.description === 'string' && value.description.trim()) {
      field.description = value.description.trim().slice(0, 160)
    }
    if (typeof value.group === 'string' && value.group.trim()) {
      field.group = value.group.trim().slice(0, 32)
    }
    if (typeof value.min === 'number' && Number.isFinite(value.min)) field.min = value.min
    if (typeof value.max === 'number' && Number.isFinite(value.max)) field.max = value.max
    if (typeof value.step === 'number' && Number.isFinite(value.step) && value.step > 0) {
      field.step = value.step
    }
    if (field.type === 'select' && Array.isArray(value.options)) {
      const options: Array<{ label: string; value: string }> = []
      for (const opt of value.options) {
        if (typeof opt === 'string' && opt.trim()) {
          options.push({ label: opt.trim().slice(0, 48), value: opt.trim().slice(0, 64) })
        } else if (isRecord(opt) && typeof opt.value === 'string') {
          const val = opt.value.slice(0, 64)
          const lbl =
            typeof opt.label === 'string' && opt.label.trim() ? opt.label.trim().slice(0, 48) : val
          options.push({ label: lbl, value: val })
        }
        if (options.length >= 30) break
      }
      field.options = options
    }
    if (value.default !== undefined) {
      if (field.type === 'number' && typeof value.default === 'number' && Number.isFinite(value.default)) {
        field.default = value.default
      } else if (field.type === 'boolean' && typeof value.default === 'boolean') {
        field.default = value.default
      } else if (
        (field.type === 'string' ||
          field.type === 'textarea' ||
          field.type === 'color' ||
          field.type === 'select' ||
          field.type === 'image' ||
          field.type === 'audio' ||
          field.type === 'url') &&
        typeof value.default === 'string'
      ) {
        field.default = value.default.slice(0, 4000)
      }
    }
    properties[key] = field
    count += 1
  }
  return { type: 'object', properties }
}

export function defaultConfigFromSchema(rawSchema: unknown): Record<string, unknown> {
  const schema = parseConfigSchema(rawSchema)
  const out: Record<string, unknown> = {}
  for (const [key, field] of Object.entries(schema.properties)) {
    if (field.default !== undefined) {
      out[key] = field.default
    } else if (field.type === 'boolean') {
      out[key] = false
    } else if (field.type === 'number') {
      out[key] = field.min ?? 0
    } else if (field.type === 'select' && field.options && field.options.length > 0) {
      out[key] = field.options[0].value
    } else if (field.type === 'color') {
      out[key] = '#3b82f6'
    } else {
      out[key] = ''
    }
  }
  return out
}

export type PluginSurfaceKind =
  | 'page'
  | 'home-widget'
  | 'space-backdrop'
  | 'space-overlay'
  | 'theme-skin'
  | 'shell-dock'
  | 'shell-tab'
  | 'chat-tool'
  | 'content-addon'

/** Build normalized PluginSurface entries from high-level surface kinds or raw manifest surfaces. */
export function buildCustomPluginSurfaces(input: {
  pluginId: string
  name: string
  route: string
  surfaceKinds?: PluginSurfaceKind[]
  rawSurfaces?: unknown
}): PluginSurface[] {
  const out: PluginSurface[] = []
  const hasType = (type: PluginSurface['type']) => out.some((s) => s.type === type)

  if (Array.isArray(input.rawSurfaces) && input.rawSurfaces.length > 0) {
    for (const raw of input.rawSurfaces) {
      if (!isRecord(raw) || typeof raw.type !== 'string') continue
      if (raw.type === 'nav' && !hasType('nav')) {
        out.push({ type: 'nav', label: input.name, route: input.route })
      } else if (raw.type === 'home-module' && !hasType('home-module')) {
        out.push({ type: 'home-module', slot: 'main', size: 'full' })
      } else if (raw.type === 'home-widget' && !hasType('home-widget')) {
        const defaultHeight =
          typeof raw.defaultHeight === 'number' && Number.isFinite(raw.defaultHeight)
            ? Math.max(80, Math.min(1200, Math.round(raw.defaultHeight)))
            : 320
        out.push({ type: 'home-widget', defaultHeight })
      } else if (raw.type === 'space-backdrop' && !hasType('space-backdrop')) {
        out.push({ type: 'space-backdrop', interactive: raw.interactive === true })
      } else if (raw.type === 'space-overlay' && !hasType('space-overlay')) {
        const trigger =
          raw.trigger === 'always' || raw.trigger === 'hotkey' || raw.trigger === 'button'
            ? raw.trigger
            : 'button'
        const hotkey = typeof raw.hotkey === 'string' ? raw.hotkey.trim().slice(0, 64) : undefined
        const label = typeof raw.label === 'string' ? raw.label.trim().slice(0, 24) : undefined
        out.push({
          type: 'space-overlay',
          trigger,
          ...(hotkey ? { hotkey } : {}),
          ...(label ? { label } : {}),
        })
      } else if (raw.type === 'theme-skin' && !hasType('theme-skin')) {
        out.push({ type: 'theme-skin' })
      } else if (raw.type === 'shell-dock' && !hasType('shell-dock')) {
        const label = typeof raw.label === 'string' ? raw.label.trim().slice(0, 16) : undefined
        const defaultHeight =
          typeof raw.defaultHeight === 'number' && Number.isFinite(raw.defaultHeight)
            ? Math.max(100, Math.min(480, Math.round(raw.defaultHeight)))
            : 240
        out.push({ type: 'shell-dock', ...(label ? { label } : {}), defaultHeight })
      } else if (raw.type === 'shell-tab' && !hasType('shell-tab')) {
        const label =
          typeof raw.label === 'string' && raw.label.trim()
            ? raw.label.trim().slice(0, 16)
            : input.name.slice(0, 16)
        out.push({ type: 'shell-tab', label })
      } else if (raw.type === 'chat-tool' && !hasType('chat-tool')) {
        const label =
          typeof raw.label === 'string' && raw.label.trim()
            ? raw.label.trim().slice(0, 16)
            : input.name.slice(0, 16)
        out.push({ type: 'chat-tool', label })
      } else if (raw.type === 'content-addon' && !hasType('content-addon')) {
        const target = raw.target === 'blog' || raw.target === 'qa' || raw.target === 'both' ? raw.target : 'both'
        const position = raw.position === 'top' || raw.position === 'bottom' ? raw.position : undefined
        out.push({ type: 'content-addon', target, ...(position ? { position } : {}) })
      }
    }
  } else if (Array.isArray(input.surfaceKinds) && input.surfaceKinds.length > 0) {
    for (const kind of input.surfaceKinds) {
      if (kind === 'page' && !hasType('nav')) {
        out.push({ type: 'nav', label: input.name, route: input.route })
        if (!hasType('home-module')) out.push({ type: 'home-module', slot: 'main', size: 'full' })
      } else if (kind === 'home-widget' && !hasType('home-widget')) {
        out.push({ type: 'home-widget', defaultHeight: 320 })
        if (!hasType('home-module')) out.push({ type: 'home-module', slot: 'main', size: 'full' })
      } else if (kind === 'space-backdrop' && !hasType('space-backdrop')) {
        out.push({ type: 'space-backdrop', interactive: false })
      } else if (kind === 'space-overlay' && !hasType('space-overlay')) {
        out.push({ type: 'space-overlay', trigger: 'button', label: input.name.slice(0, 12) })
      } else if (kind === 'theme-skin' && !hasType('theme-skin')) {
        out.push({ type: 'theme-skin' })
      } else if (kind === 'shell-dock' && !hasType('shell-dock')) {
        out.push({ type: 'shell-dock', label: input.name.slice(0, 16), defaultHeight: 240 })
      } else if (kind === 'shell-tab' && !hasType('shell-tab')) {
        out.push({ type: 'shell-tab', label: input.name.slice(0, 16) })
      } else if (kind === 'chat-tool' && !hasType('chat-tool')) {
        out.push({ type: 'chat-tool', label: input.name.slice(0, 16) })
      } else if (kind === 'content-addon' && !hasType('content-addon')) {
        out.push({ type: 'content-addon', target: 'both' })
      }
    }
  }

  if (out.length === 0) {
    out.push(
      { type: 'nav', label: input.name, route: input.route },
      { type: 'home-module', slot: 'main', size: 'full' },
      { type: 'home-widget', defaultHeight: 320 },
    )
  }
  return out
}
