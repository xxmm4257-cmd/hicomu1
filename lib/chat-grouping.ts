/** How long a run of messages from the same person can stay visually grouped. */
export const CHAT_GROUP_GAP_MS = 5 * 60 * 1000

function sameDay(a: number, b: number): boolean {
  const left = new Date(a)
  const right = new Date(b)
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  )
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

/**
 * Whether a centered time divider should appear before `current`.
 * Shown for the first message, across calendar-day boundaries, or after a >5m gap.
 */
export function shouldShowTimeDivider(
  previous: { ts: number } | undefined,
  current: { ts: number },
): boolean {
  if (!previous) return true
  if (!sameDay(previous.ts, current.ts)) return true
  return current.ts - previous.ts > CHAT_GROUP_GAP_MS
}

/** Format `HH:mm` in local time for per-message timestamps. */
export function formatMessageTime(ts: number): string {
  const date = new Date(ts)
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

/** Format a conversation time divider relative to `now` (HH:mm, 昨天 HH:mm, M月D日 HH:mm). */
export function formatChatDividerTime(ts: number, now = Date.now()): string {
  const date = new Date(ts)
  const nowDate = new Date(now)
  const hhmm = formatMessageTime(ts)
  if (sameDay(ts, now)) return hhmm
  const yesterday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() - 1).getTime()
  if (sameDay(ts, yesterday)) return `昨天 ${hhmm}`
  if (date.getFullYear() === nowDate.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日 ${hhmm}`
  }
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${hhmm}`
}

/**
 * A message is "grouped" when it directly follows another from the same sender, on the
 * same day, within five minutes. The UI then hides the repeated avatar and nickname
 * (HC's conversation style) while keeping the avatar column's width.
 */
export function isGroupedMessage(
  previous: { from: string; ts: number; legacyFrom?: string } | undefined,
  current: { from: string; ts: number; legacyFrom?: string },
): boolean {
  if (!previous) return false
  return (
    // Imported messages share the archive account; group by the legacy display name.
    (previous.legacyFrom ?? previous.from) === (current.legacyFrom ?? current.from) &&
    sameDay(previous.ts, current.ts) &&
    current.ts - previous.ts <= CHAT_GROUP_GAP_MS
  )
}

/**
 * True when `current` is grouped with `previous` and falls in the exact same minute.
 * Used to hide repeated `HH:mm` labels at rest and reveal them smoothly on row hover.
 */
export function isSameMinuteGrouped(
  previous: { from: string; ts: number; legacyFrom?: string } | undefined,
  current: { from: string; ts: number; legacyFrom?: string },
): boolean {
  if (!previous) return false
  return (
    isGroupedMessage(previous, current) &&
    Math.floor(previous.ts / 60_000) === Math.floor(current.ts / 60_000)
  )
}
