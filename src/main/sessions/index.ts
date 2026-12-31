import { open, readdir, stat } from 'node:fs/promises'
import { watch, readFileSync, type FSWatcher } from 'node:fs'
import { basename, join } from 'node:path'
import { isObject, UUID, writeFileAtomic, type Json } from '../util'
import { parseRow } from '../transcript/reader'
import { readUser } from '../transcript/content'

/** What the list needs to know about one transcript, taken from its first and last few rows. */
export interface IndexEntry {
  id: string
  path: string
  size: number
  mtimeMs: number
  title: string
  /** The name given with /rename or by an app, and the one taken from the first prompt. */
  custom: string | null
  first: string | null
  cwd: string
  updatedAt: number
  model: string | null
  permissionMode: string | null
  /** Name of the scheduled task that started it, if one did. */
  scheduledTask: string | null
  projectThread: boolean
}

const HEAD = 64 * 1024
const TAIL = 64 * 1024
const HEAD_RETRY = 2 * 1024 * 1024
const PARALLEL = 24
export const VERSION = 4

export const projectFolder = (cwd: string): string => cwd.replace(/[^a-zA-Z0-9]/g, '-')
export const firstWords = (text: string): string => text.trim().split(/\s+/).slice(0, 5).join(' ').slice(0, 80)

const parseLines = (text: string, dropFirst: boolean, dropLast: boolean): Json[] => {
  const lines = text.split('\n')
  if (dropFirst) lines.shift()
  if (dropLast) lines.pop()
  return lines.flatMap((line) => (line ? parseRow(line) ?? [] : []))
}

export async function indexFile(path: string, size: number, mtimeMs: number): Promise<IndexEntry | null> {
  const file = await open(path, 'r')
  try {
    const slice = async (from: number, length: number): Promise<string> => {
      const buffer = Buffer.alloc(Math.min(length, size - from))
      const { bytesRead } = await file.read(buffer, 0, buffer.length, from)
      return buffer.toString('utf8', 0, bytesRead)
    }
    let head = parseLines(await slice(0, HEAD), false, size > HEAD)
    let prompt = firstPrompt(head)
    if (!prompt && size > HEAD) { head = parseLines(await slice(0, HEAD_RETRY), false, size > HEAD_RETRY); prompt = firstPrompt(head) }
    const tail = size > HEAD ? parseLines(await slice(Math.max(0, size - TAIL), TAIL), size > TAIL, false) : head
    const last = <T>(pick: (row: Json) => T | null | undefined): T | null => {
      for (const rows of [tail, head]) for (let i = rows.length - 1; i >= 0; i--) { const found = pick(rows[i]!); if (found) return found }
      return null
    }
    const conversation = head.some((row) => row.type === 'user' || row.type === 'assistant') || tail.some((row) => row.type === 'user' || row.type === 'assistant')
    const custom = last<string>((row) => row.type === 'custom-title' && row.customTitle)
    const named = custom ?? last<string>((row) => row.type === 'ai-title' && row.aiTitle)
    if (!conversation || (!prompt && !named)) return null
    // Resume only finds a session from the folder its file is filed under, so prefer a cwd that maps to it.
    const folder = basename(join(path, '..'))
    const folders = [...tail, ...head].flatMap((row) => [row.cwd, row.relocatedCwd]).filter((cwd): cwd is string => typeof cwd === 'string')
    const cwd = folders.find((one) => projectFolder(one) === folder) ?? folders[0]
    if (!cwd) return null
    return {
      id: basename(path, '.jsonl'), path, size, mtimeMs, cwd,
      title: named ?? firstWords(prompt!), custom, first: prompt ? firstWords(prompt) : null,
      updatedAt: last((row) => Date.parse(row.timestamp)) ?? mtimeMs,
      scheduledTask: scheduledTaskOf(head),
      projectThread: [...head, ...tail].some((row) => row.type === 'user' && row.projectsSession === true),
      model: last<string>((row) => row.type === 'assistant' && row.message?.model !== '<synthetic>' && row.message?.model),
      permissionMode: last<string>((row) => row.type === 'user' && row.permissionMode)
    }
  } finally { await file.close() }
}

/** Only a session that begins with a scheduled run is one; a later message that quotes the marker is not. */
function scheduledTaskOf(rows: Json[]): string | null {
  const first = rows.find((row) => row.type === 'user' && isObject(row.message) && row.isSidechain !== true && row.isMeta !== true)
  const content: unknown = first?.message.content
  const text = typeof content === 'string' ? content : Array.isArray(content) ? content.find((block) => isObject(block) && block.type === 'text')?.text : null
  return typeof text === 'string' ? /^\s*<scheduled-task name="([^"]+)"/.exec(text)?.[1] ?? null : null
}

function firstPrompt(rows: Json[]): string | null {
  for (const row of rows) {
    if (row.type !== 'user' || !isObject(row.message) || row.isSidechain === true) continue
    const what = readUser(row.message.content, { meta: row.isMeta === true, summary: row.isCompactSummary === true, notRun: row.noCommandRan === true, origin: isObject(row.origin) ? row.origin : null })
    if (what.kind === 'prompt' && what.text.trim()) return what.text
  }
  return null
}

/** Lists every transcript, re-reading only those whose size or time changed. */
export class SessionIndex {
  private readonly cache = new Map<string, IndexEntry | { path: string; size: number; mtimeMs: number; id: null }>()
  private byId = new Map<string, IndexEntry>()
  private watcher: FSWatcher | null = null
  private readonly dirty = new Set<string>()
  private timer: NodeJS.Timeout | null = null

  constructor(private readonly projects: string, private readonly cacheFile: string) {
    try {
      const saved: unknown = JSON.parse(readFileSync(cacheFile, 'utf8'))
      if (isObject(saved) && saved.version === VERSION && Array.isArray(saved.entries)) for (const entry of saved.entries) this.cache.set(entry.path, entry)
    } catch { /* first run, or an unreadable cache: read everything again */ }
  }

  get(id: string): IndexEntry | undefined { return this.byId.get(id) }
  all(): IndexEntry[] { return [...this.byId.values()] }

  private async refresh(path: string): Promise<void> {
    try {
      const info = await stat(path)
      const known = this.cache.get(path)
      if (known && known.size === info.size && known.mtimeMs === info.mtimeMs) return
      this.cache.set(path, (await indexFile(path, info.size, info.mtimeMs)) ?? { path, size: info.size, mtimeMs: info.mtimeMs, id: null })
    } catch { this.cache.delete(path) }
  }

  private rebuild(): void {
    const next = new Map<string, IndexEntry>()
    for (const entry of this.cache.values()) if (entry.id && (next.get(entry.id)?.updatedAt ?? 0) < entry.updatedAt) next.set(entry.id, entry)
    this.byId = next
  }

  async scan(): Promise<void> {
    const folders = await readdir(this.projects, { withFileTypes: true }).catch(() => [])
    const paths = (await Promise.all(folders.filter((entry) => entry.isDirectory()).map(async (entry) =>
      (await readdir(join(this.projects, entry.name)).catch(() => [])).filter(isTranscript).map((name) => join(this.projects, entry.name, name))))).flat()
    const present = new Set(paths)
    for (const path of this.cache.keys()) if (!present.has(path)) this.cache.delete(path)
    await this.refreshAll(paths)
    this.rebuild()
    this.save()
  }

  private async refreshAll(paths: string[]): Promise<void> {
    let next = 0
    await Promise.all(Array.from({ length: Math.min(PARALLEL, paths.length) }, async () => { while (next < paths.length) await this.refresh(paths[next++]!) }))
  }

  async update(id: string, cwd: string): Promise<void> { await this.refresh(join(this.projects, projectFolder(cwd), `${id}.jsonl`)); this.rebuild() }

  watch(changed: (ids: string[]) => void): void {
    try {
      this.watcher = watch(this.projects, { recursive: true }, (_event, name) => {
        if (!name || name.split('/').length !== 2 || !isTranscript(basename(name))) return
        this.dirty.add(join(this.projects, name))
        this.timer ??= setTimeout(async () => {
          this.timer = null
          const paths = [...this.dirty]
          this.dirty.clear()
          await this.refreshAll(paths)
          this.rebuild()
          changed(paths.map((path) => basename(path, '.jsonl')))
        }, 400)
      })
      this.watcher.on('error', () => undefined)
    } catch { /* the folder does not exist until Claude Code has been used */ }
  }

  save(): void { try { writeFileAtomic(this.cacheFile, JSON.stringify({ version: VERSION, entries: [...this.cache.values()] })) } catch { /* only a cache */ } }
  close(): void { this.watcher?.close(); if (this.timer) clearTimeout(this.timer) }
}

const isTranscript = (name: string): boolean => name.endsWith('.jsonl') && UUID.test(name.slice(0, -6))
