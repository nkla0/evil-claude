import { useMemo, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, MessageSquare } from 'lucide-react'
import { isSendFile } from '@shared/app'
import type { DiffLine, TranscriptItem } from '@shared/types'
import { highlights } from '../lib/diff'
import { describe, summarize, verbFor, type ToolItem } from '../lib/group'
import { openAgent, openFile, select, useStore, zoomImage } from '../store'
import { agentStats, elapsed } from '../lib/format'
import { Code, Markdown } from './Markdown'
import { AttachmentImage, inlineSrc } from './Images'
import { SentFiles } from './SentFiles'
import { Dots, useNow } from './ui'

// Expansion survives rows leaving and re-entering the rendered window.
const opened = new Map<string, boolean>()
export function useOpen(key: string, initial: boolean): [boolean, () => void] {
  const [, bump] = useState(0)
  const open = opened.get(key) ?? initial
  return [open, () => { opened.set(key, !open); bump((n) => n + 1) }]
}

const Chevron = ({ open }: { open: boolean }): ReactNode => (open ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />)

function Counts({ added, removed }: { added: number; removed: number }): ReactNode {
  return <>{added > 0 && <span className="added">+{added}</span>}{removed > 0 && <span className="removed">−{removed}</span>}</>
}

export function Diff({ lines }: { lines: DiffLine[] }): ReactNode {
  const marks = useMemo(() => highlights(lines), [lines])
  const [all, setAll] = useState(false)
  const shown = all ? lines : lines.slice(0, 200)
  return (
    <div className="diff" role="table" aria-label="Changes" tabIndex={0}>
      <div className="diff-inner">
        {shown.map((l, i) => (
          <div key={i} className={`diff-line ${l.kind}`} role="row">
            <span className="bar" aria-hidden />
            <span className="num" role="cell">{l.newNo ?? l.oldNo}</span>
            <span className="sr">{l.kind === 'add' ? 'added' : l.kind === 'del' ? 'removed' : ''}</span>
            <span className="src" role="cell">
              {marks.get(i)?.map((s, j) => (s.changed ? <mark key={j}>{s.text}</mark> : s.text)) ?? l.text}
            </span>
          </div>
        ))}
      </div>
      {lines.length > shown.length && <button type="button" className="link more" onClick={() => setAll(true)}>Show {lines.length - shown.length} more lines</button>}
    </div>
  )
}

function ToolBody({ tool, cwd }: { tool: ToolItem; cwd: string }): ReactNode {
  const command = tool.name === 'Bash' ? String(tool.input.command ?? '') : null
  const out = tool.output
  if (tool.name === 'ExitPlanMode') return <div className="tool-body"><Markdown text={String(tool.input.plan ?? '')} cwd={cwd} /></div>
  return (
    <div className="tool-body">
      {command !== null && <pre className="command" tabIndex={0}><span className="prompt">$ </span><Code code={command} language="bash" /></pre>}
      {tool.diff && (<><button type="button" className="path link" onClick={() => void openFile(tool.diff!.path, cwd)}>{tool.diff.path}</button><Diff lines={tool.diff.lines} /></>)}
      {tool.name === 'Read' && typeof tool.input.file_path === 'string' && <button type="button" className="path link" onClick={() => void openFile(String(tool.input.file_path), cwd)}>Open {tool.input.file_path}</button>}
      {command === null && !tool.diff && Object.keys(tool.input).length > 0 && (
        <dl className="inputs">{Object.entries(tool.input).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{typeof v === 'string' ? v : JSON.stringify(v)}</dd></div>)}</dl>
      )}
      {(!tool.diff || tool.state === 'error' || tool.state === 'denied') && (out
        ? <pre className={`output${tool.state === 'error' ? ' failed' : ''}`} tabIndex={0}>{out}</pre>
        : tool.state === 'done' ? <div className="no-output">No output</div>
        : tool.state === 'denied' ? <div className="no-output">You denied this call.</div> : null)}
      {tool.outputTruncated && <div className="no-output">Output was shortened.</div>}
      {tool.images.length > 0 && <div className="images">{tool.images.map((a, i) => <AttachmentImage key={i} a={a} cwd={cwd} />)}</div>}
    </div>
  )
}

/** One subagent in a group. Its work opens in the side pane, not in place. */
function AgentSection({ tool }: { tool: ToolItem }): ReactNode {
  const agent = tool.agent!
  const active = tool.state === 'running' || tool.state === 'pending'
  const now = useNow(1000, active)
  const d = describe(tool, !active)
  const selected = useStore((s) => s.agentPane?.id === tool.id)
  return (
    <section className="tool-section">
      <button type="button" className="tool-head agent-line" aria-expanded={selected} onClick={() => openAgent(selected ? undefined : tool.id)}>
        <span className={`verb${active ? ' shimmer' : ''}`}>{d.verb}</span>
        <span className="target">{d.target}</span>
        {tool.state === 'error' && <span className="danger">failed</span>}
        {tool.state === 'denied' && <span className="warning">denied</span>}
        {active && <span className="agent-stats">{agentStats(agent.toolUses, agent.tokens, agent.cost, now - tool.startedAt)}</span>}
      </button>
    </section>
  )
}

function Section({ tool, cwd, initial }: { tool: ToolItem; cwd: string; initial: boolean }): ReactNode {
  const [open, toggle] = useOpen(`s:${tool.id}`, initial)
  const active = tool.state === 'running' || tool.state === 'pending'
  const d = describe(tool, !active)
  return (
    <section className="tool-section">
      <button type="button" className="tool-head" aria-expanded={open} onClick={toggle}>
        <span className={`verb${active ? ' shimmer' : ''}`}>{d.verb}</span>
        {d.target && <span className="target">{d.target}</span>}
        {tool.diff && <Counts added={tool.diff.added} removed={tool.diff.removed} />}
        {tool.state === 'error' && <span className="danger">failed</span>}
        {tool.state === 'denied' && <span className="warning">denied</span>}
        <Chevron open={open} />
      </button>
      {open && <ToolBody tool={tool} cwd={cwd} />}
    </section>
  )
}

export function RunningLine({ text, since, open, onToggle }: { text: string; since: number | null; open?: boolean; onToggle?: () => void }): ReactNode {
  const now = useNow(1000, since !== null)
  const inner = (
    <>
      <Dots />
      {text && <span className="shimmer">{text}</span>}
      {since !== null && <span className="seconds">{elapsed(now - since)}</span>}
      {onToggle && <Chevron open={!!open} />}
    </>
  )
  return onToggle
    ? <button type="button" className="running-line" aria-expanded={open} onClick={onToggle}>{inner}</button>
    : <div className="running-line" role="status">{inner}</div>
}

/** A chat that was started from here, with the way into it. */
function StartedChat({ tool }: { tool: ToolItem }): ReactNode {
  const id = /with id ([0-9a-f-]{36})/.exec(tool.output ?? '')?.[1]
  const title = useStore((s) => s.sessions.find((one) => one.id === id)?.title)
  return (
    <div className="started-chat">
      <MessageSquare size={15} aria-hidden />
      <span>{title ?? String(tool.input.title ?? 'New chat')}</span>
      {id && title !== undefined && <button type="button" className="button" onClick={() => select(id)}>Open chat</button>}
    </div>
  )
}

interface GroupProps { tools: ToolItem[]; cwd: string; live: boolean; described?: boolean }
/** `described` names a lone command by what it does, as the subagent pane does. */
export function ToolGroup(props: GroupProps): ReactNode {
  const first = props.tools[0]!
  if (first.name === 'mcp__app__start_chat' && first.state === 'done') return <StartedChat tool={first} />
  return isSendFile(first.name) && first.state === 'done' ? <SentFiles tool={first} cwd={props.cwd} /> : <Group {...props} />
}
function Group({ tools, cwd, live, described }: GroupProps): ReactNode {
  const [open, toggle] = useOpen(`g:${tools[0]!.id}`, false)
  const active = live ? [...tools].reverse().find((t) => t.state === 'running') : undefined
  const s = summarize(tools)
  const agents = tools.filter((t) => t.agent && t.state === 'running')
  const alone = described && tools.length === 1 && tools[0]!.name === 'Bash' ? describe(tools[0]!, true).verb : null
  const hasDiff = tools.some((t) => t.diff)
  const images = tools.flatMap((t) => t.images).filter((a) => a.path || a.ref || inlineSrc(a))
  const d = active && describe(active, false)
  return (
    <div className="tools">
      {agents.length > 1 || (agents.length && !active)
        ? <RunningLine text={agents.length > 1 ? `Running ${agents.length} subagents` : `Running subagent ${agents[0]!.agent!.description}`} since={Math.min(...agents.map((t) => t.startedAt))} open={open} onToggle={toggle} />
        : active && d
        ? <RunningLine text={`${d.verb} ${d.target}`.trim()} since={active.startedAt} open={open} onToggle={toggle} />
        : (
          <div className="summary-row">
            <button type="button" className="summary" aria-expanded={open} onClick={toggle}>
              <span className="summary-text">{alone ?? s.text}</span>
              <Counts added={s.added} removed={s.removed} />
              {s.failed > 0 && <span className="danger">{s.failed} failed</span>}
              {s.denied > 0 && <span className="warning">{s.denied} denied</span>}
              <Chevron open={open} />
            </button>
            {!open && images.length > 0 && (
              <span className="thumbs">
                {images.slice(-3).map((a, i) => <AttachmentImage key={i} a={a} cwd={cwd} thumb />)}
                {images.length > 3 && <button type="button" className="more-thumbs" aria-label={`${images.length - 3} more images`} onClick={toggle}>+{images.length - 3}</button>}
              </span>
            )}
          </div>
        )}
      {open && (
        <div className="tool-group">
          {tools.map((t) => t.agent ? <AgentSection key={t.id} tool={t} /> : <Section key={t.id} tool={t} cwd={cwd} initial={tools.length === 1 || !!t.diff || (hasDiff && verbFor(t.name) !== 'read')} />)}
        </div>
      )}
    </div>
  )
}

export const agentTime = (tool: ToolItem): number | null => tool.agent?.durationMs ?? (tool.endedAt ? tool.endedAt - tool.startedAt : null)

export function AgentRow({ tool }: { tool: ToolItem }): ReactNode {
  const agent = tool.agent!
  const running = tool.state === 'running' || tool.state === 'pending'
  const now = useNow(1000, running)
  const selected = useStore((s) => s.agentPane?.id === tool.id)
  const stats = agentStats(agent.toolUses, agent.tokens, agent.cost, running ? now - tool.startedAt : agentTime(tool))
  return (
    <div className="agent">
      <button type="button" className={`summary${selected ? ' selected' : ''}`} aria-expanded={selected} onClick={() => openAgent(selected ? undefined : tool.id)}>
        {running && <Dots />}
        <span className={`summary-text${running ? ' shimmer' : ''}`}>{agent.description}</span>
        <span className="agent-stats">{running || agent.toolUses || agent.tokens ? stats : ''}{running && agent.lastTool ? ` · ${agent.lastTool}` : ''}</span>
        {tool.state === 'error' && <span className="danger">failed</span>}
        {tool.state === 'denied' && <span className="warning">denied</span>}
        <ChevronRight size={14} aria-hidden />
      </button>
    </div>
  )
}

export const countRunningAgents = (items: TranscriptItem[]): number =>
  items.filter((i) => i.type === 'tool' && i.agent && i.state === 'running').length
