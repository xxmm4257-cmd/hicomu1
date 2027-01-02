/**
 * Built-in AI provider & model presets.
 * Shared between browser (localStorage BYOK settings) and server (streaming AI proxy).
 * Users can pick any preset or type any latest model ID freely.
 */

export type AiProtocol = 'openai' | 'anthropic'

export interface AiProviderPreset {
  id: string
  name: string
  category: 'closed-global' | 'closed-cn' | 'open-local' | 'aggregator'
  protocol: AiProtocol
  baseUrl: string
  requiresKey: boolean
  defaultModel: string
  models: string[]
  hint: string
}

export const AI_PROVIDER_PRESETS: AiProviderPreset[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    category: 'closed-cn',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    requiresKey: true,
    defaultModel: 'deepseek-chat',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    hint: 'deepseek-chat 指向最新 V3 对话模型，响应快；deepseek-reasoner 为推理模型',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    category: 'closed-global',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    requiresKey: true,
    defaultModel: 'gpt-5',
    models: ['gpt-5', 'gpt-5-mini', 'gpt-4.1', 'o4-mini'],
    hint: '通用与前端代码能力均衡，可直接手填最新模型 ID',
  },
  {
    id: 'anthropic',
    name: 'Anthropic (Claude)',
    category: 'closed-global',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    requiresKey: true,
    defaultModel: 'claude-sonnet-4-5',
    models: ['claude-sonnet-4-5', 'claude-opus-4-5', 'claude-haiku-4-5'],
    hint: '极强的前端审美、动效与交互小游戏生成能力',
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    category: 'closed-global',
    protocol: 'openai',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    requiresKey: true,
    defaultModel: 'gemini-2.5-pro',
    models: ['gemini-2.5-pro', 'gemini-2.5-flash'],
    hint: '视觉创意、3D 场景与长上下文表现出色',
  },
  {
    id: 'qwen',
    name: '通义千问 (DashScope)',
    category: 'closed-cn',
    protocol: 'openai',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    requiresKey: true,
    defaultModel: 'qwen3-coder-plus',
    models: ['qwen3-coder-plus', 'qwen-max', 'qwen-plus'],
    hint: '阿里 Qwen 最新代码与通用模型',
  },
  {
    id: 'glm',
    name: '智谱 GLM',
    category: 'closed-cn',
    protocol: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    requiresKey: true,
    defaultModel: 'glm-4.5',
    models: ['glm-4.5', 'glm-4-plus', 'glm-4.5-air'],
    hint: '智谱最新旗舰与轻量模型',
  },
  {
    id: 'moonshot',
    name: 'Kimi (Moonshot)',
    category: 'closed-cn',
    protocol: 'openai',
    baseUrl: 'https://api.moonshot.cn/v1',
    requiresKey: true,
    defaultModel: 'kimi-k2-0711-preview',
    models: ['kimi-k2-0711-preview', 'kimi-latest'],
    hint: 'Kimi K2 与长上下文对话模型',
  },
  {
    id: 'siliconflow',
    name: '硅基流动 (开源模型云)',
    category: 'aggregator',
    protocol: 'openai',
    baseUrl: 'https://api.siliconflow.cn/v1',
    requiresKey: true,
    defaultModel: 'deepseek-ai/DeepSeek-V3',
    models: [
      'deepseek-ai/DeepSeek-V3',
      'deepseek-ai/DeepSeek-R1',
      'Qwen/Qwen3-Coder-480B-A35B-Instruct',
      'Qwen/Qwen2.5-Coder-32B-Instruct',
    ],
    hint: '国内高速托管主流开源大模型',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter (全球聚合)',
    category: 'aggregator',
    protocol: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    requiresKey: true,
    defaultModel: 'anthropic/claude-sonnet-4.5',
    models: [
      'anthropic/claude-sonnet-4.5',
      'openai/gpt-5',
      'google/gemini-2.5-pro',
      'deepseek/deepseek-chat',
    ],
    hint: '一个 Key 自由切换全球闭源与开源模型',
  },
  {
    id: 'ollama',
    name: 'Ollama (本地开源)',
    category: 'open-local',
    protocol: 'openai',
    baseUrl: 'http://localhost:11434/v1',
    requiresKey: false,
    defaultModel: 'qwen3-coder',
    models: ['qwen3-coder', 'qwen2.5-coder:32b', 'deepseek-r1:32b', 'llama3.3'],
    hint: '运行在服务器本机的免费开源模型，无需 API Key',
  },
  {
    id: 'custom',
    name: '自定义 OpenAI 兼容端点',
    category: 'open-local',
    protocol: 'openai',
    baseUrl: '',
    requiresKey: false,
    defaultModel: '',
    models: [],
    hint: '连接 vLLM / LM Studio / OneAPI / 任意私有兼容接口',
  },
]

export function findAiPreset(id: string): AiProviderPreset | undefined {
  return AI_PROVIDER_PRESETS.find((preset) => preset.id === id)
}

export function isValidAiBaseUrl(raw: string): boolean {
  try {
    if (raw.includes('?') || raw.includes('#')) return false
    const parsed = new URL(raw)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false
    if (!parsed.hostname) return false
    if (parsed.search || parsed.hash || parsed.username || parsed.password) return false
    return true
  } catch {
    return false
  }
}
