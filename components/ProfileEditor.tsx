'use client'

import { useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Avatar } from './Avatar'
import { compressAvatarImage } from '@/lib/image-compress'
import { normalizeUserTag, USER_TAG_MAX_LEN, USER_TAGS_MAX } from '@/lib/user-tags'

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
 * One place to edit the identity every surface reads: display name, avatar colour and
 * an uploaded avatar image. The image is compressed client-side (512px / ~256KB) and
 * stored globally under /api/avatars; the colour is the fallback when no image is set.
 */
export function ProfileEditor({
  initial,
}: {
  initial: {
    username: string
    displayName: string
    avatarColor: string
    avatarImage: string | null
    signature: string
    tags: string[]
  }
}) {
  const [displayName, setDisplayName] = useState(initial.displayName)
  const [avatarColor, setAvatarColor] = useState(initial.avatarColor)
  const [avatarImage, setAvatarImage] = useState<string | null>(initial.avatarImage)
  const [signature, setSignature] = useState(initial.signature)
  const [tags, setTags] = useState<string[]>(initial.tags)
  const [tagDraft, setTagDraft] = useState('')
  const [suggestOpen, setSuggestOpen] = useState(false)
  const [suggestions, setSuggestions] = useState<Array<{ text: string; origin: 'site' | 'preset' }>>([])
  const [loadingSuggest, setLoadingSuggest] = useState(false)

  async function rollSuggestions(excludeList: string[]) {
    if (loadingSuggest) return
    setLoadingSuggest(true)
    try {
      const qs = new URLSearchParams({ limit: '6' })
      if (excludeList.length > 0) qs.set('exclude', excludeList.join(','))
      const res = await fetch(`/api/tags/pool?${qs.toString()}`, { cache: 'no-store' })
      if (!res.ok) return
      const data = (await res.json()) as {
        tags?: Array<{ text?: unknown; origin?: unknown }>
      }
      if (Array.isArray(data.tags)) {
        setSuggestions(
          data.tags
            .filter((t): t is { text: string; origin: 'site' | 'preset' } => typeof t?.text === 'string')
            .map((t) => ({ text: t.text, origin: t.origin === 'site' ? 'site' : 'preset' })),
        )
      }
    } catch {
      // Non-fatal
    } finally {
      setLoadingSuggest(false)
    }
  }

  function pickSuggestion(text: string) {
    const normalized = normalizeUserTag(text)
    if (!normalized) return
    if (tags.length >= USER_TAGS_MAX) {
      setError(`最多添加 ${USER_TAGS_MAX} 个个人 tag`)
      return
    }
    if (tags.some((item) => item.toLowerCase() === normalized.toLowerCase())) return
    setError('')
    setTags((prev) => [...prev, normalized])
    setSuggestions((prev) => prev.filter((item) => item.text.toLowerCase() !== normalized.toLowerCase()))
  }
  const [busy, setBusy] = useState<'image' | 'save' | 'remove' | null>(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const fileRef = useRef<HTMLInputElement | null>(null)
  const router = useRouter()

  async function upload(file: File | undefined) {
    if (!file || busy) return
    setError('')
    setMessage('')
    setBusy('image')
    try {
      const prepared = await compressAvatarImage(file)
      const form = new FormData()
      form.append('file', prepared)
      const res = await fetch('/api/avatars', { method: 'POST', body: form })
      if (!res.ok) {
        setError(await errorText(res, '头像上传失败'))
        return
      }
      const data = (await res.json()) as { url?: unknown }
      if (typeof data.url !== 'string') {
        setError('头像上传失败')
        return
      }
      setAvatarImage(data.url)
      setMessage('头像已更新')
      router.refresh()
    } catch (cause) {
      setError((cause as Error).message === 'too_large' ? '图片太大，换一张试试' : '有图片处理失败，换一张试试')
    } finally {
      setBusy(null)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  async function removeImage() {
    if (busy) return
    setError('')
    setMessage('')
    setBusy('remove')
    try {
      const res = await fetch('/api/avatars', { method: 'DELETE' })
      if (!res.ok) {
        setError(await errorText(res, '移除失败，请稍后再试'))
        return
      }
      setAvatarImage(null)
      setMessage('已恢复为颜色头像')
      router.refresh()
    } catch {
      setError('网络异常，请稍后再试')
    } finally {
      setBusy(null)
    }
  }

  function addTagDraft() {
    const normalized = normalizeUserTag(tagDraft)
    if (!normalized) return
    if (tags.length >= USER_TAGS_MAX) {
      setError(`最多添加 ${USER_TAGS_MAX} 个个人 tag`)
      return
    }
    if (tags.some((item) => item.toLowerCase() === normalized.toLowerCase())) {
      setError('已经有这个 tag 了')
      return
    }
    setError('')
    setTags((prev) => [...prev, normalized])
    setTagDraft('')
  }

  async function save() {
    if (busy || !displayName.trim()) return
    setError('')
    setMessage('')
    setBusy('save')
    try {
      const pending = normalizeUserTag(tagDraft)
      const nextTags =
        pending &&
        tags.length < USER_TAGS_MAX &&
        !tags.some((item) => item.toLowerCase() === pending.toLowerCase())
          ? [...tags, pending]
          : tags
      const res = await fetch('/api/auth/me', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ displayName, avatarColor, signature, tags: nextTags }),
      })
      if (!res.ok) {
        setError(await errorText(res, '保存失败，请稍后再试'))
        return
      }
      setTags(nextTags)
      setTagDraft('')
      setMessage('资料已保存')
      router.refresh()
    } catch {
      setError('网络异常，请稍后再试')
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="hc-card hc-profile-editor">
      <div className="hc-profile-avatar-row">
        <Avatar
          name={displayName || initial.username}
          color={avatarColor}
          image={avatarImage}
          size={56}
          href={`/h/${initial.username}`}
        />
        <div className="hc-profile-avatar-actions">
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            hidden
            onChange={(event) => void upload(event.target.files?.[0])}
          />
          <button
            type="button"
            className="hc-text-button"
            disabled={busy !== null}
            onClick={() => fileRef.current?.click()}
          >
            {busy === 'image' ? '处理中…' : avatarImage ? '换一张' : '上传头像'}
          </button>
          {avatarImage ? (
            <button
              type="button"
              className="hc-text-button"
              disabled={busy !== null}
              onClick={() => void removeImage()}
            >
              {busy === 'remove' ? '移除中…' : '移除图片'}
            </button>
          ) : null}
        </div>
      </div>
      <p className="hc-hint">不传图片的话，就用底色和名字首字。</p>

      <label className="hc-field">
        HC号
        <input className="hc-input hc-readonly" value={initial.username} readOnly aria-readonly="true" />
      </label>
      <label className="hc-field">
        用户名
        <input
          className="hc-input"
          value={displayName}
          maxLength={32}
          onChange={(event) => setDisplayName(event.target.value)}
          placeholder="别人看到的名字"
        />
      </label>
      <label className="hc-field">
        个性签名
        <textarea
          className="hc-textarea"
          value={signature}
          maxLength={200}
          rows={2}
          onChange={(event) => setSignature(event.target.value)}
          placeholder="写一句签名，会同步显示在你的家和串门门牌上"
        />
      </label>
      <label className="hc-field">
        头像颜色
        <span className="hc-profile-color-row">
          <input
            className="hc-color-input"
            type="color"
            value={avatarColor}
            onChange={(event) => setAvatarColor(event.target.value)}
            aria-label="头像颜色"
          />
          <span className="hc-color-value">{avatarColor}</span>
        </span>
      </label>
      <div className="hc-field">
        <span>个人 tag（{tags.length}/{USER_TAGS_MAX}）</span>
        <div className="hc-profile-tags">
          {tags.map((tag) => (
            <span key={tag} className="hc-me-tag-chip is-always-removable">
              <span className="hc-me-tag-hash" aria-hidden="true">#</span>
              <span className="hc-me-tag-text">{tag}</span>
              <button
                type="button"
                className="hc-me-tag-remove"
                onClick={() => setTags((prev) => prev.filter((item) => item !== tag))}
                aria-label={`移除个人 tag ${tag}`}
              >
                ×
              </button>
            </span>
          ))}
        </div>
        {tags.length < USER_TAGS_MAX ? (
          <>
            <div className="hc-profile-tag-input-row">
              <input
                className="hc-input"
                value={tagDraft}
                maxLength={USER_TAG_MAX_LEN}
                placeholder="输入自定义 tag，回车添加"
                onChange={(event) => setTagDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    addTagDraft()
                  }
                }}
              />
              <button
                type="button"
                className="hc-text-button"
                disabled={!normalizeUserTag(tagDraft)}
                onClick={addTagDraft}
              >
                添加
              </button>
            </div>
            <div className="hc-profile-tag-suggest">
              {!suggestOpen ? (
                <button
                  type="button"
                  className="hc-tag-suggest-toggle"
                  onClick={() => {
                    setSuggestOpen(true)
                    if (suggestions.length === 0) void rollSuggestions(tags)
                  }}
                >
                  摇几个站内参考词 →
                </button>
              ) : (
                <div className="hc-profile-tag-suggest-box">
                  <div className="hc-tag-suggest-list">
                    {suggestions.map((item) => (
                      <button
                        key={item.text}
                        type="button"
                        className="hc-tag-suggest-chip"
                        onClick={() => pickSuggestion(item.text)}
                      >
                        <span aria-hidden="true">+</span>
                        <span>{item.text}</span>
                      </button>
                    ))}
                  </div>
                  <div className="hc-profile-tag-suggest-actions">
                    <button
                      type="button"
                      className="hc-tag-suggest-reroll"
                      disabled={loadingSuggest}
                      onClick={() => void rollSuggestions([...tags, ...suggestions.map((s) => s.text)])}
                    >
                      {loadingSuggest ? '摇词中…' : '换一批'}
                    </button>
                    <button
                      type="button"
                      className="hc-tag-suggest-reroll"
                      onClick={() => setSuggestOpen(false)}
                    >
                      收起
                    </button>
                  </div>
                </div>
              )}
            </div>
          </>
        ) : null}
        <p className="hc-hint">
          写几个代表自己的词，最多 {USER_TAGS_MAX} 个。
        </p>
      </div>
      <p className="hc-hint">HC号不可修改；用户名全站唯一。</p>
      {error ? (
        <p className="hc-error" role="alert">
          {error}
        </p>
      ) : null}
      {message ? <p className="hc-hint hc-hint-strong">{message}</p> : null}
      <button
        className="hc-button"
        type="button"
        disabled={busy !== null || !displayName.trim()}
        onClick={() => void save()}
      >
        {busy === 'save' ? '保存中…' : '保存资料'}
      </button>
    </section>
  )
}
