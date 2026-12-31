import { canModerate, createContent, listContentView, loadContent, projectContent } from './content'
import { applyManualOrder, getSpaceContentOrder } from './content-order'
import { isQACategory } from './qa-categories'
import type { Content, ContentView, Membership, PluginManifest, Space, User } from './types'

/**
 * Q&A is a kernel Content plugin:
 *   - a question is a top-level item with a title;
 *   - an answer is a Content row whose `parentId` points at the question.
 *
 * Counts and visibility are derived at read time. Hiding an answer hides only that
 * answer; hiding a question makes the whole thread unreachable to non-moderators.
 */

export interface QaQuestionView extends ContentView {
  answerCount: number
  /** Newest question/answer timestamp; the list's "新" marker uses it. */
  latestActivityAt: number
}

export type QaSort = 'newest' | 'oldest' | 'answers' | 'random'

function randomRank(id: string, seed: number): number {
  let hash = seed >>> 0
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) >>> 0
  return hash
}

export async function listQaQuestions(input: {
  community: Space
  viewer: User
  membership: Membership | null
  limit?: number
  before?: number
  users?: Map<string, User>
  excludeHidden?: boolean
  query?: string
  categories?: string[]
  featuredOnly?: boolean
  sort?: QaSort
  randomSeed?: number
  /** Only these question ids (the "只看关注" filter). */
  ids?: string[]
}): Promise<QaQuestionView[]> {
  const sort = input.sort ?? 'newest'
  const manualOrder =
    sort === 'newest' && !input.before ? await getSpaceContentOrder(input.community.id, 'qa') : []
  // Sorting by answer count / random / manual order needs the whole visible set before
  // slicing; the page is still capped at 30. Newest pagination keeps the cheap kernel path.
  const needsAll =
    sort === 'answers' ||
    sort === 'random' ||
    manualOrder.length > 0 ||
    input.featuredOnly === true ||
    (input.ids !== undefined && input.ids.length > 0)
  const questions = await listContentView({
    community: input.community,
    pluginId: 'qa',
    viewer: input.viewer,
    membership: input.membership,
    limit: needsAll ? 1000 : input.limit,
    before: needsAll ? undefined : input.before,
    parentId: null,
    users: input.users,
    excludeHidden: input.excludeHidden,
    query: input.query,
    categories: input.categories,
    featuredOnly: input.featuredOnly,
    ids: input.ids,
    order: sort === 'oldest' ? 'asc' : undefined,
  })
  const moderator = canModerate(input.community, input.membership)
  const all = await loadContent(input.community.id, 'qa')
  const counts = new Map<string, number>()
  const activity = new Map<string, number>()
  for (const item of all) {
    if (item.hiddenAt && (input.excludeHidden === true || !moderator)) continue
    if (!item.parentId) {
      activity.set(item.id, Math.max(activity.get(item.id) ?? 0, item.createdAt, item.editedAt ?? 0))
      continue
    }
    counts.set(item.parentId, (counts.get(item.parentId) ?? 0) + 1)
    activity.set(item.parentId, Math.max(activity.get(item.parentId) ?? 0, item.createdAt))
  }
  let views = questions.map((question) => ({
    ...question,
    answerCount: counts.get(question.id) ?? 0,
    latestActivityAt: activity.get(question.id) ?? question.createdAt,
  }))
  if (sort === 'answers') {
    views = views.sort((a, b) => b.answerCount - a.answerCount || b.createdAt - a.createdAt)
  } else if (sort === 'random') {
    const seed = input.randomSeed ?? 1
    views = views.sort((a, b) => randomRank(a.id, seed) - randomRank(b.id, seed))
  } else if (manualOrder.length > 0) {
    views = applyManualOrder(views, manualOrder)
  }
  return needsAll ? views.slice(0, input.limit ?? 30) : views
}

/** Featured questions for the warm shelf, newest feature first. */
export async function listQaFeatured(input: {
  community: Space
  viewer: User
  membership: Membership | null
  users?: Map<string, User>
  limit?: number
}): Promise<QaQuestionView[]> {
  const questions = await listQaQuestions({
    ...input,
    featuredOnly: true,
    limit: 1000,
    // A hidden question must not resurface on the public-looking shelf, even for a moderator.
    excludeHidden: true,
  })
  return questions
    .sort((a, b) => (b.featuredAt ?? 0) - (a.featuredAt ?? 0))
    .slice(0, input.limit ?? 4)
}

export async function getQaQuestion(spaceId: string, questionId: string): Promise<Content | null> {
  return (
    (await loadContent(spaceId, 'qa')).find((item) => item.id === questionId && !item.parentId) ?? null
  )
}

export function publicQaReadable(
  community: Space,
  membership: Membership | null,
  question: Pick<Content, 'visibility' | 'anonymous'>,
): boolean {
  return (
    !membership &&
    community.kind === 'community' &&
    community.visibility === 'public' &&
    question.visibility === 'public'
  )
}

/** Public answers on a public question for non-members/guests. */
export async function listPublicQaAnswers(
  community: Space,
  questionId: string,
): Promise<ContentView[]> {
  const rows = (await loadContent(community.id, 'qa'))
    .filter(
      (item) =>
        item.parentId === questionId &&
        !item.hiddenAt &&
        item.visibility === 'public',
    )
    .sort((left, right) => left.createdAt - right.createdAt)
    .slice(0, 200)
  const answers: ContentView[] = []
  for (const item of rows) {
    answers.push(await projectContent(item, { username: '' }, community, null))
  }
  return answers
}

export async function listQaAnswers(input: {
  community: Space
  viewer: User
  membership: Membership
  questionId: string
}): Promise<ContentView[]> {
  return listContentView({
    community: input.community,
    pluginId: 'qa',
    viewer: input.viewer,
    membership: input.membership,
    parentId: input.questionId,
    order: 'asc',
    limit: 200,
  })
}

export async function createQaQuestion(input: {
  community: Space
  plugin: PluginManifest
  author: User
  title: string
  body?: string
  anonymous: boolean
  visibility: 'members' | 'public'
  category?: string
  pollOptions?: string[]
}): Promise<Content> {
  const title = input.title.trim()
  if (!title) throw new Error('empty_title')
  if (input.category !== undefined && !isQACategory(input.category)) throw new Error('invalid_category')
  const body = input.body?.trim() || title
  return createContent({
    community: input.community,
    plugin: input.plugin,
    author: input.author,
    title,
    body,
    media: [],
    anonymous: input.anonymous,
    visibility: input.visibility,
    ...(input.category ? { category: input.category } : {}),
    ...(input.pollOptions && input.pollOptions.length > 0 ? { pollOptions: input.pollOptions } : {}),
  })
}

export async function createQaAnswer(input: {
  community: Space
  plugin: PluginManifest
  author: User
  questionId: string
  body: string
  anonymous: boolean
  media?: string[]
}): Promise<Content> {
  const question = await getQaQuestion(input.community.id, input.questionId)
  if (!question || question.hiddenAt) throw new Error('question_not_found')
  return createContent({
    community: input.community,
    plugin: input.plugin,
    author: input.author,
    body: input.body,
    media: input.media ?? [],
    anonymous: input.anonymous,
    // An answer inherits the question's audience; the kernel still clamps to the
    // community ceiling and never lets anonymous content go public.
    visibility: question.visibility,
    parentId: question.id,
  })
}
