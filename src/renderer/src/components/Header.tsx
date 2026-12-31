import type { ReactNode } from 'react'
import { ChatCost } from './ChatCost'
import { ChartColumn, ChevronLeft, ChevronRight, CodeXml, Ellipsis, Settings, Shield } from 'lucide-react'
import { api, isMock } from '../api'
import { ChatTools } from './ChatTools'
import { goBack, goForward, remoteControl, run, select, setPrefs, switchMode, toggleSide, useStore } from '../store'
import { longChatEntries } from './LongChat'
import { TaskHeader } from './Scheduled'
import { StatsControls } from './Stats'
import { MenuButton } from './ui'

const views = [['code', 'Code', CodeXml], ['stats', 'Stats', ChartColumn]] as const

/** Claude's own panel icon: wider than it is tall, with a short bar instead of a full divider. */
const Panel = ({ right }: { right?: boolean }): ReactNode => (
  <svg width="16" height="14" viewBox="0 0 16 14" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" aria-hidden>
    <rect x=".65" y=".65" width="14.7" height="12.7" rx="2.6" /><path d={right ? 'M12 4v6' : 'M4 4v6'} />
  </svg>
)

/** Sits over the sidebar (or the start of the header when collapsed), beside the traffic lights. */
export function WindowControls(): ReactNode {
  const view = useStore((s) => s.view)
  const back = useStore((s) => s.back.length)
  const forward = useStore((s) => s.forward.length)
  const collapsed = useStore((s) => s.prefs.collapsed)
  return (
    <div className="window-controls">
      {isMock && <span className="fake-lights" aria-hidden><i /><i /><i /></span>}
      <button type="button" className="icon-button" aria-label="Toggle sidebar" title="Toggle sidebar (⌘B)" aria-pressed={!collapsed} onClick={() => setPrefs({ collapsed: !collapsed })}><Panel /></button>
      <button type="button" className="icon-button arrow" aria-label="Back" disabled={!back} onClick={goBack}><ChevronLeft size={18} /></button>
      <button type="button" className="icon-button arrow" aria-label="Forward" disabled={!forward} onClick={goForward}><ChevronRight size={18} /></button>
      <div className="segmented" role="group" aria-label="Section">
        {views.map(([id, label, Icon]) => (
          <button key={id} type="button" aria-pressed={view === id} aria-label={label} title={label} onClick={() => useStore.setState({ view: id })}><Icon size={18} strokeWidth={1.75} /></button>
        ))}
        <button type="button" aria-label="Settings" title="Settings (⌘,)" aria-haspopup="dialog" onClick={() => useStore.setState({ settings: 'accounts' })}><Settings size={16} strokeWidth={1.75} /></button>
      </div>
    </div>
  )
}

export function Header(): ReactNode {
  const id = useStore((s) => s.activeId)
  const view = useStore((s) => s.view)
  const session = useStore((s) => s.sessions.find((x) => x.id === s.activeId))
  const data = useStore((s) => (s.activeId ? s.data[s.activeId] : undefined))
  const collapsed = useStore((s) => s.prefs.collapsed)
  const sideOpen = useStore((s) => s.side || s.changes || s.plan !== null || s.agentPane !== null)
  const taskId = useStore((s) => s.taskId)
  if (view === 'scheduled') return <header className={`header${collapsed ? ' collapsed' : ''}${taskId ? '' : ' bare'}`}>{taskId && <TaskHeader id={taskId} />}</header>
  if (view === 'master') return <header className={`header bare${collapsed ? ' collapsed' : ''}`} />
  if (view === 'cleanup') return <header className={`header bare${collapsed ? ' collapsed' : ''}`} />
  const title = view === 'stats' ? 'Stats' : id ? (session?.title ?? 'Session') : 'New session'
  const busy = session?.status === 'running' || session?.status === 'waiting'
  return (
    <header className={`header${collapsed ? ' collapsed' : ''}`}>
      <h1 className={id && view === 'code' ? '' : 'muted'}>{title}</h1>
      {view === 'code' && session && (
        <MenuButton className="icon-button" label="Session actions" entries={() => [
          { label: session.pinned ? 'Unpin' : 'Pin', onSelect: () => void run(api.updateSummary(session.id, { pinned: !session.pinned })) },
          { label: session.archived ? 'Unarchive' : 'Archive', onSelect: () => { void run(api.updateSummary(session.id, { archived: !session.archived })); if (!session.archived) select(null) } },
          { label: session.remoteUrl ? 'Turn off Remote Control' : 'Remote Control', disabled: data?.mode === 'cli' || session.externallyOpen, onSelect: () => void remoteControl(session.id, !session.remoteUrl) },
          { label: 'Delete', danger: true, onSelect: () => useStore.setState({ dialog: { kind: 'delete', sessionId: session.id, title: session.title } }) },
          ...(data?.items.length ? ['separator' as const, ...longChatEntries(session.id, busy || session.externallyOpen || data.mode === 'cli')] : [])
        ]}><Ellipsis size={17} /></MenuButton>
      )}
      {view === 'code' && session && <ChatCost key={`cost-${session.id}`} id={session.id} />}
      <span className="spacer" />
      {view === 'code' && session?.remoteUrl && <button type="button" className="remote-flag" onClick={() => useStore.setState({ dialog: { kind: 'remote', sessionId: session.id, url: session.remoteUrl! } })}><i />Remote Control</button>}
      {view === 'stats' && <StatsControls />}
      {view === 'code' && data?.config?.permissionMode === 'bypassPermissions' && <span className="bypass-flag"><Shield size={13} aria-hidden /> Permissions bypassed</span>}
      {view === 'code' && id && data && !data.error && (
        <div className="segmented text" role="group" aria-label="Interface">
          {(['ui', 'cli'] as const).map((m) => (
            <button key={m} type="button" aria-pressed={data.mode === m} disabled={data.loading || (busy && data.mode !== m) || (session?.externallyOpen && m === 'cli')}
              title={busy && data.mode !== m ? 'Available when the turn has finished' : m === 'ui' ? 'Conversation view' : 'Terminal view'}
              onClick={() => { if (data.mode !== m) void switchMode(id, m) }}>{m.toUpperCase()}</button>
          ))}
        </div>
      )}
      {view === 'code' && id && data && !data.error && data.items.length > 0 && <ChatTools key={id} sessionId={id} title={title} items={data.items} mode={data.mode} />}
      {view === 'code' && (
        <button type="button" className="icon-button" aria-label="Toggle right sidebar" title="Right sidebar" aria-pressed={sideOpen} onClick={toggleSide}><Panel right /></button>
      )}
    </header>
  )
}
