import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import type { TranscriptItem } from '@shared/types'
import { loadAll, useStore } from '../store'
import { useOverlay } from './ui'

/** Where the words are in the page, one range for each place, across the pieces a line is split into. */
function search(root: Element, query: string): Range[] {
  const wanted = query.toLowerCase()
  const found: Range[] = []
  for (const block of root.querySelectorAll('.bubble, .markdown p, .markdown li, .markdown h1, .markdown h2, .markdown h3, .markdown h4, .markdown td, .markdown th, .markdown pre, .codeblock pre')) {
    // A paragraph inside a list item is searched as itself, not twice.
    if (block.querySelector('p, li, pre')) continue
    const nodes: Text[] = []
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) nodes.push(walker.currentNode as Text)
    const text = nodes.map((n) => n.data).join('').toLowerCase()
    const place = (offset: number): [Text, number] => { for (const node of nodes) { if (offset <= node.length) return [node, offset]; offset -= node.length } const last = nodes[nodes.length - 1]!; return [last, last.length] }
    for (let at = text.indexOf(wanted); at >= 0 && found.length < 2000; at = text.indexOf(wanted, at + wanted.length)) {
      const range = document.createRange()
      range.setStart(...place(at))
      range.setEnd(...place(at + wanted.length))
      found.push(range)
    }
  }
  return found
}

export function FindBar({ sessionId, content, items, show }: { sessionId: string; content: RefObject<HTMLDivElement | null>; items: TranscriptItem[]; show: (el: Element) => void }): ReactNode {
  const [query, setQuery] = useState(() => useStore.getState().find ?? '')
  const [found, setFound] = useState<Range[]>([])
  const [at, setAt] = useState(0)
  const [reading, setReading] = useState(true)
  const input = useRef<HTMLInputElement>(null)
  const seen = useRef('')
  const close = (): void => useStore.setState({ find: null })
  useOverlay(close)
  useEffect(() => { input.current?.select(); void loadAll(sessionId).then(() => setReading(false)) }, [sessionId])
  // A search started from the sidebar replaces the words already here.
  const asked = useStore((s) => s.find)
  useEffect(() => { if (asked) setQuery(asked) }, [asked])
  useEffect(() => {
    // Code is colored a moment after it is drawn, which replaces the text being pointed at.
    const timer = setTimeout(() => {
      const next = query && content.current ? search(content.current, query) : []
      setFound(next)
      // A new search starts from the newest place, which is nearest to where the chat is being read.
      if (seen.current !== query) { seen.current = query; setAt(Math.max(0, next.length - 1)) }
      else setAt((old) => Math.min(old, Math.max(0, next.length - 1)))
    }, 120)
    return () => clearTimeout(timer)
  }, [query, items, reading])
  useEffect(() => {
    const now = found[at]
    CSS.highlights.set('find', new Highlight(...found.filter((r) => r !== now)))
    CSS.highlights.set('find-now', new Highlight(...(now ? [now] : [])))
    const el = now?.startContainer.parentElement
    if (el) show(el)
    return () => { CSS.highlights.delete('find'); CSS.highlights.delete('find-now') }
  }, [found, at])
  const step = (by: number): void => { if (found.length) setAt((at + by + found.length) % found.length) }
  return (
    <div className="find-bar" role="search">
      <input ref={input} autoFocus aria-label="Find in chat" placeholder="Find in chat" value={query} onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? 1 : -1) }
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close() }
        }} />
      <span className="muted" role="status">{reading ? 'Reading…' : !query ? '' : found.length ? `${at + 1} of ${found.length}` : 'No matches'}</span>
      <button type="button" className="icon-button small" aria-label="Previous match" disabled={!found.length} onClick={() => step(-1)}><ChevronUp size={15} /></button>
      <button type="button" className="icon-button small" aria-label="Next match" disabled={!found.length} onClick={() => step(1)}><ChevronDown size={15} /></button>
      <button type="button" className="icon-button small" aria-label="Close search" onClick={close}><X size={15} /></button>
    </div>
  )
}
