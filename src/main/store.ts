import { readFileSync, renameSync } from 'node:fs'
import { APP_DEFAULTS, SOUNDS, type AppSettings } from '@shared/app'
import type { CommandInfo, ModelInfo, QueuedPrompt, SessionConfig, UsageLimit, LaterPrompt, Attachment } from '@shared/types'
import { isObject, writeFileAtomic } from './util'

/** What this app knows about a session beyond its transcript. Kept in userData, never in ~/.claude. */
export interface SessionMeta {
  title?: string
  /** Set while a name given here is not yet in the transcript. */
  renamedAt?: number
  pinned?: boolean
  archived?: boolean
  archivedAt?: number
  unread?: boolean
  config?: SessionConfig
  /** The account that last ran a turn here. */
  ranAs?: string
  /** The user agreed to send this history to `config.accountId`; used once. */
  switchAgreed?: boolean
  queue?: QueuedPrompt[]
  createdAt?: number
  /** The chat that started this one with start_chat. */
  parent?: string
  /** A turn is in progress, or was when the app last closed. */
  turnOpen?: boolean
  tags?: string[]
  later?: (LaterPrompt & { attachments: Attachment[] })[]
  /** A turn stopped at a usage limit; cleared when the chat goes on. */
  limit?: UsageLimit
  /** The copy kept by the last trim, and the chat file as the trim left it. */
  trimmed?: { backup: string; stamp: string }
}
export interface State {
  version: 1
  sessions: Record<string, SessionMeta>
  ui: unknown
  models: ModelInfo[]
  commands: CommandInfo[]
  lastConfig: Partial<SessionConfig>
  app: AppSettings
}

const EMPTY: State = { version: 1, sessions: {}, ui: null, models: [], commands: [], lastConfig: {}, app: APP_DEFAULTS }

export class Store {
  readonly state: State
  private timer: NodeJS.Timeout | null = null
  constructor(private readonly file: string) {
    let state = structuredClone(EMPTY)
    let text: string | null = null
    try { text = readFileSync(file, 'utf8') } catch { /* first launch */ }
    if (text !== null) try {
      const saved: unknown = JSON.parse(text)
      if (!isObject(saved) || !isObject(saved.sessions)) throw new Error('unexpected shape')
      state = { ...state, ...saved, app: { ...APP_DEFAULTS, ...(isObject(saved.app) ? saved.app : {}) } } as State
      if (state.app.sound && !SOUNDS.includes(state.app.sound)) state.app.sound = APP_DEFAULTS.sound
    } catch { try { renameSync(file, `${file}.damaged-${Date.now()}`) } catch { /* nothing to keep */ } }
    this.state = state
  }
  meta(id: string): SessionMeta { return (this.state.sessions[id] ??= {}) }
  peek(id: string): SessionMeta | undefined { return this.state.sessions[id] }
  save(): void { this.timer ??= setTimeout(() => this.flush(), 300) }
  flush(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    writeFileAtomic(this.file, JSON.stringify(this.state))
  }
}
