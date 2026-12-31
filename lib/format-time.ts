/**
 * Consistent Chinese short timestamps across SSR and client renders.
 * Uses Asia/Shanghai calendar boundaries so dates never fall back to verbose English
 * `toLocaleString()` output like `12/26/2026, 10:37:06 PM`.
 */

const TZ = 'Asia/Shanghai'

const PARTS_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

interface DateParts {
  year: number
  month: number
  day: number
  hour: string
  minute: string
  dayKey: number
}

function getParts(timestamp: number): DateParts {
  const parts = PARTS_FMT.formatToParts(new Date(timestamp))
  let year = 0
  let month = 0
  let day = 0
  let hour = '00'
  let minute = '00'
  for (const part of parts) {
    if (part.type === 'year') year = Number(part.value)
    else if (part.type === 'month') month = Number(part.value)
    else if (part.type === 'day') day = Number(part.value)
    else if (part.type === 'hour') hour = part.value === '24' ? '00' : part.value
    else if (part.type === 'minute') minute = part.value
  }
  const dayKey = Math.floor(Date.UTC(year, month - 1, day) / 86_400_000)
  return { year, month, day, hour, minute, dayKey }
}

/** Compact Chinese timestamp for cards, lists, and headers. */
export function formatShortTime(timestamp: number, now = Date.now()): string {
  if (!Number.isFinite(timestamp)) return ''
  const target = getParts(timestamp)
  const current = getParts(now)
  const dayDiff = current.dayKey - target.dayKey

  if (dayDiff === 0) {
    const diffMin = Math.floor((now - timestamp) / 60_000)
    if (diffMin >= 0 && diffMin < 1) return '刚刚'
    if (diffMin >= 1 && diffMin < 60) return `${diffMin} 分钟前`
    return `今天 ${target.hour}:${target.minute}`
  }
  if (dayDiff === 1) {
    return `昨天 ${target.hour}:${target.minute}`
  }
  if (target.year === current.year) {
    return `${target.month}月${target.day}日`
  }
  return `${target.year}年${target.month}月${target.day}日`
}

/** Full numeric timestamp for `<time title>` tooltips. */
export function formatFullTime(timestamp: number): string {
  if (!Number.isFinite(timestamp)) return ''
  const p = getParts(timestamp)
  const mm = String(p.month).padStart(2, '0')
  const dd = String(p.day).padStart(2, '0')
  return `${p.year}-${mm}-${dd} ${p.hour}:${p.minute}`
}
