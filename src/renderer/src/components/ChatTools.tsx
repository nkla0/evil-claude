import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { List, Share } from 'lucide-react'
import type { TranscriptItem } from '@shared/types'
import { api } from '../api'
import { fileChanges } from '../lib/changes'
import { chatMarkdown } from '../lib/markdown'
import { jumpTo, loadAll, openChanges, run, useStore } from '../store'
import { MenuButton, Popover } from './ui'

function Outline({ sessionId, anchor, onClose }: { sessionId: string; anchor: DOMRect; onClose: () => void }): ReactNode {
  const items = useStore((s) => s.data[sessionId]?.items ?? [])
  const prompts = items.filter((i): i is Extract<TranscriptItem, { type: 'user' }> => i.type === 'user' && !i.parentAgentId)
  useEffect(() => { void loadAll(sessionId) }, [])
  return (
    <Popover anchor={anchor} onClose={onClose} align="end" className="outline-popover" label="Outline">
      {prompts.map((p) => <button key={p.id} type="button" onClick={() => { onClose(); jumpTo(p.id) }}>{p.text.trim() || p.attachments.map((a) => a.name).join(', ')}</button>)}
      {!prompts.length && <p className="popover-note">No messages yet.</p>}
    </Popover>
  )
}

/** The header's change count, outline and share buttons. */
export function ChatTools({ sessionId, title, items, mode }: { sessionId: string; title: string; items: TranscriptItem[]; mode: 'ui' | 'cli' }): ReactNode {
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const files = useMemo(() => fileChanges(items), [items])
  const whole = async (): Promise<string | null> => {
    if (!(await loadAll(sessionId))) { useStore.setState({ failure: { code: 'failed', message: 'The earlier messages could not be read.' } }); return null }
    return chatMarkdown(title, useStore.getState().data[sessionId]!.items)
  }
  const copy = async (): Promise<void> => { const text = await whole(); if (text !== null) await navigator.clipboard.writeText(text) }
  const save = async (): Promise<void> => { const text = await whole(); if (text !== null) await run(api.saveText(title.slice(0, 80), text)) }
  return (
    <>
      {files.length > 0 && (
        <button type="button" className="changes-chip" title="Show changes" onClick={openChanges}>
          <span className="added">+{files.reduce((sum, f) => sum + f.added, 0)}</span><span className="removed">−{files.reduce((sum, f) => sum + f.removed, 0)}</span>
        </button>
      )}
      {mode === 'ui' && <button type="button" className="icon-button" aria-label="Outline" title="Outline" aria-haspopup="dialog" aria-expanded={!!anchor} onClick={(e) => setAnchor(anchor ? null : e.currentTarget.getBoundingClientRect())}><List size={16} /></button>}
      <MenuButton className="icon-button" label="Share" entries={() => [
        { label: 'Copy chat as Markdown', onSelect: () => void copy() },
        { label: 'Save as Markdown…', onSelect: () => void save() }
      ]}><Share size={15} /></MenuButton>
      {anchor && <Outline sessionId={sessionId} anchor={anchor} onClose={() => setAnchor(null)} />}
    </>
  )
}
