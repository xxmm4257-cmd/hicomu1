'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { renderMarkdown } from '@/lib/markdown'
import type { BlogTarget } from '@/lib/blog-republish'
import { isLocalMedia } from './FeedComposer'
import { BackLink } from './BackLink'
import { useAutoGrow } from './useAutoGrow'
import {
  BLOG_BOARDS,
  BLOG_DEFAULT_CATEGORY,
  blogCategoryLabel,
  isBlogCategory,
} from '@/lib/blog-categories'
import { compressContentImage } from '@/lib/image-compress'

const MAX_TITLE = 120
const MAX_MEDIA = 9
const DRAFT_TTL = 7 * 24 * 60 * 60 * 1000

type FormatKey = 'bold' | 'italic' | 'heading' | 'quote' | 'list' | 'ordered' | 'code' | 'link'

interface Draft {
  title: string
  body: string
  visibility: 'author' | 'members' | 'public'
  category: string
  spaceIds?: string[]
  at: number
}

function draftKey(spaceId: string): string {
  return `hicomu-blog-draft:${spaceId}`
}

function loadDraft(spaceId: string): Draft | null {
  try {
    const raw = localStorage.getItem(draftKey(spaceId))
    const draft = raw ? (JSON.parse(raw) as Partial<Draft>) : null
    if (!draft || typeof draft.title !== 'string' || typeof draft.body !== 'string') return null
    if (typeof draft.at !== 'number' || Date.now() - draft.at > DRAFT_TTL) return null
    if (!draft.title.trim() && !draft.body.trim()) return null
    return {
      title: draft.title,
      body: draft.body,
      visibility:
        draft.visibility === 'public'
          ? 'public'
          : draft.visibility === 'author'
            ? 'author'
            : 'members',
      category: isBlogCategory(draft.category) ? draft.category : BLOG_DEFAULT_CATEGORY,
      spaceIds: Array.isArray(draft.spaceIds)
        ? draft.spaceIds.filter((id): id is string => typeof id === 'string')
        : undefined,
      at: draft.at,
    }
  } catch {
    return null
  }
}

function saveDraft(spaceId: string, draft: Omit<Draft, 'at'> | null): void {
  try {
    if (!draft) {
      localStorage.removeItem(draftKey(spaceId))
      return
    }
    localStorage.setItem(draftKey(spaceId), JSON.stringify({ ...draft, at: Date.now() }))
  } catch {
    // Private mode can throw; not being able to save a draft must not block writing.
  }
}

/** Small stroke icons for the toolbar. No icon dependency, same as the rest of the repo. */
function EdIcon({ kind }: { kind: FormatKey | 'image' | 'preview' | 'edit' | 'sliders' }) {
  const p = {
    width: 16,
    height: 16,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  }
  switch (kind) {
    case 'bold':
      return <svg {...p}><path d="M7 4h5.5a4 4 0 0 1 0 8H7zM7 12h6.5a4 4 0 0 1 0 8H7z" /></svg>
    case 'italic':
      return <svg {...p}><path d="M10 4h8M6 20h8M14.5 4 9.5 20" /></svg>
    case 'heading':
      return <svg {...p}><path d="M5 5v14M13 5v14M5 12h8" /><path d="M16.5 9.5 19 8v11" /></svg>
    case 'quote':
      return <svg {...p}><path d="M5.5 7h4.5v5.5H6zM14 7h4.5v5.5H14.5z" /><path d="M5.5 12.5c0 2.2-1 3.6-2.5 4.7M14 12.5c0 2.2-1 3.6-2.5 4.7" /></svg>
    case 'list':
      return <svg {...p}><path d="M9 6h11M9 12h11M9 18h11" /><circle cx="4.8" cy="6" r="1" /><circle cx="4.8" cy="12" r="1" /><circle cx="4.8" cy="18" r="1" /></svg>
    case 'ordered':
      return <svg {...p}><path d="M9 6h11M9 12h11M9 18h11" /><path d="M4.5 5.5h1v3M4.5 10.5h1.6l-1.6 2h1.7M4.5 15.5h1.5v1.4H4.6l1.4 1.6h-1.5" /></svg>
    case 'code':
      return <svg {...p}><path d="m9 7-5 5 5 5M15 7l5 5-5 5" /></svg>
    case 'link':
      return <svg {...p}><path d="M10.2 13.8a4 4 0 0 0 5.7 0l2.4-2.4a4 4 0 0 0-5.7-5.7L11.3 7" /><path d="M13.8 10.2a4 4 0 0 0-5.7 0l-2.4 2.4a4 4 0 0 0 5.7 5.7l1.3-1.3" /></svg>
    case 'image':
      return <svg {...p}><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><circle cx="9" cy="9.8" r="1.5" /><path d="m4.5 17 4.8-4.8 3.6 3.6 2.4-2.4 4.2 4.2" /></svg>
    case 'preview':
      return <svg {...p}><path d="M2.6 12S6.2 5.6 12 5.6 21.4 12 21.4 12 17.8 18.4 12 18.4 2.6 12 2.6 12z" /><circle cx="12" cy="12" r="2.8" /></svg>
    case 'edit':
      return <svg {...p}><path d="M4 20h4L19 9a2.4 2.4 0 0 0-3.4-3.4L4.6 16.6z" /><path d="M13.8 7.2 16.8 10.2" /></svg>
    case 'sliders':
      return (
        <svg {...p}>
          <path d="M4 7h10M18 7h2M4 17h4M12 17h8" />
          <circle cx="16" cy="7" r="2" />
          <circle cx="10" cy="17" r="2" />
        </svg>
      )
  }
}

function outlineOf(body: string): { offset: number; level: number; text: string }[] {
  const out: { offset: number; level: number; text: string }[] = []
  let offset = 0
  for (const line of body.split('\n')) {
    const match = /^(#{1,6})\s+(.+)$/.exec(line)
    if (match) out.push({ offset, level: match[1].length, text: match[2].trim() })
    offset += line.length + 1
  }
  return out
}

const TOOLS: { key: FormatKey; label: string; title: string }[][] = [
  [
    { key: 'bold', label: '粗体', title: '加粗（⌘B / Ctrl+B）' },
    { key: 'italic', label: '斜体', title: '斜体（⌘I / Ctrl+I）' },
    { key: 'heading', label: '小标题', title: '小标题（行首加 ##）' },
  ],
  [
    { key: 'quote', label: '引用', title: '引用（行首加 >）' },
    { key: 'list', label: '列表', title: '无序列表（行首加 -）' },
    { key: 'ordered', label: '有序列表', title: '有序列表（行首加 1.）' },
  ],
  [
    { key: 'code', label: '代码', title: '行内代码' },
    { key: 'link', label: '链接', title: '链接（⌘K / Ctrl+K）' },
  ],
]

export function BlogEditor({
  spaceId,
  slug,
  postId,
  initialTitle = '',
  initialBody = '',
  initialMedia = [],
  initialVisibility = 'members',
  initialCategory = BLOG_DEFAULT_CATEGORY,
  initialAnonymous = false,
  allowAnonymous = false,
  supportsPublic = false,
  membersLabel = '成员可见',
  apiBase = `/api/communities/${spaceId}`,
  basePath = `/c/${slug}`,
  targets = [],
  from,
  backFallback,
  backLabel,
}: {
  spaceId: string
  slug: string
  postId?: string
  initialTitle?: string
  initialBody?: string
  initialMedia?: string[]
  initialVisibility?: 'author' | 'members' | 'public'
  initialCategory?: string
  initialAnonymous?: boolean
  /** Community blogs support switching between 署名 and 佚名 (even when public). */
  allowAnonymous?: boolean
  supportsPublic?: boolean
  /** What `visibility: 'members'` means for this space (a home has no members). */
  membersLabel?: string
  /** `/api/communities/<id>` or `/api/homes/<id>`. */
  apiBase?: string
  /** `/c/<slug>` or `/h/<slug>` — where publish/save navigates back to. */
  basePath?: string
  /** Spaces where this same blog can be published; source included. */
  targets?: BlogTarget[]
  /** Preserve "entered from the space home" through publish/save. */
  from?: 'home'
  /** Back link target merged into the unified sticky top bar. */
  backFallback?: string
  /** Back link label merged into the unified sticky top bar. */
  backLabel?: string
}) {
  const editing = Boolean(postId)
  const [title, setTitle] = useState(initialTitle)
  const [body, setBody] = useState(initialBody)
  const outline = outlineOf(body)
  const [selectedSpaceIds, setSelectedSpaceIds] = useState<Set<string>>(() => {
    const selected = new Set<string>([spaceId])
    for (const target of targets) {
      if (target.visible) selected.add(target.spaceId)
    }
    return selected
  })
  const [visibility, setVisibility] = useState<'author' | 'members' | 'public'>(initialVisibility)
  const [anonymous, setAnonymous] = useState<boolean>(Boolean(initialAnonymous))
  const [category, setCategory] = useState(
    isBlogCategory(initialCategory) ? initialCategory : BLOG_DEFAULT_CATEGORY,
  )
  const [preview, setPreview] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [imgBusy, setImgBusy] = useState(false)
  const [draftLoaded, setDraftLoaded] = useState(false)
  const [publishedPrompt, setPublishedPrompt] = useState<{ postId: string; nextHref: string } | null>(
    null,
  )
  const [bottleBusy, setBottleBusy] = useState(false)
  const [bottleError, setBottleError] = useState('')
  const bodyRef = useRef<HTMLTextAreaElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const settingsWrapRef = useRef<HTMLDivElement>(null)
  const router = useRouter()

  useAutoGrow(bodyRef, preview ? '' : body)

  // Close the publish settings disclosure on outside click or Escape.
  useEffect(() => {
    if (!settingsOpen) return
    function onPointerDown(event: PointerEvent) {
      if (event.target instanceof Node && !settingsWrapRef.current?.contains(event.target)) {
        setSettingsOpen(false)
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        setSettingsOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [settingsOpen])

  // New posts keep a local draft; editing an existing post always starts from server copy.
  useEffect(() => {
    if (editing) return
    const draft = loadDraft(spaceId)
    if (!draft) return
    setTitle(draft.title)
    setBody(draft.body)
    setVisibility(draft.visibility)
    setCategory(draft.category)
    if (draft.spaceIds) {
      const allowed = new Set([
        spaceId,
        ...draft.spaceIds.filter((id) =>
          targets.some((target) => target.spaceId === id && (target.spaceId === spaceId || target.restorable)),
        ),
      ])
      setSelectedSpaceIds(allowed)
    }
    setDraftLoaded(true)
  }, [editing, spaceId, targets])

  useEffect(() => {
    if (editing) return
    if (!title.trim() && !body.trim()) {
      saveDraft(spaceId, null)
      return
    }
    saveDraft(spaceId, { title, body, visibility, category, spaceIds: [...selectedSpaceIds] })
    setDraftLoaded(true)
  }, [body, category, editing, selectedSpaceIds, spaceId, title, visibility])

  function clearDraft() {
    setTitle('')
    setBody('')
    setVisibility('members')
    setCategory(BLOG_DEFAULT_CATEGORY)
    setSelectedSpaceIds(new Set([spaceId]))
    setDraftLoaded(false)
    saveDraft(spaceId, null)
    bodyRef.current?.focus()
  }

  function insertText(snippet: string, selectStart?: number, selectEnd?: number) {
    const el = bodyRef.current
    const start = el?.selectionStart ?? body.length
    const end = el?.selectionEnd ?? body.length
    const next = body.slice(0, start) + snippet + body.slice(end)
    setBody(next)
    const caret = selectStart ?? start + snippet.length
    const caretEnd = selectEnd ?? caret
    requestAnimationFrame(() => {
      if (!el) return
      el.focus()
      el.setSelectionRange(caret, caretEnd)
    })
  }

  function prefixLine(prefix: string) {
    const el = bodyRef.current
    const start = el?.selectionStart ?? body.length
    const lineStart = start === 0 ? 0 : body.lastIndexOf('\n', start - 1) + 1
    if (body.slice(lineStart, lineStart + prefix.length) === prefix) {
      setBody(body.slice(0, lineStart) + body.slice(lineStart + prefix.length))
      requestAnimationFrame(() => {
        el?.focus()
        el?.setSelectionRange(
          Math.max(start - prefix.length, lineStart),
          Math.max(start - prefix.length, lineStart),
        )
      })
      return
    }
    setBody(body.slice(0, lineStart) + prefix + body.slice(lineStart))
    requestAnimationFrame(() => {
      el?.focus()
      el?.setSelectionRange(start + prefix.length, start + prefix.length)
    })
  }

  function applyFormat(kind: FormatKey) {
    const el = bodyRef.current
    const start = el?.selectionStart ?? body.length
    const end = el?.selectionEnd ?? body.length
    const selected = body.slice(start, end)

    if (kind === 'heading') return prefixLine('## ')
    if (kind === 'quote') return prefixLine('> ')
    if (kind === 'list') return prefixLine('- ')
    if (kind === 'ordered') return prefixLine('1. ')

    if (kind === 'bold') {
      const inner = selected || '粗体'
      return insertText(`**${inner}**`, start + 2, start + 2 + inner.length)
    }
    if (kind === 'italic') {
      const inner = selected || '斜体'
      return insertText(`*${inner}*`, start + 1, start + 1 + inner.length)
    }
    if (kind === 'code') {
      const inner = selected || '代码'
      return insertText(`\`${inner}\``, start + 1, start + 1 + inner.length)
    }
    if (kind === 'link') {
      const label = selected || '链接'
      const url = 'https://'
      const snippet = `[${label}](${url})`
      const urlStart = start + label.length + 3
      return insertText(snippet, urlStart, urlStart + url.length)
    }
  }

  function jumpToHeading(offset: number) {
    setPreview(false)
    requestAnimationFrame(() => {
      const el = bodyRef.current
      if (!el) return
      el.focus()
      el.setSelectionRange(offset, offset)
    })
  }

  async function uploadImages(files: FileList | File[] | null) {
    if (!files) return
    const chosen = Array.from(files).slice(0, MAX_MEDIA)
    if (chosen.length === 0) return
    setError('')
    setImgBusy(true)
    const urls: string[] = []
    for (const file of chosen) {
      let prepared: File
      try {
        prepared = await compressContentImage(file)
      } catch (cause) {
        setError((cause as Error).message === 'too_large' ? '图片太大，换一张试试' : '有图片处理失败，换一张试试')
        continue
      }
      const form = new FormData()
      form.append('file', prepared)
      try {
        const res = await fetch(`${apiBase}/media`, { method: 'POST', body: form })
        if (!res.ok) {
          setError('图片上传失败')
          continue
        }
        const data = (await res.json()) as { url?: string }
        if (isLocalMedia(data.url, spaceId)) urls.push(data.url)
      } catch {
        setError('图片上传失败')
      }
    }
    if (urls.length > 0) {
      const snippet = `\n${urls.map((url) => `![](${url})`).join('\n')}\n`
      insertText(snippet)
    }
    setImgBusy(false)
    if (fileRef.current) fileRef.current.value = ''
  }

  async function submit() {
    if (busy || !title.trim() || !body.trim()) return
    setError('')
    setBusy(true)
    try {
      const url = editing ? `${apiBase}/content/blog/${postId}` : `${apiBase}/content/blog`
      const res = await fetch(url, {
        method: editing ? 'PATCH' : 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          title,
          body,
          format: 'markdown',
          category,
          visibility,
          ...(allowAnonymous ? { anonymous } : {}),
        }),
      })
      if (!res.ok) {
        setError(res.status === 400 ? '发布失败：标题或正文不合规' : '发布失败，请稍后再试')
        return
      }
      const data = (await res.json().catch(() => null)) as { item?: { id?: string } } | null
      const id = data?.item?.id
      if (id && targets.length > 0) {
        const placeRes = await fetch('/api/blog/placements', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            sourceSpaceId: spaceId,
            contentId: id,
            spaceIds: [...selectedSpaceIds],
          }),
        })
        if (!placeRes.ok) {
          setError('内容已保存，但发布位置更新失败；再点一次保存即可重试')
          return
        }
      }
      if (!editing) saveDraft(spaceId, null)
      const suffix = from === 'home' ? '?from=home' : ''
      const nextHref = id ? `${basePath}/blog/${id}${suffix}` : `${basePath}/blog`
      if (!editing && id) {
        setBottleError('')
        setPublishedPrompt({ postId: id, nextHref })
        return
      }
      router.push(nextHref)
      router.refresh()
    } catch {
      setError('发布失败，请稍后再试')
    } finally {
      setBusy(false)
    }
  }

  function finishPublishedPrompt(nextHref: string) {
    setPublishedPrompt(null)
    router.push(nextHref)
    router.refresh()
  }

  async function chooseDriftBottle(mode: 'anonymous' | 'named') {
    if (!publishedPrompt || bottleBusy) return
    setBottleBusy(true)
    setBottleError('')
    try {
      const res = await fetch('/api/blog/drift-bottle', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          spaceId,
          postId: publishedPrompt.postId,
          mode,
        }),
      })
      if (!res.ok) {
        setBottleError('投入失败，你可以稍后再试或直接先看文章')
        setBottleBusy(false)
        return
      }
      finishPublishedPrompt(publishedPrompt.nextHref)
    } catch {
      setBottleError('网络异常，请稍后再试')
      setBottleBusy(false)
    }
  }

  useEffect(() => {
    if (!publishedPrompt) return
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !bottleBusy) {
        event.preventDefault()
        finishPublishedPrompt(publishedPrompt!.nextHref)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [publishedPrompt, bottleBusy])

  const visibilityText =
    visibility === 'author'
      ? '仅自己可见'
      : visibility === 'public'
        ? supportsPublic
          ? '公开到探索'
          : '公开'
        : membersLabel
  const extraSpaceCount = Math.max(0, selectedSpaceIds.size - 1)
  const resolvedBack = backFallback ?? (from === 'home' ? basePath : `${basePath}/blog`)
  const resolvedBackLabel = backLabel ?? (editing ? '文章' : '博客')

  return (
    <section className="hc-blog-editor">
      <header className="hc-ed-head">
        <div className="hc-ed-head-left">
          <BackLink fallback={resolvedBack} label={resolvedBackLabel} />
          <span className="hc-ed-head-meta hc-tabular">
            {body.length} 字{!editing && draftLoaded ? ' · 已存草稿' : ''}
          </span>
          {!editing && draftLoaded ? (
            <button type="button" className="hc-ed-clear" onClick={clearDraft}>
              清空
            </button>
          ) : null}
        </div>

        <div className="hc-ed-head-actions">
          <div className="hc-ed-settings-wrap" ref={settingsWrapRef}>
            <button
              type="button"
              className={settingsOpen ? 'hc-ed-view hc-ed-view-on' : 'hc-ed-view'}
              aria-expanded={settingsOpen}
              onClick={() => setSettingsOpen((v) => !v)}
            >
              <EdIcon kind="sliders" />
              <span>发布设置</span>
            </button>

            {settingsOpen ? (
              <div className="hc-ed-popover" role="region" aria-label="发布设置">
                <div className="hc-ed-pop-field">
                  <label htmlFor="hc-ed-vis-select">可见范围</label>
                  <select
                    id="hc-ed-vis-select"
                    value={visibility}
                    onChange={(event) =>
                      setVisibility(
                        event.target.value === 'public'
                          ? 'public'
                          : event.target.value === 'author'
                            ? 'author'
                            : 'members',
                      )
                    }
                  >
                    <option value="author">仅自己可见</option>
                    <option value="members">{membersLabel}</option>
                    {supportsPublic ? <option value="public">公开到探索</option> : null}
                    {!supportsPublic && visibility === 'public' ? (
                      <option value="public">公开</option>
                    ) : null}
                  </select>
                </div>

                {allowAnonymous ? (
                  <div className="hc-ed-pop-field">
                    <label htmlFor="hc-ed-anon-select">署名方式</label>
                    <select
                      id="hc-ed-anon-select"
                      value={anonymous ? 'anon' : 'signed'}
                      onChange={(event) => setAnonymous(event.target.value === 'anon')}
                    >
                      <option value="signed">署名（展示昵称与头像）</option>
                      <option value="anon">佚名（对外隐藏身份，自己仍可编辑与管理批注）</option>
                    </select>
                  </div>
                ) : null}

                <div className="hc-ed-pop-field">
                  <label htmlFor="hc-ed-cat-select">分类话题</label>
                  <select
                    id="hc-ed-cat-select"
                    value={category}
                    onChange={(event) => setCategory(event.target.value)}
                  >
                    {BLOG_BOARDS.map((board) => (
                      <optgroup key={board.key} label={board.label}>
                        {board.topics.map((topic) => (
                          <option key={topic.key} value={topic.key}>
                            {topic.label}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </div>

                {targets.length > 1 ? (
                  <div className="hc-ed-pop-targets">
                    <span className="hc-ed-pop-targets-label">同步发布位置</span>
                    <div className="hc-ed-pop-targets-list">
                      {targets.map((target) => {
                        const isSource = target.spaceId === spaceId
                        return (
                          <label key={target.spaceId} className="hc-checkbox hc-ed-pop-check">
                            <input
                              type="checkbox"
                              checked={isSource || selectedSpaceIds.has(target.spaceId)}
                              disabled={isSource || !target.restorable || busy}
                              onChange={(event) =>
                                setSelectedSpaceIds((current) => {
                                  const next = new Set(current)
                                  if (event.target.checked) next.add(target.spaceId)
                                  else next.delete(target.spaceId)
                                  return next
                                })
                              }
                            />
                            <span className="hc-ed-pop-check-name">
                              {target.name}
                              {isSource ? '（当前）' : ''}
                              {!isSource && !target.restorable && !target.visible ? '（已隐藏）' : ''}
                            </span>
                          </label>
                        )
                      })}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          <button
            type="button"
            className={preview ? 'hc-ed-view hc-ed-view-on' : 'hc-ed-view'}
            onClick={() => setPreview((value) => !value)}
            aria-pressed={preview}
          >
            <EdIcon kind={preview ? 'edit' : 'preview'} />
            <span>{preview ? '编辑' : '预览'}</span>
          </button>

          <button
            type="button"
            className="hc-ed-publish"
            onClick={() => void submit()}
            disabled={busy || !title.trim() || !body.trim()}
          >
            {busy ? '保存中…' : editing ? '保存' : '发布'}
          </button>
        </div>
      </header>

      {error ? (
        <div className="hc-ed-error" role="alert">
          {error}
        </div>
      ) : null}

      <div className="hc-ed-frame">
        <div className="hc-ed-canvas">
          <div className="hc-ed-toolbar" role="toolbar" aria-label="正文格式">
            {TOOLS.map((group, index) => (
              <span key={index} className="hc-ed-grp">
                {group.map((tool) => (
                  <button
                    key={tool.key}
                    type="button"
                    className="hc-ed-tool"
                    title={tool.title}
                    aria-label={tool.label}
                    disabled={preview}
                    onClick={() => applyFormat(tool.key)}
                  >
                    <EdIcon kind={tool.key} />
                  </button>
                ))}
                <span className="hc-ed-sep" aria-hidden="true" />
              </span>
            ))}
            <button
              type="button"
              className="hc-ed-tool"
              title="插入图片（上传后写进正文）"
              aria-label="插入图片"
              onClick={() => fileRef.current?.click()}
              disabled={preview || imgBusy}
            >
              <EdIcon kind="image" />
            </button>
            <input
              ref={fileRef}
              className="hc-ed-file"
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              multiple
              onChange={(event) => void uploadImages(event.target.files)}
            />
          </div>

          <input
            className="hc-ed-title"
            value={title}
            maxLength={MAX_TITLE}
            placeholder="无标题"
            aria-label="标题"
            onChange={(event) => setTitle(event.target.value)}
          />

          <button
            type="button"
            className="hc-ed-summary-bar"
            onClick={() => setSettingsOpen(true)}
            title="点击修改可见性、分类或同步发布位置"
          >
            <span>{visibilityText}</span>
            <span className="hc-ed-summary-dot" aria-hidden="true">·</span>
            <span>{blogCategoryLabel(category)}</span>
            {extraSpaceCount > 0 ? (
              <>
                <span className="hc-ed-summary-dot" aria-hidden="true">·</span>
                <span>同时发往另 {extraSpaceCount} 处空间</span>
              </>
            ) : null}
          </button>

          {preview ? (
            <div
              className="hc-markdown hc-ed-preview"
              dangerouslySetInnerHTML={{ __html: renderMarkdown(body || '（暂无正文）') }}
            />
          ) : (
            <textarea
              ref={bodyRef}
              className="hc-ed-body"
              value={body}
              placeholder="开始写作… 支持 Markdown（## 小标题、**加粗**、> 引用，也可直接粘贴图片）"
              aria-label="正文"
              onChange={(event) => setBody(event.target.value)}
              onPaste={(event) => {
                const files = event.clipboardData?.files
                if (!files || files.length === 0) return
                event.preventDefault()
                void uploadImages(files)
              }}
              onKeyDown={(event) => {
                if (!(event.metaKey || event.ctrlKey)) return
                const key = event.key.toLowerCase()
                if (key === 'b') {
                  event.preventDefault()
                  applyFormat('bold')
                } else if (key === 'i') {
                  event.preventDefault()
                  applyFormat('italic')
                } else if (key === 'k') {
                  event.preventDefault()
                  applyFormat('link')
                }
              }}
            />
          )}

          {editing && initialMedia.length > 0 ? (
            <div className="hc-post-media">
              {initialMedia.map((url) => (
                <img
                  key={url}
                  src={url}
                  alt=""
                  className="hc-post-image"
                  loading="lazy"
                  data-hc-lightbox
                />
              ))}
            </div>
          ) : null}
        </div>

        {outline.length > 0 ? (
          <aside className="hc-ed-outline" aria-label="大纲">
            <div className="hc-ed-outline-title">目录</div>
            {outline.map((heading, index) => (
              <button
                key={`${heading.offset}-${index}`}
                type="button"
                className={`hc-ed-outline-item hc-ed-outline-l${Math.min(heading.level, 3)}`}
                onClick={() => jumpToHeading(heading.offset)}
              >
                {heading.text}
              </button>
            ))}
          </aside>
        ) : null}
      </div>

      {publishedPrompt ? (
        <div
          className="hc-bottle-modal-backdrop"
          role="presentation"
          onClick={() => {
            if (!bottleBusy) finishPublishedPrompt(publishedPrompt.nextHref)
          }}
        >
          <div
            className="hc-bottle-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="hc-bottle-modal-title"
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="hc-bottle-modal-title" className="hc-bottle-modal-title">
              文章已发布
            </h2>
            <p className="hc-bottle-modal-desc">
              顺手放进文章漂流瓶吗？（不公开在广场，但可能会被别人随手翻到）
            </p>
            {bottleError ? (
              <p className="hc-bottle-modal-err" role="alert">
                {bottleError}
              </p>
            ) : null}
            <div className="hc-bottle-modal-actions">
              <button
                type="button"
                className="hc-bottle-modal-btn is-primary"
                disabled={bottleBusy}
                onClick={() => void chooseDriftBottle('anonymous')}
              >
                匿名投入漂流瓶
              </button>
              <button
                type="button"
                className="hc-bottle-modal-btn"
                disabled={bottleBusy}
                onClick={() => void chooseDriftBottle('named')}
              >
                署名投入漂流瓶
              </button>
              <button
                type="button"
                className="hc-bottle-modal-btn is-ghost"
                disabled={bottleBusy}
                onClick={() => finishPublishedPrompt(publishedPrompt.nextHref)}
              >
                暂不投入
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  )
}
