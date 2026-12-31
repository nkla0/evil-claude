import { useEffect, useRef, type ReactNode } from 'react'
import { ChartColumn, RefreshCw } from 'lucide-react'
import { refreshStats, useStore } from '../store'
import { dayAndTime } from '../lib/format'
import { CostPage } from './Costs'
import { ClawdWheel } from './ClawdWheel'
import { Empty } from './ui'

const STALE = 10 * 60_000

export function StatsControls(): ReactNode {
  const { updatedAt, busy } = useStore((s) => s.stats)
  const tab = useStore((s) => s.statsTab)
  const tabs = (
    <div className="segmented text" role="group" aria-label="What to show">
      {([['tokens', 'Tokens'], ['cost', 'API cost']] as const).map(([id, label]) => <button key={id} type="button" aria-pressed={tab === id} onClick={() => useStore.setState({ statsTab: id })}>{label}</button>)}
    </div>
  )
  if (tab === 'cost') return <><button type="button" className="icon-button" aria-label="Update costs" title="Update costs" onClick={() => useStore.setState((s) => ({ costTick: s.costTick + 1 }))}><RefreshCw size={15} /></button>{tabs}</>
  return (
    <>
      <span className="stats-when" role="status">{busy ? 'Updating…' : updatedAt ? `Updated ${dayAndTime(updatedAt).replace(/^(Today|Yesterday)/, (day) => day.toLowerCase())}` : ''}</span>
      <button type="button" className="icon-button" aria-label="Update stats" title="Update stats" disabled={busy} onClick={() => void refreshStats()}><RefreshCw size={15} className={busy ? 'spin' : ''} /></button>
      {tabs}
    </>
  )
}

/** The user's own usage tracker, in a frame of its own that can reach neither this app nor the network. */
export function Stats(): ReactNode {
  const { updatedAt, busy, error } = useStore((s) => s.stats)
  const tab = useStore((s) => s.statsTab)
  const frame = useRef<HTMLIFrameElement>(null)
  useEffect(() => { void refreshStats(STALE) }, [])
  useEffect(() => {
    const onMessage = (e: MessageEvent): void => {
      const key: unknown = e.source === frame.current?.contentWindow ? e.data?.shortcut : null
      if (key === 'n' || key === 'b' || key === ',') window.dispatchEvent(new KeyboardEvent('keydown', { key, metaKey: true, bubbles: true, cancelable: true }))
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])
  if (tab === 'cost') return <CostPage />
  if (!updatedAt) {
    return error
      ? <Empty title="Stats didn’t load" icon={<ChartColumn size={22} aria-hidden />}><p>{error}</p><button type="button" className="button primary" onClick={() => void refreshStats()}>Try again</button></Empty>
      : <div className="stats busy"><ClawdWheel label="Adding up your usage" /></div>
  }
  return (
    <div className={`stats${busy ? ' busy' : ''}`}>
      {error && <p className="stats-error" role="alert">Couldn’t update, so these are the last numbers. {error}</p>}
      <iframe key={updatedAt} ref={frame} title="Usage stats" src={`stats://page/?${updatedAt}`} sandbox="allow-scripts allow-same-origin allow-downloads" />
      {busy && <ClawdWheel label="Updating your stats" />}
    </div>
  )
}
