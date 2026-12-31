import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { TopChats } from './ChatCost'
import { ChartColumn } from 'lucide-react'
import type { CostRow } from '@shared/types'
import { KINDS, PRICES_FROM, sum } from '@shared/pricing'
import type { Point } from '@shared/usage'
import { api } from '../api'
import { useStore } from '../store'
import { modelName, tokens } from '../lib/format'
import { ClawdWheel } from './ClawdWheel'
import { DaysChart } from './DaysChart'
import { Empty } from './ui'

export const money = (n: number): string => (n > 0 && n < 0.01 ? '<$0.01' : n.toLocaleString('en-US', { style: 'currency', currency: 'USD' }))
const midnight = (back: number): number => { const now = new Date(); return new Date(now.getFullYear(), now.getMonth(), now.getDate() - back).getTime() }
/** The last days by their first moment, today last. */
const lastDays = (count: number): number[] => Array.from({ length: count }, (_, i) => midnight(count - 1 - i))

function useCosts(days: number, tick = 0): { rows: CostRow[] | null; problem: string } {
  const [state, setState] = useState<{ rows: CostRow[] | null; problem: string }>({ rows: null, problem: '' })
  useEffect(() => {
    let live = true
    void api.getCosts(days).then((r) => { if (live) setState((was) => (r.ok ? { rows: r.value, problem: '' } : { rows: was.rows, problem: r.message })) })
    return () => { live = false }
  }, [days, tick])
  return state
}

function figures(rows: CostRow[], count: number): { total: number; today: number; days: Point[]; models: [string, number][]; kinds: [string, number][]; unpriced: [string, number][] } {
  const starts = lastDays(count), from = starts[0]!, today = starts.at(-1)!
  const perDay = new Map(starts.map((at) => [at, 0])), models = new Map<string, number>(), unpriced = new Map<string, number>(), kinds = KINDS.map(() => 0)
  for (const { day, model, cost, tokens: count } of rows) {
    if (day < from) continue
    if (!cost) { unpriced.set(model, (unpriced.get(model) ?? 0) + count); continue }
    const all = sum(cost)
    perDay.set(day, (perDay.get(day) ?? 0) + all)
    models.set(model, (models.get(model) ?? 0) + all)
    cost.forEach((one, i) => { kinds[i]! += one })
  }
  const days = [...perDay].sort((a, b) => a[0] - b[0])
  return { total: sum(days.map(([, value]) => value)), today: perDay.get(today) ?? 0, days, models: [...models].sort((a, b) => b[1] - a[1]), kinds: KINDS.map((name, i): [string, number] => [name, kinds[i]!]).filter(([, value]) => value > 0), unpriced: [...unpriced] }
}

function Shares({ title, list }: { title: string; list: [string, number][] }): ReactNode {
  const most = Math.max(...list.map(([, value]) => value))
  return (
    <figure>
      <figcaption><span>{title}</span></figcaption>
      <ul className="uc-shares">{list.map(([name, value]) => <li key={name}><span>{name}</span><b>{money(value)}</b><span className="uc-track" aria-hidden><i style={{ width: `${(value / most) * 100}%` }} /></span></li>)}</ul>
    </figure>
  )
}
const Total = ({ name, value }: { name: string; value: number }): ReactNode => <section className="uc-limit"><h3>{name}</h3><p className="uc-count">{money(value)}</p></section>

function Fine({ unpriced }: { unpriced: [string, number][] }): ReactNode {
  return (
    <p className="uc-note">What your chats on this Mac would cost at Anthropic’s API list prices from {PRICES_FROM}. It isn’t a bill.
      {unpriced.length > 0 && ` Not counted, as their price isn’t known here: ${unpriced.map(([model, count]) => `${modelName(model)} (${tokens(count)} tokens)`).join(', ')}.`}</p>
  )
}

/** The second tab of the `/usage` card. */
export function WeekCosts({ tick }: { tick: number }): ReactNode {
  const { rows, problem } = useCosts(7, tick)
  const all = useMemo(() => rows && figures(rows, 7), [rows])
  if (!all) return <p className={`uc-note${problem ? ' warning' : ''}`} role="status">{problem || 'Working out the cost…'}</p>
  return (
    <>
      <div className="uc-pair"><Total name="Last 7 days" value={all.total} /><Total name="Today" value={all.today} /></div>
      {all.total > 0 && <div className="uc-pair"><DaysChart title="Cost by day" days={all.days} show={money} /><Shares title="By model" list={all.models.map(([model, value]) => [modelName(model), value])} /></div>}
      <Fine unpriced={all.unpriced} />
    </>
  )
}

const RANGES = [[7, '7 days'], [30, '30 days'], [0, 'All time']] as const

/** The Stats page's own cost view, beside the user's tracker. */
export function CostPage(): ReactNode {
  const { rows, problem } = useCosts(3650, useStore((s) => s.costTick))
  const [range, setRange] = useState<number>(0)
  const all = useMemo(() => {
    if (!rows) return null
    // Rounded, as a day is an hour longer or shorter when the clocks change.
    const age = rows.length ? Math.round((midnight(0) - Math.min(...rows.map(({ day }) => day))) / 86_400_000) + 1 : 1
    const count = range || Math.max(7, age)
    return { ...figures(rows, count), count: Math.min(count, age) }
  }, [rows, range])
  if (!all) return <div className="stats busy">{problem ? <Empty title="Costs didn’t load" icon={<ChartColumn size={22} aria-hidden />}><p>{problem}</p></Empty> : <ClawdWheel label="Working out the cost" />}</div>
  return (
    <div className="stats costs"><div className="cost-page">
      <header>
        <div><p className="cost-total">{money(all.total)}</p><p>{range ? `API cost equivalent, last ${range} days` : 'API cost equivalent, all chats on this Mac'}</p></div>
        <div className="segmented text" role="group" aria-label="Period">{RANGES.map(([value, label]) => <button key={value} type="button" aria-pressed={range === value} onClick={() => setRange(value)}>{label}</button>)}</div>
      </header>
      <div className="uc-pair"><Total name="Today" value={all.today} /><Total name="Average per day" value={all.total / all.count} /></div>
      {all.total > 0 && <>
        <DaysChart title="Cost by day" days={all.days} show={money} width={760} />
        <div className="uc-pair"><Shares title="By model" list={all.models.map(([model, value]) => [modelName(model), value])} /><Shares title="By type of token" list={all.kinds} /></div>
      </>}
      <TopChats />
      <Fine unpriced={all.unpriced} />
    </div></div>
  )
}
