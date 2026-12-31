import { readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, sep } from 'node:path'
import type { ScheduledTask } from '@shared/types'
import { MODES } from '../requests'
import { isObject, writeFileAtomic } from '../util'

export interface DesktopRun { at: number; error: string | null; unread: boolean }
export interface DesktopChat { archived: boolean; archivedAt: number; starred: boolean; title: string | null; titleAt: number; renamed: boolean; parent: string | null }
interface Entry extends Omit<DesktopChat, 'parent'> { mtimeMs: number; ids: string[]; localId: string | null; parentLocalId: string | null; run: DesktopRun | null }

/** What the Claude desktop app knows about its chats that the transcripts do not say. It writes there only when the user renames, pins, archives or deletes a chat here. */
export class DesktopApp {
  private readonly files = new Map<string, Entry>()
  private chats = new Map<string, DesktopChat>()
  private runs = new Map<string, DesktopRun>()
  private state = ''
  private busy = false

  constructor(private readonly folder: string, private readonly claudeDir: string) {}

  chat(id: string): DesktopChat | undefined { return this.chats.get(id) }

  private recordsOf(id: string): string[] { return [...this.files].filter(([, one]) => one.ids.includes(id)).map(([path]) => path) }

  /** Changes fields of the app's own record of a chat, keeping everything else in it. */
  async update(id: string, patch: Record<string, unknown>): Promise<void> {
    for (const path of this.recordsOf(id)) {
      const saved: unknown = await readFile(path, 'utf8').then(JSON.parse).catch(() => null)
      if (isObject(saved)) writeFileAtomic(path, JSON.stringify({ ...saved, ...patch }))
      this.files.delete(path)
    }
    await this.refresh()
  }

  /** The way the app deletes: the record goes, and a marker says it was on purpose. */
  async remove(id: string): Promise<void> {
    for (const path of this.recordsOf(id)) {
      const name = /^local_(.+)\.json$/.exec(basename(path))?.[1]
      if (name) await writeFile(join(dirname(path), `deleted_${name}`), String(Date.now())).catch(() => undefined)
      await unlink(path).catch(() => undefined)
      this.files.delete(path)
    }
    await this.refresh()
  }
  /** When a scheduled run started, how it failed, and whether it was opened. */
  run(id: string): DesktopRun | undefined { return this.runs.get(id) }

  private async paths(match: RegExp): Promise<string[]> {
    const inside = async (folder: string): Promise<string[]> => (await readdir(folder).catch(() => [])).map((name) => join(folder, name))
    const deeper = async (folders: string[]): Promise<string[]> => (await Promise.all(folders.map(inside))).flat()
    return (await deeper(await deeper(await inside(this.folder)))).filter((path) => match.test(path))
  }

  /** Reads what changed since the last time, and answers whether anything the list shows did. */
  async refresh(): Promise<boolean> {
    if (this.busy) return false
    this.busy = true
    try {
      const paths = await this.paths(/\/local_[^/]+\.json$/)
      const present = new Set(paths)
      for (const path of this.files.keys()) if (!present.has(path)) this.files.delete(path)
      for (const path of paths) {
        try {
          const { mtimeMs } = await stat(path)
          if (this.files.get(path)?.mtimeMs === mtimeMs) continue
          const saved: unknown = JSON.parse(await readFile(path, 'utf8'))
          this.files.set(path, { mtimeMs, ...read(saved) })
        } catch { /* being written just now: the next look has it */ }
      }
      const entries = [...this.files.values()]
      // A side chat names its parent by the app's own id; the list goes by transcript id.
      const transcripts = new Map(entries.flatMap(({ localId, ids }): [string, string][] => (localId && ids[0] ? [[localId, ids[0]]] : [])))
      this.chats = new Map(entries.flatMap(({ ids, archived, archivedAt, starred, title, titleAt, renamed, parentLocalId }) => {
        const parent = (parentLocalId && transcripts.get(parentLocalId)) || null
        return ids.map((id): [string, DesktopChat] => [id, { archived, archivedAt, starred, title, titleAt, renamed, parent }])
      }))
      this.runs = new Map(entries.flatMap(({ ids, run }) => (run ? ids.map((id): [string, DesktopRun] => [id, run]) : [])))
      const before = this.state
      const sorted = <T>(map: Map<string, T>): [string, T][] => [...map].sort(([a], [b]) => a.localeCompare(b))
      this.state = JSON.stringify([sorted(this.chats), sorted(this.runs)])
      return this.state !== before
    } finally { this.busy = false }
  }

  async tasks(): Promise<ScheduledTask[]> {
    const found = await Promise.all((await this.paths(/\/scheduled-tasks\.json$/)).map(async (path) => {
      const saved: unknown = await readFile(path, 'utf8').then(JSON.parse).catch(() => null)
      return isObject(saved) && Array.isArray(saved.scheduledTasks) ? saved.scheduledTasks.filter(isObject) : []
    }))
    return Promise.all(found.flat().filter((task) => typeof task.id === 'string').map(async (task) => {
      const file = String(task.filePath ?? '')
      const text = file.startsWith(join(this.claudeDir, 'scheduled-tasks') + sep) && !file.includes('..') ? await readFile(file, 'utf8').catch(() => '') : ''
      const [, head, body] = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text) ?? [null, '', text]
      const [ran, due] = [Date.parse(String(task.lastRunAt)), Date.parse(String(task.lastScheduledFor))]
      return {
        id: String(task.id), name: String(task.displayName || task.id), description: /^description:\s*(.*)$/m.exec(head ?? '')?.[1]?.replace(/^(["'])(.*)\1$/, '$2') ?? '', instructions: (body ?? '').trim(),
        cron: typeof task.cronExpression === 'string' ? task.cronExpression : null, enabled: task.enabled !== false, cwd: String(task.cwd ?? ''),
        permissionMode: MODES.find((mode) => mode === task.permissionMode) ?? 'default',
        allowed: Array.isArray(task.approvedPermissions) ? task.approvedPermissions.filter(isObject).map((one) => (one.ruleContent ? `${one.toolName}(${one.ruleContent})` : String(one.toolName))) : [],
        // Runs start a few minutes after their time. A longer wait was the computer being asleep.
        lateMs: ran - due > 0 && ran - due < 15 * 60_000 ? ran - due : 0
      }
    }))
  }
}

function read(saved: unknown): Omit<Entry, 'mtimeMs'> {
  if (!isObject(saved)) return { ids: [], localId: null, parentLocalId: null, archived: false, archivedAt: 0, starred: false, title: null, titleAt: 0, renamed: false, run: null }
  const time = (value: unknown): number => (typeof value === 'number' ? value : 0)
  const error = typeof saved.error === 'string' && saved.error ? saved.error.replace(/^API Error: /, '') : null
  const from = isObject(saved.spawnedFrom) && saved.spawnedFrom.sideSession === true && saved.lineageDetached !== true ? saved.spawnedFrom.sessionId : null
  return {
    localId: typeof saved.sessionId === 'string' ? saved.sessionId : null, parentLocalId: typeof from === 'string' ? from : null,
    ids: [saved.cliSessionId, ...(Array.isArray(saved.priorCliSessionIds) ? saved.priorCliSessionIds : [])].filter((id): id is string => typeof id === 'string'),
    archived: saved.isArchived === true, archivedAt: time(saved.archiveSetAtMs), starred: saved.isStarred === true,
    title: typeof saved.title === 'string' && saved.title ? saved.title : null, titleAt: time(saved.titleSetAtMs), renamed: saved.titleSource === 'user',
    run: saved.scheduledTaskId ? { at: time(saved.createdAt), error, unread: !error && time(saved.lastFocusedAt) < time(saved.lastActivityAt) } : null
  }
}
