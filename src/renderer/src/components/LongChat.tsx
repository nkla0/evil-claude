import { useEffect, useState, type ReactNode } from 'react'
import { LoaderCircle } from 'lucide-react'
import type { TrimReport } from '@shared/types'
import { api } from '../api'
import { continueFresh, useStore } from '../store'
import { tokens } from '../lib/format'
import { Switch } from './SettingRows'
import type { MenuEntry } from './ui'
import { Modal } from './ui'

export const openTrim = (sessionId: string): void => useStore.setState({ dialog: { kind: 'trim', sessionId } })

export const longChatEntries = (id: string, busy: boolean): MenuEntry[] => [
  { label: 'Continue in a new chat', description: 'Claude sums this chat up for a fresh one', disabled: busy, onSelect: () => void continueFresh(id) },
  { label: 'Trim old tool output…', description: 'Frees context without using tokens', disabled: busy, onSelect: () => openTrim(id) }
]

const amount = ({ outputs, images }: TrimReport): string => [outputs && `${outputs} long ${outputs === 1 ? 'output' : 'outputs'}`, images && `${images} old ${images === 1 ? 'image' : 'images'}`].filter(Boolean).join(' and ')

export function TrimDialog({ sessionId, onClose }: { sessionId: string; onClose: () => void }): ReactNode {
  const [images, setImages] = useState(false)
  const [found, setFound] = useState<TrimReport | null>(null)
  const [done, setDone] = useState<TrimReport | null>(null)
  const [undoable, setUndoable] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    setFound(null)
    void api.trimChat(sessionId, { images, apply: false }).then((r) => { if (live) { if (r.ok) setFound(r.value); else setError(r.message) } })
    return () => { live = false }
  }, [images])
  useEffect(() => { void api.canUndoTrim(sessionId).then((r) => setUndoable(r.ok && r.value)) }, [done])
  const apply = async (): Promise<void> => {
    setBusy(true); setError(null)
    const r = await api.trimChat(sessionId, { images, apply: true })
    if (r.ok) setDone(r.value); else setError(r.message)
    setBusy(false)
  }
  const undo = async (): Promise<void> => {
    setBusy(true); setError(null)
    const r = await api.undoTrim(sessionId)
    setBusy(false)
    if (r.ok) onClose(); else setError(r.message)
  }
  const nothing = found && !found.outputs && !found.images
  return (
    <Modal title={done ? 'Trimmed' : 'Trim old tool output?'} onClose={onClose}>
      {done ? <p>Removed {amount(done) || 'nothing'}, about {tokens(done.tokens)} tokens. The context meter catches up after your next message.</p> : (
        <>
          <p>Long command output and file contents from earlier in this chat are cut down to their first and last lines. Your messages, Claude’s replies and the 10 newest results stay whole.</p>
          <div className="trim-row"><span>Also remove old images</span><Switch label="Also remove old images" on={images} disabled={busy} onChange={setImages} /></div>
          <p className="trim-found" role="status">{found ? nothing ? 'There is nothing long enough to trim.' : <span><b>{amount(found)}</b>, about <b>{tokens(found.tokens)}</b> tokens</span> : <><LoaderCircle size={14} className="spin" aria-hidden /> Counting…</>}</p>
          <p className="muted">Trimming uses no tokens itself, but your next message makes Claude read the whole chat again at full price, once. It pays off if you’ll keep going for a while. A copy is kept for 30 days.</p>
        </>
      )}
      {error && <p className="danger" role="alert">{error}</p>}
      <div className="modal-actions">
        {undoable && <button type="button" className="button" disabled={busy} onClick={() => void undo()}>{done ? 'Undo' : 'Undo last trim'}</button>}
        <button type="button" className="button" data-autofocus onClick={onClose}>{done ? 'Close' : 'Cancel'}</button>
        {!done && <button type="button" className="button primary" disabled={busy || !found || !!nothing} onClick={() => void apply()}>{busy ? 'Trimming…' : 'Trim'}</button>}
      </div>
    </Modal>
  )
}
