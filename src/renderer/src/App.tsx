import { useEffect, useState, type ReactNode } from 'react'
import { Scheduled } from './components/Scheduled'
import { Cleanup } from './components/Cleanup'
import { Conversation } from './components/Conversation'
import { Master } from './components/Master'
import { Settings } from './components/Settings'
import { Stats } from './components/Stats'
import './clawd/clawd.css'
import { CircleX, Upload, X } from 'lucide-react'
import { boot, newSession, setPrefs, useStore } from './store'
import { errorText } from './lib/format'
import { Header, WindowControls } from './components/Header'
import { Sidebar } from './components/Sidebar'
import { addFiles, handleEscape } from './components/Composer'
import { Dialogs } from './components/Dialogs'
import { ImageMenu, Lightbox } from './components/Images'
import { Empty } from './components/ui'
import { drag, SidePane } from './components/SidePane'
import { Switcher } from './components/Switcher'

function FailureBanner(): ReactNode {
  const failure = useStore((s) => s.failure)
  const dialog = useStore((s) => s.dialog)
  if (!failure || dialog?.kind === 'add-account') return null
  const t = errorText(failure.code, failure.message)
  return (
    <div className="toast" role="alert">
      <CircleX size={16} aria-hidden />
      <div><strong>{t.title}</strong><div>{t.body}</div></div>
      {(failure.code === 'account-not-ready' || failure.code === 'account-mismatch') && (
        <button type="button" className="button" onClick={() => useStore.setState({ dialog: { kind: 'add-account' }, addEvent: null, failure: null })}>Add account</button>
      )}
      <button type="button" className="icon-button small" aria-label="Dismiss" onClick={() => useStore.setState({ failure: null })}><X size={14} /></button>
    </div>
  )
}

const clampSidebar = (w: number): number => Math.max(240, Math.min(440, w))

export function App(): ReactNode {
  const state = useStore((s) => s.boot)
  const bootError = useStore((s) => s.bootError)
  const view = useStore((s) => s.view)
  const prefs = useStore((s) => s.prefs)
  const [dropping, setDropping] = useState(false)

  useEffect(() => {
    const off = boot()
    return () => { void off.then((f) => f()) }
  }, [])

  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      const mod = e.metaKey && !e.shiftKey && !e.altKey && !e.ctrlKey
      const { dialog, settings } = useStore.getState()
      if (mod && e.key === 'n' && !dialog && !settings) { e.preventDefault(); newSession() }
      else if (mod && e.key === ',' && !dialog) { e.preventDefault(); useStore.setState({ settings: 'accounts' }) }
      else if (mod && e.key === 'b') { e.preventDefault(); setPrefs({ collapsed: !useStore.getState().prefs.collapsed }) }
      else if (mod && e.key === 'k' && !dialog && !settings) { e.preventDefault(); useStore.setState((s) => ({ switcher: !s.switcher })) }
      else if (mod && e.key === 'f' && !dialog && !settings) {
        const { view, activeId, data, find } = useStore.getState()
        if (view !== 'code' || !activeId || data[activeId]?.mode !== 'ui') return
        e.preventDefault()
        if (find === null) useStore.setState({ find: '' })
        else document.querySelector<HTMLInputElement>('.find-bar input')?.select()
      }
      else if (e.key === 'Escape' && !e.defaultPrevented) {
        // The terminal needs its own Esc.
        if ((e.target as HTMLElement).closest?.('.terminal-host')) return
        e.preventDefault()
        handleEscape()
      }
    }
    // A dropped file must never navigate the window away.
    const over = (e: DragEvent): void => {
      if (!e.dataTransfer?.types.includes('Files')) return
      e.preventDefault()
      setDropping(true)
    }
    const leave = (e: DragEvent): void => { if (!e.relatedTarget) setDropping(false) }
    const drop = (e: DragEvent): void => {
      setDropping(false)
      if (!e.dataTransfer?.files.length) return
      e.preventDefault()
      const { activeId, view } = useStore.getState()
      if (view === 'code') void addFiles(activeId ?? 'new', [...e.dataTransfer.files])
    }
    window.addEventListener('keydown', key)
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
    }
  }, [])

  if (state === 'loading') return <div className="boot" role="status">Loading…</div>
  if (state === 'error' && bootError) {
    const t = errorText(bootError.code, bootError.message)
    return <div className="boot"><Empty title={t.title} icon={<CircleX size={22} aria-hidden />}><p>{t.body}</p><button type="button" className="button primary" onClick={() => void boot()}>Try again</button></Empty></div>
  }
  return (
    <div className={`app${prefs.collapsed ? ' is-collapsed' : ''}`} style={{ '--sidebar': `${clampSidebar(prefs.sidebarWidth)}px` } as React.CSSProperties}>
      {!prefs.collapsed && (
        <div className="sidebar-wrap">
          <Sidebar />
          <div className="resize-x" role="separator" aria-orientation="vertical" aria-label="Resize sidebar" tabIndex={0}
            aria-valuenow={prefs.sidebarWidth} aria-valuemin={240} aria-valuemax={440}
            onKeyDown={(e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); setPrefs({ sidebarWidth: clampSidebar(prefs.sidebarWidth + (e.key === 'ArrowLeft' ? -16 : 16)) }) } }}
            onPointerDown={(e) => drag(e, (x) => setPrefs({ sidebarWidth: clampSidebar(x) }))} />
        </div>
      )}
      <main className="main">
        <Header />
        {view === 'code' ? <Conversation /> : view === 'master' ? <Master /> : view === 'scheduled' ? <Scheduled /> : view === 'cleanup' ? <Cleanup /> : <Stats />}
        {dropping && view === 'code' && <div className="drop-hint" aria-hidden><Upload size={20} />Drop to attach</div>}
      </main>
      {view === 'code' && <SidePane />}
      {/* After the header: where areas to drag the window by overlap, the later one in the page wins, and with the sidebar closed the header runs under these. */}
      <WindowControls />
      <FailureBanner />
      <Settings />
      <Dialogs />
      <Lightbox />
      <ImageMenu />
      <Switcher />
    </div>
  )
}
