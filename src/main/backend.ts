import { recap, route } from './master'
import type { Launch } from './oneshot'
import { Cleanup, type CleanupChat } from './cleanup'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { appendFile, readdir, rename, rm, stat } from 'node:fs/promises'
import { basename, join, isAbsolute } from 'node:path'
import type { AppSettings } from '@shared/app'
import type { Account, Api, AppEvent, ModelInfo, PermissionMode, Result, SessionConfig, SessionSnapshot, SessionSummary } from '@shared/types'
import { Accounts, LOGIN, type Vault } from './accounts'
import { childEnv, findClaude, loginShellPath } from './cli/env'
import { resolvePath } from './cli/tools'
import { readImage, suggestFiles, listDir } from './files'
import { Runner } from './runner'
import { searchChats } from './chats'
import { createWorktree, gitInfo } from './git'
import { openFile } from './viewer'
import { MODES } from './requests'
import { Session, type SessionHost } from './session'
import { FolderCommands } from './cli/commands'
import { byDay, costRows, TokenLog } from './usage'
import { DesktopApp } from './sessions/archive'
import { SessionIndex, type IndexEntry } from './sessions/index'
import { openSessions, ProcessRegistry } from './sessions/processes'
import { getAutoCompact, readSettings, saveSettings, setAutoCompact, setSetting } from './settings'
import { Store } from './store'
import { AppError, toResult, type Json } from './util'

/** The parts of Api that need Electron itself live in index.ts. */
const MOST_CHILDREN = 10
const MOST_MESSAGES = 30
export type CoreApi = Omit<Api, 'onEvent' | 'openClaude' | 'getStats' | 'refreshStats' | 'pickFolder' | 'pickFiles' | 'quickLook' | 'openExternal' | 'testNotification' | 'playSound' | 'startDictation' | 'dictationAudio' | 'stopDictation' | 'dictationLanguages' | 'saveImage' | 'openImage' | 'showInFinder' | 'openInBrowser' | 'saveText'>

export interface BackendOptions {
  home: string
  userData: string
  vault: Vault
  emit(event: AppEvent): void
  /** Shows a macOS notification. Which ones are wanted is already decided. */
  notify?(note: { title: string; body: string; sessionId: string | null }): void
  appChanged?(settings: AppSettings): void
  /** Moves a file or folder to the Trash. */
  trash?(path: string): Promise<void>
  /** Defaults to the login shell's PATH. */
  path?: string
}

const ALL_EFFORTS: ModelInfo['efforts'] = ['low', 'medium', 'high', 'xhigh', 'max']
/** Used only until the first session has reported the real list. */
const FIRST_MODELS: ModelInfo[] = [
  { value: 'default', displayName: 'Default (recommended)', description: 'Opus 5.6 · For complex work and everyday tasks', efforts: ALL_EFFORTS },
  { value: 'opus', displayName: 'Opus 5.6', description: 'For complex work and everyday tasks', efforts: ALL_EFFORTS },
  { value: 'sonnet', displayName: 'Sonnet 5.6', description: 'Most efficient for simpler tasks', efforts: ALL_EFFORTS },
  { value: 'fable', displayName: 'Fable 5.2', description: 'For your toughest challenges', efforts: ALL_EFFORTS },
  { value: 'haiku', displayName: 'Haiku 5.5', description: 'Fastest for quick answers', efforts: ALL_EFFORTS }
]
const KEEP_LOADED = 6
const KEEP_BACKUPS_MS = 30 * 86_400_000
const WARN_AT = [0.9, 0.75]
const oneLine = (text: string): string => { const line = text.replace(/[#*`_>]/g, '').replace(/\s+/g, ' ').trim(); return line.length > 160 ? `${line.slice(0, 159)}…` : line }

export class Backend {
  private readonly claudeDir: string
  private readonly store: Store
  private readonly index: SessionIndex
  private readonly registry: ProcessRegistry
  private readonly accounts: Accounts
  private readonly sessions = new Map<string, Session>()
  private readonly host: SessionHost
  private elsewhere = new Set<string>()
  private viewed: string | null = null
  private readonly desktop: DesktopApp
  private readonly tokenLog: TokenLog
  private readonly folderCommands: FolderCommands
  private path = ''
  private timer: NodeJS.Timeout | null = null
  private poll: NodeJS.Timeout | null = null
  private ready: Promise<void> | null = null
  private closed = false
  private readonly warned = new Map<string, number>()
  private readonly runner: Runner
  private searches = 0
  private readonly relayed = new Map<string, number[]>()
  private readonly cleanup: Cleanup

  constructor(private readonly options: BackendOptions) {
    mkdirSync(options.userData, { recursive: true })
    this.claudeDir = join(options.home, '.claude')
    this.store = new Store(join(options.userData, 'state.json'))
    this.index = new SessionIndex(join(this.claudeDir, 'projects'), join(options.userData, 'session-index.json'))
    this.desktop = new DesktopApp(join(options.home, 'Library/Application Support/Claude/claude-code-sessions'), this.claudeDir)
    this.cleanup = new Cleanup(join(options.userData, 'cleanup.json'), (state) => options.emit({ type: 'cleanup', state }))
    this.tokenLog = new TokenLog(join(this.claudeDir, 'projects'))
    this.registry = new ProcessRegistry(join(options.userData, 'processes.json'))
    this.accounts = new Accounts(join(options.userData, 'accounts.json'), options.vault, (accounts) => { options.emit({ type: 'accounts', accounts }); this.checkLimits(accounts) })
    this.host = {
      claudeDir: this.claudeDir, accounts: this.accounts, registry: this.registry, emit: options.emit,
      command: () => findClaude(options.home, this.path),
      env: (token) => childEnv({ home: options.home, path: this.path, token, checklist: this.app.checklist }),
      sendFiles: () => this.app.sendFiles,
      chatTool: (from, name, input) => this.chatTool(from, name, input),
      autoContinue: () => this.app.autoContinue,
      backups: join(options.userData, 'backups'),
      notify: (kind, session, detail) => {
        const wanted = { done: this.app.notifyDone, input: this.app.notifyInput, failed: this.app.notifyFailed }[kind]
        if (wanted && !this.closed) options.notify?.({ title: this.summary(session.id).title, body: oneLine(detail), sessionId: session.id })
      },
      changed: () => { this.store.save(); this.listChanged() },
      learned: ({ models, commands }) => {
        if (models?.length) this.store.state.models = models
        if (commands?.length) this.store.state.commands = commands
        this.store.save()
      },
      isViewed: (id) => this.viewed === id
    }
    this.folderCommands = new FolderCommands(this.host)
    this.runner = new Runner((runId, output, code) => options.emit({ type: 'run', runId, output, code }))
  }

  isViewed(id: string): boolean { return this.viewed === id }
  get app(): AppSettings { return this.store.state.app }

  /** One notice per limit, level and reset. */
  private checkLimits(accounts: Account[]): void {
    for (const { id, label, usage } of accounts) for (const [name, window] of [['5-hour', usage?.fiveHour], ['weekly', usage?.sevenDay]] as const) {
      const level = window && window.resetsAt > Date.now() ? WARN_AT.find((one) => window.utilization >= one) : undefined
      if (!window || !level) continue
      const key = `${id} ${name} ${Math.round(window.resetsAt / 3_600_000)}`
      if ((this.warned.get(key) ?? 0) >= level) continue
      this.warned.set(key, level)
      if (this.app.notifyLimits && !this.closed) this.options.notify?.({ title: `${Math.round(window.utilization * 100)}% of the ${name} limit used`, body: label, sessionId: null })
    }
  }

  private async dropOldBackups(): Promise<void> {
    for (const name of await readdir(this.host.backups).catch(() => [])) {
      const path = join(this.host.backups, name)
      if (name.endsWith('.jsonl') && await stat(path).then((info) => Date.now() - info.birthtimeMs > KEEP_BACKUPS_MS, () => false)) await rm(path, { force: true })
    }
  }

  /** Turns that were running when the app last closed. The mark is cleared first, so one that brings the app down is not started again and again. */
  private continueTurns(): void {
    const cut = Object.entries(this.store.state.sessions).filter(([, meta]) => meta.turnOpen).map(([id]) => id)
    for (const id of cut) delete this.store.state.sessions[id]!.turnOpen
    if (!cut.length) return
    this.store.flush()
    if (this.app.continueTurns) for (const id of cut) if (this.index.get(id) && !this.summary(id).archived) void this.session(id).send('The app was closed while you were working. Go on from where you left off.', []).catch(() => undefined)
  }

  /** Stops leftovers of a crash and reads the session list. Nothing is resumed unless the user turned that on. */
  start(): Promise<void> {
    return (this.ready ??= (async () => {
      const [path] = await Promise.all([this.options.path ?? loginShellPath(), this.registry.stopLeftovers(), this.index.scan(), this.desktop.refresh(), this.accounts.readProfile(join(this.options.home, '.claude.json'))])
      this.path = path
      for (const [id, meta] of Object.entries(this.store.state.sessions)) {
        const entry = this.index.get(id)
        if (!entry && !meta.queue?.length && !meta.later?.length && !(meta.config && meta.pinned)) delete this.store.state.sessions[id]
        // Names saved by earlier versions: one that isn't just the first words was chosen by the user.
        else if (entry && meta.title && !meta.renamedAt && meta.title !== entry.first && entry.custom === null) meta.renamedAt = 1
      }
      await this.checkElsewhere()
      this.index.watch((ids) => {
        for (const id of ids) {
          // Deleted elsewhere, for example in the Claude app: without this it would stay as an empty chat.
          if (!this.index.get(id) && this.store.peek(id)?.ranAs && !this.sessions.get(id)?.live) { delete this.store.state.sessions[id]; this.sessions.delete(id); this.store.save() }
          else void this.sessions.get(id)?.fileChanged().catch(() => undefined)
        }
        this.listChanged()
      })
      void this.dropOldBackups().catch(() => undefined)
      this.continueTurns()
      let polls = 0
      this.poll = setInterval(() => {
        void this.checkElsewhere()
        this.resumeDue(Date.now())
        this.sendDue(Date.now())
        const { idleMinutes } = this.app
        if (idleMinutes) for (const session of this.sessions.values()) void session.rest(idleMinutes * 60_000).catch(() => undefined)
        if (++polls % 3 === 0) void this.desktop.refresh().then((changed) => { if (changed) this.listChanged() })
      }, 5000)
    })())
  }

  async stop(): Promise<void> {
    this.closed = true
    if (this.poll) clearInterval(this.poll)
    if (this.timer) clearTimeout(this.timer)
    this.index.close()
    this.runner.close()
    this.cleanup.stop()
    await Promise.all([this.accounts.cancel(), this.folderCommands.close(), ...[...this.sessions.values()].map((session) => session.close())])
    this.index.save()
    this.store.flush()
  }

  /** Chats waiting on a usage limit that has now reset. One that is long past, say after days closed, waits to be asked. */
  resumeDue(now: number): void {
    for (const [id, meta] of Object.entries(this.store.state.sessions)) {
      const limit = meta.limit
      // A little after the reset, so that clocks that differ don't run into the same limit again.
      if (!limit?.auto || now < limit.resetsAt + 30_000 || this.elsewhere.has(id) || !(meta.config || this.index.get(id)) || this.summary(id).archived) continue
      if (now > limit.resetsAt + 86_400_000) { limit.auto = false; this.store.save(); this.listChanged(); continue }
      limit.auto = false // one try
      void Promise.resolve().then(() => this.session(id).resume()).catch(() => undefined)
    }
  }

  /** Messages whose time has come. One that can't be sent, or is over a day late, stays for the user to see. */
  sendDue(now: number): void {
    for (const [id, meta] of Object.entries(this.store.state.sessions)) {
      const due = meta.later?.find((one) => !one.failed && one.at <= now)
      if (!due || this.elsewhere.has(id) || this.summary(id).archived) continue
      if (now > due.at + 86_400_000) { due.failed = true; this.store.save(); this.listChanged(); continue }
      meta.later = meta.later!.filter((one) => one !== due)
      this.store.save()
      this.listChanged()
      void Promise.resolve().then(() => this.session(id).send(due.text, due.attachments)).catch(() => {
        meta.later = [...(meta.later ?? []), { ...due, failed: true }]
        this.store.save()
        this.listChanged()
      })
    }
  }

  private launch(): Launch {
    return { command: findClaude(this.options.home, this.path), cwd: this.options.userData, env: childEnv({ home: this.options.home, path: this.path, token: this.accounts.token(this.defaults().accountId) }) }
  }

  /** Chats as the one-off readers see them, newest first. */
  private readable(): (CleanupChat & { running: boolean; cwd: string })[] {
    return this.list().sort((a, b) => b.updatedAt - a.updatedAt).flatMap((s) => {
      const path = this.index.get(s.id)?.path
      return path && !s.archived ? [{ id: s.id, path, title: s.title, folder: basename(s.cwd), cwd: s.cwd, updatedAt: s.updatedAt, pinned: s.pinned, scheduled: !!s.scheduledTask, running: s.status === 'running' || s.status === 'waiting' }] : []
    })
  }

  // ---------- list ----------
  private async checkElsewhere(): Promise<void> {
    const open = await openSessions(join(this.claudeDir, 'sessions'))
    const next = new Set([...open].filter(([, holders]) => holders.some(({ pid }) => !this.registry.owns(pid))).map(([id]) => id))
    if (next.size !== this.elsewhere.size || [...next].some((id) => !this.elsewhere.has(id))) { this.elsewhere = next; this.listChanged() }
  }

  private summary(id: string): SessionSummary {
    const entry = this.index.get(id)
    const meta = this.store.peek(id)
    const session = this.sessions.get(id)
    const run = entry?.scheduledTask ? this.desktop.run(id) : undefined
    const chat = this.desktop.chat(id)
    return {
      id, remoteUrl: session?.remoteUrl ?? null, scheduledTask: entry?.scheduledTask ?? null, run: run ? { at: run.at, error: run.error } : null, projectThread: entry?.projectThread ?? false, parentId: chat?.parent ?? meta?.parent ?? null, tags: meta?.tags ?? [], later: (meta?.later ?? []).map(({ attachments: _, ...one }) => one).sort((a, b) => a.at - b.at), limit: meta?.limit ? { ...meta.limit } : null, title: this.title(id, entry), cwd: session?.config.cwd ?? entry?.cwd ?? meta?.config?.cwd ?? this.options.home,
      updatedAt: Math.max(entry?.updatedAt ?? 0, meta?.createdAt ?? 0), status: session?.status ?? 'idle', unread: meta?.unread ?? run?.unread ?? false, pinned: meta?.pinned ?? chat?.starred ?? false,
      archived: chat && chat.archivedAt > (meta?.archivedAt ?? 0) ? chat.archived : meta?.archived ?? chat?.archived ?? false,
      accountId: meta?.config?.accountId ?? null, externallyOpen: this.elsewhere.has(id)
    }
  }
  /** A name chosen here or in the Claude app wins over the transcript's, newest first; then the transcript, then the app's own. */
  private title(id: string, entry: IndexEntry | undefined): string {
    const meta = this.store.peek(id)
    const chat = this.desktop.chat(id)
    if (meta?.renamedAt && meta.title) {
      if (entry?.custom === meta.title) delete meta.renamedAt // saved in the transcript now, which everything reads
      else if (!(chat?.renamed && chat.titleAt > meta.renamedAt)) return meta.title
    }
    return (chat?.renamed ? chat.title : null) ?? entry?.custom ?? chat?.title ?? entry?.title ?? meta?.title ?? 'New session'
  }

  private async rename(id: string, title: string): Promise<void> {
    const meta = this.store.meta(id)
    meta.title = title
    meta.renamedAt = Date.now()
    const entry = this.index.get(id)
    const session = this.sessions.get(id)
    if (session?.live) await session.rename(title)
    else if (entry && !this.elsewhere.has(id)) {
      const rows = [{ type: 'custom-title', customTitle: title, sessionId: id }, { type: 'agent-name', agentName: title, sessionId: id }]
      await appendFile(entry.path, rows.map((row) => `${JSON.stringify(row)}\n`).join(''))
      await this.index.update(id, entry.cwd)
    }
    await this.desktop.update(id, { title, titleSource: 'user', titleSetAtMs: meta.renamedAt })
  }

  private async remove(id: string): Promise<void> {
    await this.checkElsewhere()
    if (this.elsewhere.has(id)) throw new AppError('open-elsewhere', 'This chat is open in another Claude Code window. Close it there first.')
    const entry = this.index.get(id)
    if (!entry && !this.store.peek(id)?.config) throw new AppError('invalid', 'That session no longer exists.')
    await this.sessions.get(id)?.close()
    this.sessions.delete(id)
    if (this.viewed === id) this.viewed = null
    if (entry) {
      const trash = this.options.trash ?? (async (path: string) => { const bin = join(this.options.userData, 'trash'); mkdirSync(bin, { recursive: true }); await rename(path, join(bin, `${Date.now()}-${path.split('/').pop()}`)) })
      for (const path of [entry.path, entry.path.replace(/\.jsonl$/, '')]) if (await stat(path).then(() => true, () => false)) await trash(path)
      await this.index.update(id, entry.cwd)
    }
    await this.desktop.remove(id)
    delete this.store.state.sessions[id]
    this.store.save()
    this.listChanged()
  }

  private list(): SessionSummary[] {
    const ids = new Set([...this.index.all().map((entry) => entry.id), ...Object.entries(this.store.state.sessions).filter(([, meta]) => meta.config).map(([id]) => id)])
    return [...ids].map((id) => this.summary(id)).sort((a, b) => b.updatedAt - a.updatedAt)
  }
  private listChanged(): void {
    if (this.closed) return
    this.timer ??= setTimeout(() => { this.timer = null; this.options.emit({ type: 'sessions', sessions: this.list() }) }, 100)
  }

  // ---------- chats started by chats ----------
  private async chatTool(from: Session, name: string, input: Json): Promise<string> {
    const field = (key: string): string => (typeof input[key] === 'string' ? (input[key] as string).trim() : '')
    const sender = `the chat "${this.summary(from.id).title}" (id ${from.id})`
    if (name === 'start_chat') {
      const title = field('title').slice(0, 80), prompt = field('prompt')
      if (!title || !prompt) throw new AppError('invalid', 'Give a title and a prompt.')
      const above = this.summary(from.id).parentId
      if (above && this.summary(above).parentId) throw new AppError('invalid', 'This chat is already two levels down. Do the work here.')
      if (Object.values(this.store.state.sessions).filter((meta) => meta.parent === from.id && !meta.archived).length >= MOST_CHILDREN) throw new AppError('invalid', `This chat already has ${MOST_CHILDREN} chats open under it. Use one of those.`)
      const cwd = field('folder') || from.config.cwd
      if (!isAbsolute(cwd) || !(await stat(cwd).then((info) => info.isDirectory(), () => false))) throw new AppError('invalid', 'That folder does not exist.')
      const id = randomUUID()
      const now = Date.now()
      Object.assign(this.store.meta(id), { config: { ...from.config, cwd, model: field('model') || from.config.model }, createdAt: now, parent: from.id, title, renamedAt: now })
      const session = this.session(id)
      this.host.changed(session)
      await session.send(`${prompt}\n\n(You were started by ${sender}. The user can read this chat and talk to you in it. Your replies here are not sent to that chat: when you finish, send it your result with the message_chat tool, and use the same tool if you need something from it.)`, [])
      return `Started "${title}" with id ${id}. It is in the sidebar under this chat, where the user can talk to it. It will message you when it has something.`
    }
    const id = field('id')
    const known = this.index.get(id) || this.store.peek(id)?.config
    if (!known || (this.summary(id).parentId !== from.id && this.summary(from.id).parentId !== id)) throw new AppError('invalid', 'That is not a chat this one started, or the one that started it.')
    const session = this.session(id)
    if (name === 'message_chat') {
      const message = field('message')
      if (!message) throw new AppError('invalid', 'Write a message.')
      // Two chats answering each other could otherwise go on for ever.
      const recent = (this.relayed.get(from.id) ?? []).filter((at) => at > Date.now() - 3_600_000)
      if (recent.length >= MOST_MESSAGES) throw new AppError('invalid', 'Too many messages between chats this hour. Tell the user instead.')
      this.relayed.set(from.id, [...recent, Date.now()])
      await session.send(`Message from ${sender}:\n\n${message}`, [])
      return 'Sent. If it is working, it reads this when its current turn ends.'
    }
    const { items } = await session.open()
    const last = items.flatMap((item) => (item.type === 'text' ? [item.text] : [])).at(-1)
    const state = { running: 'still working', waiting: 'waiting for the user to answer it', idle: 'not working', error: 'stopped with an error' }[session.status as string] ?? session.status
    return `It is ${state}. ${last ? `Latest reply:\n${last.slice(-6000)}` : 'It has not replied yet.'}`
  }

  // ---------- sessions ----------
  private configFor(id: string, entry: IndexEntry | undefined): SessionConfig {
    const saved = this.store.peek(id)?.config
    if (saved) return entry ? { ...saved, cwd: entry.cwd } : saved
    if (!entry) throw new AppError('invalid', 'That session no longer exists.')
    // Bypass is never carried over from another app; it has to be chosen here.
    const mode = MODES.includes(entry.permissionMode as PermissionMode) && entry.permissionMode !== 'bypassPermissions' ? (entry.permissionMode as PermissionMode) : 'default'
    return { cwd: entry.cwd, accountId: LOGIN, model: entry.model ?? 'default', effort: null, permissionMode: mode }
  }

  private session(id: string): Session {
    let session = this.sessions.get(id)
    if (!session) {
      session = new Session(id, this.configFor(id, this.index.get(id)), this.store.meta(id), this.host)
      this.sessions.set(id, session)
      const idle = [...this.sessions.values()].filter((one) => !one.live && one.id !== this.viewed && one !== session).sort((a, b) => b.lastUsed - a.lastUsed)
      for (const old of idle.slice(KEEP_LOADED)) old.forget()
    }
    return session
  }

  private async snapshot(session: Session): Promise<SessionSnapshot> {
    const { items, hasMoreBefore } = await session.open()
    return structuredClone({ summary: this.summary(session.id), config: session.config, items, hasMoreBefore, pending: session.pending, queue: session.queue, context: session.context, mode: session.mode })
  }

  private defaults(): SessionConfig {
    const { lastConfig } = this.store.state
    return { cwd: lastConfig.cwd ?? this.options.home, accountId: this.accounts.has(lastConfig.accountId ?? '') ? lastConfig.accountId! : LOGIN, model: lastConfig.model ?? 'default', effort: lastConfig.effort ?? null, permissionMode: lastConfig.permissionMode ?? 'default' }
  }
  private remember(config: SessionConfig): void {
    this.store.state.lastConfig = { ...config, permissionMode: config.permissionMode === 'bypassPermissions' ? 'default' : config.permissionMode }
    this.store.save()
  }

  private readonly run = <T>(work: () => Promise<T> | T): Promise<Result<T>> => toResult(async () => {
    if (this.closed) throw new AppError('failed', 'The app is closing.')
    await this.start()
    return work()
  })

  private get settingsFile(): string { return join(this.claudeDir, 'settings.json') }

  readonly api: CoreApi = {
    bootstrap: () => this.run(() => ({ sessions: this.list(), accounts: this.accounts.list(), models: this.store.state.models.length ? this.store.state.models : FIRST_MODELS, defaults: this.defaults(), ui: this.store.state.ui })),
    saveUiState: (ui) => this.run(() => { this.store.state.ui = ui; this.store.save(); return null }),
    openSession: (id) => this.run(async () => {
      const session = this.session(id)
      this.viewed = id
      if (this.summary(id).unread) { session.meta.unread = false; this.host.changed(session) }
      return this.snapshot(session)
    }),
    loadBefore: (id, itemId) => this.run(() => this.session(id).before(itemId)),
    createSession: (config) => this.run(async () => {
      if (!(await stat(config.cwd).then((info) => info.isDirectory(), () => false))) throw new AppError('invalid', 'That folder does not exist.')
      if (!this.accounts.has(config.accountId)) throw new AppError('account-not-ready', 'That account is not in this app.')
      const id = randomUUID()
      Object.assign(this.store.meta(id), { config, createdAt: Date.now() })
      this.remember(config)
      const session = this.session(id)
      this.viewed = id
      this.host.changed(session)
      return this.snapshot(session)
    }),
    updateSummary: (id, patch) => this.run(async () => {
      if (!this.index.get(id) && !this.store.peek(id)?.config) throw new AppError('invalid', 'That session no longer exists.')
      const meta = this.store.meta(id)
      if (patch.title?.trim()) await this.rename(id, patch.title.trim())
      if (patch.archived !== undefined) {
        meta.archived = patch.archived // also when false: it goes before an older mark in the Claude app
        meta.archivedAt = Date.now()
        await this.desktop.update(id, { isArchived: patch.archived, archiveSetAtMs: meta.archivedAt })
      }
      if (patch.unread !== undefined) meta.unread = patch.unread // likewise
      if (patch.tags !== undefined) meta.tags = [...new Set(patch.tags.map((tag) => tag.trim()).filter(Boolean))]
      if (patch.pinned !== undefined) { meta.pinned = patch.pinned; await this.desktop.update(id, { isStarred: patch.pinned }) }
      this.store.save()
      this.listChanged()
      return null
    }),
    deleteSession: (id) => this.run(async () => { await this.remove(id); return null }),
    setRemoteControl: (id, on) => this.run(async () => this.session(id).setRemote(on, this.summary(id).title)),
    openFile: (path, cwd) => this.run(() => openFile(path, cwd)),
    searchChats: (query) => this.run(() => {
      const turn = ++this.searches
      const files = this.list().sort((a, b) => b.updatedAt - a.updatedAt).flatMap(({ id }) => { const path = this.index.get(id)?.path; return path ? [{ id, path }] : [] })
      return searchChats(files, query, () => turn !== this.searches)
    }),
    gitInfo: (cwd) => this.run(() => gitInfo(cwd, childEnv({ home: this.options.home, path: this.path }))),
    createWorktree: (cwd) => this.run(() => createWorktree(cwd, childEnv({ home: this.options.home, path: this.path }))),
    runCommand: (runId, command, cwd) => this.run(() => { this.runner.start(runId, command, cwd, childEnv({ home: this.options.home, path: this.path })); return null }),
    stopCommand: (runId) => this.run(() => { this.runner.stop(runId); return null }),
    setConfig: (id, patch, confirmed) => this.run(async () => { const config = await this.session(id).setConfig(patch, confirmed === true); this.remember(config); return config }),
    send: (id, text, attachments) => this.run(async () => { await this.session(id).send(text, attachments); return null }),
    interrupt: (id) => this.run(() => { this.session(id).interrupt(); return null }),
    reply: (id, requestId, reply) => this.run(() => { this.session(id).reply(requestId, reply); return null }),
    setQueue: (id, queue) => this.run(() => { this.session(id).setQueued(queue); return null }),
    sendQueuedNow: (id, promptId) => this.run(async () => { await this.session(id).sendQueuedNow(promptId); return null }),
    refreshContext: (id) => this.run(() => this.session(id).refreshContext()),
    listCommands: (id, cwd) => this.run(async () => {
      const live = id ? this.session(id).commands : null
      return live ?? await this.folderCommands.list(cwd).catch((error) => { if (this.store.state.commands.length) return this.store.state.commands; throw error })
    }),
    getUsage: (accountId) => this.run(async () => {
      const now = Date.now()
      // Figures that can't be had now stay as they were, and the card says how old they are.
      const fresh = accountId === LOGIN && now - this.accounts.asOf(LOGIN) > 15_000
        ? this.folderCommands.usage(this.options.home).then((usage) => this.accounts.usageFromQuery(LOGIN, usage)).catch(() => undefined) : undefined
      const [replies] = await Promise.all([this.tokenLog.since(now - 7 * 86_400_000), fresh])
      const minutes = new Map<number, number>()
      for (const { at, tokens } of replies) if (at > now - 5 * 3_600_000) { const minute = Math.floor(at / 60_000) * 60_000; minutes.set(minute, (minutes.get(minute) ?? 0) + tokens) }
      return { readings: this.accounts.readings(accountId), activity: [...minutes], days: byDay(replies, now) }
    }),
    getCosts: (days) => this.run(async () => costRows(await this.tokenLog.since(new Date().setHours(0, 0, 0, 0) - (days - 1) * 86_400_000 - 3_600_000))),
    listTasks: () => this.run(() => this.desktop.tasks()),
    getChatCosts: () => this.run(() => this.tokenLog.byChat()),
    continueNow: (id) => this.run(async () => { await this.session(id).resume(); return null }),
    setAutoContinue: (id, on) => this.run(() => {
      const limit = this.store.peek(id)?.limit
      if (limit) limit.auto = on
      this.store.state.app = { ...this.app, autoContinue: on }
      this.store.save()
      this.listChanged()
      return null
    }),
    getCleanup: () => this.run(() => this.cleanup.current),
    sendLater: (id, text, attachments, at) => this.run(() => {
      if (!text.trim() && !attachments.length) throw new AppError('invalid', 'Write something first.')
      if (!this.index.get(id) && !this.store.peek(id)?.config) throw new AppError('invalid', 'That session no longer exists.')
      const meta = this.store.meta(id)
      meta.later = [...(meta.later ?? []), { id: randomUUID(), at, text, attachments }]
      this.store.save()
      this.listChanged()
      return null
    }),
    cancelLater: (id, laterId) => this.run(() => {
      const meta = this.store.meta(id)
      meta.later = meta.later?.filter((one) => one.id !== laterId)
      this.store.save()
      this.listChanged()
      return null
    }),
    getInbox: () => this.run(() => [...this.sessions].flatMap(([id, session]) => (session.pending.length ? [{ id, pending: session.pending }] : []))),
    listDir: (cwd, path) => this.run(() => listDir(cwd, path)),
    masterRecap: (model) => this.run(() => {
      const since = Date.now() - 2 * 86_400_000
      return recap(this.readable().filter((one) => one.running || (one.updatedAt > since && !one.scheduled)).slice(0, 25), model, this.launch())
    }),
    masterRoute: (model, request) => this.run(() => {
      // Only chats that can be sent to: one open in another process is read-only here.
      const chats = this.readable().filter((one) => !one.scheduled && !this.elsewhere.has(one.id)).slice(0, 40)
      const folders = [...new Set([...chats.map((one) => one.cwd.replace(/\/\.claude\/worktrees\/.*$/, '')), this.defaults().cwd])]
      return route(request, chats, folders, model, this.launch())
    }),
    stopCleanup: () => this.run(() => { this.cleanup.stop(); return null }),
    scanCleanup: () => this.run(() => {
      // Chats that are working or open elsewhere are plainly in use.
      const chats = this.list().flatMap((s) => {
        const path = this.index.get(s.id)?.path
        return path && !s.archived && !s.externallyOpen && s.status !== 'running' && s.status !== 'waiting'
          ? [{ id: s.id, path, title: s.title, folder: basename(s.cwd), updatedAt: s.updatedAt, pinned: s.pinned, scheduled: !!s.scheduledTask }] : []
      })
      void this.cleanup.scan(chats, this.launch())
      return null
    }),
    suggestFiles: (cwd, query) => this.run(() => suggestFiles(cwd, query)),
    setMode: (id, mode) => this.run(async () => { const session = this.session(id); await session.setMode(mode); return this.snapshot(session) }),
    ptyWrite: (id, data) => { this.sessions.get(id)?.ptyWrite(data) },
    ptyResize: (id, cols, rows) => { this.sessions.get(id)?.ptyResize(cols, rows) },
    addAccount: (label) => this.run(() => {
      this.accounts.add(label, { command: findClaude(this.options.home, this.path), cwd: this.options.home, env: childEnv({ home: this.options.home, path: this.path }) }, (event) => this.options.emit({ type: 'add-account', event }))
      return null
    }),
    submitAccountCode: (code) => this.run(() => { this.accounts.submitCode(code); return null }),
    cancelAddAccount: () => this.run(async () => { await this.accounts.cancel(); return null }),
    renameAccount: (id, label) => this.run(() => { this.accounts.rename(id, label); return null }),
    removeAccount: (id) => this.run(() => {
      if ([...this.sessions.values()].some((session) => session.live && session.config.accountId === id)) throw new AppError('busy', 'A running session is using this account.')
      this.accounts.remove(id)
      return null
    }),
    getAutoCompact: () => this.run(() => getAutoCompact(join(this.claudeDir, 'settings.json'))),
    setAutoCompact: (tokens) => this.run(() => { setAutoCompact(join(this.claudeDir, 'settings.json'), tokens); return null }),
    readImage: (path, cwd) => this.run(() => readImage(path, cwd)),
    getCliSettings: () => this.run(() => readSettings(this.settingsFile)),
    setCliSetting: (key, value) => this.run(() => { setSetting(this.settingsFile, key, value); return readSettings(this.settingsFile) }),
    saveCliSettings: (text, before) => this.run(() => { saveSettings(this.settingsFile, text, before); return readSettings(this.settingsFile) }),
    getApp: () => this.run(() => this.app),
    setApp: (patch) => this.run(() => { this.store.state.app = { ...this.app, ...patch }; this.store.save(); this.options.appChanged?.(this.app); return this.app }),
    trimChat: (id, options) => this.run(() => this.session(id).trim(options)),
    undoTrim: (id) => this.run(async () => { await this.session(id).undoTrim(); return null }),
    canUndoTrim: (id) => this.run(() => this.session(id).canUndoTrim()),
    summarize: (id) => this.run(async () => `This continues an earlier chat. Its summary:\n\n${await this.session(id).summarize()}\n\nThe full earlier chat, if something is missing: ${this.session(id).transcript}`),
    loadImage: (id, ref) => this.run(() => this.session(id).image(ref)),
    fileSizes: (paths, cwd) => this.run(() => Promise.all(paths.map((path) => stat(resolvePath(path, cwd)).then((info) => (info.isFile() ? info.size : null), () => null))))
  }
}

