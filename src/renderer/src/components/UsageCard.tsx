import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { RefreshCw, X } from 'lucide-react'
import type { UsageReport, UsageWindow } from '@shared/types'
import { countdown, curve, pace, SESSION_MS, WEEK_MS, type Point } from '@shared/usage'
import { api } from '../api'
import { closeUsage, useStore } from '../store'
import { ago, resetTime, tokens } from '../lib/format'
import { WeekCosts } from './Costs'
import { across, BOTTOM, DaysChart, H, RIGHT_GAP, TOP, W } from './DaysChart'
import { useNow } from './ui'

const percent = (n: number): string => `${Math.round(n * 100)}%`
const clock = (at: number): string => new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
const moment = (at: number, length: number): string => (length === WEEK_MS ? `${new Date(at).toLocaleDateString('en-US', { weekday: 'short' })} ` : '') + clock(at)

function Level({ name, value, tone }: { name: string; value: number; tone: string }): ReactNode {
  return (
    <div className={`uc-level ${tone}`}>
      <span>{name}</span>
      <span className="uc-track" role="meter" aria-label={name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)}><i style={{ width: percent(Math.min(1, value)) }} /></span>
      <b>{percent(value)}</b>
    </div>
  )
}

function Limit({ name, window, length, now }: { name: string; window: UsageWindow | null; length: number; now: number }): ReactNode {
  if (!window || window.resetsAt <= now) return <section className="uc-limit"><h3>{name}</h3><p className="uc-count">–</p><p>{window ? 'It has reset. A new one starts with your next message.' : 'No figures yet.'}</p></section>
  const { used, gone, ends, runsOutAt } = pace(window, length, now)
  const verdict = used >= 1 ? 'Limit reached.' : runsOutAt !== null ? `At this rate you run out around ${moment(runsOutAt, length)}.` : ends === null ? 'Too early to tell your pace.' : `At this rate you end at about ${percent(ends)}.`
  return (
    <section className="uc-limit" aria-label={name}>
      <h3>{name}</h3>
      <p className="uc-count" role="timer" aria-live="off">{countdown(window.resetsAt - now)}</p>
      <p>{resetTime(window.resetsAt)}</p>
      <Level name="Used" value={used} tone={used >= 0.9 ? 'critical' : used >= 0.75 ? 'warn' : 'used'} />
      <Level name="Time gone" value={gone} tone="time" />
      <p className={used >= 1 || runsOutAt !== null ? 'warning' : ''}>{verdict}</p>
    </section>
  )
}

const [LEFT, RIGHT] = [38, W - RIGHT_GAP]

function SessionChart({ window, asOf, report }: { window: UsageWindow; asOf: number; report: UsageReport }): ReactNode {
  const [at, setAt] = useState<number | null>(null)
  const start = window.resetsAt - SESSION_MS
  const x = (when: number): number => LEFT + ((when - start) / SESSION_MS) * (RIGHT - LEFT)
  const y = (value: number): number => BOTTOM - Math.min(1, value) * (BOTTOM - TOP)
  const line = curve(window, asOf, report.readings.filter(([, , resetsAt]) => Math.abs(resetsAt - window.resetsAt) < 10 * 60_000).map(([when, value]): Point => [when, value]), report.activity)
  const path = line.map(([when, value], i) => `${i ? 'L' : 'M'}${x(when).toFixed(1)} ${y(value).toFixed(1)}`).join('')
  const end = line.at(-1)!
  let shown: Point = end
  if (at !== null && at < end[0]) {
    const i = Math.max(1, line.findIndex(([when]) => when >= at)), [a, b] = [line[i - 1]!, line[i]!]
    shown = [Math.max(start, at), b[0] === a[0] ? b[1] : a[1] + (b[1] - a[1]) * Math.max(0, (at - a[0]) / (b[0] - a[0]))]
  }
  return (
    <figure>
      <figcaption><span>This session</span><span>{percent(shown[1])} at {clock(shown[0])}</span></figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Usage this session: ${percent(end[1])} at ${clock(end[0])}. An even pace would be ${percent((end[0] - start) / SESSION_MS)}.`}
        onPointerMove={(e) => setAt(start + ((across(e) - LEFT) / (RIGHT - LEFT)) * SESSION_MS)} onPointerLeave={() => setAt(null)}>
        <rect width={W} height={H} fill="none" pointerEvents="all" />
        {[0, 0.5, 1].map((value) => <g key={value}><line className="grid" x1={LEFT} x2={RIGHT} y1={y(value)} y2={y(value)} /><text x={LEFT - 6} y={y(value) + 4} textAnchor="end">{value * 100}%</text></g>)}
        <line className="even" x1={x(start)} y1={y(0)} x2={x(window.resetsAt)} y2={y(1)} />
        <path className="area" d={`${path}L${x(end[0]).toFixed(1)} ${BOTTOM}L${LEFT} ${BOTTOM}Z`} /><path className="line" d={path} />
        {at !== null && <line className="cross" x1={x(shown[0])} x2={x(shown[0])} y1={TOP} y2={BOTTOM} />}
        <circle cx={x(shown[0])} cy={y(shown[1])} r={4} />
        <text x={LEFT} y={H - 5}>{clock(start)}</text><text x={RIGHT} y={H - 5} textAnchor="end">{clock(window.resetsAt)}</text>
      </svg>
      <p><i className="uc-dash" aria-hidden />Even pace</p>
    </figure>
  )
}

/** What `/usage` shows. It is only on the screen: nothing of it is sent to Claude or kept in the chat. */
export function UsageCard({ chat, accountId }: { chat: string; accountId: string }): ReactNode {
  const account = useStore((s) => s.accounts.find((a) => a.id === accountId))
  const several = useStore((s) => s.accounts.length > 1)
  const now = useNow(1000)
  const [report, setReport] = useState<UsageReport | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [tab, setTab] = useState<'usage' | 'cost'>('usage')
  const [tick, setTick] = useState(0)
  const refresh = useCallback(async (): Promise<void> => {
    setBusy(true)
    setTick((n) => n + 1)
    const r = await api.getUsage(accountId)
    setBusy(false)
    if (r.ok) setReport(r.value)
    setProblem(r.ok ? '' : r.message)
  }, [accountId])
  useEffect(() => { void refresh() }, [refresh])
  const { usage } = account ?? {}
  // Once at the reset, to show the new session.
  const resetsAt = usage?.fiveHour?.resetsAt ?? 0
  const asked = useRef(0)
  useEffect(() => { if (report && resetsAt && now > resetsAt + 5000 && asked.current !== resetsAt) { asked.current = resetsAt; void refresh() } }, [now, resetsAt, report, refresh])
  if (!account) return null
  const session = usage?.fiveHour && usage.fiveHour.resetsAt > now ? usage.fiveHour : null
  return (
    <section className="usage-card" aria-label="Plan usage">
      <header>
        <h2 className="sr">Usage</h2>
        <div className="segmented text" role="group" aria-label="What to show"><button type="button" aria-pressed={tab === 'usage'} onClick={() => setTab('usage')}>Usage</button><button type="button" aria-pressed={tab === 'cost'} onClick={() => setTab('cost')}>API cost</button></div>
        <span className="muted">{tab === 'usage' && [several ? account.label : '', account.plan].filter(Boolean).join(' · ')}</span><span className="spacer" />
        {tab === 'usage' && usage && now - usage.asOf > 120_000 && <span className="muted">As of {ago(now - usage.asOf)}</span>}
        <button type="button" className="icon-button small" aria-label="Refresh usage" title="Refresh" disabled={busy} onClick={() => void refresh()}><RefreshCw size={14} className={busy ? 'spin' : ''} /></button>
        <button type="button" className="icon-button small" aria-label="Close usage" title="Close" onClick={() => closeUsage(chat)}><X size={15} /></button>
      </header>
      {tab === 'cost' ? <WeekCosts tick={tick} /> : <>
      <div className="uc-pair">
        <Limit name="Current session" window={usage?.fiveHour ?? null} length={SESSION_MS} now={now} />
        <Limit name="This week" window={usage?.sevenDay ?? null} length={WEEK_MS} now={now} />
      </div>
      {problem ? <p className="uc-note warning" role="status">{problem}</p> : !report ? <p className="uc-note" role="status">Adding up your tokens…</p> : (
        <>
          <div className="uc-pair">
            {session && usage ? <SessionChart window={session} asOf={usage.asOf} report={report} /> : <p className="uc-note">The session graph appears once a session is running.</p>}
            <DaysChart title="Tokens by day" days={report.days} show={tokens} note="All chats on this Mac, without cache reads" />
          </div>
          <p className="uc-note">Percentages come from Claude. Between readings, the session line is estimated from your tokens on this Mac.{account.kind === 'token' ? ' This account’s figures update when Claude replies.' : ''}</p>
        </>
      )}
      </>}
    </section>
  )
}
