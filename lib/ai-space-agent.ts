import { randomUUID } from 'node:crypto'
import {
  COMMUNITY_PLUGIN_ICONS,
  COMMUNITY_PLUGIN_PERMISSIONS,
  defaultConfigFromSchema,
  normalizeEmbedDomains,
  normalizePluginLibs,
  parseConfigSchema,
} from './community-plugin-shared'
import { buildHiComuSdkGuide, type AiChatMessage } from './ai-plugin-gen'
import { findAiPreset, isValidAiBaseUrl, type AiProtocol } from './ai-presets'
import { formatAiUpstreamError, safeAiFetch } from './ai-fetch'
import {
  effectivePublishTier,
  getCommunityPluginCode,
  getCommunityPluginRecord,
  resolveReadablePluginVersion,
  saveAuthorPlugin,
} from './community-plugins'
import { installPlugin, loadCommunityManifest, loadSpacePluginRuntimes, upgradePlugin } from './plugins/host'
import { loadPersonalPlugins, resolvePersonalPluginRuntime, savePersonalPlugins, type PersonalPluginsConfig } from './personal-plugins'
import { deployPluginToSpace } from './plugin-deploy'
import { sanitizeSpaceSkin } from './portal-config'
import { loadEditablePortal, savePortalConfig } from './portal'
import { isPortalModuleMode, makeModule, moduleModesFor } from './portal-modules'
import { parsePortalLayouts } from './portal-layout'
import type {
  Permission,
  PortalConfig,
  PortalContentAlign,
  PortalDevice,
  PortalLayouts,
  PortalLayoutSync,
  PortalModuleMode,
  Space,
  SpaceOverlayConfig,
  SpaceSkinConfig,
} from './types'

/**
 * Streaming Space AI Agent.
 *
 * The user simply types what they want in the minimalist bottom bar of their real space
 * page. This engine streams live progress from the LLM (OpenAI-compatible or Anthropic),
 * parses one or more concrete page mutations (skin, dynamic backdrop, interactive widget,
 * easter-egg overlay, module tweak), persists them atomically, and returns the updated
 * portal + plugin runtimes so the canvas reflects the change immediately.
 */

export interface SpaceAgentConfig {
  providerId?: string
  baseUrl?: string
  model?: string
  apiKey?: string
  useSiteDefault?: boolean
}

export interface SpaceAgentContext {
  space: Space
  actor: string
  portal: PortalConfig
  personalState?: PersonalPluginsConfig
  availablePlugins?: Array<{
    id: string
    name: string
    description: string
    surfaces: string[]
    configKeys: string[]
  }>
  mode?: 'space' | 'personal'
  currentPath?: string
  focusedPlugin?: {
    id: string
    name: string
    code: string
    configSchema: Record<string, unknown>
  } | null
}

export type SpaceAgentAction =
  | { type: 'set_device_layout'; device: PortalDevice; placements: unknown[] }
  | {
      type: 'update_skin'
      skin: SpaceSkinConfig | null
    }
  | {
      type: 'update_page_settings'
      contentAlign?: PortalContentAlign
      layoutSync?: PortalLayoutSync
    }
  | {
      type: 'upsert_widget'
      pluginId?: string
      name: string
      description?: string
      icon?: string
      title?: string
      hideTitle?: boolean
      widgetHeight?: number
      position?: 'top' | 'bottom' | number
      libs?: unknown
      embedDomains?: unknown
      permissions?: unknown
      configSchema?: unknown
      config?: Record<string, unknown>
      code: string
    }
  | {
      type: 'set_backdrop'
      pluginId?: string
      enabled?: boolean
      interactive?: boolean
      name: string
      description?: string
      libs?: unknown
      embedDomains?: unknown
      configSchema?: unknown
      config?: Record<string, unknown>
      code: string
    }
  | {
      type: 'clear_backdrop'
    }
  | {
      type: 'upsert_overlay'
      pluginId?: string
      name: string
      description?: string
      trigger?: 'button' | 'hotkey' | 'always'
      hotkey?: string
      label?: string
      libs?: unknown
      embedDomains?: unknown
      configSchema?: unknown
      config?: Record<string, unknown>
      code: string
    }
  | {
      type: 'update_module'
      moduleId: string
      title?: string
      mode?: PortalModuleMode
      config?: Record<string, unknown>
    }
  | {
      type: 'remove_module'
      moduleId: string
    }
  | {
      type: 'reorder_modules'
      moduleIds: string[]
    }
  | {
      type: 'remove_overlay'
      overlayId?: string
      pluginId?: string
    }
  | {
      type: 'clear_personal_skin'
    }
  | {
      type: 'clear_personal_backdrop'
    }
  | {
      type: 'remove_personal_mount'
      kind: 'tab' | 'dock' | 'skin' | 'backdrop'
      pluginId?: string
    }
  | {
      type: 'mount_existing_plugin'
      pluginId: string
      surface: 'home-widget' | 'space-backdrop' | 'space-overlay' | 'theme-skin' | 'shell-dock' | 'shell-tab'
      title?: string
      label?: string
      config?: Record<string, unknown>
    }
  | {
      type: 'upsert_personal_plugin'
      pluginId?: string
      name: string
      description?: string
      icon?: string
      surface: 'shell-dock' | 'shell-tab' | 'chat-tool' | 'content-addon'
      mountLabel?: string
      defaultHeight?: number
      autoMount?: boolean
      libs?: unknown
      embedDomains?: unknown
      permissions?: unknown
      configSchema?: unknown
      code: string
    }
  | {
      type: 'patch_plugin'
      pluginId?: string
      name?: string
      description?: string
      edits: Array<{ find: string; replace: string }>
    }

export interface ParsedSpaceAgentPlan {
  summary: string
  nextSteps?: string[]
  actions: SpaceAgentAction[]
  noAction?: boolean
}

export function resolveAiConnection(input: SpaceAgentConfig): {
  protocol: AiProtocol
  baseUrl: string
  model: string
  apiKey: string
  allowPrivate: boolean
} {
  if (input.useSiteDefault) {
    const preset = findAiPreset(process.env.HICOMU_AI_PROVIDER?.trim() || 'deepseek')
    const protocol: AiProtocol = preset?.protocol ?? 'openai'
    const baseUrl = (process.env.HICOMU_AI_BASE_URL?.trim() || preset?.baseUrl || '').replace(/\/+$/, '')
    const model = process.env.HICOMU_AI_MODEL?.trim() || preset?.defaultModel || ''
    const apiKey = process.env.HICOMU_AI_API_KEY?.trim() || ''
    if (!baseUrl || !model) throw new Error('site_ai_not_configured')
    return { protocol, baseUrl, model, apiKey, allowPrivate: true }
  }
  const preset = input.providerId ? findAiPreset(input.providerId) : undefined
  const protocol: AiProtocol = preset?.protocol ?? 'openai'
  const baseUrl = (input.baseUrl?.trim() || preset?.baseUrl || '').replace(/\/+$/, '')
  const model = input.model?.trim() || preset?.defaultModel || ''
  const apiKey = input.apiKey?.trim() || ''
  if (!baseUrl || !isValidAiBaseUrl(baseUrl)) throw new Error('invalid_base_url')
  if (!model) throw new Error('invalid_model')
  if (preset?.requiresKey && !apiKey) throw new Error('missing_api_key')
  return { protocol, baseUrl, model, apiKey, allowPrivate: false }
}

function buildSpaceAgentSystemPrompt(ctx: SpaceAgentContext): string {
  if (ctx.mode === 'personal') {
    return `你是 HiComu 的全局创作助手。用户正在全站范围内开启了「创作模式」（当前所在页面：${ctx.currentPath || '/'}），希望你直接为他打造或修改**个人全局插件**，让他在使用整个 HiComu 的过程中都能随时调用。

${buildHiComuSdkGuide()}

## 当前个人全局挂载状态
- 个人全站皮肤 personalSkin: ${JSON.stringify(ctx.personalState?.skin ?? null)}
- 个人全站背景 personalBackdrop: ${JSON.stringify(ctx.personalState?.backdrop ?? null)}
- 个人侧栏固定 tabs: ${JSON.stringify(ctx.personalState?.tabs ?? [])}
- 个人底栏常驻 docks: ${JSON.stringify(ctx.personalState?.docks ?? [])}

## 可直接选用的插件库（公共库 + 你的个人/空间插件）
${JSON.stringify(ctx.availablePlugins ?? [])}

## 个人全局插件形态（按需选择最合适的一种）
- \`shell-dock\`：全局常驻悬浮挂件（所有页面左下角一键呼出，适合番茄钟、灵感便签、音乐播放器、个人待办、快捷计算器等）
- \`shell-tab\`：全局独立导航页（固定在主导航栏，点击进入完整工作台，适合统计看板、私人工具集、笔记本等）
- \`chat-tool\`：聊天工具（出现在聊天室输入框上方，可用 \`hic.chat.send({ text, card })\` 发送投票/签到/日程等结构化卡片）
- \`content-addon\`：内容附加（显示在文章/问答详情页下方，可用 \`hic.blog.get()\` / \`hic.qa.get()\` 做阅读辅助、总结或私人笔记）

${
  ctx.focusedPlugin
    ? `## 当前聚焦的插件（优先在此基础上迭代修改）
- id=${ctx.focusedPlugin.id}, name=${ctx.focusedPlugin.name}
- configSchema: ${JSON.stringify(ctx.focusedPlugin.configSchema)}
- 现有源码:
\`\`\`html
${ctx.focusedPlugin.code.slice(0, 24000)}
\`\`\`
`
    : ''
}
## 能力边界与诚实原则（非常重要）
- 你只能**在 HiComu 站内**创建或修改个人插件、皮肤或背景，运行环境是密封沙盒 iframe。
- 你**无法**执行现实世界操作或外部服务调用（例如：点外卖、购物付款、发短信/邮件、控制用户电脑、读取未授权的外部私人账号/API、修改站内其他人的账号或全站权限等）。
- 如果用户的要求**明显超出能力边界**、无法实现，或者只是**闲聊/提问**而不需要改动插件/页面：**绝对不要硬着头皮编造假功能或强行执行动作**！请直接返回 \`"actions": []\`，并在 \`"summary"\` 中用友好、诚实、简明的中文告诉用户为什么做不到（如果合适，可以顺便提一句站内能做的替代小工具，并在 \`nextSteps\` 里给出建议）。

## 返回格式（严格遵守）
只返回一个合法 JSON 对象（可包裹在 \`\`\`json ... \`\`\` 中）：
{
  "summary": "用 1 句自然、简洁的中文告诉用户你做了什么；若超出能力边界或无需改动，直接诚实说明原因",
  "nextSteps": ["+ 可选：建议用户下一步扩展的功能1（<=16字）", "+ 可选：建议扩展的功能2"],
  "actions": [
    // 若超出能力边界或无需改动页面，直接返回空数组 []！
    // 若插件库中已有合适插件，优先直接选用并配置，无需重新编写代码：
    // { "type": "mount_existing_plugin", "pluginId": "cp-...", "surface": "shell-dock" | "shell-tab" | "theme-skin" | "space-backdrop", "label": "简短名称", "config": { ... } },
    // 若用户要求去掉/还原背景或皮肤、恢复默认 HC 界面、或卸下已挂载的侧栏/底栏插件，直接返回下方清理动作，绝对不要生成新插件：
    // { "type": "clear_personal_backdrop" },
    // { "type": "clear_personal_skin" },
    // { "type": "remove_personal_mount", "kind": "tab" | "dock" | "skin" | "backdrop", "pluginId": "cp-..." },
    ${
      ctx.focusedPlugin
        ? `// 若只是修复小 bug 或微调局部样式/逻辑，优先使用 patch_plugin 做局部精确替换，不要重写整份代码：
    {
      "type": "patch_plugin",
      "pluginId": "${ctx.focusedPlugin.id}",
      "edits": [
        { "find": "原代码中需要替换的精确片段（含足够上下文以保证唯一）", "replace": "修改后的代码片段" }
      ]
    },
    // 或者在需要大幅重构/新建时使用：`
        : ''
    }
    {
      "type": "upsert_personal_plugin",
      "pluginId": "若要修改已有自定义插件请填其 cp-... id，新建则省略",
      "name": "简短名称（<=20字）",
      "description": "一句话说明",
      "icon": "从 ${COMMUNITY_PLUGIN_ICONS.join('|')} 中选一个",
      "surface": "shell-dock", // "shell-dock" | "shell-tab" | "chat-tool" | "content-addon"
      "mountLabel": "导航或挂件按钮上的简短名称（<=10字）",
      "defaultHeight": 260, // shell-dock 默认高度（140~440）
      "autoMount": true,
      "libs": [], // 用 Three.js 填 ["three"]，且脚本内务必检测 window.THREE 不存在时优雅降级
      "embedDomains": [],
      "permissions": [], // 仅按需从 ${COMMUNITY_PLUGIN_PERMISSIONS.join('|')} 中选
      "configSchema": { "type": "object", "properties": { ... } },
      "code": "完整可运行的 <!doctype html>... 单文件代码（个人数据请优先使用 hic.store.get/set，并传入 { scope: 'personal' } 或直接调用 hic.store）"
    }
  ]
}

准则：
1. 界面克制优雅，默认使用 \`var(--hc-*)\` 令牌自然融入用户当前的亮/暗主题。
2. 任何单文件插件代码必须高质量、零语法错误、无外部 CDN、且在窄抽屉（320px 宽）和宽屏下都自适应良好。
3. 遇到较大项目（如游戏、复杂工具、多模块应用）时，**先做一个精简可运行的核心骨架**（让用户尽快看到成品跑起来），不要一次性写几百行庞杂代码；同时在 \`nextSteps\` 中给出 2~3 个简短的下一步扩展建议，方便用户分步增量叠加。`
  }

  const modulesSummary = ctx.portal.modules.map((m, i) => ({
    index: i,
    id: m.id,
    pluginId: m.pluginId,
    mode: m.mode,
    title: m.title ?? '',
    config: m.config ?? {},
  }))

  return `你是 HiComu 的页面实时创作助手。用户正在自己的「${ctx.space.name}」（${ctx.space.kind === 'home' ? '个人家' : '社区'}）真实画布上，通过页面底部输入框直接告诉你想改变什么。

你的职责是**直接把用户的自然语言变成页面变更动作（actions）**，让页面立刻生效，而无需让用户理解底层插件概念。

${buildHiComuSdkGuide()}

## 当前页面实时状态
- 当前空间主题配色 theme: ${JSON.stringify(ctx.space.theme)}
- 当前皮肤 skin: ${JSON.stringify(ctx.portal.skin ?? null)}
- 当前页面排布设置: ${JSON.stringify({ contentAlign: ctx.portal.contentAlign ?? 'top', layoutSync: ctx.portal.layoutSync ?? 'linked' })}
- 当前动态背景 backdrop: ${JSON.stringify(ctx.portal.backdrop ?? null)}
- 当前浮层/彩蛋 overlays: ${JSON.stringify(ctx.portal.overlays ?? [])}
- 当前主页模块列表 modules: ${JSON.stringify(modulesSummary)}
${ctx.space.kind !== 'explore' && ctx.portal.layouts ? `- 当前双端排布：${JSON.stringify(ctx.portal.layouts)}
- 涉及布局位置、尺寸、顺序、隐藏或入口形态时，只返回一个 { "type": "set_device_layout", "device": "desktop" 或 "mobile", "placements": [...] } 动作。placements 是该端完整的新排布，每项 { moduleId, x, y, w, h, presentation? }，可选 presentation 仅为 "entry"。桌面 12 列，手机 4 列；整数坐标，以 0 开始，不重叠。隐藏即从该端排布删除引用。保留其他模块，不要安装、卸载、生成内容或配合其它动作；页面先预览，等用户确认后才保存。如果指令没有说明哪端，先问，不猜。` : ctx.space.kind !== 'explore' ? '- 还没有双端排布；如用户要求按手机或桌面单独调整，请提示先在快速开始中应用一个布局，不要改动旧列表。' : ''}
- 个人全站兜底皮肤/背景: ${JSON.stringify({ skin: ctx.personalState?.skin ?? null, backdrop: ctx.personalState?.backdrop ?? null })}
- 可直接选用的插件库（公共库 + 本空间/个人插件）: ${JSON.stringify(ctx.availablePlugins ?? [])}

重要规则：
1. **能力边界与诚实原则**：你只能修改当前 HiComu 页面的皮肤、背景、模块布局或制作沙盒内的 HTML 互动小组件/彩蛋，**无法**执行现实世界或外部服务操作（如点外卖、下单付款、发短信/邮件、操控用户电脑、访问外部私人数据等）。如果请求超出能力边界，或只是普通问答/闲聊而不涉及页面改动，**不要硬着头皮编造假动作或塞入无关模块**，直接返回 \`"actions": []\`，并在 \`"summary"\` 中友好、诚实地告知用户超出能力范围（如有站内可替代的纯前端小组件，可顺便提一句）。
2. 如果用户要求去掉/还原背景或皮肤、恢复默认 HC 界面、或下架/隐藏模块与浮层，必须优先返回 \`clear_backdrop\`、\`update_skin\` (\`skin: null\`)、\`clear_personal_backdrop\`、\`clear_personal_skin\`、\`remove_module\`、\`remove_overlay\`，**绝对不要为此新建插件**！
3. 如果插件库中已有满足需求的插件，优先用 \`{ "type": "mount_existing_plugin", "pluginId": "cp-...", "surface": "home-widget" | "space-backdrop" | "space-overlay" | "theme-skin", "title": "...", "config": { ... } }\` 直接选用并配置！
${
  ctx.focusedPlugin
    ? `- 用户当前聚焦/最近编辑的自定义插件：id=${ctx.focusedPlugin.id}, name=${ctx.focusedPlugin.name}
  configSchema: ${JSON.stringify(ctx.focusedPlugin.configSchema)}
  现有源码:
\`\`\`html
${ctx.focusedPlugin.code.slice(0, 24000)}
\`\`\``
    : ''
}

## 返回格式（严格遵守）
只返回一个合法 JSON 对象（可包裹在 \`\`\`json ... \`\`\` 中）：
{
  "summary": "用 1 句自然、简洁的中文告诉用户你对页面做了什么改变",
  "actions": [
    // 可包含 1 个或多个动作，按需选用：

    // 1) 调整页面整体视觉皮肤与壳层外观（支持亮/暗渐变、导航栏形态、无边框头图；传 null 表示还原默认）
    {
      "type": "update_skin",
      "skin": {
        "bgGradient": "linear-gradient(135deg, #fff7ed, #ffedd5, #fecdd3)",
        "bgGradientDark": "linear-gradient(135deg, #1b1312, #281918, #1d141a)",
        "surfaceOpacity": 0.82,
        "blurPx": 14,
        "radius": 18,
        "tone": "auto", // "auto"（跟随用户亮暗自动适配）| "light"（强制亮色）| "dark"（强制深色，如星空夜景）
        "chromeLayout": "sidebar", // "sidebar"（默认左侧栏）| "topbar"（顶部单行导航）
        "heroMode": false, // true 时空间头图采用无边框大标题样式
        "fontFamily": null
      }
    },

    // 1b) 调整页面排布对齐或双端同步策略
    {
      "type": "update_page_settings",
      "contentAlign": "top", // "top"（默认顶对齐）| "center"（居中集中 Bento 排布）
      "layoutSync": "linked" // "linked"（联动）| "content"（仅同步内容）| "independent"（双端独立）
    },

    // 2) 在页面上新增或更新一个交互卡片/小部件（如书单、番茄钟、音乐播放器、相册、看板等）
    {
      "type": "upsert_widget",
      "pluginId": "若要修改已有自定义插件请填其 cp-... id，新建则省略",
      "name": "简短名称（<=20字）",
      "description": "一句话说明",
      "icon": "从 ${COMMUNITY_PLUGIN_ICONS.join('|')} 中选一个",
      "title": "模块标题（可选）",
      "hideTitle": true, // true 为隐藏外层标题框（无边框展开模式），false 显示外层卡片标题栏
      "widgetHeight": null, // 可选：80~1600 固定沙箱高度（px）；留空/null 为自适应
      "position": "bottom", // "top" | "bottom" | 数字索引
      "libs": [], // 用 Three.js 填 ["three"]，且脚本内务必检测 window.THREE 不存在时优雅降级 Canvas 2D
      "embedDomains": [], // 若嵌入网易云/B站等 iframe 必须列出域名，如 ["music.163.com"]
      "permissions": [], // 仅按需从 ${COMMUNITY_PLUGIN_PERMISSIONS.join('|')} 中选
      "configSchema": { "type": "object", "properties": { ... } },
      "code": "完整可运行的 <!doctype html>... 单文件代码"
    },

    // 3) 设置或更新全屏动态背景（如 Three.js 星空、Canvas 极光/樱花/雨滴）
    {
      "type": "set_backdrop",
      "pluginId": "更新已有背景插件时填 id，新建省略",
      "enabled": true,
      "interactive": false,
      "name": "背景名称",
      "description": "一句话说明",
      "libs": ["three"],
      "configSchema": { "type": "object", "properties": { ... } },
      "code": "完整 <!doctype html>（html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent}）"
    },

    // 4) 清除动态背景
    { "type": "clear_backdrop" },

    // 5) 新增或更新浮层/互动彩蛋（如按键触发马里奥游戏、悬浮音乐台）
    {
      "type": "upsert_overlay",
      "pluginId": "更新已有浮层时填 id，新建省略",
      "name": "彩蛋名称",
      "description": "一句话说明",
      "trigger": "hotkey", // "button" | "hotkey" | "always"
      "hotkey": "konami", // trigger 为 hotkey 时填写，如 "konami" 或 "Alt+M"
      "label": "右下角按钮名",
      "libs": [],
      "embedDomains": [],
      "configSchema": { "type": "object", "properties": { ... } },
      "code": "完整 <!doctype html>（支持 hic.ui.close() 关闭）"
    },

    // 6) 微调页面上已有模块的标题、呈现形态或配置参数（如 hideTitle 无边框展开、widgetHeight 固定高度或 null 自适应）
    { "type": "update_module", "moduleId": "目标模块 id", "title": "新标题", "mode": "widget", "config": { "hideTitle": true, "widgetHeight": 320 } },

    // 7) 删除某个模块
    { "type": "remove_module", "moduleId": "目标模块 id" }${
      ctx.focusedPlugin
        ? `,

    // 8) 针对当前聚焦插件做局部精确修补（修小 bug、改局部样式/文案时优先使用，无需重写整份源码）
    {
      "type": "patch_plugin",
      "pluginId": "${ctx.focusedPlugin.id}",
      "edits": [
        { "find": "原代码中需要替换的精确片段", "replace": "修改后的代码片段" }
      ]
    }`
        : ''
    }
  ]
}

准则：
1. 界面克制优雅，默认使用 \`var(--hc-*)\` 令牌自然融入页面，不要堆砌花哨无关装饰。
2. **文字与主题色对比度（非常重要）**：绝对避免字体颜色与当前空间主题色（\`theme.primary\` / \`theme.bg\` / \`theme.surface\`）或背景渐变相近/重合导致文字看不清！正文优先用 \`var(--hc-text)\`、\`var(--hc-ink-2)\`，卡片底用 \`var(--hc-surface)\`；切勿把 \`color: var(--hc-primary)\` 直接放在 \`background: var(--hc-primary)\` 上，也不要在同色系背景上使用低对比文字。若修改皮肤或 \`customVars\` / \`customVarsDark\`，务必保证深底浅字、浅底深字。
3. 任何单文件插件代码必须高质量、零语法错误、无外部 CDN、且响应 \`hic.config.get()\` 和 \`hic.config.onChange\`。
4. 如果用户只要求改外观（如背景色、渐变、毛玻璃、圆角、字体），优先用轻量秒生效的 \`update_skin\`，不要小题大做写 iframe。
4. 遇到较大项目（如游戏、复杂应用）时，先做精简可运行的核心骨架，并在 JSON 顶层可选附带 \`"nextSteps": ["+ 扩展功能1", "+ 扩展功能2"]\`，方便用户分步叠加。`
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

export function parseSpaceAgentPlan(
  rawText: string,
  mode: 'space' | 'personal' = 'space',
): ParsedSpaceAgentPlan {
  const obj = extractJsonObject(rawText)
  if (!obj) {
    // Graceful fallback if the model returned a raw HTML document directly
    const htmlMatch = /```html\s*([\s\S]*?)```/i.exec(rawText)
    if (htmlMatch && htmlMatch[1].trim()) {
      return {
        summary: mode === 'personal' ? '已为你生成并挂载个人全局插件。' : '已为页面生成并添加了自定义模块。',
        actions: [
          mode === 'personal'
            ? {
                type: 'upsert_personal_plugin',
                name: '全局小工具',
                description: '由 AI 生成',
                surface: 'shell-dock',
                autoMount: true,
                code: htmlMatch[1].trim(),
              }
            : {
                type: 'upsert_widget',
                name: '自定义模块',
                description: '由 AI 生成',
                hideTitle: true,
                code: htmlMatch[1].trim(),
              },
        ],
      }
    }
    if (rawText.includes('"actions"') && rawText.includes('"code"') && !rawText.trim().endsWith('}') && !rawText.trim().endsWith('```')) {
      throw new Error('ai_truncated_output')
    }
    const trimmed = rawText.trim()
    if (trimmed && !trimmed.startsWith('{') && !trimmed.startsWith('```') && !trimmed.includes('"actions"')) {
      return { summary: trimmed.slice(0, 300), actions: [], noAction: true }
    }
    throw new Error('ai_invalid_output')
  }

  const summary =
    typeof obj.summary === 'string' && obj.summary.trim()
      ? obj.summary.trim().slice(0, 300)
      : '已按你的想法更新页面。'

  const nextSteps = Array.isArray(obj.nextSteps)
    ? obj.nextSteps
        .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        .map((s) => s.trim().slice(0, 48))
        .slice(0, 4)
    : undefined

  const rawActions = Array.isArray(obj.actions) ? obj.actions : []
  if (rawActions.some((raw) => isRecord(raw) && raw.type === 'set_device_layout')) {
    if (mode !== 'space') throw new Error('ai_layout_unavailable')
    if (rawActions.length !== 1) throw new Error('ai_layout_mixed')
    const raw = rawActions[0]
    if (!isRecord(raw) || (raw.device !== 'desktop' && raw.device !== 'mobile') || !Array.isArray(raw.placements)) {
      throw new Error('ai_invalid_layout')
    }
    return { summary, actions: [{ type: 'set_device_layout', device: raw.device, placements: raw.placements }] }
  }
  const actions: SpaceAgentAction[] = []
  for (const raw of rawActions) {
    if (!isRecord(raw) || typeof raw.type !== 'string') continue
    if (raw.type === 'update_skin') {
      actions.push({
        type: 'update_skin',
        skin: raw.skin === null ? null : isRecord(raw.skin) ? (raw.skin as SpaceSkinConfig) : null,
      })
    } else if (raw.type === 'update_page_settings') {
      const contentAlign =
        raw.contentAlign === 'top' || raw.contentAlign === 'center' ? raw.contentAlign : undefined
      const layoutSync =
        raw.layoutSync === 'linked' || raw.layoutSync === 'content' || raw.layoutSync === 'independent'
          ? raw.layoutSync
          : undefined
      if (contentAlign || layoutSync) {
        actions.push({
          type: 'update_page_settings',
          ...(contentAlign ? { contentAlign } : {}),
          ...(layoutSync ? { layoutSync } : {}),
        })
      }
    } else if (raw.type === 'clear_backdrop') {
      actions.push({ type: 'clear_backdrop' })
    } else if (raw.type === 'clear_personal_skin') {
      actions.push({ type: 'clear_personal_skin' })
    } else if (raw.type === 'clear_personal_backdrop') {
      actions.push({ type: 'clear_personal_backdrop' })
    } else if (
      raw.type === 'remove_personal_mount' &&
      (raw.kind === 'tab' || raw.kind === 'dock' || raw.kind === 'skin' || raw.kind === 'backdrop')
    ) {
      actions.push({
        type: 'remove_personal_mount',
        kind: raw.kind,
        ...(typeof raw.pluginId === 'string' && raw.pluginId ? { pluginId: raw.pluginId } : {}),
      })
    } else if (
      raw.type === 'mount_existing_plugin' &&
      typeof raw.pluginId === 'string' &&
      raw.pluginId.trim()
    ) {
      const surface =
        raw.surface === 'home-widget' ||
        raw.surface === 'space-backdrop' ||
        raw.surface === 'space-overlay' ||
        raw.surface === 'theme-skin' ||
        raw.surface === 'shell-dock' ||
        raw.surface === 'shell-tab'
          ? raw.surface
          : 'home-widget'
      actions.push({
        type: 'mount_existing_plugin',
        pluginId: raw.pluginId.trim(),
        surface,
        ...(typeof raw.title === 'string' && raw.title.trim() ? { title: raw.title.trim() } : {}),
        ...(typeof raw.label === 'string' && raw.label.trim() ? { label: raw.label.trim() } : {}),
        ...(isRecord(raw.config) ? { config: raw.config } : {}),
      })
    } else if (raw.type === 'remove_module' && typeof raw.moduleId === 'string') {
      actions.push({ type: 'remove_module', moduleId: raw.moduleId })
    } else if (raw.type === 'reorder_modules' && Array.isArray(raw.moduleIds)) {
      const moduleIds = raw.moduleIds.filter((x): x is string => typeof x === 'string')
      if (moduleIds.length > 0) actions.push({ type: 'reorder_modules', moduleIds })
    } else if (raw.type === 'remove_overlay') {
      actions.push({
        type: 'remove_overlay',
        ...(typeof raw.overlayId === 'string' && raw.overlayId ? { overlayId: raw.overlayId } : {}),
        ...(typeof raw.pluginId === 'string' && raw.pluginId ? { pluginId: raw.pluginId } : {}),
      })
    } else if (raw.type === 'update_module' && typeof raw.moduleId === 'string') {
      actions.push({
        type: 'update_module',
        moduleId: raw.moduleId,
        ...(typeof raw.title === 'string' ? { title: raw.title } : {}),
        ...(isPortalModuleMode(raw.mode) ? { mode: raw.mode } : {}),
        ...(isRecord(raw.config) ? { config: raw.config } : {}),
      })
    } else if (raw.type === 'upsert_widget' && typeof raw.code === 'string' && raw.code.trim()) {
      actions.push({
        type: 'upsert_widget',
        ...(typeof raw.pluginId === 'string' && raw.pluginId ? { pluginId: raw.pluginId } : {}),
        name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 40) : '自定义模块',
        description:
          typeof raw.description === 'string' && raw.description.trim()
            ? raw.description.trim().slice(0, 120)
            : '自定义页面模块',
        icon: typeof raw.icon === 'string' ? raw.icon : 'puzzle',
        ...(typeof raw.title === 'string' ? { title: raw.title } : {}),
        hideTitle: raw.hideTitle === true,
        ...(typeof raw.widgetHeight === 'number' && Number.isFinite(raw.widgetHeight) && raw.widgetHeight > 0
          ? { widgetHeight: Math.max(80, Math.min(1600, Math.round(raw.widgetHeight))) }
          : {}),
        position:
          raw.position === 'top' || raw.position === 'bottom' || typeof raw.position === 'number'
            ? raw.position
            : 'bottom',
        libs: raw.libs,
        embedDomains: raw.embedDomains,
        permissions: raw.permissions,
        configSchema: raw.configSchema,
        ...(isRecord(raw.config) ? { config: raw.config } : {}),
        code: raw.code.trim(),
      })
    } else if (raw.type === 'set_backdrop' && typeof raw.code === 'string' && raw.code.trim()) {
      actions.push({
        type: 'set_backdrop',
        ...(typeof raw.pluginId === 'string' && raw.pluginId ? { pluginId: raw.pluginId } : {}),
        enabled: raw.enabled !== false,
        interactive: raw.interactive === true,
        name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 40) : '动态背景',
        description:
          typeof raw.description === 'string' && raw.description.trim()
            ? raw.description.trim().slice(0, 120)
            : '空间动态背景',
        libs: raw.libs,
        embedDomains: raw.embedDomains,
        configSchema: raw.configSchema,
        ...(isRecord(raw.config) ? { config: raw.config } : {}),
        code: raw.code.trim(),
      })
    } else if (raw.type === 'upsert_overlay' && typeof raw.code === 'string' && raw.code.trim()) {
      actions.push({
        type: 'upsert_overlay',
        ...(typeof raw.pluginId === 'string' && raw.pluginId ? { pluginId: raw.pluginId } : {}),
        name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 40) : '彩蛋浮层',
        description:
          typeof raw.description === 'string' && raw.description.trim()
            ? raw.description.trim().slice(0, 120)
            : '空间互动彩蛋',
        trigger:
          raw.trigger === 'always' || raw.trigger === 'hotkey' || raw.trigger === 'button'
            ? raw.trigger
            : 'button',
        ...(typeof raw.hotkey === 'string' ? { hotkey: raw.hotkey } : {}),
        ...(typeof raw.label === 'string' ? { label: raw.label } : {}),
        libs: raw.libs,
        embedDomains: raw.embedDomains,
        configSchema: raw.configSchema,
        ...(isRecord(raw.config) ? { config: raw.config } : {}),
        code: raw.code.trim(),
      })
    } else if (raw.type === 'upsert_personal_plugin' && typeof raw.code === 'string' && raw.code.trim()) {
      const surface =
        raw.surface === 'shell-tab' ||
        raw.surface === 'chat-tool' ||
        raw.surface === 'content-addon' ||
        raw.surface === 'shell-dock'
          ? raw.surface
          : 'shell-dock'
      actions.push({
        type: 'upsert_personal_plugin',
        ...(typeof raw.pluginId === 'string' && raw.pluginId ? { pluginId: raw.pluginId } : {}),
        name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 40) : '个人全局插件',
        description:
          typeof raw.description === 'string' && raw.description.trim()
            ? raw.description.trim().slice(0, 120)
            : '个人全局插件',
        icon: typeof raw.icon === 'string' ? raw.icon : 'puzzle',
        surface,
        ...(typeof raw.mountLabel === 'string' && raw.mountLabel.trim()
          ? { mountLabel: raw.mountLabel.trim().slice(0, 16) }
          : {}),
        ...(typeof raw.defaultHeight === 'number' && Number.isFinite(raw.defaultHeight)
          ? { defaultHeight: Math.max(100, Math.min(480, Math.round(raw.defaultHeight))) }
          : {}),
        autoMount: raw.autoMount !== false,
        libs: raw.libs,
        embedDomains: raw.embedDomains,
        permissions: raw.permissions,
        configSchema: raw.configSchema,
        code: raw.code.trim(),
      })
    } else if (raw.type === 'patch_plugin' && Array.isArray(raw.edits)) {
      const edits: Array<{ find: string; replace: string }> = []
      for (const item of raw.edits) {
        if (
          isRecord(item) &&
          typeof item.find === 'string' &&
          item.find.length > 0 &&
          typeof item.replace === 'string'
        ) {
          edits.push({ find: item.find, replace: item.replace })
        }
      }
      if (edits.length > 0) {
        actions.push({
          type: 'patch_plugin',
          ...(typeof raw.pluginId === 'string' && raw.pluginId ? { pluginId: raw.pluginId } : {}),
          ...(typeof raw.name === 'string' && raw.name.trim()
            ? { name: raw.name.trim().slice(0, 40) }
            : {}),
          ...(typeof raw.description === 'string' && raw.description.trim()
            ? { description: raw.description.trim().slice(0, 120) }
            : {}),
          edits,
        })
      }
    }
  }

  if (actions.length === 0) {
    if (Array.isArray(obj.actions) && obj.actions.length === 0 && typeof obj.summary === 'string' && obj.summary.trim()) {
      return {
        summary,
        ...(nextSteps && nextSteps.length > 0 ? { nextSteps } : {}),
        actions: [],
        noAction: true,
      }
    }
    throw new Error('ai_empty_actions')
  }
  return { summary, ...(nextSteps && nextSteps.length > 0 ? { nextSteps } : {}), actions }
}

/**
 * Apply surgical search-and-replace edits to existing plugin HTML/JS/CSS source code
 * so small bug fixes never rewrite the whole file from scratch.
 */
export function applyCodeEdits(
  source: string,
  edits: Array<{ find: string; replace: string }>,
): { code: string; appliedCount: number } {
  let code = source.replace(/\r\n/g, '\n')
  let appliedCount = 0

  for (const edit of edits) {
    const find = edit.find.replace(/\r\n/g, '\n')
    const replace = edit.replace.replace(/\r\n/g, '\n')
    const idx = code.indexOf(find)
    if (idx >= 0) {
      code = code.slice(0, idx) + replace + code.slice(idx + find.length)
      appliedCount += 1
      continue
    }
    // Fallback: match when trailing spaces per line differ slightly
    const normFind = find
      .split('\n')
      .map((l) => l.trimEnd())
      .join('\n')
    const lines = code.split('\n')
    const findLines = normFind.split('\n')
    if (findLines.length > 0 && findLines.length <= lines.length) {
      for (let i = 0; i <= lines.length - findLines.length; i++) {
        let matched = true
        for (let j = 0; j < findLines.length; j++) {
          if (lines[i + j].trimEnd() !== findLines[j]) {
            matched = false
            break
          }
        }
        if (matched) {
          lines.splice(i, findLines.length, ...replace.split('\n'))
          code = lines.join('\n')
          appliedCount += 1
          break
        }
      }
    }
  }

  return { code, appliedCount }
}

/**
 * Stream raw text tokens from either OpenAI-compatible or Anthropic upstream APIs.
 * Emits frequent progress callbacks so the user gets immediate live feedback.
 */
export async function streamSpaceAgentModel(input: {
  connection: ReturnType<typeof resolveAiConnection>
  ctx: SpaceAgentContext
  messages: AiChatMessage[]
  signal: AbortSignal
  onChunk: (info: { kind: 'reasoning' | 'content'; totalChars: number; delta: string }) => void
}): Promise<string> {
  const { connection, ctx, messages, signal, onChunk } = input
  const systemPrompt = buildSpaceAgentSystemPrompt(ctx)
  const cleanMessages = messages
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-10)
  if (cleanMessages.length === 0) throw new Error('empty_messages')

  let res: Response
  if (connection.protocol === 'anthropic') {
    res = await safeAiFetch(
      `${connection.baseUrl}/messages`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': connection.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: connection.model,
          max_tokens: 16384,
          temperature: 0.2,
          stream: true,
          system: systemPrompt,
          messages: cleanMessages.map((m) => ({ role: m.role, content: m.content })),
        }),
        signal,
      },
      { allowPrivate: connection.allowPrivate },
    )
  } else {
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (connection.apiKey) headers.authorization = `Bearer ${connection.apiKey}`
    res = await safeAiFetch(
      `${connection.baseUrl}/chat/completions`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: connection.model,
          temperature: 0.2,
          stream: true,
          messages: [
            { role: 'system', content: systemPrompt },
            ...cleanMessages.map((m) => ({ role: m.role, content: m.content })),
          ],
        }),
        signal,
      },
      { allowPrivate: connection.allowPrivate },
    )
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    console.warn(`[ai-space-agent] upstream error (${res.status}):`, errText.slice(0, 220))
    throw new Error(`ai_upstream_error:${formatAiUpstreamError(res.status)}`)
  }
  if (!res.body) throw new Error('ai_empty_stream')

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let sseBuffer = ''
  let fullContent = ''
  let reasoningChars = 0

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    sseBuffer += decoder.decode(value, { stream: true })
    const lines = sseBuffer.split('\n')
    sseBuffer = lines.pop() ?? ''

    for (const rawLine of lines) {
      const line = rawLine.trim()
      if (!line || line.startsWith(':') || !line.startsWith('data:')) continue
      const payload = line.slice(5).trim()
      if (!payload || payload === '[DONE]') continue
      let parsed: Record<string, unknown>
      try {
        parsed = JSON.parse(payload) as Record<string, unknown>
      } catch {
        continue
      }

      if (connection.protocol === 'anthropic') {
        if (parsed.type === 'content_block_delta' && isRecord(parsed.delta)) {
          if (parsed.delta.type === 'text_delta' && typeof parsed.delta.text === 'string') {
            fullContent += parsed.delta.text
            onChunk({ kind: 'content', totalChars: fullContent.length, delta: parsed.delta.text })
          } else if (parsed.delta.type === 'thinking_delta' && typeof parsed.delta.thinking === 'string') {
            reasoningChars += parsed.delta.thinking.length
            onChunk({ kind: 'reasoning', totalChars: reasoningChars, delta: parsed.delta.thinking })
          }
        }
      } else {
        const choices = Array.isArray(parsed.choices) ? parsed.choices : []
        const first = choices[0]
        if (isRecord(first) && isRecord(first.delta)) {
          const rDelta =
            typeof first.delta.reasoning_content === 'string'
              ? first.delta.reasoning_content
              : typeof first.delta.reasoning === 'string'
                ? first.delta.reasoning
                : ''
          if (rDelta) {
            reasoningChars += rDelta.length
            onChunk({ kind: 'reasoning', totalChars: reasoningChars, delta: rDelta })
          }
          if (typeof first.delta.content === 'string' && first.delta.content) {
            fullContent += first.delta.content
            onChunk({ kind: 'content', totalChars: fullContent.length, delta: first.delta.content })
          }
        }
      }
    }
  }

  return fullContent
}

export interface SpaceAgentLayoutProposal {
  targetDevice: PortalDevice
  expected: PortalConfig
  layouts: PortalLayouts
}

export function buildSpaceAgentLayoutProposal(portal: PortalConfig, actions: readonly SpaceAgentAction[]): SpaceAgentLayoutProposal | null {
  const action = actions.find((item) => item.type === 'set_device_layout')
  if (!action) return null
  if (actions.length !== 1) throw new Error('ai_layout_mixed')
  if (!portal.layouts) throw new Error('ai_layout_unavailable')
  try {
    const layouts = parsePortalLayouts({ ...portal.layouts, [action.device]: action.placements }, portal.modules)
    return { targetDevice: action.device, expected: portal, layouts }
  } catch {
    throw new Error('ai_invalid_layout')
  }
}

export async function dispatchSpaceAgentPlan<Result>(portal: PortalConfig, raw: string,
  target: { mode: 'space' | 'personal'; kind: Space['kind'] }, apply: (plan: ParsedSpaceAgentPlan) => Promise<Result>) {
  const plan = parseSpaceAgentPlan(raw, target.mode)
  const proposal = buildSpaceAgentLayoutProposal(portal, plan.actions)
  if (!proposal) return { type: 'done' as const, applied: await apply(plan) }
  if (target.mode !== 'space' || target.kind === 'explore') throw new Error('ai_layout_unavailable')
  return { type: 'layout_proposal' as const, proposal }
}

/** Apply parsed actions directly onto the real space manifest & portal, returning live runtimes. */
export async function applySpaceAgentPlan(
  ctx: SpaceAgentContext,
  plan: ParsedSpaceAgentPlan,
): Promise<{
  summary: string
  noAction?: boolean
  portal: PortalConfig
  touchedPluginIds: string[]
  runtimes: Record<
    string,
    {
      pluginId: string
      name: string
      code: string
      libs?: import('./types').PluginLibId[]
      libSources: string[]
      embedDomains: string[]
    }
  >
  plugins: Array<{
    id: string
    name: string
    description: string
    icon: string
    surfaces: unknown[]
    permissions: Permission[]
    configSchema: Record<string, unknown>
    libs: string[]
    embedDomains: string[]
  }>
  mountedPersonal?: Array<{
    pluginId: string
    surface: 'shell-dock' | 'shell-tab' | 'chat-tool' | 'content-addon'
    label: string
  }>
}> {
  const portal: PortalConfig = await loadEditablePortal(ctx.space.id, ctx.space.kind)
  if (plan.actions.length === 0) {
    return {
      summary: plan.summary,
      noAction: true,
      ...(plan.nextSteps && plan.nextSteps.length > 0 ? { nextSteps: plan.nextSteps } : {}),
      portal,
      touchedPluginIds: [],
      runtimes: {},
      plugins: [],
    }
  }
  const touchedPluginIds: string[] = []
  const mountedPersonal: Array<{
    pluginId: string
    surface: 'shell-dock' | 'shell-tab' | 'chat-tool' | 'content-addon'
    label: string
  }> = []
  let portalDirty = false
  let patchCount = 0
  const updatedPluginManifests: Array<{
    id: string
    name: string
    description: string
    icon: string
    surfaces: unknown[]
    permissions: Permission[]
    configSchema: Record<string, unknown>
    libs: string[]
    embedDomains: string[]
  }> = []

  async function ensureInstalledLatest(pluginId: string) {
    const manifest = await loadCommunityManifest(ctx.space.id)
    if (!manifest.plugins.some((p) => p.id === pluginId)) {
      await installPlugin(ctx.space.id, pluginId)
    } else {
      await upgradePlugin(ctx.space.id, pluginId)
    }
  }

  /**
   * Only update an existing pluginId in-place when it belongs to THIS space and the actor
   * can write to it. If AI is customizing a public plugin installed from another space (or
   * emits a non-existent id), return undefined so `saveAuthorPlugin` seamlessly creates a
   * space-local customized copy and replaces the slot in place — never throwing `wrong_space`.
   */
  async function resolveEditablePluginId(requestedId?: string): Promise<string | undefined> {
    if (!requestedId) return undefined
    const existing = await getCommunityPluginRecord(requestedId)
    if (!existing || existing.delistedAt) return undefined
    if (existing.originSpaceId !== ctx.space.id) return undefined
    const isAuthor = existing.authorUsername === ctx.actor
    if (!isAuthor && effectivePublishTier(existing) !== 'space') return undefined
    return existing.id
  }

  for (const action of plan.actions) {
    if (action.type === 'update_skin') {
      portalDirty = true
      portal.skin = action.skin === null ? null : { ...(portal.skin ?? {}), ...action.skin }
    } else if (action.type === 'update_page_settings') {
      portalDirty = true
      if (action.contentAlign) portal.contentAlign = action.contentAlign
      if (action.layoutSync) portal.layoutSync = action.layoutSync
    } else if (action.type === 'clear_backdrop') {
      portalDirty = true
      portal.backdrop = null
    } else if (action.type === 'clear_personal_skin') {
      const cur = await loadPersonalPlugins(ctx.actor)
      await savePersonalPlugins(ctx.actor, { ...cur, skin: undefined })
    } else if (action.type === 'clear_personal_backdrop') {
      const cur = await loadPersonalPlugins(ctx.actor)
      await savePersonalPlugins(ctx.actor, { ...cur, backdrop: undefined })
    } else if (action.type === 'remove_personal_mount') {
      const cur = await loadPersonalPlugins(ctx.actor)
      const next =
        action.kind === 'tab'
          ? { ...cur, tabs: action.pluginId ? cur.tabs.filter((t) => t.pluginId !== action.pluginId) : [] }
          : action.kind === 'dock'
            ? { ...cur, docks: action.pluginId ? cur.docks.filter((d) => d.pluginId !== action.pluginId) : [] }
            : action.kind === 'skin'
              ? { ...cur, skin: undefined }
              : { ...cur, backdrop: undefined }
      await savePersonalPlugins(ctx.actor, next)
    } else if (action.type === 'mount_existing_plugin') {
      const isPersonalSurface =
        action.surface === 'shell-dock' ||
        action.surface === 'shell-tab' ||
        (ctx.mode === 'personal' && (action.surface === 'theme-skin' || action.surface === 'space-backdrop'))
      if (isPersonalSurface) {
        const rt = await resolvePersonalPluginRuntime(ctx.actor, action.pluginId)
        if (!rt) throw new Error('unknown_plugin')
        const cur = await loadPersonalPlugins(ctx.actor)
        const label = (action.label || action.title || rt.manifest.name).slice(0, 16)
        if (action.surface === 'shell-tab') {
          const exists = cur.tabs.some((t) => t.pluginId === action.pluginId)
          const tabs = exists
            ? cur.tabs.map((t) => (t.pluginId === action.pluginId ? { ...t, label, enabled: true } : t))
            : [...cur.tabs, { id: randomUUID(), pluginId: action.pluginId, label, enabled: true }]
          await savePersonalPlugins(ctx.actor, { ...cur, tabs })
        } else if (action.surface === 'shell-dock') {
          const exists = cur.docks.some((d) => d.pluginId === action.pluginId)
          const docks = exists
            ? cur.docks.map((d) => (d.pluginId === action.pluginId ? { ...d, label, enabled: true } : d))
            : [...cur.docks, { id: randomUUID(), pluginId: action.pluginId, label, enabled: true, defaultHeight: 260 }]
          await savePersonalPlugins(ctx.actor, { ...cur, docks })
        } else if (action.surface === 'theme-skin') {
          const cfg = { ...defaultConfigFromSchema(rt.manifest.configSchema), ...(action.config ?? {}) }
          await savePersonalPlugins(ctx.actor, { ...cur, skin: { ...sanitizeSpaceSkin(cfg), pluginId: action.pluginId } })
        } else {
          await savePersonalPlugins(ctx.actor, {
            ...cur,
            backdrop: { pluginId: action.pluginId, enabled: true, interactive: false, ...(action.config ? { config: action.config } : {}) },
          })
        }
        touchedPluginIds.push(action.pluginId)
      } else {
        await deployPluginToSpace({
          actor: ctx.actor,
          spaceId: ctx.space.id,
          pluginId: action.pluginId,
          surface: action.surface,
          title: action.title,
          label: action.label,
          config: action.config,
        })
        touchedPluginIds.push(action.pluginId)
      }
    } else if (action.type === 'remove_module') {
      portalDirty = true
      portal.modules = portal.modules.filter((m) => m.id !== action.moduleId)
    } else if (action.type === 'reorder_modules') {
      portalDirty = true
      const byId = new Map(portal.modules.map((m) => [m.id, m] as const))
      const reordered = action.moduleIds.map((id) => byId.get(id)).filter((m): m is NonNullable<typeof m> => Boolean(m))
      const seen = new Set(reordered.map((m) => m.id))
      for (const m of portal.modules) {
        if (!seen.has(m.id)) reordered.push(m)
      }
      portal.modules = reordered
    } else if (action.type === 'remove_overlay') {
      portalDirty = true
      portal.overlays = (portal.overlays ?? []).filter((o) =>
        action.overlayId ? o.id !== action.overlayId : action.pluginId ? o.pluginId !== action.pluginId : false,
      )
    } else if (action.type === 'update_module') {
      portalDirty = true
      portal.modules = portal.modules.map((m) => {
        if (m.id !== action.moduleId) return m
        const mergedCfg = action.config ? { ...m.config, ...action.config } : m.config
        if (action.config && action.config.widgetHeight === null) {
          delete mergedCfg.widgetHeight
        }
        const allowedModes = moduleModesFor(m.pluginId)
        const nextMode = action.mode && allowedModes.includes(action.mode) ? action.mode : m.mode
        return {
          ...m,
          mode: nextMode,
          ...(action.title !== undefined ? { title: action.title || undefined } : {}),
          config: mergedCfg,
        }
      })
    } else if (action.type === 'upsert_widget') {
      portalDirty = true
      const targetPluginId = await resolveEditablePluginId(action.pluginId)
      const saved = await saveAuthorPlugin({
        actor: ctx.actor,
        spaceId: ctx.space.id,
        ...(targetPluginId ? { pluginId: targetPluginId } : {}),
        publishTier: 'space',
        name: action.name,
        description: action.description || action.name,
        icon: action.icon || 'puzzle',
        permissions: action.permissions,
        libs: normalizePluginLibs(action.libs),
        embedDomains: normalizeEmbedDomains(action.embedDomains),
        surfaceKinds: ['home-widget', 'page'],
        configSchema: parseConfigSchema(action.configSchema),
        code: action.code,
        note: plan.summary,
      })
      await ensureInstalledLatest(saved.pluginId)
      touchedPluginIds.push(saved.pluginId)
      updatedPluginManifests.push({
        id: saved.manifest.id,
        name: saved.manifest.name,
        description: saved.manifest.description,
        icon: saved.manifest.icon,
        surfaces: saved.manifest.surfaces,
        permissions: saved.manifest.permissions,
        configSchema: saved.manifest.configSchema,
        libs: saved.manifest.libs ?? [],
        embedDomains: saved.manifest.embedDomains ?? [],
      })

      const mergedConfig = {
        ...defaultConfigFromSchema(saved.manifest.configSchema),
        ...(action.config ?? {}),
        ...(action.hideTitle ? { hideTitle: true } : {}),
        ...(typeof action.widgetHeight === 'number' && action.widgetHeight > 0
          ? { widgetHeight: action.widgetHeight }
          : {}),
      }
      const existingIdx = portal.modules.findIndex(
        (m) => m.pluginId === saved.pluginId || (action.pluginId && m.pluginId === action.pluginId),
      )
      if (existingIdx >= 0) {
        portal.modules[existingIdx] = {
          ...portal.modules[existingIdx],
          pluginId: saved.pluginId,
          mode: 'widget',
          ...(action.title ? { title: action.title } : {}),
          config: { ...portal.modules[existingIdx].config, ...mergedConfig },
        }
      } else {
        const mod = makeModule({
          id: randomUUID(),
          pluginId: saved.pluginId,
          mode: 'widget',
          title: action.title || saved.manifest.name,
          config: mergedConfig,
        })
        if (action.position === 'top') portal.modules.unshift(mod)
        else if (typeof action.position === 'number' && Number.isFinite(action.position)) {
          const at = Math.max(0, Math.min(portal.modules.length, Math.round(action.position)))
          portal.modules.splice(at, 0, mod)
        } else {
          portal.modules.push(mod)
        }
      }
    } else if (action.type === 'set_backdrop') {
      portalDirty = true
      const targetPluginId = await resolveEditablePluginId(action.pluginId)
      const saved = await saveAuthorPlugin({
        actor: ctx.actor,
        spaceId: ctx.space.id,
        ...(targetPluginId ? { pluginId: targetPluginId } : {}),
        publishTier: 'space',
        name: action.name,
        description: action.description || action.name,
        icon: 'star',
        libs: normalizePluginLibs(action.libs),
        embedDomains: normalizeEmbedDomains(action.embedDomains),
        surfaceKinds: ['space-backdrop'],
        configSchema: parseConfigSchema(action.configSchema),
        code: action.code,
        note: plan.summary,
      })
      await ensureInstalledLatest(saved.pluginId)
      touchedPluginIds.push(saved.pluginId)
      updatedPluginManifests.push({
        id: saved.manifest.id,
        name: saved.manifest.name,
        description: saved.manifest.description,
        icon: saved.manifest.icon,
        surfaces: saved.manifest.surfaces,
        permissions: saved.manifest.permissions,
        configSchema: saved.manifest.configSchema,
        libs: saved.manifest.libs ?? [],
        embedDomains: saved.manifest.embedDomains ?? [],
      })
      portal.backdrop = {
        pluginId: saved.pluginId,
        enabled: action.enabled !== false,
        interactive: action.interactive === true,
        ...(portal.backdrop?.themeMode ? { themeMode: portal.backdrop.themeMode } : {}),
        config: {
          ...defaultConfigFromSchema(saved.manifest.configSchema),
          ...(action.config ?? {}),
        },
      }
    } else if (action.type === 'upsert_overlay') {
      portalDirty = true
      const targetPluginId = await resolveEditablePluginId(action.pluginId)
      const saved = await saveAuthorPlugin({
        actor: ctx.actor,
        spaceId: ctx.space.id,
        ...(targetPluginId ? { pluginId: targetPluginId } : {}),
        publishTier: 'space',
        name: action.name,
        description: action.description || action.name,
        icon: 'game',
        libs: normalizePluginLibs(action.libs),
        embedDomains: normalizeEmbedDomains(action.embedDomains),
        surfaceKinds: ['space-overlay'],
        configSchema: parseConfigSchema(action.configSchema),
        code: action.code,
        note: plan.summary,
      })
      await ensureInstalledLatest(saved.pluginId)
      touchedPluginIds.push(saved.pluginId)
      updatedPluginManifests.push({
        id: saved.manifest.id,
        name: saved.manifest.name,
        description: saved.manifest.description,
        icon: saved.manifest.icon,
        surfaces: saved.manifest.surfaces,
        permissions: saved.manifest.permissions,
        configSchema: saved.manifest.configSchema,
        libs: saved.manifest.libs ?? [],
        embedDomains: saved.manifest.embedDomains ?? [],
      })

      const overlays = [...(portal.overlays ?? [])]
      const existingIdx = overlays.findIndex(
        (o) => o.pluginId === saved.pluginId || (action.pluginId && o.pluginId === action.pluginId),
      )
      const entry: SpaceOverlayConfig = {
        id: existingIdx >= 0 ? overlays[existingIdx].id : randomUUID(),
        pluginId: saved.pluginId,
        enabled: true,
        trigger: action.trigger ?? 'button',
        ...(action.hotkey ? { hotkey: action.hotkey } : {}),
        label: action.label || saved.manifest.name.slice(0, 12),
        config: {
          ...defaultConfigFromSchema(saved.manifest.configSchema),
          ...(action.config ?? {}),
        },
      }
      if (existingIdx >= 0) overlays[existingIdx] = entry
      else overlays.push(entry)
      portal.overlays = overlays
    } else if (action.type === 'upsert_personal_plugin') {
      const targetPluginId = await resolveEditablePluginId(action.pluginId)
      const label = (action.mountLabel || action.name).slice(0, 16)
      const saved = await saveAuthorPlugin({
        actor: ctx.actor,
        spaceId: ctx.space.id,
        ...(targetPluginId ? { pluginId: targetPluginId } : {}),
        publishTier: 'private',
        name: action.name,
        description: action.description || action.name,
        icon: action.icon || 'puzzle',
        permissions: action.permissions,
        libs: normalizePluginLibs(action.libs),
        embedDomains: normalizeEmbedDomains(action.embedDomains),
        surfaceKinds: [action.surface],
        configSchema: parseConfigSchema(action.configSchema),
        code: action.code,
        note: plan.summary,
      })
      await ensureInstalledLatest(saved.pluginId)
      touchedPluginIds.push(saved.pluginId)
      updatedPluginManifests.push({
        id: saved.manifest.id,
        name: saved.manifest.name,
        description: saved.manifest.description,
        icon: saved.manifest.icon,
        surfaces: saved.manifest.surfaces,
        permissions: saved.manifest.permissions,
        configSchema: saved.manifest.configSchema,
        libs: saved.manifest.libs ?? [],
        embedDomains: saved.manifest.embedDomains ?? [],
      })

      if (action.autoMount !== false && (action.surface === 'shell-dock' || action.surface === 'shell-tab')) {
        const currentPersonal = await loadPersonalPlugins(ctx.actor)
        if (action.surface === 'shell-dock') {
          const defaultHeight = action.defaultHeight ?? 260
          const exists = currentPersonal.docks.some((d) => d.pluginId === saved.pluginId)
          const docks = exists
            ? currentPersonal.docks.map((d) =>
                d.pluginId === saved.pluginId ? { ...d, label, enabled: true, defaultHeight } : d,
              )
            : [
                ...currentPersonal.docks,
                { id: randomUUID(), pluginId: saved.pluginId, label, enabled: true, defaultHeight },
              ]
          await savePersonalPlugins(ctx.actor, { ...currentPersonal, docks })
        } else {
          const exists = currentPersonal.tabs.some((t) => t.pluginId === saved.pluginId)
          const tabs = exists
            ? currentPersonal.tabs.map((t) =>
                t.pluginId === saved.pluginId ? { ...t, label, enabled: true } : t,
              )
            : [...currentPersonal.tabs, { id: randomUUID(), pluginId: saved.pluginId, label, enabled: true }]
          await savePersonalPlugins(ctx.actor, { ...currentPersonal, tabs })
        }
      }
      mountedPersonal.push({ pluginId: saved.pluginId, surface: action.surface, label })
    } else if (action.type === 'patch_plugin') {
      const requestedId = action.pluginId || ctx.focusedPlugin?.id
      if (!requestedId) throw new Error('patch_missing_target')
      const sourceRec = await getCommunityPluginRecord(requestedId)
      if (!sourceRec || sourceRec.delistedAt) throw new Error('unknown_plugin')
      const access = await resolveReadablePluginVersion(sourceRec, ctx.actor)
      if (!access.ok || !access.version) throw new Error('forbidden')
      const currentCode = await getCommunityPluginCode(sourceRec.id, access.version.version)
      if (!currentCode) throw new Error('empty_code')

      const patched = applyCodeEdits(currentCode, action.edits)
      if (patched.appliedCount === 0) throw new Error('patch_not_matched')

      const editableId = await resolveEditablePluginId(sourceRec.id)
      const saved = await saveAuthorPlugin({
        actor: ctx.actor,
        spaceId: ctx.space.id,
        ...(editableId ? { pluginId: editableId } : { publishTier: 'space' as const }),
        name: action.name || sourceRec.manifest.name,
        description: action.description || sourceRec.manifest.description,
        icon: sourceRec.manifest.icon,
        permissions: sourceRec.manifest.permissions,
        libs: sourceRec.manifest.libs,
        embedDomains: sourceRec.manifest.embedDomains,
        configSchema: sourceRec.manifest.configSchema,
        code: patched.code,
        note: plan.summary,
      })
      await ensureInstalledLatest(saved.pluginId)
      touchedPluginIds.push(saved.pluginId)
      updatedPluginManifests.push({
        id: saved.manifest.id,
        name: saved.manifest.name,
        description: saved.manifest.description,
        icon: saved.manifest.icon,
        surfaces: saved.manifest.surfaces,
        permissions: saved.manifest.permissions,
        configSchema: saved.manifest.configSchema,
        libs: saved.manifest.libs ?? [],
        embedDomains: saved.manifest.embedDomains ?? [],
      })
      patchCount += patched.appliedCount
    }
  }

  const savedPortal = portalDirty ? await savePortalConfig(ctx.space.id, portal, ctx.actor) : portal

  const runtimeMap = await loadSpacePluginRuntimes(ctx.space.id, touchedPluginIds)
  const runtimes: Record<
    string,
    {
      pluginId: string
      name: string
      code: string
      libs?: import('./types').PluginLibId[]
      libSources: string[]
      embedDomains: string[]
    }
  > = {}
  for (const [id, rt] of runtimeMap) {
    runtimes[id] = {
      pluginId: rt.plugin.id,
      name: rt.plugin.name,
      code: rt.code,
      libs: rt.plugin.libs ?? [],
      libSources: [],
      embedDomains: rt.plugin.embedDomains ?? [],
    }
  }

  return {
    summary: plan.summary,
    ...(plan.nextSteps && plan.nextSteps.length > 0 ? { nextSteps: plan.nextSteps } : {}),
    portal: savedPortal,
    touchedPluginIds,
    runtimes,
    plugins: updatedPluginManifests,
    ...(mountedPersonal.length > 0 ? { mountedPersonal } : {}),
    ...(patchCount > 0 ? { patchCount } : {}),
  }
}
