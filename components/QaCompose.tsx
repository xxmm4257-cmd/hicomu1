'use client'

import { useState } from 'react'
import { QaAskForm } from './QaAskForm'
import { SurfaceDialog } from './SurfaceDialog'

function PenIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  )
}

/** Ask flow: opens a clean overlay dialog instead of navigating away. */
export function QaCompose({
  spaceId,
  slug,
  supportsPublic,
  variant = 'bar',
}: {
  spaceId: string
  slug: string
  supportsPublic: boolean
  variant?: 'bar' | 'button'
}) {
  const [open, setOpen] = useState(false)

  return (
    <>
      {variant === 'button' ? (
        <button type="button" className="hc-button hc-blog-write-btn" onClick={() => setOpen(true)}>
          <PenIcon />
          <span>提问</span>
        </button>
      ) : (
        <button type="button" className="hc-compose" onClick={() => setOpen(true)}>
          <span className="hc-compose-icon" aria-hidden="true">
            <PenIcon />
          </span>
          <span className="hc-compose-hint">想问点什么？可以匿名提问</span>
        </button>
      )}

      <SurfaceDialog
        open={open}
        onClose={() => setOpen(false)}
        label="提问"
        title="提个问题"
      >
        <QaAskForm spaceId={spaceId} slug={slug} supportsPublic={supportsPublic} />
      </SurfaceDialog>
    </>
  )
}
