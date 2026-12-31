import type { ReactNode } from 'react'
import { CircleX } from 'lucide-react'
import { load, newSession, useStore } from '../store'
import { errorText } from '../lib/format'
import { Transcript } from './Transcript'
import { Guard } from './Guard'
import { Composer } from './Composer'
import { Terminal } from './Terminal'
import { UsageCard } from './UsageCard'
import { Empty } from './ui'

export function Conversation(): ReactNode {
  const id = useStore((s) => s.activeId)
  const data = useStore((s) => (id ? s.data[id] : undefined))
  const running = useStore((s) => { const x = s.sessions.find((v) => v.id === id); return x?.status === 'running' || x?.status === 'waiting' })
  const card = useStore((s) => s.usageCards.new)
  if (!id) {
    return (
      <div className="new-session">
        <h2 className="greeting">What’s up next?</h2>
        {card && <UsageCard key={card.at} chat="new" accountId={card.accountId} />}
        <Composer hero />
      </div>
    )
  }
  if (!data || (data.loading && !data.items.length)) return <div className="column skeleton" role="status" aria-label="Loading conversation"><span /><span /><span /></div>
  if (data.error) {
    const t = errorText(data.error.code, data.error.message)
    return (
      <Empty title={t.title} icon={<CircleX size={22} aria-hidden />}>
        <p>{t.body}</p>
        <div className="empty-actions">
          <button type="button" className="button primary" onClick={() => void load(id)}>Try again</button>
          {(data.error.code === 'account-not-ready' || data.error.code === 'account-mismatch') && <button type="button" className="button" onClick={() => useStore.setState({ dialog: { kind: 'add-account' }, addEvent: null })}>Add account</button>}
          <button type="button" className="button" onClick={() => newSession()}>New session</button>
        </div>
      </Empty>
    )
  }
  if (data.mode === 'cli') return <Terminal key={id} sessionId={id} />
  return (
    <>
      <Guard key={id} resetKey={data.items}><Transcript sessionId={id} data={data} running={running} /></Guard>
      <Composer />
    </>
  )
}
