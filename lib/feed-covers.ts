// 博客流卡片的默认封面生成器。
//
// 保留按版块区分的视觉色系（学术 / 灌水 / 生活 / 站务），同时根据每篇文章的标题、
// 正文结构（代码块、多级标题长文、引用、列表、短记等）与内容哈希生成差异化封面，
// 避免同版块文章出现一排完全相同的默认图。
// 本文件零依赖（客户端组件也能引），不要 import lib/blog.ts（那边带 node:fs）。

export const BLOG_BOARD_COVERS: Record<string, string> = {
  academic: '/feed/covers/academic.svg',
  chat: '/feed/covers/chat.svg',
  life: '/feed/covers/life.svg',
  meta: '/feed/covers/meta.svg',
}

export interface BlogCoverContext {
  id?: string
  title?: string
  body?: string
  excerpt?: string
  categoryLabel?: string
}

interface CoverPalette {
  bg0: string
  bg1: string
  bg2: string
  glow: string
  ink: string
  accent: string
}

const BOARD_PALETTES: Record<string, CoverPalette[]> = {
  life: [
    { bg0: '#1d1530', bg1: '#3a2a5c', bg2: '#5b447f', glow: '#c8b4f0', ink: '#f2ecff', accent: '#d9ccf7' },
    { bg0: '#182038', bg1: '#2d3b66', bg2: '#4b5d8c', glow: '#9ec0ff', ink: '#ecf3ff', accent: '#c5d9ff' },
    { bg0: '#2d1a2c', bg1: '#55314f', bg2: '#7d4d6d', glow: '#f0b6d4', ink: '#fff0f7', accent: '#f3cde0' },
    { bg0: '#1c242f', bg1: '#324154', bg2: '#4e6378', glow: '#b6d4ee', ink: '#eef5fc', accent: '#cde2f5' },
  ],
  academic: [
    { bg0: '#08281c', bg1: '#0f4a31', bg2: '#1a6b47', glow: '#5ee0a0', ink: '#e6fff2', accent: '#a7edc8' },
    { bg0: '#0b252c', bg1: '#144450', bg2: '#1f6473', glow: '#6cd9e8', ink: '#e8fcff', accent: '#a8e8f0' },
    { bg0: '#16261d', bg1: '#294534', bg2: '#3f664f', glow: '#9de0b5', ink: '#eefbf3', accent: '#c3eed2' },
    { bg0: '#112233', bg1: '#1d3b57', bg2: '#2d577a', glow: '#84c5f4', ink: '#edf7ff', accent: '#b8dcf7' },
  ],
  chat: [
    { bg0: '#2c1a0c', bg1: '#5a3517', bg2: '#8a5426', glow: '#ffc76b', ink: '#fff4e3', accent: '#ffd9a3' },
    { bg0: '#311917', bg1: '#61302b', bg2: '#8c4940', glow: '#ffab91', ink: '#fff1ed', accent: '#ffc9b8' },
    { bg0: '#2b210e', bg1: '#54411b', bg2: '#7d622a', glow: '#f5d47a', ink: '#fff9e6', accent: '#fae4a8' },
    { bg0: '#291c22', bg1: '#503441', bg2: '#784e60', glow: '#f2b8cf', ink: '#fff0f6', accent: '#f7cfe0' },
  ],
  meta: [
    { bg0: '#181f22', bg1: '#2b3538', bg2: '#465751', glow: '#9fc4b4', ink: '#edf6f2', accent: '#cfe4da' },
    { bg0: '#171c26', bg1: '#283244', bg2: '#3f4f66', glow: '#a4bee0', ink: '#eef4fc', accent: '#c8daf0' },
    { bg0: '#1f1e24', bg1: '#373540', bg2: '#545161', glow: '#c4bedb', ink: '#f4f2fa', accent: '#dcd8eb' },
    { bg0: '#18211e', bg1: '#2b3b36', bg2: '#425951', glow: '#9dd1be', ink: '#edf8f4', accent: '#c4e6da' },
  ],
  default: [
    { bg0: '#141d2b', bg1: '#24354d', bg2: '#385173', glow: '#94bdf0', ink: '#eef5ff', accent: '#c2dbf7' },
    { bg0: '#1b1d29', bg1: '#30344a', bg2: '#4a5070', glow: '#b4bae8', ink: '#f1f2fc', accent: '#d2d6f5' },
    { bg0: '#162426', bg1: '#274044', bg2: '#3b6066', glow: '#8fd4db', ink: '#ecfafc', accent: '#bfe8ec' },
    { bg0: '#231c26', bg1: '#3e3245', bg2: '#5d4c66', glow: '#d2b4e3', ink: '#f7effc', accent: '#e3d0f0' },
  ],
}

const BOARD_GLYPHS: Record<string, string> = {
  academic: '学',
  chat: '灌',
  life: '生',
  meta: '务',
}

function hashString(input: string): number {
  let h = 2166136261
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

type ContentMotif = 'code' | 'outline' | 'quote' | 'list' | 'note' | 'waves' | 'rings' | 'arcs'

function analyzeContent(ctx: BlogCoverContext, seed: number): {
  motif: ContentMotif
  structureLabel: string
} {
  const body = (ctx.body ?? '').trim()
  const text = body || (ctx.excerpt ?? '').trim()
  const charCount = [...text].length

  if (/```/.test(body)) {
    return { motif: 'code', structureLabel: '含代码' }
  }
  const headings = body.match(/^#{1,3}\s+\S/gm)?.length ?? 0
  if (headings >= 2) {
    return { motif: 'outline', structureLabel: `${headings} 节长文` }
  }
  if (/^\s*>\s*\S/m.test(body)) {
    return { motif: 'quote', structureLabel: '摘录' }
  }
  const listItems = body.match(/^\s*(?:[-*+]|\d+\.)\s+\S/gm)?.length ?? 0
  if (listItems >= 2) {
    return { motif: 'list', structureLabel: '清单' }
  }
  if (charCount > 0 && charCount < 220) {
    return { motif: 'note', structureLabel: '短记' }
  }
  const fallbackMotifs: ContentMotif[] = ['waves', 'rings', 'arcs']
  const motif = fallbackMotifs[seed % fallbackMotifs.length]
  return { motif, structureLabel: charCount >= 800 ? '长文' : '随笔' }
}

function pickWatermarkGlyph(title: string | undefined, board: string | undefined): string {
  const clean = (title ?? '').trim()
  const match = clean.match(/[\u4e00-\u9fffA-Za-z]/)
  if (match) return match[0].toUpperCase()
  return (board && BOARD_GLYPHS[board]) || '文'
}

function splitTitleLines(raw: string | undefined): string[] {
  const clean = (raw ?? '').replace(/\s+/g, ' ').trim()
  if (!clean) return []
  const chars = [...clean]
  const lines: string[] = []
  let current = ''
  let width = 0
  for (const ch of chars) {
    const w = /[\u4e00-\u9fff\uff00-\uffef]/.test(ch) ? 2 : 1
    if (width + w > 24) {
      lines.push(current)
      if (lines.length === 2) {
        lines[1] = `${lines[1].slice(0, -1)}…`
        return lines
      }
      current = ch
      width = w
    } else {
      current += ch
      width += w
    }
  }
  if (current) lines.push(current)
  return lines.slice(0, 2)
}

function renderMotifSvg(motif: ContentMotif, p: CoverPalette, seed: number): string {
  const shiftX = (seed % 5) * 18 - 36
  const shiftY = ((seed >> 3) % 4) * 12 - 18
  switch (motif) {
    case 'code':
      return `
        <g fill="none" stroke="${p.accent}" stroke-opacity="0.32" stroke-width="2">
          <rect x="${452 + shiftX * 0.4}" y="72" width="276" height="196" rx="14" fill="${p.bg0}" fill-opacity="0.42"/>
          <circle cx="${480 + shiftX * 0.4}" cy="100" r="4.5" fill="${p.glow}" stroke="none" opacity="0.7"/>
          <circle cx="${498 + shiftX * 0.4}" cy="100" r="4.5" fill="${p.accent}" stroke="none" opacity="0.45"/>
          <circle cx="${516 + shiftX * 0.4}" cy="100" r="4.5" fill="${p.accent}" stroke="none" opacity="0.3"/>
          <path d="M${480 + shiftX * 0.4} 134h86M${480 + shiftX * 0.4} 162h148M${502 + shiftX * 0.4} 190h116M${502 + shiftX * 0.4} 218h74M${480 + shiftX * 0.4} 244h104"/>
        </g>`
    case 'outline':
      return `
        <g fill="none" stroke="${p.accent}" stroke-opacity="0.34" stroke-width="2">
          <rect x="${490 + shiftX * 0.3}" y="68" width="224" height="284" rx="12" fill="${p.bg0}" fill-opacity="0.36"/>
          <path d="M${522 + shiftX * 0.3} 116h92" stroke-width="3.5" stroke-opacity="0.58"/>
          <path d="M${522 + shiftX * 0.3} 152h156M${522 + shiftX * 0.3} 180h128M${522 + shiftX * 0.3} 222h84" stroke-opacity="0.35"/>
          <path d="M${522 + shiftX * 0.3} 254h150M${522 + shiftX * 0.3} 282h108M${522 + shiftX * 0.3} 310h132"/>
        </g>`
    case 'quote':
      return `
        <g fill="none" stroke="${p.accent}" stroke-opacity="0.38">
          <line x1="${496 + shiftX * 0.4}" y1="86" x2="${496 + shiftX * 0.4}" y2="278" stroke-width="4" stroke-linecap="round"/>
          <path d="M${524 + shiftX * 0.4} 116h184M${524 + shiftX * 0.4} 152h148M${524 + shiftX * 0.4} 188h170M${524 + shiftX * 0.4} 224h112" stroke-width="2" stroke-opacity="0.34"/>
          <circle cx="${664 + shiftX * 0.3}" cy="292" r="46" stroke-width="1.5" stroke-opacity="0.24"/>
        </g>`
    case 'list':
      return `
        <g fill="${p.accent}" fill-opacity="0.45" stroke="${p.accent}" stroke-opacity="0.36" stroke-width="2">
          <circle cx="${492 + shiftX * 0.3}" cy="112" r="5" stroke="none"/>
          <path d="M${514 + shiftX * 0.3} 112h174"/>
          <circle cx="${492 + shiftX * 0.3}" cy="158" r="5" stroke="none"/>
          <path d="M${514 + shiftX * 0.3} 158h142"/>
          <circle cx="${492 + shiftX * 0.3}" cy="204" r="5" stroke="none"/>
          <path d="M${514 + shiftX * 0.3} 204h164"/>
          <circle cx="${492 + shiftX * 0.3}" cy="250" r="5" stroke="none"/>
          <path d="M${514 + shiftX * 0.3} 250h118"/>
        </g>`
    case 'note':
      return `
        <g fill="none" stroke="${p.accent}" stroke-opacity="0.34" stroke-width="1.8">
          <path d="M64 ${316 + shiftY}h672" stroke-opacity="0.2"/>
          <circle cx="${610 + shiftX}" cy="${136 + shiftY}" r="54" stroke-opacity="0.28"/>
          <circle cx="${610 + shiftX}" cy="${136 + shiftY}" r="92" stroke-opacity="0.16"/>
          <circle cx="${548 + shiftX}" cy="${98 + shiftY}" r="4.5" fill="${p.ink}" stroke="none" opacity="0.65"/>
          <circle cx="${688 + shiftX}" cy="${178 + shiftY}" r="3.5" fill="${p.ink}" stroke="none" opacity="0.5"/>
        </g>`
    case 'rings':
      return `
        <g fill="none" stroke="${p.accent}" stroke-opacity="0.32" stroke-width="1.8">
          <circle cx="${615 + shiftX}" cy="${170 + shiftY}" r="48"/>
          <circle cx="${615 + shiftX}" cy="${170 + shiftY}" r="98" stroke-opacity="0.24"/>
          <circle cx="${615 + shiftX}" cy="${170 + shiftY}" r="148" stroke-opacity="0.15"/>
          <circle cx="${615 + shiftX}" cy="${170 + shiftY}" r="198" stroke-opacity="0.09"/>
        </g>`
    case 'arcs':
      return `
        <g fill="none" stroke="${p.accent}" stroke-opacity="0.34" stroke-width="2">
          <path d="M${410 + shiftX} 450 A 210 210 0 0 1 ${790 + shiftX} 120"/>
          <path d="M${470 + shiftX} 450 A 160 160 0 0 1 ${790 + shiftX} 186" stroke-opacity="0.24"/>
          <path d="M${530 + shiftX} 450 A 110 110 0 0 1 ${790 + shiftX} 252" stroke-opacity="0.16"/>
        </g>`
    case 'waves':
    default:
      return `
        <g fill="none" stroke="${p.accent}" stroke-opacity="0.36" stroke-width="2">
          <path d="M0 ${290 + shiftY} Q 210 ${220 + shiftY}, 420 ${282 + shiftY} T 800 ${252 + shiftY}"/>
          <path d="M0 ${334 + shiftY} Q 240 ${274 + shiftY}, 460 ${326 + shiftY} T 800 ${304 + shiftY}" stroke-opacity="0.22"/>
          <path d="M0 ${378 + shiftY} Q 200 ${334 + shiftY}, 430 ${372 + shiftY} T 800 ${354 + shiftY}" stroke-opacity="0.14"/>
        </g>`
  }
}

function buildContentAwareCoverSvg(board: string | undefined, ctx: BlogCoverContext): string {
  const seedKey = `${board ?? 'default'}|${ctx.id ?? ''}|${ctx.title ?? ''}|${(ctx.excerpt ?? ctx.body ?? '').slice(0, 64)}`
  const seed = hashString(seedKey)
  const palettes = (board && BOARD_PALETTES[board]) || BOARD_PALETTES.default
  const p = palettes[seed % palettes.length]

  const { motif, structureLabel } = analyzeContent(ctx, seed >> 4)
  const glyph = escapeXml(pickWatermarkGlyph(ctx.title, board))
  const titleLines = splitTitleLines(ctx.title)
  const tagText = [ctx.categoryLabel?.trim(), structureLabel].filter(Boolean).join(' · ')

  const x1 = seed % 2 === 0 ? '0' : '1'
  const y1 = '0'
  const x2 = seed % 2 === 0 ? '1' : '0'
  const y2 = '1'
  const glowCx = (0.16 + ((seed >> 6) % 5) * 0.14).toFixed(2)
  const glowCy = (0.18 + ((seed >> 9) % 4) * 0.12).toFixed(2)

  const patternKind = (seed >> 2) % 3
  const patternDef =
    patternKind === 0
      ? `<pattern id="pt" width="24" height="24" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1.2" fill="${p.accent}" opacity="0.2"/></pattern>`
      : patternKind === 1
        ? `<pattern id="pt" width="36" height="36" patternUnits="userSpaceOnUse"><path d="M36 0H0v36" fill="none" stroke="${p.accent}" stroke-opacity="0.1" stroke-width="1"/></pattern>`
        : `<pattern id="pt" width="28" height="28" patternUnits="userSpaceOnUse" patternTransform="rotate(35)"><line x1="0" y1="0" x2="0" y2="28" stroke="${p.accent}" stroke-opacity="0.08" stroke-width="1.6"/></pattern>`

  const titleMarkup =
    titleLines.length > 0
      ? titleLines
          .map(
            (line, i) =>
              `<text x="56" y="${258 + i * 52}" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif" font-size="36" font-weight="600" fill="${p.ink}" opacity="0.92">${escapeXml(line)}</text>`,
          )
          .join('')
      : ''

  const tagMarkup = tagText
    ? `<text x="56" y="88" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif" font-size="20" font-weight="500" letter-spacing="1.2" fill="${p.accent}" opacity="0.82">${escapeXml(tagText)}</text>
       <line x1="56" y1="108" x2="112" y2="108" stroke="${p.accent}" stroke-opacity="0.45" stroke-width="2" stroke-linecap="round"/>`
    : ''

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450" width="800" height="450">
  <defs>
    <linearGradient id="bg" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}">
      <stop offset="0" stop-color="${p.bg0}"/>
      <stop offset="0.54" stop-color="${p.bg1}"/>
      <stop offset="1" stop-color="${p.bg2}"/>
    </linearGradient>
    <radialGradient id="gl" cx="${glowCx}" cy="${glowCy}" r="0.8">
      <stop offset="0" stop-color="${p.glow}" stop-opacity="0.44"/>
      <stop offset="1" stop-color="${p.glow}" stop-opacity="0"/>
    </radialGradient>
    ${patternDef}
  </defs>
  <rect width="800" height="450" fill="url(#bg)"/>
  <rect width="800" height="450" fill="url(#pt)"/>
  <rect width="800" height="450" fill="url(#gl)"/>
  ${renderMotifSvg(motif, p, seed)}
  <text x="704" y="392" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif" font-size="236" font-weight="700" fill="${p.ink}" opacity="0.1">${glyph}</text>
  ${tagMarkup}
  ${titleMarkup}
</svg>`

  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

/**
 * 版块 → 默认封面地址。
 * - 传入文章上下文（标题/正文/分类）时，根据内容结构与文章指纹生成差异化 SVG 封面；
 * - 未传入上下文时，回退到静态版块预设封面。
 */
export function blogBoardCover(
  board: string | undefined,
  context?: BlogCoverContext,
): string | null {
  if (context && (context.id || context.title || context.body || context.excerpt)) {
    return buildContentAwareCoverSvg(board, context)
  }
  if (!board) return null
  return BLOG_BOARD_COVERS[board] ?? null
}
