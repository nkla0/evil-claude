import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight, ExternalLink, RotateCw } from 'lucide-react'
import type { OpenedFile } from '@shared/types'
import { api } from '../api'
import { openWeb, run, useStore } from '../store'

interface Guest extends HTMLElement { canGoBack(): boolean; canGoForward(): boolean; goBack(): void; goForward(): void; reload(): void; loadURL(url: string): Promise<void> }

/** Keeps the tab's own record of where it is, so coming back to it shows the same page. */
const remember = (path: string, patch: Partial<OpenedFile>): void => useStore.setState((s) => ({ tabs: s.tabs.map((one) => (one.path === path ? { ...one, ...patch } : one)) }))

export function WebPage({ tab }: { tab: OpenedFile }): ReactNode {
  const guest = useRef<Guest>(null)
  // Set once: changing src afterwards would load the page again.
  const [start] = useState(tab.text ?? tab.url!)
  const [address, setAddress] = useState(start)
  const [typed, setTyped] = useState<string | null>(null)
  const [can, setCan] = useState({ back: false, forward: false })
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const view = guest.current!
    const moved = (e: Event): void => {
      const { url, isMainFrame } = e as unknown as { url: string; isMainFrame?: boolean }
      if (isMainFrame === false) return
      setAddress(url); setError(null)
      setCan({ back: view.canGoBack(), forward: view.canGoForward() })
      remember(tab.path, { text: url })
    }
    const titled = (e: Event): void => { const { title } = e as unknown as { title: string }; if (title) remember(tab.path, { name: title }) }
    const failed = (e: Event): void => {
      const { errorCode, errorDescription, isMainFrame } = e as unknown as { errorCode: number; errorDescription: string; isMainFrame: boolean }
      // -3 is a load replaced by another one.
      if (isMainFrame && errorCode !== -3) setError(errorDescription)
    }
    const listeners = [['did-navigate', moved], ['did-navigate-in-page', moved], ['page-title-updated', titled], ['did-fail-load', failed]] as const
    for (const [name, fn] of listeners) view.addEventListener(name, fn)
    return () => { for (const [name, fn] of listeners) view.removeEventListener(name, fn) }
  }, [])
  const go = (): void => {
    const wanted = typed?.trim()
    setTyped(null)
    if (!wanted) return
    const url = /^https?:\/\//i.test(wanted) ? wanted : `${/^(localhost|127\.)/i.test(wanted) ? 'http' : 'https'}://${wanted}`
    if (URL.canParse(url)) void guest.current!.loadURL(url).catch(() => undefined)
    else openWeb(wanted)
  }
  return (
    <>
      <div className="pane-bar">
        <button type="button" className="icon-button small" aria-label="Back" disabled={!can.back} onClick={() => guest.current!.goBack()}><ArrowLeft size={14} /></button>
        <button type="button" className="icon-button small" aria-label="Forward" disabled={!can.forward} onClick={() => guest.current!.goForward()}><ArrowRight size={14} /></button>
        <button type="button" className="icon-button small" aria-label="Reload" onClick={() => { setError(null); guest.current!.reload() }}><RotateCw size={14} /></button>
        <input className="pane-address" aria-label="Address" spellCheck={false} value={typed ?? address} onFocus={(e) => e.target.select()} onChange={(e) => setTyped(e.target.value)} onBlur={() => setTyped(null)}
          onKeyDown={(e) => { if (e.key === 'Enter') { go(); e.currentTarget.blur() } if (e.key === 'Escape') { e.preventDefault(); e.currentTarget.blur() } }} />
        <button type="button" className="icon-button small" aria-label="Open in browser" title="Open in browser" onClick={() => void run(api.openExternal(address))}><ExternalLink size={14} /></button>
      </div>
      {error && <p className="pane-error" role="alert">This page didn’t load: {error}. If it is a local server, check that it is still running.</p>}
      {/* @ts-expect-error React wants a boolean for allowpopups, and Electron reads the attribute as text. */}
      <webview ref={guest} className="viewer page" src={start} partition="persist:preview" allowpopups="true" />
    </>
  )
}
