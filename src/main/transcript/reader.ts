import { open, readdir, readFile, stat, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import type { Attachment, TranscriptItem } from '@shared/types'
import { isObject, yieldLoop, type Json } from '../util'
import { LineSplitter } from '../cli/process'
import { mergeUsage, Normalizer, type ReplyUsage } from './normalizer'
import { readUser, resultOutput } from './content'

/** Large bookkeeping rows with no conversation in them. Skipped before parsing, which is most of the work saved. */
const SKIP = /^\{"type":"(?:api-request|data-flow|file-history|queue-operation|call-started|tools-used|atis-latch|cost-state|derived-from|agent-name|bridge-session)/
const CHUNK = 2 * 1024 * 1024
const LOOK = 48

export const parseRow = (line: string): Json | null => {
  if (SKIP.test(line.slice(0, LOOK))) return null
  try { const row: unknown = JSON.parse(line); return isObject(row) ? row : null } catch { return null }
}

/** Yields parsed rows from the end of the file (or `from`) towards its start. */
async function* rowsBackwards(file: FileHandle, from: number): AsyncGenerator<{ row: Json; offset: number }> {
  let position = from
  let rest: Buffer[] = [] // the start of a line whose beginning has not been read yet, in reverse order of reading
  const emit = (line: Buffer, offset: number): { row: Json; offset: number } | null => {
    if (!line.length || SKIP.test(line.toString('latin1', 0, LOOK))) return null
    const row = parseRow(line.toString('utf8'))
    return row ? { row, offset } : null
  }
  while (position > 0) {
    const size = Math.min(CHUNK, position)
    position -= size
    const buffer = Buffer.allocUnsafe(size)
    let read = 0
    while (read < size) {
      const { bytesRead } = await file.read(buffer, read, size - read, position + read)
      if (!bytesRead) break
      read += bytesRead
    }
    let end = read
    for (let newline = buffer.lastIndexOf(10, end - 1); end > 0 && newline !== -1; newline = end > 0 ? buffer.lastIndexOf(10, end - 1) : -1) {
      const line = rest.length ? Buffer.concat([buffer.subarray(newline + 1, end), ...rest.reverse()]) : buffer.subarray(newline + 1, end)
      rest = []
      const found = emit(line, position + newline + 1)
      if (found) yield found
      end = newline
    }
    if (end > 0) rest.push(buffer.subarray(0, end))
    await yieldLoop()
  }
  const first = rest.length ? emit(Buffer.concat(rest.reverse()), 0) : null
  if (first) yield first
}

export async function* rowsForwards(path: string): AsyncGenerator<Json> {
  const file = await open(path, 'r')
  try {
    const lines: string[] = []
    const splitter = new LineSplitter((line) => lines.push(line))
    const buffer = Buffer.allocUnsafe(CHUNK)
    for (;;) {
      const { bytesRead } = await file.read(buffer, 0, CHUNK)
      if (!bytesRead) break
      splitter.push(buffer.subarray(0, bytesRead))
      for (const line of lines.splice(0)) { const row = parseRow(line); if (row) yield row }
      await yieldLoop()
    }
    splitter.push(Buffer.from('\n')) // a last line that has no newline yet
    for (const line of lines) { const row = parseRow(line); if (row) yield row }
  } finally { await file.close() }
}

const isPrompt = (row: Json): boolean => row.type === 'user' && isObject(row.message) && readUser(row.message.content, {
  meta: row.isMeta === true, summary: row.isCompactSummary === true, notRun: row.noCommandRan === true, origin: isObject(row.origin) ? row.origin : null
}).kind === 'prompt'

/** `loose`: the wanted row was named by a compaction, which sometimes points at a row that was never saved. */
interface Cursor { offset: number; wanted: string; loose: boolean }
const LOOSE_LIMIT = 200
interface Window { rows: Json[]; next: Cursor | null }

async function readWindow(path: string, cursor: Cursor | null, minimum: number, maxBytes: number): Promise<Window> {
  const file = await open(path, 'r')
  try {
    const from = cursor?.offset ?? (await file.stat()).size
    const loaded = new Map<string, { row: Json; offset: number }>()
    const byTool = new Map<string, string[]>()
    const byMessage = new Map<string, string[]>()
    const chain = new Set<string>()
    let wanted: string | null = cursor?.wanted ?? null
    let newest: string | null = null
    let loose = cursor?.loose ?? false
    let nearest: string | null = null // the closest earlier row, used if a loose one never turns up
    let missed = 0
    let started = cursor !== null
    let visible = 0
    let boundary = false
    let stopped = false
    let cutAt = from

    const follow = (): void => {
      while (wanted && !boundary) {
        const entry = loaded.get(wanted)
        if (!entry) return
        if (chain.has(wanted)) { wanted = null; return }
        const { row } = entry
        chain.add(wanted)
        cutAt = Math.min(cutAt, entry.offset)
        wanted = row.parentUuid ?? row.logicalParentUuid ?? null
        loose = !row.parentUuid
        nearest = null
        missed = 0
        if (row.type === 'assistant' || row.type === 'user') visible++
        if (visible >= minimum && isPrompt(row)) boundary = true
      }
    }
    for await (const { row, offset } of rowsBackwards(file, from)) {
      if (!row.uuid) {
        // The current end of the conversation, which after a rewind is not the newest row.
        if (!started && row.type === 'last-prompt' && typeof row.leafUuid === 'string') { started = true; wanted = row.leafUuid }
        continue
      }
      if (row.isSidechain === true) continue
      const uuid = String(row.uuid)
      loaded.set(uuid, { row, offset })
      newest ??= uuid
      if (loose && started && wanted) {
        nearest ??= uuid
        if (uuid !== wanted && ++missed > LOOSE_LIMIT) wanted = nearest
      }
      if (row.type === 'user' && Array.isArray(row.message?.content)) for (const block of row.message.content) {
        if (block?.type === 'tool_result') byTool.set(block.tool_use_id, [...(byTool.get(block.tool_use_id) ?? []), uuid])
      }
      if (row.type === 'assistant' && row.message?.id) byMessage.set(row.message.id, [...(byMessage.get(row.message.id) ?? []), uuid])
      if (!started) {
        started = true
        wanted = uuid
      }
      follow()
      if (boundary || !wanted) break
      if (from - offset > maxBytes && visible > 0) { stopped = true; break }
    }
    if (!chain.size && !cursor) { wanted = newest; follow() }
    else if (loose && wanted && !boundary && !stopped && nearest) { wanted = nearest; follow() }
    // Still wanted here means its row was never found, unless reading stopped early.
    const next = wanted && (boundary || stopped) ? { offset: cutAt, wanted, loose } : null
    // Parallel tool calls branch: their results and sibling blocks hang off rows in the chain without being its ancestors.
    for (const uuid of chain) {
      const row = loaded.get(uuid)!.row
      if (row.type !== 'assistant' || !isObject(row.message)) continue
      for (const sibling of byMessage.get(row.message.id) ?? []) chain.add(sibling)
      for (const block of Array.isArray(row.message.content) ? row.message.content : []) {
        if (block?.type === 'tool_use') for (const result of byTool.get(block.id) ?? []) chain.add(result)
      }
    }
    for (const [uuid, { row }] of loaded) if (row.subtype === 'compact_boundary' && chain.has(row.logicalParentUuid)) chain.add(uuid)
    const picked = [...chain].map((uuid) => loaded.get(uuid)!).sort((a, b) => a.offset - b.offset)
    let last = 0
    const timed = picked.map(({ row }, order) => { last = Date.parse(row.timestamp) || last; return { row, order, at: last } })
    return { rows: timed.sort((a, b) => a.at - b.at || a.order - b.order).map(({ row }) => row), next }
  } finally { await file.close() }
}

interface AgentFile { agentId: string; toolUseId: string | null; path: string }
async function agentFiles(transcript: string): Promise<AgentFile[]> {
  const folder = join(transcript.replace(/\.jsonl$/, ''), 'subagents')
  const names = await readdir(folder).catch(() => [])
  return Promise.all(names.flatMap((name) => /^agent-([\w-]+)\.jsonl$/.exec(name)?.[1] ?? []).map(async (agentId) => {
    const meta: unknown = await readFile(join(folder, `agent-${agentId}.meta.json`), 'utf8').then(JSON.parse).catch(() => null)
    return { agentId, toolUseId: isObject(meta) && typeof meta.toolUseId === 'string' ? meta.toolUseId : null, path: join(folder, `agent-${agentId}.jsonl`) }
  }))
}

/** The final usage of every reply in one subagent's own file. */
export async function agentSpend(transcript: string, agentId: string): Promise<Map<string, ReplyUsage> | null> {
  if (!/^[\w-]+$/.test(agentId)) return null
  const usage = new Map<string, ReplyUsage>()
  try {
    for await (const row of rowsForwards(join(transcript.replace(/\.jsonl$/, ''), 'subagents', `agent-${agentId}.jsonl`))) {
      if (row.type === 'assistant' && isObject(row.message)) {
        const id = String(row.message.id)
        usage.set(id, mergeUsage(usage.get(id), row.message.model, row.message.usage, Date.parse(row.timestamp) || 0))
      }
    }
  } catch { return null }
  return usage
}

const MAX_AGENT_ITEMS = 300
const MAX_IMAGE_BYTES = 12 * 1024 * 1024

const imagesOf = (item: TranscriptItem): Attachment[] => (item.type === 'tool' ? item.images : item.type === 'user' ? item.attachments : [])
const dataUrl = (image: Attachment | undefined): string | null => (image?.dataBase64 ? `data:${image.mediaType};base64,${image.dataBase64}` : null)
const splitRef = (ref: string): [id: string, index: number] => { const at = ref.lastIndexOf('/'); return [ref.slice(0, at), Number(ref.slice(at + 1))] }

/** An image left out by `limitItems`, from items that are still in memory. */
export function heldImage(items: TranscriptItem[], ref: string): string | null {
  const [id, index] = splitRef(ref)
  const item = items.find((one) => one.id === id)
  return item ? dataUrl(imagesOf(item)[index]) : null
}

/** The same, read again from the chat's files. */
export async function storedImage(transcript: string, ref: string): Promise<string | null> {
  const [id, index] = splitRef(ref)
  for (const path of [transcript, ...(await agentFiles(transcript)).map((file) => file.path)]) {
    try {
      for await (const row of rowsForwards(path)) {
        if (row.uuid === id || row.attachment?.source_uuid === id) {
          const what = readUser(row.attachment?.prompt ?? row.message?.content, { meta: false, summary: false, notRun: false, origin: null })
          if (what.kind === 'prompt') return dataUrl(what.attachments[index])
        }
        if (row.type !== 'user' || !Array.isArray(row.message?.content)) continue
        const result = row.message.content.find((block: unknown) => isObject(block) && block.type === 'tool_result' && block.tool_use_id === id)
        if (result) return dataUrl(resultOutput(result.content).images[index])
      }
    } catch { /* the file can vanish */ }
  }
  return null
}

/** Keeps a page small enough to send: the newest items of each subagent, and a budget for embedded images. The rest carry a `ref` and are loaded when they come into view. */
export function limitItems(items: TranscriptItem[]): TranscriptItem[] {
  const perAgent = new Map<string, number>()
  let imageBytes = 0
  const out: TranscriptItem[] = []
  for (const item of [...items].reverse()) {
    if (item.parentAgentId) {
      const count = (perAgent.get(item.parentAgentId) ?? 0) + 1
      perAgent.set(item.parentAgentId, count)
      if (count > MAX_AGENT_ITEMS) continue
    }
    const images = imagesOf(item)
    if (!images.some((image) => image.dataBase64)) { out.push(item); continue }
    const kept = images.map((image, index) => {
      imageBytes += image.dataBase64?.length ?? 0
      return imageBytes > MAX_IMAGE_BYTES ? { ...image, dataBase64: undefined, ref: `${item.id}/${index}` } : image
    })
    out.push(item.type === 'tool' ? { ...item, images: kept } : { ...(item as Extract<TranscriptItem, { type: 'user' }>), attachments: kept })
  }
  return out.reverse()
}

async function fill(path: string, normalizer: Normalizer, rows: Json[], active: boolean): Promise<void> {
  for (const row of rows) normalizer.row(row)
  const files = await agentFiles(path)
  const pending = new Map(files.map((file) => [file.agentId, file]))
  for (let progress = true; progress;) {
    progress = false
    for (const file of [...pending.values()]) {
      if (!normalizer.claimAgent(file.agentId, file.toolUseId)) continue
      pending.delete(file.agentId)
      progress = true
      try { for await (const row of rowsForwards(file.path)) normalizer.row(row, file.agentId) } catch { /* the file can vanish */ }
    }
  }
  normalizer.finishHistory(active)
}

export interface Page { items: TranscriptItem[]; hasMoreBefore: boolean }

/** Reads one transcript from its end, a page at a time. */
export class TranscriptReader {
  private readonly cursors = new Map<string, Cursor | null>()
  constructor(readonly path: string, private readonly pageRows = 160, private readonly maxBytes = 48 * 1024 * 1024) {}

  async tail(normalizer: Normalizer, active: boolean): Promise<Page> {
    const { rows, next } = await readWindow(this.path, null, this.pageRows, this.maxBytes)
    await fill(this.path, normalizer, rows, active)
    return this.page(normalizer, next)
  }

  async before(itemId: string): Promise<Page> {
    const cursor = this.cursors.get(itemId)
    if (!cursor) return { items: [], hasMoreBefore: false }
    const normalizer = new Normalizer()
    const { rows, next } = await readWindow(this.path, cursor, this.pageRows, this.maxBytes)
    await fill(this.path, normalizer, rows, false)
    const page = this.page(normalizer, next)
    if (!page.items.length && next) { this.cursors.set(itemId, next); return this.before(itemId) }
    return page
  }

  private page(normalizer: Normalizer, next: Cursor | null): Page {
    const items = limitItems(normalizer.list())
    if (items[0]) this.cursors.set(items[0].id, next)
    return { items, hasMoreBefore: next !== null }
  }
}

export async function fileStamp(path: string): Promise<string | null> {
  try { const info = await stat(path); return `${info.size}:${info.mtimeMs}` } catch { return null }
}
