'use client'

import { useEffect, useRef, useState } from 'react'
import { defaultConfigFromSchema } from '@/lib/community-plugin-shared'
import type {
  PluginManifest,
  PortalContentAlign,
  SpaceBackdropConfig,
  SpaceOverlayConfig,
  SpaceSkinConfig,
} from '@/lib/types'
import { SchemaForm } from './SchemaForm'

const LIGHT_GRADIENT_PRESETS = [
  { label: '默认（留白）', value: '' },
  { label: '晨雾柔和', value: 'linear-gradient(135deg, #f8fafc 0%, #e0f2fe 50%, #fce7f3 100%)' },
  { label: '暖光纸感', value: 'linear-gradient(135deg, #fff7ed 0%, #ffedd5 50%, #fecdd3 100%)' },
  { label: '林间薄雾', value: 'linear-gradient(135deg, #ecfdf5 0%, #d1fae5 50%, #e0f2fe 100%)' },
  { label: '晴空淡紫', value: 'linear-gradient(135deg, #eef2ff 0%, #e0e7ff 50%, #f5f3ff 100%)' },
]

const DARK_GRADIENT_PRESETS = [
  { label: '默认（深空底）', value: '' },
  { label: '深蓝夜幕', value: 'linear-gradient(135deg, #0f172a 0%, #1e1b4b 50%, #312e81 100%)' },
  { label: '幽暗赛博', value: 'linear-gradient(135deg, #090d16 0%, #1a103c 55%, #0f2942 100%)' },
  { label: '暗夜暖琥珀', value: 'linear-gradient(135deg, #1b1312 0%, #281918 50%, #1f1419 100%)' },
  { label: '暮色微雾', value: 'linear-gradient(135deg, #0e1522 0%, #152238 50%, #23182b 100%)' },
  { label: '幽林夜色', value: 'linear-gradient(135deg, #0b1915 0%, #102620 50%, #0f1d29 100%)' },
]

const FONT_PRESETS = [
  { label: '系统默认', value: '' },
  { label: '衬线体', value: '"Noto Serif SC", Georgia, "Times New Roman", serif' },
  { label: '无衬线', value: '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif' },
  { label: '等宽体', value: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace' },
]

function newOverlayId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  return `ov-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

/**
 * Clean, unobtrusive single-row toolbar above the live WYSIWYG canvas.
 * Controls live Skin, Backdrop/Overlays, and the Ordinary / Expert mode switch.
 */
export function SpaceLayerEditor({
  apiBase,
  customPlugins,
  backdrop,
  overlays,
  skin,
  contentAlign = 'top',
  expertMode,
  panel: controlledPanel,
  onPanelChange,
  hideBar = false,
  onToggleExpertMode,
  onEnsurePlugin,
  onChangeBackdrop,
  onChangeOverlays,
  onChangeSkin,
  onChangeContentAlign,
  onPreviewThemeChange,
  renderExpertCodeEditor,
}: {
  apiBase: string
  customPlugins: PluginManifest[]
  backdrop: SpaceBackdropConfig | null
  overlays: SpaceOverlayConfig[]
  skin: SpaceSkinConfig | null
  contentAlign?: PortalContentAlign
  expertMode: boolean
  panel?: 'none' | 'skin' | 'layers'
  onPanelChange?: (next: 'none' | 'skin' | 'layers') => void
  hideBar?: boolean
  onToggleExpertMode: (next: boolean) => void
  onEnsurePlugin: (pluginId: string) => Promise<boolean>
  onChangeBackdrop: (next: SpaceBackdropConfig | null) => void
  onChangeOverlays: (next: SpaceOverlayConfig[]) => void
  onChangeSkin: (next: SpaceSkinConfig | null) => void
  onChangeContentAlign?: (next: PortalContentAlign) => void
  onPreviewThemeChange?: (theme: 'light' | 'dark' | null) => void
  renderExpertCodeEditor?: (pluginId: string) => React.ReactNode
}) {
  const [internalPanel, setInternalPanel] = useState<'none' | 'skin' | 'layers'>('none')
  const panel = controlledPanel ?? internalPanel
  const [skinTab, setSkinTab] = useState<'light' | 'dark'>('light')
  const [previewTheme, setPreviewTheme] = useState<'light' | 'dark' | null>(null)
  const [uploadingBg, setUploadingBg] = useState(false)
  const [busyPlugin, setBusyPlugin] = useState(false)
  const [newOverlayPluginId, setNewOverlayPluginId] = useState('')
  const barRef = useRef<HTMLElement | null>(null)
  const mediaUploadUrl = `${apiBase}/media`

  useEffect(() => {
    if (panel === 'none') {
      setPreviewTheme(null)
      onPreviewThemeChange?.(null)
    } else if (panel === 'skin') {
      const target = previewTheme ?? skinTab
      setSkinTab(target)
      setPreviewTheme(target)
      onPreviewThemeChange?.(target)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panel])

  useEffect(() => {
    if (panel === 'none') return
    function onPointerDown(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !barRef.current?.contains(event.target) &&
        !(event.target as Element).closest?.('[data-layer-trigger]')
      ) {
        switchPanel('none')
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        switchPanel('none')
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panel])

  const pluginById = new Map(customPlugins.map((p) => [p.id, p] as const))
  const backdropCandidates = customPlugins.filter(
    (p) =>
      p.surfaces.some((s) => s.type === 'space-backdrop') ||
      p.surfaces.some((s) => s.type === 'home-widget'),
  )
  const overlayCandidates = customPlugins.filter(
    (p) =>
      p.surfaces.some((s) => s.type === 'space-overlay') ||
      p.surfaces.some((s) => s.type === 'home-widget'),
  )

  async function toggleBackdropEnabled(checked: boolean) {
    if (!backdrop) return
    if (checked) {
      setBusyPlugin(true)
      try {
        if (!(await onEnsurePlugin(backdrop.pluginId))) return
      } finally {
        setBusyPlugin(false)
      }
    }
    onChangeBackdrop({ ...backdrop, enabled: checked })
  }

  async function selectBackdropPlugin(pluginId: string) {
    if (!pluginId) {
      onChangeBackdrop(null)
      return
    }
    setBusyPlugin(true)
    try {
      if (!(await onEnsurePlugin(pluginId))) return
      const plugin = pluginById.get(pluginId)
      const surface = plugin?.surfaces.find((s) => s.type === 'space-backdrop')
      onChangeBackdrop({
        pluginId,
        enabled: true,
        interactive: surface && surface.type === 'space-backdrop' ? surface.interactive : false,
        config: plugin ? defaultConfigFromSchema(plugin.configSchema) : {},
      })
    } finally {
      setBusyPlugin(false)
    }
  }

  async function addOverlay() {
    const pid = newOverlayPluginId || overlayCandidates[0]?.id
    if (!pid) return
    setBusyPlugin(true)
    try {
      if (!(await onEnsurePlugin(pid))) return
      const plugin = pluginById.get(pid)
      const surface = plugin?.surfaces.find((s) => s.type === 'space-overlay')
      const trigger =
        surface && surface.type === 'space-overlay' && surface.trigger ? surface.trigger : 'button'
      const hotkey = surface && surface.type === 'space-overlay' ? surface.hotkey : undefined
      const label =
        (surface && surface.type === 'space-overlay' && surface.label) || plugin?.name.slice(0, 12)
      onChangeOverlays([
        ...overlays,
        {
          id: newOverlayId(),
          pluginId: pid,
          enabled: true,
          trigger,
          ...(hotkey ? { hotkey } : {}),
          ...(label ? { label } : {}),
          config: plugin ? defaultConfigFromSchema(plugin.configSchema) : {},
        },
      ])
    } finally {
      setBusyPlugin(false)
    }
  }

  async function uploadSkinBg(file: File | undefined, target: 'light' | 'dark') {
    if (!file) return
    setUploadingBg(true)
    try {
      const form = new FormData()
      form.append('file', file)
      const res = await fetch(mediaUploadUrl, { method: 'POST', body: form })
      const data = (await res.json().catch(() => ({}))) as { url?: unknown }
      if (res.ok && typeof data.url === 'string') {
        if (target === 'dark') {
          onChangeSkin({ ...(skin ?? {}), bgImageDark: data.url, bgGradientDark: null })
        } else {
          onChangeSkin({ ...(skin ?? {}), bgImage: data.url, bgGradient: null })
        }
      }
    } finally {
      setUploadingBg(false)
    }
  }

  function switchPanel(next: 'none' | 'skin' | 'layers') {
    if (onPanelChange) onPanelChange(next)
    else setInternalPanel(next)
  }

  function switchSkinTab(next: 'light' | 'dark') {
    setSkinTab(next)
    setPreviewTheme(next)
    onPreviewThemeChange?.(next)
  }

  function switchLayerPreview(next: 'light' | 'dark' | null) {
    setPreviewTheme(next)
    if (next) setSkinTab(next)
    onPreviewThemeChange?.(next)
  }

  const backdropPlugin = backdrop ? pluginById.get(backdrop.pluginId) : null
  const activeOverlayCount = overlays.filter((o) => o.enabled).length

  if (hideBar && panel === 'none') return null

  return (
    <section
      ref={barRef}
      className={hideBar ? 'hc-layer-bar hc-layer-bar-headless' : 'hc-card hc-layer-bar'}
    >
      {!hideBar ? (
      <div className="hc-layer-bar-row">
        <div className="hc-layer-bar-group">
          <button
            type="button"
            className={`hc-layer-tab${panel === 'skin' ? ' hc-layer-tab-active' : ''}`}
            aria-expanded={panel === 'skin'}
            onClick={() => switchPanel(panel === 'skin' ? 'none' : 'skin')}
          >
            皮肤与背景
            <svg className="hc-layer-tab-chevron" aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none">
              <path d="m2.5 4.5 3.5 3 3.5-3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <button
            type="button"
            className={`hc-layer-tab${panel === 'layers' ? ' hc-layer-tab-active' : ''}`}
            aria-expanded={panel === 'layers'}
            onClick={() => switchPanel(panel === 'layers' ? 'none' : 'layers')}
          >
            动态层与彩蛋
            {backdrop?.enabled || activeOverlayCount > 0
              ? ` (${(backdrop?.enabled ? 1 : 0) + activeOverlayCount})`
              : ''}
            <svg className="hc-layer-tab-chevron" aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none">
              <path d="m2.5 4.5 3.5 3 3.5-3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          {onChangeContentAlign ? (
            <div className="hc-mode-switch" role="group" aria-label="页面内容对齐">
              <button
                type="button"
                className={`hc-mode-switch-btn${contentAlign !== 'center' ? ' hc-mode-switch-btn-active' : ''}`}
                aria-pressed={contentAlign !== 'center'}
                onClick={() => onChangeContentAlign('top')}
              >
                默认铺排
              </button>
              <button
                type="button"
                className={`hc-mode-switch-btn${contentAlign === 'center' ? ' hc-mode-switch-btn-active' : ''}`}
                aria-pressed={contentAlign === 'center'}
                onClick={() => onChangeContentAlign('center')}
              >
                页面居中
              </button>
            </div>
          ) : null}
        </div>

        <div className="hc-mode-switch" role="group" aria-label="编辑模式">
          <button
            type="button"
            className={`hc-mode-switch-btn${!expertMode ? ' hc-mode-switch-btn-active' : ''}`}
            onClick={() => onToggleExpertMode(false)}
          >
            普通模式
          </button>
          <button
            type="button"
            className={`hc-mode-switch-btn${expertMode ? ' hc-mode-switch-btn-active' : ''}`}
            onClick={() => onToggleExpertMode(true)}
          >
            专家模式
          </button>
        </div>
      </div>
      ) : null}

      {panel === 'skin' ? (
        <div className="hc-card hc-layer-popover hc-layer-editor-body" role="region" aria-label="皮肤与背景">
          <div className="hc-layer-popover-head">
            <strong>皮肤与背景</strong>
            <button type="button" className="hc-portal-action" onClick={() => switchPanel('none')}>
              收起
            </button>
          </div>
          {skin?.pluginId || skin?.customVars || skin?.primary || skin?.chromeLayout || skin?.heroMode ? (
            <div className="hc-layer-skin-banner">
              <span>
                当前已应用整页皮肤
                {skin?.pluginId ? `（${pluginById.get(skin.pluginId)?.name || skin.pluginId}）` : ''}
              </span>
              <button
                type="button"
                className="hc-text-button"
                onClick={() => onChangeSkin(null)}
              >
                卸下皮肤并还原默认
              </button>
            </div>
          ) : null}
          <div className="hc-layer-bar-row">
            <div className="hc-mode-switch" role="tablist" aria-label="浅色或深色外观配置">
              <button
                type="button"
                role="tab"
                aria-selected={skinTab === 'light'}
                className={`hc-mode-switch-btn${skinTab === 'light' ? ' hc-mode-switch-btn-active' : ''}`}
                onClick={() => switchSkinTab('light')}
              >
                浅色外观
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={skinTab === 'dark'}
                className={`hc-mode-switch-btn${skinTab === 'dark' ? ' hc-mode-switch-btn-active' : ''}`}
                onClick={() => switchSkinTab('dark')}
              >
                深色外观
              </button>
            </div>

            <label className="hc-field" style={{ margin: 0, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <span style={{ whiteSpace: 'nowrap', fontSize: 12 }}>访客显示</span>
              <select
                className="hc-input"
                style={{ width: 'auto', padding: '5px 10px', fontSize: 12 }}
                value={skin?.tone ?? 'auto'}
                onChange={(e) =>
                  onChangeSkin({
                    ...(skin ?? {}),
                    tone: e.target.value as 'auto' | 'light' | 'dark',
                  })
                }
              >
                <option value="auto">跟随访客亮暗（分别展示浅/深色）</option>
                <option value="light">固定全员看浅色</option>
                <option value="dark">固定全员看深色</option>
              </select>
            </label>
          </div>

          {skinTab === 'light' ? (
            <div className="hc-layer-item-grid">
              <label className="hc-field">
                浅色背景渐变
                <select
                  className="hc-input"
                  value={
                    LIGHT_GRADIENT_PRESETS.some((p) => p.value === (skin?.bgGradient ?? ''))
                      ? skin?.bgGradient ?? ''
                      : ''
                  }
                  onChange={(e) =>
                    onChangeSkin({
                      ...(skin ?? {}),
                      bgGradient: e.target.value || null,
                      ...(e.target.value ? { bgImage: null } : {}),
                    })
                  }
                >
                  {LIGHT_GRADIENT_PRESETS.map((preset) => (
                    <option key={preset.label} value={preset.value}>
                      {preset.label}
                    </option>
                  ))}
                </select>
              </label>

              <div className="hc-field">
                <span>浅色背景图</span>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input
                    className="hc-input"
                    placeholder="图片地址或右侧上传"
                    value={skin?.bgImage ?? ''}
                    onChange={(e) => onChangeSkin({ ...(skin ?? {}), bgImage: e.target.value || null })}
                  />
                  <label className="hc-text-button" style={{ flex: 'none', cursor: 'pointer' }}>
                    {uploadingBg ? '上传中…' : '上传'}
                    <input
                      type="file"
                      accept="image/*"
                      hidden
                      disabled={uploadingBg}
                      onChange={(e) => void uploadSkinBg(e.target.files?.[0], 'light')}
                    />
                  </label>
                </div>
              </div>
            </div>
          ) : (
            <div className="hc-layer-item-grid">
              <label className="hc-field">
                深色背景渐变
                <select
                  className="hc-input"
                  value={
                    DARK_GRADIENT_PRESETS.some((p) => p.value === (skin?.bgGradientDark ?? ''))
                      ? skin?.bgGradientDark ?? ''
                      : ''
                  }
                  onChange={(e) =>
                    onChangeSkin({
                      ...(skin ?? {}),
                      bgGradientDark: e.target.value || null,
                      ...(e.target.value ? { bgImageDark: null } : {}),
                    })
                  }
                >
                  {DARK_GRADIENT_PRESETS.map((preset) => (
                    <option key={preset.label} value={preset.value}>
                      {preset.label}
                    </option>
                  ))}
                </select>
              </label>

              <div className="hc-field">
                <span>深色背景图</span>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input
                    className="hc-input"
                    placeholder="图片地址或右侧上传"
                    value={skin?.bgImageDark ?? ''}
                    onChange={(e) =>
                      onChangeSkin({ ...(skin ?? {}), bgImageDark: e.target.value || null })
                    }
                  />
                  <label className="hc-text-button" style={{ flex: 'none', cursor: 'pointer' }}>
                    {uploadingBg ? '上传中…' : '上传'}
                    <input
                      type="file"
                      accept="image/*"
                      hidden
                      disabled={uploadingBg}
                      onChange={(e) => void uploadSkinBg(e.target.files?.[0], 'dark')}
                    />
                  </label>
                </div>
              </div>
            </div>
          )}

          <div className="hc-layer-item-grid">
            <label className="hc-field">
              字体
              <select
                className="hc-input"
                value={skin?.fontFamily ?? ''}
                onChange={(e) => onChangeSkin({ ...(skin ?? {}), fontFamily: e.target.value || null })}
              >
                {FONT_PRESETS.map((f) => (
                  <option key={f.label} value={f.value}>
                    {f.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="hc-field">
              卡片不透明度 ({Math.round((skin?.surfaceOpacity ?? 1) * 100)}%)
              <input
                type="range"
                min={0.3}
                max={1}
                step={0.05}
                value={skin?.surfaceOpacity ?? 1}
                onChange={(e) =>
                  onChangeSkin({ ...(skin ?? {}), surfaceOpacity: Number(e.target.value) })
                }
              />
            </label>

            <label className="hc-field">
              毛玻璃模糊 ({skin?.blurPx ?? 0}px)
              <input
                type="range"
                min={0}
                max={24}
                step={2}
                value={skin?.blurPx ?? 0}
                onChange={(e) => onChangeSkin({ ...(skin ?? {}), blurPx: Number(e.target.value) })}
              />
            </label>

            <label className="hc-field">
              圆角 ({skin?.radius ?? 16}px)
              <input
                type="range"
                min={0}
                max={28}
                step={2}
                value={skin?.radius ?? 16}
                onChange={(e) => onChangeSkin({ ...(skin ?? {}), radius: Number(e.target.value) })}
              />
            </label>
          </div>

          {expertMode ? (
            <div className="hc-layer-item-grid">
              <label className="hc-field">
                自定义浅色 CSS 渐变
                <input
                  className="hc-input"
                  placeholder="linear-gradient(135deg, #fff7ed, #ffedd5)"
                  value={skin?.bgGradient ?? ''}
                  onChange={(e) => onChangeSkin({ ...(skin ?? {}), bgGradient: e.target.value || null })}
                />
              </label>
              <label className="hc-field">
                自定义深色 CSS 渐变
                <input
                  className="hc-input"
                  placeholder="linear-gradient(135deg, #1b1312, #281918)"
                  value={skin?.bgGradientDark ?? ''}
                  onChange={(e) =>
                    onChangeSkin({ ...(skin ?? {}), bgGradientDark: e.target.value || null })
                  }
                />
              </label>
            </div>
          ) : null}

          <div>
            <button type="button" className="hc-text-button" onClick={() => onChangeSkin(null)}>
              还原默认皮肤
            </button>
          </div>
        </div>
      ) : null}

      {panel === 'layers' ? (
        <div className="hc-card hc-layer-popover hc-layer-editor-body" role="region" aria-label="动态层与彩蛋">
          <div className="hc-layer-popover-head">
            <strong>动态层与彩蛋</strong>
            <button type="button" className="hc-portal-action" onClick={() => switchPanel('none')}>
              收起
            </button>
          </div>
          <div className="hc-layer-bar-row">
            <span className="hc-hint" style={{ margin: 0, fontSize: 12 }}>
              调试预览视角
            </span>
            <div className="hc-mode-switch" role="group" aria-label="动态层预览视角">
              <button
                type="button"
                className={`hc-mode-switch-btn${previewTheme === null ? ' hc-mode-switch-btn-active' : ''}`}
                onClick={() => switchLayerPreview(null)}
              >
                跟随当前
              </button>
              <button
                type="button"
                className={`hc-mode-switch-btn${previewTheme === 'light' ? ' hc-mode-switch-btn-active' : ''}`}
                onClick={() => switchLayerPreview('light')}
              >
                浅色
              </button>
              <button
                type="button"
                className={`hc-mode-switch-btn${previewTheme === 'dark' ? ' hc-mode-switch-btn-active' : ''}`}
                onClick={() => switchLayerPreview('dark')}
              >
                深色
              </button>
            </div>
          </div>
          <label className="hc-field">
            动态背景层
            <select
              className="hc-input"
              disabled={busyPlugin}
              value={backdrop?.pluginId ?? ''}
              onChange={(e) => void selectBackdropPlugin(e.target.value)}
            >
              <option value="">关闭</option>
              {backdropCandidates.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          {backdrop ? (
            <div className="hc-layer-editor-fields">
              <label className="hc-checkbox">
                <input
                  type="checkbox"
                  disabled={busyPlugin}
                  checked={backdrop.enabled}
                  onChange={(e) => void toggleBackdropEnabled(e.target.checked)}
                />
                启用动态背景
              </label>
              <label className="hc-checkbox">
                <input
                  type="checkbox"
                  checked={Boolean(backdrop.interactive)}
                  onChange={(e) => onChangeBackdrop({ ...backdrop, interactive: e.target.checked })}
                />
                允许鼠标与背景交互
              </label>
              <label className="hc-field">
                生效模式
                <select
                  className="hc-input"
                  value={backdrop.themeMode ?? 'all'}
                  onChange={(e) =>
                    onChangeBackdrop({
                      ...backdrop,
                      themeMode: e.target.value as 'all' | 'dark' | 'light',
                    })
                  }
                >
                  <option value="all">浅色与深色模式都显示</option>
                  <option value="dark">仅深色模式显示（如星空夜景）</option>
                  <option value="light">仅浅色模式显示</option>
                </select>
              </label>
              {backdropPlugin ? (
                <SchemaForm
                  schema={backdropPlugin.configSchema}
                  value={backdrop.config ?? {}}
                  onChange={(next) => onChangeBackdrop({ ...backdrop, config: next })}
                  mediaUploadUrl={mediaUploadUrl}
                  emptyHint=""
                />
              ) : null}
              {expertMode && renderExpertCodeEditor ? renderExpertCodeEditor(backdrop.pluginId) : null}
            </div>
          ) : null}

          <div className="hc-pstudio-section-divider">
            <strong>浮层与彩蛋</strong>
          </div>
          {overlayCandidates.length > 0 ? (
            <div className="hc-layer-add-row">
              <select
                className="hc-input"
                value={newOverlayPluginId || overlayCandidates[0]?.id || ''}
                onChange={(e) => setNewOverlayPluginId(e.target.value)}
              >
                {overlayCandidates.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="hc-button"
                disabled={busyPlugin}
                onClick={() => void addOverlay()}
              >
                添加
              </button>
            </div>
          ) : (
            <p className="hc-hint" style={{ margin: 0 }}>
              还没有动态背景或彩蛋，直接在页面底部输入框对 AI 描述即可生成。
            </p>
          )}

          {overlays.map((ov, idx) => {
            const plugin = pluginById.get(ov.pluginId)
            return (
              <div key={ov.id} className="hc-layer-item-card">
                <div className="hc-layer-item-head">
                  <strong>{plugin?.name ?? ov.pluginId}</strong>
                  <button
                    type="button"
                    className="hc-text-button"
                    onClick={() => onChangeOverlays(overlays.filter((_, i) => i !== idx))}
                  >
                    移除
                  </button>
                </div>
                <div className="hc-layer-item-grid">
                  <label className="hc-checkbox">
                    <input
                      type="checkbox"
                      checked={ov.enabled}
                      onChange={(e) =>
                        onChangeOverlays(
                          overlays.map((item, i) =>
                            i === idx ? { ...item, enabled: e.target.checked } : item,
                          ),
                        )
                      }
                    />
                    启用
                  </label>
                  <label className="hc-field">
                    触发方式
                    <select
                      className="hc-input"
                      value={ov.trigger ?? 'button'}
                      onChange={(e) =>
                        onChangeOverlays(
                          overlays.map((item, i) =>
                            i === idx
                              ? { ...item, trigger: e.target.value as SpaceOverlayConfig['trigger'] }
                              : item,
                          ),
                        )
                      }
                    >
                      <option value="button">角落按钮</option>
                      <option value="hotkey">快捷键（如 konami）</option>
                      <option value="always">进页展开</option>
                    </select>
                  </label>
                  <label className="hc-field">
                    按钮名称
                    <input
                      className="hc-input"
                      value={ov.label ?? ''}
                      placeholder={plugin?.name ?? '彩蛋'}
                      onChange={(e) =>
                        onChangeOverlays(
                          overlays.map((item, i) =>
                            i === idx ? { ...item, label: e.target.value } : item,
                          ),
                        )
                      }
                    />
                  </label>
                  {ov.trigger === 'hotkey' ? (
                    <label className="hc-field">
                      触发按键
                      <input
                        className="hc-input"
                        value={ov.hotkey ?? ''}
                        placeholder="konami 或 Alt+M"
                        onChange={(e) =>
                          onChangeOverlays(
                            overlays.map((item, i) =>
                              i === idx ? { ...item, hotkey: e.target.value } : item,
                            ),
                          )
                        }
                      />
                    </label>
                  ) : null}
                </div>
                {plugin ? (
                  <SchemaForm
                    schema={plugin.configSchema}
                    value={ov.config ?? {}}
                    onChange={(next) =>
                      onChangeOverlays(
                        overlays.map((item, i) => (i === idx ? { ...item, config: next } : item)),
                      )
                    }
                    mediaUploadUrl={mediaUploadUrl}
                    emptyHint=""
                  />
                ) : null}
                {expertMode && renderExpertCodeEditor ? renderExpertCodeEditor(ov.pluginId) : null}
              </div>
            )
          })}
        </div>
      ) : null}
    </section>
  )
}
