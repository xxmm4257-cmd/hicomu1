/**
 * A deliberately small Markdown renderer for blog bodies.
 *
 * The one non-negotiable rule is that user text never becomes raw HTML: every character
 * outside the generated tags goes through `escapeHtml`, and links/images only survive if
 * their URL scheme is on the allowlist. There is no raw-HTML passthrough, no HTML entity
 * decoding, and no third-party parser — the HC lesson was that "render Markdown" without
 * this discipline is a stored-XSS primitive.
 *
 * Supported: headings, paragraphs, blockquotes, ordered/unordered lists, fenced code,
 * horizontal rules, bold, italic, inline code, links, images.
 */

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function escapeAttr(text: string): string {
  return escapeHtml(text).replace(/"/g, '&quot;')
}

/**
 * Only explicit http(s), mail links, and same-site paths. Anything else (`javascript:`,
 * `data:`, protocol-relative URLs) is rejected; callers fall back to plain text.
 */
function safeUrl(raw: string, allowMail: boolean): string | null {
  const url = raw.trim()
  if (!url) return null
  if (url.startsWith('/') || url.startsWith('#')) return escapeAttr(url)
  if (/^https?:\/\//i.test(url)) return escapeAttr(url)
  if (allowMail && /^mailto:/i.test(url)) return escapeAttr(url)
  return null
}

function renderInline(text: string): string {
  let out = ''
  let i = 0
  while (i < text.length) {
    const ch = text[i]

    if (ch === '`') {
      const end = text.indexOf('`', i + 1)
      if (end !== -1) {
        out += `<code>${escapeHtml(text.slice(i + 1, end))}</code>`
        i = end + 1
        continue
      }
    }

    if (ch === '!' && text[i + 1] === '[') {
      const labelEnd = text.indexOf('](', i + 2)
      if (labelEnd !== -1) {
        const urlEnd = text.indexOf(')', labelEnd + 2)
        if (urlEnd !== -1) {
          const alt = text.slice(i + 2, labelEnd)
          const url = safeUrl(text.slice(labelEnd + 2, urlEnd), false)
          if (url) out += `<img src="${url}" alt="${escapeAttr(alt)}" data-hc-lightbox loading="lazy">`
          else out += escapeHtml(alt)
          i = urlEnd + 1
          continue
        }
      }
    }

    if (ch === '[') {
      const labelEnd = text.indexOf('](', i + 1)
      if (labelEnd !== -1) {
        const urlEnd = text.indexOf(')', labelEnd + 2)
        if (urlEnd !== -1) {
          const label = text.slice(i + 1, labelEnd)
          const url = safeUrl(text.slice(labelEnd + 2, urlEnd), true)
          out += url ? `<a href="${url}" rel="noopener noreferrer">${renderInline(label)}</a>` : renderInline(label)
          i = urlEnd + 1
          continue
        }
      }
    }

    if (ch === '*' && text[i + 1] === '*') {
      const end = text.indexOf('**', i + 2)
      if (end !== -1) {
        out += `<strong>${renderInline(text.slice(i + 2, end))}</strong>`
        i = end + 2
        continue
      }
    }

    if (ch === '*' || ch === '_') {
      const end = text.indexOf(ch, i + 1)
      if (end !== -1) {
        out += `<em>${renderInline(text.slice(i + 1, end))}</em>`
        i = end + 1
        continue
      }
    }

    out += escapeHtml(ch)
    i++
  }
  return out
}

function paragraph(lines: string[]): string {
  return `<p>${lines.map(renderInline).join('<br>')}</p>`
}

const HEADING_RE = /^(#{1,6})\s+(.*)$/
const UL_RE = /^[-*+]\s+/
const OL_RE = /^\d+\.\s+/
const FENCE_RE = /^```/

/**
 * Stable anchor id for a heading, shared with the reading outline so its jump target
 * matches the rendered HTML exactly. Plain text is enough: renderInline may add tags to
 * the visible label, but the id comes from the raw heading text.
 */
export function headingAnchorId(text: string, index: number): string {
  const normalized = text
    .trim()
    .toLowerCase()
    .replace(/[`*_[\]()]/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  return `h-${normalized || 'section'}-${index}`
}

/** Table of contents from the same headings the renderer emits. */
export function markdownOutline(source: string): { id: string; level: number; text: string }[] {
  const out: { id: string; level: number; text: string }[] = []
  let index = 0
  for (const line of source.replace(/\r\n?/g, '\n').split('\n')) {
    const match = HEADING_RE.exec(line)
    if (!match) continue
    const text = match[2].replace(/[`*_]/g, '').trim()
    if (text) out.push({ id: headingAnchorId(match[2], index), level: match[1].length, text })
    index++
  }
  return out
}

export interface MarkdownLine {
  html: string
  annotatable: boolean
  /** True when this line begins a new paragraph/block (controls paragraph spacing). */
  blockStart?: boolean
}

/**
 * Render one blog body into line-level safe HTML entries so readers can attach
 * book-style margin annotations to any individual line of prose, quote, heading,
 * or list item (while keeping fenced code blocks and horizontal rules intact).
 */
export function renderMarkdownLines(source: string): MarkdownLine[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  const out: MarkdownLine[] = []
  let i = 0
  let headingIndex = 0

  while (i < lines.length) {
    const line = lines[i]

    if (!line.trim()) {
      i++
      continue
    }

    if (FENCE_RE.test(line)) {
      const code: string[] = []
      i++
      while (i < lines.length && !FENCE_RE.test(lines[i])) {
        code.push(lines[i])
        i++
      }
      if (i < lines.length) i++
      out.push({
        html: `<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`,
        annotatable: false,
        blockStart: true,
      })
      continue
    }

    const heading = HEADING_RE.exec(line)
    if (heading) {
      const level = heading[1].length
      const id = headingAnchorId(heading[2], headingIndex++)
      out.push({
        html: `<h${level} id="${id}">${renderInline(heading[2].trim())}</h${level}>`,
        annotatable: true,
        blockStart: true,
      })
      i++
      continue
    }

    if (/^-{3,}\s*$/.test(line)) {
      out.push({ html: '<hr>', annotatable: false, blockStart: true })
      i++
      continue
    }

    if (/^>\s?/.test(line)) {
      let first = true
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        const text = lines[i].replace(/^>\s?/, '')
        if (text.trim()) {
          out.push({
            html: `<blockquote><p>${renderInline(text)}</p></blockquote>`,
            annotatable: true,
            blockStart: first,
          })
          first = false
        }
        i++
      }
      continue
    }

    if (UL_RE.test(line) || OL_RE.test(line)) {
      const ordered = OL_RE.test(line)
      const re = ordered ? OL_RE : UL_RE
      let idx = 1
      let first = true
      while (i < lines.length && re.test(lines[i])) {
        const content = lines[i].replace(re, '')
        const listHtml = ordered
          ? `<ol start="${idx}"><li>${renderInline(content)}</li></ol>`
          : `<ul><li>${renderInline(content)}</li></ul>`
        out.push({ html: listHtml, annotatable: true, blockStart: first })
        idx++
        first = false
        i++
      }
      continue
    }

    let first = true
    while (i < lines.length) {
      const current = lines[i]
      if (
        !current.trim() ||
        HEADING_RE.test(current) ||
        FENCE_RE.test(current) ||
        /^>\s?/.test(current) ||
        UL_RE.test(current) ||
        OL_RE.test(current) ||
        /^-{3,}\s*$/.test(current)
      ) {
        break
      }
      const isStandaloneImg = /^!\[[^\]]*\]\([^)\s]+\)\s*$/.test(current.trim())
      out.push({
        html: `<p>${renderInline(current)}</p>`,
        annotatable: !isStandaloneImg,
        blockStart: first,
      })
      first = false
      i++
    }
  }

  return out
}

/** Render one blog body into an array of safe block-level HTML strings. */
export function renderMarkdownBlocks(source: string): string[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  let i = 0
  /** Counts rendered headings in document order so ids match `markdownOutline`. */
  let headingIndex = 0

  while (i < lines.length) {
    const line = lines[i]

    if (!line.trim()) {
      i++
      continue
    }

    if (FENCE_RE.test(line)) {
      const code: string[] = []
      i++
      while (i < lines.length && !FENCE_RE.test(lines[i])) {
        code.push(lines[i])
        i++
      }
      if (i < lines.length) i++ // closing fence
      out.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`)
      continue
    }

    const heading = HEADING_RE.exec(line)
    if (heading) {
      const level = heading[1].length
      const id = headingAnchorId(heading[2], headingIndex++)
      out.push(`<h${level} id="${id}">${renderInline(heading[2].trim())}</h${level}>`)
      i++
      continue
    }

    if (/^-{3,}\s*$/.test(line)) {
      out.push('<hr>')
      i++
      continue
    }

    if (/^>\s?/.test(line)) {
      const quote: string[] = []
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        quote.push(lines[i].replace(/^>\s?/, ''))
        i++
      }
      out.push(`<blockquote>${paragraph(quote)}</blockquote>`)
      continue
    }

    if (UL_RE.test(line) || OL_RE.test(line)) {
      const ordered = OL_RE.test(line)
      const re = ordered ? OL_RE : UL_RE
      const items: string[] = []
      while (i < lines.length && re.test(lines[i])) {
        items.push(lines[i].replace(re, ''))
        i++
      }
      const tag = ordered ? 'ol' : 'ul'
      out.push(`<${tag}>${items.map((item) => `<li>${renderInline(item)}</li>`).join('')}</${tag}>`)
      continue
    }

    const para: string[] = []
    while (i < lines.length) {
      const current = lines[i]
      if (
        !current.trim() ||
        HEADING_RE.test(current) ||
        FENCE_RE.test(current) ||
        /^>\s?/.test(current) ||
        UL_RE.test(current) ||
        OL_RE.test(current) ||
        /^-{3,}\s*$/.test(current)
      ) {
        break
      }
      para.push(current)
      i++
    }
    out.push(paragraph(para))
  }

  return out
}

/** Render one blog body to a safe HTML string. */
export function renderMarkdown(source: string): string {
  return renderMarkdownBlocks(source).join('\n')
}
