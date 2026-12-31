import { costOf, spentFrom, sum } from '@shared/pricing'
import type { AgentProgress, Todo, TranscriptItem } from '@shared/types'
import { isObject, type Json } from '../util'
import { diffFromResult } from './diff'
import { backgroundLine, readUser, resultOutput, stripAnsi } from './content'

type ToolItem = Extract<TranscriptItem, { type: 'tool' }>
type TurnEnd = Extract<TranscriptItem, { type: 'turn-end' }>
type TodosItem = Extract<TranscriptItem, { type: 'todos' }>

/** Where changes go. History has no sink; a live session's sink batches them for the UI. */
export interface ItemSink { touch(item: TranscriptItem): void; append(item: TranscriptItem, text: string): void }

interface Turn {
  id: string | null
  startedAt: number
  lastAt: number
  messages: Set<string>
  agents: Set<string>
  /** The last main message finished its reply rather than calling a tool. */
  complete: boolean
  interrupted: boolean
  end: TurnEnd | null
}
interface MessageState { blocks: { index: number; type: string; toolUseId: string | null; startedAt: number; json: string; final: boolean }[]; next: number }

const AGENT_TOOLS = new Set(['Task', 'Agent'])
const TODO_TOOLS = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', 'mcp__ccd_turn__update_plan'])
/** How a subagent hands its report to whoever started it. The report is shown as its reply, not as a tool call. */
const HANDBACK = 'SubagentHandback'
/** What the CLI puts where the report would be when it was handed over that way. */
const ELSEWHERE = /^This agent's report was delivered to you as a message from /
const TODO_STATES = new Set(['pending', 'in_progress', 'completed'])

/** Tokens newly processed or written by one request. Cache reads are left out: they repeat the whole context on every request. */
export function spentTokens(usage: unknown): number {
  if (!isObject(usage)) return 0
  const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
  return count(usage.input_tokens) + count(usage.cache_creation_input_tokens) + count(usage.output_tokens)
}

const timeOf = (value: unknown): number | null => { const at = typeof value === 'string' ? Date.parse(value) : NaN; return Number.isNaN(at) ? null : at }

/** Tokens, and what they would cost on the API: null when a model's price isn't known. */
export interface Spend { tokens: number; cost: number | null }
/** One reply's usage so far, with the model that wrote it. */
export interface ReplyUsage { model: string; usage: Json; /** When it was first seen. */ at: number }
/** One stretch of a subagent's work: the call that started or resumed it, and the turn that call was in. */
interface AgentRun { toolUseId: string; turn: Turn | undefined; from: number }

/** Later figures of a reply replace earlier ones; the closing event of a stream does not repeat all of them. */
export function mergeUsage(before: ReplyUsage | undefined, model: unknown, usage: unknown, at = 0): ReplyUsage {
  return { at: before?.at || at, model: typeof model === 'string' ? model : before?.model ?? '', usage: { ...before?.usage, ...(isObject(usage) ? usage : {}) } }
}

export function spendOf(replies: Iterable<ReplyUsage>): Spend {
  let tokens = 0
  let cost: number | null = 0
  for (const { model, usage } of replies) {
    const own = spentTokens(usage), priced = costOf(model, spentFrom(usage))
    tokens += own
    // A reply without tokens, such as an error the CLI wrote itself, costs nothing whatever its model.
    if (priced) { if (cost !== null) cost += sum(priced) } else if (own) cost = null
  }
  return { tokens, cost }
}

/** Turns both live stream-json events and .jsonl rows into the same transcript items. */
export class Normalizer {
  private readonly items = new Map<string, TranscriptItem>()
  private readonly tools = new Map<string, ToolItem>()
  private readonly hiddenTools = new Map<string, { name: string; input: Json; agentId: string | null }>()
  private readonly messages = new Map<string, MessageState>()
  private readonly seen = new Set<string>()
  /** Usage per message.id. Rows repeat the same usage, so the last one wins instead of being added. */
  private readonly usage = new Map<string, ReplyUsage>()
  /** The replies of each subagent, as far as they have been seen here. */
  private readonly agentReplies = new Map<string, Set<string>>()
  /** The same figures from each subagent's own file. */
  private readonly agentFiles = new Map<string, Map<string, ReplyUsage>>()
  /** Oldest first. A resumed agent has more than one, and each is charged only for its own replies. */
  private readonly agentRuns = new Map<string, AgentRun[]>()
  private readonly agentOfTool = new Map<string, string>()
  private readonly toolOfAgent = new Map<string, string>()
  private readonly agentTurn = new Map<string, Turn>()
  private readonly toolTurn = new Map<string, Turn>()
  private readonly backgroundTools = new Set<string>()
  private readonly todos = new Map<string, Map<string, Todo>>()
  private turn: Turn | null = null
  private streaming: { id: string; agentId: string | null } | null = null
  private lastAt = 0

  constructor(private sink: ItemSink | null = null) {}
  /** Start reporting changes, once history has been read. */
  attach(sink: ItemSink): void { this.sink = sink }

  // ---------- output ----------
  /** Items in order, with each subagent's items directly after the tool call that started it. */
  list(): TranscriptItem[] {
    const byAgent = new Map<string | null, TranscriptItem[]>()
    for (const item of this.items.values()) {
      const parent = item.parentAgentId !== null && this.toolOfAgent.has(item.parentAgentId) ? item.parentAgentId : null
      const group = byAgent.get(parent)
      if (group) group.push(item); else byAgent.set(parent, [item])
    }
    const out: TranscriptItem[] = []
    const add = (agentId: string | null): void => {
      const group = byAgent.get(agentId)
      byAgent.delete(agentId)
      for (const item of group ?? []) {
        out.push(item)
        if (item.type === 'tool' && item.agent?.agentId) add(item.agent.agentId)
      }
    }
    add(null)
    for (const agentId of [...byAgent.keys()]) add(agentId)
    return out
  }

  get openTurn(): boolean { return this.turn !== null }
  agentIds(): string[] { return [...this.toolOfAgent.keys()] }
  runningAgents(): string[] { return [...this.toolOfAgent].filter(([, tool]) => this.tools.get(tool)?.state === 'running').map(([agent]) => agent) }

  private put(item: TranscriptItem): void { this.items.set(item.id, item); this.sink?.touch(item) }
  notice(id: string, tone: 'info' | 'warning' | 'error', text: string, at = Date.now(), agentId: string | null = null): void {
    this.put({ type: 'notice', id, at, parentAgentId: agentId, tone, text })
  }

  // ---------- turns ----------
  private startTurn(id: string | null, at: number): Turn {
    this.closeTurn()
    this.turn = { id, startedAt: at, lastAt: at, messages: new Set(), agents: new Set(), complete: false, interrupted: false, end: null }
    return this.turn
  }

  private replies(ids: Iterable<string>): ReplyUsage[] {
    return [...ids].flatMap((id) => this.usage.get(id) ?? [])
  }

  /** What one run of a subagent spent: its replies from that call up to the next one that resumed it. */
  private spendOfRun(agentId: string, index: number): Spend {
    const runs = this.agentRuns.get(agentId)!
    const from = runs[index]!.from, to = runs[index + 1]?.from ?? Infinity
    // The agent's own file has the exact figures; what has only been seen live fills in around it.
    const live = [...(this.agentReplies.get(agentId) ?? [])].flatMap((id): [string, ReplyUsage][] => { const one = this.usage.get(id); return one ? [[id, one]] : [] })
    const all = new Map([...live, ...(this.agentFiles.get(agentId) ?? [])])
    return spendOf([...all.values()].filter((one) => one.at >= from && one.at < to))
  }

  private addRun(agentId: string, run: AgentRun): void {
    const others = (this.agentRuns.get(agentId) ?? []).filter((one) => one.toolUseId !== run.toolUseId)
    this.agentRuns.set(agentId, [...others, run].sort((a, b) => a.from - b.from))
  }

  private turnTokens(turn: Turn): { chatTokens: number; chatCost: number | null; agentTokens: number; agentCost: number | null } {
    const chat = spendOf(this.replies(turn.messages))
    let agentTokens = 0
    let agentCost: number | null = 0
    for (const id of turn.agents) this.agentRuns.get(id)?.forEach((run, index) => {
      if (run.turn !== turn) return
      const { tokens, cost } = this.spendOfRun(id, index)
      agentTokens += tokens
      agentCost = agentCost === null || cost === null ? null : agentCost + cost
    })
    return { chatTokens: chat.tokens, chatCost: chat.cost, agentTokens, agentCost }
  }

  closeTurn(interrupted = false): void {
    const turn = this.turn
    if (!turn) return
    this.turn = null
    turn.interrupted ||= interrupted
    for (const tool of this.tools.values()) {
      if (tool.parentAgentId === null && (tool.state === 'pending' || (tool.state === 'running' && !this.backgroundTools.has(tool.toolUseId)))) {
        tool.state = 'error'
        this.sink?.touch(tool)
      }
    }
    if (!turn.messages.size && !turn.interrupted) return
    const id = turn.id ?? [...turn.messages][0] ?? String(turn.startedAt)
    turn.end = { type: 'turn-end', id: `turn:${id}`, at: turn.lastAt, parentAgentId: null, durationMs: Math.max(0, turn.lastAt - turn.startedAt), ...this.turnTokens(turn), interrupted: turn.interrupted }
    this.put(turn.end)
  }

  /** After the last history row. `active` means another process may still be adding to it. */
  finishHistory(active: boolean): void {
    if (!active) for (const id of this.backgroundTools) {
      const tool = this.tools.get(id)
      if (tool?.state === 'running') tool.state = 'error'
    }
    if (this.turn && (this.turn.complete || this.turn.interrupted || !active)) this.closeTurn(!this.turn.complete && this.turn.messages.size > 0)
  }

  // ---------- shared handling ----------
  private message(id: string): MessageState {
    let state = this.messages.get(id)
    if (!state) this.messages.set(id, (state = { blocks: [], next: 0 }))
    return state
  }

  private recordUsage(messageId: string, agentId: string | null, usage: unknown, model?: unknown, at = Date.now()): void {
    const known = this.usage.get(messageId)
    const next = mergeUsage(known, model, usage, at)
    if (!spentTokens(next.usage)) { if (!known && typeof model === 'string') this.usage.set(messageId, next); return }
    this.usage.set(messageId, next)
    if (!agentId) return
    let ids = this.agentReplies.get(agentId)
    if (!ids) this.agentReplies.set(agentId, (ids = new Set()))
    ids.add(messageId)
    if (!known || JSON.stringify(known.usage) !== JSON.stringify(next.usage)) this.refreshAgent(agentId)
  }

  private joinTurn(messageId: string, at: number): Turn {
    const turn = this.turn ?? this.startTurn(null, at)
    if (!turn.messages.size && turn.id === null) turn.startedAt = at
    turn.messages.add(messageId)
    return turn
  }

  private linkAgent(toolUseId: string, agentId: string): void {
    if (!agentId || this.agentOfTool.get(toolUseId) === agentId) return
    this.agentOfTool.set(toolUseId, agentId)
    this.toolOfAgent.set(agentId, toolUseId)
    const tool = this.tools.get(toolUseId)
    if (!tool) return
    const turn = tool.parentAgentId ? this.agentTurn.get(tool.parentAgentId) : this.toolTurn.get(toolUseId)
    if (turn) { turn.agents.add(agentId); this.agentTurn.set(agentId, turn) }
    this.addRun(agentId, { toolUseId, turn, from: 0 })
    if (tool.agent) { tool.agent.agentId = agentId; this.refreshAgent(agentId) }
  }

  /** Connects a subagent's file to the tool call that started it. False when that call is not in this page. */
  claimAgent(agentId: string, toolUseId: string | null): boolean {
    const tool = this.toolOfAgent.get(agentId) ?? toolUseId
    if (!tool || !this.tools.get(tool)?.agent) return false
    this.linkAgent(tool, agentId)
    return true
  }

  private refreshAgent(agentId: string): void {
    const turns = new Set<Turn>()
    this.agentRuns.get(agentId)?.forEach((run, index) => {
      const tool = this.tools.get(run.toolUseId)
      const { tokens, cost } = this.spendOfRun(agentId, index)
      if (tool?.agent && (tool.agent.tokens !== tokens || tool.agent.cost !== cost)) { tool.agent.tokens = tokens; tool.agent.cost = cost; this.sink?.touch(tool) }
      if (run.turn) turns.add(run.turn)
    })
    for (const turn of turns) if (turn.end) { Object.assign(turn.end, this.turnTokens(turn)); this.sink?.touch(turn.end) }
  }

  /** The exact figure from the subagent's own file. Live events only carry a partial output count. */
  setAgentSpend(agentId: string, replies: Map<string, ReplyUsage>): void { this.agentFiles.set(agentId, replies); this.refreshAgent(agentId) }

  private startTool(block: Json, at: number, agentId: string | null, streaming: boolean): void {
    const toolUseId = String(block.id)
    const input = isObject(block.input) ? block.input : {}
    if (TODO_TOOLS.has(block.name)) { this.hiddenTools.set(toolUseId, { name: block.name, input, agentId }); return }
    if (block.name === HANDBACK && agentId) {
      const parent = this.tools.get(this.toolOfAgent.get(agentId) ?? '')
      if (parent && typeof input.message === 'string' && input.message) { parent.output = input.message; this.sink?.touch(parent) }
      return
    }
    let tool = this.tools.get(toolUseId)
    if (!tool) {
      tool = { type: 'tool', id: toolUseId, at, parentAgentId: agentId, toolUseId, name: String(block.name), input, state: 'pending', startedAt: at,
        endedAt: null, output: null, outputTruncated: false, images: [], diff: null, agent: null }
      this.tools.set(toolUseId, tool)
      if (agentId) this.countTool(agentId, tool.name, at)
      else if (this.turn) this.toolTurn.set(toolUseId, this.turn)
    }
    if (!streaming) {
      tool.input = input
      tool.at = tool.startedAt = at
      if (tool.state === 'pending') tool.state = 'running'
      if (AGENT_TOOLS.has(tool.name) && !tool.agent) {
        const known = this.agentOfTool.get(toolUseId) ?? ''
        const agent: AgentProgress = { agentId: known, type: typeof input.subagent_type === 'string' ? input.subagent_type : 'general-purpose',
          description: String(input.description ?? ''), tokens: 0, cost: 0, toolUses: 0, lastTool: null, model: null, durationMs: null }
        tool.agent = agent
        if (known) { this.agentOfTool.delete(toolUseId); this.linkAgent(toolUseId, known) }
      }
    }
    this.put(tool)
  }

  /** A message that wakes a finished subagent starts it again: it is shown as a run of that agent, which reports back under this call. */
  private resumeAgent(tool: ToolItem, agentId: string, at: number): void {
    const before = [...this.tools.values()].findLast((one) => one.agent?.agentId === agentId)?.agent
    const summary = typeof tool.input.summary === 'string' ? tool.input.summary : String(tool.input.message ?? '').split('\n')[0]!.slice(0, 60)
    tool.agent = { agentId, type: before?.type ?? 'general-purpose', description: before?.description || summary || 'Subagent', tokens: 0, cost: 0, toolUses: 0, lastTool: null, model: before?.model ?? null, durationMs: null }
    tool.input = { ...tool.input, prompt: tool.input.message }
    tool.startedAt = at
    this.agentOfTool.set(tool.toolUseId, agentId)
    this.toolOfAgent.set(agentId, tool.toolUseId)
    const turn = this.toolTurn.get(tool.toolUseId)
    if (turn) { turn.agents.add(agentId); this.agentTurn.set(agentId, turn) }
    this.addRun(agentId, { toolUseId: tool.toolUseId, turn, from: tool.at })
    this.backgroundTools.add(tool.toolUseId)
    tool.state = 'running'
    this.refreshAgent(agentId)
  }

  private countTool(agentId: string, name: string, at: number): void {
    const parent = this.tools.get(this.toolOfAgent.get(agentId) ?? '')
    if (!parent?.agent || at < parent.startedAt) return
    parent.agent.toolUses++
    parent.agent.lastTool = name
    this.sink?.touch(parent)
  }

  /** `isStream` marks the first, partial sight of a block; the finished block replaces it. */
  private block(messageId: string, index: number, block: Json, at: number, agentId: string | null, model: string | null, durationMs: number | null): void {
    const base = { id: `${messageId}:${index}`, at, parentAgentId: agentId }
    if (block.type === 'text') {
      if (String(block.text ?? '').trim()) this.put({ ...base, type: 'text', text: String(block.text), streaming: false, model })
      else this.items.delete(base.id)
    } else if (block.type === 'thinking' || block.type === 'redacted_thinking') {
      this.put({ ...base, type: 'thinking', text: String(block.thinking ?? ''), streaming: false, durationMs })
    } else if (block.type === 'tool_use' || block.type === 'server_tool_use' || block.type === 'mcp_tool_use') {
      this.startTool(block, at, agentId, false)
    }
  }

  private assistant(message: Json, at: number, agentId: string | null, options: { row: Json; error: boolean }): void {
    const messageId = String(message.id)
    const state = this.message(messageId)
    const started = agentId ? this.tools.get(this.toolOfAgent.get(agentId) ?? '')?.agent : null
    if (started && !started.model && typeof message.model === 'string' && !message.model.startsWith('<')) started.model = message.model
    const turn = agentId === null ? this.joinTurn(messageId, at) : null
    if (turn) { turn.lastAt = at; turn.complete = typeof message.stop_reason === 'string' && message.stop_reason !== 'tool_use' && message.stop_reason !== 'pause_turn' }
    for (const block of Array.isArray(message.content) ? message.content.filter(isObject) : []) {
      const open = state.blocks.find((entry) => !entry.final && entry.type === block.type && (entry.toolUseId === null || entry.toolUseId === block.id))
      const index = open?.index ?? (typeof options.row.apiBlockIndex === 'number' ? options.row.apiBlockIndex : state.next)
      state.next = Math.max(state.next, index + 1)
      if (open) open.final = true
      if (options.error && block.type === 'text') { this.notice(`${messageId}:${index}`, 'error', String(block.text), at, agentId); continue }
      const live = open && block.type === 'thinking' ? this.items.get(`${messageId}:${index}`) : undefined
      const duration = typeof options.row.thinkingDurationMs === 'number' ? options.row.thinkingDurationMs
        : live?.type === 'thinking' && live.durationMs !== null ? live.durationMs : open ? Date.now() - open.startedAt : null
      this.block(messageId, index, block, at, agentId, typeof message.model === 'string' ? message.model : null, duration)
    }
  }

  private toolResult(block: Json, row: { at: number; agentId: string | null; result: unknown; denied: boolean }): void {
    const toolUseId = String(block.tool_use_id)
    const hidden = this.hiddenTools.get(toolUseId)
    if (hidden) { if (block.is_error !== true) this.applyTodo(toolUseId, hidden, row); return }
    const tool = this.tools.get(toolUseId)
    const result = isObject(row.result) ? row.result : null
    if (this.turn && row.agentId === null) this.turn.lastAt = Math.max(this.turn.lastAt, row.at)
    if (!tool) return
    if (tool.name === 'SendMessage' && typeof result?.resumedAgentId === 'string' && block.is_error !== true) { this.resumeAgent(tool, result.resumedAgentId, row.at); return }
    if (result && typeof result.agentId === 'string' && tool.agent) this.linkAgent(toolUseId, result.agentId)
    if (tool.agent && typeof result?.resolvedModel === 'string') tool.agent.model = result.resolvedModel
    if (tool.agent && typeof result?.totalDurationMs === 'number') tool.agent.durationMs = result.totalDurationMs
    if (result?.backgroundTaskId) this.backgroundTools.add(toolUseId)
    if (tool.agent && (result?.isAsync === true || result?.status === 'async_launched')) {
      this.backgroundTools.add(toolUseId)
      if (tool.endedAt === null) tool.state = 'running'
      this.sink?.touch(tool)
      return
    }
    const { output, truncated, images } = resultOutput(block.content)
    tool.output = output
    tool.outputTruncated = truncated
    tool.images = images
    if (tool.agent && result) {
      const report = isObject(result.handbackReport) ? result.handbackReport.text : resultOutput(result.content).output
      if (typeof report === 'string' && report && !ELSEWHERE.test(report)) tool.output = report
    }
    tool.diff = block.is_error === true ? null : diffFromResult(result)
    tool.state = row.denied ? 'denied' : block.is_error === true ? 'error' : 'done'
    tool.endedAt = row.at
    this.sink?.touch(tool)
  }

  private finishAgent(toolUseId: string | undefined, status: string, output: string | null, at: number, durationMs: number | null = null): void {
    const tool = this.tools.get(toolUseId ?? '')
    if (!tool?.agent) return
    if (output && !ELSEWHERE.test(output)) tool.output = output
    if (durationMs) tool.agent.durationMs = durationMs
    if (tool.endedAt === null && this.backgroundTools.has(tool.toolUseId) && status) {
      tool.state = status === 'completed' ? 'done' : 'error'
      tool.endedAt = at
    }
    this.sink?.touch(tool)
  }

  private task(info: { taskId: string | null; toolUseId: string | null; status: string; summary: string; result: string | null; durationMs: number | null }, at: number): void {
    const toolUseId = info.toolUseId ?? this.toolOfAgent.get(info.taskId ?? '')
    const tool = toolUseId ? this.tools.get(toolUseId) : undefined
    if (toolUseId && tool?.agent) this.finishAgent(toolUseId, info.status, info.result, at, info.durationMs)
    else if (toolUseId && this.backgroundTools.has(toolUseId) && info.summary) {
      const text = backgroundLine(tool?.input ?? {}, info.status, info.summary)
      // A subagent's own command is reported inside that subagent, not in the main conversation.
      this.notice(`task:${info.taskId ?? toolUseId}`, text.startsWith('Background command failed') ? 'warning' : 'info', text, at, tool?.parentAgentId ?? null)
    }
  }

  private user(content: unknown, row: { uuid: string; at: number; agentId: string | null; result: unknown; denied: (toolUseId: string) => boolean; meta: boolean; summary: boolean; notRun: boolean; origin: Json | null; live: boolean }): void {
    const what = readUser(content, row)
    const { at, agentId, uuid } = row
    if (what.kind === 'results') {
      for (const block of what.blocks) this.toolResult(block, { at, agentId, result: row.result, denied: row.denied(String(block.tool_use_id)) })
    } else if (what.kind === 'prompt') {
      if (agentId === null && (!row.live || !this.turn)) this.startTurn(uuid, at)
      this.put({ type: 'user', id: uuid, at, parentAgentId: agentId, text: what.text, attachments: what.attachments })
    } else if (what.kind === 'notice') this.notice(uuid, what.tone, what.text, at, agentId)
    else if (what.kind === 'interrupted') { if (this.turn && agentId === null) { this.turn.interrupted = true; this.turn.lastAt = Math.max(this.turn.lastAt, at) } }
    else if (what.kind === 'task') { if (agentId === null) this.selfTurn(row.live); this.task(what, at) }
    else if (what.kind === 'report') { if (agentId === null) this.selfTurn(row.live); this.finishAgent(this.toolOfAgent.get(what.agentId), 'completed', what.text, at) }
  }

  /** A background task reporting in after a finished reply makes the CLI start a turn by itself. */
  private selfTurn(live: boolean): void { if (!live && this.turn?.complete) this.closeTurn() }

  // ---------- todos ----------
  private applyTodo(toolUseId: string, call: { name: string; input: Json; agentId: string | null }, row: { at: number; result: unknown }): void {
    const scope = call.agentId ?? ''
    let list = this.todos.get(scope)
    if (!list) this.todos.set(scope, (list = new Map()))
    const { input } = call
    const result = isObject(row.result) ? row.result : {}
    const state = (value: unknown): Todo['state'] => (TODO_STATES.has(String(value)) ? (value as Todo['state']) : 'pending')
    if (call.name === 'TodoWrite' || call.name === 'mcp__ccd_turn__update_plan') {
      const todos = Array.isArray(input.todos) ? input.todos : Array.isArray(input.items) ? input.items : []
      list.clear()
      todos.filter(isObject).forEach((todo, index) => list.set(String(index), { text: String(todo.content ?? ''), activeText: String(todo.activeForm ?? todo.content ?? ''), state: state(todo.status) }))
    } else if (call.name === 'TaskCreate') {
      const id = isObject(result.task) ? String(result.task.id) : toolUseId
      if (list.size && [...list.values()].every((todo) => todo.state === 'completed')) list.clear()
      list.set(id, { text: String(input.subject ?? ''), activeText: String(input.activeForm ?? input.subject ?? ''), state: 'pending' })
    } else if (call.name === 'TaskUpdate') {
      const todo = list.get(String(input.taskId))
      if (!todo || result.success === false) return
      if (input.status === 'deleted') list.delete(String(input.taskId))
      else {
        if (typeof input.subject === 'string') { todo.text = input.subject; todo.activeText = input.subject }
        if (typeof input.activeForm === 'string') todo.activeText = input.activeForm
        if (input.status !== undefined) todo.state = state(input.status)
      }
    } else if (call.name === 'TaskList' && Array.isArray(result.tasks)) {
      const before = new Map(list)
      list.clear()
      for (const task of result.tasks.filter(isObject)) {
        const text = String(task.subject ?? '')
        list.set(String(task.id), { text, activeText: before.get(String(task.id))?.activeText ?? text, state: state(task.status) })
      }
    } else return
    const turnId = this.turn ? this.turn.id ?? [...this.turn.messages][0] : null
    const id = `todos:${scope || turnId || toolUseId}`
    const old = this.items.get(id)
    const item: TodosItem = { type: 'todos', id, at: old?.at ?? row.at, parentAgentId: call.agentId, todos: [...list.values()].map((todo) => ({ ...todo })) }
    this.put(item)
  }

  // ---------- history ----------
  /** One parsed .jsonl row. Unknown types are ignored. */
  row(row: Json, agentId: string | null = null): void {
    const at = timeOf(row.timestamp) ?? this.lastAt
    this.lastAt = at
    const uuid = String(row.uuid ?? '')
    if (!uuid || this.seen.has(uuid)) return
    this.seen.add(uuid)
    if (row.type === 'assistant' && isObject(row.message)) {
      this.assistant(row.message, at, agentId, { row, error: row.isApiErrorMessage === true })
      this.recordUsage(String(row.message.id), agentId, row.message.usage, row.message.model, at)
    } else if (row.type === 'user' && isObject(row.message)) {
      const denied = isDenial(row.toolDenialKind, row.toolCallEnded)
      this.user(row.message.content, { uuid, at, agentId, result: row.toolUseResult, denied: () => denied, meta: row.isMeta === true, summary: row.isCompactSummary === true,
        notRun: row.noCommandRan === true, origin: isObject(row.origin) ? row.origin : null, live: false })
    } else if (row.type === 'attachment' && isObject(row.attachment) && row.attachment.type === 'queued_command') {
      const { prompt, origin, isMeta, source_uuid: source } = row.attachment
      const what = readUser(prompt, { meta: isMeta === true, summary: false, notRun: false, origin: isObject(origin) ? origin : null })
      // Folded into the running turn, so it does not start a new one.
      if (what.kind === 'prompt') this.put({ type: 'user', id: String(source ?? uuid), at, parentAgentId: agentId, text: what.text, attachments: what.attachments })
      else if (what.kind === 'task') this.task(what, at)
      else if (what.kind === 'report') this.finishAgent(this.toolOfAgent.get(what.agentId), 'completed', what.text, at)
    } else if (row.type === 'system') this.system(row, uuid, at, agentId)
  }

  private system(event: Json, uuid: string, at: number, agentId: string | null): void {
    const { subtype } = event
    if (subtype === 'compact_boundary') {
      const meta = isObject(event.compactMetadata) ? event.compactMetadata : isObject(event.compact_metadata) ? event.compact_metadata : {}
      const post = meta.postTokens ?? meta.post_tokens
      this.put({ type: 'compaction', id: uuid, at, parentAgentId: agentId, trigger: meta.trigger === 'manual' ? 'manual' : 'auto', preTokens: Number(meta.preTokens ?? meta.pre_tokens) || 0, postTokens: typeof post === 'number' ? post : null })
    } else if (subtype === 'informational' && typeof event.content === 'string') {
      this.notice(uuid, event.level === 'warning' ? 'warning' : 'info', stripAnsi(event.content), at, agentId)
    } else if (subtype === 'api_error' || subtype === 'api_retry') {
      const error = isObject(event.error) ? event.error.formatted ?? event.error.message : event.error
      const [attempt, max] = [event.retryAttempt ?? event.attempt, event.maxRetries ?? event.max_retries]
      this.notice(`retry:${this.turn?.id ?? 'session'}`, 'warning', `Retrying (attempt ${attempt} of ${max}): ${String(error ?? 'API error')}`, at, agentId)
    } else if ((subtype === 'local_command' || subtype === 'local_command_output') && typeof event.content === 'string') {
      const what = readUser(event.content, { meta: event.isMeta === true, summary: false, notRun: false, origin: null })
      if (what.kind === 'notice') this.notice(uuid, what.tone, what.text, at)
      else if (what.kind === 'prompt' && subtype === 'local_command_output') this.notice(uuid, 'info', stripAnsi(what.text), at)
      else if (what.kind === 'prompt') this.put({ type: 'user', id: uuid, at, parentAgentId: null, text: what.text, attachments: [] })
    } else if (subtype === 'task_started' && event.tool_use_id && event.task_type === 'local_agent') {
      this.linkAgent(String(event.tool_use_id), String(event.task_id))
      if (event.is_backgrounded === true) this.backgroundTools.add(String(event.tool_use_id))
    } else if (subtype === 'task_notification') {
      const status = event.status === 'stopped' ? 'killed' : String(event.status)
      this.task({ taskId: event.task_id ?? null, toolUseId: event.tool_use_id ?? null, status, summary: String(event.summary ?? ''), result: null, durationMs: isObject(event.usage) ? Number(event.usage.duration_ms) || null : null }, at)
    }
  }

  // ---------- live ----------
  /** The prompt this app just sent. The CLI does not echo it. */
  prompt(uuid: string, content: string | Json[], at = Date.now()): void {
    this.startTurn(uuid, at)
    this.seen.add(uuid)
    const what = readUser(content, { meta: false, summary: false, notRun: false, origin: null })
    if (what.kind === 'prompt') this.put({ type: 'user', id: uuid, at, parentAgentId: null, text: what.text, attachments: what.attachments })
  }

  /** A prompt the running turn has just read. It belongs to that turn, so it does not start one. */
  fold(uuid: string, content: string | Json[], at = Date.now()): void {
    this.seen.add(uuid)
    const what = readUser(content, { meta: false, summary: false, notRun: false, origin: null })
    if (what.kind === 'prompt') this.put({ type: 'user', id: uuid, at, parentAgentId: null, text: what.text, attachments: what.attachments })
  }

  private agentOf(event: Json): string | null {
    if (typeof event.parent_tool_use_id !== 'string') return null
    if (typeof event.agent_id === 'string') { this.linkAgent(event.parent_tool_use_id, event.agent_id); return event.agent_id }
    return this.agentOfTool.get(event.parent_tool_use_id) ?? event.parent_tool_use_id
  }

  /** One message from stdout. Unknown types are ignored. */
  event(event: Json): void {
    const at = timeOf(event.timestamp) ?? timeOf(event.written_at) ?? Date.now()
    const uuid = String(event.uuid ?? '')
    const agentId = this.agentOf(event)
    if (event.type === 'stream_event' && isObject(event.event)) { this.stream(event.event, agentId); return }
    if (uuid && this.seen.has(uuid)) return
    if (uuid) this.seen.add(uuid)
    if (event.type === 'assistant' && isObject(event.message)) {
      this.assistant(event.message, at, agentId, { row: event, error: typeof event.error === 'string' })
      if (!spentTokens(this.usage.get(String(event.message.id))?.usage) || agentId) this.recordUsage(String(event.message.id), agentId, event.message.usage, event.message.model, at)
    } else if (event.type === 'user' && isObject(event.message)) {
      const meta: Json[] = Array.isArray(event.tool_result_meta) ? event.tool_result_meta.filter(isObject) : []
      const denied = (toolUseId: string): boolean => { const entry = meta.find((one) => one.id === toolUseId); return isDenial(entry?.non_execution_kind, entry?.call_ended) }
      this.user(event.message.content, { uuid, at, agentId, result: event.tool_use_result, denied, meta: event.isSynthetic === true, summary: false,
        notRun: true, origin: isObject(event.origin) ? event.origin : null, live: true })
    } else if (event.type === 'system') this.system(event, uuid, at, agentId)
    else if (event.type === 'result') this.closeTurn(String(event.terminal_reason ?? '').startsWith('aborted'))
  }

  private stream(event: Json, agentId: string | null): void {
    if (event.type === 'message_start' && isObject(event.message)) {
      const id = String(event.message.id)
      this.streaming = { id, agentId }
      this.message(id)
      if (agentId === null) this.joinTurn(id, Date.now())
      this.recordUsage(id, agentId, event.message.usage, event.message.model)
      return
    }
    const current = this.streaming
    if (!current) return
    const state = this.message(current.id)
    const itemId = `${current.id}:${event.index}`
    if (event.type === 'content_block_start' && isObject(event.content_block)) {
      const { type, id } = event.content_block
      const now = Date.now()
      state.blocks.push({ index: event.index, type, toolUseId: typeof id === 'string' ? id : null, startedAt: now, json: '', final: false })
      state.next = Math.max(state.next, event.index + 1)
      if (type === 'thinking') this.put({ type: 'thinking', id: itemId, at: now, parentAgentId: current.agentId, text: '', streaming: true, durationMs: null })
      else if (type === 'tool_use') this.startTool(event.content_block, now, current.agentId, true)
    } else if (event.type === 'content_block_delta' && isObject(event.delta)) {
      const text = event.delta.type === 'text_delta' ? event.delta.text : event.delta.type === 'thinking_delta' ? event.delta.thinking : null
      if (typeof text !== 'string' || !text || state.blocks.find((block) => block.index === event.index)?.final) return
      const item = this.items.get(itemId)
      if (item && (item.type === 'text' || item.type === 'thinking')) { item.text += text; this.sink?.append(item, text) }
      else this.put({ type: 'text', id: itemId, at: Date.now(), parentAgentId: current.agentId, text, streaming: true, model: null })
    } else if (event.type === 'content_block_stop') {
      const item = this.items.get(itemId)
      const block = state.blocks.find((entry) => entry.index === event.index)
      if (item?.type === 'thinking' && item.streaming) { item.streaming = false; item.durationMs = Date.now() - (block?.startedAt ?? item.at); this.sink?.touch(item) }
      else if (item?.type === 'text' && item.streaming) { item.streaming = false; this.sink?.touch(item) }
    } else if (event.type === 'message_delta') this.recordUsage(current.id, current.agentId, event.usage)
  }

  /** A permission prompt is showing, or has been answered, for this tool call. */
  setToolWaiting(toolUseId: string, waiting: boolean): void {
    const tool = this.tools.get(toolUseId)
    if (!tool || (tool.state !== 'pending' && tool.state !== 'running')) return
    tool.state = waiting ? 'pending' : 'running'
    this.sink?.touch(tool)
  }
}

const isDenial = (kind: unknown, ended: unknown): boolean => (kind === 'permission-rule' || kind === 'user-rejected') && !ended
