import type { ReactNode } from 'react'
import { Gauge } from 'lucide-react'
import type { SessionSummary } from '@shared/types'
import { api } from '../api'
import { run, showUsage } from '../store'
import { useNow } from './ui'

const when = (at: number, now: number): string => {
  const date = new Date(at), time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return date.toDateString() === new Date(now).toDateString() ? time : `${date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}, ${time}`
}

export function LimitCard({ session, accountId, blocked }: { session: SessionSummary; accountId: string; blocked: boolean }): ReactNode {
  const now = useNow(15_000)
  const limit = session.limit!
  const over = now >= limit.resetsAt
  return (
    <div className="limit-card" role="status">
      <div className="limit-title"><Gauge size={16} aria-hidden />{limit.weekly ? 'Weekly limit reached' : 'Usage limit reached'}</div>
      <p>{limit.auto ? `Auto-resuming at ${when(limit.resetsAt, now)}` : over ? 'Your limit has reset.' : `Resets at ${when(limit.resetsAt, now)}`}</p>
      <div className="limit-actions">
        <button type="button" className="button" onClick={() => showUsage(session.id, accountId)}>View details</button>
        <label><input type="checkbox" checked={limit.auto} onChange={(e) => void run(api.setAutoContinue(session.id, e.target.checked))} />Auto-continue when limits reset</label>
        <button type="button" className="button" disabled={blocked} onClick={() => void run(api.continueNow(session.id))}>Try again</button>
      </div>
    </div>
  )
}
