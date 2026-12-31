import { useEffect, useState, type ReactNode } from 'react'
import { RefreshCw } from 'lucide-react'
import type { MasterRoute, PendingRequest, SessionSummary } from '@shared/types'
import { api } from '../api'
import { run, select, setPrefs, useStore } from '../store'
import { ago, basename, modelName } from '../lib/format'
import { Quiet } from '../lib/quiet'
import { Requests } from './Cards'
import { Status } from './Sidebar'
import { sendsAt } from './SendLater'

const COORDINATE = 'Act as the coordinator for this: plan it, delegate to subagents where that helps, and report back.\n\n'
const NEW = 'new:'

/** A proposed place for a request, to be changed or approved before anything is sent. */
function Proposal({ request, route, onDone, onCancel }: { request: string; route: MasterRoute; onDone: (id: string) => void; onCancel: () => void }): ReactNode {
  const sessions = useStore((s) => s.sessions)
  const chats = sessions.filter((s) => !s.archived && !s.scheduledTask && !s.externallyOpen).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 40)
  const folders = [...new Set([route.cwd, ...chats.map((s) => s.cwd.replace(/\/\.claude\/worktrees\/.*$/, ''))].filter(Boolean))]
  const [target, setTarget] = useState(chats.some((s) => s.id === route.sessionId) ? route.sessionId! : `${NEW}${route.cwd}`)
  const [busy, setBusy] = useState(false)
  const fresh = target.startsWith(NEW)
  const send = async (): Promise<void> => {
    setBusy(true)
    let id = target
    if (fresh) {
      const { draftConfig, defaults } = useStore.getState()
      const base = draftConfig ?? defaults
      const made = base ? await run(api.createSession({ ...base, cwd: target.slice(NEW.length) })) : undefined
      if (!made) return setBusy(false)
      id = made.summary.id
    }
    const sent = await run(api.send(id, fresh ? `${COORDINATE}${request}` : request, []))
    setBusy(false)
    if (sent !== undefined) onDone(id)
  }
  return (
    <div className="master-card proposal">
      <label>Send to
        <select className="field" value={target} onChange={(e) => setTarget(e.target.value)}>
          <optgroup label="New coordinator">{folders.map((folder) => <option key={folder} value={`${NEW}${folder}`}>New chat in {basename(folder)}</option>)}</optgroup>
          <optgroup label="Existing chat">{chats.map((s) => <option key={s.id} value={s.id}>{s.title} · {basename(s.cwd)}</option>)}</optgroup>
        </select>
      </label>
      {route.reason && <p className="muted">{route.reason}</p>}
      {fresh && <p className="muted">It will be sent with: “{COORDINATE.trim()}”</p>}
      <div className="master-actions">
        <button type="button" className="button" onClick={onCancel}>Cancel</button>
        <button type="button" className="button primary" disabled={busy} onClick={() => void send()}>Send</button>
      </div>
    </div>
  )
}

function Ask({ model }: { model: string }): ReactNode {
  const [text, setText] = useState('')
  const [route, setRoute] = useState<MasterRoute | null>(null)
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState<string | null>(null)
  const title = useStore((s) => s.sessions.find((one) => one.id === sent)?.title)
  const find = async (): Promise<void> => {
    if (!text.trim() || busy) return
    setBusy(true); setSent(null)
    const found = await run(api.masterRoute(model, text.trim()))
    setBusy(false)
    if (found) setRoute(found)
  }
  return (
    <section aria-label="New request">
      <div className="master-ask">
        <textarea rows={3} value={text} placeholder="What do you need done? It goes to the right chat, or a new coordinator." aria-label="Your request"
          onChange={(e) => { setText(e.target.value); setRoute(null) }}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void find() } }} />
        <button type="button" className="button primary" disabled={!text.trim() || busy} onClick={() => void find()}>{busy ? 'Looking…' : 'Find a home'}</button>
      </div>
      {route && <Proposal key={`${route.sessionId}${route.cwd}`} request={text.trim()} route={route} onCancel={() => setRoute(null)} onDone={(id) => { setRoute(null); setText(''); setSent(id) }} />}
      {sent && <p className="muted" role="status">Sent to {title ?? 'the new chat'}. <button type="button" className="link accent" onClick={() => select(sent)}>Open</button></p>}
    </section>
  )
}

function Head({ s, note }: { s: SessionSummary; note: string }): ReactNode {
  return (
    <div className="master-head">
      <Status s={s} /><span className="master-title">{s.title}</span><small>{[basename(s.cwd), note].filter(Boolean).join(' · ')}</small>
      <button type="button" className="button" onClick={() => select(s.id)}>Open</button>
    </div>
  )
}

export function Master(): ReactNode {
  const sessions = useStore((s) => s.sessions)
  const models = useStore((s) => s.models)
  const model = useStore((s) => s.prefs.masterModel) ?? 'haiku'
  const recap = useStore((s) => s.prefs.recap)
  const [inbox, setInbox] = useState<{ id: string; pending: PendingRequest[] }[]>([])
  const [busy, setBusy] = useState(false)
  // A chat that starts or stops waiting changes the list of chats, so that is when to look again.
  useEffect(() => {
    const look = (): void => { void api.getInbox().then((r) => { if (r.ok) setInbox(r.value) }) }
    look()
    // A chat with two approvals queued does not change when the first is answered.
    const timer = setInterval(look, 2000)
    return () => clearInterval(timer)
  }, [sessions])

  const live = sessions.filter((s) => !s.archived).sort((a, b) => b.updatedAt - a.updatedAt)
  const asking = inbox.flatMap((one) => { const s = live.find((x) => x.id === one.id); return s ? [{ s, pending: one.pending }] : [] })
  const stopped = live.filter((s) => !asking.some((one) => one.s.id === s.id) && (s.limit || s.status === 'error'))
  const finished = live.filter((s) => s.unread && s.status === 'idle' && !s.limit && !s.scheduledTask && !s.projectThread).slice(0, 8)
  const working = live.filter((s) => s.status === 'running')
  const count = asking.length + stopped.length + finished.length
  const update = async (): Promise<void> => {
    setBusy(true)
    const made = await run(api.masterRecap(model))
    setBusy(false)
    if (made) setPrefs({ recap: made })
  }

  return (
    <div className="scheduled"><div className="scheduled-list master">
      <div className="clean-head">
        <h1>Master</h1>
        <label className="master-model">Model
          <select className="field" value={model} onChange={(e) => setPrefs({ masterModel: e.target.value })}>
            {!models.some((m) => m.value === model) && <option value={model}>{model === 'haiku' ? 'Haiku' : modelName(model)}</option>}
            {models.map((m) => <option key={m.value} value={m.value}>{m.displayName}</option>)}
          </select>
        </label>
      </div>
      <Ask model={model} />

      <section aria-label="Needs you">
        <h2>Needs you <span>{count}</span></h2>
        {!count && <p className="muted">Nothing is waiting on you.</p>}
        {asking.map(({ s, pending }) => (
          <div key={s.id} className="master-card">
            <Head s={s} note="waiting for your answer" />
            {/* Away from the chat: no shortcuts and no grabbing focus. */}
            <Quiet.Provider value><Requests sessionId={s.id} pending={pending} /></Quiet.Provider>
          </div>
        ))}
        {stopped.map((s) => (
          <div key={s.id} className="master-card"><Head s={s} note={s.limit ? (s.limit.auto ? `resumes at ${sendsAt(s.limit.resetsAt)}` : 'stopped at a usage limit') : 'stopped with an error'} /></div>
        ))}
        {finished.map((s) => <div key={s.id} className="master-card"><Head s={s} note={`finished ${ago(Date.now() - s.updatedAt)}`} /></div>)}
      </section>

      <section aria-label="Working now">
        <h2>Working now <span>{working.length}</span></h2>
        {!working.length && <p className="muted">No chat is working.</p>}
        {working.map((s) => <div key={s.id} className="master-card"><Head s={s} note={recap?.items.find((one) => one.id === s.id)?.summary ?? ''} /></div>)}
      </section>

      <section aria-label="Recaps">
        <div className="master-recap-head">
          <h2>Recaps</h2>
          <button type="button" className="button" disabled={busy} onClick={() => void update()}><RefreshCw size={14} aria-hidden />{busy ? 'Reading chats…' : recap ? 'Update' : 'Write recaps'}</button>
        </div>
        {recap ? (
          <>
            <p className="muted">{ago(Date.now() - recap.at)} · about {recap.cost < 0.005 ? '<$0.01' : `$${recap.cost.toFixed(2)}`}</p>
            <p className="master-overview">{recap.overview}</p>
            {recap.items.map((item) => {
              const s = live.find((x) => x.id === item.id)
              if (!s) return null
              return (
                <div key={s.id} className="master-card">
                  <Head s={s} note={ago(Date.now() - s.updatedAt)} />
                  <p>{item.summary}</p>
                  {item.attention && <p className="master-attention">{item.attention}</p>}
                </div>
              )
            })}
          </>
        ) : <p className="muted">A short note on each chat from the last two days, and what it needs from you. It uses the model above, only when you ask.</p>}
      </section>
    </div></div>
  )
}
