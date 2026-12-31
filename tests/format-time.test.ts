import { describe, expect, it } from 'vitest'
import { formatFullTime, formatShortTime } from '../lib/format-time'

describe('format-time', () => {
  // 2026-12-31 09:30:00 Asia/Shanghai
  const NOW = Date.UTC(2026, 11, 31, 1, 30, 0)

  it('formats same-day timestamps cleanly in Chinese', () => {
    expect(formatShortTime(NOW - 20_000, NOW)).toBe('刚刚')
    expect(formatShortTime(NOW - 14 * 60_000, NOW)).toBe('14 分钟前')
    // 3 hours earlier same day: 06:30 Asia/Shanghai
    expect(formatShortTime(NOW - 3 * 3_600_000, NOW)).toBe('今天 06:30')
  })

  it('formats yesterday, same-year, and older dates without English locale strings', () => {
    // 2026-12-30 22:15 Asia/Shanghai
    const yesterday = Date.UTC(2026, 11, 30, 14, 15, 0)
    expect(formatShortTime(yesterday, NOW)).toBe('昨天 22:15')

    // 2026-12-26 10:37 Asia/Shanghai
    const sameYear = Date.UTC(2026, 11, 26, 2, 37, 0)
    expect(formatShortTime(sameYear, NOW)).toBe('12月26日')
    expect(formatFullTime(sameYear)).toBe('2026-12-26 10:37')

    // 2025-11-05 08:05 Asia/Shanghai
    const prevYear = Date.UTC(2025, 10, 5, 0, 5, 0)
    expect(formatShortTime(prevYear, NOW)).toBe('2025年11月5日')
    expect(formatFullTime(prevYear)).toBe('2025-11-05 08:05')
  })
})
