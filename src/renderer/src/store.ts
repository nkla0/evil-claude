import { create } from 'zustand'
import type {
  Account, AddAccountEvent, AppEvent, Attachment, ContextUsage, ErrorCode, ModelInfo, PendingRequest, QueuedPrompt,
  Result, SessionConfig, SessionSnapshot, SessionSummary, TranscriptItem, ScheduledTask, DictationEvent, OpenedFile, CleanupState, MasterRecap } from '@shared/types'
import { APP_DEFAULTS, type AppSettings } from '@shared/app'
import { api } from './api'
import type { ClawdPrefs } from './clawd/prefs'
import { chatImages, imageKey, type GalleryImage } from './lib/gallery'

export interface Failure { code: ErrorCode; message: string }
export interface SessionData {
  loading: boolean
  error: Failure | null
  items: TranscriptItem[]
  hasMoreBefore: boolean
  loadingBefore: boolean
  pending: PendingRequest[]
  queue: QueuedPrompt[]
  context: ContextUsage | null
  config: SessionConfig | null
  mode: 'ui' | 'cli'
}
export interface Draft { text: string; attachments: Attachment[] }
export interface UiPrefs { sidebarWidth: number; composerHeight: number; collapsed: boolean; closedGroups: string[]; openParents?: string[]; masterModel?: string; recap?: MasterRecap; accountId?: string; lastId?: string | null; clawd?: Partial<ClawdPrefs> }
export type Dialog =
  | { kind: 'add-account' }
  | { kind: 'bypass'; confirm: () => void }
  | { kind: 'switch-account'; sessionId: string; patch: Partial<Omit<SessionConfig, 'cwd'>>; accountId: string }
  | { kind: 'remove-account'; account: Account }
  | { kind: 'rename-account'; account: Account }
  | { kind: 'trim'; sessionId: string }
  | { kind: 'delete'; sessionId: string; title: string }
  | { kind: 'remote'; sessionId: string; url: string }

export type SettingsPage = 'accounts' | 'usage' | 'general' | 'notifications' | 'dictation' | 'appearance' | 'wardrobe' | 'code' | 'cli'

interface State {
  boot: 'loading' | 'ready' | 'error'
  bootError: Failure | null
  sessions: SessionSummary[]
  accounts: Account[]
  models: ModelInfo[]
  defaults: SessionConfig | null
  prefs: UiPrefs
  app: AppSettings
  /** The chat being summed up for a new one, and the name that one will get. */
  summarizing: string | null
  nextTitle: string | null
  view: 'code' | 'stats' | 'scheduled' | 'cleanup' | 'master'
  cleanup: CleanupState | null
  /** The settings window, by the page it shows, or null while it is closed. */
  settings: SettingsPage | null
  activeId: string | null
  draftConfig: SessionConfig | null
  data: Record<string, SessionData>
  drafts: Record<string, Draft>
  back: (string | null)[]
  forward: (string | null)[]
  dialog: Dialog | null
  addEvent: AddAccountEvent | null
  failure: Failure | null
  plan: string | null
  /** The subagent pane: id of the agent's tool item, or null for the list of them. */
  agentPane: { id: string | null } | null
  /** Scheduled tasks as Claude has them; null until first read. */
  tasks: ScheduledTask[] | null
  taskId: string | null
  /** Which side of the Stats page shows, and a count that goes up to work the costs out again. */
  statsTab: 'tokens' | 'cost'
  costTick: number
  stats: { updatedAt: number | null; busy: boolean; error: string | null }
  /** Where `/usage` was used: one card per chat, by draft key. */
  usageCards: Record<string, { at: number; accountId: string } | undefined>
  zoom: { images: GalleryImage[]; index: number; cwd: string; chat: string | null } | null
  /** The right sidebar: files opened in it, which one shows, and whether it shows them or what there is to open. */
  tabs: OpenedFile[]
  activeTab: string | null
  side: boolean
  /** The list of the chat's file changes in the right sidebar. */
  changes: boolean
  /** Search within the open chat: the words it opens with, or null while closed. */
  find: string | null
  /** A message to bring into view; `n` makes asking for the same one again count. */
  jump: { id: string; n: number } | null
  /** The ⌘K list of chats. */
  switcher: boolean
  /** Whether the next new chat gets a git worktree of its own. */
  worktree: boolean
  runs: Record<string, { id: string; output: string; code: number | null } | undefined>
  imageMenu: { src: string; path: string | null; name: string; x: number; y: number } | null
}

export const emptyData: SessionData = { loading: true, error: null, items: [], hasMoreBefore: false, loadingBefore: false, pending: [], queue: [], context: null, config: null, mode: 'ui' }

export const useStore = create<State>(() => ({
  boot: 'loading', bootError: null, sessions: [], accounts: [], models: [], defaults: null,
  prefs: { sidebarWidth: 288, composerHeight: 0, collapsed: false, closedGroups: [] },
  view: 'code', cleanup: null, settings: null, activeId: null, draftConfig: null, data: {}, drafts: {}, back: [], forward: [],
  dialog: null, addEvent: null, failure: null, plan: null, agentPane: null, zoom: null, imageMenu: null, tabs: [], activeTab: null, side: false, changes: false, find: null, jump: null, switcher: false, worktree: false, runs: {}, app: APP_DEFAULTS, summarizing: null, nextTitle: null, usageCards: {}, statsTab: 'tokens', costTick: 0, tasks: null, taskId: null, stats: { updatedAt: null, busy: false, error: null }
}))

const set = useStore.setState
const get = useStore.getState

function patchData(id: string, patch: Partial<SessionData> | ((d: SessionData) => Partial<SessionData>)): void {
  set((s) => {
    const d = s.data[id]
    if (!d) return s
    return { data: { ...s.data, [id]: { ...d, ...(typeof patch === 'function' ? patch(d) : patch) } } }
  })
}

/** Returns the value, or records the failure for the banner and returns undefined. */
export async function run<T>(promise: Promise<Result<T>>): Promise<T | undefined> {
  try {
    const r = await promise
    if (r.ok) return r.value
    set({ failure: { code: r.code, message: r.message } })
  } catch (e) {
    set({ failure: { code: 'failed', message: e instanceof Error ? e.message : String(e) } })
  }
  return undefined
}

function upsert(items: TranscriptItem[], next: TranscriptItem[]): TranscriptItem[] {
  const out = items.slice()
  for (const item of next) {
    let i = out.length - 1
    while (i >= 0 && out[i]!.id !== item.id) i--
    if (i >= 0) out[i] = item
    else out.push(item)
  }
  return out
}

// Events that arrive while a snapshot is loading are replayed on top of it.
const early = new Map<string, AppEvent[]>()

function onEvent(e: AppEvent): void {
  if (e.type === 'sessions') {
    set({ sessions: e.sessions })
    const a = get().activeId
    if (a && e.sessions.find((s) => s.id === a)?.unread) void api.updateSummary(a, { unread: false })
    return
  }
  if (e.type === 'accounts') return set({ accounts: e.accounts })
  if (e.type === 'add-account') return set({ addEvent: e.event })
  if (e.type === 'dictation') return dictationListeners.forEach((listener) => listener(e.event))
  if (e.type === 'cleanup') return set({ cleanup: e.state })
  if (e.type === 'show-session') return select(e.sessionId)
  if (e.type === 'run') {
    const runs = get().runs
    const key = Object.keys(runs).find((one) => runs[one]?.id === e.runId)
    if (key) set({ runs: { ...runs, [key]: { id: e.runId, output: e.output, code: e.code } } })
    return
  }
  if (e.type === 'pty-data' || e.type === 'pty-exit') return ptyEvent(e)
  const id = e.sessionId
  const d = get().data[id]
  if (!d) return
  if (d.loading) { early.get(id)?.push(e); return }
  switch (e.type) {
    case 'items': return patchData(id, { items: upsert(d.items, e.items) })
    case 'delta': {
      let i = d.items.length - 1
      while (i >= 0 && d.items[i]!.id !== e.itemId) i--
      const item = d.items[i]
      if (!item || (item.type !== 'text' && item.type !== 'thinking')) return
      const items = d.items.slice()
      items[i] = { ...item, text: item.text + e.append }
      return patchData(id, { items })
    }
    case 'items-reset': return void load(id)
    case 'pending': return patchData(id, { pending: e.pending })
    case 'queue': return patchData(id, { queue: e.queue })
    case 'context': return patchData(id, { context: e.context })
    case 'config': return patchData(id, { config: e.config })
  }
}

const dictationListeners = new Set<(event: DictationEvent) => void>()
export function onDictation(listener: (event: DictationEvent) => void): () => void { dictationListeners.add(listener); return () => { dictationListeners.delete(listener) } }

// ---------- terminal output ----------
type PtyListener = (chunk: string, exit: number | null) => void
const ptyLog = new Map<string, string>()
const ptyExit = new Map<string, number>()
const ptyListeners = new Map<string, Set<PtyListener>>()
function ptyEvent(e: Extract<AppEvent, { type: 'pty-data' | 'pty-exit' }>): void {
  if (e.type === 'pty-data') {
    ptyExit.delete(e.sessionId)
    ptyLog.set(e.sessionId, ((ptyLog.get(e.sessionId) ?? '') + e.data).slice(-400_000))
    ptyListeners.get(e.sessionId)?.forEach((l) => l(e.data, null))
  } else {
    ptyExit.set(e.sessionId, e.exitCode)
    ptyListeners.get(e.sessionId)?.forEach((l) => l('', e.exitCode))
  }
}
export function watchPty(id: string, listener: PtyListener): () => void {
  const set = ptyListeners.get(id) ?? new Set()
  ptyListeners.set(id, set.add(listener))
  listener(ptyLog.get(id) ?? '', ptyExit.get(id) ?? null)
  return () => { set.delete(listener) }
}

// ---------- actions ----------
export async function boot(): Promise<() => void> {
  const off = api.onEvent(onEvent)
  set({ boot: 'loading', bootError: null })
  try {
    const [r, app] = await Promise.all([api.bootstrap(), api.getApp()])
    if (app.ok) set({ app: app.value })
    if (!r.ok) set({ boot: 'error', bootError: { code: r.code, message: r.message } })
    else {
      const { sessions, accounts, models, defaults, ui } = r.value
      const prefs: UiPrefs = { ...get().prefs, ...(ui && typeof ui === 'object' ? ui : {}) }
      const chosen = accounts.find((a) => a.id === prefs.accountId && a.ready)
      set({ boot: 'ready', sessions, accounts, models, defaults, draftConfig: chosen ? { ...defaults, accountId: chosen.id } : defaults, prefs })
      const last = sessions.find((one) => one.id === prefs.lastId && !one.archived)
      if (last && get().app.restoreChat && !get().activeId) show(last.id)
    }
  } catch (e) {
    set({ boot: 'error', bootError: { code: 'failed', message: e instanceof Error ? e.message : String(e) } })
  }
  return off
}

let saveTimer: ReturnType<typeof setTimeout> | undefined
export function setPrefs(patch: Partial<UiPrefs>): void {
  set((s) => ({ prefs: { ...s.prefs, ...patch } }))
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => void api.saveUiState(get().prefs), 300)
}

function applySnapshot(s: SessionSnapshot): void {
  const id = s.summary.id
  set((st) => ({
    data: { ...st.data, [id]: { loading: false, error: null, items: s.items, hasMoreBefore: s.hasMoreBefore, loadingBefore: false, pending: s.pending, queue: s.queue, context: s.context, config: s.config, mode: s.mode } },
    sessions: st.sessions.some((x) => x.id === id) ? st.sessions : [s.summary, ...st.sessions]
  }))
  const queued = early.get(id) ?? []
  early.delete(id)
  queued.forEach(onEvent)
}

export async function load(id: string): Promise<void> {
  early.set(id, [])
  set((s) => ({ data: { ...s.data, [id]: { ...(s.data[id] ?? emptyData), loading: true, error: null } } }))
  try {
    const r = await api.openSession(id)
    if (r.ok) applySnapshot(r.value)
    else patchData(id, { loading: false, error: { code: r.code, message: r.message } })
  } catch (e) {
    patchData(id, { loading: false, error: { code: 'failed', message: e instanceof Error ? e.message : String(e) } })
  }
}

function reveal(id: string): void {
  const d = get().data[id]
  if (!d || d.error) void load(id)
  if (get().sessions.find((s) => s.id === id)?.unread) void api.updateSummary(id, { unread: false })
}

function show(id: string | null): void {
  set({ activeId: id, view: 'code', failure: null, plan: null, agentPane: null, changes: false, find: null, jump: null, tabs: [], activeTab: null })
  if (get().prefs.lastId !== id) setPrefs({ lastId: id })
  if (id) reveal(id)
}

export function select(id: string | null): void {
  const { activeId, back, view } = get()
  if (id === activeId && view === 'code') return
  if (id !== activeId) set({ back: [...back, activeId].slice(-50), forward: [] })
  show(id)
}
export function goBack(): void {
  const { back, forward, activeId } = get()
  if (!back.length) return
  set({ back: back.slice(0, -1), forward: [...forward, activeId] })
  show(back[back.length - 1]!)
}
export function goForward(): void {
  const { back, forward, activeId } = get()
  if (!forward.length) return
  set({ forward: forward.slice(0, -1), back: [...back, activeId] })
  show(forward[forward.length - 1]!)
}
export function newSession(cwd?: string): void {
  const { defaults, draftConfig, sessions, activeId } = get()
  const current = sessions.find((s) => s.id === activeId)
  const base = draftConfig ?? defaults
  if (base) set({ draftConfig: { ...base, cwd: cwd ?? current?.cwd ?? base.cwd } })
  select(null)
}

export async function loadBefore(id: string): Promise<void> {
  const d = get().data[id]
  if (!d || d.loading || d.loadingBefore || !d.hasMoreBefore || !d.items[0]) return
  patchData(id, { loadingBefore: true })
  const r = await run(api.loadBefore(id, d.items[0].id))
  patchData(id, (cur) => {
    if (!r) return { loadingBefore: false }
    const have = new Set(cur.items.map((i) => i.id))
    return { loadingBefore: false, hasMoreBefore: r.hasMoreBefore, items: [...r.items.filter((i) => !have.has(i.id)), ...cur.items] }
  })
}

/** undefined closes the pane. The plan and the subagent pane share the right side. */
export function openAgent(id: string | null | undefined): void {
  set(id === undefined ? { agentPane: null } : { agentPane: { id }, plan: null, changes: false, side: false })
}
export function openPlan(plan: string | null): void {
  set(plan === null ? { plan } : { plan, agentPane: null, changes: false, side: false })
}

/** Shows a file in the right sidebar, in a tab of its own. */
export async function openFile(path: string, cwd: string): Promise<void> {
  const file = await run(api.openFile(path, cwd))
  if (!file) return
  const tabs = get().tabs
  set({ tabs: tabs.some((one) => one.path === file.path) ? tabs.map((one) => (one.path === file.path ? file : one)) : [...tabs, file], activeTab: file.path, side: true, plan: null, agentPane: null, changes: false })
}
export function closeTab(path: string): void {
  const { tabs, activeTab } = get()
  const at = tabs.findIndex((one) => one.path === path)
  const rest = tabs.filter((one) => one.path !== path)
  set({ tabs: rest, activeTab: activeTab === path ? rest[Math.min(at, rest.length - 1)]?.path ?? null : activeTab })
}
export function toggleSide(): void {
  const { side, plan, agentPane, changes } = get()
  set({ side: !(side || plan !== null || agentPane || changes), plan: null, agentPane: null, changes: false })
}

let webTabs = 0
/** Shows a web page in the right sidebar; a tab already on that address is brought forward. */
export function openWeb(address: string): void {
  let url: URL
  try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(address) ? address : `${/^(localhost|127\.|0\.0\.0\.0|\[::1\])/i.test(address) ? 'http' : 'https'}://${address}`) } catch { return }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return
  if (url.hostname === '0.0.0.0') url.hostname = 'localhost'
  const tabs = get().tabs
  const open = tabs.find((one) => one.kind === 'web' && one.url === url.href)
  const tab: OpenedFile = open ?? { path: `web:${++webTabs}`, name: url.host, kind: 'web', url: url.href, text: null }
  set({ tabs: open ? tabs : [...tabs, tab], activeTab: tab.path, side: true, plan: null, agentPane: null, changes: false })
}
export const openChanges = (): void => set({ changes: true, side: false, plan: null, agentPane: null })

/** Reads in every earlier message of a chat. False if some could not be read. */
export async function loadAll(id: string): Promise<boolean> {
  for (let turn = 0; turn < 2000; turn++) {
    const d = get().data[id]
    if (!d || !d.hasMoreBefore) return !!d
    if (d.loading || d.loadingBefore) { await new Promise((resolve) => setTimeout(resolve, 100)); continue }
    const first = d.items[0]?.id
    await loadBefore(id)
    const now = get().data[id]
    if (now?.hasMoreBefore && !now.loadingBefore && now.items[0]?.id === first) return false
  }
  return false
}
export const jumpTo = (id: string): void => set((s) => ({ jump: { id, n: (s.jump?.n ?? 0) + 1 } }))

/** Opens the image viewer on one image, with the rest of the chat's images to each side. */
export function zoomImage(image: { path: string | null; src: string; name: string; ref?: string | null; inline?: string | null }): void {
  const { activeId, data } = get()
  const chat = activeId ? data[activeId] : undefined
  const cwd = chat?.config?.cwd ?? ''
  const images = chatImages(chat?.items ?? [], cwd)
  const key = imageKey(cwd, { path: image.path, src: image.inline, ref: image.ref })
  const index = images.findIndex((one) => one.key === key)
  const own: GalleryImage = { key, name: image.name, path: image.path, src: image.src, ref: null }
  set({ zoom: index < 0 ? { images: [own], index: 0, cwd, chat: activeId } : { images: images.map((one, i) => (i === index ? { ...one, src: image.src } : one)), index, cwd, chat: activeId } })
}

/** Runs a command shown in the chat; what it prints is kept under `key`. */
export async function runCommand(key: string, command: string, cwd: string): Promise<void> {
  const current = get().runs[key]
  if (current && current.code === null) { await run(api.stopCommand(current.id)); return }
  const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`
  set({ runs: { ...get().runs, [key]: { id, output: '', code: null } } })
  if ((await run(api.runCommand(id, command, cwd))) === undefined) set({ runs: { ...get().runs, [key]: undefined } })
}

export async function remoteControl(sessionId: string, on: boolean): Promise<void> {
  const url = await run(api.setRemoteControl(sessionId, on))
  if (url) set({ dialog: { kind: 'remote', sessionId, url } })
}

export async function deleteSession(id: string): Promise<void> {
  set({ dialog: null })
  if ((await run(api.deleteSession(id))) === undefined) return
  const { activeId, back, forward, data } = get()
  const { [id]: _, ...rest } = data
  set({ data: rest, back: back.filter((one) => one !== id), forward: forward.filter((one) => one !== id), sessions: get().sessions.filter((one) => one.id !== id) })
  if (activeId === id) show(null)
}

export function useForNewSessions(accountId: string): void {
  setPrefs({ accountId })
  const { draftConfig } = get()
  if (draftConfig) set({ draftConfig: { ...draftConfig, accountId } })
}

export const draftKey = (id: string | null): string => id ?? 'new'
export function setDraft(key: string, draft: Draft): void {
  set((s) => ({ drafts: { ...s.drafts, [key]: draft } }))
}

/** Sends a prompt, creating the session first when there is none. Returns false if nothing was sent. */
export async function send(text: string, attachments: Attachment[]): Promise<boolean> {
  let id = get().activeId
  set({ failure: null })
  if (!id) {
    let config = get().draftConfig
    if (!config) return false
    if (get().worktree) {
      const folder = await run(api.createWorktree(config.cwd))
      if (folder === undefined) return false
      config = { ...config, cwd: folder }
      set({ worktree: false })
    }
    const snapshot = await run(api.createSession(config))
    if (!snapshot) return false
    applySnapshot(snapshot)
    id = snapshot.summary.id
    const { new: card, ...cards } = get().usageCards
    const { nextTitle } = get()
    set({ activeId: id, back: [...get().back, null], usageCards: { ...cards, [id]: card }, nextTitle: null })
    setPrefs({ lastId: id })
    if (nextTitle) await api.updateSummary(id, { title: nextTitle })
    const ok = (await run(api.send(id, text, attachments))) !== undefined
    if (!ok) setDraft(id, { text, attachments })
    setDraft('new', { text: '', attachments: [] })
    return ok
  }
  return (await run(api.send(id, text, attachments))) !== undefined
}

export async function configure(patch: Partial<Omit<SessionConfig, 'cwd'>>): Promise<void> {
  const { activeId: id, draftConfig, dialog } = get()
  if (patch.permissionMode === 'bypassPermissions' && dialog?.kind !== 'bypass') {
    set({ dialog: { kind: 'bypass', confirm: () => { void configure(patch); set({ dialog: null }) } } })
    return
  }
  if (!id) {
    if (draftConfig) set({ draftConfig: { ...draftConfig, ...patch } })
    return
  }
  const r = await api.setConfig(id, patch)
  if (r.ok) patchData(id, { config: r.value })
  else if (r.code === 'account-mismatch' && patch.accountId) set({ dialog: { kind: 'switch-account', sessionId: id, patch, accountId: patch.accountId } })
  else set({ failure: { code: r.code, message: r.message } })
}
export async function confirmSwitch(id: string, patch: Partial<Omit<SessionConfig, 'cwd'>>): Promise<void> {
  set({ dialog: null })
  const config = await run(api.setConfig(id, patch, true))
  if (config) patchData(id, { config })
}

export async function switchMode(id: string, mode: 'ui' | 'cli'): Promise<void> {
  set({ failure: null })
  const snapshot = await run(api.setMode(id, mode))
  if (snapshot) applySnapshot(snapshot)
}

export async function setApp(patch: Partial<AppSettings>): Promise<void> {
  const before = get().app
  set({ app: { ...before, ...patch } })
  const saved = await run(api.setApp(patch))
  set({ app: saved ?? before })
}

/** Has Claude sum the chat up, then opens a new one with that as its first message, ready to add to and send. */
export async function continueFresh(id: string): Promise<void> {
  const { summarizing, sessions, data, draftConfig } = get()
  if (summarizing) return
  set({ summarizing: id, failure: null })
  const text = await run(api.summarize(id))
  set({ summarizing: null })
  if (!text) return
  const config = get().data[id]?.config ?? data[id]?.config ?? draftConfig
  const old = get().drafts.new
  const name = (sessions.find((one) => one.id === id)?.title ?? 'Chat').replace(/ \(continued\)$/, '')
  set({ draftConfig: config, nextTitle: `${name} (continued)` })
  setDraft('new', { text: `${text}\n\n${old?.text ?? ''}`, attachments: old?.attachments ?? [] })
  select(null)
}

/** Shows the last page at once, then makes a new one if it is older than `olderThan`. */
export async function refreshStats(olderThan = 0): Promise<void> {
  if (get().stats.busy) return
  set({ stats: { ...get().stats, busy: true, error: null } })
  let { updatedAt } = get().stats
  if (updatedAt === null) {
    const last = await api.getStats()
    if (last.ok && last.value) set({ stats: { updatedAt: (updatedAt = last.value), busy: true, error: null } })
  }
  if (updatedAt !== null && Date.now() - updatedAt < olderThan) { set({ stats: { updatedAt, busy: false, error: null } }); return }
  const made = await api.refreshStats()
  set({ stats: made.ok ? { updatedAt: made.value, busy: false, error: null } : { updatedAt, busy: false, error: made.message } })
}

export const showUsage = (key: string, accountId: string): void => set((s) => ({ usageCards: { ...s.usageCards, [key]: { at: Date.now(), accountId } } }))
export const closeUsage = (key: string): void => set((s) => ({ usageCards: { ...s.usageCards, [key]: undefined } }))

export const openTask = (id: string | null): void => set({ view: 'scheduled', taskId: id })
export async function loadTasks(): Promise<void> {
  const r = await api.listTasks()
  if (r.ok && JSON.stringify(r.value) !== JSON.stringify(get().tasks)) set({ tasks: r.value })
  else if (!r.ok && !get().tasks) set({ tasks: [] })
}
