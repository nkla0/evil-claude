import { isSendFile } from '@shared/app'
import type { TranscriptItem } from '@shared/types'

export type ToolItem = Extract<TranscriptItem, { type: 'tool' }>
export type Block =
  | { kind: 'item'; key: string; item: Exclude<TranscriptItem, ToolItem>; copy?: string }
  | { kind: 'tools'; key: string; tools: ToolItem[] }

const hidden = new Set(['TodoWrite', 'AskUserQuestion'])

/** Shown on their own instead of inside a group of calls. */
const alone = (name: string): boolean => name === 'ExitPlanMode' || isSendFile(name) || name === 'mcp__app__start_chat'

/** Items of one level (the main thread, or one subagent) as rows. */
export function toBlocks(items: TranscriptItem[]): Block[] {
  const out: Block[] = []
  let reply = ''
  for (const item of items) {
    // Thinking is never shown; skipped first, so it neither leaves a gap nor splits a tool group.
    if (item.type === 'thinking') continue
    if (item.type === 'tool') {
      if (hidden.has(item.name)) continue
      const last = out[out.length - 1]
      if (last?.kind === 'tools' && !alone(item.name) && !alone(last.tools[0]!.name)) last.tools.push(item)
      else out.push({ kind: 'tools', key: item.id, tools: [item] })
      continue
    }
    if (item.type === 'user') reply = ''
    if (item.type === 'text') reply += (reply ? '\n\n' : '') + item.text
    out.push({ kind: 'item', key: item.id, item, copy: item.type === 'turn-end' ? reply : undefined })
  }
  return out
}

export function byAgent(items: TranscriptItem[]): Map<string | null, TranscriptItem[]> {
  const map = new Map<string | null, TranscriptItem[]>()
  for (const item of items) {
    const list = map.get(item.parentAgentId)
    if (list) list.push(item)
    else map.set(item.parentAgentId, [item])
  }
  return map
}

const fileOf = (t: ToolItem): string => {
  const p = t.diff?.path ?? (t.input.file_path as string | undefined) ?? (t.input.notebook_path as string | undefined) ?? (t.input.path as string | undefined)
  return typeof p === 'string' ? p.split('/').pop()! : 'a file'
}

export function verbFor(name: string): string {
  if (name === 'Agent' || name === 'Task') return 'agents'
  if (name === 'TaskStop' || name === 'KillShell') return 'stopped task'
  if (name === 'Write') return 'created'
  if (name === 'Edit' || name === 'MultiEdit' || name === 'NotebookEdit') return 'edited'
  if (name === 'Read') return 'read'
  if (name === 'Bash') return 'ran'
  if (name === 'Grep' || name === 'Glob') return 'searched'
  if (name === 'WebSearch') return 'searched the web'
  if (name === 'WebFetch') return 'fetched'
  if (name === 'ToolSearch') return 'loaded tools'
  if (isSendFile(name)) return 'sent files'
  return 'used'
}

export const toolLabel = (name: string): string => name.startsWith('mcp__') ? name.split('__').slice(1).join(' ').replace(/_/g, ' ') : name

/** "Created and edited demo.txt, ran a command, loaded tools" */
export function summarize(tools: ToolItem[]): { text: string; added: number; removed: number; failed: number; denied: number } {
  const groups = new Map<string, ToolItem[]>()
  let added = 0, removed = 0, failed = 0, denied = 0
  for (const t of tools) {
    added += t.diff?.added ?? 0; removed += t.diff?.removed ?? 0
    if (t.state === 'error') failed++
    if (t.state === 'denied') denied++
    const v = t.agent ? 'agents' : verbFor(t.name)
    const key = v === 'used' ? t.name : v
    groups.set(key, [...(groups.get(key) ?? []), t])
  }
  const parts: string[] = []
  const created = groups.get('created'), edited = groups.get('edited')
  if (created && edited) {
    const names = new Set([...created, ...edited].map(fileOf))
    if (names.size === 1) { parts.push(`created and edited ${[...names][0]}`); groups.delete('created'); groups.delete('edited') }
  }
  for (const [key, list] of groups) {
    const n = list.length
    const files = new Set(list.map(fileOf))
    const what = files.size === 1 ? [...files][0] : `${files.size} files`
    if (key === 'created' || key === 'edited' || key === 'read') parts.push(`${key} ${what}`)
    else if (key === 'ran') parts.push(n === 1 ? 'ran a command' : `ran ${n} commands`)
    else if (key === 'agents') {
      const going = list.filter((t) => t.state === 'running' || t.state === 'pending').length
      parts.push(`${going ? 'running' : 'ran'} ${(going || n) === 1 ? 'a subagent' : `${going || n} subagents`}`)
    } else if (key === 'stopped task') parts.push(n === 1 ? key : `${key} ${n} times`)
    else if (key === 'searched') parts.push('searched code')
    else if (key === 'fetched') parts.push(n === 1 ? 'fetched a page' : `fetched ${n} pages`)
    else if (key === 'searched the web' || key === 'loaded tools' || key === 'sent files') parts.push(key)
    else if (key === 'ExitPlanMode') parts.push(`proposed plan “${planTitle(String(list[0]!.input.plan ?? ''))}”`)
    else parts.push(`used ${toolLabel(key)}${n > 1 ? ` ${n} times` : ''}`)
  }
  const text = parts.join(', ')
  return { text: text.charAt(0).toUpperCase() + text.slice(1), added, removed, failed, denied }
}

export const planTitle = (plan: string): string => (plan.split('\n').find((l) => l.trim()) ?? 'Plan').replace(/^#+\s*/, '')

/** A short line describing one call. */
export function describe(t: ToolItem, done: boolean): { verb: string; target: string } {
  const d = t.input.description
  if (t.name === 'Bash') return { verb: typeof d === 'string' && d ? d : done ? 'Ran a command' : 'Running a command', target: '' }
  if (t.name === 'SendMessage' && t.agent) return { verb: done ? 'Resumed subagent' : 'Resuming subagent', target: t.agent.description }
  if (t.agent || t.name === 'Agent' || t.name === 'Task') return { verb: done ? 'Ran subagent' : 'Running subagent', target: t.agent?.description || (typeof d === 'string' ? d : '') }
  if (t.name === 'TaskStop' || t.name === 'KillShell') return { verb: done ? 'Stopped task' : 'Stopping task', target: '' }
  if (t.name === 'ToolSearch') return { verb: done ? 'Loaded tools' : 'Loading tools', target: '' }
  if (isSendFile(t.name)) return { verb: done ? 'Sent files' : 'Sending files', target: '' }
  if (t.name === 'ExitPlanMode') return { verb: `Proposed plan “${planTitle(String(t.input.plan ?? ''))}”`, target: '' }
  const pairs: Record<string, [string, string]> = { Write: ['Created', 'Creating'], Edit: ['Edited', 'Editing'], MultiEdit: ['Edited', 'Editing'], NotebookEdit: ['Edited', 'Editing'], Read: ['Read', 'Reading'] }
  const p = pairs[t.name]
  if (p) return { verb: p[done ? 0 : 1], target: fileOf(t) }
  const arg = t.input.pattern ?? t.input.query ?? t.input.url
  return { verb: toolLabel(t.name), target: typeof arg === 'string' ? arg : '' }
}
