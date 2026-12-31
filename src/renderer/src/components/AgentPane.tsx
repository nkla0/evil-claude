import type { ReactNode } from 'react'
import { ChevronLeft } from 'lucide-react'
import { openAgent, useStore } from '../store'
import { agentStats, modelName } from '../lib/format'
import { byAgent, toBlocks, type ToolItem } from '../lib/group'
import { Markdown } from './Markdown'
import { Guard } from './Guard'
import { Notice } from './Notice'
import { AgentRow, agentTime, RunningLine, ToolGroup } from './ToolGroup'

const working = (tool: ToolItem): boolean => tool.state === 'running' || tool.state === 'pending'

/** Those still working first, then the finished ones, newest first in each. */
export function AgentList({ agents }: { agents: ToolItem[] }): ReactNode {
  const newest = [...agents].sort((a, b) => b.startedAt - a.startedAt)
  return (
    <>
      {([['Working', newest.filter(working)], ['Completed', newest.filter((a) => !working(a))]] as const).map(([title, list]) => list.length > 0 && (
        <section key={title} className="agent-list" aria-label={title}>
          <h3>{title} <span>{list.length}</span></h3>
          {list.map((a) => <AgentRow key={a.id} tool={a} />)}
        </section>
      ))}
    </>
  )
}

/** Read-only: the contract has no way to message or stop a single subagent. */
export function AgentPane(): ReactNode {
  const selected = useStore((s) => s.agentPane?.id ?? null)
  const data = useStore((s) => (s.activeId ? s.data[s.activeId] : undefined))
  const models = useStore((s) => s.models)
  const items = data?.items ?? []
  const cwd = data?.config?.cwd ?? ''
  const agents = items.flatMap((i) => (i.type === 'tool' && i.agent ? [i] : []))
  const tool = agents.find((a) => a.id === selected)
  if (!tool) {
    return (
      <div className="pane-body agent-pane" tabIndex={0}>
        <AgentList agents={agents} />
        {!agents.length && <p className="muted">No subagents in this conversation.</p>}
      </div>
    )
  }
  const agent = tool.agent!
  const running = tool.state === 'running' || tool.state === 'pending'
  const own = byAgent(items).get(agent.agentId) ?? []
  const model = agent.model && (models.find((m) => m.value === agent.model)?.displayName ?? modelName(agent.model))
  const blocks = toBlocks(own)
  // Without a handed-over report, the result is the last thing it said, which is already here.
  const said = [...own].reverse().find((i) => i.type === 'text')
  const isRepeat = said?.type === 'text' && said.text.trim() === tool.output?.trim()
  return (
    <>
      <div className="agent-head">
        <button type="button" className="icon-button" aria-label="All subagents" onClick={() => openAgent(null)}><ChevronLeft size={18} /></button>
        <h2 className="ellipsis">{agent.description}</h2>
      </div>
      <div className="pane-body agent-pane" tabIndex={0}>
        {typeof tool.input.prompt === 'string' && <div className="agent-prompt">{tool.input.prompt.split(/`([^`\n]+)`/).map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part))}</div>}
        <div className="agent-meta">{model ? <><span>Model</span> {model}</> : <><span>Agent</span> {agent.type}</>}</div>
        {blocks.map((b) => <Guard key={b.key} resetKey={b}>{b.kind === 'tools' ? <ToolGroup key={b.key} tools={b.tools} cwd={cwd} live={running} described />
          : b.item.type === 'text' ? <Markdown key={b.key} text={b.item.text} cwd={cwd} />
          : b.item.type === 'notice' ? <Notice key={b.key} tone={b.item.tone} text={b.item.text} /> : null}</Guard>)}
        {!blocks.length && !tool.output && <p className="muted">{running ? 'No activity yet' : 'No recorded activity'}</p>}
        {tool.output && !running && !isRepeat && <div className="agent-result"><Markdown text={tool.output} cwd={cwd} /></div>}
        {running ? <RunningLine text="" since={null} /> : <p className="agent-foot">{agentStats(agent.toolUses, agent.tokens, agent.cost, agentTime(tool))}</p>}
      </div>
    </>
  )
}
