'use client'

import { useState } from 'react'
import { NewDMForm } from './NewDMForm'
import { SurfaceDialog } from './SurfaceDialog'

/**
 * Reusable trigger opening the unified "新建" dialog
 * (supports both real-identity DM and semi-anonymous letters).
 */
export function NewDMButton({
  contacts,
  friends = [],
  communities = [],
  userTags = [],
  initialMode = 'dm',
}: {
  contacts: { username: string; displayName: string; avatarColor: string; avatarImage: string | null }[]
  friends?: { username: string; displayName: string; avatarColor: string; avatarImage: string | null }[]
  communities?: { id: string; name: string }[]
  userTags?: string[]
  initialMode?: 'dm' | 'anon'
}) {
  const [mode, setMode] = useState<'dm' | 'anon' | null>(null)

  return (
    <>
      <button
        type="button"
        className="hc-new-dm-btn"
        aria-label="发起私聊或匿名信"
        title="发起私聊或匿名信"
        aria-haspopup="dialog"
        aria-expanded={mode !== null}
        onClick={() => setMode(contacts.length === 0 ? 'anon' : initialMode)}
      >
        <svg
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12 20h9" />
          <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z" />
        </svg>
        <span>新建</span>
      </button>
      <SurfaceDialog
        open={mode !== null}
        onClose={() => setMode(null)}
        label={mode === 'anon' ? '寄匿名信' : '新建私聊'}
        headerSlot={
          <div className="hc-new-sheet-tabs" role="tablist" aria-label="会话类型">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'anon'}
              className={`hc-new-sheet-tab${mode === 'anon' ? ' is-active' : ''}`}
              onClick={() => setMode('anon')}
            >
              寄匿名信
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'dm'}
              className={`hc-new-sheet-tab${mode === 'dm' ? ' is-active' : ''}`}
              onClick={() => setMode('dm')}
            >
              新建私聊
            </button>
          </div>
        }
      >
        {mode ? (
          <NewDMForm
            mode={mode}
            contacts={contacts}
            friends={friends}
            communities={communities}
            userTags={userTags}
            onDone={() => setMode(null)}
          />
        ) : null}
      </SurfaceDialog>
    </>
  )
}

