import type { SessionStatus, TranscriptItem } from '@shared/types'
import { actForTool } from './busy-clawd/hooks/acts'
import { AT_FIRST, doingOf, hear, waitsOf } from './busy-clawd/hooks/mind'
import type { Mind } from './busy-clawd/hooks/mind'
import type { News } from './busy-clawd/hooks/news'
import type { Doing } from './busy-clawd/types'

type Tool = Extract<TranscriptItem, { type: 'tool' }>
/** Only the end of a long conversation can still be going on. */
const RECENT = 400

/** Tells Clawd what one session is doing. He gets kinds of activity only, never any text. */
export class ClawdDriver {
  private mind: Mind = AT_FIRST
  private readonly timers = new Map<string, { wait: object; timer: ReturnType<typeof setTimeout> }>()
  private inTurn = false
  private readonly tools = new Set<string>()
  private readonly agents = new Set<string>()
  private stream = ''
  private retry = ''
  private compacting = 0
  private rounds = 0

  constructor(private readonly random: () => number = Math.random) {}

  get doing(): Doing { return doingOf(this.mind) }

  report(news: News): void {
    this.mind = hear(this.mind, news, { chosen: {}, random: this.random })
    const waits = new Map(waitsOf(this.mind).flatMap((some) => Object.entries(some)))
    for (const [name, kept] of this.timers) if (waits.get(name) !== kept.wait) { clearTimeout(kept.timer); this.timers.delete(name) }
    for (const [name, wait] of waits) if (!this.timers.has(name)) {
      this.timers.set(name, { wait, timer: setTimeout(() => { this.timers.delete(name); this.report(wait.then) }, wait.ms) })
    }
  }

  /** Works out what is new since the last call. The first call on a session in mid-turn picks up from there. */
  sync(status: SessionStatus, all: readonly TranscriptItem[]): void {
    const items = all.slice(-RECENT)
    const inTurn = status === 'running' || status === 'waiting'
    const main = items.filter((item) => item.parentAgentId === null)
    if (inTurn && !this.inTurn) {
      this.inTurn = true
      this.stream = ''
      this.report({ is: 'asked', by: 'person', over: [], isOngoing: false, isMeanwhile: false })
      this.report({ is: 'comesUp' })
      this.report({ is: 'begins', at: Date.now() })
      this.report({ is: 'asks' })
      const prompt = main.findLast((item) => item.type === 'user')
      if (prompt?.type === 'user' && /^\/compact\b/.test(prompt.text)) this.report({ is: 'compacts', id: (this.compacting = ++this.rounds) })
    }

    const tools = main.filter((item): item is Tool => item.type === 'tool')
    for (const tool of tools) {
      const act = actForTool(tool.name)
      const isAgent = tool.agent !== null || act === 'team'
      if (tool.state === 'running') {
        if (inTurn && act !== undefined && !this.tools.has(tool.id)) {
          this.tools.add(tool.id)
          this.report({ is: 'through' })
          this.report({ is: 'tool', id: tool.id, act })
        }
        if (isAgent && !this.agents.has(tool.id)) { this.agents.add(tool.id); this.report({ is: 'agentBegan', id: tool.id }) }
        continue
      }
      if (tool.state === 'pending') continue
      if (this.agents.delete(tool.id)) this.report({ is: 'agentEnded', id: tool.id, how: tool.state === 'error' ? 'failed' : tool.state === 'denied' ? 'stopped' : undefined })
      if (this.tools.delete(tool.id)) {
        this.report({ is: 'toolOver', id: tool.id })
        if (inTurn && this.tools.size === 0) { this.stream = ''; this.report({ is: 'asks' }) }
      }
    }

    if (inTurn) {
      const last = main.at(-1)
      const writing = last?.type === 'tool' && last.state === 'pending' ? actForTool(last.name) : undefined
      const stream = last?.type === 'thinking' && last.streaming ? 'thinks' : last?.type === 'text' && last.streaming ? 'reply' : writing ?? ''
      if (stream !== this.stream) {
        this.stream = stream
        if (stream) this.report({ is: 'through' })
        if (stream === 'thinks') this.report({ is: 'thinks' })
        else if (stream) this.report({ is: 'writes', act: stream })
        else this.report({ is: 'answered' })
      }
      const retry = last?.type === 'notice' && last.id.startsWith('retry:') ? last.text : ''
      if (retry && retry !== this.retry) this.report({ is: 'triesAgain' })
      this.retry = retry
    }

    if (!inTurn && this.inTurn) {
      this.inTurn = false
      this.tools.clear()
      if (this.compacting) { this.report({ is: 'compacted', id: this.compacting, isDone: main.some((item) => item.type === 'compaction') }); this.compacting = 0 }
      this.report({ is: 'answered' })
      const end = main.findLast((item) => item.type === 'turn-end')
      const isStopped = end?.type === 'turn-end' && end.interrupted
      if (status === 'error') this.report({ is: 'failed', why: 'other' })
      this.report({ is: 'ends', how: status === 'error' ? 'error' : isStopped ? 'aborted' : 'answer' })
      this.report({ is: 'endedAt', at: Date.now() })
    }
  }

  stop(): void {
    for (const { timer } of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
  }
}
