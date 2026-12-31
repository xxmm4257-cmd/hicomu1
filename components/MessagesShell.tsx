'use client'

import { createContext, useContext, useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import type { Conversation } from '@/lib/inbox'
import { InboxList } from './InboxList'
import { NewDMForm } from './NewDMForm'
import { SurfaceDialog } from './SurfaceDialog'

export interface MessageContact {
  username: string
  displayName: string
  avatarColor: string
  avatarImage: string | null
}

export interface AnonCommunityOption {
  id: string
  name: string
}

type ComposeMode = 'dm' | 'anon'

const MessagesComposeContext = createContext<((mode: ComposeMode) => void) | null>(null)

export function useMessagesCompose() {
  return useContext(MessagesComposeContext)
}

export function MessagesShell({
  initialConversations,
  initialUnread,
  contacts,
  friends,
  communities,
  userTags,
  children,
}: {
  initialConversations: Conversation[]
  initialUnread: number
  contacts: MessageContact[]
  friends: MessageContact[]
  communities: AnonCommunityOption[]
  userTags: string[]
  children: React.ReactNode
}) {
  const pathname = usePathname() || '/messages'
  const hasDetail = pathname !== '/messages'
  const [composeMode, setComposeMode] = useState<ComposeMode | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(null), 2600)
    return () => clearTimeout(timer)
  }, [notice])

  return (
    <MessagesComposeContext.Provider value={(mode) => setComposeMode(mode)}>
      <div className="hc-messages-shell" data-has-detail={hasDetail ? 'true' : 'false'}>
        <aside className="hc-messages-pane-list" aria-label="消息列表">
          <header className="hc-messages-pane-head">
            <h1 className="hc-messages-pane-title">消息</h1>
          </header>
          <div className="hc-messages-pane-body">
            <InboxList
              initial={initialConversations}
              initialUnread={initialUnread}
              onCompose={(mode) => setComposeMode(mode)}
            />
          </div>
        </aside>
        <div className="hc-messages-pane-detail">{children}</div>
      </div>

      <SurfaceDialog
        open={composeMode !== null}
        onClose={() => setComposeMode(null)}
        label={composeMode === 'anon' ? '寄匿名信' : '新建私聊'}
        headerSlot={
          <div className="hc-new-sheet-tabs" role="tablist" aria-label="会话类型">
            <button
              type="button"
              role="tab"
              aria-selected={composeMode === 'anon'}
              className={`hc-new-sheet-tab${composeMode === 'anon' ? ' is-active' : ''}`}
              onClick={() => setComposeMode('anon')}
            >
              寄匿名信
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={composeMode === 'dm'}
              className={`hc-new-sheet-tab${composeMode === 'dm' ? ' is-active' : ''}`}
              onClick={() => setComposeMode('dm')}
            >
              新建私聊
            </button>
          </div>
        }
      >
        {composeMode ? (
          <NewDMForm
            mode={composeMode}
            contacts={contacts}
            friends={friends}
            communities={communities}
            userTags={userTags}
            onDone={(msg) => {
              setComposeMode(null)
              if (msg) setNotice(msg)
            }}
          />
        ) : null}
      </SurfaceDialog>
      {notice ? (
        <div className="hc-messages-toast" role="status" aria-live="polite">
          {notice}
        </div>
      ) : null}
    </MessagesComposeContext.Provider>
  )
}
