import { createReadStream } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import type { ChatCost, CostRow } from '@shared/types'
import { costOf, plainModel, spentFrom, sum, type Cost } from '@shared/pricing'
import type { Point } from '@shared/usage'
import { isObject } from './util'

export interface Reply { at: number; /** Without cache reads. */ tokens: number; model: string; cost: Cost | null }
interface Known { offset: number; replies: Map<string, Reply> }

/** Tokens and API cost of every reply, from the transcripts. Cache reads are left out of the tokens, as they would drown the rest, but not out of the cost. */
export class TokenLog {
  private readonly files = new Map<string, Known>()
  private last: Promise<unknown> = Promise.resolve()
  constructor(private readonly folder: string) {}

  /** Every reply since then, oldest first. Only what was added since the last time is read. */
  since(from: number): Promise<Reply[]> {
    const next = this.last.then(() => this.read(from))
    this.last = next.catch(() => undefined)
    return next
  }

  /** What each chat cost in all, its subagents with it. */
  async byChat(): Promise<Record<string, ChatCost>> {
    await this.since(0)
    const chats = new Map<string, Map<string, Reply>>()
    for (const [path, { replies }] of this.files) {
      // <project>/<chat>.jsonl, or <project>/<chat>/subagents/<agent>.jsonl
      const id = relative(this.folder, path).split(sep)[1]?.replace(/\.jsonl$/, '')
      if (!id) continue
      let all = chats.get(id)
      if (!all) chats.set(id, (all = new Map()))
      for (const [key, one] of replies) if (one.tokens >= (all.get(key)?.tokens ?? 0)) all.set(key, one)
    }
    return Object.fromEntries([...chats].map(([id, all]) => {
      const total: ChatCost = { cost: 0, tokens: 0, partial: false }
      for (const { tokens, cost } of all.values()) { total.tokens += tokens; if (cost) total.cost += sum(cost); else total.partial = true }
      return [id, total]
    }))
  }

  private async read(from: number): Promise<Reply[]> {
    const names = (await readdir(this.folder, { recursive: true }).catch(() => [])).filter((name) => name.endsWith('.jsonl'))
    const paths = names.map((name) => join(this.folder, name))
    const queue = [...paths]
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let path = queue.pop(); path; path = queue.pop()) await this.file(path, from).catch(() => undefined) // gone or being replaced
    }))
    const present = new Set(paths)
    // A resumed or forked chat repeats replies, so each counts once.
    const all = new Map<string, Reply>()
    for (const [path, { replies }] of this.files) {
      if (!present.has(path)) { this.files.delete(path); continue }
      for (const [id, one] of replies) {
        if (one.at >= from && one.tokens >= (all.get(id)?.tokens ?? 0)) all.set(id, one)
      }
    }
    return [...all.values()].sort((a, b) => a.at - b.at)
  }

  private async file(path: string, from: number): Promise<void> {
    const { size, mtimeMs } = await stat(path)
    let known = this.files.get(path)
    if (!known && mtimeMs < from) return
    if (!known || size < known.offset) this.files.set(path, (known = { offset: 0, replies: new Map() }))
    if (size === known.offset) return
    let parts: Buffer[] = []
    for await (const chunk of createReadStream(path, { start: known.offset, highWaterMark: 1 << 20 }) as AsyncIterable<Buffer>) {
      let at = 0
      for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, at)) {
        const line = parts.length ? Buffer.concat([...parts, chunk.subarray(at, end)]) : chunk.subarray(at, end)
        parts = []
        at = end + 1
        known.offset += line.length + 1
        if (line.includes('"usage"') && line.includes('"assistant"')) reply(line, known.replies)
      }
      if (at < chunk.length) parts.push(chunk.subarray(at))
    }
  }
}

const count = (value: unknown): number => (typeof value === 'number' && value > 0 ? value : 0)

function reply(line: Buffer, into: Map<string, Reply>): void {
  let row: unknown
  try { row = JSON.parse(line.toString('utf8')) } catch { return }
  if (!isObject(row) || row.type !== 'assistant' || !isObject(row.message) || !isObject(row.message.usage) || typeof row.message.id !== 'string') return
  const at = Date.parse(String(row.timestamp)), { usage, id } = row.message
  const spent = spentFrom(usage)
  const { input, write5m, write1h, read, output } = spent
  const tokens = input + write5m + write1h + output
  // Lines the CLI wrote itself, such as errors, have no tokens. Of the lines of one reply, the last has them all.
  if (Number.isNaN(at) || tokens + read === 0 || tokens < (into.get(id)?.tokens ?? 0)) return
  const model = plainModel(String(row.message.model))
  into.set(id, { at, tokens, model, cost: costOf(model, spent) })
}

const dayOf = (at: number): number => new Date(at).setHours(0, 0, 0, 0)

/** The last seven days by local midnight, today last. */
export function byDay(replies: Reply[], now: number): Point[] {
  const today = new Date(now)
  const days = new Map(Array.from({ length: 7 }, (_, i) => [new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6 + i).getTime(), 0]))
  for (const { at, tokens } of replies) { const day = dayOf(at); if (days.has(day)) days.set(day, days.get(day)! + tokens) }
  return [...days]
}

/** One row for each model on each day. */
export function costRows(replies: Reply[]): CostRow[] {
  const rows = new Map<string, CostRow>()
  for (const { at, tokens, model, cost } of replies) {
    const day = dayOf(at), key = `${day} ${model}`, row = rows.get(key)
    if (!row) rows.set(key, { day, model, tokens, cost: cost && [...cost] })
    else { row.tokens += tokens; if (row.cost && cost) cost.forEach((one, i) => { row.cost![i]! += one }) }
  }
  return [...rows.values()]
}
