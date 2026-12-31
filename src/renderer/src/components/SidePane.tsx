import { FileTree } from './FileTree'
import { useState, type ReactNode } from 'react'
import { ExternalLink, FileDiff, FileText, Folder, FolderTree, Globe, Maximize2, Minimize2, Plus, RotateCw, X } from 'lucide-react'
import type { OpenedFile, TranscriptItem } from '@shared/types'
import { isSendFile } from '@shared/app'
import { api } from '../api'
import { closeTab, openChanges, openFile, openPlan, openWeb, run, useStore } from '../store'
import { basename } from '../lib/format'
import { AgentList, AgentPane } from './AgentPane'
import { Code, Markdown } from './Markdown'
import { Changes } from './Changes'
import { WebPage } from './WebPage'

/** The files this chat made, changed or handed over, newest first. */
export function chatFiles(items: TranscriptItem[]): string[] {
  const found: string[] = []
  for (const item of items) {
    if (item.type !== 'tool' || item.state !== 'done') continue
    const one = item.diff?.path ?? (item.name === 'Write' ? item.input.file_path : null)
    const sent = isSendFile(item.name) && Array.isArray(item.input.files) ? item.input.files : []
    for (const path of [one, ...sent]) if (typeof path === 'string') found.push(path)
  }
  return [...new Set(found.reverse())]
}

function Viewer({ file, cwd, turn }: { file: OpenedFile; cwd: string; turn: number }): ReactNode {
  if (file.url && file.kind === 'pdf') return <iframe key={turn} className="viewer" title={file.name} src={file.url} />
  // A page runs in a box of its own, with no way to this app.
  if (file.url && file.kind === 'html') return <iframe key={turn} className="viewer page" title={file.name} src={file.url} sandbox="allow-scripts allow-forms" />
  if (file.url) return <div className="pane-body viewer-image"><img src={file.url} alt={file.name} /></div>
  if (file.kind === 'markdown') return <div className="pane-body selectable" tabIndex={0}><Markdown text={file.text!} cwd={file.path.slice(0, file.path.lastIndexOf('/'))} /></div>
  if (file.text !== null) return <pre className="viewer-text selectable" tabIndex={0}><Code code={file.text} language={/\.(\w+)$/.exec(file.name)?.[1]?.toLowerCase() ?? ''} /></pre>
  return (
    <div className="pane-body">
      <p className="muted">This kind of file can’t be shown here.</p>
      <button type="button" className="button" onClick={() => void run(api.quickLook(file.path))}>Quick Look</button>
    </div>
  )
}

function Launcher({ items, cwd }: { items: TranscriptItem[]; cwd: string }): ReactNode {
  const agents = items.flatMap((i) => (i.type === 'tool' && i.agent ? [i] : []))
  const files = chatFiles(items)
  const plan = [...items].reverse().find((i) => i.type === 'tool' && i.name === 'ExitPlanMode')
  return (
    <div className="pane-body agent-pane" tabIndex={0}>
      <form className="web-open" onSubmit={(e) => { e.preventDefault(); const field = e.currentTarget.elements.namedItem('address') as HTMLInputElement; if (field.value.trim()) openWeb(field.value.trim()) }}>
        <Globe size={15} aria-hidden /><input name="address" aria-label="Web address" placeholder="localhost:3000 or a web address" spellCheck={false} />
      </form>
      {items.some((i) => i.type === 'tool' && i.diff) && <button type="button" className="file-row" onClick={openChanges}><FileDiff size={15} aria-hidden />Changes</button>}
      {plan?.type === 'tool' && <button type="button" className="file-row" onClick={() => openPlan(String(plan.input.plan ?? ''))}><FileText size={15} aria-hidden />Plan</button>}
      <AgentList agents={agents} />
      {files.length > 0 && (
        <section className="agent-list" aria-label="Files">
          <h3>Outputs <span>{files.length}</span></h3>
          {files.map((path) => <button key={path} type="button" className="file-row" title={path} onClick={() => void openFile(path, cwd)}><FileText size={15} aria-hidden />{basename(path)}</button>)}
        </section>
      )}
      {cwd && <FileTree cwd={cwd} />}
    </div>
  )
}

export function SidePane(): ReactNode {
  const plan = useStore((s) => s.plan)
  const agent = useStore((s) => s.agentPane)
  const side = useStore((s) => s.side)
  const changes = useStore((s) => s.changes)
  const id = useStore((s) => s.activeId)
  const [wide, setWide] = useState(false)
  const tabs = useStore((s) => s.tabs)
  const activeTab = useStore((s) => s.activeTab)
  const data = useStore((s) => (s.activeId ? s.data[s.activeId] : undefined))
  const cwd = data?.config?.cwd ?? useStore.getState().draftConfig?.cwd ?? ''
  const [width, setWidth] = useState(560)
  const [turn, setTurn] = useState(0)
  if (plan === null && !agent && !side && !changes) return null
  const file = plan === null && !agent && !changes ? tabs.find((one) => one.path === activeTab) : undefined
  const name = agent ? 'Background tasks' : plan !== null ? 'Plan' : changes ? 'Changes' : null
  const pickFile = async (): Promise<void> => { for (const one of (await run(api.pickFiles())) ?? []) if (one.path) await openFile(one.path, cwd) }
  const close = (): void => useStore.setState({ plan: null, agentPane: null, changes: false, side: false })
  return (
    <aside className={`plan-pane${wide ? ' wide' : ''}`} aria-label={name ?? 'Files'} style={{ width: wide ? undefined : width }}>
      <div className="resize-x left" role="separator" aria-orientation="vertical" aria-label="Resize side pane" onPointerDown={(e) => drag(e, (x) => setWidth(Math.max(320, Math.min(innerWidth * 0.65, innerWidth - x))))} />
      <div className="pane-head">
        <div className="pane-tabs">
          {name ? <span className="pane-tab">{name}<button type="button" aria-label={`Close ${name}`} onClick={close}><X size={15} /></button></span>
            : tabs.map((one) => (
              <span key={one.path} className={`pane-tab${one.path === activeTab ? '' : ' off'}`}>
                <button type="button" className="tab-name" title={one.path} onClick={() => useStore.setState({ activeTab: one.path })}>{one.name}</button>
                <button type="button" aria-label={`Close ${one.name}`} onClick={() => closeTab(one.path)}><X size={14} /></button>
              </span>
            ))}
          {!name && activeTab && <button type="button" className="icon-button" aria-label="Browse project files" title="Browse project files" onClick={() => useStore.setState({ activeTab: null })}><FolderTree size={15} /></button>}
          <button type="button" className="icon-button" aria-label="Open a file" title="Open a file" onClick={() => void pickFile()}><Plus size={16} /></button>
        </div>
        <span className="spacer" />
        <button type="button" className="icon-button" aria-label={wide ? 'Narrow the sidebar' : 'Expand the sidebar'} title={wide ? 'Narrow' : 'Expand'} aria-pressed={wide} onClick={() => setWide(!wide)}>{wide ? <Minimize2 size={15} /> : <Maximize2 size={15} />}</button>
        <button type="button" className="icon-button" aria-label="Close sidebar" title="Close sidebar" onClick={close}><X size={16} /></button>
      </div>
      {file && file.kind !== 'web' && (
        <div className="pane-bar">
          <button type="button" className="icon-button small" aria-label="Reload" title="Reload" onClick={() => { void openFile(file.path, cwd); setTurn(turn + 1) }}><RotateCw size={14} /></button>
          <span className="pane-path" title={file.path}>{file.path}</span>
          <button type="button" className="icon-button small" aria-label="Open in default app" title="Open in default app" onClick={() => void run(api.openInBrowser(file.path))}><ExternalLink size={14} /></button>
          <button type="button" className="icon-button small" aria-label="Show in Finder" title="Show in Finder" onClick={() => void run(api.showInFinder(file.path))}><Folder size={14} /></button>
        </div>
      )}
      {agent ? <AgentPane /> : plan !== null ? <div className="pane-body" tabIndex={0}><Markdown text={plan} cwd={cwd} /></div>
        : changes && id ? <Changes key={id} sessionId={id} cwd={cwd} />
        : file?.kind === 'web' ? <WebPage key={file.path} tab={file} />
        : file ? <Viewer key={file.path} file={file} cwd={cwd} turn={turn} /> : <Launcher items={data?.items ?? []} cwd={cwd} />}
    </aside>
  )
}

export function drag(e: React.PointerEvent, move: (x: number) => void): void {
  e.preventDefault()
  // Over an embedded viewer the pointer's moves would go to it instead.
  document.body.classList.add('resizing')
  const onMove = (m: PointerEvent): void => move(m.clientX)
  const up = (): void => { document.body.classList.remove('resizing'); window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', up) }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', up)
}
