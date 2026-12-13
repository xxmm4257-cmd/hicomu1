'use client'

import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type CSSProperties } from 'react'
import type { PortalModule } from '@/lib/types'
import { PortalModuleFields } from './PortalModuleFields'
import { PortalStudioDialog } from './PortalStudioDialog'

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect

type Props = Omit<ComponentProps<typeof PortalModuleFields>, 'draft' | 'update' | 'uploading' | 'onUpload'> & {
  module: PortalModule
  saving?: boolean
  onUpload: (kind: 'image' | 'audio', file: File) => Promise<string>
  onChange: (draft: PortalModule) => void
  onClose: () => void
}

type AnchorLayout = {
  style: CSSProperties
  placement: 'above' | 'below'
}

function computeAnchorLayout(moduleId: string): AnchorLayout {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800
  const gap = 10
  const pad = 12
  const mobile = vw <= 600

  const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(moduleId) : moduleId.replace(/"/g, '\\"')
  const cell =
    typeof document !== 'undefined'
      ? document.querySelector<HTMLElement>(`.hc-portal-grid-cell[data-module-id="${escaped}"]`)
      : null

  if (!cell) {
    const width = mobile ? vw : Math.min(540, vw - pad * 2)
    return {
      placement: 'below',
      style: {
        left: mobile ? 0 : Math.max(pad, Math.round((vw - width) / 2)),
        right: 'auto',
        top: mobile ? 0 : 16,
        bottom: 'auto',
        width,
        maxHeight: Math.min(420, Math.max(200, vh - 32)),
      },
    }
  }

  const rect = cell.getBoundingClientRect()
  const width = mobile ? vw : Math.min(Math.max(Math.round(rect.width), 420), 600, vw - pad * 2)
  const left = mobile ? 0 : Math.max(pad, Math.min(Math.round(rect.left), vw - width - pad))
  const spaceAbove = rect.top - pad
  const spaceBelow = vh - rect.bottom - pad
  const placeAbove = spaceAbove >= 220 || spaceAbove >= spaceBelow

  if (placeAbove) {
    const bottom = Math.max(pad, Math.round(vh - rect.top + gap))
    const maxHeight = Math.min(420, Math.max(180, Math.round(spaceAbove - gap)))
    return {
      placement: 'above',
      style: { left, right: 'auto', top: 'auto', bottom, width, maxHeight },
    }
  }

  const top = Math.max(pad, Math.min(Math.round(rect.bottom + gap), vh - 200))
  const maxHeight = Math.min(420, Math.max(180, Math.round(vh - top - pad)))
  return {
    placement: 'below',
    style: { left, right: 'auto', top, bottom: 'auto', width, maxHeight },
  }
}

export function PortalModuleSettingsDialog({
  module,
  saving = false,
  onUpload,
  onChange,
  onClose,
  ...fields
}: Props) {
  const [draft, setDraft] = useState(module)
  const [uploading, setUploading] = useState(false)
  const [message, setMessage] = useState('')
  const [anchor, setAnchor] = useState<AnchorLayout | null>(null)
  const onChangeRef = useRef(onChange)
  const isFirstRender = useRef(true)

  useEffect(() => {
    onChangeRef.current = onChange
  }, [onChange])

  useEffect(() => {
    if (isFirstRender.current) {
      isFirstRender.current = false
      return
    }
    onChangeRef.current(draft)
  }, [draft])

  useIsomorphicLayoutEffect(() => {
    const update = () => setAnchor(computeAnchorLayout(module.id))
    update()
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, { passive: true, capture: true })
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, { capture: true })
    }
  }, [module.id])

  async function upload(kind: 'image' | 'audio', file: File | undefined) {
    if (!file || uploading) return
    setUploading(true)
    setMessage('')
    try {
      const src = await onUpload(kind, file)
      setDraft((previous) => ({ ...previous, config: { ...previous.config, src } }))
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '上传失败')
    } finally {
      setUploading(false)
    }
  }

  return (
    <PortalStudioDialog
      className="hc-portal-settings-top"
      dialogStyle={anchor?.style}
      placement={anchor?.placement ?? 'above'}
      title={draft.title ?? fields.plugin.name}
      subtitle={uploading ? '正在上传…' : saving ? '正在自动保存…' : '改动即时自动保存 · ⌘/Ctrl+Z 可撤销'}
      busy={uploading}
      onCancel={onClose}
      footer={
        <button type="button" className="hc-button hc-button-sm" disabled={uploading} onClick={onClose}>
          完成
        </button>
      }
    >
      <fieldset className="hc-portal-settings-fields" aria-busy={uploading}>
        <PortalModuleFields
          {...fields}
          draft={draft}
          update={setDraft}
          uploading={uploading}
          onUpload={upload}
        />
      </fieldset>
      {message && (
        <p className="hc-error" role="alert">
          {message}
        </p>
      )}
    </PortalStudioDialog>
  )
}
