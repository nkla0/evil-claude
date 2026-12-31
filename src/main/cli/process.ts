import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { AppError, isObject, redact, settles, type Json } from '../util'

/** Splits a byte stream into JSON lines without re-scanning long lines on every chunk. */
export class LineSplitter {
  private parts: Buffer[] = []
  constructor(private readonly onLine: (line: string) => void) {}
  push(chunk: Buffer): void {
    let start = 0
    for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, start)) {
      this.parts.push(chunk.subarray(start, end))
      const line = Buffer.concat(this.parts).toString('utf8')
      this.parts = []
      start = end + 1
      if (line.trim()) this.onLine(line)
    }
    if (start < chunk.length) this.parts.push(Buffer.from(chunk.subarray(start)))
  }
}

export interface LaunchOptions {
  sessionId: string
  resume: boolean
  model: string
  permissionMode: string
  effort: string | null
  allowAccountSwitch: boolean
  extra?: string[]
}

export function launchArgs(options: LaunchOptions): string[] {
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--include-partial-messages', '--replay-user-messages', '--permission-prompt-tool', 'stdio', '--forward-subagent-text',
    '--thinking-display', 'summarized', '--permission-mode', options.permissionMode]
  if (options.model && options.model !== 'default') args.push('--model', options.model)
  if (options.effort) args.push('--effort', options.effort)
  if (options.permissionMode === 'bypassPermissions') args.push('--allow-dangerously-skip-permissions')
  if (options.resume && options.allowAccountSwitch) args.push('--allow-account-switch')
  if (options.extra) args.push(...options.extra)
  args.push(options.resume ? '--resume' : '--session-id', options.sessionId)
  return args
}

export class ControlError extends Error {
  constructor(message: string, readonly errorCode: string | null) { super(message) }
}

export interface ProcessHandlers {
  message(message: Json): void
  permission(requestId: string, request: Json): void
  cancelled(requestId: string): void
  /** A message to the app's own tools. */
  tool?(message: Json): Promise<Json>
  /** `expected` is true when this app asked it to stop. */
  exit(info: { code: number | null; signal: string | null; expected: boolean; stderr: string }): void
}

interface Waiting { resolve(value: Json): void; reject(error: Error): void; timer: NodeJS.Timeout }

/** One long-lived `claude -p` process speaking stream-json on stdin and stdout. */
export class ClaudeProcess {
  private readonly child: ChildProcessWithoutNullStreams
  private readonly waiting = new Map<string, Waiting>()
  private stderr = ''
  private stopping = false
  private turnDone: (() => void)[] = []
  readonly started: Promise<void>
  readonly exited: Promise<void>
  alive = true

  constructor(command: string, args: string[], options: { cwd: string; env: Record<string, string> }, private readonly handlers: ProcessHandlers) {
    this.child = spawn(command, args, { cwd: options.cwd, env: options.env, stdio: ['pipe', 'pipe', 'pipe'] })
    const token = options.env.CLAUDE_CODE_OAUTH_TOKEN
    this.started = new Promise((resolve, reject) => {
      this.child.once('spawn', resolve)
      this.child.once('error', () => reject(new AppError('failed', 'Claude Code could not be started.')))
    })
    this.started.catch(() => undefined)
    let finish = (): void => undefined
    this.exited = new Promise((resolve) => { finish = resolve })
    const splitter = new LineSplitter((line) => this.receive(line))
    this.child.stdout.on('data', (chunk: Buffer) => splitter.push(chunk))
    this.child.stderr.on('data', (chunk: Buffer) => { this.stderr = (this.stderr + chunk.toString('utf8')).slice(-4000) })
    this.child.stdin.on('error', () => undefined)
    const done = (code: number | null, signal: string | null): void => {
      if (!this.alive) return
      this.alive = false
      for (const { reject, timer } of this.waiting.values()) { clearTimeout(timer); reject(new Error('Claude Code stopped.')) }
      this.waiting.clear()
      this.turnEnded()
      finish()
      handlers.exit({ code, signal, expected: this.stopping, stderr: redact(this.stderr, token).trim() })
    }
    this.child.on('close', done)
    this.child.on('error', () => { if (this.child.pid === undefined) done(null, null) })
  }

  get pid(): number | undefined { return this.child.pid }

  private receive(line: string): void {
    let message: unknown
    try { message = JSON.parse(line) } catch { return }
    if (!isObject(message)) return
    if (message.type === 'control_response') {
      const response = isObject(message.response) ? message.response : {}
      const waiting = this.waiting.get(response.request_id)
      if (!waiting) return
      this.waiting.delete(response.request_id)
      clearTimeout(waiting.timer)
      if (response.subtype === 'success') waiting.resolve(isObject(response.response) ? response.response : {})
      else waiting.reject(new ControlError(String(response.error ?? 'Request failed'), response.error_code ?? null))
    } else if (message.type === 'control_request') {
      const request = isObject(message.request) ? message.request : {}
      if (request.subtype === 'can_use_tool') this.handlers.permission(String(message.request_id), request)
      else if (request.subtype === 'mcp_message' && request.server_name === 'app' && isObject(request.message) && this.handlers.tool) {
        void this.handlers.tool(request.message).then((answer) => this.respond(message.request_id, { mcp_response: answer })).catch(() => undefined)
      } else if (request.subtype === 'elicitation') this.respond(message.request_id, { action: 'cancel' })
      else this.write({ type: 'control_response', response: { subtype: 'error', request_id: message.request_id, error: 'Not supported by this app', error_code: 'unsupported_request' } })
    } else if (message.type === 'control_cancel_request') {
      this.handlers.cancelled(String(message.request_id))
    } else {
      this.handlers.message(message)
      if (message.type === 'result') this.turnEnded()
    }
  }

  private turnEnded(): void { for (const done of this.turnDone.splice(0)) done() }

  private write(message: Json): void {
    if (!this.alive || !this.child.stdin.writable) throw new AppError('failed', 'Claude Code is not running.')
    this.child.stdin.write(`${JSON.stringify(message)}\n`)
  }

  control(request: Json, timeoutMs = 30_000): Promise<Json> {
    const requestId = randomUUID()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiting.delete(requestId); reject(new Error('Claude Code did not answer in time.')) }, timeoutMs)
      this.waiting.set(requestId, { resolve, reject, timer })
      try { this.write({ type: 'control_request', request_id: requestId, request }) } catch (error) {
        clearTimeout(timer); this.waiting.delete(requestId); reject(error as Error)
      }
    })
  }

  respond(requestId: string, response: Json): void {
    this.write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } })
  }

  sendUser(uuid: string, content: string | Json[]): void {
    this.write({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, uuid })
  }

  /** Interrupt, wait for `result`, close stdin, wait 3 s, SIGTERM, then SIGKILL. */
  async stop(turnActive: boolean): Promise<void> {
    if (!this.alive) return
    this.stopping = true
    if (turnActive) {
      const result = new Promise<void>((resolve) => { this.turnDone.push(resolve) })
      this.control({ subtype: 'interrupt', cancel_queued: true }, 4000).catch(() => undefined)
      await settles(result, 5000)
    }
    this.child.stdin.end()
    if (await settles(this.exited, 3000)) return
    this.child.kill('SIGTERM')
    if (await settles(this.exited, 2000)) return
    this.child.kill('SIGKILL')
    await settles(this.exited, 2000)
  }
}
