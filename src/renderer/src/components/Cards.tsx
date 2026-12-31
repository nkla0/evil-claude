import { Quiet } from '../lib/quiet'
import { useEffect, useRef, useState, type ReactNode, useContext } from 'react'
import { ArrowUp, Check, ChevronDown } from 'lucide-react'
import type { PendingRequest, PermissionMode, RequestReply } from '@shared/types'
import { api } from '../api'
import { openPlan, run } from '../store'
import { planTitle, toolLabel } from '../lib/group'
import { Keys, MenuButton, overlays } from './ui'
import { Code } from './Markdown'

type Send = (reply: RequestReply) => void

/** Cmd shortcuts for the first card only, and only while no menu or dialog is open. */
function useShortcuts(enabled: boolean, handlers: { allow?: () => void; always?: () => void; deny?: () => void }): void {
  const ref = useRef(handlers)
  ref.current = handlers
  const focused = !useContext(Quiet)
  useEffect(() => {
    if (!enabled || !focused) return
    const key = (e: KeyboardEvent): void => {
      if (!e.metaKey || e.repeat || overlays.length) return
      // Cmd+Return in a box with text means "queue that", never "approve this".
      const t = e.target as HTMLInputElement
      if (e.key === 'Enter' && t.matches?.('textarea, input') && t.value && !t.closest('.card')) return
      const fn = e.key === '.' ? ref.current.deny : e.key === 'Enter' ? (e.shiftKey ? ref.current.always : ref.current.allow) : undefined
      if (fn) { e.preventDefault(); e.stopPropagation(); fn() }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [enabled, focused])
}

function Permission({ request: r, send, first, busy }: { request: Extract<PendingRequest, { kind: 'permission' }>; send: Send; first: boolean; busy: boolean }): ReactNode {
  const deny = useRef<HTMLButtonElement>(null)
  const allow = useRef<HTMLButtonElement>(null)
  const [note, setNote] = useState<string | null>(null)
  const focused = !useContext(Quiet)
  useEffect(() => { if (first && focused) (r.defaultToNo ? deny : allow).current?.focus({ preventScroll: true }) }, [first])
  const one = r.always[0]
  const denyWithNote = (): void => send({ kind: 'deny', message: note?.trim() || undefined })
  useShortcuts(first && !busy, {
    deny: () => send({ kind: 'deny' }),
    allow: note !== null ? denyWithNote : r.defaultToNo ? undefined : () => send({ kind: 'allow' }),
    always: one && !r.defaultToNo && note === null ? () => send({ kind: 'allow', alwaysId: one.id }) : undefined
  })
  const command = typeof r.input.command === 'string' ? r.input.command : null
  const path = typeof r.input.file_path === 'string' ? r.input.file_path : null
  const lines = (v: unknown): string[] => (typeof v === 'string' && v ? v.split('\n').slice(0, 200) : [])
  const before = lines(r.input.old_string), after = lines(r.input.new_string ?? r.input.content)
  const title = r.toolName === 'Bash' ? 'Allow Claude to run this command?'
    : r.toolName === 'Write' ? 'Allow Claude to write this file?'
    : r.toolName === 'Edit' || r.toolName === 'MultiEdit' ? 'Allow Claude to edit this file?'
    : `Allow Claude to use ${toolLabel(r.toolName)}?`
  return (
    <div className="card permission" role="group" aria-label={title}>
      <div className="permission-head">{title}{r.agentId && <span className="tag">from a subagent</span>}</div>
      <div className="permission-body">
        {r.description && <p>{r.description}</p>}
        {r.reason && <p className="small">{r.reason}</p>}
        <div className="card-detail" tabIndex={0}>
          {command !== null && <pre><span className="prompt">$ </span><Code code={command} language="bash" /></pre>}
          {path !== null && <div className="path">{path}</div>}
          {(before.length > 0 || after.length > 0) && (
            <div className="diff-inner">
              {before.map((t, i) => <div key={`d${i}`} className="diff-line del"><span className="bar" /><span className="num">−</span><span className="src">{t}</span></div>)}
              {after.map((t, i) => <div key={`a${i}`} className="diff-line add"><span className="bar" /><span className="num">+</span><span className="src">{t}</span></div>)}
            </div>
          )}
          {command === null && path === null && <pre>{JSON.stringify(r.input, null, 2)}</pre>}
        </div>
        {note !== null && (
          <textarea className="field" autoFocus rows={2} aria-label="Note to send with the denial" placeholder="Tell Claude what to do instead" value={note} onChange={(e) => setNote(e.target.value)} />
        )}
        <div className="card-actions">
          {note !== null ? (
            <>
              <button type="button" className="button" onClick={() => setNote(null)}>Cancel</button>
              <button type="button" className="button primary" disabled={busy || !note.trim()} onClick={denyWithNote}>Deny with this note <Keys keys={['⌘', '⏎']} /></button>
            </>
          ) : (
            <>
              <button type="button" className="button" disabled={busy} onClick={() => setNote('')}>Deny with note</button>
              <button ref={deny} type="button" className="button" disabled={busy} title="Deny (⌘.)" onClick={() => send({ kind: 'deny' })}>Deny</button>
              <span className={`split${r.defaultToNo ? ' plain' : ''}`}>
                <button ref={allow} type="button" className={`button${r.defaultToNo ? '' : ' primary'}`} disabled={busy} onClick={() => send({ kind: 'allow' })}>
                  Allow once {!r.defaultToNo && <Keys keys={['⌘', '⏎']} />}
                </button>
                {r.always.length > 0 && (
                  <MenuButton className={`button split-more${r.defaultToNo ? '' : ' primary'}`} label="Always allow choices" align="end" menuClass="always-menu" disabled={busy}
                    entries={() => r.always.map((a, i) => ({
                      label: a.label, description: a.detail || undefined, title: a.title || undefined, hint: i === 0 && !r.defaultToNo ? '⇧⌘⏎' : undefined,
                      onSelect: () => send({ kind: 'allow', alwaysId: a.id })
                    }))}>
                    <ChevronDown size={15} />
                  </MenuButton>
                )}
              </span>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

const letter = (i: number): string => String.fromCharCode(65 + i)

function QuestionCard({ request: r, send, first, busy }: { request: Extract<PendingRequest, { kind: 'question' }>; send: Send; first: boolean; busy: boolean }): ReactNode {
  const [step, setStep] = useState(0)
  const [picked, setPicked] = useState<string[][]>(() => r.questions.map(() => []))
  const [other, setOther] = useState<string[]>(() => r.questions.map(() => ''))
  const root = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const q = r.questions[step]!
  const last = step === r.questions.length - 1
  const chosen = picked[step]!, free = other[step]!.trim()
  const ready = chosen.length > 0 || free.length > 0

  const rows = (): HTMLElement[] => [...root.current!.querySelectorAll<HTMLElement>('[data-row]')]
  const focused = !useContext(Quiet)
  useEffect(() => { if (first && focused) rows()[0]?.focus({ preventScroll: true }) }, [first, step])

  const advance = (p = picked, o = other): void => {
    if (!last) return setStep(step + 1)
    const answers: Record<string, string | string[]> = {}
    r.questions.forEach((question, i) => {
      const all = [...p[i]!, ...(o[i]!.trim() ? [o[i]!.trim()] : [])]
      answers[question.question] = question.multiSelect ? all : (all[0] ?? '')
    })
    send({ kind: 'answers', answers })
  }
  const choose = (label: string): void => {
    const next = picked.slice()
    if (q.multiSelect) next[step] = chosen.includes(label) ? chosen.filter((l) => l !== label) : [...chosen, label]
    else {
      next[step] = [label]
      const cleared = other.slice(); cleared[step] = ''
      setOther(cleared); setPicked(next)
      return advance(next, cleared)
    }
    setPicked(next)
  }
  useShortcuts(first && !busy, { deny: () => send({ kind: 'deny', message: 'The user dismissed the question.' }), allow: () => { if (ready) advance() } })

  return (
    <div ref={root} className="card question" role="group" aria-label={q.header || 'Question'}
      onKeyDown={(e) => {
        if (e.metaKey || busy) return
        const list = rows(), i = list.indexOf(document.activeElement as HTMLElement)
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); list[(i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus(); return }
        if (document.activeElement === input.current || e.key.length !== 1) return
        const n = e.key.toUpperCase().charCodeAt(0) - 65
        if (n >= 0 && n < q.options.length) { e.preventDefault(); choose(q.options[n]!.label) }
        else if (n === q.options.length) { e.preventDefault(); input.current?.focus() }
      }}>
      {r.questions.length > 1 && (
        <div className="question-step">
          <span>{q.header} · {step + 1} of {r.questions.length}</span>
          {step > 0 && <button type="button" className="link" onClick={() => setStep(step - 1)}>Back</button>}
        </div>
      )}
      <p className="question-text">{q.question}{q.multiSelect && <span className="muted"> Choose any that apply.</span>}</p>
      <div role={q.multiSelect ? 'group' : 'radiogroup'} aria-label={q.question}>
        {q.options.map((o, i) => {
          const on = chosen.includes(o.label)
          return (
            <button key={o.label} type="button" data-row className={`option${on ? ' on' : ''}`} role={q.multiSelect ? 'checkbox' : 'radio'} aria-checked={on} disabled={busy} onClick={() => choose(o.label)}>
              <span className="letter" aria-hidden>{letter(i)}</span>
              <span className="option-text"><span>{o.label}</span>{o.description && <small>{o.description}</small>}</span>
              {on && <Check size={16} aria-hidden />}
            </button>
          )
        })}
      </div>
      <div className="option other">
        <span className="letter" aria-hidden>{letter(q.options.length)}</span>
        <input ref={input} data-row placeholder="Something else" aria-label="Something else" value={other[step]} disabled={busy}
          onChange={(e) => {
            const o = other.slice(); o[step] = e.target.value; setOther(o)
            if (!q.multiSelect && e.target.value) { const p = picked.slice(); p[step] = []; setPicked(p) }
          }}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.metaKey && !e.nativeEvent.isComposing && ready) { e.preventDefault(); advance() } }} />
        <button type="button" className="icon-button" aria-label={last ? 'Send answer' : 'Next question'} disabled={!ready || busy} onClick={() => advance()}><ArrowUp size={16} /></button>
      </div>
    </div>
  )
}

function PlanCard({ request: r, send, first, busy }: { request: Extract<PendingRequest, { kind: 'plan' }>; send: Send; first: boolean; busy: boolean }): ReactNode {
  const [revising, setRevising] = useState(false)
  const [feedback, setFeedback] = useState('')
  const accept = useRef<HTMLButtonElement>(null)
  const primary: PermissionMode = r.autoModeOffered ? 'auto' : 'acceptEdits'
  const label = (m: PermissionMode): string => m === 'auto' ? 'Accept and use auto mode' : m === 'acceptEdits' ? 'Accept and allow edits' : 'Accept and ask each time'
  const approve = (mode: PermissionMode): void => send({ kind: 'approve-plan', mode })
  const revise = (): void => { if (feedback.trim()) send({ kind: 'reject-plan', feedback: feedback.trim(), interrupt: false }) }
  useEffect(() => { openPlan(r.plan) }, [r.requestId])
  const focused = !useContext(Quiet)
  useEffect(() => { if (first && focused) accept.current?.focus({ preventScroll: true }) }, [first])
  useShortcuts(first && !busy, { allow: () => (revising ? revise() : approve(primary)), deny: () => send({ kind: 'reject-plan', feedback: '', interrupt: true }) })
  return (
    <div className="card plan" role="group" aria-label="Claude proposed a plan">
      <div className="plan-head">
        <div><div>Claude proposed a plan</div><div className="muted ellipsis">{planTitle(r.plan)}</div></div>
        <button type="button" className="link accent" onClick={() => openPlan(r.plan)}>Open plan</button>
      </div>
      {revising && (
        <textarea className="field" autoFocus rows={3} aria-label="What should change" placeholder="What should change?" value={feedback}
          onChange={(e) => setFeedback(e.target.value)} />
      )}
      <div className="card-actions">
        <span className="spacer" />
        {revising ? (
          <>
            <button type="button" className="button" onClick={() => setRevising(false)}>Cancel</button>
            <button type="button" className="button primary" disabled={!feedback.trim() || busy} onClick={revise}>Send feedback <Keys keys={['⌘', '⏎']} /></button>
          </>
        ) : (
          <>
            <button type="button" className="button" disabled={busy} title="Reject and stop (⌘.)" onClick={() => send({ kind: 'reject-plan', feedback: '', interrupt: true })}>Reject</button>
            <button type="button" className="button" disabled={busy} onClick={() => setRevising(true)}>Revise…</button>
            <span className="split">
              <button ref={accept} type="button" className="button primary" disabled={busy} onClick={() => approve(primary)}>{label(primary)} <Keys keys={['⌘', '⏎']} /></button>
              <MenuButton className="button primary split-more" label="Other ways to accept" align="end" disabled={busy}
                entries={() => (['auto', 'acceptEdits', 'default'] as const).filter((m) => m !== 'auto' || r.autoModeOffered)
                  .map((m) => ({ label: label(m), onSelect: () => approve(m) }))}>
                <ChevronDown size={15} />
              </MenuButton>
            </span>
          </>
        )}
      </div>
    </div>
  )
}

export function Requests({ sessionId, pending }: { sessionId: string; pending: PendingRequest[] }): ReactNode {
  const [busy, setBusy] = useState<string | null>(null)
  return (
    <div className="requests">
      {pending.some((r) => r.kind !== 'permission') && <div className="needs-input" role="status"><span className="ring" aria-hidden /><span>Needs your input</span></div>}
      {pending.map((r, i) => {
        const send: Send = (reply) => {
          setBusy(r.requestId)
          void run(api.reply(sessionId, r.requestId, reply)).then(() => setBusy(null))
        }
        const props = { send, first: i === 0, busy: busy === r.requestId }
        return r.kind === 'permission' ? <Permission key={r.requestId} request={r} {...props} />
          : r.kind === 'question' ? <QuestionCard key={r.requestId} request={r} {...props} />
          : <PlanCard key={r.requestId} request={r} {...props} />
      })}
    </div>
  )
}
