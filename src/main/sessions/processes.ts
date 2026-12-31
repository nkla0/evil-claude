import { execFile } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isObject, sleep, writeFileAtomic } from '../util'

export interface ProcessInfo { pid: number; startedAt: string; command: string }

/** Start times are asked for in UTC because that is how Claude Code writes them in ~/.claude/sessions. */
export function processInfo(pids: number[]): Promise<Map<number, ProcessInfo>> {
  if (!pids.length) return Promise.resolve(new Map())
  return new Promise((resolve) => execFile('/bin/ps', ['-ww', '-o', 'pid=,lstart=,command=', '-p', pids.join(',')],
    { env: { TZ: 'UTC', LC_ALL: 'C' }, maxBuffer: 16 * 1024 * 1024 }, (_error, stdout) => {
      const found = new Map<number, ProcessInfo>()
      for (const line of String(stdout).split('\n')) {
        const match = /^\s*(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]{8}\s+\d{4})\s+(.*)$/.exec(line)
        if (match) found.set(Number(match[1]), { pid: Number(match[1]), startedAt: match[2]!.replace(/\s+/g, ' '), command: match[3]! })
      }
      resolve(found)
    }))
}

export interface OpenElsewhere { pid: number; status: string | null }

/** Sessions held by a live claude process. The `.key` files in the same folder hold secrets and are never opened. */
export async function openSessions(folder: string): Promise<Map<string, OpenElsewhere[]>> {
  const names = (await readdir(folder).catch(() => [])).filter((name) => /^\d+\.json$/.test(name))
  const records = (await Promise.all(names.map(async (name) => {
    try {
      const data: unknown = JSON.parse(await readFile(join(folder, name), 'utf8'))
      return isObject(data) && typeof data.sessionId === 'string' && Number.isInteger(data.pid)
        ? { pid: data.pid as number, sessionId: data.sessionId, start: String(data.procStart ?? '').replace(/\s+/g, ' '), status: typeof data.status === 'string' ? data.status : null } : null
    } catch { return null }
  }))).filter((record) => record !== null)
  const live = await processInfo(records.map((record) => record.pid))
  const out = new Map<string, OpenElsewhere[]>()
  for (const { pid, sessionId, start, status } of records) {
    const found = live.get(pid)
    // A different start time means the pid was reused by something else.
    if (!found || (start && !sameMoment(found.startedAt, start))) continue
    out.set(sessionId, [...(out.get(sessionId) ?? []), { pid, status }])
  }
  return out
}

const sameMoment = (a: string, b: string): boolean => {
  const [x, y] = [Date.parse(`${a} UTC`), Date.parse(`${b} UTC`)]
  return Number.isNaN(x) || Number.isNaN(y) ? a === b : Math.abs(x - y) <= 2000
}

export interface ProcessRecord extends ProcessInfo { sessionId: string }

export const isSameProcess = (record: ProcessRecord, live: ProcessInfo | undefined): boolean =>
  live !== undefined && live.pid === record.pid && live.startedAt === record.startedAt && live.command === record.command

/** Remembers on disk which processes this app started, so leftovers of a crash can be stopped at the next launch. */
export class ProcessRegistry {
  private readonly records = new Map<number, ProcessRecord>()
  constructor(private readonly file: string) {}

  private save(): void { try { writeFileAtomic(this.file, JSON.stringify([...this.records.values()], null, 1)) } catch { /* retried on the next change */ } }

  async add(pid: number, sessionId: string): Promise<void> {
    const read = async () => (await processInfo([pid])).get(pid)
    let info = await read()
    // A terminal starts as node-pty's helper and only then becomes claude; the helper's command would never match later.
    for (let i = 0; i < 40 && info?.command.includes('spawn-helper'); i++) { await sleep(50); info = await read() }
    if (info) { this.records.set(pid, { ...info, sessionId }); this.save() }
  }
  remove(pid: number): void { if (this.records.delete(pid)) this.save() }
  owns(pid: number): boolean { return this.records.has(pid) }

  /** Stops a recorded process only while pid, start time and command all still match. Checked again before each signal. */
  async stopLeftovers(): Promise<number> {
    let saved: ProcessRecord[] = []
    try {
      const data: unknown = JSON.parse(readFileSync(this.file, 'utf8'))
      if (Array.isArray(data)) saved = data.filter((one) => isObject(one) && Number.isInteger(one.pid) && one.pid > 1 && typeof one.startedAt === 'string' && typeof one.command === 'string') as ProcessRecord[]
    } catch { return 0 }
    const stopped = await Promise.all(saved.map(async (record) => {
      const matches = async (): Promise<boolean> => isSameProcess(record, (await processInfo([record.pid])).get(record.pid))
      if (!(await matches())) return false
      for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
        if (!(await matches())) break
        try { process.kill(record.pid, signal) } catch { break }
        for (let i = 0; i < 15 && (await matches()); i++) await sleep(200)
      }
      return true
    }))
    this.save()
    return stopped.filter(Boolean).length
  }
}
