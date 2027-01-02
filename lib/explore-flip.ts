import crypto from 'node:crypto'
import { listHomes, loadSpaces } from './communities'
import { loadContent } from './content'
import { areFriends } from './dm'
import { listPublicExplore } from './explore'
import { loadAllPrefs } from './prefs'
import { loadUsers } from './users'
import { listStarsForFlip } from './stars'
import type { DoorstepCard, User } from './types'

export type ExploreFlipKind = 'home' | 'bottle' | 'blog' | 'qa' | 'star'

export interface ExploreFlipSlice {
  /** Stable deduplication key for a flip session. */
  key: string
  kind: ExploreFlipKind
  kindLabel: string
  title: string
  excerpt: string
  meta: string
  tags?: string[]
  iconUrl?: string | null
  iconColor?: string | null
  href: string
  ctaLabel: string
  /** Populated for `home` slices so Explore renders the exact same doorstep card as /roam. */
  doorstep?: DoorstepCard
}

function stripMarkdown(raw: string, maxChars = 110): string {
  const plain = raw
    .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/[*_~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const chars = [...plain]
  return chars.length > maxChars ? `${chars.slice(0, maxChars).join('')}…` : plain
}

/**
 * Collects the site-wide random discovery pool for `/explore`'s "随手翻一页":
 * 1. Roamable user homes (`home`)
 * 2. Blog posts tossed into the drift bottle (`bottle`, even if not public in plaza)
 * 3. Public blog posts (`blog`)
 * 4. Public Q&A questions (`qa`)
 */
export async function collectExploreFlipPool(viewer: User | null): Promise<ExploreFlipSlice[]> {
  const [spaces, homes, users, allPrefs, publicBlogs, qaItems, stars] = await Promise.all([
    loadSpaces(),
    listHomes(),
    loadUsers(),
    loadAllPrefs(),
    listPublicExplore({ pluginIds: ['blog'], limit: 40 }),
    listPublicExplore({ pluginIds: ['qa'], limit: 40 }),
    listStarsForFlip(viewer?.username ?? null),
  ])

  const userByName = new Map(users.map((u) => [u.username, u] as const))
  const slices: ExploreFlipSlice[] = []

  // 1. Roamable user homes
  for (const home of homes) {
    if (home.hiddenAt || home.visibility === 'self') continue
    if (viewer && home.ownerUsername === viewer.username) continue
    if (allPrefs[home.ownerUsername]?.allowRoam === false) continue
    const owner = userByName.get(home.ownerUsername)
    if (!owner) continue

    const isFriend = viewer ? await areFriends(owner.username, viewer.username) : false
    const isOpen = home.visibility === 'public'
    const canEnter = isOpen || isFriend
    const canSendAnon = Boolean(viewer) && allPrefs[owner.username]?.allowAnonLetters !== false
    const intro = home.intro.trim()
    const tags = Array.isArray(owner.tags) ? owner.tags : []
    const doorstep: DoorstepCard = {
      slug: home.slug,
      homeName: home.name || `${owner.displayName} 的家`,
      visibility: isOpen ? 'public' : 'friends',
      canEnter,
      isFriend,
      themePrimary: home.theme.primary || owner.avatarColor || '#d99b52',
      displayName: owner.displayName,
      avatarColor: owner.avatarColor,
      avatarImage: owner.avatarImage ?? null,
      intro,
      tags,
      canSendAnon,
    }
    slices.push({
      key: `home:${home.slug}`,
      kind: 'home',
      kindLabel: '路过一户人家',
      title: doorstep.homeName,
      excerpt: intro || '这户人家安静亮着灯，还没写下门口签名。',
      meta: `${owner.displayName} · ${canEnter ? '大门敞开' : '可在门口留信'}`,
      tags: tags.slice(0, 5),
      iconUrl: owner.avatarImage ?? null,
      iconColor: owner.avatarColor ?? home.theme.primary,
      href: `/h/${home.slug}`,
      ctaLabel: canEnter ? '进去看看 →' : '到家门口 →',
      doorstep,
    })
  }

  // 2. Article drift bottles (across all non-hidden communities & homes)
  const blogSpaces = spaces.filter((s) => !s.hiddenAt && (s.kind === 'community' || s.kind === 'home'))
  const blogBatches = await Promise.all(
    blogSpaces.map(async (space) => ({
      space,
      items: await loadContent(space.id, 'blog'),
    })),
  )
  const seenBottleOriginals = new Set<string>()
  const bottlePostIds = new Set<string>()
  for (const { space, items } of blogBatches) {
    for (const item of items) {
      if (item.hiddenAt || item.parentId) continue
      if (!item.driftBottle || item.driftBottle === 'none') continue
      if (viewer && item.authorUsername === viewer.username) continue
      const dedupeKey = item.originalId ?? item.id
      if (seenBottleOriginals.has(dedupeKey)) continue
      seenBottleOriginals.add(dedupeKey)
      bottlePostIds.add(item.id)

      const isAnon = item.driftBottle === 'anonymous' || item.anonymous
      const author = isAnon ? null : userByName.get(item.authorUsername)
      slices.push({
        key: `bottle:${space.id}:${item.id}`,
        kind: 'bottle',
        kindLabel: '文章漂流瓶',
        title: item.title?.trim() || '一封没有标题的来信',
        excerpt: stripMarkdown(item.body, 118) || '打开这只漂流瓶读一读吧。',
        meta: isAnon ? '佚名 · 漂流瓶来信' : `${author?.displayName ?? '读者'} · 署名漂流瓶`,
        href: `/explore/bottle/${space.id}/${item.id}`,
        ctaLabel: '读全文 →',
      })
    }
  }

  // 3. Public blog posts (skip ones already included via drift bottle)
  for (const b of publicBlogs) {
    if (bottlePostIds.has(b.id)) continue
    slices.push({
      key: `blog:${b.spaceId}:${b.id}`,
      kind: 'blog',
      kindLabel: '公开文章',
      title: b.title?.trim() || '一篇公开随笔',
      excerpt: b.excerpt || stripMarkdown(b.body, 118),
      meta: b.anonymous ? `佚名 · ${b.spaceName}` : `${b.authorName} · ${b.spaceName}`,
      href: b.href,
      ctaLabel: '读全文 →',
    })
  }

  // 4. Public Q&A questions
  for (const q of qaItems) {
    const answerText = q.answerCount && q.answerCount > 0 ? `${q.answerCount} 个回答` : '等待第一个回答'
    slices.push({
      key: `qa:${q.spaceId}:${q.id}`,
      kind: 'qa',
      kindLabel: '随机问答',
      title: q.title?.trim() || stripMarkdown(q.body, 48) || '一条公开提问',
      excerpt: stripMarkdown(q.body, 110),
      meta: `${q.anonymous ? '匿名' : q.authorName} · ${q.spaceName} · ${answerText}`,
      href: q.href,
      ctaLabel: '去看看 →',
    })
  }

  // 5. Folded stars from other users (never exposing author identity)
  for (const s of stars) {
    slices.push({
      key: `star:${s.id}`,
      kind: 'star',
      kindLabel: '一颗星星',
      title: '有人折进盒子里的星星',
      excerpt: s.body,
      meta: '来自站内某位折星星的人',
      href: '/explore/stars',
      ctaLabel: '去星星盒 →',
    })
  }

  return slices
}

/**
 * Picks one random slice from the Explore pool, balancing across non-empty kinds
 * so a large category never drowns out drift bottles, Q&A, or mounted plugins.
 */
export async function pickExploreFlipSlice(input: {
  viewer: User | null
  excludeKeys?: string[]
}): Promise<{ slice: ExploreFlipSlice | null; poolSize: number; cycled: boolean }> {
  const pool = await collectExploreFlipPool(input.viewer)
  if (pool.length === 0) {
    return { slice: null, poolSize: 0, cycled: false }
  }

  const excluded = new Set((input.excludeKeys ?? []).filter(Boolean))
  let fresh = pool.filter((item) => !excluded.has(item.key))
  let cycled = false
  if (fresh.length === 0) {
    fresh = pool
    cycled = excluded.size > 0
  }

  // Group fresh slices by kind and pick a kind first, then an item within that kind.
  const byKind = new Map<ExploreFlipKind, ExploreFlipSlice[]>()
  for (const item of fresh) {
    const bucket = byKind.get(item.kind) ?? []
    bucket.push(item)
    byKind.set(item.kind, bucket)
  }
  const kinds = [...byKind.keys()]
  const chosenKind = kinds[crypto.randomInt(kinds.length)]
  const bucket = byKind.get(chosenKind)!
  const slice = bucket[crypto.randomInt(bucket.length)]

  return { slice, poolSize: pool.length, cycled }
}
