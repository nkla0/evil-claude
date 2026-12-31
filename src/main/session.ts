import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, readFile, rename, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { AppEvent, Attachment, CommandInfo, ContextUsage, Effort, ModelInfo, PermissionMode, QueuedPrompt, RequestReply, SessionConfig, SessionStatus, TrimReport } from '@shared/types'
import type { Accounts } from './accounts'
import { LOGIN } from './accounts'
import { ClaudeProcess, ControlError, launchArgs } from './cli/process'
import { readCommands } from './cli/commands'
import { answerTool, toolArgs } from './cli/tools'
import { Terminal } from './pty'
import { Ask, MODES } from './requests'
import { firstWords, projectFolder } from './sessions/index'
import { openSessions, type ProcessRegistry } from './sessions/processes'
import type { SessionMeta } from './store'
import { ItemBatcher } from './transcript/batcher'
import { fileLine, IMAGE_TYPES } from './transcript/content'
import { Normalizer } from './transcript/normalizer'
import { agentSpend, fileStamp, heldImage, storedImage, TranscriptReader, limitItems, type Page } from './transcript/reader'
import { trimTranscript } from './transcript/trim'
import { AppError, isObject, Mutex, settles, UUID, type Json } from './util'

export const EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']
const MAX_IMAGE = 5 * 1024 * 1024
const PTY_HISTORY = 200_000
/** Work that lives inside the CLI process and would end with it: timers, watches and loops. */
const KEEPS_RUNNING = new Set(['CronCreate', 'Monitor', 'ScheduleWakeup'])
const SUMMARY_PROMPT = `Write a handoff summary of this conversation, so it can go on in a fresh chat that has none of this history. Reply with the summary only and use no tools. Cover:
- what I asked for, with any decisions, preferences and limits I gave
- what is done, and how it was checked
- where things are: files, commands, names and links that matter
- what is unfinished or known to be broken
- the next step`

/** What a session needs from the rest of the app. */
export interface SessionHost {
  autoContinue(): boolean
  claudeDir: string
  accounts: Accounts
  registry: ProcessRegistry
  command(): string
  env(token: string | null): Record<string, string>
  emit(event: AppEvent): void
  /** The summary, or anything saved with it, changed. */
  changed(session: Session): void
  learned(info: { models?: ModelInfo[]; commands?: CommandInfo[] }): void
  isViewed(id: string): boolean
  sendFiles(): boolean
  chatTool(from: Session, name: string, input: Json): Promise<string>
  backups: string
  notify(kind: 'done' | 'input' | 'failed', session: Session, detail: string): void
}

export class Session {
  config: SessionConfig
  status: SessionStatus = 'idle'
  mode: 'ui' | 'cli' = 'ui'
  context: ContextUsage | null = null
  commands: CommandInfo[] | null = null
  remoteUrl: string | null = null
  lastUsed = Date.now()
  private readonly asks = new Map<string, Ask>()
  private readonly batcher: ItemBatcher
  private readonly lock = new Mutex()
  private normalizer: Normalizer
  private reader: TranscriptReader | null = null
  private page: { stamp: string | null; hasMoreBefore: boolean } | null = null
  private process: ClaudeProcess | null = null
  private launched: { accountId: string; bypass: boolean; effort: string | null } | null = null
  private terminal: Terminal | null = null
  private turnActive = false
  private starting = false
  private stopRequested = false
  /** Set after an interrupt, an error or a relaunch: queued prompts wait until the user sends something. */
  private paused: boolean
  private background = 0
  private keepsRunning = false
  private closing = false
  private turnEnd: ((ok: boolean) => void) | null = null
  /** What the CLI said about a refused request: when the limit resets. */
  private rejected: { resetsAt: number; weekly: boolean } | null = null
  private limited = false
  private contextTimer: NodeJS.Timeout | null = null
  private lastUsageQuery = 0
  private readonly liveAgents = new Set<string>()
  /** Prompts handed to the running turn, by id, until the CLI says it has read them. */
  private readonly handed = new Map<string, string | Json[]>()
  /** Ids already sent, so a late queue update from the page cannot send one twice. */
  private readonly sent = new Set<string>()

  constructor(readonly id: string, config: SessionConfig, readonly meta: SessionMeta, private readonly host: SessionHost) {
    this.config = config
    this.paused = !!meta.queue?.length
    if (meta.queue) meta.queue = meta.queue.map(({ sending: _, ...prompt }) => prompt)
    this.batcher = new ItemBatcher(id, (event) => host.emit(event))
    this.normalizer = new Normalizer(this.batcher)
  }

  // ---------- state ----------
  get transcript(): string { return join(this.host.claudeDir, 'projects', projectFolder(this.config.cwd), `${this.id}.jsonl`) }
  get queue(): QueuedPrompt[] { return this.meta.queue ?? [] }
  get pending() { return [...this.asks.values()].map((ask) => ask.pending) }
  get busy(): boolean { return this.turnActive || this.starting || this.handed.size > 0 }
  get live(): boolean { return this.process !== null || this.terminal !== null || this.busy }

  private setStatus(status?: SessionStatus): void {
    const next = status ?? (this.asks.size ? 'waiting' : this.busy ? 'running' : 'idle')
    if (next !== this.status) { this.status = next; this.host.changed(this) }
  }
  private setQueue(queue: QueuedPrompt[]): void {
    if (queue.length) this.meta.queue = queue; else delete this.meta.queue
    this.host.emit({ type: 'queue', sessionId: this.id, queue })
    this.host.changed(this)
  }
  private saveConfig(patch: Partial<SessionConfig>): void {
    this.config = { ...this.config, ...patch }
    this.meta.config = this.config
    this.host.emit({ type: 'config', sessionId: this.id, config: this.config })
    this.host.changed(this)
  }
  private pendingChanged(): void {
    this.host.emit({ type: 'pending', sessionId: this.id, pending: this.pending })
    this.setStatus()
  }

  // ---------- transcript ----------
  private async openElsewhere(): Promise<boolean> {
    const holders = (await openSessions(join(this.host.claudeDir, 'sessions'))).get(this.id) ?? []
    return holders.some(({ pid }) => pid !== this.process?.pid && pid !== this.terminal?.pid && !this.host.registry.owns(pid))
  }

  /** Reads the newest page unless what is in memory is already current. */
  private async load(): Promise<void> {
    await this.settled
    const stamp = await fileStamp(this.transcript)
    if (this.page && (this.process || this.terminal || this.page.stamp === stamp)) return
    this.batcher.flush()
    this.normalizer = new Normalizer(null)
    this.reader = new TranscriptReader(this.transcript)
    let page: Page = { items: [], hasMoreBefore: false }
    if (stamp) page = await this.reader.tail(this.normalizer, await this.openElsewhere())
    this.normalizer.attach(this.batcher)
    this.page = { stamp, hasMoreBefore: page.hasMoreBefore }
  }

  open(): Promise<{ items: Page['items']; hasMoreBefore: boolean }> {
    return this.lock.run(async () => {
      this.lastUsed = Date.now()
      await this.load()
      this.batcher.flush() // anything still waiting is in the snapshot; sending it later would repeat text
      return { items: limitItems(this.normalizer.list()), hasMoreBefore: this.page!.hasMoreBefore }
    })
  }
  async before(itemId: string): Promise<Page> {
    await this.lock.run(() => this.load())
    return this.reader!.before(itemId)
  }
  /** Another process wrote to the file. */
  async fileChanged(): Promise<void> {
    await this.settled
    if (!this.page || this.live || this.page.stamp === await fileStamp(this.transcript)) return
    await this.lock.run(async () => {
      if (this.live) return
      await this.load()
      this.host.emit({ type: 'items-reset', sessionId: this.id })
      this.host.emit({ type: 'items', sessionId: this.id, items: limitItems(this.normalizer.list()) })
    })
  }
  /** Frees the parsed transcript of a session nobody is looking at. */
  forget(): void { if (!this.live) { this.page = null; this.reader = null; this.normalizer = new Normalizer(this.batcher) } }

  // ---------- launching ----------
  private async check(): Promise<{ command: string; token: string | null; resume: boolean }> {
    if (await this.openElsewhere()) throw new AppError('open-elsewhere', 'This session is open in another Claude Code window. Close it there first.')
    const resume = await stat(this.transcript).then((info) => info.size > 0, () => false)
    if (resume && !this.meta.switchAgreed && this.config.accountId !== (this.meta.ranAs ?? LOGIN)) throw mismatch()
    const token = this.host.accounts.token(this.config.accountId)
    if (!(await stat(this.config.cwd).then((info) => info.isDirectory(), () => false))) throw new AppError('invalid', `The folder ${this.config.cwd} no longer exists.`)
    return { command: this.host.command(), token, resume }
  }

  private async ensureProcess(): Promise<ClaudeProcess> {
    if (this.process?.alive) return this.process
    const { command, token, resume } = await this.check()
    const { accountId, model, effort, permissionMode, cwd } = this.config
    const files = this.host.sendFiles()
    const args = launchArgs({ sessionId: this.id, resume, model, effort, permissionMode, allowAccountSwitch: this.meta.switchAgreed === true, extra: toolArgs(files) })
    const child: ClaudeProcess = new ClaudeProcess(command, args, { cwd, env: this.host.env(token) }, {
      message: (message) => { if (this.process === child) this.receive(message) },
      permission: (requestId, request) => {
        const ask = new Ask(requestId, request)
        this.asks.set(requestId, ask)
        this.normalizer.setToolWaiting(ask.toolUseId, true)
        this.pendingChanged()
        this.host.notify('input', this, ask.pending.kind === 'question' ? 'Claude has a question for you.' : ask.pending.kind === 'plan' ? 'A plan is ready for you to review.' : `Claude needs permission: ${ask.pending.description || ask.pending.toolName}`)
      },
      tool: (message) => answerTool(message, cwd, { files, chat: (name, input) => this.host.chatTool(this, name, input) }),
      cancelled: (requestId) => { if (this.asks.delete(requestId)) this.pendingChanged() },
      exit: (info) => this.exited(child, info)
    })
    this.process = child
    this.launched = { accountId, bypass: permissionMode === 'bypassPermissions', effort }
    await child.started
    const pid = child.pid!
    await this.host.registry.add(pid, this.id)
    if (!child.alive) this.host.registry.remove(pid)
    this.learn(await child.control({ subtype: 'initialize' }, 60_000).catch(() => { throw new AppError(this.lastFailure?.code ?? 'failed', this.lastFailure?.message ?? 'Claude Code stopped while starting.') }))
    return child
  }
  private lastFailure: AppError | null = null
  /** What this app's own process wrote is already in memory, so its last write is not a reason to read the file again. */
  private settled: Promise<void> = Promise.resolve()
  private keepPage(): void {
    const { page } = this
    if (page) this.settled = fileStamp(this.transcript).then((stamp) => { page.stamp = stamp })
  }

  private learn(init: Json): void {
    const models: ModelInfo[] = (Array.isArray(init.models) ? init.models.filter(isObject) : []).map((model) => ({
      value: String(model.value), displayName: String(model.displayName ?? model.value), description: String(model.description ?? ''),
      efforts: EFFORTS.filter((effort) => Array.isArray(model.supportedEffortLevels) && model.supportedEffortLevels.includes(effort))
    }))
    this.commands = readCommands(init)
    if (isObject(init.account)) this.host.accounts.setPlan(this.launched?.accountId ?? this.config.accountId, init.account.subscriptionType)
    this.host.learned({ models, commands: this.commands })
  }

  private exited(child: ClaudeProcess, info: { code: number | null; expected: boolean; stderr: string }): void {
    if (child.pid) this.host.registry.remove(child.pid)
    if (this.process !== child) return
    this.process = null
    this.launched = null
    this.background = 0
    this.keepsRunning = false
    if (this.remoteUrl) { this.remoteUrl = null; this.host.changed(this) }
    this.keepPage()
    const interrupted = this.turnActive
    if (this.asks.size) { this.asks.clear(); this.host.emit({ type: 'pending', sessionId: this.id, pending: [] }) }
    this.turnActive = false
    this.takeBack([...this.handed.keys()])
    if (interrupted) this.normalizer.closeTurn(true)
    if (interrupted) this.turnOver(false)
    if (info.expected || (!interrupted && !this.starting)) { this.batcher.flush(); this.setStatus(); return }
    this.lastFailure = /started with .* and this run would send|allow-account-switch/i.test(info.stderr) ? mismatch()
      : new AppError('failed', `Claude Code stopped unexpectedly${info.code === null ? '' : ` (code ${info.code})`}.${info.stderr ? ` ${info.stderr.slice(-600)}` : ''}`)
    this.paused = true
    if (interrupted) { this.normalizer.notice(`exit:${randomUUID()}`, 'error', this.lastFailure.message); this.host.notify('failed', this, 'Claude Code stopped unexpectedly.') }
    this.batcher.flush()
    this.setStatus('error')
  }

  private async stopProcess(): Promise<void> {
    const child = this.process
    if (!child) return
    await child.stop(this.turnActive)
    if (child.alive) throw new AppError('failed', 'Claude Code did not stop, so nothing else was started for this session.')
  }

  // ---------- events ----------
  private receive(message: Json): void {
    const { type, subtype } = message
    // Work the CLI starts by itself, for example when a background agent reports back.
    if (!this.turnActive && type === 'stream_event' && message.event?.type === 'message_start' && !message.parent_tool_use_id) { this.turnActive = true; this.setStatus() }
    // A prompt sent from a phone or the web starts a turn here too.
    if (!this.turnActive && this.remoteUrl && type === 'user' && !message.parent_tool_use_id && typeof message.message?.content === 'string' && !message.message.content.startsWith('<')) { this.turnActive = true; this.setStatus() }
    if (type === 'command_lifecycle') { this.lifecycle(String(message.command_uuid), message.state); return }
    this.normalizer.event(message)
    if (type === 'assistant' && Array.isArray(message.message?.content) && message.message.content.some((block: unknown) => isObject(block) && block.type === 'tool_use' && KEEPS_RUNNING.has(block.name))) this.keepsRunning = true
    const limit = type === 'rate_limit_event' ? message.rate_limit_info : message.quotaLimits
    if (isObject(limit) && limit.status === 'rejected' && typeof limit.resetsAt === 'number') this.rejected = { resetsAt: limit.resetsAt * 1000, weekly: String(limit.rateLimitType).startsWith('seven_day') }
    if (type === 'assistant' && message.error === 'rate_limit' && !message.parent_tool_use_id) this.limited = true
    if (type === 'rate_limit_event') this.host.accounts.usageFromEvent(this.launched?.accountId ?? this.config.accountId, message.rate_limit_info)
    else if (type === 'system' && (subtype === 'status' || subtype === 'init') && MODES.includes(message.permissionMode) && message.permissionMode !== this.config.permissionMode) this.saveConfig({ permissionMode: message.permissionMode as PermissionMode })
    else if (type === 'system' && subtype === 'background_tasks_changed') this.background = Array.isArray(message.tasks) ? message.tasks.filter((task) => task?.ambient !== true).length : 0
    else if (type === 'system' && subtype === 'task_started' && message.task_type === 'local_agent') this.liveAgents.add(String(message.task_id))
    else if (type === 'system' && subtype === 'task_notification') void this.countAgents([String(message.task_id)])
    else if (type === 'assistant' && message.error === 'authentication_failed') this.host.accounts.setFailing(this.launched?.accountId ?? this.config.accountId, true)
    else if (type === 'result') this.turnFinished(message)
  }

  private lifecycle(id: string, state: unknown): void {
    const content = this.handed.get(id)
    if (content === undefined) return
    if (state === 'cancelled') { this.takeBack([id]); this.setStatus(); return }
    if (state !== 'started' && state !== 'completed') return
    this.handed.delete(id)
    this.sent.add(id)
    // Read after the turn had already ended: the CLI answers it in a turn of its own.
    if (this.turnActive) this.normalizer.fold(id, content); else { this.normalizer.prompt(id, content); this.turnActive = true }
    this.batcher.flush()
    this.setQueue(this.queue.filter((one) => one.id !== id))
    this.setStatus()
  }
  /** Never read, so they are ordinary queued prompts again. The new id keeps the CLI from taking them for repeats. */
  private takeBack(ids: string[]): void {
    const back = ids.filter((id) => this.handed.delete(id))
    if (!back.length) return
    this.paused = true
    this.setQueue(this.queue.map(({ sending, ...prompt }) => (back.includes(prompt.id) ? { ...prompt, id: randomUUID() } : sending ? { ...prompt, sending } : prompt)))
  }

  private async countAgents(ids: string[]): Promise<void> {
    const { normalizer } = this
    await Promise.all(ids.filter((id) => normalizer.agentIds().includes(id)).map(async (id) => {
      const spend = await agentSpend(this.transcript, id)
      if (spend) normalizer.setAgentSpend(id, spend)
    }))
  }

  private turnFinished(result: Json): void {
    const interrupted = this.stopRequested || String(result.terminal_reason ?? '').startsWith('aborted')
    const failed = !interrupted && (result.is_error === true || result.subtype !== 'success')
    this.turnActive = false
    this.stopRequested = false
    this.lastUsed = Date.now()
    if (this.asks.size) { this.asks.clear(); this.pendingChanged() }
    if (failed) {
      const detail = Array.isArray(result.errors) && result.errors.length ? result.errors.join('\n') : typeof result.result === 'string' ? result.result : ''
      const last = this.normalizer.list().findLast((item) => item.type === 'notice' || item.type === 'text')
      if (detail && last?.type === 'notice' ? last.text !== detail : detail) this.normalizer.notice(`result:${result.uuid}`, 'error', detail)
    } else if (!interrupted) {
      this.host.accounts.setFailing(this.launched?.accountId ?? this.config.accountId, false)
    }
    if (interrupted || failed) this.paused = true
    if (failed && this.limited) this.stoppedAtLimit()
    this.limited = false
    if (!this.host.isViewed(this.id)) this.meta.unread = true
    this.batcher.flush()
    void this.countAgents([...this.liveAgents])
    if (!this.background) this.liveAgents.clear()
    void this.afterTurn()
    this.turnOver(!interrupted && !failed)
    if (this.handed.size) { this.setStatus(); return } // the CLI goes on with those by itself
    const next = this.paused ? undefined : this.queue[0]
    if (!next) {
      this.setStatus(failed ? 'error' : 'idle')
      this.host.changed(this)
      if (failed) this.host.notify('failed', this, 'The turn stopped with an error.')
      else if (!interrupted) this.host.notify('done', this, this.lastReply() || 'Claude is done.')
      return
    }
    this.sendFromQueue(next).catch(() => undefined) // shown in the conversation
  }

  /** A refusal without a reset time, such as a model that needs credits, is left as a plain error. */
  private stoppedAtLimit(): void {
    const usage = this.host.accounts.list().find((one) => one.id === (this.launched?.accountId ?? this.config.accountId))?.usage
    const full = ([[usage?.sevenDay, true], [usage?.fiveHour, false]] as const).find(([window]) => window && window.utilization >= 0.99 && window.resetsAt > Date.now())
    const found = this.rejected && this.rejected.resetsAt > Date.now() ? this.rejected : full ? { resetsAt: full[0]!.resetsAt, weekly: full[1] } : null
    if (found) this.meta.limit = { ...found, auto: this.host.autoContinue() }
  }

  /** Goes on after a usage limit. If that can't be done, the card stays and waits for the user. */
  async resume(): Promise<void> {
    const limit = this.meta.limit
    try { await this.send('Continue where you left off.', []) } catch (error) {
      if (limit) this.meta.limit = { ...limit, auto: false }
      this.host.changed(this)
      throw error
    }
  }

  private turnOver(ok: boolean): void {
    if (!this.closing) delete this.meta.turnOpen
    const { turnEnd } = this
    this.turnEnd = null
    turnEnd?.(ok)
  }
  private lastReply(): string {
    const items = this.normalizer.list().filter((item) => item.parentAgentId === null)
    const reply = items.slice(items.findLastIndex((item) => item.type === 'user') + 1).findLast((item) => item.type === 'text')
    return reply?.type === 'text' ? reply.text.trim() : ''
  }

  /** Read-only questions to the running process; they use no tokens. */
  private async afterTurn(): Promise<void> {
    if (this.contextTimer) clearTimeout(this.contextTimer)
    this.contextTimer = setTimeout(() => { void this.refreshContext().catch(() => undefined) }, 250)
    if (this.launched?.accountId === LOGIN && Date.now() - this.lastUsageQuery > 60_000) {
      this.lastUsageQuery = Date.now()
      const usage = await this.process?.control({ subtype: 'get_usage', skip_behaviors: true }).catch(() => null)
      if (usage) this.host.accounts.usageFromQuery(LOGIN, usage)
    }
  }

  async refreshContext(): Promise<ContextUsage | null> {
    if (!this.process?.alive) return this.context
    const usage = await this.process.control({ subtype: 'get_context_usage' })
    const kinds = ['used', 'deferred', 'free', 'buffer']
    this.context = {
      model: String(usage.model ?? this.config.model), totalTokens: Number(usage.totalTokens) || 0, maxTokens: Number(usage.maxTokens) || 0,
      autoCompactThreshold: usage.isAutoCompactEnabled !== false && typeof usage.autoCompactThreshold === 'number' ? usage.autoCompactThreshold : null,
      categories: (Array.isArray(usage.categories) ? usage.categories.filter(isObject) : []).map((one) => ({
        id: String(one.id ?? one.name), name: String(one.name), tokens: Number(one.tokens) || 0, kind: kinds.includes(one.kind) ? one.kind : one.isDeferred ? 'deferred' : 'used'
      }))
    }
    this.host.emit({ type: 'context', sessionId: this.id, context: this.context })
    return this.context
  }

  // ---------- prompts ----------
  private async content(text: string, attachments: Attachment[]): Promise<string | Json[]> {
    const images: Json[] = []
    const files: string[] = []
    for (const one of attachments) {
      if (!Object.values(IMAGE_TYPES).includes(one.mediaType)) {
        if (!one.path) throw new AppError('invalid', `“${one.name}” has no path, so it cannot be attached.`)
        files.push(fileLine(one.path))
        continue
      }
      const data = one.dataBase64 ?? (one.path ? await readFile(one.path).then((bytes) => bytes.toString('base64'), () => null) : null)
      if (!data) throw new AppError('invalid', `“${one.name}” could not be read.`)
      if (data.length > MAX_IMAGE) throw new AppError('invalid', `“${one.name}” is too large. Images can be about 3.7 MB.`)
      images.push({ type: 'image', source: { type: 'base64', media_type: one.mediaType, data } })
    }
    const body = files.length ? `${text}\n\n${files.join('\n')}`.trimStart() : text
    return images.length ? [...images, ...(body ? [{ type: 'text', text: body }] : [])] : body
  }

  async send(text: string, attachments: Attachment[]): Promise<void> {
    if (!text.trim() && !attachments.length) throw new AppError('invalid', 'Write something first.')
    if (this.mode === 'cli') {
      if (this.terminal?.alive) throw new AppError('busy', 'Leave CLI mode before sending from here.')
      this.mode = 'ui'
    }
    // The CLI has no /remote-control of its own when driven this way.
    const remote = /^\/(?:remote-control|rc)(?:\s+(on|off))?\s*$/.exec(text.trim())
    if (remote && !attachments.length) {
      const url = await this.setRemote(remote[1] !== 'off', this.meta.title ?? 'Evil Claude')
      this.normalizer.notice(`remote:${randomUUID()}`, 'info', url ? `Remote Control is on. Continue this chat at ${url}` : 'Remote Control is off.')
      this.batcher.flush()
      return
    }
    const prompt = { id: randomUUID(), text, attachments }
    if (this.busy) { this.setQueue([...this.queue, prompt]); return }
    this.paused = false
    await this.startTurn(prompt)
  }

  setQueued(queue: QueuedPrompt[]): void {
    if (queue.length && !this.busy) this.paused = true // editing a waiting queue never sends it
    const handed = this.queue.filter((one) => this.handed.has(one.id)) // already with the CLI: these cannot be changed
    this.setQueue([...handed, ...queue.filter((one) => !this.handed.has(one.id) && !this.sent.has(one.id)).map(({ sending: _, ...prompt }) => prompt)])
  }

  async sendQueuedNow(promptId: string): Promise<void> {
    const find = (): QueuedPrompt => {
      const found = this.queue.find((one) => one.id === promptId)
      if (!found) throw new AppError('invalid', 'That prompt is no longer in the queue.')
      return found
    }
    const prompt = find()
    if (this.handed.has(promptId)) return
    if (this.mode === 'cli' && this.terminal?.alive) throw new AppError('busy', 'Leave CLI mode before sending from here.')
    if (this.starting) throw new AppError('busy', 'The session is still starting. Try again in a moment.')
    if (this.busy) {
      const content = await this.content(prompt.text, prompt.attachments)
      if (find() !== prompt || this.handed.has(promptId)) return // edited or sent while the attachments were read
      if (this.busy && !this.starting && !this.stopRequested && this.process?.alive) {
        const id = UUID.test(promptId) ? promptId : randomUUID()
        this.process.sendUser(id, content)
        this.handed.set(id, content)
        this.setQueue(this.queue.map((one) => (one === prompt ? { ...one, id, sending: true } : one)))
        return
      }
      if (this.busy) throw new AppError('busy', 'The turn is stopping. Try again in a moment.')
    }
    this.mode = 'ui'
    this.paused = false
    await this.sendFromQueue(prompt)
  }
  private async sendFromQueue(prompt: QueuedPrompt): Promise<void> {
    this.sent.add(prompt.id)
    this.setQueue(this.queue.filter((one) => one.id !== prompt.id))
    try { await this.startTurn(prompt) } catch (error) {
      this.paused = true
      this.setQueue([{ ...prompt, id: randomUUID() }, ...this.queue])
      throw error
    }
  }

  private async startTurn(queued: QueuedPrompt): Promise<void> {
    delete this.meta.limit
    this.rejected = null
    const prompt = UUID.test(queued.id) ? queued : { ...queued, id: randomUUID() }
    this.starting = true
    this.stopRequested = false
    this.lastFailure = null
    this.setStatus()
    let shown = false
    try {
      await this.lock.run(async () => {
        await this.load()
        const content = await this.content(prompt.text, prompt.attachments)
        if (!this.process?.alive) await this.check()
        this.normalizer.prompt(prompt.id, content)
        shown = true
        this.batcher.flush()
        const child = await this.ensureProcess()
        if (this.stopRequested) throw new AppError('failed', 'Stopped before it was sent.')
        child.sendUser(prompt.id, content)
        this.turnActive = true
        this.meta.turnOpen = true
        this.lastUsed = Date.now()
        this.meta.title ??= firstWords(prompt.text) || firstWords(prompt.attachments[0]?.name ?? '') || undefined
        this.meta.config = this.config
        this.meta.ranAs = this.config.accountId
        delete this.meta.switchAgreed
        this.host.changed(this)
      })
      this.starting = false
      if (this.stopRequested) this.interrupt()
      this.setStatus()
    } catch (error) {
      this.starting = false
      this.paused = true
      const stopped = this.stopRequested
      this.stopRequested = false
      if (shown) {
        if (!stopped) this.normalizer.notice(`start:${prompt.id}`, 'error', error instanceof AppError ? error.message : 'Claude Code could not be started.')
        this.normalizer.closeTurn(stopped)
        this.batcher.flush()
      }
      this.setStatus(shown && !stopped ? 'error' : undefined)
      if (!stopped) throw error
    }
  }

  interrupt(): void {
    this.paused = true
    if (this.starting) { this.stopRequested = true; return }
    const child = this.process
    if (!this.turnActive || !child) return
    this.stopRequested = true
    child.control({ subtype: 'interrupt', cancel_queued: true }, 8000).catch(async () => {
      if (this.process === child && this.turnActive) await this.stopProcess().catch(() => undefined)
    })
  }

  reply(requestId: string, reply: RequestReply): void {
    const ask = this.asks.get(requestId)
    if (!ask || !this.process) throw new AppError('invalid', 'That request is no longer waiting for an answer.')
    if (reply.kind === 'approve-plan' && reply.mode === 'bypassPermissions' && !this.launched?.bypass) throw new AppError('invalid', 'Bypass permissions can only be chosen while the session is idle.')
    const { response, allowed, interrupts } = ask.answer(reply)
    this.process.respond(requestId, response)
    this.asks.delete(requestId)
    if (interrupts) this.paused = true
    if (allowed) this.normalizer.setToolWaiting(ask.toolUseId, false)
    this.pendingChanged()
  }

  // ---------- remote control and names ----------
  async setRemote(on: boolean, name: string): Promise<string | null> {
    if (this.mode === 'cli' && this.terminal?.alive) throw new AppError('busy', 'In CLI mode, type /remote-control in the terminal.')
    if (!on && !this.process?.alive) return null
    return this.lock.run(async () => {
      await this.load()
      const child = await this.ensureProcess()
      const answer = await child.control({ subtype: 'remote_control', enabled: on, ...(on ? { name } : {}) }, 60_000)
        .catch((error: Error) => { throw new AppError('failed', `Remote Control could not be turned ${on ? 'on' : 'off'}. ${error.message}`) })
      this.remoteUrl = on && typeof answer.session_url === 'string' ? answer.session_url : null
      this.lastUsed = Date.now()
      this.host.changed(this)
      return this.remoteUrl
    })
  }
  async rename(title: string): Promise<void> {
    await this.process?.control({ subtype: 'rename_session', title, source: 'host' }).catch(() => undefined)
  }

  // ---------- long chats ----------
  /** Closes a process nobody has used for a while. The next prompt starts one again and goes on from the saved chat. */
  async rest(idleMs: number): Promise<void> {
    const idle = (): boolean => !!this.process?.alive && !this.busy && !this.asks.size && !this.background && !this.keepsRunning && !this.remoteUrl && !this.normalizer.runningAgents().length && Date.now() - this.lastUsed > idleMs
    if (idle()) await this.lock.run(async () => { if (idle()) await this.stopProcess() })
  }

  private async mayRewrite(): Promise<void> {
    if (this.busy) throw new AppError('busy', 'Wait for this turn to finish, or stop it, first.')
    if (this.mode === 'cli' && this.terminal?.alive) throw new AppError('busy', 'Leave CLI mode first.')
    if (this.background || this.normalizer.runningAgents().length) throw new AppError('busy', 'Background work is still running in this chat.')
    if (await this.openElsewhere()) throw new AppError('open-elsewhere', 'This chat is open in another Claude Code window. Close it there first.')
  }
  private reload(): void {
    this.page = null
    this.context = null
    this.host.emit({ type: 'items-reset', sessionId: this.id })
    this.host.changed(this)
  }

  async trim(options: { images: boolean; apply: boolean }): Promise<TrimReport> {
    if (!options.apply) return trimTranscript(this.transcript, { images: options.images, backup: null })
    return this.lock.run(async () => {
      await this.mayRewrite()
      await this.stopProcess()
      const backup = join(this.host.backups, `${this.id}-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`)
      const report = await trimTranscript(this.transcript, { images: options.images, backup })
      if (report.outputs || report.images) {
        const stamp = await fileStamp(this.transcript)
        if (stamp) this.meta.trimmed = { backup, stamp }
        this.reload()
      }
      return report
    })
  }
  async canUndoTrim(): Promise<boolean> {
    const { trimmed } = this.meta
    return !!trimmed && !this.busy && trimmed.stamp === await fileStamp(this.transcript) && await stat(trimmed.backup).then(() => true, () => false)
  }
  undoTrim(): Promise<void> {
    return this.lock.run(async () => {
      await this.mayRewrite()
      await this.stopProcess()
      if (!(await this.canUndoTrim())) throw new AppError('invalid', 'The chat has gone on since it was trimmed, so the old version can’t be put back.')
      const temp = `${this.transcript}.undo-${process.pid}.tmp`
      await copyFile(this.meta.trimmed!.backup, temp, constants.COPYFILE_FICLONE)
      await rename(temp, this.transcript)
      delete this.meta.trimmed
      this.reload()
    })
  }

  async summarize(): Promise<string> {
    await this.mayRewrite()
    if (this.queue.length) throw new AppError('busy', 'Send or remove the queued messages first.')
    if (!(await fileStamp(this.transcript))) throw new AppError('invalid', 'There is nothing in this chat to summarize yet.')
    const over = new Promise<boolean>((resolve) => { this.turnEnd = resolve })
    try { await this.send(SUMMARY_PROMPT, []) } catch (error) { this.turnEnd = null; throw error }
    const text = await over ? this.lastReply() : ''
    if (!text) throw new AppError('failed', 'Claude did not finish the summary, so no new chat was made.')
    return text
  }

  async image(ref: string): Promise<string> {
    const found = heldImage(this.normalizer.list(), ref) ?? await storedImage(this.transcript, ref)
    if (!found) throw new AppError('invalid', 'That image is no longer in the chat.')
    return found
  }

  // ---------- settings ----------
  async setConfig(patch: Partial<Omit<SessionConfig, 'cwd'>>, confirmed: boolean): Promise<SessionConfig> {
    const now = this.config
    const changes = (key: keyof typeof patch): boolean => patch[key] !== undefined && patch[key] !== now[key]
    const child = this.process?.alive ? this.process : null
    const restart = changes('accountId') || changes('effort') || (changes('permissionMode') && patch.permissionMode === 'bypassPermissions' && !this.launched?.bypass)
    if ((this.mode === 'cli' && this.terminal?.alive) || this.starting) throw new AppError('busy', this.starting ? 'The session is still starting.' : 'Leave CLI mode before changing this.')
    if (restart && child && (this.turnActive || this.background)) throw new AppError('busy', this.turnActive ? 'Wait for this turn to finish, or stop it, before changing this.' : 'Background work is still running in this session. Changing this would stop it.')
    if (changes('accountId')) {
      if (!this.host.accounts.has(patch.accountId!)) throw new AppError('account-not-ready', 'That account is not in this app.')
      const used = await stat(this.transcript).then(() => this.meta.ranAs ?? LOGIN, () => null)
      if (used !== null && used !== patch.accountId) { if (!confirmed) throw mismatch(); this.meta.switchAgreed = true } else delete this.meta.switchAgreed
    }
    return this.lock.run(async () => {
      if (restart) await this.stopProcess()
      else if (child) try {
        if (changes('model')) await child.control({ subtype: 'set_model', model: patch.model })
        if (changes('permissionMode')) await child.control({ subtype: 'set_permission_mode', mode: patch.permissionMode })
      } catch (error) {
        throw error instanceof ControlError ? new AppError('invalid', error.message) : error
      }
      this.saveConfig(patch)
      return this.config
    })
  }

  /** Stops one side completely before the other may start. */
  setMode(mode: 'ui' | 'cli'): Promise<void> {
    if (this.busy) throw new AppError('busy', 'Wait for this turn to finish, or stop it, before switching.')
    return this.lock.run(async () => {
      if (mode === this.mode && (mode === 'ui' || this.terminal?.alive)) return
      if (mode === 'cli') {
        if (this.background) throw new AppError('busy', 'Background work is still running in this session.')
        await this.stopProcess()
        const { command, token, resume } = await this.check()
        const { model, effort, permissionMode, cwd } = this.config
        const args = [resume ? '--resume' : '--session-id', this.id, '--permission-mode', permissionMode]
        if (model && model !== 'default') args.push('--model', model)
        if (effort) args.push('--effort', effort)
        if (permissionMode === 'bypassPermissions') args.push('--allow-dangerously-skip-permissions')
        const env = this.host.env(token)
        delete env.CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING // only for print mode
        const terminal: Terminal = new Terminal(command, args, { cwd, env, cols: this.size.cols, rows: this.size.rows }, (data) => {
          this.output = (this.output + data).slice(-PTY_HISTORY)
          this.host.emit({ type: 'pty-data', sessionId: this.id, data })
        })
        this.output = ''
        this.terminal = terminal
        this.mode = 'cli'
        void terminal.exited.then((exitCode) => {
          this.host.registry.remove(terminal.pid)
          if (this.terminal === terminal) this.terminal = null
          this.host.emit({ type: 'pty-exit', sessionId: this.id, exitCode })
        })
        await this.host.registry.add(terminal.pid, this.id)
        if (!terminal.alive) this.host.registry.remove(terminal.pid)
        this.meta.ranAs = this.config.accountId
        delete this.meta.switchAgreed
      } else {
        const { terminal } = this
        if (terminal?.alive) {
          const holder = (await openSessions(join(this.host.claudeDir, 'sessions'))).get(this.id)?.find(({ pid }) => pid === terminal.pid)
          if (holder?.status === 'busy') throw new AppError('busy', 'The CLI is still working. Press Esc there, or wait, before switching.')
          await terminal.stop()
          if (terminal.alive) throw new AppError('failed', 'The CLI did not close.')
        }
        this.terminal = null
        this.mode = 'ui'
      }
      this.host.changed(this)
    })
  }
  private size = { cols: 100, rows: 30 }
  private output = ''
  ptyWrite(data: string): void { this.terminal?.write(data) }
  ptyResize(cols: number, rows: number): void { this.size = { cols, rows }; this.terminal?.resize(cols, rows) }

  /** For quitting. */
  async close(): Promise<void> {
    this.paused = true
    this.closing = true
    this.stopRequested = this.starting
    if (this.contextTimer) clearTimeout(this.contextTimer)
    await Promise.all([this.process?.stop(this.turnActive), this.terminal?.stop()])
    await settles(this.lock.run(async () => { await this.process?.stop(this.turnActive) }), 5000)
    this.batcher.discard()
  }
}

const mismatch = (): AppError => new AppError('account-mismatch', 'This session was started with another account. Continuing sends its whole history to the account you chose.')
