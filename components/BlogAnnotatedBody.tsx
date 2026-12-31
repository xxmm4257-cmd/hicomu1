'use client'

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react'
import type { BlogAnnotationView } from '@/lib/blog-annotations'

const MAX_NOTE_LEN = 50
const COLLISION_GAP = 12

function PencilIcon({ size = 13 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  )
}

interface AnnotationGroup {
  key: string
  paragraphIndex: number
  quote?: string
  quotePrefix?: string
  quoteSuffix?: string
  quoteOffset?: number
  notes: BlogAnnotationView[]
}

interface SelectionBubble {
  paragraphIndex: number
  quote: string
  quotePrefix: string
  quoteSuffix: string
  quoteOffset: number
  top: number
  left: number
  idealTop: number
}

interface DraftTarget {
  paragraphIndex: number
  quote?: string
  quotePrefix?: string
  quoteSuffix?: string
  quoteOffset?: number
  idealTop: number
}

function groupKeyOf(paragraphIndex: number, quote?: string, quoteOffset?: number): string {
  if (!quote) return `p:${paragraphIndex}`
  return typeof quoteOffset === 'number'
    ? `g:${paragraphIndex}:${quoteOffset}:${quote}`
    : `g:${paragraphIndex}:${quote}`
}

function escapeAttr(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/**
 * Safely wraps quoted phrases inside pre-sanitized HTML without touching tags or attributes.
 * Uses exact `quoteOffset` first, then context `(prefix + quote + suffix)` / nearest occurrence.
 * Applies all non-overlapping highlights per text segment right-to-left so multiple marks in
 * the same paragraph never corrupt one another.
 */
function highlightBlockHtml(
  html: string,
  targets: Array<{
    key: string
    quote: string
    quotePrefix?: string
    quoteSuffix?: string
    quoteOffset?: number
    isDraft?: boolean
  }>,
  hoveredKey: string | null,
  expandedKey: string | null,
): string {
  if (targets.length === 0) return html

  // Split into alternating [text, tag, text, tag, ...] segments.
  const parts = html.split(/(<[^>]+>)/g)
  const textEntries: Array<{ partIndex: number; text: string; start: number }> = []
  let cursor = 0
  for (let i = 0; i < parts.length; i += 2) {
    const text = parts[i]
    if (!text) continue
    textEntries.push({ partIndex: i, text, start: cursor })
    cursor += text.length
  }
  const fullText = textEntries.map((e) => e.text).join('')
  if (!fullText) return html

  const spansByPart = new Map<
    number,
    Array<{ relStart: number; relEnd: number; cls: string; keyAttr: string }>
  >()

  for (const target of targets) {
    if (!target.quote) continue

    let matchStart = -1
    if (
      typeof target.quoteOffset === 'number' &&
      target.quoteOffset >= 0 &&
      fullText.slice(target.quoteOffset, target.quoteOffset + target.quote.length) === target.quote
    ) {
      matchStart = target.quoteOffset
    }

    if (matchStart === -1) {
      const occurrences: number[] = []
      let from = 0
      while (from <= fullText.length - target.quote.length) {
        const idx = fullText.indexOf(target.quote, from)
        if (idx === -1) break
        occurrences.push(idx)
        from = idx + Math.max(1, target.quote.length)
      }
      if (occurrences.length === 0) continue

      const contextMatches =
        target.quotePrefix || target.quoteSuffix
          ? occurrences.filter((idx) => {
              const prefixOk =
                !target.quotePrefix ||
                fullText.slice(Math.max(0, idx - target.quotePrefix.length), idx) ===
                  target.quotePrefix
              const suffixOk =
                !target.quoteSuffix ||
                fullText.slice(
                  idx + target.quote.length,
                  idx + target.quote.length + target.quoteSuffix.length,
                ) === target.quoteSuffix
              return prefixOk && suffixOk
            })
          : []

      const pool = contextMatches.length > 0 ? contextMatches : occurrences
      if (typeof target.quoteOffset === 'number') {
        matchStart = pool.reduce((best, cur) =>
          Math.abs(cur - target.quoteOffset!) < Math.abs(best - target.quoteOffset!) ? cur : best,
        )
      } else {
        matchStart = pool[0]
      }
    }

    if (matchStart === -1) continue

    const matchEnd = matchStart + target.quote.length
    const isActive = hoveredKey === target.key || expandedKey === target.key
    const cls = [
      'hc-marg-mark',
      target.isDraft ? 'is-draft' : '',
      isActive ? 'is-active' : '',
    ]
      .filter(Boolean)
      .join(' ')
    const keyAttr = escapeAttr(target.key)

    // Only highlight when the match sits cleanly inside a single text segment (avoids splitting open tags).
    for (const entry of textEntries) {
      const segEnd = entry.start + entry.text.length
      if (matchStart >= entry.start && matchEnd <= segEnd) {
        const relStart = matchStart - entry.start
        const relEnd = matchEnd - entry.start
        const list = spansByPart.get(entry.partIndex) ?? []
        const overlaps = list.some((s) => !(relEnd <= s.relStart || relStart >= s.relEnd))
        if (!overlaps) {
          list.push({ relStart, relEnd, cls, keyAttr })
          spansByPart.set(entry.partIndex, list)
        }
        break
      }
    }
  }

  for (const [partIndex, spans] of spansByPart) {
    spans.sort((a, b) => b.relStart - a.relStart)
    let text = parts[partIndex]
    for (const span of spans) {
      text =
        `${text.slice(0, span.relStart)}` +
        `<mark class="${span.cls}" data-marg-key="${span.keyAttr}">` +
        `${text.slice(span.relStart, span.relEnd)}</mark>` +
        `${text.slice(span.relEnd)}`
    }
    parts[partIndex] = text
  }

  return parts.join('')
}

/**
 * Google-Docs-inspired blog margin annotations:
 * - Desktop: pure unbroken left prose + independent right annotation rail (`position: absolute`
 *   with collision avoidance `actualTop = Math.max(idealTop, prevBottom + 12)`). Select any
 *   text in the article to summon a minimal "批注" pill above the selection.
 * - Stacked notes: multiple notes on the same quote/paragraph collapse to the latest note
 *   plus a subtle `+N` badge; clicking floats an elevated card without shifting lower notes.
 * - Mobile: paragraph-level tap trigger opens a clean bottom sheet (never fights native copy).
 */
export function BlogAnnotatedBody({
  blocks,
  spaceId,
  postId,
  initialAnnotations,
  signedIn,
}: {
  blocks: string[]
  spaceId: string
  postId: string
  initialAnnotations: BlogAnnotationView[]
  signedIn: boolean
}) {
  const [annotations, setAnnotations] = useState<BlogAnnotationView[]>(initialAnnotations)
  const [isDesktop, setIsDesktop] = useState(true)
  const [bubble, setBubble] = useState<SelectionBubble | null>(null)
  const [draftTarget, setDraftTarget] = useState<DraftTarget | null>(null)
  const [expandedKey, setExpandedKey] = useState<string | null>(null)
  const [hoveredKey, setHoveredKey] = useState<string | null>(null)
  const [mobileParaIdx, setMobileParaIdx] = useState<number | null>(null)

  const [draft, setDraft] = useState('')
  const [anonymous, setAnonymous] = useState(false)
  const [busy, setBusy] = useState(false)
  const [erasingId, setErasingId] = useState<string | null>(null)
  const [error, setError] = useState('')

  const [positions, setPositions] = useState<Record<string, number>>({})
  const [railMinHeight, setRailMinHeight] = useState(0)

  const layoutRef = useRef<HTMLDivElement | null>(null)
  const proseRef = useRef<HTMLDivElement | null>(null)
  const railRef = useRef<HTMLElement | null>(null)
  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map())

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 900px) and (hover: hover)')
    const sync = () => setIsDesktop(mq.matches)
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])

  // Group annotations by `(paragraphIndex, quoteOffset, quote)`.
  const groups = useMemo<AnnotationGroup[]>(() => {
    const map = new Map<string, AnnotationGroup>()
    for (const note of annotations) {
      const key = groupKeyOf(note.paragraphIndex, note.quote, note.quoteOffset)
      const existing = map.get(key)
      if (existing) {
        existing.notes.push(note)
      } else {
        map.set(key, {
          key,
          paragraphIndex: note.paragraphIndex,
          quote: note.quote,
          quotePrefix: note.quotePrefix,
          quoteSuffix: note.quoteSuffix,
          quoteOffset: note.quoteOffset,
          notes: [note],
        })
      }
    }
    return [...map.values()]
  }, [annotations])

  // Paragraph -> notes lookup for mobile bottom sheet & fallback indicator.
  const notesByParagraph = useMemo(() => {
    const map = new Map<number, BlogAnnotationView[]>()
    for (const note of annotations) {
      const list = map.get(note.paragraphIndex) ?? []
      list.push(note)
      map.set(note.paragraphIndex, list)
    }
    return map
  }, [annotations])

  // Compute non-overlapping top positions in the independent right rail.
  const recomputePositions = useCallback(() => {
    const layoutEl = layoutRef.current
    const proseEl = proseRef.current
    if (!layoutEl || !proseEl || !isDesktop) return

    const layoutTop = layoutEl.getBoundingClientRect().top
    const measured: Array<{ key: string; idealTop: number; order: number; height: number }> = []

    groups.forEach((group, idx) => {
      const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(group.key) : group.key
      const markEl = proseEl.querySelector<HTMLElement>(`[data-marg-key="${escaped}"]`)
      const paraEl = proseEl.querySelector<HTMLElement>(`[data-para-idx="${group.paragraphIndex}"]`)
      const anchor = markEl ?? paraEl
      const idealTop = anchor ? Math.max(0, anchor.getBoundingClientRect().top - layoutTop) : 0
      const cardEl = cardRefs.current.get(group.key)
      const height = cardEl ? cardEl.offsetHeight : 54
      measured.push({ key: group.key, idealTop, order: idx, height })
    })

    measured.sort((a, b) => a.idealTop - b.idealTop || a.order - b.order)

    const nextPositions: Record<string, number> = {}
    let prevBottom = -COLLISION_GAP
    for (const item of measured) {
      const actualTop = Math.max(item.idealTop, prevBottom + COLLISION_GAP)
      nextPositions[item.key] = Math.round(actualTop)
      prevBottom = actualTop + item.height
    }

    setPositions((prev) => {
      const prevKeys = Object.keys(prev)
      const nextKeys = Object.keys(nextPositions)
      if (
        prevKeys.length === nextKeys.length &&
        nextKeys.every((k) => prev[k] === nextPositions[k])
      ) {
        return prev
      }
      return nextPositions
    })
    const draftBottom = draftTarget ? draftTarget.idealTop + 130 : 0
    setRailMinHeight(Math.max(0, Math.round(Math.max(prevBottom + 24, draftBottom))))
  }, [groups, isDesktop, draftTarget])

  useLayoutEffect(() => {
    recomputePositions()
  }, [recomputePositions, blocks])

  useEffect(() => {
    if (!isDesktop) return
    const layoutEl = layoutRef.current
    if (!layoutEl || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => recomputePositions())
    observer.observe(layoutEl)
    if (proseRef.current) observer.observe(proseRef.current)
    window.addEventListener('resize', recomputePositions)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', recomputePositions)
    }
  }, [isDesktop, recomputePositions])

  // Close expanded card / draft composer / selection bubble on outside click or Escape.
  useEffect(() => {
    function onPointerDown(event: PointerEvent) {
      const target = event.target as HTMLElement | null
      if (!target) return
      if (target.closest('.hc-marg-bubble')) return
      if (!target.closest('.hc-marg-card-expanded') && !target.closest('.hc-marg-mark')) {
        setExpandedKey(null)
      }
      if (!target.closest('.hc-marg-draft-card')) {
        setDraftTarget(null)
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      setBubble(null)
      setExpandedKey(null)
      setDraftTarget(null)
      setMobileParaIdx(null)
      setError('')
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  // Desktop text selection listener -> floating "批注" pill above selection.
  function handleProseSelectionEnd() {
    if (!isDesktop || !signedIn) return
    const layoutEl = layoutRef.current
    const proseEl = proseRef.current
    const sel = window.getSelection()
    if (!layoutEl || !proseEl || !sel || sel.isCollapsed || sel.rangeCount === 0) {
      setBubble(null)
      return
    }
    const range = sel.getRangeAt(0)
    if (!proseEl.contains(range.commonAncestorContainer)) {
      setBubble(null)
      return
    }
    const rawText = sel.toString().replace(/[\r\n\t]+/g, ' ').trim()
    if (!rawText) {
      setBubble(null)
      return
    }
    const startEl =
      range.startContainer.nodeType === Node.ELEMENT_NODE
        ? (range.startContainer as HTMLElement)
        : range.startContainer.parentElement
    const paraEl = startEl?.closest<HTMLElement>('[data-para-idx]')
    if (!paraEl) {
      setBubble(null)
      return
    }
    const paraIdx = Number(paraEl.dataset.paraIdx)
    if (!Number.isFinite(paraIdx)) {
      setBubble(null)
      return
    }

    const quote = [...rawText].slice(0, 120).join('')
    const preRange = document.createRange()
    preRange.selectNodeContents(paraEl)
    preRange.setEnd(range.startContainer, range.startOffset)
    const rawPre = preRange.toString()
    const rawSel = sel.toString()
    const leadingTrim = rawSel.length - rawSel.trimStart().length
    const quoteOffset = rawPre.length + leadingTrim
    const fullParaText = paraEl.textContent ?? ''
    const quotePrefix = fullParaText
      .slice(Math.max(0, quoteOffset - 24), quoteOffset)
      .replace(/[\r\n\t]+/g, ' ')
    const quoteSuffix = fullParaText
      .slice(quoteOffset + quote.length, quoteOffset + quote.length + 24)
      .replace(/[\r\n\t]+/g, ' ')

    const layoutRect = layoutEl.getBoundingClientRect()
    const proseRect = proseEl.getBoundingClientRect()
    const rangeRect = range.getBoundingClientRect()
    if (rangeRect.width === 0 && rangeRect.height === 0) {
      setBubble(null)
      return
    }

    const idealTop = Math.max(0, rangeRect.top - layoutRect.top)
    const top = Math.max(0, rangeRect.top - layoutRect.top - 40)
    const rawLeft = rangeRect.left + rangeRect.width / 2 - layoutRect.left
    const maxLeft = Math.max(60, proseRect.width - 52)
    const left = Math.min(Math.max(52, rawLeft), maxLeft)

    setBubble({
      paragraphIndex: paraIdx,
      quote,
      quotePrefix,
      quoteSuffix,
      quoteOffset,
      top,
      left,
      idealTop,
    })
  }

  function openDraftFromBubble() {
    if (!bubble) return
    const existingKey = groupKeyOf(bubble.paragraphIndex, bubble.quote, bubble.quoteOffset)
    const existing = groups.find((g) => g.key === existingKey)
    window.getSelection()?.removeAllRanges()
    setBubble(null)
    setError('')
    setDraft('')
    if (existing) {
      setExpandedKey(existing.key)
      setDraftTarget(null)
      return
    }
    setExpandedKey(null)
    setDraftTarget({
      paragraphIndex: bubble.paragraphIndex,
      quote: bubble.quote,
      quotePrefix: bubble.quotePrefix,
      quoteSuffix: bubble.quoteSuffix,
      quoteOffset: bubble.quoteOffset,
      idealTop: bubble.idealTop,
    })
  }

  async function submitAnnotation(
    event: FormEvent,
    target: {
      paragraphIndex: number
      quote?: string
      quotePrefix?: string
      quoteSuffix?: string
      quoteOffset?: number
    },
  ) {
    event.preventDefault()
    const trimmed = draft.trim()
    if (busy || !trimmed) return
    setBusy(true)
    setError('')
    try {
      const res = await fetch('/api/blog-annotations', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          spaceId,
          postId,
          paragraphIndex: target.paragraphIndex,
          ...(target.quote ? { quote: target.quote } : {}),
          ...(target.quotePrefix ? { quotePrefix: target.quotePrefix } : {}),
          ...(target.quoteSuffix ? { quoteSuffix: target.quoteSuffix } : {}),
          ...(typeof target.quoteOffset === 'number' ? { quoteOffset: target.quoteOffset } : {}),
          body: trimmed,
          anonymous,
        }),
      })
      const data = (await res.json().catch(() => null)) as {
        annotation?: BlogAnnotationView
        message?: string
      } | null
      if (!res.ok || !data?.annotation) {
        setError(data?.message || '批注失败，请稍后再试')
        return
      }
      setAnnotations((prev) => [...prev, data.annotation!])
      setDraft('')
      setDraftTarget(null)
    } catch {
      setError('网络异常，请稍后再试')
    } finally {
      setBusy(false)
    }
  }

  async function eraseNote(id: string) {
    if (erasingId) return
    setErasingId(id)
    setError('')
    try {
      const res = await fetch(
        `/api/blog-annotations?spaceId=${encodeURIComponent(spaceId)}&postId=${encodeURIComponent(postId)}&id=${encodeURIComponent(id)}`,
        { method: 'DELETE' },
      )
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { message?: string } | null
        setError(data?.message || '擦除失败')
        return
      }
      setAnnotations((prev) => prev.filter((item) => item.id !== id))
    } catch {
      setError('网络异常，请稍后再试')
    } finally {
      setErasingId(null)
    }
  }

  // Handle hover/click on highlighted `<mark>` elements inside the left prose.
  function handleProseMouseOver(event: React.MouseEvent<HTMLDivElement>) {
    const mark = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-marg-key]')
    if (mark?.dataset.margKey) {
      setHoveredKey(mark.dataset.margKey)
    }
  }

  function handleProseMouseOut(event: React.MouseEvent<HTMLDivElement>) {
    const mark = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-marg-key]')
    if (mark) setHoveredKey(null)
  }

  function handleProseClick(event: React.MouseEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement | null
    if (!target) return
    if (target.closest('a, img, pre, code')) return

    const mark = target.closest<HTMLElement>('[data-marg-key]')
    if (mark?.dataset.margKey && isDesktop) {
      setExpandedKey((cur) => (cur === mark.dataset.margKey ? null : mark.dataset.margKey!))
      setDraftTarget(null)
      setError('')
      setDraft('')
      return
    }

    // Mobile paragraph tap -> open bottom sheet for that paragraph.
    if (!isDesktop) {
      const paraEl = target.closest<HTMLElement>('[data-para-idx]')
      if (!paraEl) return
      const idx = Number(paraEl.dataset.paraIdx)
      if (!Number.isFinite(idx)) return
      const existingNotes = notesByParagraph.get(idx) ?? []
      if (existingNotes.length === 0 && !signedIn) return
      setMobileParaIdx(idx)
      setDraft('')
      setError('')
    }
  }

  const mobileNotes = mobileParaIdx !== null ? (notesByParagraph.get(mobileParaIdx) ?? []) : []

  return (
    <div ref={layoutRef} className="hc-marg-layout">
      {/* Left column: 100% pure, unbroken native Markdown prose */}
      <div
        ref={proseRef}
        className="hc-markdown hc-marg-prose"
        onMouseUp={handleProseSelectionEnd}
        onKeyUp={handleProseSelectionEnd}
        onMouseOver={handleProseMouseOver}
        onMouseOut={handleProseMouseOut}
        onClick={handleProseClick}
      >
        {blocks.map((html, index) => {
          const isStatic = html === '<hr>' || html.startsWith('<pre>')
          const paraGroups = groups.filter((g) => g.paragraphIndex === index)
          const highlightTargets: Array<{
            key: string
            quote: string
            quotePrefix?: string
            quoteSuffix?: string
            quoteOffset?: number
            isDraft?: boolean
          }> = paraGroups
            .filter((g): g is AnnotationGroup & { quote: string } => Boolean(g.quote))
            .map((g) => ({
              key: g.key,
              quote: g.quote,
              quotePrefix: g.quotePrefix,
              quoteSuffix: g.quoteSuffix,
              quoteOffset: g.quoteOffset,
            }))
          if (draftTarget && draftTarget.paragraphIndex === index && draftTarget.quote) {
            highlightTargets.push({
              key: '__draft__',
              quote: draftTarget.quote,
              quotePrefix: draftTarget.quotePrefix,
              quoteSuffix: draftTarget.quoteSuffix,
              quoteOffset: draftTarget.quoteOffset,
              isDraft: true,
            })
          }

          const renderedHtml = highlightBlockHtml(html, highlightTargets, hoveredKey, expandedKey)
          const hasParagraphHover = paraGroups.some(
            (g) => g.key === hoveredKey || g.key === expandedKey,
          )
          const paraNotes = notesByParagraph.get(index) ?? []

          return (
            <div
              key={index}
              data-para-idx={isStatic ? undefined : index}
              className={[
                'hc-marg-para',
                hasParagraphHover ? 'is-linked-hover' : '',
                paraNotes.length > 0 ? 'has-para-notes' : '',
              ]
                .filter(Boolean)
                .join(' ')}
            >
              <div dangerouslySetInnerHTML={{ __html: renderedHtml }} />
              {/* Mobile-only subtle inline note marker at paragraph tail */}
              {!isDesktop && !isStatic && paraNotes.length > 0 ? (
                <button
                  type="button"
                  className="hc-marg-mobile-pill"
                  onClick={(event) => {
                    event.stopPropagation()
                    setMobileParaIdx(index)
                    setDraft('')
                    setError('')
                  }}
                >
                  <PencilIcon size={11} />
                  <span>{paraNotes.length}</span>
                </button>
              ) : null}
            </div>
          )
        })}
      </div>

      {/* Desktop selection floating pill (Google Docs style) */}
      {isDesktop && bubble ? (
        <button
          type="button"
          className="hc-marg-bubble"
          style={{ top: bubble.top, left: bubble.left }}
          onMouseDown={(event) => event.preventDefault()}
          onClick={openDraftFromBubble}
        >
          <PencilIcon size={13} />
          <span>批注</span>
        </button>
      ) : null}

      {/* Independent right annotation rail (desktop only; completely detached from prose flow) */}
      {isDesktop ? (
        <aside
          ref={railRef}
          className="hc-marg-rail"
          style={{ minHeight: railMinHeight > 0 ? railMinHeight : undefined }}
          aria-label="页边批注"
        >
          {groups.map((group) => {
            const latest = group.notes[group.notes.length - 1]
            const extraCount = group.notes.length - 1
            const top = positions[group.key] ?? 0
            const isHovered = hoveredKey === group.key
            const isExpanded = expandedKey === group.key

            return (
              <div
                key={group.key}
                ref={(el) => {
                  if (el) cardRefs.current.set(group.key, el)
                  else cardRefs.current.delete(group.key)
                }}
                className={[
                  'hc-marg-item',
                  isHovered ? 'is-hovered' : '',
                  isExpanded ? 'is-expanded' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                style={{ top }}
                onMouseEnter={() => setHoveredKey(group.key)}
                onMouseLeave={() => setHoveredKey((cur) => (cur === group.key ? null : cur))}
              >
                {/* Collapsed stacked-note preview (always shows latest + "+N" badge) */}
                <button
                  type="button"
                  className="hc-marg-preview"
                  aria-expanded={isExpanded}
                  onClick={() => {
                    setExpandedKey(isExpanded ? null : group.key)
                    setDraftTarget(null)
                    setDraft('')
                    setError('')
                  }}
                >
                  <span className={`hc-marg-preview-text hc-hand-${latest.font}`}>
                    {latest.body}
                  </span>
                  <span className="hc-marg-preview-meta">
                    <span>— {latest.authorLabel}</span>
                    {extraCount > 0 ? (
                      <span className="hc-marg-stack-badge">+{extraCount}</span>
                    ) : null}
                  </span>
                </button>

                {/* Elevated floating card showing all notes in this group + reply input */}
                {isExpanded ? (
                  <div className="hc-marg-card-expanded" role="dialog" aria-label="展开批注">
                    {group.quote ? (
                      <p className="hc-marg-card-quote">「{group.quote}」</p>
                    ) : null}
                    <ul className="hc-marg-card-list">
                      {group.notes.map((note) => (
                        <li key={note.id} className="hc-marg-card-row">
                          <p className={`hc-marg-card-body hc-hand-${note.font}`}>{note.body}</p>
                          <div className="hc-marg-card-meta">
                            <span>— {note.authorLabel}</span>
                            {note.canErase ? (
                              <button
                                type="button"
                                className="hc-marg-erase"
                                disabled={erasingId === note.id}
                                onClick={() => void eraseNote(note.id)}
                              >
                                {erasingId === note.id ? '…' : '擦除'}
                              </button>
                            ) : null}
                          </div>
                        </li>
                      ))}
                    </ul>

                    {signedIn ? (
                      <form
                        className="hc-marg-form"
                        onSubmit={(event) =>
                          void submitAnnotation(event, {
                            paragraphIndex: group.paragraphIndex,
                            quote: group.quote,
                            quotePrefix: group.quotePrefix,
                            quoteSuffix: group.quoteSuffix,
                            quoteOffset: group.quoteOffset,
                          })
                        }
                      >
                        <input
                          type="text"
                          className="hc-marg-input"
                          value={draft}
                          maxLength={MAX_NOTE_LEN}
                          onChange={(event) => {
                            setDraft(event.target.value)
                            if (error) setError('')
                          }}
                          placeholder="再记一笔（限 50 字）…"
                          aria-label="再记一笔批注"
                          autoFocus
                        />
                        <div className="hc-marg-form-bar">
                          <label className="hc-marg-anon">
                            <input
                              type="checkbox"
                              checked={anonymous}
                              onChange={(event) => setAnonymous(event.target.checked)}
                            />
                            <span>匿名</span>
                          </label>
                          <span className="hc-marg-len hc-tabular">
                            {[...draft].length}/{MAX_NOTE_LEN}
                          </span>
                          <button
                            type="submit"
                            className="hc-marg-commit"
                            disabled={busy || !draft.trim()}
                          >
                            {busy ? '…' : '落笔'}
                          </button>
                        </div>
                        {error ? (
                          <span className="hc-marg-err" role="alert">
                            {error}
                          </span>
                        ) : null}
                      </form>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )
          })}

          {/* Floating compose box for a newly selected phrase */}
          {draftTarget ? (
            <div
              className="hc-marg-draft-card"
              style={{ top: draftTarget.idealTop }}
              role="dialog"
              aria-label="添加批注"
            >
              {draftTarget.quote ? (
                <p className="hc-marg-card-quote">「{draftTarget.quote}」</p>
              ) : null}
              <form
                className="hc-marg-form"
                onSubmit={(event) => void submitAnnotation(event, draftTarget)}
              >
                <input
                  type="text"
                  className="hc-marg-input"
                  value={draft}
                  maxLength={MAX_NOTE_LEN}
                  onChange={(event) => {
                    setDraft(event.target.value)
                    if (error) setError('')
                  }}
                  placeholder="写一句页边批注（限 50 字）…"
                  aria-label="写一句页边批注"
                  autoFocus
                />
                <div className="hc-marg-form-bar">
                  <label className="hc-marg-anon">
                    <input
                      type="checkbox"
                      checked={anonymous}
                      onChange={(event) => setAnonymous(event.target.checked)}
                    />
                    <span>匿名</span>
                  </label>
                  <button
                    type="button"
                    className="hc-marg-cancel"
                    disabled={busy}
                    onClick={() => {
                      setDraftTarget(null)
                      setError('')
                    }}
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    className="hc-marg-commit"
                    disabled={busy || !draft.trim()}
                  >
                    {busy ? '…' : '落笔'}
                  </button>
                </div>
                {error ? (
                  <span className="hc-marg-err" role="alert">
                    {error}
                  </span>
                ) : null}
              </form>
            </div>
          ) : null}
        </aside>
      ) : null}

      {/* Mobile bottom sheet (paragraph-level fallback) */}
      {!isDesktop && mobileParaIdx !== null ? (
        <div
          className="hc-marg-sheet-backdrop"
          onClick={() => {
            setMobileParaIdx(null)
            setError('')
          }}
        >
          <div
            className="hc-marg-sheet"
            role="dialog"
            aria-modal="true"
            aria-label="段落批注"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="hc-marg-sheet-head">
              <strong>页边批注{mobileNotes.length > 0 ? ` (${mobileNotes.length})` : ''}</strong>
              <button
                type="button"
                className="hc-marg-cancel"
                onClick={() => {
                  setMobileParaIdx(null)
                  setError('')
                }}
              >
                收起
              </button>
            </div>

            {mobileNotes.length === 0 ? (
              <p className="hc-marg-sheet-empty">这一段还没有批注，留第一笔吧。</p>
            ) : (
              <ul className="hc-marg-card-list">
                {mobileNotes.map((note) => (
                  <li key={note.id} className="hc-marg-card-row">
                    {note.quote ? <p className="hc-marg-card-quote">「{note.quote}」</p> : null}
                    <p className={`hc-marg-card-body hc-hand-${note.font}`}>{note.body}</p>
                    <div className="hc-marg-card-meta">
                      <span>— {note.authorLabel}</span>
                      {note.canErase ? (
                        <button
                          type="button"
                          className="hc-marg-erase"
                          disabled={erasingId === note.id}
                          onClick={() => void eraseNote(note.id)}
                        >
                          {erasingId === note.id ? '…' : '擦除'}
                        </button>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}

            {signedIn ? (
              <form
                className="hc-marg-form"
                onSubmit={(event) =>
                  void submitAnnotation(event, { paragraphIndex: mobileParaIdx })
                }
              >
                <input
                  type="text"
                  className="hc-marg-input"
                  value={draft}
                  maxLength={MAX_NOTE_LEN}
                  onChange={(event) => {
                    setDraft(event.target.value)
                    if (error) setError('')
                  }}
                  placeholder="在这一段旁记一笔（限 50 字）…"
                  aria-label="写一句段落批注"
                />
                <div className="hc-marg-form-bar">
                  <label className="hc-marg-anon">
                    <input
                      type="checkbox"
                      checked={anonymous}
                      onChange={(event) => setAnonymous(event.target.checked)}
                    />
                    <span>匿名</span>
                  </label>
                  <span className="hc-marg-len hc-tabular">
                    {[...draft].length}/{MAX_NOTE_LEN}
                  </span>
                  <button
                    type="submit"
                    className="hc-marg-commit"
                    disabled={busy || !draft.trim()}
                  >
                    {busy ? '…' : '落笔'}
                  </button>
                </div>
                {error ? (
                  <span className="hc-marg-err" role="alert">
                    {error}
                  </span>
                ) : null}
              </form>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  )
}
