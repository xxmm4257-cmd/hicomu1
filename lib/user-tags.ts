export const USER_TAGS_MAX = 8
export const USER_TAG_MAX_LEN = 16

/**
 * Normalize a single custom personal tag:
 * - trims outer whitespace and strips leading `#` / `＃`
 * - removes control characters and collapses internal whitespace
 * - caps length in Unicode code points so CJK tags count cleanly by character
 */
export function normalizeUserTag(raw: string): string {
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .replace(/^[#＃]+/, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return ''
  return [...cleaned].slice(0, USER_TAG_MAX_LEN).join('')
}

/**
 * Validate and sanitize an incoming `tags` array.
 * Throws `invalid_tags` when the payload is not an array of strings.
 */
export function sanitizeUserTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) throw new Error('invalid_tags')
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') throw new Error('invalid_tags')
    const tag = normalizeUserTag(item)
    if (!tag) continue
    const key = tag.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(tag)
    if (out.length >= USER_TAGS_MAX) break
  }
  return out
}
