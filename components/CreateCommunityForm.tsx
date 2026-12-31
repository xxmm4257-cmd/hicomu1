'use client'

import { useRef, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import {
  MAX_TEMPLATE_BYTES,
  parseTemplate,
  type Template,
} from '@/lib/templates'

const SLUG_RE = /^[a-z0-9-]{3,32}$/

const PRIMARY_TEMPLATES = [
  {
    id: 'standard',
    name: '群聊 + 动态',
    desc: '聊天和日常动态',
  },
  {
    id: 'blank',
    name: '纯群聊',
    desc: '先开个群，其他以后再加',
  },
  {
    id: 'hc',
    name: '综合小站',
    desc: '博客、问答、小程序和群聊',
  },
] as const

const EXTRA_TEMPLATES = [
  { id: 'blog', name: '博客社区', desc: '群聊 + 动态 + 博客' },
  { id: 'qa', name: '问答社区', desc: '群聊 + 动态 + 问答' },
] as const

const VISIBILITY_OPTIONS = [
  { value: 'private', label: '私密', desc: '仅成员可见' },
  { value: 'unlisted', label: '非公开', desc: '凭地址或邀请码' },
  { value: 'public', label: '公开', desc: '可展示在探索页' },
] as const

function randomShortSlug(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789'
  let out = 'c-'
  for (let i = 0; i < 6; i++) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)]
  }
  return out
}

function autoSlugFromName(name: string): string {
  const ascii = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
  if (ascii.length >= 3 && SLUG_RE.test(ascii)) return ascii
  return randomShortSlug()
}

async function errorText(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { message?: unknown }
    if (typeof data.message === 'string' && data.message) return data.message
  } catch {
    // Non-JSON body — keep the fallback.
  }
  return fallback
}

/**
 * Lightweight community creation flow:
 * Type a name, pick a starter card, and click Create — slug auto-generates and
 * power-user fields (custom slug, extra presets, JSON template import) stay tucked
 * cleanly inside Advanced Settings.
 */
export function CreateCommunityForm() {
  const [name, setName] = useState('')
  const [customSlug, setCustomSlug] = useState('')
  const [intro, setIntro] = useState('')
  const [visibility, setVisibility] = useState<'private' | 'unlisted' | 'public'>('private')
  const [templateId, setTemplateId] = useState<string>('standard')
  const [imported, setImported] = useState<Template | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const fileRef = useRef<HTMLInputElement | null>(null)
  const router = useRouter()

  const filled = name.trim() !== ''
  const extraSelected = EXTRA_TEMPLATES.find((item) => item.id === templateId)

  async function loadTemplate(file: File | undefined) {
    setError('')
    if (!file) return
    if (file.size > MAX_TEMPLATE_BYTES) {
      setError('模板文件过大（上限 64KB）')
      return
    }
    try {
      const parsed = parseTemplate(JSON.parse(await file.text()) as unknown)
      setImported(parsed)
    } catch {
      setImported(null)
      setError('模板格式不正确')
    }
  }

  async function postCreate(slugToUse: string) {
    return fetch('/api/communities', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: name.trim(),
        slug: slugToUse,
        intro: intro.trim(),
        visibility,
        templateId,
        ...(imported ? { template: imported } : {}),
      }),
    })
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || !filled) return
    const manualSlug = customSlug.trim()
    if (manualSlug && !SLUG_RE.test(manualSlug)) {
      setError('社区地址需为 3-32 位小写字母、数字或连字符')
      return
    }
    setError('')
    setBusy(true)
    try {
      let targetSlug = manualSlug || autoSlugFromName(name)
      let res = await postCreate(targetSlug)
      // If an auto-generated slug happened to collide, retry once with a fresh short code.
      if (!res.ok && res.status === 409 && !manualSlug) {
        targetSlug = randomShortSlug()
        res = await postCreate(targetSlug)
      }
      if (!res.ok) {
        setError(await errorText(res, '创建失败，请稍后再试'))
        return
      }
      const data = (await res.json()) as { community?: { id?: unknown; slug?: unknown } }
      const created = data.community
      if (!created || typeof created.id !== 'string' || typeof created.slug !== 'string') {
        setError('创建失败：响应异常')
        return
      }
      try {
        await fetch('/api/prefs/current-community', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ spaceId: created.id }),
        })
      } catch {
        // The cookie is a convenience only.
      }
      router.push(`/c/${created.slug}`)
      router.refresh()
    } catch {
      setError('网络异常，请稍后再试')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="hc-card hc-new-comm-card">
      <h2 className="hc-section-title">创建社区</h2>
      <form className="hc-form hc-new-comm-form" onSubmit={submit}>
        <label className="hc-field">
          社区名称
          <input
            className="hc-input"
            value={name}
            onChange={(event) => {
              setName(event.target.value)
              if (error) setError('')
            }}
            placeholder="例如：深蓝小站"
            maxLength={40}
          />
        </label>

        <label className="hc-field">
          一句介绍
          <input
            className="hc-input"
            value={intro}
            onChange={(event) => setIntro(event.target.value)}
            placeholder="用一句话介绍这里（可留空）"
            maxLength={300}
          />
        </label>

        <div className="hc-field">
          <div className="hc-new-comm-label-row">
            <span>初始形态</span>
            {imported ? (
              <span className="hc-new-comm-override-pill">
                已导入「{imported.name}」
                <button
                  type="button"
                  className="hc-new-comm-override-clear"
                  onClick={() => setImported(null)}
                  aria-label="取消导入模板"
                >
                  ×
                </button>
              </span>
            ) : extraSelected ? (
              <span className="hc-new-comm-override-pill">
                已选：{extraSelected.name}
              </span>
            ) : null}
          </div>
          <div className="hc-new-comm-cards" role="radiogroup" aria-label="初始形态">
            {PRIMARY_TEMPLATES.map((tpl) => {
              const selected = !imported && templateId === tpl.id
              return (
                <button
                  key={tpl.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={Boolean(imported)}
                  className={`hc-new-comm-choice${selected ? ' is-selected' : ''}`}
                  onClick={() => setTemplateId(tpl.id)}
                >
                  <span className="hc-new-comm-choice-title">{tpl.name}</span>
                  <span className="hc-new-comm-choice-desc">{tpl.desc}</span>
                </button>
              )
            })}
          </div>
        </div>

        <div className="hc-field">
          <span>可见性</span>
          <div className="hc-new-comm-vis" role="radiogroup" aria-label="可见性">
            {VISIBILITY_OPTIONS.map((opt) => {
              const selected = visibility === opt.value
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className={`hc-new-comm-choice hc-new-comm-choice-compact${selected ? ' is-selected' : ''}`}
                  onClick={() => setVisibility(opt.value)}
                >
                  <span className="hc-new-comm-choice-title">{opt.label}</span>
                  <span className="hc-new-comm-choice-desc">{opt.desc}</span>
                </button>
              )
            })}
          </div>
        </div>

        <details className="hc-new-comm-adv">
          <summary className="hc-new-comm-adv-summary">
            高级设置（自定义地址 / 更多模板 / 导入 JSON）
          </summary>
          <div className="hc-new-comm-adv-body">
            <label className="hc-field">
              自定义社区地址（留空自动生成）
              <span className="hc-slug-row">
                <span className="hc-slug-prefix">/c/</span>
                <input
                  className="hc-input"
                  value={customSlug}
                  onChange={(event) => {
                    setCustomSlug(event.target.value.toLowerCase())
                    if (error) setError('')
                  }}
                  placeholder="自动生成短地址，如 c-k8m2x9"
                  maxLength={32}
                  autoCapitalize="none"
                  spellCheck={false}
                />
              </span>
              <span className="hc-hint">3-32 位小写字母、数字或连字符，创建后不可修改。</span>
            </label>

            <div className="hc-field">
              <span>更多模板预设</span>
              <div className="hc-new-comm-extra-row">
                {EXTRA_TEMPLATES.map((tpl) => {
                  const selected = !imported && templateId === tpl.id
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      disabled={Boolean(imported)}
                      className={`hc-new-comm-pill-btn${selected ? ' is-selected' : ''}`}
                      onClick={() => setTemplateId(tpl.id)}
                    >
                      {tpl.name} · {tpl.desc}
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="hc-field">
              <span>导入模板文件（可选）</span>
              <div className="hc-new-comm-import-row">
                <input
                  ref={fileRef}
                  type="file"
                  accept="application/json,.json"
                  hidden
                  onChange={(event) => {
                    void loadTemplate(event.target.files?.[0])
                    event.target.value = ''
                  }}
                />
                <button
                  type="button"
                  className="hc-new-comm-pill-btn"
                  onClick={() => fileRef.current?.click()}
                >
                  {imported ? `更换模板（${imported.name}）` : '选择模板 JSON'}
                </button>
                {imported ? (
                  <button
                    type="button"
                    className="hc-text-button"
                    onClick={() => setImported(null)}
                  >
                    取消导入
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        </details>

        {error ? (
          <p className="hc-error" role="alert">
            {error}
          </p>
        ) : null}

        <div className="hc-new-comm-foot">
          <button
            className="hc-button hc-new-comm-submit"
            type="submit"
            disabled={busy || !filled}
          >
            {busy ? '创建中…' : '创建社区'}
          </button>
          <span className="hc-hint">公开社区里，每条内容也可以单独设成仅成员可见。</span>
        </div>
      </form>
    </section>
  )
}
