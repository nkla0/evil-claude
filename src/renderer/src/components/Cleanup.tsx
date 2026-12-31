import { useEffect, useState, type ReactNode } from 'react'
import { BrushCleaning, ChevronDown, ChevronRight } from 'lucide-react'
import type { CleanupRating, SessionSummary } from '@shared/types'
import { api } from '../api'
import { run, select, useStore } from '../store'
import { ago, basename } from '../lib/format'

interface Item { rating: CleanupRating; s: SessionSummary }
const GROUPS = [
  { id: 'high', name: 'Safe to archive', range: '80–100', from: 80 },
  { id: 'mid', name: 'Worth a look', range: '50–79', from: 50 },
  { id: 'low', name: 'Keep', range: '1–49', from: 1 }
] as const

const archive = async (ids: string[], archived: boolean): Promise<string[]> => {
  const done: string[] = []
  for (const id of ids) if ((await run(api.updateSummary(id, { archived }))) !== undefined) done.push(id)
  return done
}

function Row({ item, picked, toggle }: { item: Item; picked: boolean; toggle: () => void }): ReactNode {
  const { rating, s } = item
  return (
    <li className={`clean-row${picked ? ' picked' : ''}`}>
      <input type="checkbox" checked={picked} onChange={toggle} aria-label={`Select ${s.title}`} />
      <span className={`clean-score ${rating.score >= 80 ? 'high' : rating.score >= 50 ? 'mid' : 'low'}`} title={`Uselessness ${rating.score} of 100`}>{rating.score}</span>
      <button type="button" className="clean-text" onClick={toggle}>
        <span>{s.title}</span>
        <small>{rating.reason}</small>
        <small className="clean-meta">{[basename(s.cwd), ago(Date.now() - s.updatedAt), `${rating.messages} ${rating.messages === 1 ? 'message' : 'messages'}`, s.pinned ? 'Pinned' : '', s.scheduledTask ? 'Scheduled run' : ''].filter(Boolean).join(' · ')}</small>
      </button>
      <button type="button" className="button clean-open" onClick={() => select(s.id)}>Open</button>
    </li>
  )
}

export function Cleanup(): ReactNode {
  const state = useStore((s) => s.cleanup)
  const sessions = useStore((s) => s.sessions)
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const [open, setOpen] = useState({ high: true, mid: true, low: false })
  const [archived, setArchived] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  useEffect(() => { void api.getCleanup().then((r) => { if (r.ok) useStore.setState({ cleanup: r.value }) }) }, [])
  if (!state) return <div className="scheduled" />

  const byId = new Map(sessions.map((s) => [s.id, s]))
  // Archived and deleted chats drop out, as do ones that have started working since.
  const items = state.ratings.flatMap((rating): Item[] => {
    const s = byId.get(rating.id)
    return s && !s.archived && s.status !== 'running' && s.status !== 'waiting' ? [{ rating, s }] : []
  }).sort((a, b) => b.rating.score - a.rating.score || a.s.updatedAt - b.s.updatedAt)
  const chosen = items.filter((one) => picked.has(one.s.id)).map((one) => one.s.id)
  const pick = (ids: string[], on: boolean): void => setPicked((now) => { const next = new Set(now); for (const id of ids) if (on) next.add(id); else next.delete(id); return next })
  const percent = state.total ? Math.round((state.done / state.total) * 100) : 0

  return (
    <div className="scheduled"><div className="scheduled-list cleanup">
      <div className="clean-head">
        <h1>Cleanup</h1>
        {state.running
          ? <button type="button" className="button" onClick={() => void run(api.stopCleanup())}>Stop</button>
          : state.scannedAt !== null && <button type="button" className="button" onClick={() => { setArchived([]); setPicked(new Set()); void run(api.scanCleanup()) }}>Scan again</button>}
      </div>
      {state.running && (
        <div className="clean-progress" role="status">
          <span>Haiku is reading your chats… {state.done} of {state.total}</span>
          <span className="meter"><span style={{ width: `${percent}%` }} /></span>
        </div>
      )}
      {state.error && <p className="clean-error" role="alert">The scan could not finish: {state.error}</p>}
      {!state.running && state.scannedAt === null && (
        <div className="clean-start">
          <BrushCleaning size={26} strokeWidth={1.5} aria-hidden />
          <p>Haiku reads the start and end of each chat and scores how useless it is, from 1 (keep) to 100 (safe to archive). Nothing is archived until you choose.</p>
          <button type="button" className="button primary" onClick={() => void run(api.scanCleanup())}>Scan chats</button>
        </div>
      )}
      {archived.length > 0 && (
        <div className="clean-done" role="status">
          <span>Archived {archived.length} {archived.length === 1 ? 'chat' : 'chats'}.</span>
          <button type="button" className="link accent" onClick={() => { const ids = archived; setArchived([]); void archive(ids, false) }}>Undo</button>
        </div>
      )}
      {state.scannedAt !== null && (
        <>
          <p className="muted clean-summary">{items.length} chats rated · scanned {ago(Date.now() - state.scannedAt)} · about {state.cost < 0.005 ? '<$0.01' : `$${state.cost.toFixed(2)}`}</p>
          {GROUPS.map((group, i) => {
            const rows = items.filter((one) => one.rating.score >= group.from && (i === 0 || one.rating.score < GROUPS[i - 1]!.from))
            if (!rows.length) return null
            const ids = rows.map((one) => one.s.id)
            const all = ids.every((id) => picked.has(id))
            return (
              <section key={group.id} aria-label={group.name}>
                <div className="clean-group">
                  <button type="button" aria-expanded={open[group.id]} onClick={() => setOpen({ ...open, [group.id]: !open[group.id] })}>
                    {open[group.id] ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
                    <strong>{group.name}</strong><span>{group.range} · {rows.length}</span>
                  </button>
                  <button type="button" className="link" onClick={() => pick(ids, !all)}>{all ? 'Clear' : 'Select all'}</button>
                </div>
                {open[group.id] && <ul>{rows.map((item) => <Row key={item.s.id} item={item} picked={picked.has(item.s.id)} toggle={() => pick([item.s.id], !picked.has(item.s.id))} />)}</ul>}
              </section>
            )
          })}
          {!items.length && !state.running && <p className="muted">Nothing left to tidy.</p>}
        </>
      )}
      {chosen.length > 0 && (
        <div className="clean-bar">
          <span>{chosen.length} selected</span>
          <button type="button" className="button" onClick={() => setPicked(new Set())}>Clear</button>
          <button type="button" className="button primary" disabled={busy} onClick={() => {
            setBusy(true)
            void archive(chosen, true).then((done) => { setArchived(done); setPicked(new Set()); setBusy(false) })
          }}>Archive {chosen.length}</button>
        </div>
      )}
    </div></div>
  )
}
