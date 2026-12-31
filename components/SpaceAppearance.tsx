'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { compressAvatarImage } from '@/lib/image-compress'
import { isCommunityMediaUrl } from '@/lib/media-url'
import type { HomeVisibility, Space } from '@/lib/types'
import { Avatar } from './Avatar'

async function errorText(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { message?: unknown }
    if (typeof data.message === 'string' && data.message) return data.message
  } catch {
    // Non-JSON body — keep the fallback.
  }
  return fallback
}

const appearanceSections = [
  { id: 'info', label: '基本信息', communityOnly: false },
  { id: 'avatar', label: '头像', communityOnly: true },
  { id: 'theme', label: '主题', communityOnly: false },
  { id: 'style', label: '样式', communityOnly: true },
] as const

type AppearanceSection = (typeof appearanceSections)[number]['id']

/** Appearance editor shared by the community, home and explore layout pages. All changes auto-save. */
export function SpaceAppearance({
  space,
  apiBase,
  inline = false,
}: {
  space: Space
  /** Overrides the kind-derived API base; the explore settings use `/api/explore`. */
  apiBase?: string
  /** Compact mode when embedded directly inside the unified studio top bar. */
  inline?: boolean
}) {
  const kind = space.kind
  const base =
    apiBase ?? (kind === 'community' ? `/api/communities/${space.id}` : `/api/homes/${space.id}`)
  const initialVisibility: 'private' | 'unlisted' | 'public' | HomeVisibility =
    kind === 'home'
      ? space.visibility === 'friends' || space.visibility === 'public'
        ? space.visibility
        : 'self'
      : space.visibility === 'public' || space.visibility === 'unlisted'
        ? space.visibility
        : 'private'

  const [name, setName] = useState(space.name)
  const [intro, setIntro] = useState(space.intro)
  const [visibility, setVisibility] = useState(initialVisibility)
  const [discoverable, setDiscoverable] = useState(Boolean(space.discoverable))
  const [primary, setPrimary] = useState(space.theme.primary)
  const [homeStyle, setHomeStyle] = useState<'standard' | 'hc'>(space.homeStyle === 'hc' ? 'hc' : 'standard')
  const [avatarImage, setAvatarImage] = useState<string | null>(space.avatarImage ?? null)
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  const [activeSection, setActiveSection] = useState<AppearanceSection>('info')
  const appearanceRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const triggerId = useId()
  const panelId = useId()
  const avatarRef = useRef<HTMLInputElement | null>(null)
  const router = useRouter()

  const infoRef = useRef({ name, intro, visibility, discoverable })
  infoRef.current = { name, intro, visibility, discoverable }
  const savedInfoRef = useRef({
    name: space.name,
    intro: space.intro,
    visibility: initialVisibility,
    discoverable: Boolean(space.discoverable),
  })
  const infoTimerRef = useRef<number | null>(null)
  const themeTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (infoTimerRef.current !== null) window.clearTimeout(infoTimerRef.current)
      if (themeTimerRef.current !== null) window.clearTimeout(themeTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (!open) return

    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !appearanceRef.current?.contains(event.target)) setOpen(false)
    }

    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      setOpen(false)
      triggerRef.current?.focus()
    }

    document.addEventListener('pointerdown', dismissOutside, true)
    document.addEventListener('keydown', dismissOnEscape)
    return () => {
      document.removeEventListener('pointerdown', dismissOutside, true)
      document.removeEventListener('keydown', dismissOnEscape)
    }
  }, [open])

  function clearStatus() {
    setMessage('')
    setError('')
  }

  async function patch(body: unknown, okText: string, busyKey: string): Promise<boolean> {
    clearStatus()
    setBusy(busyKey)
    try {
      const res = await fetch(base, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) {
        setError(await errorText(res, '保存失败，请稍后再试'))
        return false
      }
      setMessage(okText)
      router.refresh()
      return true
    } catch {
      setError('网络异常，请稍后再试')
      return false
    } finally {
      setBusy('')
    }
  }

  async function flushInfo(override?: Partial<typeof infoRef.current>) {
    if (infoTimerRef.current !== null) {
      window.clearTimeout(infoTimerRef.current)
      infoTimerRef.current = null
    }
    const next = { ...infoRef.current, ...override }
    const prev = savedInfoRef.current
    if (
      next.name === prev.name &&
      next.intro === prev.intro &&
      next.visibility === prev.visibility &&
      next.discoverable === prev.discoverable
    ) {
      return
    }
    const payload =
      kind === 'community'
        ? {
            name: next.name,
            intro: next.intro,
            visibility: next.visibility,
            discoverable: next.visibility === 'public' ? next.discoverable : false,
          }
        : kind === 'home'
          ? { name: next.name, intro: next.intro, visibility: next.visibility }
          : { name: next.name, intro: next.intro }
    const ok = await patch(payload, '已自动保存', 'info')
    if (ok) savedInfoRef.current = next
  }

  function scheduleInfoSave() {
    setMessage('等待保存…')
    if (infoTimerRef.current !== null) window.clearTimeout(infoTimerRef.current)
    infoTimerRef.current = window.setTimeout(() => void flushInfo(), 500)
  }

  function handlePrimaryChange(nextColor: string) {
    setPrimary(nextColor)
    setMessage('等待保存…')
    if (themeTimerRef.current !== null) window.clearTimeout(themeTimerRef.current)
    themeTimerRef.current = window.setTimeout(() => {
      void patch({ primary: nextColor }, '主题色已自动保存', 'theme')
    }, 250)
  }

  function handleHomeStyleChange(nextStyle: 'standard' | 'hc') {
    setHomeStyle(nextStyle)
    void patch({ homeStyle: nextStyle }, '主页样式已自动保存', 'homeStyle')
  }

  async function uploadAvatar(file: File | undefined) {
    if (!file || busy) return
    if (kind !== 'community') return
    clearStatus()
    setBusy('avatar')
    try {
      const prepared = await compressAvatarImage(file)
      const form = new FormData()
      form.append('file', prepared)
      const res = await fetch(`/api/communities/${space.id}/media`, { method: 'POST', body: form })
      if (!res.ok) {
        setError('社区头像上传失败')
        return
      }
      const data = (await res.json().catch(() => ({}))) as { url?: unknown }
      if (!isCommunityMediaUrl(data.url, space.id)) {
        setError('社区头像上传失败')
        return
      }
      const ok = await patch({ avatarImage: data.url }, '社区头像已自动保存', 'avatar')
      if (!ok) return
      setAvatarImage(data.url)
    } catch {
      setError('图片处理失败，换一张试试')
    } finally {
      setBusy('')
      if (avatarRef.current) avatarRef.current.value = ''
    }
  }

  async function removeAvatar() {
    if (busy) return
    const ok = await patch({ avatarImage: null }, '已恢复为主题色头像', 'avatar')
    if (ok) setAvatarImage(null)
  }

  const infoForm = (
    <section>
      <h2 className="hc-section-title">基本信息</h2>
      <label className="hc-field">
        {kind === 'explore' ? '页面名称' : kind === 'home' ? '家的名字' : '社区名称'}
        <input
          className="hc-input"
          value={name}
          onChange={(event) => {
            setName(event.target.value)
            scheduleInfoSave()
          }}
          onBlur={() => void flushInfo()}
          placeholder={kind === 'explore' ? '探索名称' : kind === 'home' ? '家的名字' : '社区名称'}
          maxLength={40}
        />
      </label>
      <label className="hc-field">
        {kind === 'home' ? '个性签名' : '简介'}
        <textarea
          className="hc-textarea"
          value={intro}
          onChange={(event) => {
            setIntro(event.target.value)
            scheduleInfoSave()
          }}
          onBlur={() => void flushInfo()}
          placeholder={
            kind === 'explore'
              ? '一两句话介绍探索页'
              : kind === 'home'
                ? '写一句签名，与「编辑资料」里的个性签名同步'
                : '一两句话介绍这个社区'
          }
          rows={3}
          maxLength={300}
        />
      </label>
      {kind === 'community' ? (
        <>
          <label className="hc-field">
            可见性
            <select
              className="hc-input"
              value={visibility}
              onChange={(event) => {
                const next = event.target.value as 'private' | 'unlisted' | 'public'
                const nextDiscoverable = next === 'public' ? discoverable : false
                setVisibility(next)
                setDiscoverable(nextDiscoverable)
                void flushInfo({ visibility: next, discoverable: nextDiscoverable })
              }}
            >
              <option value="private">私密（只有成员可见）</option>
              <option value="unlisted">非公开（知道地址的人可申请）</option>
              <option value="public">公开（公开内容进入探索）</option>
            </select>
          </label>
          {visibility === 'public' ? (
            <label
              className="hc-checkbox-row"
              style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '6px 0 10px', fontSize: 13 }}
            >
              <input
                type="checkbox"
                checked={discoverable}
                onChange={(event) => {
                  const checked = event.target.checked
                  setDiscoverable(checked)
                  void flushInfo({ discoverable: checked })
                }}
              />
              <span>允许在社区广场与探索中推荐展示</span>
            </label>
          ) : (
            <p className="hc-hint" style={{ marginBottom: 8 }}>
              将可见性设为「公开」后，可开启社区广场推荐展示。
            </p>
          )}
        </>
      ) : kind === 'home' ? (
        <label className="hc-field">
          可见性
          <select
            className="hc-input"
            value={visibility}
            onChange={(event) => {
              const next = event.target.value as HomeVisibility
              setVisibility(next)
              void flushInfo({ visibility: next })
            }}
          >
            <option value="self">仅自己（只有你能看）</option>
            <option value="friends">朋友可见（私友能看，不能写）</option>
            <option value="public">公开（不限于朋友）</option>
          </select>
        </label>
      ) : null}
      {kind === 'explore' ? (
        <p className="hc-hint">探索页对所有访客公开，不能改成私有 · 改动即时自动保存。</p>
      ) : null}
      {kind === 'community' ? <p className="hc-hint">地址创建后不可修改 · 改动即时自动保存。</p> : null}
      {kind === 'home' ? (
        <p className="hc-hint">地址是 /h/{space.slug}，跟随 HC号，不可修改 · 改动即时自动保存。</p>
      ) : null}
    </section>
  )

  const avatarForm = (
    <section>
      <h2 className="hc-section-title">社区头像</h2>
      <div className="hc-profile-avatar-row">
        <Avatar name={name || space.name} color={primary} image={avatarImage} size={56} />
        <div className="hc-profile-avatar-actions">
          <input
            ref={avatarRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            hidden
            onChange={(event) => void uploadAvatar(event.target.files?.[0])}
          />
          <button
            type="button"
            className="hc-text-button"
            disabled={busy !== ''}
            onClick={() => avatarRef.current?.click()}
          >
            {busy === 'avatar' ? '处理中…' : avatarImage ? '换一张' : '上传社区头像'}
          </button>
          {avatarImage ? (
            <button
              type="button"
              className="hc-text-button"
              disabled={busy !== ''}
              onClick={() => void removeAvatar()}
            >
              移除图片
            </button>
          ) : null}
        </div>
      </div>
      <p className="hc-hint">显示在切换器、消息列表和主页头部。</p>
    </section>
  )

  const themeForm = (
    <section>
      <h2 className="hc-section-title">主题</h2>
      <label className="hc-field">
        主题色
        <span className="hc-color-row">
          <input
            className="hc-color-input"
            type="color"
            value={primary}
            onChange={(event) => handlePrimaryChange(event.target.value)}
            aria-label="主题色"
          />
          <span className="hc-color-value">{primary}</span>
        </span>
      </label>
      <p className="hc-hint">
        {kind === 'home'
          ? '选择后即时自动保存 · 家的头像与名字在「我的 → 编辑资料」修改。'
          : '选择后即时自动保存。'}
      </p>
    </section>
  )

  const styleForm = (
    <section>
      <h2 className="hc-section-title">社区主页样式</h2>
      <label className="hc-field">
        样式
        <select
          className="hc-input"
          value={homeStyle}
          onChange={(event) => handleHomeStyleChange(event.target.value === 'hc' ? 'hc' : 'standard')}
        >
          <option value="standard">标准卡片</option>
          <option value="hc">HC 满版（宽屏三列，内容撑满）</option>
        </select>
      </label>
      <p className="hc-hint">切换后即时生效 · HC 满版让社区主页撑满宽度，博客流用三列卡片。</p>
    </section>
  )

  const forms = { info: infoForm, avatar: avatarForm, theme: themeForm, style: styleForm }

  return (
    <div
      className={
        inline
          ? 'hc-settings hc-settings-appearance hc-settings-appearance-inline'
          : 'hc-settings hc-settings-appearance'
      }
      ref={appearanceRef}
    >
      <button
        id={triggerId}
        ref={triggerRef}
        className="hc-appearance-trigger"
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          if (!open) setActiveSection('info')
          setOpen(!open)
        }}
      >
        基础设置
        <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none">
          <path d="m2.5 4.5 3.5 3 3.5-3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <div id={panelId} className="hc-card hc-appearance-popover" role="region" aria-labelledby={triggerId} hidden={!open}>
        {open ? (
          <>
            <div className="hc-appearance-sections" role="group" aria-label="基础设置分类">
              {appearanceSections
                .filter((section) => !section.communityOnly || kind === 'community')
                .map((section) => (
                  <button
                    key={section.id}
                    type="button"
                    aria-pressed={activeSection === section.id}
                    onClick={() => setActiveSection(section.id)}
                  >
                    {section.label}
                  </button>
                ))}
            </div>
            {forms[activeSection]}
            {busy ? (
              <p className="hc-hint" role="status">
                正在自动保存…
              </p>
            ) : message ? (
              <p className="hc-hint" role="status">
                {message}
              </p>
            ) : null}
            {error ? (
              <p className="hc-error" role="alert">
                {error}
              </p>
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  )
}
