import crypto from 'node:crypto'
import { p } from './paths'
import { readJson, withLock, writeJsonAtomic } from './store'
import { loadUsers } from './users'
import { normalizeHandFont, type HandFontKey } from './explore-guestbook'

export const BLOG_ANNOTATION_MAX_LEN = 50
export const BLOG_ANNOTATION_QUOTE_MAX = 120
export const BLOG_ANNOTATION_CONTEXT_MAX = 24
export const BLOG_ANNOTATION_MAX_PER_POST = 200
const SPACE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const POST_ID_RE = /^[a-z0-9-]{4,64}$/i

interface BlogAnnotationRecord {
  id: string
  paragraphIndex: number
  /** Selected text snippet (optional; falls back to paragraph anchor if absent or edited away). */
  quote?: string
  quotePrefix?: string
  quoteSuffix?: string
  /** Character offset of `quote` inside the paragraph's plain text (disambiguates repeated words/lines). */
  quoteOffset?: number
  body: string
  anonymous: boolean
  font: HandFontKey
  /** Server-side only; NEVER leaked when `anonymous === true`. */
  authorUsername: string
  createdAt: number
}

interface BlogAnnotationFile {
  items: BlogAnnotationRecord[]
}

export interface BlogAnnotationView {
  id: string
  paragraphIndex: number
  quote?: string
  quotePrefix?: string
  quoteSuffix?: string
  quoteOffset?: number
  body: string
  anonymous: boolean
  font: HandFontKey
  authorLabel: string
  mine: boolean
  canErase: boolean
  createdAt: number
}

function assertIds(spaceId: string, postId: string): string {
  if (!SPACE_ID_RE.test(spaceId) || !POST_ID_RE.test(postId)) {
    throw new Error('invalid_id')
  }
  return p.spaceBlogAnnotations(spaceId, postId)
}

function project(
  record: BlogAnnotationRecord,
  userNames: Map<string, string>,
  postAuthorUsername: string,
  viewerUsername: string | null,
  canModerate: boolean,
): BlogAnnotationView {
  const mine = Boolean(viewerUsername && record.authorUsername === viewerUsername)
  const isPostAuthor = Boolean(viewerUsername && viewerUsername === postAuthorUsername)
  return {
    id: record.id,
    paragraphIndex: record.paragraphIndex,
    ...(record.quote ? { quote: record.quote } : {}),
    ...(record.quotePrefix ? { quotePrefix: record.quotePrefix } : {}),
    ...(record.quoteSuffix ? { quoteSuffix: record.quoteSuffix } : {}),
    ...(typeof record.quoteOffset === 'number' ? { quoteOffset: record.quoteOffset } : {}),
    body: record.body,
    anonymous: record.anonymous,
    font: record.font,
    authorLabel: record.anonymous
      ? mine
        ? '佚名（我）'
        : '佚名'
      : (userNames.get(record.authorUsername) ?? '读者'),
    mine,
    canErase: Boolean(mine || isPostAuthor || canModerate),
    createdAt: record.createdAt,
  }
}

export async function listBlogAnnotations(input: {
  spaceId: string
  postId: string
  postAuthorUsername: string
  viewerUsername: string | null
  canModerate: boolean
}): Promise<BlogAnnotationView[]> {
  const file = assertIds(input.spaceId, input.postId)
  const [data, users] = await Promise.all([
    readJson<BlogAnnotationFile>(file, { items: [] }),
    loadUsers(),
  ])
  const userNames = new Map(users.map((u) => [u.username, u.displayName] as const))
  return [...(data.items ?? [])]
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((record) =>
      project(record, userNames, input.postAuthorUsername, input.viewerUsername, input.canModerate),
    )
}

export async function addBlogAnnotation(input: {
  spaceId: string
  postId: string
  paragraphIndex: number
  quote?: string
  quotePrefix?: string
  quoteSuffix?: string
  quoteOffset?: number
  body: string
  anonymous: boolean
  font?: unknown
  authorUsername: string
  authorDisplayName: string
  postAuthorUsername: string
  canModerate: boolean
  now?: number
}): Promise<BlogAnnotationView> {
  const file = assertIds(input.spaceId, input.postId)
  const cleaned = input.body.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!cleaned) throw new Error('empty_body')
  if ([...cleaned].length > BLOG_ANNOTATION_MAX_LEN) throw new Error('body_too_long')
  const paraIdx = Math.floor(input.paragraphIndex)
  if (!Number.isFinite(paraIdx) || paraIdx < 0 || paraIdx > 999) {
    throw new Error('invalid_paragraph')
  }

  const normQuote =
    typeof input.quote === 'string'
      ? [...input.quote.replace(/[\r\n\t]+/g, ' ').trim()]
          .slice(0, BLOG_ANNOTATION_QUOTE_MAX)
          .join('')
      : ''
  const normPrefix =
    normQuote && typeof input.quotePrefix === 'string'
      ? [...input.quotePrefix.replace(/[\r\n\t]+/g, ' ')]
          .slice(-BLOG_ANNOTATION_CONTEXT_MAX)
          .join('')
      : ''
  const normSuffix =
    normQuote && typeof input.quoteSuffix === 'string'
      ? [...input.quoteSuffix.replace(/[\r\n\t]+/g, ' ')]
          .slice(0, BLOG_ANNOTATION_CONTEXT_MAX)
          .join('')
      : ''
  const normOffset =
    normQuote &&
    typeof input.quoteOffset === 'number' &&
    Number.isFinite(input.quoteOffset) &&
    input.quoteOffset >= 0
      ? Math.floor(input.quoteOffset)
      : undefined

  const now = input.now ?? Date.now()
  const record: BlogAnnotationRecord = {
    id: crypto.randomBytes(8).toString('hex'),
    paragraphIndex: paraIdx,
    ...(normQuote ? { quote: normQuote } : {}),
    ...(normPrefix ? { quotePrefix: normPrefix } : {}),
    ...(normSuffix ? { quoteSuffix: normSuffix } : {}),
    ...(typeof normOffset === 'number' ? { quoteOffset: normOffset } : {}),
    body: cleaned,
    anonymous: Boolean(input.anonymous),
    font: normalizeHandFont(input.font),
    authorUsername: input.authorUsername,
    createdAt: now,
  }

  await withLock(file, async () => {
    const data = await readJson<BlogAnnotationFile>(file, { items: [] })
    const items = [...(data.items ?? []), record]
    const trimmed =
      items.length > BLOG_ANNOTATION_MAX_PER_POST
        ? items.slice(items.length - BLOG_ANNOTATION_MAX_PER_POST)
        : items
    await writeJsonAtomic(file, { items: trimmed })
  })

  const userNames = new Map([[input.authorUsername, input.authorDisplayName]])
  return project(
    record,
    userNames,
    input.postAuthorUsername,
    input.authorUsername,
    input.canModerate,
  )
}

export async function eraseBlogAnnotation(input: {
  spaceId: string
  postId: string
  annotationId: string
  postAuthorUsername: string
  actorUsername: string
  canModerate: boolean
}): Promise<{ ok: true }> {
  const file = assertIds(input.spaceId, input.postId)
  return withLock(file, async () => {
    const data = await readJson<BlogAnnotationFile>(file, { items: [] })
    const found = (data.items ?? []).find((item) => item.id === input.annotationId)
    if (!found) throw new Error('not_found')
    const allowed =
      found.authorUsername === input.actorUsername ||
      input.postAuthorUsername === input.actorUsername ||
      input.canModerate
    if (!allowed) throw new Error('forbidden')
    await writeJsonAtomic(file, {
      items: data.items.filter((item) => item.id !== input.annotationId),
    })
    return { ok: true as const }
  })
}
