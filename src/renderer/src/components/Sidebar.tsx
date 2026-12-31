import { pace, SESSION_MS, WEEK_MS } from '@shared/usage'
import { sendsAt } from './SendLater'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { BrushCleaning, LayoutDashboard, TrendingUp, Clock, Ellipsis, Plus, Search, ChevronDown, ChevronRight, X, UserPlus, Settings } from 'lucide-react'
import type { Account, ChatMatch, SessionSummary, UsageWindow } from '@shared/types'
import { api } from '../api'
import { newSession, openTask, run, select, setPrefs, useForNewSessions, useStore } from '../store'
import { ago, basename, resetTime, until } from '../lib/format'
import { Menu, MenuButton, Popover, useNow, type MenuEntry } from './ui'

/** The same colour for a tag wherever it shows. */
export const tagColor = (tag: string): string => `hsl(${[...tag].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) % 360, 0)} 55% 62%)`

function NewTag({ anchor, onAdd, onClose }: { anchor: DOMRect; onAdd: (tag: string) => void; onClose: () => void }): ReactNode {
  return (
    <Popover anchor={anchor} label="New tag" onClose={onClose}>
      <form className="pick-time" onSubmit={(e) => {
        e.preventDefault()
        const tag = (e.currentTarget.elements.namedItem('tag') as HTMLInputElement).value.trim()
        if (tag) onAdd(tag)
        onClose()
      }}>
        <input className="field" name="tag" aria-label="Tag name" placeholder="Tag name" maxLength={40} autoFocus />
        <button type="submit" className="button primary">Add</button>
      </form>
    </Popover>
  )
}

/** Warns when the limit will run out before it resets, if usage goes on as it has. */
function Forecast(): ReactNode {
  const accounts = useStore((s) => s.accounts)
  const currentId = useStore((s) => (s.activeId ? s.data[s.activeId]?.config?.accountId : s.draftConfig?.accountId))
  const now = useNow(60_000)
  const usage = (accounts.find((a) => a.id === currentId) ?? accounts[0])?.usage
  const soon = ([['5-hour', usage?.fiveHour, SESSION_MS], ['weekly', usage?.sevenDay, WEEK_MS]] as const).flatMap(([name, window, length]) => {
    if (!window || window.resetsAt <= now || window.utilization < 0.2) return []
    const at = pace(window, length, now).runsOutAt
    return at && at > now ? [{ name, at }] : []
  }).sort((a, b) => a.at - b.at)[0]
  if (!soon) return null
  return <p className="forecast" role="status"><TrendingUp size={14} aria-hidden />At this pace you’ll hit your {soon.name} limit around {sendsAt(soon.at, now)}.</p>
}

const patch = (id: string, p: Parameters<typeof api.updateSummary>[1]): void => { void run(api.updateSummary(id, p)) }

export function Status({ s }: { s: SessionSummary }): ReactNode {
  const state = s.status === 'waiting' ? 'waiting' : s.status === 'running' ? 'running' : s.status === 'error' ? 'error' : s.unread ? 'unread' : null
  const label = { waiting: 'Waiting for you', running: 'Working', error: 'Error', unread: 'Unread' }
  return state ? <span className={`status ${state}`} role="img" aria-label={label[state]} title={label[state]} /> : null
}

const toggleParent = (id: string, open: boolean): void => {
  const others = (useStore.getState().prefs.openParents ?? []).filter((one) => one !== id)
  setPrefs({ openParents: open ? [...others, id] : others })
}

/** A chat with the side chats started from it, which stay folded until asked for. */
function Tree({ s, kids, activeId }: { s: SessionSummary; kids: Map<string, SessionSummary[]>; activeId: string | null }): ReactNode {
  const nested = kids.get(s.id) ?? []
  const open = useStore((st) => st.prefs.openParents?.includes(s.id) ?? false)
  const holdsActive = (list: SessionSummary[]): boolean => list.some((k) => k.id === activeId || holdsActive(kids.get(k.id) ?? []))
  const inside = holdsActive(nested)
  // Picking a side chat from the switcher or a link unfolds the way to it.
  useEffect(() => { if (inside) toggleParent(s.id, true) }, [inside, activeId, s.id])
  return (
    <>
      <Row s={s} selected={s.id === activeId} nested={nested} open={open} />
      {open && nested.length > 0 && <li className="nest"><ul>{nested.map((k) => <Tree key={k.id} s={k} kids={kids} activeId={activeId} />)}</ul></li>}
    </>
  )
}

function Row({ s, selected, nested = [], open = false }: { s: SessionSummary; selected: boolean; nested?: SessionSummary[]; open?: boolean }): ReactNode {
  const [menu, setMenu] = useState<DOMRect | null>(null)
  const [renaming, setRenaming] = useState(false)
  const [tagging, setTagging] = useState<DOMRect | null>(null)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { if (renaming) input.current?.select() }, [renaming])
  const commit = (): void => {
    const title = input.current?.value.trim()
    if (title && title !== s.title) patch(s.id, { title })
    setRenaming(false)
  }
  const entries: MenuEntry[] = [
    { label: s.pinned ? 'Unpin' : 'Pin', key: 'P', onSelect: () => patch(s.id, { pinned: !s.pinned }) },
    { label: 'Mark as unread', key: 'U', onSelect: () => patch(s.id, { unread: true }) },
    { label: 'Rename', key: 'R', onSelect: () => setRenaming(true) },
    { label: 'Tags', submenu: [
      ...[...new Set(useStore.getState().sessions.flatMap((one) => one.tags))].sort().map((tag): MenuEntry => ({ label: tag, checked: s.tags.includes(tag), onSelect: () => patch(s.id, { tags: s.tags.includes(tag) ? s.tags.filter((t) => t !== tag) : [...s.tags, tag] }) })),
      { label: 'New tag…', onSelect: () => setTagging(menu) }
    ] },
    'separator',
    { label: s.archived ? 'Unarchive' : 'Archive', key: 'A', onSelect: () => { patch(s.id, { archived: !s.archived }); if (selected && !s.archived) select(null) } },
    { label: 'Delete', key: 'D', danger: true, onSelect: () => useStore.setState({ dialog: { kind: 'delete', sessionId: s.id, title: s.title } }) }
  ]
  return (
    <li className={`session${selected ? ' selected' : ''}${menu ? ' menu-open' : ''}`} onContextMenu={(e) => { e.preventDefault(); setMenu(new DOMRect(e.clientX, e.clientY, 0, 0)) }}>
      {renaming ? (
        <input ref={input} className="rename" defaultValue={s.title} aria-label="Session name" onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) commit()
            if (e.key === 'Escape') { e.stopPropagation(); setRenaming(false) }
          }} />
      ) : (
        <>
          <button type="button" className="session-title" aria-current={selected ? 'page' : undefined} title={s.title} onClick={() => select(s.id)} onDoubleClick={() => setRenaming(true)}>
            <span>{s.title}</span>
            {s.tags.map((tag) => <i key={tag} className="tag-dot" style={{ background: tagColor(tag) }} title={tag} />)}
            {s.archived && <em className="badge">Archived</em>}
          </button>
          {nested.length > 0 && (
            <button type="button" className="row-more row-nest" aria-expanded={open} title={`${open ? 'Hide' : 'Show'} ${nested.length} nested session${nested.length === 1 ? '' : 's'}`}
              aria-label={`${open ? 'Hide' : 'Show'} ${nested.length} nested session${nested.length === 1 ? '' : 's'}`} onClick={() => toggleParent(s.id, !open)}>
              {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
            </button>
          )}
          <span className="session-end">
            {/* Folded away, a side chat that needs attention still shows on its parent. */}
            <Status s={[s, ...(open ? [] : nested)].find((one) => one.status === 'waiting' || one.status === 'running' || one.status === 'error' || one.unread) ?? s} />
            <button type="button" className="row-more" aria-label={`Actions for ${s.title}`} aria-haspopup="menu" aria-expanded={!!menu}
              onClick={(e) => setMenu(menu ? null : e.currentTarget.getBoundingClientRect())}><Ellipsis size={16} /></button>
          </span>
        </>
      )}
      {tagging && <NewTag anchor={tagging} onClose={() => setTagging(null)} onAdd={(tag) => patch(s.id, { tags: [...s.tags, tag] })} />}
      {menu && <Menu anchor={menu} entries={entries} onClose={() => setMenu(null)} label={`Actions for ${s.title}`} />}
    </li>
  )
}

function Group({ id, label, path, sessions, kids, activeId }: { id: string; label: string; path?: string; sessions: SessionSummary[]; kids: Map<string, SessionSummary[]>; activeId: string | null }): ReactNode {
  const closed = useStore((s) => s.prefs.closedGroups.includes(id))
  const toggle = (): void => {
    const groups = useStore.getState().prefs.closedGroups
    setPrefs({ closedGroups: closed ? groups.filter((g) => g !== id) : [...groups, id] })
  }
  return (
    <div className="group">
      <div className="group-head">
        <button type="button" className="group-label" aria-expanded={!closed} title={path} onClick={toggle}>
          <span>{label}</span>{closed ? <ChevronRight size={13} aria-hidden /> : <ChevronDown size={13} aria-hidden />}
        </button>
        {path && <button type="button" className="group-add" aria-label={`New session in ${label}`} title={`New session in ${label}`} onClick={() => newSession(path)}><Plus size={16} /></button>}
      </div>
      {!closed && <ul>{sessions.map((s) => <Tree key={s.id} s={s} kids={kids} activeId={activeId} />)}</ul>}
    </div>
  )
}

/** Closed until asked for, unlike the folders. */
function Archived({ sessions, activeId }: { sessions: SessionSummary[]; activeId: string | null }): ReactNode {
  const [open, setOpen] = useState(false)
  if (!sessions.length) return null
  return (
    <div className="group">
      <div className="group-head">
        <button type="button" className="group-label" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span>Archived</span>{open ? <ChevronDown size={13} aria-hidden /> : <ChevronRight size={13} aria-hidden />}
        </button>
      </div>
      {open && <ul>{sessions.slice(0, 100).map((s) => <Row key={s.id} s={s} selected={s.id === activeId} />)}</ul>}
    </div>
  )
}

const level = (u: number): string => (u >= 0.9 ? ' critical' : u >= 0.75 ? ' warn' : '')

export function Bar({ label, w }: { label: string; w: UsageWindow | null }): ReactNode {
  const pct = w ? Math.round(w.utilization * 100) : null
  const tone = w ? level(w.utilization) : ''
  return (
    <div className={`usage-row${tone}`}>
      <div>
        <span>{label}</span>
        <span className="resets" title={w ? until(w.resetsAt) : undefined}>{w ? resetTime(w.resetsAt) : 'No figures yet'}</span>
        <span className="pct">{pct === null ? '–' : `${pct}%`}</span>
      </div>
      <span className="meter" role="meter" aria-label={`${label} usage${tone ? (tone === ' warn' ? ', high' : ', nearly full') : ''}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}>
        <span style={{ width: `${Math.min(100, pct ?? 0)}%` }} />
      </span>
    </div>
  )
}

export const kindLabel = (a: Account): string => (!a.ready ? 'Not signed in' : a.kind === 'login' ? 'CLI login' : 'Token')

function UsagePopover({ anchor, onClose }: { anchor: DOMRect; onClose: () => void }): ReactNode {
  const accounts = useStore((s) => s.accounts)
  const now = useNow(60_000)
  return (
    <Popover anchor={anchor} onClose={onClose} className="usage-popover" label="Plan usage limits">
      <div className="usage-title">Plan usage limits</div>
      {accounts.map((a) => (
        <section key={a.id} aria-label={a.label}>
          {accounts.length > 1 && (
            <h2>{a.label}{a.usage && now - a.usage.asOf > 10 * 60_000 ? <span> · as of {ago(now - a.usage.asOf)}</span> : null}</h2>
          )}
          {a.usage ? <><Bar label="5-hour limit" w={a.usage.fiveHour} /><Bar label="Weekly · all models" w={a.usage.sevenDay} /></>
            : <p className="popover-note">{a.ready ? 'No usage figures yet. They appear after the first turn.' : 'Not signed in.'}</p>}
        </section>
      ))}
      {!accounts.length && <p className="popover-note">No accounts yet.</p>}
    </Popover>
  )
}

function Accounts(): ReactNode {
  const accounts = useStore((s) => s.accounts)
  const currentId = useStore((s) => (s.activeId ? s.data[s.activeId]?.config?.accountId : s.draftConfig?.accountId))
  const newId = useStore((s) => s.draftConfig?.accountId)
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const current = accounts.find((a) => a.id === currentId) ?? accounts[0]
  const usage = current?.usage
  const worst = Math.max(usage?.fiveHour?.utilization ?? 0, usage?.sevenDay?.utilization ?? 0)
  const pct = (w: UsageWindow | null | undefined): string => (w ? `${Math.round(w.utilization * 100)}%` : 'unknown')
  const entries = (): MenuEntry[] => [
    ...accounts.map((a): MenuEntry => ({
      label: a.label, description: [kindLabel(a), a.plan].filter(Boolean).join(' · '), value: a.id === newId ? 'New sessions' : undefined, submenu: [
        { label: 'Use for new sessions', checked: a.id === newId, disabled: !a.ready, onSelect: () => useForNewSessions(a.id) },
        { label: 'Rename', onSelect: () => useStore.setState({ dialog: { kind: 'rename-account', account: a } }) },
        { label: 'Remove', danger: true, disabled: a.kind === 'login', description: a.kind === 'login' ? 'Managed by Claude Code' : undefined,
          onSelect: () => useStore.setState({ dialog: { kind: 'remove-account', account: a } }) }
      ]
    })),
    { label: 'Add account…', icon: <UserPlus size={15} />, onSelect: () => { useStore.setState({ dialog: { kind: 'add-account' }, addEvent: null }) } },
    'separator',
    { label: 'Settings', icon: <Settings size={15} />, hint: '⌘,', onSelect: () => useStore.setState({ settings: 'accounts' }) }
  ]
  return (
    <div className="accounts">
      <MenuButton className="account-button" label="Accounts" menuClass="account-menu" entries={entries}>
        {current ? (
          <>
            <span className="avatar" aria-hidden>{current.label.charAt(0).toUpperCase()}</span>
            <span className="account-name">{current.label}</span>
            {current.plan && <span className="account-note">· {current.plan}</span>}
          </>
        ) : <span className="account-note">No accounts yet</span>}
        <ChevronDown size={14} strokeWidth={1.7} className="account-caret" aria-hidden />
      </MenuButton>
      <button type="button" className={`usage-ring${level(worst)}`} aria-haspopup="dialog" aria-expanded={!!anchor}
        aria-label={`Plan usage: 5-hour ${pct(usage?.fiveHour)}, weekly ${pct(usage?.sevenDay)}`} title={`5-hour ${pct(usage?.fiveHour)} · weekly ${pct(usage?.sevenDay)}`}
        onClick={(e) => setAnchor(anchor ? null : e.currentTarget.getBoundingClientRect())}>
        <span style={{ '--used': `${Math.round(worst * 100)}%` } as React.CSSProperties} />
      </button>
      {anchor && <UsagePopover anchor={anchor} onClose={() => setAnchor(null)} />}
    </div>
  )
}

export function Sidebar(): ReactNode {
  const sessions = useStore((s) => s.sessions)
  const activeId = useStore((s) => s.activeId)
  const view = useStore((s) => s.view)
  const scanning = useStore((s) => s.cleanup?.running ?? false)
  const [query, setQuery] = useState<string | null>(null)
  const current = view === 'code' ? activeId : null
  const [picked, setTag] = useState<string | null>(null)
  const tags = [...new Set(sessions.flatMap((s) => s.tags))].sort()
  const tag = picked && tags.includes(picked) ? picked : null
  const waiting = sessions.filter((s) => !s.archived && (s.status === 'waiting' || s.limit)).length
  const q = query?.trim().toLowerCase() ?? ''
  const [matches, setMatches] = useState<{ q: string; list: ChatMatch[] } | null>(null)
  // Titles answer at once; reading the messages waits for a pause in the typing.
  useEffect(() => {
    if (q.length < 2) return
    let live = true
    const timer = setTimeout(() => void api.searchChats(q).then((r) => { if (live) setMatches({ q, list: r.ok ? r.value : [] }) }), 250)
    return () => { live = false; clearTimeout(timer) }
  }, [q])
  const inMessages = (matches?.q === q ? matches.list : []).flatMap((m) => { const s = sessions.find((one) => one.id === m.id); return s ? [{ s, snippet: m.snippet }] : [] })
  const sorted = [...sessions].sort((a, b) => b.updatedAt - a.updatedAt)
  // Archived chats only come up in a search. So do worker threads of projects and runs of scheduled tasks, which have their own page, unless pinned.
  const visible = sorted.filter((s) => !tag || s.tags.includes(tag)).filter((s) => (q ? s.title.toLowerCase().includes(q) : !s.archived && (s.pinned || !(s.scheduledTask || s.projectThread))))
  const pinned = visible.filter((s) => s.pinned && !s.archived)
  const folders = new Map<string, SessionSummary[]>()
  // Side chats sit under the chat they came from. A search lists everything flat, and a pinned one stays with the pins.
  const listed = new Set(visible.map((s) => s.id))
  const kids = new Map<string, SessionSummary[]>()
  const under = (s: SessionSummary): boolean => !q && !s.pinned && !!s.parentId && listed.has(s.parentId)
  for (const s of visible) if (under(s)) kids.set(s.parentId!, [...(kids.get(s.parentId!) ?? []), s])
  // A chat in a worktree belongs with the project it was branched from.
  for (const s of visible) if (!pinned.includes(s) && !under(s)) { const root = s.cwd.replace(/\/\.claude\/worktrees\/.*$/, ''); folders.set(root, [...(folders.get(root) ?? []), s]) }
  const runs = sorted.filter((s) => s.scheduledTask && !s.archived)
  const alert = runs.find((s) => s.status === 'waiting') ?? runs.find((s) => s.status === 'running') ?? runs.find((s) => s.unread)
  const onRuns = view === 'scheduled' || (view === 'code' && runs.some((s) => s.id === activeId))
  return (
    <nav className="sidebar" aria-label="Sessions">
      <div className="sidebar-top">
        <button type="button" className={`nav-row${view === 'code' && !activeId ? ' selected' : ''}`} onClick={() => newSession()}>
          <Plus size={17} strokeWidth={1.75} aria-hidden /><span>New</span><span className="shortcut">⌘N</span>
        </button>
        {query === null ? (
          <button type="button" className="nav-row" onClick={() => setQuery('')}><Search size={16} strokeWidth={1.75} aria-hidden /><span>Search</span></button>
        ) : (
          <div className="nav-row search">
            <Search size={16} strokeWidth={1.75} aria-hidden />
            <input autoFocus aria-label="Search chats" placeholder="Search chats" value={query} onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') { e.stopPropagation(); setQuery(null) }
                if (e.key === 'Enter' && visible[0]) select(visible[0].id)
              }} />
            <button type="button" aria-label="Close search" onClick={() => setQuery(null)}><X size={14} /></button>
          </div>
        )}
        <button type="button" className={`nav-row${view === 'master' ? ' selected' : ''}`} aria-current={view === 'master' ? 'page' : undefined} onClick={() => useStore.setState({ view: 'master' })}>
          <LayoutDashboard size={16} strokeWidth={1.75} aria-hidden /><span>Master</span>{waiting > 0 && <em className="new-run" title={`${waiting} waiting for you`}>{waiting}</em>}
        </button>
        <button type="button" className={`nav-row${onRuns ? ' selected' : ''}`} aria-current={view === 'scheduled' ? 'page' : undefined} onClick={() => openTask(null)}>
          <Clock size={16} strokeWidth={1.75} aria-hidden /><span>Scheduled tasks</span>{alert && <Status s={alert} />}
        </button>
        <button type="button" className={`nav-row${view === 'cleanup' ? ' selected' : ''}`} aria-current={view === 'cleanup' ? 'page' : undefined} onClick={() => useStore.setState({ view: 'cleanup' })}>
          <BrushCleaning size={16} strokeWidth={1.75} aria-hidden /><span>Cleanup</span>{scanning && <span className="status running" role="img" aria-label="Scanning" />}
        </button>
      </div>
      <div className="sidebar-list">
        {tags.length > 0 && (
          <div className="tag-chips" role="group" aria-label="Show one tag">
            {tags.map((one) => <button key={one} type="button" aria-pressed={tag === one} onClick={() => setTag(tag === one ? null : one)}><i style={{ background: tagColor(one) }} />{one}</button>)}
          </div>
        )}
        {pinned.length > 0 && <Group id="pinned" label="Pinned" sessions={pinned} kids={kids} activeId={current} />}
        {[...folders].map(([cwd, list]) => <Group key={cwd} id={cwd} label={basename(cwd)} path={cwd} sessions={list} kids={kids} activeId={current} />)}
        {q.length >= 2 && inMessages.length > 0 && (
          <div className="group">
            <div className="group-head"><span className="group-label">In messages</span></div>
            <ul>{inMessages.map(({ s, snippet }) => (
              <li key={s.id} className="match">
                <button type="button" onClick={() => { select(s.id); useStore.setState({ find: q }) }}><span>{s.title}</span><small>{snippet}</small></button>
              </li>
            ))}</ul>
          </div>
        )}
        {!q && <Archived sessions={sorted.filter((s) => s.archived)} activeId={current} />}
        {visible.length === 0 && inMessages.length === 0 && <p className="sidebar-empty">{q ? (q.length >= 2 && matches?.q !== q ? 'Searching…' : 'No chats match.') : 'No sessions yet. Press ⌘N to start one.'}</p>}
      </div>
      <Forecast />
      <Accounts />
    </nav>
  )
}
