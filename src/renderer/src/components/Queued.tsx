import { useEffect, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronUp, FileText } from 'lucide-react'
import type { QueuedPrompt, TranscriptItem } from '@shared/types'
import { api } from '../api'
import { run, setDraft, useStore } from '../store'
import { errorText } from '../lib/format'
import { AttachmentImage } from './Images'
import { Guard } from './Guard'

// Prompts the user took out themselves; every other removal means it is being sent.
const removed = new Set<string>()
export const dropQueued = (id: string): void => { removed.add(id) }

/**
 * A prompt leaves the queue a moment before its message arrives. Until then it is
 * still shown, as a normal message, so the bubble never blinks or doubles.
 */
export function useLeaving(queue: QueuedPrompt[], items: TranscriptItem[]): QueuedPrompt[] {
  const [state, setState] = useState<{ queue: QueuedPrompt[]; leaving: QueuedPrompt[] }>({ queue, leaving: [] })
  if (state.queue !== queue) {
    // A stopped turn hands a prompt back under a new id; that is not a send.
    const added = queue.filter((q) => !state.queue.some((p) => p.id === q.id))
    const gone = state.queue.filter((p) => !removed.has(p.id) && !queue.some((q) => q.id === p.id) && !added.some((q) => q.text === p.text))
    setState({ queue, leaving: [...state.leaving.filter((p) => !gone.includes(p)), ...gone] })
  }
  const leaving = state.leaving.filter((p) => !queue.some((q) => q.id === p.id) && !items.some((i) => i.id === p.id))
  useEffect(() => {
    if (!leaving.length) return
    const timer = setTimeout(() => setState((s) => ({ ...s, leaving: [] })), 60_000)
    return () => clearTimeout(timer)
  }, [leaving.length])
  return leaving
}

export function PromptBody({ prompt, cwd, bubble }: { prompt: QueuedPrompt; cwd: string; bubble: (text: string) => ReactNode }): ReactNode {
  return (
    <>
      {prompt.attachments.length > 0 && (
        <div className="user-attachments">
          {prompt.attachments.map((a, i) => a.mediaType.startsWith('image/')
            ? <AttachmentImage key={i} a={a} cwd={cwd} />
            : <span key={i} className="file-chip"><FileText size={14} aria-hidden />{a.name}</span>)}
        </div>
      )}
      {prompt.text && bubble(prompt.text)}
    </>
  )
}

export function QueuedPrompts({ sessionId, queue, cwd, paused, bubble }: { sessionId: string; queue: QueuedPrompt[]; cwd: string; paused: boolean; bubble: (text: string) => ReactNode }): ReactNode {
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [sending, setSending] = useState<string | null>(null)
  if (!queue.length) return null

  const sendNow = async (id: string): Promise<void> => {
    setSending(id)
    setErrors(({ [id]: _, ...rest }) => rest)
    let problem: string | null = null
    try {
      const r = await api.sendQueuedNow(sessionId, id)
      if (!r.ok) problem = errorText(r.code, r.message).body
    } catch (e) {
      problem = e instanceof Error ? e.message : String(e)
    }
    setSending(null)
    if (problem) setErrors((all) => ({ ...all, [id]: problem }))
  }
  const set = (next: QueuedPrompt[]): Promise<unknown> => run(api.setQueue(sessionId, next))
  const move = (from: number, to: number): void => {
    const next = queue.slice()
    next.splice(to, 0, ...next.splice(from, 1))
    void set(next)
  }
  const remove = async (p: QueuedPrompt): Promise<boolean> => {
    removed.add(p.id)
    if ((await set(queue.filter((q) => q.id !== p.id))) !== undefined) return true
    removed.delete(p.id)
    return false
  }
  const edit = async (p: QueuedPrompt): Promise<void> => {
    if (!(await remove(p))) return
    const draft = useStore.getState().drafts[sessionId]
    setDraft(sessionId, { text: [p.text, draft?.text].filter(Boolean).join('\n'), attachments: [...p.attachments, ...(draft?.attachments ?? [])] })
    document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus()
  }

  return (
    <ul className="queued" aria-label={paused ? 'Queued prompts, paused' : 'Queued prompts'}>
      {paused && <li className="queued-paused" role="status">Queue paused. Send now to continue.</li>}
      {queue.map((p, i) => {
        const name = `queued prompt ${i + 1}`
        return (
          <li key={p.id} className="user queued-item">
            <Guard resetKey={p}>
              <PromptBody prompt={p} cwd={cwd} bubble={bubble} />
            </Guard>
            {p.sending ? <div className="queued-actions" role="status"><span className="queued-label">Sending at Claude’s next step</span></div> : <div className="queued-actions">
              <span className="queued-label">Queued</span>
              <button type="button" aria-label={`Send ${name} now`} disabled={sending !== null}
                title={paused ? 'Starts a turn with this prompt' : 'Claude reads it at its next step, without being stopped'}
                onClick={() => void sendNow(p.id)}>Send now</button>
              <button type="button" aria-label={`Edit ${name}`} onClick={() => void edit(p)}>Edit</button>
              <button type="button" aria-label={`Remove ${name}`} onClick={() => void remove(p)}>Remove</button>
              {queue.length > 1 && (
                <>
                  <button type="button" aria-label={`Move ${name} up`} title="Move up" disabled={i === 0 || queue[i - 1]!.sending} onClick={() => move(i, i - 1)}><ChevronUp size={14} aria-hidden /></button>
                  <button type="button" aria-label={`Move ${name} down`} title="Move down" disabled={i === queue.length - 1} onClick={() => move(i, i + 1)}><ChevronDown size={14} aria-hidden /></button>
                </>
              )}
            </div>}
            {errors[p.id] && <p className="queued-error" role="alert">Not sent: {errors[p.id]}</p>}
          </li>
        )
      })}
    </ul>
  )
}
