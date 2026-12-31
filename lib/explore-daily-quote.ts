import { p } from './paths'
import { readJson, withLock, writeJsonAtomic } from './store'

export const DAILY_QUOTE_MAX_LEN = 80
export const DAILY_QUOTE_COOLDOWN_MS = 30_000
export const DEFAULT_DAILY_QUOTE = '翻开这一页的人，今天也辛苦了。'

interface DailyQuoteRecord {
  text: string
  updatedAt: number
  /** Server-side only for anti-spam rate limiting; never exposed to clients. */
  updatedBy: string | null
  lastEditByUser?: Record<string, number>
}

export interface DailyQuoteView {
  text: string
  updatedAt: number | null
}

function defaultRecord(): DailyQuoteRecord {
  return {
    text: DEFAULT_DAILY_QUOTE,
    updatedAt: 0,
    updatedBy: null,
    lastEditByUser: {},
  }
}

export async function getDailyQuote(): Promise<DailyQuoteView> {
  const data = await readJson<DailyQuoteRecord>(p.exploreDailyQuote(), defaultRecord())
  const text = typeof data.text === 'string' && data.text.trim() ? data.text.trim() : DEFAULT_DAILY_QUOTE
  return {
    text,
    updatedAt: typeof data.updatedAt === 'number' && data.updatedAt > 0 ? data.updatedAt : null,
  }
}

export async function updateDailyQuote(input: {
  username: string
  text: string
  now?: number
}): Promise<DailyQuoteView> {
  const cleaned = input.text.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!cleaned) throw new Error('empty_quote')
  if ([...cleaned].length > DAILY_QUOTE_MAX_LEN) throw new Error('quote_too_long')

  const now = input.now ?? Date.now()
  return withLock(p.exploreDailyQuote(), async () => {
    const data = await readJson<DailyQuoteRecord>(p.exploreDailyQuote(), defaultRecord())
    const history = data.lastEditByUser ?? {}
    const lastByMe = history[input.username] ?? 0
    if (now - lastByMe < DAILY_QUOTE_COOLDOWN_MS) {
      throw new Error('rate_limited')
    }
    const nextHistory: Record<string, number> = {}
    for (const [user, ts] of Object.entries(history)) {
      if (now - ts < 60 * 60 * 1000) nextHistory[user] = ts
    }
    nextHistory[input.username] = now

    const next: DailyQuoteRecord = {
      text: cleaned,
      updatedAt: now,
      updatedBy: input.username,
      lastEditByUser: nextHistory,
    }
    await writeJsonAtomic(p.exploreDailyQuote(), next)
    return { text: next.text, updatedAt: next.updatedAt }
  })
}
