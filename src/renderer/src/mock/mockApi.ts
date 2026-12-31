import { APP_DEFAULTS } from '@shared/app'
import type { Api, AppEvent, ContextUsage, ErrorCode, PendingRequest, Result, SessionConfig, SessionSnapshot, TranscriptItem } from '@shared/types'
import { accounts as seedAccounts, models, PICTURE, ROOT, sessions as seed, type MockSession } from './data'

const ok = <T>(value: T): Promise<Result<T>> => Promise.resolve({ ok: true, value })
const fail = <T>(code: ErrorCode, message = ''): Promise<Result<T>> => Promise.resolve({ ok: false, code, message })
const clone = <T>(v: T): T => structuredClone(v)
const MAX = 1_000_000

export function createMockApi(): Api {
  const listeners = new Set<(e: AppEvent) => void>()
  const emit = (e: AppEvent): void => listeners.forEach((l) => l(clone(e)))
  let accounts = clone(seedAccounts)
  const store = new Map(seed.map((s) => [s.summary.id, clone(s)]))
  const configs = new Map<string, SessionConfig>()
  const queues = new Map<string, SessionSnapshot['queue']>()
  const timers = new Map<string, ReturnType<typeof setInterval>>()
  let autoCompact = 400_000
  let app = { ...APP_DEFAULTS }
  let cli = JSON.stringify({ model: 'opus', cleanupPeriodDays: 365, autoCompactWindow: 400_000, permissions: { allow: ['Bash(npm test)', 'Read'] }, hooks: { Stop: [] } }, null, 2)
  const cliFile = () => ok({ path: '/Users/me/.claude/settings.json', text: cli })
  let pendingLabel = ''
  let n = 0

  const config = (s: MockSession): SessionConfig => {
    let c = configs.get(s.summary.id)
    if (!c) configs.set(s.summary.id, (c = { cwd: s.summary.cwd, accountId: s.summary.accountId ?? 'personal', model: 'sonnet', effort: 'medium', permissionMode: s.summary.id === 'plan' ? 'plan' : 'default' }))
    return c
  }
  const context = (s: MockSession): ContextUsage => {
    const total = s.contextTokens ?? 48_000
    return { model: config(s).model, totalTokens: total, maxTokens: MAX, autoCompactThreshold: autoCompact, categories: [
      { id: 'system', name: 'System prompt', tokens: 4_200, kind: 'used' }, { id: 'tools', name: 'System tools', tokens: 12_800, kind: 'used' },
      { id: 'mcp', name: 'MCP tools', tokens: 9_100, kind: 'deferred' }, { id: 'memory', name: 'Memory files', tokens: 2_300, kind: 'used' },
      { id: 'messages', name: 'Messages', tokens: total - 19_300, kind: 'used' }, { id: 'free', name: 'Free space', tokens: MAX - total - 33_000, kind: 'free' },
      { id: 'buffer', name: 'Autocompact buffer', tokens: 33_000, kind: 'buffer' }] }
  }
  const snapshot = (s: MockSession): SessionSnapshot => clone({ summary: s.summary, config: config(s), items: s.items, hasMoreBefore: !!s.older?.length, pending: s.pending ?? [], queue: queues.get(s.summary.id) ?? [], context: context(s), mode: s.mode ?? 'ui' })
  const summaries = (): void => emit({ type: 'sessions', sessions: [...store.values()].map((s) => s.summary) })
  const put = (s: MockSession, items: TranscriptItem[]): void => {
    for (const item of items) {
      const i = s.items.findIndex((x) => x.id === item.id)
      if (i < 0) s.items.push(item); else s.items[i] = item
    }
    emit({ type: 'items', sessionId: s.summary.id, items })
  }
  const setStatus = (s: MockSession, status: MockSession['summary']['status']): void => { s.summary.status = status; summaries() }

  const finish = (s: MockSession, interrupted: boolean): void => {
    const id = s.summary.id
    clearInterval(timers.get(id))
    put(s, s.items.flatMap((i): TranscriptItem[] => i.type === 'tool' && i.state === 'running' ? [{ ...i, state: interrupted ? 'denied' : 'done', endedAt: Date.now() }]
      : i.type === 'text' && i.streaming ? [{ ...i, streaming: false }] : []))
    const since = s.items.slice(s.items.map((i) => i.type).lastIndexOf('turn-end') + 1)
    put(s, [{ id: `turn:${since.find((i) => i.type === 'user')?.id ?? ++n}`, at: Date.now(), parentAgentId: null, type: 'turn-end', durationMs: 2400, chatTokens: 820, agentTokens: 0, chatCost: 0.01, agentCost: 0, interrupted }])
    setStatus(s, 'idle')
    if (interrupted) { // the queue stays, paused; a prompt being sent comes back under a new id
      const back = (queues.get(id) ?? []).map((p) => (p.sending ? { ...p, id: `q${++n}`, sending: false } : p))
      queues.set(id, back)
      emit({ type: 'queue', sessionId: id, queue: back })
      return
    }
    const q = queues.get(id) ?? []
    const next = q.shift()
    emit({ type: 'queue', sessionId: id, queue: q })
    if (next) deliver(id, next.text, next.attachments, next.id)
  }

  const answer = (s: MockSession, requestId: string): void => {
    s.pending = (s.pending ?? []).filter((p: PendingRequest) => p.requestId !== requestId)
    emit({ type: 'pending', sessionId: s.summary.id, pending: s.pending })
    if (!s.pending.length) { setStatus(s, 'running'); setTimeout(() => finish(s, false), 1500) }
  }

  // A queued prompt keeps its id as a message, as the backend does.
  let sendingAs: string | null = null
  const deliver = (id: string, text: string, attachments: Parameters<Api['send']>[2], promptId: string): void => {
    sendingAs = promptId
    void api.send(id, text, attachments)
  }

  const api: Api = {
    bootstrap: () => ok(clone({ sessions: [...store.values()].map((s) => s.summary), accounts, models, defaults: { cwd: `${ROOT}/chatstatus`, accountId: 'personal', model: 'sonnet', effort: 'medium', permissionMode: 'default' } as SessionConfig, ui: JSON.parse(localStorage.getItem('mock-ui') ?? 'null') })),
    saveUiState: (ui) => { localStorage.setItem('mock-ui', JSON.stringify(ui)); return ok(null) },
    openSession: async (id) => {
      const s = store.get(id)
      await new Promise((r) => setTimeout(r, 60))
      if (!s) return fail('invalid', 'No such session.')
      if (s.fail) return fail(s.fail, s.fail === 'failed' ? 'The transcript file could not be parsed (line 212).' : '')
      return ok(snapshot(s))
    },
    loadBefore: async (id) => {
      await new Promise((r) => setTimeout(r, 200))
      const s = store.get(id)!
      const items = s.older?.splice(-200) ?? []
      s.items.unshift(...items)
      return ok(clone({ items, hasMoreBefore: !!s.older?.length }))
    },
    createSession: (c) => {
      if (accounts.find((a) => a.id === c.accountId)?.ready === false) return fail('account-not-ready')
      const id = `new${++n}`
      const s: MockSession = { summary: { id, title: 'New session', cwd: c.cwd, updatedAt: Date.now(), status: 'idle', unread: false, pinned: false, archived: false, accountId: c.accountId, scheduledTask: null, run: null, projectThread: false, parentId: null, tags: [], later: [], limit: null, externallyOpen: false, remoteUrl: null }, items: [], contextTokens: 19_300 }
      store.set(id, s)
      configs.set(id, clone(c))
      summaries()
      return ok(snapshot(s))
    },
    updateSummary: (id, patch) => { Object.assign(store.get(id)!.summary, patch); summaries(); return ok(null) },
    setConfig: (id, patch, confirm) => {
      const s = store.get(id)!
      const c = config(s)
      if (patch.accountId && patch.accountId !== s.summary.accountId && !confirm && s.items.length) return fail('account-mismatch')
      Object.assign(c, patch)
      if (patch.accountId) s.summary.accountId = patch.accountId
      return ok(clone(c))
    },
    send: (id, text, attachments) => {
      const s = store.get(id)!
      if (s.summary.externallyOpen) return fail('open-elsewhere')
      if (s.summary.status !== 'idle' && s.summary.status !== 'error') {
        const q = [...(queues.get(id) ?? []), { id: `q${++n}`, text, attachments }]
        queues.set(id, q)
        emit({ type: 'queue', sessionId: id, queue: q })
        return ok(null)
      }
      if (s.summary.title === 'New session') s.summary.title = text.slice(0, 48)
      put(s, [{ id: sendingAs ?? `m${++n}`, at: Date.now(), parentAgentId: null, type: 'user', text, attachments }])
      sendingAs = null
      setStatus(s, 'running')
      const itemId = `m${++n}`
      const words = (text === '/compact' ? 'Compacted the conversation.' : 'This is the mock reply. It streams a few words at a time so the running state, the stop button and queued prompts can all be tried.').split(/(?<= )/)
      put(s, [{ id: itemId, at: Date.now(), parentAgentId: null, type: 'text', text: '', streaming: true, model: 'sonnet' }])
      timers.set(id, setInterval(() => {
        const word = words.shift()
        if (word === undefined) return finish(s, false)
        const item = s.items.find((i) => i.id === itemId)
        if (item?.type === 'text') item.text += word
        emit({ type: 'delta', sessionId: id, itemId, append: word })
      }, 120))
      return ok(null)
    },
    sendQueuedNow: async (id, promptId) => {
      const s = store.get(id)!
      const q = queues.get(id) ?? []
      const next = q.find((p) => p.id === promptId)
      if (!next) return fail('invalid', 'That prompt is no longer queued.')
      if (/fail/i.test(next.text)) return fail('failed', 'The mock could not hand this over.')
      const busy = s.summary.status !== 'idle' && s.summary.status !== 'error'
      const publish = (list: typeof q): void => { queues.set(id, list); emit({ type: 'queue', sessionId: id, queue: list }) }
      if (busy) {
        publish(q.map((p) => (p === next ? { ...p, sending: true } : p)))
        setTimeout(() => {
          if (!queues.get(id)?.some((p) => p.id === next.id && p.sending)) return
          put(s, [{ id: next.id, at: Date.now(), parentAgentId: null, type: 'user', text: next.text, attachments: next.attachments }])
          publish(queues.get(id)!.filter((p) => p.id !== next.id))
        }, 2500)
      } else {
        publish(q.filter((p) => p !== next))
        deliver(id, next.text, next.attachments, next.id)
      }
      return ok(null)
    },
    interrupt: (id) => { finish(store.get(id)!, true); return ok(null) },
    reply: (id, requestId) => { answer(store.get(id)!, requestId); return ok(null) },
    setQueue: (id, queue) => { queues.set(id, queue); emit({ type: 'queue', sessionId: id, queue }); return ok(null) },
    refreshContext: (id) => { const c = context(store.get(id)!); emit({ type: 'context', sessionId: id, context: c }); return ok(c) },
    listCommands: () => ok(['compact', 'config', 'context', 'clear', 'review', 'init', 'model', 'impeccable', 'canvas-design', 'design:design-critique', 'docs:google-workspace'].map((name) => ({ name, description: `Run the ${name} command`, argumentHint: '' }))),
    openClaude: () => ok(null),
    getUsage: () => {
      const now = Date.now(), day = new Date().setHours(0, 0, 0, 0), resetsAt = now + 132 * 60_000
      return ok({ readings: [[now - 100 * 60_000, 0.12, resetsAt]], activity: Array.from({ length: 160 }, (_, i): [number, number] => [now - (160 - i) * 60_000, i % 40 < 14 ? 9000 + (i % 7) * 4000 : 0]),
        days: [2.1e6, 3.4e6, 0.9e6, 0, 4.6e6, 3.8e6, 1.7e6].map((n, i): [number, number] => [day - (6 - i) * 86_400_000, n]) })
    },
    getCosts: async (days) => {
      await new Promise((done) => setTimeout(done, 400))
      const day = new Date().setHours(0, 0, 0, 0)
      return ok(Array.from({ length: Math.min(days, 19) }, (_, i) => i).flatMap((i) => [['claude-opus-5-6', 9], ['claude-sonnet-5-6', 5], ['claude-haiku-5-5', 0.2]].map(([model, by]) => {
        const n = Number(by) * (1 + ((i * 7) % 5) / 2)
        return { day: day - i * 86_400_000, model: String(model), tokens: 1e6, cost: [n * 0.03, n * 0.42, n * 0.3, n * 0.25, 0] }
      })))
    },
    getChatCosts: () => ok({}),
    continueNow: () => ok(null),
    setAutoContinue: () => ok(null),
    sendLater: () => ok(null),
    cancelLater: () => ok(null),
    getInbox: () => ok([]),
    listDir: () => ok([]),
    masterRecap: () => ok({ at: Date.now(), overview: '', items: [], cost: 0 }),
    masterRoute: () => ok({ sessionId: null, cwd: '', reason: '', cost: 0 }),
    getCleanup: () => ok({ running: false, done: 0, total: 0, error: null, scannedAt: null, cost: 0, ratings: [] }),
    scanCleanup: () => ok(null),
    stopCleanup: () => ok(null),
    listTasks: () => ok([{ id: 'check-build-status', name: 'Check build status', description: 'Looks at the last build and reports failures', cron: '17 8-20/2 * * *', enabled: true, cwd: '/Users/me/Documents/website', permissionMode: 'auto', allowed: [], lateMs: 5.9 * 60_000,
      instructions: 'Check whether the last build passed.\n\nIf it failed, read the log and say why.\n\nNever change or delete anything.' }]),
    getStats: () => ok(1_798_500_000_000),
    refreshStats: async () => { await new Promise((done) => setTimeout(done, 4000)); return ok(Date.now()) },
    suggestFiles: (_cwd, q) => ok(['src/App.tsx', 'src/Keypad.tsx', 'src/useKeys.ts', 'tests/keys.test.ts', 'README.md', 'package.json'].filter((f) => f.toLowerCase().includes(q.toLowerCase()))),
    setMode: (id, mode) => {
      const s = store.get(id)!
      if (s.summary.status !== 'idle') return fail('busy')
      s.mode = mode
      if (mode === 'cli') setTimeout(() => emit({ type: 'pty-data', sessionId: id, data: '\r\n\x1b[38;5;173m●\x1b[0m Mock terminal. Type and press Enter; "exit" ends it.\r\n\r\n> ' }), 100)
      return ok(snapshot(s))
    },
    ptyWrite: (id, data) => {
      if (data === '\r') {
        emit({ type: 'pty-data', sessionId: id, data: '\r\n> ' })
      } else if (data === '\x04') emit({ type: 'pty-exit', sessionId: id, exitCode: 0 })
      else emit({ type: 'pty-data', sessionId: id, data })
    },
    ptyResize: () => {},
    addAccount: (label) => {
      pendingLabel = label
      setTimeout(() => emit({ type: 'add-account', event: { phase: 'waiting-browser' } }), 50)
      setTimeout(() => emit({ type: 'add-account', event: { phase: 'need-code' } }), 1500)
      return ok(null)
    },
    submitAccountCode: (code) => {
      if (code === 'bad') emit({ type: 'add-account', event: { phase: 'error', message: 'That code was not accepted.' } })
      else {
        const account = { id: `acc${++n}`, label: pendingLabel, kind: 'token' as const, ready: true, usage: null }
        accounts = [...accounts, account]
        emit({ type: 'accounts', accounts })
        emit({ type: 'add-account', event: { phase: 'done', account } })
      }
      return ok(null)
    },
    cancelAddAccount: () => ok(null),
    renameAccount: (id, label) => { accounts = accounts.map((a) => (a.id === id ? { ...a, label } : a)); emit({ type: 'accounts', accounts }); return ok(null) },
    removeAccount: (id) => { accounts = accounts.filter((a) => a.id !== id); emit({ type: 'accounts', accounts }); return ok(null) },
    getAutoCompact: () => ok({ global: autoCompact, perModel: {} }),
    setAutoCompact: (tokens) => { if (tokens < 100_000) return fail('invalid'); autoCompact = tokens; return ok(null) },
    pickFolder: () => ok(`${ROOT}/picked-folder`),
    pickFiles: () => ok([{ name: 'notes.md', path: `${ROOT}/chatstatus/notes.md`, mediaType: 'text/markdown' }]),
    readImage: (path) => (path.endsWith('preview.svg') ? ok(PICTURE) : fail('failed', 'File not found')),
    quickLook: () => ok(null),
    getApp: () => ok(app),
    setApp: (patch) => ok((app = { ...app, ...patch })),
    testNotification: () => ok(null),
    playSound: () => ok(null),
    getCliSettings: cliFile,
    setCliSetting: (key, value) => {
      const data = JSON.parse(cli), parts = key.split('.'), last = parts.pop()!
      const at = parts.reduce((o, p) => (o[p] ??= {}), data)
      if (value === null) delete at[last]; else at[last] = value
      cli = JSON.stringify(data, null, 2)
      return cliFile()
    },
    saveCliSettings: (text) => { cli = text; return cliFile() },
    trimChat: async (_id, { images }) => { await new Promise((r) => setTimeout(r, 200)); return ok({ outputs: 34, images: images ? 12 : 0, tokens: images ? 104_000 : 86_000 }) },
    undoTrim: () => ok(null),
    canUndoTrim: () => ok(false),
    summarize: async () => { await new Promise((r) => setTimeout(r, 1200)); return ok('This continues an earlier chat. Its summary:\n\n- Keyboard support was added to the calculator.\n- Next: test the Enter key.') },
    startDictation: () => {
      const say = (ms: number, event: Extract<AppEvent, { type: 'dictation' }>['event']): void => void setTimeout(() => emit({ type: 'dictation', event }), ms)
      say(50, { phase: 'ready' }); say(300, { phase: 'partial', text: 'Please fix the' }); say(600, { phase: 'final', text: 'Please fix the login page.' })
      return ok(null)
    },
    dictationAudio: () => {},
    stopDictation: (cancel) => { if (!cancel) setTimeout(() => emit({ type: 'dictation', event: { phase: 'done' } }), 50); return ok(null) },
    dictationLanguages: () => ok(['en-US', 'en-GB', 'fr-FR', 'ja-JP']),
    loadImage: async () => { await new Promise((r) => setTimeout(r, 300)); return ok(PICTURE) },
    saveImage: () => ok(true),
    openImage: () => ok(null),
    deleteSession: (id) => { store.delete(id); summaries(); return ok(null) },
    setRemoteControl: (id, on) => { const url = on ? 'https://claude.ai/code/session_mock' : null; store.get(id)!.summary.remoteUrl = url; summaries(); return ok(url) },
    openFile: (path) => ok({ path, name: path.split('/').pop()!, kind: 'text' as const, url: null, text: 'Example file\n' }),
    openInBrowser: () => ok(null),
    searchChats: () => ok([]),
    gitInfo: () => ok({ branch: 'main', pr: null }),
    createWorktree: (cwd) => ok(cwd),
    saveText: () => ok(true),
    runCommand: () => ok(null),
    stopCommand: () => ok(null),
    showInFinder: () => ok(null),
    fileSizes: (paths) => ok(paths.map((path) => (path.includes('gone') ? null : 48_213))),
    openExternal: (url) => { console.info('openExternal', url); return ok(null) },
    onEvent: (l) => { listeners.add(l); return () => { listeners.delete(l) } }
  }
  return api
}
