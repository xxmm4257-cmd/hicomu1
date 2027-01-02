import crypto from 'node:crypto'
import { p } from './paths'
import { readJson } from './store'
import { normalizeUserTag } from './user-tags'
import { loadUsers } from './users'

/**
 * Curated cold-start seed tag groups across 5 dimensions (non-study-only,
 * grounded in natural student taste without cliché filler).
 * Always blended with real tags authored by site members so the pool
 * organically grows into the community's own vocabulary.
 */
export const PRESET_TAG_GROUPS: ReadonlyArray<{
  key: string
  label: string
  tags: readonly string[]
}> = [
  {
    key: 'sound',
    label: '声音与音乐',
    tags: ['独立摇滚', '后摇', '术力口', 'J-Pop', '古典乐', '原声带', '乐队', '音游'],
  },
  {
    key: 'culture',
    label: '阅读与影像',
    tags: ['动画', '电影', '科幻', '推理', '诗歌', '哲学', '画画', '摄影', '写点东西'],
  },
  {
    key: 'craft',
    label: '游戏与折腾',
    tags: ['独立游戏', 'Minecraft', '写代码', '折腾工具', '桌游', '天文', '建筑'],
  },
  {
    key: 'daily',
    label: '日常切片',
    tags: ['晚自习后', '夜跑', '羽毛球', '骑行', '散步', '拍云', '咖啡因', '猫'],
  },
  {
    key: 'mood',
    label: '状态与频率',
    tags: ['夜猫子', '慢热', '发呆', '胡思乱想', '人类观察', '寻找同频', '随时可聊', '精神游离'],
  },
]

export interface SampledTag {
  text: string
  origin: 'site' | 'preset'
}

interface TempChannelTagsFile {
  version?: number
  tags?: Array<{ text?: string; lastUsedAt?: number; useCount?: number }>
}

function shuffle<T>(items: readonly T[]): T[] {
  const copy = items.slice()
  for (let i = copy.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1)
    const tmp = copy[i]
    copy[i] = copy[j]
    copy[j] = tmp
  }
  return copy
}

/**
 * Sample a compact, balanced handful of reference tags (default 6) from:
 * 1. Real tags used by site members in `users.json` (strictly aggregated, never exposing usernames)
 * 2. Custom tags contributed in the ephemeral temp channel (`data/temp-channel.json`)
 * 3. Cross-dimensional curated seed groups (1 per dimension first, so one shake spans vibes)
 */
export async function sampleSiteTagPool(input?: {
  exclude?: readonly string[]
  limit?: number
}): Promise<SampledTag[]> {
  const limit = Math.max(1, Math.min(12, Math.floor(input?.limit ?? 6)))
  const excluded = new Set<string>()
  for (const raw of input?.exclude ?? []) {
    const norm = normalizeUserTag(raw)
    if (norm) excluded.add(norm.toLowerCase())
  }

  const [users, tempStore] = await Promise.all([
    loadUsers(),
    readJson<TempChannelTagsFile>(p.tempChannel(), {}),
  ])

  // Aggregate unique site-authored tags (users + temp channel) without exposing authors.
  const siteTagMap = new Map<string, string>()
  for (const user of users) {
    if (!Array.isArray(user.tags)) continue
    for (const raw of user.tags) {
      if (typeof raw !== 'string') continue
      const norm = normalizeUserTag(raw)
      if (!norm) continue
      const key = norm.toLowerCase()
      if (!excluded.has(key) && !siteTagMap.has(key)) {
        siteTagMap.set(key, norm)
      }
    }
  }
  for (const entry of tempStore.tags ?? []) {
    if (typeof entry?.text !== 'string') continue
    const norm = normalizeUserTag(entry.text)
    if (!norm) continue
    const key = norm.toLowerCase()
    if (!excluded.has(key) && !siteTagMap.has(key)) {
      siteTagMap.set(key, norm)
    }
  }

  const picked: SampledTag[] = []
  const pickedKeys = new Set<string>(excluded)

  // Prefer mixing up to 2–3 real site tags when available.
  const realCandidates = shuffle([...siteTagMap.values()])
  const realQuota = Math.min(realCandidates.length, Math.max(1, Math.floor(limit / 2)))
  for (const text of realCandidates) {
    if (picked.length >= realQuota) break
    const key = text.toLowerCase()
    if (pickedKeys.has(key)) continue
    pickedKeys.add(key)
    picked.push({ text, origin: 'site' })
  }

  // Fill remaining slots evenly across the 5 curated preset dimensions.
  const shuffledGroups = shuffle(PRESET_TAG_GROUPS)
  for (const group of shuffledGroups) {
    if (picked.length >= limit) break
    const candidates = shuffle(group.tags).filter((t) => !pickedKeys.has(t.toLowerCase()))
    if (candidates.length > 0) {
      const chosen = candidates[0]
      pickedKeys.add(chosen.toLowerCase())
      picked.push({ text: chosen, origin: 'preset' })
    }
  }

  // If still short (e.g. many tags excluded), pull remaining site tags then remaining presets.
  if (picked.length < limit) {
    for (const text of realCandidates) {
      if (picked.length >= limit) break
      const key = text.toLowerCase()
      if (pickedKeys.has(key)) continue
      pickedKeys.add(key)
      picked.push({ text, origin: 'site' })
    }
  }
  if (picked.length < limit) {
    const allPresets = shuffle(PRESET_TAG_GROUPS.flatMap((g) => g.tags))
    for (const text of allPresets) {
      if (picked.length >= limit) break
      const key = text.toLowerCase()
      if (pickedKeys.has(key)) continue
      pickedKeys.add(key)
      picked.push({ text, origin: 'preset' })
    }
  }

  return shuffle(picked)
}
