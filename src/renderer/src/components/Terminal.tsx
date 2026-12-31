import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Terminal as XTerm } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { api } from '../api'
import { switchMode, watchPty } from '../store'
import { openLink } from './Markdown'

export function Terminal({ sessionId }: { sessionId: string }): ReactNode {
  const host = useRef<HTMLDivElement>(null)
  const [exit, setExit] = useState<number | null>(null)
  useEffect(() => {
    const term = new XTerm({
      fontFamily: '"SF Mono", ui-monospace, Menlo, monospace', fontSize: 13, lineHeight: 1.2, cursorBlink: !matchMedia('(prefers-reduced-motion: reduce)').matches,
      scrollback: 5000, screenReaderMode: true,
      theme: { background: '#191919', foreground: '#efefef', cursor: '#efefef', selectionBackground: '#404040' },
      // OSC 8 links would otherwise open with window.open.
      linkHandler: { activate: (_e, uri) => openLink(uri) }
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(host.current!)
    const resize = (): void => { fit.fit(); api.ptyResize(sessionId, term.cols, term.rows) }
    resize()
    const input = term.onData((d) => api.ptyWrite(sessionId, d))
    const off = watchPty(sessionId, (chunk, code) => { if (chunk) term.write(chunk); setExit(code) })
    const ro = new ResizeObserver(resize)
    ro.observe(host.current!)
    term.focus()
    return () => { ro.disconnect(); off(); input.dispose(); term.dispose() }
  }, [sessionId])
  return (
    <div className="terminal">
      <div className="terminal-host" ref={host} aria-label="Claude Code terminal" />
      {exit !== null && (
        <div className="banner" role="status">
          <span>The command line session ended (exit code {exit}).</span>
          <button type="button" className="button primary" onClick={() => void switchMode(sessionId, 'ui')}>Back to conversation</button>
        </div>
      )}
    </div>
  )
}
