import { p } from './paths'
import { readJson, withLock, writeJsonAtomic } from './store'

export interface QaPollOptionStat {
  index: number
  label: string
  count: number
  percent: number
}

export interface QaPollState {
  options: QaPollOptionStat[]
  totalVotes: number
  myChoice: number | null
}

interface QaPollsFile {
  polls: Record<string, { votes: Record<string, number> }>
}

function emptyFile(): QaPollsFile {
  return { polls: {} }
}

function computeState(
  options: string[],
  votes: Record<string, number>,
  viewerUsername: string | null,
): QaPollState {
  const counts = options.map(() => 0)
  let totalVotes = 0
  for (const choice of Object.values(votes)) {
    if (typeof choice === 'number' && choice >= 0 && choice < options.length) {
      counts[choice] += 1
      totalVotes += 1
    }
  }
  const rawMine = viewerUsername ? votes[viewerUsername] : undefined
  const myChoice =
    typeof rawMine === 'number' && rawMine >= 0 && rawMine < options.length ? rawMine : null

  return {
    options: options.map((label, index) => ({
      index,
      label,
      count: counts[index],
      percent: totalVotes > 0 ? Math.round((counts[index] / totalVotes) * 100) : 0,
    })),
    totalVotes,
    myChoice,
  }
}

export async function getQaPollState(input: {
  spaceId: string
  questionId: string
  options: string[]
  viewerUsername: string | null
}): Promise<QaPollState> {
  const data = await readJson<QaPollsFile>(p.spaceQaPolls(input.spaceId), emptyFile())
  const votes = data.polls?.[input.questionId]?.votes ?? {}
  return computeState(input.options, votes, input.viewerUsername)
}

export async function voteQaPoll(input: {
  spaceId: string
  questionId: string
  options: string[]
  username: string
  optionIndex: number
}): Promise<QaPollState> {
  const idx = Math.floor(input.optionIndex)
  if (!Number.isFinite(idx) || idx < 0 || idx >= input.options.length) {
    throw new Error('invalid_option')
  }
  const file = p.spaceQaPolls(input.spaceId)
  return withLock(file, async () => {
    const data = await readJson<QaPollsFile>(file, emptyFile())
    const polls = { ...(data.polls ?? {}) }
    const existing = polls[input.questionId]?.votes ?? {}
    const nextVotes = { ...existing, [input.username]: idx }
    polls[input.questionId] = { votes: nextVotes }
    await writeJsonAtomic(file, { polls })
    return computeState(input.options, nextVotes, input.username)
  })
}
