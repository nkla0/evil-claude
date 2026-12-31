/** The contract between the main process and the UI. Neither side may change it alone. */
import type { AppSettings } from './app'

export type PermissionMode = 'default' | 'acceptEdits' | 'plan' | 'auto' | 'bypassPermissions'
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
/** running = turn in progress, waiting = needs the user, idle = nothing running */
export type SessionStatus = 'idle' | 'running' | 'waiting' | 'error'

// ---------- accounts ----------
export interface UsageWindow { utilization: number /* 0..1 */; resetsAt: number /* unix ms */ }
export interface Account {
  id: string
  label: string
  /** login = the CLI's own Keychain login. token = a setup-token held by this app. */
  kind: 'login' | 'token'
  ready: boolean
  /** Plan name such as "Pro"; missing when unknown, as with setup-tokens. */
  plan?: string | null
  /** Last known figures; null until the account has reported any. */
  usage: { fiveHour: UsageWindow | null; sevenDay: UsageWindow | null; asOf: number } | null
}
export type AddAccountEvent =
  | { phase: 'waiting-browser' }
  | { phase: 'need-code' }
  | { phase: 'done'; account: Account }
  | { phase: 'error'; message: string }

// ---------- sessions ----------
export interface SessionSummary {
  id: string
  title: string
  cwd: string
  updatedAt: number
  status: SessionStatus
  unread: boolean
  pinned: boolean
  archived: boolean
  accountId: string | null
  /** Name of the scheduled task this session is a run of. */
  scheduledTask: string | null
  /** For a scheduled run: when it started and why it failed, if it did. */
  run: { at: number; error: string | null } | null
  /** A worker thread of a Claude project, started and woken by other sessions rather than by the user. */
  projectThread: boolean
  /** The chat this one was started from as a side chat, which the list nests it under. */
  parentId: string | null
  tags: string[]
  /** Messages waiting for their time. */
  later: LaterPrompt[]
  /** Set while the chat is stopped at a usage limit. */
  limit: UsageLimit | null
  /** Open in another claude process, so this app must not attach to it. */
  externallyOpen: boolean
  /** Where this chat can be opened from another device while Remote Control is on. */
  remoteUrl: string | null
}
/** When a usage limit that stopped a turn resets, and whether the chat then goes on by itself. */
export interface UsageLimit { resetsAt: number; weekly: boolean; auto: boolean }
/** What a whole chat would have cost on the API, subagents included. `partial` when some model's price isn't known. */
export interface ChatCost { cost: number; tokens: number; partial: boolean }
/** A message to be sent at a set time. `failed` ones are no longer tried. */
export interface LaterPrompt { id: string; at: number; text: string; failed?: boolean }
export interface DirEntry { name: string; path: string; dir: boolean }
export interface MasterRecap { at: number; overview: string; items: { id: string; summary: string; attention: string | null }[]; cost: number }
/** Where a request belongs: an existing chat, or else the folder for a new one. */
export interface MasterRoute { sessionId: string | null; cwd: string; reason: string; cost: number }
export interface SessionConfig {
  cwd: string
  accountId: string
  model: string
  effort: Effort | null
  permissionMode: PermissionMode
}
export interface ModelInfo { value: string; displayName: string; description: string; efforts: Effort[] }
export interface CommandInfo { name: string; description: string; argumentHint: string }

// ---------- transcript: identical for live turns and history read from .jsonl ----------
/** `ref`: an embedded image left out of the page to keep it small; `loadImage` returns it. */
export interface Attachment { name: string; path: string | null; mediaType: string; dataBase64?: string; ref?: string }
export interface DiffLine { kind: 'context' | 'add' | 'del'; oldNo: number | null; newNo: number | null; text: string }

interface ItemBase { id: string; at: number; parentAgentId: string | null }
export type TranscriptItem =
  | (ItemBase & { type: 'user'; text: string; attachments: Attachment[] })
  | (ItemBase & { type: 'text'; text: string; streaming: boolean; model: string | null })
  | (ItemBase & { type: 'thinking'; text: string; streaming: boolean; durationMs: number | null })
  | (ItemBase & {
      type: 'tool'
      toolUseId: string
      name: string
      input: Record<string, unknown>
      state: 'pending' | 'running' | 'done' | 'error' | 'denied'
      startedAt: number
      endedAt: number | null
      output: string | null
      outputTruncated: boolean
      images: Attachment[]
      diff: { path: string; lines: DiffLine[]; added: number; removed: number } | null
      agent: AgentProgress | null
    })
  | (ItemBase & { type: 'todos'; todos: Todo[] })
  | (ItemBase & { type: 'notice'; tone: 'info' | 'warning' | 'error'; text: string })
  | (ItemBase & { type: 'compaction'; trigger: 'manual' | 'auto'; preTokens: number; postTokens: number | null })
  | (ItemBase & { type: 'turn-end'; durationMs: number | null; chatTokens: number; agentTokens: number; /** Dollars at API list prices, cache reads included; null when a price isn't known. */ chatCost: number | null; agentCost: number | null; interrupted: boolean })

/** A file opened in the side pane. `url` is served by the app for what Chromium shows itself. */
export interface OpenedFile { path: string; name: string; kind: 'pdf' | 'html' | 'image' | 'markdown' | 'text' | 'web' | 'other'; url: string | null; text: string | null }

/** A chat with the searched words in a message, and the text around them. */
export interface ChatMatch { id: string; snippet: string }
/** How useless a chat looks to Haiku, from 1 (keep) to 100 (nothing in it). */
export interface CleanupRating { id: string; score: number; reason: string; messages: number }
export interface CleanupState { running: boolean; done: number; total: number; error: string | null; scannedAt: number | null; /** Dollars the last scan would have cost on the API. */ cost: number; ratings: CleanupRating[] }
export interface GitInfo { branch: string; pr: { number: number; state: string; url: string } | null }

export interface Todo { text: string; activeText: string; state: 'pending' | 'in_progress' | 'completed' }
/** tokens = real spend summed per message, not the size of the last request. */
export interface AgentProgress { agentId: string; type: string; description: string; tokens: number; cost: number | null; toolUses: number; lastTool: string | null
  /** What it ran on, and how long it ran by its own count, once known. */
  model: string | null; durationMs: number | null }

/** One model on one day, by the day's first moment. `cost` is in dollars for each of `KINDS`, or null if the model's price isn't known. */
export interface CostRow { day: number; model: string; tokens: number; cost: number[] | null }

export interface UsageReport {
  /** Claude's own figures for the 5-hour limit as they came in, each with the reset it belongs to. */
  readings: [at: number, utilization: number, resetsAt: number][]
  /** Tokens used on this Mac in the last five hours, in steps of a minute. */
  activity: [at: number, tokens: number][]
  /** Tokens per day for seven days, by its first moment, today last. */
  days: [at: number, tokens: number][]
}

/** A task scheduled in the Claude desktop app, which is what runs it. */
export interface ScheduledTask {
  id: string; name: string; description: string; instructions: string
  cron: string | null; enabled: boolean; cwd: string; permissionMode: PermissionMode; allowed: string[]
  /** How long after its time a run starts. */
  lateMs: number
}

// ---------- requests that need the user ----------
export interface Question { question: string; header: string; multiSelect: boolean; options: { label: string; description: string }[] }
export type PendingRequest =
  | { kind: 'permission'; requestId: string; toolName: string; description: string; input: Record<string, unknown>
      reason: string | null; agentId: string | null; defaultToNo: boolean
      /** Ready-made "always allow" choices; pass the id back to use one. */
      always: { id: string; label: string; detail: string; title: string }[] }
  | { kind: 'question'; requestId: string; questions: Question[] }
  | { kind: 'plan'; requestId: string; plan: string; autoModeOffered: boolean }
export type RequestReply =
  | { kind: 'allow'; alwaysId?: string }
  | { kind: 'deny'; message?: string }
  | { kind: 'answers'; answers: Record<string, string | string[]> }
  | { kind: 'approve-plan'; mode: PermissionMode }
  | { kind: 'reject-plan'; feedback: string; interrupt: boolean }

// ---------- context ----------
export interface ContextUsage {
  model: string
  totalTokens: number
  maxTokens: number
  autoCompactThreshold: number | null
  categories: { id: string; name: string; tokens: number; kind: 'used' | 'deferred' | 'free' | 'buffer' }[]
}

/** `sending`: handed to the running turn; Claude reads it at its next step. It leaves the queue once read, or stays, no longer sending, if the turn is stopped first. */
export interface QueuedPrompt { id: string; text: string; attachments: Attachment[]; sending?: boolean }
export interface SessionSnapshot {
  summary: SessionSummary
  config: SessionConfig
  items: TranscriptItem[]
  hasMoreBefore: boolean
  pending: PendingRequest[]
  queue: QueuedPrompt[]
  context: ContextUsage | null
  mode: 'ui' | 'cli'
}

/** What trimming old tool output would remove, or has removed. */
export interface TrimReport { outputs: number; images: number; tokens: number }
export type DictationEvent =
  | { phase: 'downloading' } | { phase: 'ready' } | { phase: 'done' }
  | { phase: 'partial' | 'final'; text: string }
  | { phase: 'error'; message: string }

// ---------- main -> UI ----------
export type AppEvent =
  | { type: 'sessions'; sessions: SessionSummary[] }
  | { type: 'accounts'; accounts: Account[] }
  /** Insert each item, or replace the one with the same id. */
  | { type: 'items'; sessionId: string; items: TranscriptItem[] }
  | { type: 'delta'; sessionId: string; itemId: string; append: string }
  | { type: 'items-reset'; sessionId: string }
  | { type: 'pending'; sessionId: string; pending: PendingRequest[] }
  | { type: 'queue'; sessionId: string; queue: QueuedPrompt[] }
  | { type: 'context'; sessionId: string; context: ContextUsage }
  | { type: 'config'; sessionId: string; config: SessionConfig }
  | { type: 'pty-data'; sessionId: string; data: string }
  | { type: 'pty-exit'; sessionId: string; exitCode: number }
  | { type: 'add-account'; event: AddAccountEvent }
  | { type: 'dictation'; event: DictationEvent }
  | { type: 'cleanup'; state: CleanupState }
  | { type: 'show-session'; sessionId: string }
  /** Output of a command started with the Run button; `code` is set once it has ended. */
  | { type: 'run'; runId: string; output: string; code: number | null }

// ---------- UI -> main ----------
export type Result<T> = { ok: true; value: T } | { ok: false; code: ErrorCode; message: string }
export type ErrorCode = 'open-elsewhere' | 'account-mismatch' | 'account-not-ready' | 'cli-missing' | 'busy' | 'invalid' | 'failed'

export interface Api {
  bootstrap(): Promise<Result<{ sessions: SessionSummary[]; accounts: Account[]; models: ModelInfo[]; defaults: SessionConfig; ui: unknown }>>
  saveUiState(ui: unknown): Promise<Result<null>>

  openSession(id: string): Promise<Result<SessionSnapshot>>
  loadBefore(id: string, itemId: string): Promise<Result<{ items: TranscriptItem[]; hasMoreBefore: boolean }>>
  /** Creates it locally. No process or tokens until the first prompt. */
  createSession(config: SessionConfig): Promise<Result<SessionSnapshot>>
  updateSummary(id: string, patch: Partial<Pick<SessionSummary, 'title' | 'pinned' | 'archived' | 'unread' | 'tags'>>): Promise<Result<null>>
  /** Returns account-mismatch unless confirmAccountSwitch is set when the account differs from the transcript's. */
  setConfig(id: string, patch: Partial<Omit<SessionConfig, 'cwd'>>, confirmAccountSwitch?: boolean): Promise<Result<SessionConfig>>

  /** Sends now when idle, otherwise queues. */
  send(id: string, text: string, attachments: Attachment[]): Promise<Result<null>>
  interrupt(id: string): Promise<Result<null>>
  reply(id: string, requestId: string, reply: RequestReply): Promise<Result<null>>
  setQueue(id: string, queue: QueuedPrompt[]): Promise<Result<null>>
  /** During a turn, hands the prompt to Claude without stopping it. When idle, starts a turn with it. */
  sendQueuedNow(id: string, promptId: string): Promise<Result<null>>
  refreshContext(id: string): Promise<Result<ContextUsage | null>>
  /** Without a session, the commands a new one in that folder would have. */
  listCommands(id: string | null, cwd: string): Promise<Result<CommandInfo[]>>
  /** Brings an account's figures up to date where that is possible, and adds what the graphs need. Uses no tokens. */
  getUsage(accountId: string): Promise<Result<UsageReport>>
  /** What the chats of the last days would have cost on the API, today included. */
  getCosts(days: number): Promise<Result<CostRow[]>>
  listTasks(): Promise<Result<ScheduledTask[]>>
  getChatCosts(): Promise<Result<Record<string, ChatCost>>>
  sendLater(id: string, text: string, attachments: Attachment[], at: number): Promise<Result<null>>
  cancelLater(id: string, laterId: string): Promise<Result<null>>
  /** The approvals and questions waiting in any chat. */
  getInbox(): Promise<Result<{ id: string; pending: PendingRequest[] }[]>>
  listDir(cwd: string, path: string): Promise<Result<DirEntry[]>>
  masterRecap(model: string): Promise<Result<MasterRecap>>
  masterRoute(model: string, request: string): Promise<Result<MasterRoute>>
  /** Sends the continue message now instead of waiting. */
  continueNow(id: string): Promise<Result<null>>
  setAutoContinue(id: string, on: boolean): Promise<Result<null>>
  getCleanup(): Promise<Result<CleanupState>>
  scanCleanup(): Promise<Result<null>>
  stopCleanup(): Promise<Result<null>>
  /** Brings up the Claude desktop app. */
  openClaude(): Promise<Result<null>>
  /** When the Stats page was last made; null if never. */
  getStats(): Promise<Result<number | null>>
  /** Runs the user's usage tracker again. Answers with the time the page was made. */
  refreshStats(): Promise<Result<number>>
  suggestFiles(cwd: string, query: string): Promise<Result<string[]>>

  /** Stops one side fully before starting the other. Refused while a turn is running. */
  setMode(id: string, mode: 'ui' | 'cli'): Promise<Result<SessionSnapshot>>
  ptyWrite(id: string, data: string): void
  ptyResize(id: string, cols: number, rows: number): void

  addAccount(label: string): Promise<Result<null>>
  submitAccountCode(code: string): Promise<Result<null>>
  cancelAddAccount(): Promise<Result<null>>
  renameAccount(id: string, label: string): Promise<Result<null>>
  removeAccount(id: string): Promise<Result<null>>

  getAutoCompact(): Promise<Result<{ global: number | null; perModel: Record<string, number> }>>
  setAutoCompact(tokens: number): Promise<Result<null>>
  /** The user's ~/.claude/settings.json as it is on disk; empty text when there is none. */
  getCliSettings(): Promise<Result<{ path: string; text: string }>>
  /** Changes one key, named by a dotted path; null removes it. A dated backup is kept. */
  setCliSetting(key: string, value: unknown): Promise<Result<{ path: string; text: string }>>
  /** Replaces the file. Refused if it is no longer `before`. */
  saveCliSettings(text: string, before: string): Promise<Result<{ path: string; text: string }>>

  getApp(): Promise<Result<AppSettings>>
  setApp(patch: Partial<AppSettings>): Promise<Result<AppSettings>>
  testNotification(): Promise<Result<null>>
  playSound(name: string): Promise<Result<null>>

  /** Without `apply` it only counts. Keeps the newest outputs and leaves a backup of the chat. */
  trimChat(id: string, options: { images: boolean; apply: boolean }): Promise<Result<TrimReport>>
  /** Puts back what the last trim removed, while nothing has been added since. */
  undoTrim(id: string): Promise<Result<null>>
  canUndoTrim(id: string): Promise<Result<boolean>>
  /** Asks Claude, in this chat, for a summary to go on from. Uses one turn. */
  summarize(id: string): Promise<Result<string>>

  /** Asks for the microphone if needed, then listens for `dictationAudio`. */
  startDictation(language: string): Promise<Result<null>>
  /** 16 kHz mono 16-bit samples. */
  dictationAudio(samples: Uint8Array): void
  /** `cancel` drops what has not been written out yet. */
  stopDictation(cancel: boolean): Promise<Result<null>>
  dictationLanguages(): Promise<Result<string[]>>

  pickFolder(): Promise<Result<string | null>>
  pickFiles(): Promise<Result<Attachment[]>>
  /** Local images only; returns a data URL. */
  readImage(path: string, cwd: string): Promise<Result<string>>
  quickLook(path: string): Promise<Result<null>>
  /** An image that was left out of a page, as a data URL. */
  loadImage(id: string, ref: string): Promise<Result<string>>
  /** Asks where to save; false if the user changed their mind. */
  saveImage(src: string, name: string): Promise<Result<boolean>>
  openImage(path: string): Promise<Result<null>>
  showInFinder(path: string): Promise<Result<null>>
  /** Size in bytes of each file, or null if it is not there. */
  fileSizes(paths: string[], cwd: string): Promise<Result<(number | null)[]>>
  openExternal(url: string): Promise<Result<null>>

  /** Moves the chat to the Trash, here and in the Claude app. */
  deleteSession(id: string): Promise<Result<null>>
  setRemoteControl(id: string, on: boolean): Promise<Result<string | null>>
  openFile(path: string, cwd: string): Promise<Result<OpenedFile>>
  /** In the default app; only for files that cannot run anything by being opened. */
  openInBrowser(path: string): Promise<Result<null>>
  /** Runs a shell command the user clicked Run on. Output arrives as `run` events. */
  runCommand(runId: string, command: string, cwd: string): Promise<Result<null>>
  stopCommand(runId: string): Promise<Result<null>>

  searchChats(query: string): Promise<Result<ChatMatch[]>>
  gitInfo(cwd: string): Promise<Result<GitInfo | null>>
  /** Makes a git worktree on a new branch and answers with its folder. */
  createWorktree(cwd: string): Promise<Result<string>>
  /** Asks where to save; false if the user changed their mind. */
  saveText(name: string, text: string): Promise<Result<boolean>>

  onEvent(listener: (event: AppEvent) => void): () => void
}
