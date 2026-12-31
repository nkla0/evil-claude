import { memo, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowDown, CircleCheck, CircleDashed, FileText, LoaderCircle } from 'lucide-react'
import type { TranscriptItem } from '@shared/types'
import { byAgent, toBlocks, toolLabel, type Block } from '../lib/group'
import { basename, elapsed, tokens, tokensAndCost } from '../lib/format'
import { verbFor } from '../lib/verbs'
import { loadBefore, openAgent, openFile, useStore, type SessionData } from '../store'
import { FindBar } from './FindBar'
import { ago } from '../lib/format'
import { CopyButton, Markdown } from './Markdown'
import { AttachmentImage } from './Images'
import { countRunningAgents, RunningLine, ToolGroup } from './ToolGroup'
import { Requests } from './Cards'
import { Guard } from './Guard'
import { Notice } from './Notice'
import { UsageCard } from './UsageCard'
import { PromptBody, QueuedPrompts, useLeaving } from './Queued'

/** A wrapped bubble hugs its longest balanced line, which CSS alone does not do. */
function Bubble({ text }: { text: string }): ReactNode {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!
    const fit = (): void => {
      el.style.width = ''
      if (el.clientHeight <= 48) return
      const range = document.createRange()
      range.selectNodeContents(el)
      const rects = [...range.getClientRects()]
      const longest = Math.max(...rects.map((r) => r.right)) - Math.min(...rects.map((r) => r.left))
      if (longest > 0) el.style.width = `${Math.ceil(longest) + 33}px`
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(el.parentElement!)
    return () => observer.disconnect()
  }, [text])
  return <div ref={ref} className="bubble">{text}</div>
}

function Todos({ item }: { item: Extract<TranscriptItem, { type: 'todos' }> }): ReactNode {
  const done = item.todos.filter((t) => t.state === 'completed').length
  return (
    <div className="todos" role="group" aria-label={`Checklist, ${done} of ${item.todos.length} done`}>
      <ul>
        {item.todos.map((t, i) => (
          <li key={i} className={t.state}>
            {t.state === 'completed' ? <CircleCheck size={14} aria-label="Done" />
              : t.state === 'in_progress' ? <LoaderCircle size={14} className="spin" aria-label="In progress" />
              : <CircleDashed size={14} aria-label="To do" />}
            <span>{t.text}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

const Row = memo(function Row({ block, cwd, live }: { block: Block; cwd: string; live: boolean }) {
  if (block.kind === 'tools') return <ToolGroup tools={block.tools} cwd={cwd} live={live} />
  const item = block.item
  switch (item.type) {
    case 'user':
      return (
        <div className="user">
          {item.attachments.length > 0 && (
            <div className="user-attachments">
              {item.attachments.map((a, i) => a.mediaType.startsWith('image/')
                ? <AttachmentImage key={i} a={a} cwd={cwd} />
                : <button key={i} type="button" className="file-chip" disabled={!a.path} onClick={() => void openFile(a.path!, cwd)}><FileText size={14} aria-hidden />{a.name}</button>)}
            </div>
          )}
          {item.text && <Bubble text={item.text} />}
        </div>
      )
    case 'text': return <div className="assistant"><Markdown text={item.text} cwd={cwd} /></div>
    case 'todos': return <Todos item={item} />
    case 'notice': return <Notice tone={item.tone} text={item.text} />
    case 'compaction':
      return (
        <div className="compaction" role="separator">
          <span>Context compacted {item.trigger === 'auto' ? 'automatically' : 'manually'} · {tokens(item.preTokens)}{item.postTokens !== null ? ` → ${tokens(item.postTokens)}` : ''} tokens</span>
        </div>
      )
    case 'turn-end':
      return (
        <div className="turn-end">
          {block.copy && <CopyButton text={block.copy} label="Copy reply" />}
          <span className="when">{ago(Date.now() - item.at).replace(/^j/, 'J')}</span>
          <span>
            {[item.durationMs === null ? (item.interrupted ? 'Interrupted' : '')
              : `${item.interrupted ? 'Interrupted after' : `${verbFor(item.id).done} for`} ${elapsed(item.durationMs)}`,
              `Chat: ${tokensAndCost(item.chatTokens, item.chatCost)}`, item.agentTokens > 0 ? `Subagents: ${tokensAndCost(item.agentTokens, item.agentCost)}` : ''].filter(Boolean).join(' · ')}
          </span>
        </div>
      )
  }
}, (a, b) => {
  if (a.cwd !== b.cwd || a.live !== b.live || a.block.kind !== b.block.kind) return false
  if (a.block.kind === 'tools') {
    const x = a.block.tools, y = (b.block as typeof a.block).tools
    return x.length === y.length && x.every((t, i) => t === y[i])
  }
  const y = b.block as typeof a.block
  return a.block.item === y.item && a.block.copy === y.copy
})

const PAGE = 120

/** Renders the newest rows and grows upwards on scroll; off-screen rows are skipped by content-visibility. */
export function Transcript({ sessionId, data, running }: { sessionId: string; data: SessionData; running: boolean }): ReactNode {
  const cwd = data.config?.cwd ?? ''
  const agents = useMemo(() => byAgent(data.items), [data.items])
  const needsInput = data.pending.length > 0
  const asking = data.pending.find((p) => p.kind === 'permission')
  const blocks = useMemo(() => {
    const top = agents.get(null) ?? []
    // A call still waiting for approval is described by its card, not listed as done.
    return toBlocks(needsInput ? top.filter((i) => !(i.type === 'tool' && i.name !== 'ExitPlanMode' && (i.state === 'pending' || i.state === 'running') && !i.agent)) : top)
  }, [agents, needsInput])
  const [limit, setLimit] = useState(PAGE)
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  const anchor = useRef<{ el: Element; top: number } | null>(null)
  const [away, setAway] = useState(false)
  const lastTop = useRef(0)
  // Searching looks through the page itself, so every row has to be on it.
  const finding = useStore((s) => s.find !== null)
  const jump = useStore((s) => s.jump)
  const visible = finding ? blocks : blocks.slice(-limit)
  const scrollTo = (el: Element, block: ScrollLogicalPosition): void => { atBottom.current = false; setAway(true); el.scrollIntoView({ block }) }
  useLayoutEffect(() => {
    if (!jump) return
    const at = blocks.findIndex((b) => (b.kind === 'tools' ? b.tools.some((t) => t.id === jump.id) : b.item.id === jump.id))
    if (at >= 0 && at < blocks.length - limit) { setLimit(blocks.length - at + 5); return }
    const row = at >= 0 ? content.current?.querySelector(`[data-key="${CSS.escape(blocks[at]!.key)}"]`) : null
    if (row) scrollTo(row, 'start')
    useStore.setState({ jump: null })
  }, [jump, limit, blocks])

  const bottom = (): void => { const s = scroller.current; if (s) { s.scrollTop = s.scrollHeight; lastTop.current = s.scrollTop } }

  useLayoutEffect(() => {
    atBottom.current = true
    bottom()
    const ro = new ResizeObserver(() => { if (atBottom.current) bottom() })
    ro.observe(content.current!)
    ro.observe(scroller.current!)
    return () => ro.disconnect()
  }, [sessionId])

  // Hold the reading position when rows are added above it.
  useLayoutEffect(() => {
    const a = anchor.current
    if (a?.el.isConnected) scroller.current!.scrollTop += a.el.getBoundingClientRect().top - a.top
    anchor.current = null
  }, [limit, data.items[0]?.id])

  const onScroll = (): void => {
    const s = scroller.current!
    // Only scrolling up lets go of the bottom; rows changing size must not.
    atBottom.current = s.scrollHeight - s.scrollTop - s.clientHeight < 40 || (atBottom.current && s.scrollTop >= lastTop.current)
    lastTop.current = s.scrollTop
    setAway(!atBottom.current)
    if (atBottom.current && limit > PAGE * 3) setLimit(PAGE)
    if (s.scrollTop < 600 && !atBottom.current && !anchor.current) {
      const el = content.current!.querySelector('.row')
      if (!el) return
      if (limit < blocks.length) { anchor.current = { el, top: el.getBoundingClientRect().top }; setLimit(limit + PAGE) }
      else if (data.hasMoreBefore && !data.loadingBefore) {
        anchor.current = { el, top: el.getBoundingClientRect().top }
        setLimit(limit + PAGE * 2)
        void loadBefore(sessionId)
      }
    }
  }

  const leaving = useLeaving(data.queue, data.items)
  const waiting = data.queue.filter((p) => !data.items.some((i) => i.id === p.id))
  const bubble = (text: string): ReactNode => <Bubble text={text} />
  const newest = data.queue[data.queue.length - 1]?.id
  const queuedCount = useRef(data.queue.length)
  // A prompt added to the queue is brought into view.
  useLayoutEffect(() => {
    if (data.queue.length > queuedCount.current) { atBottom.current = true; setAway(false); bottom() }
    queuedCount.current = data.queue.length
  }, [data.queue.length, newest])

  const card = useStore((s) => s.usageCards[sessionId])
  useLayoutEffect(() => { if (card) { atBottom.current = true; setAway(false); bottom() } }, [card?.at])
  // The card stays where it was asked for as the chat goes on.
  const timeOf = (b: Block): number => (b.kind === 'tools' ? b.tools[0]!.at : b.item.at)
  const before = card ? visible.findIndex((b) => timeOf(b) > card.at) : -1
  const cardRow = card && <div key={`usage-${card.at}`} className="row"><Guard resetKey={card}><UsageCard chat={sessionId} accountId={card.accountId} /></Guard></div>

  const agentCount = countRunningAgents(data.items)
  const runningAgent = data.items.find((i) => i.type === 'tool' && i.agent && i.state === 'running')
  const paneOpen = useStore((s) => !!s.agentPane)
  // The prompt that started this turn: the first one since the last turn ended, not one sent mid-turn.
  let start: TranscriptItem | undefined
  for (let i = data.items.length - 1; running && i >= 0; i--) {
    const item = data.items[i]!
    if (item.parentAgentId) continue
    if (item.type === 'turn-end') break
    if (item.type === 'user') start = item
  }

  return (
    <div className="transcript-wrap">
      <div className="transcript" ref={scroller} onScroll={onScroll} tabIndex={0} aria-label="Conversation">
        <div className="column" ref={content}>
          {data.hasMoreBefore || limit < blocks.length
            ? <div className="history-note" role="status">{data.loadingBefore ? 'Loading earlier messages…' : 'Scroll up for earlier messages'}</div>
            : <div className="started">Started in {basename(cwd)}</div>}
          {data.items.length === 0 && !running && <div className="history-note">No messages yet. Type below to begin.</div>}
          {visible.map((b, i) => [i === before && (before > 0 || limit >= blocks.length) && cardRow, (
            <div key={b.key} data-key={b.key} className={`row row-${b.kind === 'item' ? b.item.type : b.kind}`}>
              <Guard resetKey={b.kind === 'tools' ? b.tools[b.tools.length - 1] : b.item}>
                <Row block={b} cwd={cwd} live={running && !needsInput && i >= visible.length - 3} />
              </Guard>
            </div>
          )])}
          {before === -1 && cardRow}
          {leaving.map((p) => (
            <div key={p.id} className="row row-user">
              <Guard resetKey={p}><div className="user"><PromptBody prompt={p} cwd={cwd} bubble={bubble} /></div></Guard>
            </div>
          ))}
          {asking && (
            <div className="row">
              <RunningLine text={typeof asking.input.description === 'string' && asking.input.description ? asking.input.description : asking.description || `Asking to use ${toolLabel(asking.toolName)}`} since={null} />
            </div>
          )}
          {needsInput && <Guard resetKey={data.pending}><Requests sessionId={sessionId} pending={data.pending} /></Guard>}
          {running && !needsInput && (
            <div className="row">
              <RunningLine text={start ? `${verbFor(start.id).running}…` : ''} since={start?.at ?? null} />
            </div>
          )}
          {agentCount > 0 && (
            <div className="row">
              <button type="button" className={`agent-chip${paneOpen ? ' open' : ''}`} onClick={() => openAgent(agentCount === 1 ? runningAgent!.id : null)}>{agentCount} {agentCount === 1 ? 'subagent' : 'subagents'} working</button>
            </div>
          )}
          <QueuedPrompts sessionId={sessionId} queue={waiting} cwd={cwd} paused={!running} bubble={bubble} />
        </div>
      </div>
      {finding && <FindBar sessionId={sessionId} content={content} items={data.items} show={(el) => scrollTo(el, 'center')} />}
      {away && <button type="button" className="to-bottom" aria-label="Scroll to latest" onClick={() => { atBottom.current = true; setAway(false); bottom() }}><ArrowDown size={16} /></button>}
    </div>
  )
}

