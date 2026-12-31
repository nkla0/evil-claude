import { chmodSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type { IPty } from 'node-pty'
import { AppError, settles } from './util'

// Not named "require": the build adds its own.
const load = createRequire(import.meta.url)

/** Same fix as scripts/fix-node-pty.mjs, for a packaged app or an install that skipped postinstall. */
function ensureHelper(): void {
  try {
    const root = dirname(dirname(load.resolve('node-pty'))).replace(/app\.asar(?!\.unpacked)/, 'app.asar.unpacked')
    const helper = join(root, 'prebuilds', `darwin-${process.arch}`, 'spawn-helper')
    if (existsSync(helper)) chmodSync(helper, 0o755)
  } catch { /* read-only install: spawning will report the real problem */ }
}

export class Terminal {
  private readonly pty: IPty
  readonly exited: Promise<number>
  alive = true
  constructor(command: string, args: string[], options: { cwd: string; env: Record<string, string>; cols?: number; rows?: number }, onData: (data: string) => void) {
    ensureHelper()
    const { spawn } = load('node-pty') as typeof import('node-pty')
    try {
      this.pty = spawn(command, args, { name: 'xterm-256color', cols: options.cols ?? 100, rows: options.rows ?? 30, cwd: options.cwd, env: { ...options.env, COLORTERM: 'truecolor' } })
    } catch { throw new AppError('failed', 'The terminal could not be started.') }
    this.pty.onData(onData)
    this.exited = new Promise((resolve) => this.pty.onExit(({ exitCode }) => { this.alive = false; resolve(exitCode) }))
  }
  get pid(): number { return this.pty.pid }
  write(data: string): void { if (this.alive) this.pty.write(data) }
  resize(cols: number, rows: number): void { if (this.alive) try { this.pty.resize(cols, rows) } catch { /* exited in between */ } }
  /** Closing the terminal ends the CLI and its commands. Returns only when it is gone. */
  async stop(): Promise<void> {
    for (const [signal, wait] of [['SIGHUP', 3000], ['SIGTERM', 2000], ['SIGKILL', 2000]] as const) {
      if (!this.alive) return
      try { this.pty.kill(signal) } catch { /* already gone */ }
      if (await settles(this.exited, wait)) return
    }
  }
}
