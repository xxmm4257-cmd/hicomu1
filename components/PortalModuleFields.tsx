'use client'

import type { ReactNode } from 'react'
import { isCommunityPluginId } from '@/lib/plugin-catalog'
import { SPACE_HEADER_STYLES, spaceHeaderConfig } from '@/lib/space-header'
import { MAX_TEXT_BLOCK_LENGTH, TEXT_BLOCK_ALIGNS, TEXT_BLOCK_SIZES, textBlockConfig } from '@/lib/text-block'
import { MAX_IMAGE_ALT, MAX_IMAGE_CAPTION, imageBlockConfig } from '@/lib/image-block'
import { MAX_MUSIC_ARTIST, MAX_MUSIC_TITLE, musicBlockConfig } from '@/lib/music-block'
import { isAudioMediaUrl, isCommunityMediaUrl } from '@/lib/media-url'
import { MAX_MODULE_TITLE, MAX_PORTAL_LIMIT, clampPortalLimit, moduleModesFor } from '@/lib/portal-modules'
import type { PluginManifest, PortalModule, PortalModuleMode, SpaceKind } from '@/lib/types'
import { SchemaForm } from './SchemaForm'

const ALIGN_LABEL: Record<string, string> = { left: '左对齐', center: '居中', right: '右对齐' }
const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i
const ICON_COLOR_SWATCHES = [
  { label: '琥珀', hex: '#d97706' },
  { label: '天蓝', hex: '#0284c7' },
  { label: '翠绿', hex: '#059669' },
  { label: '玫红', hex: '#e11d48' },
  { label: '紫罗兰', hex: '#7c3aed' },
] as const

export function PortalModuleFields({ draft: module, plugin, kind, apiBase, spaceId, uploading, update, onUpload, expertEditor }: {
  draft: PortalModule
  plugin: PluginManifest
  kind: SpaceKind
  apiBase: string
  spaceId: string
  uploading: boolean
  update: (patch: (current: PortalModule) => PortalModule) => void
  onUpload: (kind: 'image' | 'audio', file: File | undefined) => void
  expertEditor?: ReactNode
}) {
  const headerConfig = spaceHeaderConfig(module.config)
  const textConfig = textBlockConfig(module.config)
  const imageConfig = imageBlockConfig(module.config)
  const musicConfig = musicBlockConfig(module.config)
  const streamLayout = module.config.layout === 'grid' ? 'grid' : 'list'
  const supportsIconColor =
    module.mode === 'entry' ||
    module.mode === 'stream' ||
    module.mode === 'chat' ||
    isCommunityPluginId(plugin.id)
  const customIconColor =
    typeof module.config.iconColor === 'string' && HEX_COLOR_RE.test(module.config.iconColor)
      ? module.config.iconColor
      : null
  function setIconColor(nextHex: string | null) {
    update((current) => {
      const next = { ...current.config }
      if (nextHex && HEX_COLOR_RE.test(nextHex)) next.iconColor = nextHex
      else delete next.iconColor
      return { ...current, config: next }
    })
  }
  return (
    <>
    {module.mode !== 'header' &&
    module.mode !== 'image' &&
    module.mode !== 'music' &&
    module.mode !== 'explore' ? (
      <label className="hc-field">
        标题
        <input
          className="hc-input"
          value={module.title ?? ''}
          maxLength={MAX_MODULE_TITLE}
          placeholder={module.mode === 'text' ? '小标题（可选）' : plugin.name}
          onChange={(event) =>
            update((current) => ({
              ...current,
              ...(event.target.value ? { title: event.target.value } : { title: undefined }),
            }))
          }
        />
      </label>
    ) : null}

    {module.mode === 'text' ? (
      <>
        <label className="hc-field hc-studio-text-field">
          文字
          <textarea
            className="hc-textarea"
            rows={5}
            maxLength={MAX_TEXT_BLOCK_LENGTH}
            placeholder="写一段固定文字，换行会保留"
            value={typeof module.config.text === 'string' ? module.config.text : ''}
            onChange={(event) =>
              update((current) => ({
                ...current,
                config: { ...current.config, text: event.target.value },
              }))
            }
          />
        </label>
        <label className="hc-field">
          对齐
          <select
            className="hc-input"
            value={textConfig.align}
            onChange={(event) =>
              update((current) => ({
                ...current,
                config: { ...current.config, align: event.target.value },
              }))
            }
          >
            {TEXT_BLOCK_ALIGNS.map((value) => (
              <option key={value} value={value}>
                {ALIGN_LABEL[value]}
              </option>
            ))}
          </select>
        </label>
        <label className="hc-field">
          字号
          <select
            className="hc-input"
            value={textConfig.size}
            onChange={(event) =>
              update((current) => ({
                ...current,
                config: { ...current.config, size: Number(event.target.value) },
              }))
            }
          >
            {[...new Set([...TEXT_BLOCK_SIZES, textConfig.size])]
              .sort((a, b) => a - b)
              .map((value) => (
                <option key={value} value={value}>
                  {value}px
                </option>
              ))}
          </select>
        </label>
        <label className="hc-checkbox">
          <input
            type="checkbox"
            checked={Boolean(textConfig.color)}
            onChange={(event) =>
              update((current) => ({
                ...current,
                config: {
                  ...current.config,
                  color: event.target.checked
                    ? (textConfig.color ?? '#3b82f6')
                    : null,
                },
              }))
            }
          />
          自定义颜色
        </label>
        {textConfig.color ? (
          <input
            className="hc-color-input"
            type="color"
            value={textConfig.color}
            aria-label="文字颜色"
            onChange={(event) =>
              update((current) => ({
                ...current,
                config: { ...current.config, color: event.target.value },
              }))
            }
          />
        ) : null}
      </>
    ) : null}

    {module.mode === 'image' ? (
      <>
        {isCommunityMediaUrl(imageConfig.src, spaceId) ? (
          <img className="hc-image-block-preview" src={imageConfig.src} alt="" />
        ) : (
          <p className="hc-hint">还没有图片。</p>
        )}
        <label className="hc-field hc-studio-text-field">
          上传图片
          <input
            className="hc-input"
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            disabled={uploading}
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              void onUpload('image', file)
            }}
          />
        </label>
        {isCommunityMediaUrl(imageConfig.src, spaceId) ? (
          <button
            className="hc-text-button"
            type="button"
            onClick={() =>
              update((current) => ({
                ...current,
                config: { ...current.config, src: null },
              }))
            }
          >
            移除图片
          </button>
        ) : null}
        <label className="hc-field">
          说明
          <input
            className="hc-input"
            value={imageConfig.caption}
            maxLength={MAX_IMAGE_CAPTION}
            placeholder="图片下方的说明（可选）"
            onChange={(event) =>
              update((current) => ({
                ...current,
                config: { ...current.config, caption: event.target.value },
              }))
            }
          />
        </label>
        <label className="hc-field">
          替代文字
          <input
            className="hc-input"
            value={imageConfig.alt}
            maxLength={MAX_IMAGE_ALT}
            placeholder="图片加载失败时显示（可选）"
            onChange={(event) =>
              update((current) => ({
                ...current,
                config: { ...current.config, alt: event.target.value },
              }))
            }
          />
        </label>
      </>
    ) : null}

    {module.mode === 'music' ? (
      <>
        {isAudioMediaUrl(musicConfig.src, spaceId) ? (
          <audio
            className="hc-music-preview"
            controls
            preload="metadata"
            src={musicConfig.src}
          />
        ) : (
          <p className="hc-hint">还没有上传音乐。</p>
        )}
        <label className="hc-field hc-studio-text-field">
          上传音乐
          <input
            className="hc-input"
            type="file"
            accept="audio/mpeg,audio/mp4,audio/ogg,audio/wav,audio/flac,.mp3,.m4a,.ogg,.wav,.flac"
            disabled={uploading}
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              void onUpload('audio', file)
            }}
          />
        </label>
        <label className="hc-field">
          曲名
          <input
            className="hc-input"
            value={musicConfig.title}
            maxLength={MAX_MUSIC_TITLE}
            placeholder="播放器标题（可选）"
            onChange={(event) =>
              update((current) => ({
                ...current,
                config: { ...current.config, title: event.target.value },
              }))
            }
          />
        </label>
        <label className="hc-field">
          作者
          <input
            className="hc-input"
            value={musicConfig.artist}
            maxLength={MAX_MUSIC_ARTIST}
            placeholder="歌手 / 作者（可选）"
            onChange={(event) =>
              update((current) => ({
                ...current,
                config: { ...current.config, artist: event.target.value },
              }))
            }
          />
        </label>
        {isAudioMediaUrl(musicConfig.src, spaceId) ? (
          <button
            className="hc-text-button"
            type="button"
            onClick={() =>
              update((current) => ({
                ...current,
                config: { ...current.config, src: null },
              }))
            }
          >
            移除音乐
          </button>
        ) : null}
      </>
    ) : null}

    {isCommunityPluginId(plugin.id) ? (
      <div className="hc-studio-custom-settings">
        <label className="hc-field">
          呈现形态
          <select
            className="hc-input"
            value={module.mode}
            onChange={(event) =>
              update((current) => ({
                ...current,
                mode: event.target.value as PortalModuleMode,
              }))
            }
          >
            <option value="widget">直接嵌入</option>
            <option value="entry">跳转入口</option>
          </select>
        </label>
        {module.mode === 'widget' ? (
          <>
            <label className="hc-checkbox">
              <input
                type="checkbox"
                checked={module.config.hideTitle === true}
                onChange={(event) =>
                  update((current) => ({
                    ...current,
                    config: { ...current.config, hideTitle: event.target.checked },
                  }))
                }
              />
              隐藏外层标题框
            </label>
            <label className="hc-field">
              沙箱高度 (px，留空自适应)
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input
                  className="hc-input"
                  type="number"
                  min={80}
                  max={1600}
                  step={10}
                  placeholder="自适应"
                  value={
                    typeof module.config.widgetHeight === 'number' &&
                    module.config.widgetHeight > 0
                      ? module.config.widgetHeight
                      : ''
                  }
                  onChange={(event) => {
                    const raw = event.target.value.trim()
                    const parsed = raw ? Number(raw) : NaN
                    update((current) => {
                      const next = { ...current.config }
                      if (Number.isFinite(parsed) && parsed > 0) {
                        next.widgetHeight = Math.max(80, Math.min(1600, Math.round(parsed)))
                      } else {
                        delete next.widgetHeight
                      }
                      return { ...current, config: next }
                    })
                  }}
                />
                {typeof module.config.widgetHeight === 'number' &&
                module.config.widgetHeight > 0 ? (
                  <button
                    type="button"
                    className="hc-text-button"
                    onClick={() =>
                      update((current) => {
                        const next = { ...current.config }
                        delete next.widgetHeight
                        return { ...current, config: next }
                      })
                    }
                  >
                    恢复自适应
                  </button>
                ) : null}
              </div>
            </label>
          </>
        ) : null}
        <SchemaForm
          schema={plugin.configSchema}
          value={module.config}
          onChange={(nextConfig) =>
            update((current) => ({
              ...current,
              config: {
                ...nextConfig,
                ...(current.config.hideTitle ? { hideTitle: true } : {}),
                ...(typeof current.config.widgetHeight === 'number' && current.config.widgetHeight > 0
                  ? { widgetHeight: current.config.widgetHeight }
                  : {}),
                ...(current.config.registeredOnly ? { registeredOnly: true } : {}),
                ...(typeof current.config.iconColor === 'string' && HEX_COLOR_RE.test(current.config.iconColor)
                  ? { iconColor: current.config.iconColor }
                  : {}),
              },
            }))
          }
          mediaUploadUrl={`${apiBase}/media`}
        />
        {expertEditor}
      </div>
    ) : null}

    {moduleModesFor(plugin.id).includes('stream') ? (
      <label className="hc-field">
        呈现
        <select
          className="hc-input"
          value={module.mode}
          onChange={(event) =>
            update((current) => ({
              ...current,
              mode: event.target.value as PortalModuleMode,
              config:
                event.target.value === 'stream' && !current.config.layout
                  ? { ...current.config, layout: 'list' }
                  : current.config,
            }))
          }
        >
          <option value="entry">入口</option>
          <option value="stream">信息流</option>
        </select>
      </label>
    ) : null}

    {module.mode === 'explore' ? (
      <label className="hc-field">
        条数
        <input
          className="hc-input"
          type="number"
          min={1}
          max={MAX_PORTAL_LIMIT}
          value={module.limit}
          onChange={(event) =>
            update((current) => ({
              ...current,
              limit: clampPortalLimit(Number(event.target.value)),
            }))
          }
        />
      </label>
    ) : null}

    {module.mode === 'stream' ? (
      <>
        <label className="hc-field">
          条数
          <input
            className="hc-input"
            type="number"
            min={1}
            max={MAX_PORTAL_LIMIT}
            value={module.limit}
            onChange={(event) =>
              update((current) => ({
                ...current,
                limit: clampPortalLimit(Number(event.target.value)),
              }))
            }
          />
        </label>
        <label className="hc-field">
          排列
          <select
            className="hc-input"
            value={streamLayout}
            onChange={(event) =>
              update((current) => ({
                ...current,
                config: { ...current.config, layout: event.target.value },
              }))
            }
          >
            <option value="list">单列列表</option>
            <option value="grid">双列卡片</option>
          </select>
        </label>
      </>
    ) : null}

    {module.mode === 'header' ? (
      <>
        <label className="hc-field">
          样式
          <select
            className="hc-input"
            value={headerConfig.style}
            onChange={(event) =>
              update((current) => ({
                ...current,
                config: { ...current.config, style: event.target.value },
              }))
            }
          >
            {SPACE_HEADER_STYLES.map((value) => (
              <option key={value} value={value}>
                {value === 'hero' ? '大横幅' : value === 'hc' ? 'HC 品牌条' : '简洁'}
              </option>
            ))}
          </select>
        </label>
        <label className="hc-checkbox">
          <input
            type="checkbox"
            checked={headerConfig.showIntro}
            onChange={(event) =>
              update((current) => ({
                ...current,
                config: { ...current.config, showIntro: event.target.checked },
              }))
            }
          />
          显示简介
        </label>
        {kind === 'community' ? (
          <label className="hc-checkbox">
            <input
              type="checkbox"
              checked={headerConfig.showMemberCount}
              onChange={(event) =>
                update((current) => ({
                  ...current,
                  config: { ...current.config, showMemberCount: event.target.checked },
                }))
              }
            />
            显示成员数
          </label>
        ) : null}
        <label className="hc-checkbox">
          <input
            type="checkbox"
            checked={headerConfig.showCompose}
            onChange={(event) =>
              update((current) => ({
                ...current,
                config: { ...current.config, showCompose: event.target.checked },
              }))
            }
          />
          显示写文章入口
        </label>
      </>
    ) : null}

    {kind === 'explore' ? (
      <label className="hc-checkbox">
        <input
          type="checkbox"
          checked={module.config.registeredOnly === true}
          onChange={(event) =>
            update((current) => ({
              ...current,
              config: { ...current.config, registeredOnly: event.target.checked },
            }))
          }
        />
        仅注册用户可预览（未登录隐藏）
      </label>
    ) : null}

    {supportsIconColor ? (
      <div className="hc-field hc-studio-text-field">
        <span>图标配色</span>
        <div className="hc-icon-color-row">
          <button
            type="button"
            className={`hc-icon-color-auto${!customIconColor ? ' hc-icon-color-auto-active' : ''}`}
            aria-pressed={!customIconColor}
            onClick={() => setIconColor(null)}
          >
            <span className="hc-icon-swatch-dot hc-icon-swatch-community" aria-hidden="true" />
            跟随社区
          </button>
          {ICON_COLOR_SWATCHES.map((swatch) => {
            const active = customIconColor?.toLowerCase() === swatch.hex
            return (
              <button
                key={swatch.hex}
                type="button"
                className={`hc-icon-swatch${active ? ' hc-icon-swatch-active' : ''}`}
                style={{ background: swatch.hex }}
                title={swatch.label}
                aria-label={`图标配色：${swatch.label}`}
                aria-pressed={active}
                onClick={() => setIconColor(swatch.hex)}
              />
            )
          })}
          <input
            className="hc-color-input"
            type="color"
            value={customIconColor ?? '#3b82f6'}
            aria-label="自定义图标颜色"
            title="自定义颜色"
            onChange={(event) => setIconColor(event.target.value)}
          />
        </div>
      </div>
    ) : null}

    </>
  )
}
