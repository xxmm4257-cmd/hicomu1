import {
  COMMUNITY_PLUGIN_ICONS,
  COMMUNITY_PLUGIN_PERMISSIONS,
  DEFAULT_EMBED_DOMAINS,
  PLUGIN_LIB_CATALOG,
  normalizeEmbedDomains,
  normalizePluginLibs,
  parseConfigSchema,
  type PluginSurfaceKind,
} from './community-plugin-shared'
import { findAiPreset, isValidAiBaseUrl, type AiProtocol } from './ai-presets'
import { assertSafeAiBaseUrl, formatAiUpstreamError, safeAiFetch } from './ai-fetch'
import type { Permission, PluginLibId } from './types'

export interface AiChatMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface PluginDraftPayload {
  name: string
  description: string
  icon: string
  surfaceKinds: PluginSurfaceKind[]
  libs: PluginLibId[]
  embedDomains: string[]
  permissions: Permission[]
  configSchema: Record<string, unknown>
  code: string
}

export interface AiGenerateResult {
  summary: string
  draft: PluginDraftPayload
}

/** Shared SDK reference fed to both the in-app AI Studio and external MCP clients. */
export function buildHiComuSdkGuide(): string {
  const libsDoc = Object.values(PLUGIN_LIB_CATALOG)
    .map((l) => `- \`${l.id}\`: ${l.name} (window.${l.globalName}) — ${l.description}`)
    .join('\n')

  return `# HiComu 插件开发与 SDK 规范

## 1. 运行环境
- 插件是一个单文件 HTML 文档，运行在安全沙箱 iframe (\`sandbox="allow-scripts"\`) 中。
- 默认禁止外部网络请求 (\`connect-src 'none'\`)，但可通过 \`embedDomains\` 放行音乐/媒体外链 iframe（如 ${DEFAULT_EMBED_DOMAINS.slice(0, 5).join(', ')}）。
- 宿主会自动注入以下设计变量（支持明暗主题自动切换）：
  \`--hc-primary\`, \`--hc-primary-ink\`, \`--hc-primary-soft\`, \`--hc-primary-tint\`, \`--hc-bg\`, \`--hc-surface\`, \`--hc-surface-elevated\`, \`--hc-text\`, \`--hc-ink-2\`, \`--hc-ink-3\`, \`--hc-border\`, \`--hc-border-strong\`, \`--hc-radius\`。
- **色彩对比度硬性要求**：正文必须使用 \`var(--hc-text)\` / \`var(--hc-ink-2)\`，避免文字颜色与 \`--hc-primary\`、\`--hc-bg\` 或 \`--hc-surface\` 相近重合导致看不清；在 \`--hc-primary\` 背景上只放高对比度反白文字。

## 2. 内置本地库 (\`libs\`)
声明后宿主从本地直接注入，无需 CDN：
${libsDoc}

## 3. 宿主 SDK (\`window.hic\`)
所有异步方法均返回 Promise：
- \`hic.space.get()\` → \`{ id, slug, name, intro, kind, theme }\`
- \`hic.me.get()\` → \`{ username, displayName, avatarColor, avatarImage, role }\`
- \`hic.members.list()\` → 需 \`members.read\` 权限
- \`hic.config.get()\` → 返回当前实例的配置对象（对应 \`configSchema\`）
- \`hic.config.onChange((cfg) => ...)\` → 用户在普通模式调节参数时实时触发，无需刷新
- \`hic.theme.onChange(({ colorScheme, vars }) => ...)\` → 宿主明暗/主题切换时触发
- \`hic.theme.setSkin(patch)\` → 仅 \`theme-skin\` / \`space-backdrop\` 模式可用，向当前空间安全下发页面级皮肤覆盖（支持 \`bgImage\` / \`bgGradient\` / \`bgImageDark\` / \`bgGradientDark\` / \`surfaceOpacity\` / \`blurPx\` / \`fontFamily\` / \`radius\` / \`primary\` / \`tone\` / \`chromeLayout\` (\`'sidebar' | 'topbar'\`) / \`heroMode\` (\`boolean\` 无边框头图) / \`customVars\` / \`customVarsDark\`）
- \`hic.ui.mode\` → \`'page' | 'widget' | 'backdrop' | 'overlay' | 'skin'\`
- \`hic.ui.resize(height?)\` → 主动上报小部件高度（widget 模式也自带 ResizeObserver）
- \`hic.ui.close()\` → 关闭当前浮层/彩蛋（overlay 模式）
- \`hic.ui.fullscreen(enable?)\` → 切换或设置插件全屏展示（桌面端优先原生 Fullscreen API，移动端/iOS 自动降级全视口沉浸）
- \`hic.ui.open(url)\` → 打开站内路径（如 \`/explore\`）或外部 \`https://\` 链接（需管理员授予 \`nav.external\` 权限；有该权限时 \`<a target="_blank">\` 也可直接跳出沙箱）
- \`hic.store.get(key)\` / \`set(key, stringValue)\` / \`remove(key)\` / \`clear()\` / \`usage()\` → 空间内插件专属 KV 存储（5MB，值必须是字符串，对象请 JSON.stringify）
- \`hic.content.list({ limit, before })\` / \`create({ title, body, anonymous })\` / \`update({ id, title, body })\` / \`delete(id)\` → 需 \`content.read\` / \`content.write\` 权限（若插件用于“家”或“浏览页/探索页”且希望来访用户也能留言/互动/投稿，需额外声明 \`visitor.write\` 权限；同插件 \`home-widget\` 与 \`page\` 共享数据）
- \`hic.mailbox.send({ mode, to?, count?, body, paper? })\` / \`list({ box? })\` / \`get(threadId, { markRead? })\` / \`reply(threadId, { body, paper? })\` / \`recall(threadId, messageId)\` / \`hide(threadId)\` / \`unread()\` / \`papers.list()\` / \`papers.save(papers)\` → 需 \`mailbox.anon\` 权限，社区内服务端私密隔离匿名信箱（仅收发双方可见，自动脱敏匿名代号，支持宿主入口未读红点）
- \`hic.room.join()\` / \`leave()\` / \`setPresence(stateObj)\` / \`emit(eventType, payload)\` / \`onPresence((players) => ...)\` / \`onEvent((ev) => ...)\` → 轻量房间实时广播与多人同屏状态（每个玩家拥有独立状态槽不互相覆盖，适合实时弹幕、RPG 走位互动、协作白板）
- \`hic.media.upload({ accept? })\` → 唤起宿主文件选择框上传图片（≤6MB）、音频（≤20MB）或 PDF（≤30MB）到当前空间媒体库并返回 \`{ url, fullUrl, bytes, name, mime }\`
- \`hic.media.preview({ url, title?, mime? })\` → 在宿主层弹出原生 PDF 阅读器或高清图片预览浮层（带新窗口打开与下载按钮，仅限本站 \`/api/media/...\` 资源）
- \`hic.bus.emit(topic, payload)\` / \`on(topic, cb)\` → 同页面多插件轻量事件总线（如小部件直接通知背景层发射弹幕）

## 4. 区域槽位 (\`surfaceKinds\`)
- \`home-widget\`: 嵌入主页的交互小部件（默认透明底、适配容器宽度）
- \`space-backdrop\`: 空间全屏背景层（如 Three.js 星空、Canvas 动画，\`html,body{width:100%;height:100%;overflow:hidden}\`）
- \`space-overlay\`: 悬浮层/彩蛋（如按键触发马里奥小游戏、悬浮音乐台，内部可调用 \`hic.ui.close()\` 关闭）
- \`theme-skin\`: 空间级整页主题皮肤（通过 \`configSchema\` 默认值或运行时的 \`hic.theme.setSkin(patch)\` 安全改写当前空间的背景、毛玻璃、圆角、主色与 \`--hc-*\` 令牌）
- \`page\`: 独立全页应用

## 5. 普通模式可调参数 (\`configSchema\`)
必须将用户未来可能想调整的文案、配色、速度、开关、音乐链接等抽离进 \`configSchema\`，并在脚本中读取 \`hic.config.get()\` 与监听 \`hic.config.onChange\`：
\`\`\`json
{
  "type": "object",
  "properties": {
    "title": { "type": "string", "label": "标题", "default": "我的小组件" },
    "accentColor": { "type": "color", "label": "强调色", "default": "#3b82f6" },
    "speed": { "type": "number", "label": "动画速度", "min": 1, "max": 10, "step": 1, "default": 4 },
    "showClock": { "type": "boolean", "label": "显示时钟", "default": true }
  }
}
\`\`\`
支持的字段类型：\`string | textarea | number | boolean | color | select | image | audio | url\`。

## 6. 主页模块与页面布局设置（MCP / 创作助手通用）
- **自定义模块 \`config\`**：
  - \`hideTitle\`: \`boolean\`（\`true\` 时隐藏外层卡片标题栏，进入无边框展开模式）
  - \`widgetHeight\`: \`number\`（80~1600 px 固定沙箱高度；省略或 \`null\` 则按内容自适应）
  - 模块形态 \`mode\`：自定义插件支持 \`'widget'\`（直接嵌入）与 \`'entry'\`（入口卡片）
- **空间皮肤 \`skin\`**：除背景/毛玻璃/圆角/主色/明暗变量外，支持 \`chromeLayout: 'sidebar' | 'topbar'\`（左侧栏或顶部单行导航）与 \`heroMode: boolean\`（全幅背景上的无边框大标题头图）。
- **页面级排布**：支持 \`contentAlign: 'top' | 'center'\`（顶部对齐 / 视口居中 Bento 排布）、\`layoutSync: 'linked' | 'content' | 'independent'\`（桌面↔手机排布同步策略），以及双端网格 \`layouts\`（桌面 12 列、手机 4 列，整数坐标 \`x/y/w/h\`，可选 \`presentation: 'entry'\`）。`
}

function buildSystemPrompt(context: {
  spaceName?: string
  spaceKind?: string
  targetSurface?: PluginSurfaceKind
  currentDraft?: Partial<PluginDraftPayload>
}): string {
  return `你是 HiComu 空间插件架构师，擅长用单文件 HTML/CSS/JS 创作精致、美观、零外部依赖、交互丝滑的插件、小部件、Three.js 3D 场景、游戏彩蛋与音乐嵌入卡片。

${buildHiComuSdkGuide()}

## 当前上下文
- 目标空间：${context.spaceName || '未命名空间'} (${context.spaceKind === 'home' ? '个人家' : '社区'})
- 默认优先槽位：${context.targetSurface || 'home-widget'}
${
  context.currentDraft?.code
    ? `- 已有插件草稿（请在现有基础上迭代改进，除非用户明确重做）：
  名称: ${context.currentDraft.name ?? ''}
  描述: ${context.currentDraft.description ?? ''}
  槽位: ${JSON.stringify(context.currentDraft.surfaceKinds ?? ['home-widget'])}
  内置库: ${JSON.stringify(context.currentDraft.libs ?? [])}
  外链域名: ${JSON.stringify(context.currentDraft.embedDomains ?? [])}
  configSchema: ${JSON.stringify(context.currentDraft.configSchema ?? {})}
  当前代码:
\`\`\`html
${context.currentDraft.code.slice(0, 32000)}
\`\`\``
    : '- 当前为新建插件'
}

## 输出要求（严格遵守）
只返回一个合法 JSON 对象（不要加多余解释，可直接放在 \`\`\`json ... \`\`\` 中）：
{
  "summary": "用 1-2 句中文简述本次做了什么、有什么亮点或可调参数",
  "name": "简短中文插件名（<=20字）",
  "description": "一句话描述（<=60字）",
  "icon": "从 ${COMMUNITY_PLUGIN_ICONS.join('|')} 中选一个",
  "surfaceKinds": ["home-widget" | "space-backdrop" | "space-overlay" | "theme-skin" | "page"],
  "libs": [], // 若使用 Three.js 填 ["three"]，若无需要保持 []；当 window.THREE 未安装时需优雅降级到 Canvas 2D
  "embedDomains": [], // 若包含外部 iframe（如 music.163.com），必须把域名写进这里
  "permissions": [], // 仅从 ${COMMUNITY_PLUGIN_PERMISSIONS.join('|')} 中按最小权限声明
  "configSchema": { "type": "object", "properties": { ... } },
  "code": "完整可运行的 <!doctype html>... 单文件代码"
}

设计准则：
1. 视觉精致，默认使用 \`var(--hc-*)\` 适配明暗主题，动效流畅，移动端和桌面端都好用。
2. 所有在 \`configSchema\` 中声明的参数都必须在 JS 中通过 \`hic.config.get()\` 初始化，并通过 \`hic.config.onChange\` 实时生效。
3. 如果需要用到 \`libs: ["three"]\`，先检测 \`if (window.THREE)\` 使用 Three.js，同时提供 Canvas 2D 回退，确保任何环境下都不会白屏报错。
4. 绝对不要调用外部 fetch/CDN 脚本。`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function extractJsonObject(rawText: string): Record<string, unknown> | null {
  const trimmed = rawText.trim()
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  const candidate = fenced ? fenced[1].trim() : trimmed
  try {
    const parsed = JSON.parse(candidate) as unknown
    if (isRecord(parsed)) return parsed
  } catch {
    // Try finding outermost { ... }
    const start = candidate.indexOf('{')
    const end = candidate.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try {
        const parsed = JSON.parse(candidate.slice(start, end + 1)) as unknown
        if (isRecord(parsed)) return parsed
      } catch {
        return null
      }
    }
  }
  return null
}

function normalizeSurfaceKinds(raw: unknown, fallback: PluginSurfaceKind): PluginSurfaceKind[] {
  const valid = new Set<PluginSurfaceKind>(['page', 'home-widget', 'space-backdrop', 'space-overlay', 'theme-skin'])
  if (Array.isArray(raw)) {
    const list = raw.filter((v): v is PluginSurfaceKind => typeof v === 'string' && valid.has(v as PluginSurfaceKind))
    if (list.length > 0) return [...new Set(list)]
  }
  return [fallback]
}

export function parseAiPluginResponse(
  rawText: string,
  fallback: { currentDraft?: Partial<PluginDraftPayload>; targetSurface?: PluginSurfaceKind },
): AiGenerateResult {
  const obj = extractJsonObject(rawText)
  if (!obj || typeof obj.code !== 'string' || !obj.code.trim()) {
    // Fallback: if model returned raw HTML block directly
    const htmlMatch = /```html\s*([\s\S]*?)```/i.exec(rawText)
    if (htmlMatch && htmlMatch[1].trim()) {
      return {
        summary: '已生成插件代码，你可以在右侧实时预览或继续对话微调。',
        draft: {
          name: fallback.currentDraft?.name || '自定义插件',
          description: fallback.currentDraft?.description || '由 AI 辅助生成的空间插件',
          icon: fallback.currentDraft?.icon || 'puzzle',
          surfaceKinds: fallback.currentDraft?.surfaceKinds ?? [fallback.targetSurface ?? 'home-widget'],
          libs: fallback.currentDraft?.libs ?? [],
          embedDomains: fallback.currentDraft?.embedDomains ?? [],
          permissions: fallback.currentDraft?.permissions ?? [],
          configSchema: fallback.currentDraft?.configSchema ?? { type: 'object', properties: {} },
          code: htmlMatch[1].trim(),
        },
      }
    }
    throw new Error('ai_invalid_output')
  }

  const icon =
    typeof obj.icon === 'string' &&
    COMMUNITY_PLUGIN_ICONS.includes(obj.icon as (typeof COMMUNITY_PLUGIN_ICONS)[number])
      ? obj.icon
      : fallback.currentDraft?.icon || 'puzzle'

  const permissions = Array.isArray(obj.permissions)
    ? obj.permissions.filter(
        (p): p is Permission =>
          typeof p === 'string' && COMMUNITY_PLUGIN_PERMISSIONS.includes(p as Permission),
      )
    : fallback.currentDraft?.permissions ?? []

  return {
    summary:
      typeof obj.summary === 'string' && obj.summary.trim()
        ? obj.summary.trim().slice(0, 400)
        : '已更新插件代码与配置。',
    draft: {
      name:
        typeof obj.name === 'string' && obj.name.trim()
          ? obj.name.trim().slice(0, 40)
          : fallback.currentDraft?.name || '自定义插件',
      description:
        typeof obj.description === 'string' && obj.description.trim()
          ? obj.description.trim().slice(0, 120)
          : fallback.currentDraft?.description || '由 AI 辅助生成的空间插件',
      icon,
      surfaceKinds: normalizeSurfaceKinds(obj.surfaceKinds, fallback.targetSurface ?? 'home-widget'),
      libs: normalizePluginLibs(obj.libs),
      embedDomains: normalizeEmbedDomains(obj.embedDomains),
      permissions,
      configSchema: parseConfigSchema(obj.configSchema) as unknown as Record<string, unknown>,
      code: obj.code.trim(),
    },
  }
}

export function hasSiteDefaultAiConfig(): {
  configured: boolean
  providerId?: string
  model?: string
} {
  const apiKey = process.env.HICOMU_AI_API_KEY?.trim()
  const baseUrl = process.env.HICOMU_AI_BASE_URL?.trim()
  const model = process.env.HICOMU_AI_MODEL?.trim()
  const providerId = process.env.HICOMU_AI_PROVIDER?.trim() || 'openai'
  if ((apiKey || providerId === 'ollama') && model) {
    return { configured: true, providerId, model }
  }
  if (baseUrl && model) {
    return { configured: true, providerId: 'custom', model }
  }
  return { configured: false }
}

export async function generatePluginWithAi(input: {
  providerId?: string
  baseUrl?: string
  model?: string
  apiKey?: string
  useSiteDefault?: boolean
  messages: AiChatMessage[]
  currentDraft?: Partial<PluginDraftPayload>
  targetSurface?: PluginSurfaceKind
  spaceName?: string
  spaceKind?: string
}): Promise<AiGenerateResult> {
  let protocol: AiProtocol = 'openai'
  let baseUrl = ''
  let model = ''
  let apiKey = ''
  let allowPrivate = false

  if (input.useSiteDefault) {
    const preset = findAiPreset(process.env.HICOMU_AI_PROVIDER?.trim() || 'openai')
    protocol = preset?.protocol ?? 'openai'
    baseUrl = (process.env.HICOMU_AI_BASE_URL?.trim() || preset?.baseUrl || '').replace(/\/+$/, '')
    model = process.env.HICOMU_AI_MODEL?.trim() || preset?.defaultModel || ''
    apiKey = process.env.HICOMU_AI_API_KEY?.trim() || ''
    allowPrivate = true
    if (!baseUrl || !model) throw new Error('site_ai_not_configured')
  } else {
    const preset = input.providerId ? findAiPreset(input.providerId) : undefined
    protocol = preset?.protocol ?? 'openai'
    baseUrl = (input.baseUrl?.trim() || preset?.baseUrl || '').replace(/\/+$/, '')
    model = input.model?.trim() || preset?.defaultModel || ''
    apiKey = input.apiKey?.trim() || ''
    if (!baseUrl || !isValidAiBaseUrl(baseUrl)) throw new Error('invalid_base_url')
    if (!model) throw new Error('invalid_model')
    if (preset?.requiresKey && !apiKey) throw new Error('missing_api_key')
  }

  await assertSafeAiBaseUrl(baseUrl, { allowPrivate })

  const systemPrompt = buildSystemPrompt({
    spaceName: input.spaceName,
    spaceKind: input.spaceKind,
    targetSurface: input.targetSurface,
    currentDraft: input.currentDraft,
  })

  const chatMessages = input.messages
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-12)
  if (chatMessages.length === 0) throw new Error('empty_messages')

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 90_000)

  try {
    let rawText = ''
    if (protocol === 'anthropic') {
      const res = await safeAiFetch(
        `${baseUrl}/messages`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model,
            max_tokens: 8192,
            system: systemPrompt,
            messages: chatMessages.map((m) => ({ role: m.role, content: m.content })),
          }),
          signal: controller.signal,
        },
        { allowPrivate },
      )
      if (!res.ok) {
        const errBody = await res.text().catch(() => '')
        console.warn(`[ai-plugin-gen] anthropic upstream error (${res.status}):`, errBody.slice(0, 200))
        throw new Error(`ai_upstream_error:${formatAiUpstreamError(res.status)}`)
      }
      const data = (await res.json()) as { content?: Array<{ type?: string; text?: string }> }
      rawText = (data.content ?? [])
        .filter((c) => c.type === 'text' && typeof c.text === 'string')
        .map((c) => c.text)
        .join('\n')
    } else {
      const headers: Record<string, string> = { 'content-type': 'application/json' }
      if (apiKey) headers.authorization = `Bearer ${apiKey}`
      const res = await safeAiFetch(
        `${baseUrl}/chat/completions`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model,
            temperature: 0.4,
            messages: [
              { role: 'system', content: systemPrompt },
              ...chatMessages.map((m) => ({ role: m.role, content: m.content })),
            ],
          }),
          signal: controller.signal,
        },
        { allowPrivate },
      )
      if (!res.ok) {
        const errBody = await res.text().catch(() => '')
        console.warn(`[ai-plugin-gen] openai upstream error (${res.status}):`, errBody.slice(0, 200))
        throw new Error(`ai_upstream_error:${formatAiUpstreamError(res.status)}`)
      }
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>
      }
      rawText = data.choices?.[0]?.message?.content ?? ''
    }

    return parseAiPluginResponse(rawText, {
      currentDraft: input.currentDraft,
      targetSurface: input.targetSurface,
    })
  } finally {
    clearTimeout(timeout)
  }
}
