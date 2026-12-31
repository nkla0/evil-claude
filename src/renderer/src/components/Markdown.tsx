import { memo, useState, type ReactNode } from 'react'
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Check, Copy, Play, Square, SquareTerminal } from 'lucide-react'
import { api } from '../api'
import { useTokens } from '../lib/highlight'
import { smartQuotes } from '../lib/smart'
import { LocalImage } from './Images'
import { draftKey, openFile, openWeb, runCommand, setDraft, useStore } from '../store'

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }): ReactNode {
  const [done, setDone] = useState(false)
  return (
    <button type="button" className="icon-button small copy" aria-label={done ? 'Copied' : label} title={label}
      onClick={() => { void navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1200) }) }}>
      {done ? <Check size={14} /> : <Copy size={14} />}
    </button>
  )
}

export function Code({ code, language }: { code: string; language: string }): ReactNode {
  const tokens = useTokens(code, language)
  return (
    <code>
      {tokens ? tokens.map((line, i) => (
        <span key={i}>{line.map((t, j) => <span key={j} style={{ color: t.color }}>{t.content}</span>)}{i < tokens.length - 1 ? '\n' : ''}</span>
      )) : code}
    </code>
  )
}

const isLocal = (src: string): boolean => !/^[a-z][a-z0-9+.-]+:/i.test(src) || src.startsWith('file:') || /^[^:/]+\.\w+:\d+/.test(src)

/** Web pages and files open in the side pane; with ⌘, a web page goes to the browser. */
export const openLink = (href: string, cwd = '', outside = false): void => {
  if (/^https?:/i.test(href) && !outside && useStore.getState().view === 'code') openWeb(href)
  else if (/^(https?:|mailto:)/i.test(href)) void api.openExternal(href)
  else if (href && !href.startsWith('#') && isLocal(href)) {
    let path = href.replace(/^file:\/\//, '')
    try { path = decodeURI(path) } catch { /* a stray % is part of the name */ }
    void openFile(path, cwd || '/')
  }
}

const SHELL = /^(bash|sh|zsh|shell|console)$/

/** A shell command with Run and Copy beside it, and what it printed below once run. */
function CommandBlock({ code, language, cwd, id }: { code: string; language: string; cwd: string; id: string }): ReactNode {
  const ran = useStore((s) => s.runs[id])
  const running = !!ran && ran.code === null
  const command = language === 'console' ? code.split('\n').filter((line) => line.startsWith('$ ')).map((line) => line.slice(2)).join('\n') || code : code
  const toMessage = (): void => {
    const { activeId, drafts } = useStore.getState()
    const key = draftKey(activeId), draft = drafts[key] ?? { text: '', attachments: [] }
    const fence = '`'.repeat(3)
    setDraft(key, { ...draft, text: [draft.text, `I ran:\n\n${fence}sh\n${command}\n${fence}\n\nOutput:\n\n${fence}\n${ran?.output ?? ''}\n${fence}`].filter(Boolean).join('\n\n') })
  }
  return (
    <div className="command-block">
      <div className="codeblock runnable">
        <pre tabIndex={0}><Code code={code} language={language} /></pre>
        <span className="code-actions">
          <button type="button" className="icon-button small" aria-label={running ? 'Stop command' : 'Run command'} title={running ? 'Stop' : `Run in ${cwd}`} onClick={() => void runCommand(id, command, cwd)}>
            {running ? <Square size={13} /> : <Play size={15} />}
          </button>
          <CopyButton text={code} label="Copy code" />
        </span>
      </div>
      {ran && (
        <div className={`run-output${ran.code ? ' failed' : ''}`}>
          <pre tabIndex={0}>{ran.output.replace(/\n$/, '') || (running ? 'Running…' : 'No output')}{ran.code ? `\nExited with code ${ran.code}` : ''}</pre>
          <button type="button" className="icon-button small" aria-label="Add output to message" title="Add output to message" disabled={running} onClick={toMessage}><SquareTerminal size={15} /></button>
        </div>
      )}
    </div>
  )
}

/** Transcript text is untrusted: no raw HTML, no in-app navigation, no remote images. */
export const Markdown = memo(function Markdown({ text, cwd }: { text: string; cwd: string }) {
  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, smartQuotes]}
        urlTransform={(url) => (isLocal(url) ? url : defaultUrlTransform(url))}
        components={{
          a: ({ href, children }) => (
            <a href={href} title={href} onClick={(e) => { e.preventDefault(); openLink(href ?? '', cwd, e.metaKey) }} onAuxClick={(e) => e.preventDefault()}>{children}</a>
          ),
          img: ({ src, alt }) => {
            const s = typeof src === 'string' ? src : ''
            return isLocal(s)
              ? <LocalImage path={decodeURI(s.replace(/^file:\/\//, ''))} cwd={cwd} name={alt || 'image'} />
              : <a href={s} onClick={(e) => { e.preventDefault(); openLink(s, '', e.metaKey) }}>{alt || s} (remote image)</a>
          },
          pre: ({ node }) => {
            const child = node?.children[0]
            if (!child || child.type !== 'element') return null
            const language = /language-([\w-]+)/.exec(String(child.properties.className ?? ''))?.[1] ?? ''
            const code = child.children.map((c) => (c.type === 'text' ? c.value : '')).join('').replace(/\n$/, '')
            if (SHELL.test(language)) return <CommandBlock code={code} language={language} cwd={cwd} id={`${cwd}\n${text.length}:${node?.position?.start.offset}\n${code}`} />
            return (
              <div className="codeblock">
                <CopyButton text={code} label="Copy code" />
                <pre tabIndex={0}><Code code={code} language={language} /></pre>
              </div>
            )
          },
          table: ({ children }) => <div className="table-wrap"><table>{children}</table></div>
        }}>
        {text}
      </ReactMarkdown>
    </div>
  )
})
