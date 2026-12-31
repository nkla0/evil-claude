import { isAbsolute } from 'node:path'
import type { Api, Attachment, QueuedPrompt, RequestReply, SessionConfig } from '@shared/types'
import { APP_DEFAULTS, IDLE_CHOICES, SOUNDS, type AppSettings } from '@shared/app'
import { MODES } from './requests'
import { EFFORTS } from './session'
import { AppError, isObject, UUID } from './util'

/** Checks every argument that arrives from the page before it is used. */
type Check<T> = (value: unknown) => T
const fail = (): never => { throw new AppError('invalid', 'The app sent something this action does not accept.') }

const string = (max: number, min = 0): Check<string> => (value) => (typeof value === 'string' && value.length >= min && value.length <= max ? value : fail())
const bool: Check<boolean> = (value) => (typeof value === 'boolean' ? value : fail())
const int = (min: number, max: number): Check<number> => (value) => (Number.isInteger(value) && (value as number) >= min && (value as number) <= max ? (value as number) : fail())
const optional = <T>(check: Check<T>): Check<T | undefined> => (value) => (value === undefined ? undefined : check(value))
const nullable = <T>(check: Check<T>): Check<T | null> => (value) => (value === null ? null : check(value))
const oneOf = <T extends string>(options: readonly T[]): Check<T> => (value) => (options.includes(value as T) ? (value as T) : fail())
const list = <T>(check: Check<T>, max: number): Check<T[]> => (value) => (Array.isArray(value) && value.length <= max ? value.map(check) : fail())
const uuid: Check<string> = (value) => (typeof value === 'string' && UUID.test(value) ? value : fail())
const folder: Check<string> = (value) => { const path = string(4096, 1)(value); return isAbsolute(path) && !path.includes('\0') ? path : fail() }
const path: Check<string> = (value) => { const text = string(4096, 1)(value); return text.includes('\0') ? fail() : text }
/** Models end up in argv, so they may not look like a flag. */
const model: Check<string> = (value) => (typeof value === 'string' && /^[\w][\w.:/@[\]-]{0,127}$/.test(value) ? value : fail())
const record = (value: unknown): Record<string, unknown> => (isObject(value) ? value : fail())

const attachment: Check<Attachment> = (value) => {
  const one = record(value)
  const data = optional(string(30_000_000))(one.dataBase64)
  return { name: string(1024)(one.name), path: nullable(folder)(one.path), mediaType: string(200)(one.mediaType), ...(data === undefined ? {} : { dataBase64: data }), ...(one.ref === undefined ? {} : { ref: string(400, 1)(one.ref) }) }
}
const attachments = list(attachment, 50)
const queue = list<QueuedPrompt>((value) => { const one = record(value); return { id: string(100, 1)(one.id), text: string(2_000_000)(one.text), attachments: attachments(one.attachments) } }, 200)
const config: Check<SessionConfig> = (value) => {
  const one = record(value)
  return { cwd: folder(one.cwd), accountId: string(100, 1)(one.accountId), model: model(one.model), effort: nullable(oneOf(EFFORTS))(one.effort), permissionMode: oneOf(MODES)(one.permissionMode) }
}
const defined = <T extends object>(value: T): T => Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T
const reply: Check<RequestReply> = (value) => {
  const one = record(value)
  switch (one.kind) {
    case 'allow': return defined({ kind: 'allow', alwaysId: optional(string(20))(one.alwaysId) }) as RequestReply
    case 'deny': return defined({ kind: 'deny', message: optional(string(100_000))(one.message) }) as RequestReply
    case 'answers': return { kind: 'answers', answers: Object.fromEntries(Object.entries(record(one.answers)).map(([question, answer]) => [question, Array.isArray(answer) ? list(string(100_000), 50)(answer) : string(100_000)(answer)])) }
    case 'approve-plan': return { kind: 'approve-plan', mode: oneOf(MODES)(one.mode) }
    case 'reject-plan': return { kind: 'reject-plan', feedback: string(100_000)(one.feedback), interrupt: bool(one.interrupt) }
    default: return fail()
  }
}
const uiState: Check<unknown> = (value) => { const text = JSON.stringify(value ?? null); return text.length <= 5_000_000 ? JSON.parse(text) : fail() }

const language: Check<string> = (value) => (typeof value === 'string' && /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(value) ? value : fail())
const sound: Check<string> = (value) => (value === '' || SOUNDS.includes(value as string) ? (value as string) : fail())
const appPatch: Check<Partial<AppSettings>> = (value) => {
  const out: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(record(value))) {
    if (!Object.hasOwn(APP_DEFAULTS, key)) return fail()
    out[key] = key === 'sound' ? sound(entry) : key === 'dictationLanguage' ? language(entry) : key === 'idleMinutes' ? (IDLE_CHOICES.includes(entry as number) ? entry : fail()) : bool(entry)
  }
  return out as Partial<AppSettings>
}
const settingKey: Check<string> = (value) => (typeof value === 'string' && /^\w{1,80}(\.\w{1,80}){0,4}$/.test(value) && !/(^|\.)(__proto__|constructor|prototype)(\.|$)/.test(value) ? value : fail())
const json = (max: number): Check<unknown> => (value) => { const text = JSON.stringify(value ?? null); return text.length <= max ? JSON.parse(text) : fail() }
const imageUrl = (pattern: RegExp): Check<string> => (value) => (typeof value === 'string' && value.length < 60_000_000 && pattern.test(value.slice(0, 60)) ? value : fail())
const samples: Check<Uint8Array> = (value) => (value instanceof Uint8Array && value.byteLength <= 200_000 ? value : fail())

type Method = Exclude<keyof Api, 'onEvent'>
type Checks<P extends unknown[]> = { [K in keyof P]-?: Check<P[K]> }
export const CHECKS: { [M in Method]: Checks<Parameters<Api[M]>> } = {
  bootstrap: [], saveUiState: [uiState], openSession: [uuid], loadBefore: [uuid, string(300, 1)], createSession: [config],
  updateSummary: [uuid, (value) => { const one = record(value); return defined({ title: optional(string(500))(one.title), pinned: optional(bool)(one.pinned), archived: optional(bool)(one.archived), unread: optional(bool)(one.unread), tags: optional(list(string(40, 1), 20))(one.tags) }) }],
  setConfig: [uuid, (value) => { const one = record(value); return defined({ accountId: optional(string(100, 1))(one.accountId), model: optional(model)(one.model), effort: optional(nullable(oneOf(EFFORTS)))(one.effort), permissionMode: optional(oneOf(MODES))(one.permissionMode) }) }, optional(bool)],
  send: [uuid, string(2_000_000), attachments], interrupt: [uuid], reply: [uuid, string(200, 1), reply], setQueue: [uuid, queue], sendQueuedNow: [uuid, string(100, 1)], refreshContext: [uuid], listCommands: [nullable(uuid), folder],
  suggestFiles: [folder, string(500)], setMode: [uuid, oneOf(['ui', 'cli'] as const)], ptyWrite: [uuid, string(1_000_000)], ptyResize: [uuid, int(2, 1000), int(2, 1000)],
  addAccount: [string(100, 1)], submitAccountCode: [string(2000, 1)], cancelAddAccount: [], renameAccount: [string(100, 1), string(100, 1)], removeAccount: [string(100, 1)],
  getUsage: [string(100, 1)], getCosts: [int(1, 3650)], listTasks: [], getChatCosts: [], sendLater: [uuid, string(2_000_000), attachments, int(0, 8_640_000_000_000)], cancelLater: [uuid, string(100, 1)], getInbox: [], listDir: [folder, string(4096)], masterRecap: [model], masterRoute: [model, string(20_000, 1)], continueNow: [uuid], setAutoContinue: [uuid, bool], getCleanup: [], scanCleanup: [], stopCleanup: [], openClaude: [], getStats: [], refreshStats: [], getAutoCompact: [], setAutoCompact: [int(0, 10_000_000)], pickFolder: [], pickFiles: [], readImage: [path, folder], quickLook: [folder],
  getCliSettings: [], setCliSetting: [settingKey, json(1_000_000)], saveCliSettings: [string(5_000_000), string(5_000_000)], getApp: [], setApp: [appPatch], testNotification: [], playSound: [sound],
  trimChat: [uuid, (value) => { const one = record(value); return { images: bool(one.images), apply: bool(one.apply) } }], undoTrim: [uuid], canUndoTrim: [uuid], summarize: [uuid],
  startDictation: [language], dictationAudio: [samples], stopDictation: [bool], dictationLanguages: [],
  loadImage: [uuid, string(400, 1)], saveImage: [imageUrl(/^data:image\/[\w+.-]+;base64,/), string(1024)], openImage: [folder], showInFinder: [folder], fileSizes: [list(path, 100), folder],
  deleteSession: [uuid], setRemoteControl: [uuid, bool], openFile: [path, folder], openInBrowser: [folder], runCommand: [string(100, 1), string(100_000, 1), folder], stopCommand: [string(100, 1)],
  searchChats: [string(200, 1)], gitInfo: [folder], createWorktree: [folder], saveText: [string(200, 1), string(20_000_000)],
  openExternal: [(value) => { const url = string(8000, 1)(value); let parsed: URL; try { parsed = new URL(url) } catch { return fail() } return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : fail() }]
}

export const isMethod = (name: unknown): name is Method => typeof name === 'string' && Object.hasOwn(CHECKS, name)
export function checkArguments(method: Method, args: unknown[]): unknown[] {
  const checks = CHECKS[method] as readonly Check<unknown>[]
  if (args.length > checks.length) return fail()
  return checks.map((check, index) => check(args[index]))
}
