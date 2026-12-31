import { spawn, type ChildProcess } from 'node:child_process'
import { AppError } from './util'

const MAX_OUTPUT = 100_000
const LIMIT_MS = 10 * 60_000

/** Commands started with the Run button, each in its own process group so that stopping one stops what it started. */
export class Runner {
  private readonly running = new Map<string, ChildProcess>()
  constructor(private readonly report: (runId: string, output: string, code: number | null) => void) {}

  start(runId: string, command: string, cwd: string, env: Record<string, string>): void {
    if (this.running.has(runId)) throw new AppError('busy', 'That command is already running.')
    const child = spawn('/bin/zsh', ['-c', command], { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    this.running.set(runId, child)
    let output = ''
    let timer: NodeJS.Timeout | null = null
    const add = (chunk: Buffer): void => {
      output = (output + chunk.toString('utf8')).slice(-MAX_OUTPUT)
      timer ??= setTimeout(() => { timer = null; this.report(runId, output, null) }, 100)
    }
    child.stdout.on('data', add)
    child.stderr.on('data', add)
    const limit = setTimeout(() => this.stop(runId), LIMIT_MS)
    const end = (code: number): void => {
      if (this.running.get(runId) !== child) return
      this.running.delete(runId)
      clearTimeout(limit)
      if (timer) clearTimeout(timer)
      this.report(runId, output, code)
    }
    child.on('error', (error) => { output += error.message; end(1) })
    child.on('close', (code) => end(code ?? 130))
  }

  stop(runId: string): void {
    const child = this.running.get(runId)
    if (child?.pid) try { process.kill(-child.pid, 'SIGTERM') } catch { /* already gone */ }
  }
  close(): void { for (const id of this.running.keys()) this.stop(id) }
}
