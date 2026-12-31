'use client'

import { useEffect, type ReactNode } from 'react'

/**
 * Unified single-layer centered Tactile Cozy dialog for focused actions across HiComu
 * (new DM / anonymous letter, doorstep letter, Q&A ask, forward, pin ordering).
 *
 * Eliminates double-nested `.hc-sheet > .hc-card` boxes and provides consistent Escape
 * dismissal, subtle frosted scrim, optical centering, and one clean header bar.
 */
export function SurfaceDialog({
  open,
  onClose,
  label,
  title,
  subtitle,
  headerSlot,
  size = 'md',
  children,
}: {
  open: boolean
  onClose: () => void
  label: string
  title?: string
  subtitle?: string
  headerSlot?: ReactNode
  size?: 'sm' | 'md'
  children: ReactNode
}) {
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open) return null

  return (
    <div className="hc-dialog-backdrop" onClick={onClose}>
      <div
        className={`hc-dialog hc-dialog-${size}`}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="hc-dialog-head">
          <div className="hc-dialog-head-main">
            {headerSlot ? (
              headerSlot
            ) : title ? (
              <>
                <h2 className="hc-dialog-title">{title}</h2>
                {subtitle ? <p className="hc-dialog-sub">{subtitle}</p> : null}
              </>
            ) : null}
          </div>
          <button
            type="button"
            className="hc-dialog-close"
            aria-label="关闭"
            onClick={onClose}
          >
            ×
          </button>
        </header>
        <div className="hc-dialog-body">{children}</div>
      </div>
    </div>
  )
}
