import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AppEvent, Result, SessionConfig, TranscriptItem } from '@shared/types'
import { Backend } from '../src/main/backend'
import { projectFolder } from '../src/main/sessions/index'
import { isSameProcess, processInfo } from '../src/main/sessions/processes'
import { withoutClocks } from './helpers'

const FAKE = fileURLToPath(new URL('./fake-claude.mjs', import.meta.url))
const flip = (bytes: Buffer): Buffer => Buffer.from([...bytes].map((byte) => byte ^ 0x5a))
const vault = { available: () => true, encrypt: (text: string) => flip(Buffer.from(text)), decrypt: (data: Buffer) => flip(data).toString() }

let home: string
let work: string
let events: AppEvent[]
let backend: Backend
const userData = () => join(home, 'userData')
const make = (): Backend => new Backend({ home, userData: userData(), vault, path: `${dirname(process.execPath)}:/usr/bin:/bin`, emit: (event) => events.push(structuredClone(event)) })

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'remake-')))
  work = join(home, 'work')
  mkdirSync(work)
  mkdirSync(join(home, '.local/bin'), { recursive: true })
  mkdirSync(join(home, '.claude/projects'), { recursive: true })
  symlinkSync(FAKE, join(home, '.local/bin/claude'))
  events = []
  backend = make()
})
afterEach(async () => { await backend.stop(); rmSync(home, { recursive: true, force: true }) })

const value = <T>(result: Result<T>): T => { if (!result.ok) throw new Error(`${result.code}: ${result.message}`); return result.value }
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function until<T>(check: () => T | undefined | false | null, ms = 8000): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end;) { const found = check(); if (found) return found; await pause(10) }
  throw new Error('timed out')
}
const config = (patch: Partial<SessionConfig> = {}): SessionConfig => ({ cwd: work, accountId: 'login', model: 'fake', effort: null, permissionMode: 'default', ...patch })
const create = async (patch?: Partial<SessionConfig>): Promise<string> => value(await backend.api.createSession(config(patch))).summary.id
const open = async (id: string) => value(await backend.api.openSession(id))
const send = async (id: string, text: string) => value(await backend.api.send(id, text, []))
const launches = (): { pid: number; args: string[]; env: Record<string, string> }[] => existsSync(join(home, 'launches.jsonl')) ? readFileSync(join(home, 'launches.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []
const inner = (id: string) => (backend as any).sessions.get(id)
const idle = async (id: string, status = 'idle') => { await until(() => inner(id)?.status === status); return open(id) }
const texts = (items: TranscriptItem[]) => items.flatMap((item) => (item.type === 'user' || item.type === 'text' || item.type === 'notice' ? [`${item.type}: ${item.text}`] : []))
const pending = (id: string): Promise<any> => until(() => inner(id)?.pending[0])

describe('a turn', () => {
  it('starts no process before the first prompt, then streams, and matches the transcript afterwards', async () => {
    const id = await create()
    expect(launches()).toHaveLength(0)
    await send(id, 'one two three four five six')
    const live = await idle(id)
    expect(texts(live.items)).toEqual(['user: one two three four five six', 'text: You said: one two three four five six'])
    expect(live.summary).toMatchObject({ title: 'one two three four five', accountId: 'login', unread: false })
    expect(launches()[0]!.args).toEqual(['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--replay-user-messages', '--permission-prompt-tool', 'stdio', '--forward-subagent-text',
      '--thinking-display', 'summarized', '--permission-mode', 'default', '--model', 'fake', '--mcp-config', '{"mcpServers":{"app":{"type":"sdk","name":"app"}}}', '--allowedTools', 'mcp__app__SendUserFile,mcp__app__read_chat', '--session-id', id])
    // What the UI built from events alone equals the snapshot.
    const built = new Map<string, any>()
    for (const event of events) {
      if (event.type === 'items') for (const item of event.items) built.set(item.id, item)
      if (event.type === 'delta') built.get(event.itemId).text += event.append
    }
    expect([...built.values()]).toEqual(live.items)
    await backend.stop()
    backend = make()
    const past = await open(id)
    expect(withoutClocks(past.items)).toEqual(withoutClocks(live.items))
    expect(launches()).toHaveLength(1) // opening history starts nothing
  })
  it('reuses the process, then resumes the same session after a restart', async () => {
    const id = await create()
    await send(id, 'a'); await idle(id)
    await send(id, 'b'); await idle(id)
    expect(launches()).toHaveLength(1)
    await backend.stop(); backend = make()
    await send(id, 'c'); await idle(id)
    expect(launches()[1]!.args.slice(-2)).toEqual(['--resume', id])
  })
  it('gives the child only allowlisted variables', async () => {
    const extra = { ANTHROPIC_API_KEY: 'must-not-pass', CLAUDE_CODE_CHILD_SESSION: '1', AI_AGENT: 'x' }
    const before = Object.fromEntries(Object.keys(extra).map((key) => [key, process.env[key]]))
    Object.assign(process.env, extra)
    try {
      const id = await create()
      await send(id, 'a'); await idle(id)
      const { env } = launches()[0]!
      expect(Object.keys(env).filter((key) => /^(CLAUDE|ANTHROPIC|AI_AGENT)/.test(key))).toEqual(['CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING', 'CLAUDE_CODE_ENABLE_TODO_TOOLS', 'CLAUDE_CODE_ENABLE_TASKS'])
      expect(env.ENABLE_CLAUDEAI_MCP_SERVERS).toBe('false')
    } finally { for (const [key, old] of Object.entries(before)) if (old === undefined) delete process.env[key]; else process.env[key] = old }
  })
  it('reports context, usage, models and commands', async () => {
    const id = await create()
    await send(id, 'a'); await idle(id)
    await until(() => events.find((event) => event.type === 'context'))
    expect(value(await backend.api.bootstrap()).models).toEqual([{ value: 'fake', displayName: 'Fake', description: 'd', efforts: ['low', 'high'] }])
    const login = () => (backend as any).accounts.list()[0]
    await until(() => login().usage?.fiveHour?.utilization === 0.305)
    expect(login().usage.sevenDay).toEqual({ utilization: 0.5, resetsAt: 1800500000000 })
    expect(value(await backend.api.listCommands(id, work))[0]!.name).toBe('compact')
  })
  it('shows a crash and recovers', async () => {
    const id = await create()
    await send(id, 'crash')
    expect(texts((await idle(id, 'error')).items).at(-1)).toMatch(/notice: Claude Code stopped unexpectedly \(code 3\)/)
    await send(id, 'again'); await idle(id)
  })
})

describe('the list', () => {
  const transcript = (first: string, extra: object = {}): string => {
    const id = randomUUID()
    const folder = join(home, '.claude/projects', projectFolder(work))
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, `${id}.jsonl`), JSON.stringify({ type: 'user', uuid: randomUUID(), cwd: work, sessionId: id, timestamp: new Date().toISOString(), message: { role: 'user', content: first }, ...extra }) + '\n')
    return id
  }
  const listed = async (id: string) => value(await backend.api.bootstrap()).sessions.find((one) => one.id === id)
  it('names the task of a scheduled run, but not of a chat that only mentions one', async () => {
    const run = transcript('<scheduled-task name="check-mail" file="/x/SKILL.md">\nGo.\n</scheduled-task>')
    const chat = transcript('what is <scheduled-task name="check-mail"> for?')
    expect((await listed(run))?.scheduledTask).toBe('check-mail')
    expect((await listed(chat))?.scheduledTask).toBeNull()
  })
  it('tells the worker threads of a project from chats', async () => {
    const [thread, chat] = [transcript('<wake reason="mention">', { projectsSession: true }), transcript('<wake reason="mention"> what is this?')]
    expect([(await listed(thread))?.projectThread, (await listed(chat))?.projectThread]).toEqual([true, false])
  })
  it('takes over what is archived in the Claude app, until it is changed here', async () => {
    const [old, open] = [transcript('old one'), transcript('open one')]
    const folder = join(home, 'Library/Application Support/Claude/claude-code-sessions/a/b')
    mkdirSync(folder, { recursive: true })
    const file = join(folder, 'local_1.json')
    writeFileSync(file, JSON.stringify({ cliSessionId: old, isArchived: true }))
    writeFileSync(join(folder, 'local_2.json'), JSON.stringify({ cliSessionId: open, isArchived: false }))
    expect([(await listed(old))?.archived, (await listed(open))?.archived]).toEqual([true, false])
    value(await backend.api.updateSummary(old, { archived: false }))
    expect((await listed(old))?.archived).toBe(false)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ cliSessionId: old, isArchived: false })
  })
  it('knows which chat a side chat came from, unless it was detached there', async () => {
    const [main, side, loose] = [transcript('main one'), transcript('side one'), transcript('detached one')]
    const folder = join(home, 'Library/Application Support/Claude/claude-code-sessions/a/b')
    mkdirSync(folder, { recursive: true })
    const spawnedFrom = { sessionId: 'local_1', sideSession: true }
    writeFileSync(join(folder, 'local_1.json'), JSON.stringify({ sessionId: 'local_1', cliSessionId: main }))
    writeFileSync(join(folder, 'local_2.json'), JSON.stringify({ sessionId: 'local_2', cliSessionId: side, spawnedFrom }))
    writeFileSync(join(folder, 'local_3.json'), JSON.stringify({ sessionId: 'local_3', cliSessionId: loose, spawnedFrom, lineageDetached: true }))
    expect([(await listed(main))?.parentId, (await listed(side))?.parentId, (await listed(loose))?.parentId]).toEqual([null, main, null])
  })
  it('keeps a new name in the transcript and in the Claude app, and takes a later one from there', async () => {
    const id = transcript('some first prompt')
    const folder = join(home, 'Library/Application Support/Claude/claude-code-sessions/a/b')
    mkdirSync(folder, { recursive: true })
    const file = join(folder, 'local_abc.json')
    writeFileSync(file, JSON.stringify({ cliSessionId: id, title: 'Old name', titleSource: 'auto', keep: 1 }))
    value(await backend.api.bootstrap())
    value(await backend.api.updateSummary(id, { title: 'My name' }))
    expect((await listed(id))?.title).toBe('My name')
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ title: 'My name', titleSource: 'user', keep: 1 })
    expect(readFileSync(join(home, '.claude/projects', projectFolder(work), `${id}.jsonl`), 'utf8')).toContain('"customTitle":"My name"')
    writeFileSync(file, JSON.stringify({ cliSessionId: id, title: 'Renamed there', titleSource: 'user', titleSetAtMs: Date.now() + 1000 }))
    await backend.stop()
    backend = make()
    expect((await listed(id))?.title).toBe('Renamed there')
  })
  it('deletes a chat here and in the Claude app, keeping the transcript in the trash', async () => {
    const id = transcript('delete me')
    const folder = join(home, 'Library/Application Support/Claude/claude-code-sessions/a/b')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'local_abc.json'), JSON.stringify({ cliSessionId: id }))
    value(await backend.api.bootstrap())
    value(await backend.api.deleteSession(id))
    expect(await listed(id)).toBeUndefined()
    expect(readdirSync(folder)).toEqual(['deleted_abc'])
    expect(readdirSync(join(userData(), 'trash'))).toHaveLength(1)
  })
})

describe('scheduled tasks', () => {
  it('come from the Claude app, with how each run went, until a run is opened here', async () => {
    const id = randomUUID()
    const [transcripts, desktop, skill] = [join(home, '.claude/projects', projectFolder(work)), join(home, 'Library/Application Support/Claude/claude-code-sessions/a/b'), join(home, '.claude/scheduled-tasks/mail')]
    for (const folder of [transcripts, desktop, skill]) mkdirSync(folder, { recursive: true })
    writeFileSync(join(transcripts, `${id}.jsonl`), JSON.stringify({ type: 'user', uuid: randomUUID(), cwd: work, sessionId: id, timestamp: new Date().toISOString(), message: { role: 'user', content: '<scheduled-task name="mail">go' } }) + '\n')
    writeFileSync(join(skill, 'SKILL.md'), '---\nname: mail\ndescription: Reads mail\n---\n\nRead it.\n')
    writeFileSync(join(desktop, 'local_1.json'), JSON.stringify({ cliSessionId: id, scheduledTaskId: 'mail', createdAt: 5, lastActivityAt: 9 }))
    writeFileSync(join(desktop, 'scheduled-tasks.json'), JSON.stringify({ scheduledTasks: [{ id: 'mail', displayName: 'Mail', cronExpression: '0 9 * * *', enabled: true, filePath: join(skill, 'SKILL.md'), cwd: work, permissionMode: 'auto', lastRunAt: '2026-12-29T04:22:54Z', lastScheduledFor: '2026-12-29T04:17:00Z' }] }))
    const summary = async () => value(await backend.api.bootstrap()).sessions.find((one) => one.id === id)
    expect(await summary()).toMatchObject({ scheduledTask: 'mail', run: { at: 5, error: null }, unread: true })
    expect(value(await backend.api.listTasks())).toMatchObject([{ id: 'mail', name: 'Mail', description: 'Reads mail', instructions: 'Read it.', lateMs: 354_000, permissionMode: 'auto' }])
    value(await backend.api.updateSummary(id, { unread: false }))
    expect((await summary())?.unread).toBe(false)
  })
})

describe('slash commands', () => {
  it('lists those of a folder before a chat exists, and saves nothing', async () => {
    expect(value(await backend.api.listCommands(null, work)).map((one) => one.name)).toEqual(['compact'])
    expect(value(await backend.api.bootstrap()).sessions).toEqual([])
    expect(readdirSync(join(home, '.claude/projects'))).toEqual([])
  })
})

describe('queue', () => {
  it('holds prompts during a turn and sends them one at a time', async () => {
    const id = await create()
    for (const text of ['wait', 'second', 'third']) await send(id, text)
    expect((await open(id)).queue.map((one) => one.text)).toEqual(['second', 'third'])
    await until(() => inner(id).queue.length === 0)
    expect(texts((await idle(id)).items).filter((text) => text.startsWith('user'))).toEqual(['user: wait', 'user: second', 'user: third'])
  })
  it('pauses after an interrupt and after an error, and goes on with the next prompt', async () => {
    const id = await create()
    for (const [prompt, status] of [['slow', 'idle'], ['fail', 'error']] as const) {
      await send(id, prompt)
      await send(id, `after ${prompt}`)
      if (prompt === 'slow') {
        await until(() => events.some((event) => event.type === 'items' && event.items.some((item) => item.type === 'text' && item.text === 'Working')))
        value(await backend.api.interrupt(id))
      }
      expect((await idle(id, status)).queue.map((one) => one.text)).toEqual([`after ${prompt}`])
      await pause(100)
      expect((await open(id)).queue).toHaveLength(1)
      await send(id, 'go')
      await until(() => inner(id).queue.length === 0)
      await idle(id)
    }
    const { items } = await open(id)
    expect(items.filter((item) => item.type === 'turn-end' && item.interrupted)).toHaveLength(1)
    expect(texts(items)).toContain('notice: it broke')
  })
  it('hands a queued prompt to the running turn, then goes on with the rest', async () => {
    const id = await create()
    for (const text of ['fold', 'later', 'now']) await send(id, text)
    await until(() => inner(id).turnActive)
    const [, now] = (await open(id)).queue
    value(await backend.api.sendQueuedNow(id, now!.id))
    const queued = (await open(id)).queue
    expect(queued.map((one) => [one.text, one.sending ?? false])).toEqual([['later', false], ['now', true]])
    value(await backend.api.setQueue(id, [])) // what Claude already has cannot be removed
    expect((await open(id)).queue.map((one) => one.text)).toEqual(['now'])
    value(await backend.api.setQueue(id, queued))
    await until(() => inner(id).queue.length === 0)
    const live = texts((await idle(id)).items)
    expect(live.filter((text) => text.startsWith('user'))).toEqual(['user: fold', 'user: now', 'user: later'])
    value(await backend.api.setQueue(id, queued)) // a late update must not send them again
    expect((await open(id)).queue).toEqual([])
    await backend.stop(); backend = make()
    expect(texts((await open(id)).items)).toEqual(live)
  })
  it('answers a prompt that arrived just too late in its own turn', async () => {
    const id = await create()
    for (const text of ['wait', 'late']) await send(id, text)
    await until(() => inner(id).turnActive)
    value(await backend.api.sendQueuedNow(id, (await open(id)).queue[0]!.id))
    await until(() => inner(id).queue.length === 0)
    const { items } = await idle(id)
    expect(items.filter((item) => item.type === 'turn-end')).toHaveLength(2)
    expect(texts(items)).toContain('text: You said: late')
  })
  it('keeps a prompt that was handed over but not read when the turn is stopped, and sends it when idle', async () => {
    const id = await create()
    for (const text of ['slow', 'kept']) await send(id, text)
    await until(() => inner(id).turnActive)
    value(await backend.api.sendQueuedNow(id, (await open(id)).queue[0]!.id))
    value(await backend.api.interrupt(id))
    const { queue } = await idle(id)
    expect(queue.map((one) => [one.text, one.sending ?? false])).toEqual([['kept', false]])
    value(await backend.api.sendQueuedNow(id, queue[0]!.id))
    await idle(id)
    expect((await open(id)).queue).toEqual([])
    expect(texts((await open(id)).items)).toContain('text: You said: kept')
  })
  it('survives a relaunch without sending anything', async () => {
    const id = await create()
    await send(id, 'slow')
    await send(id, 'later')
    await backend.stop(); backend = make()
    expect((await open(id)).queue.map((one) => one.text)).toEqual(['later'])
    await pause(200)
    expect(launches()).toHaveLength(1)
  })
})

describe('requests', () => {
  const lastTool = (items: TranscriptItem[]) => items.findLast((item) => item.type === 'tool') as Extract<TranscriptItem, { type: 'tool' }>
  it('allows, always allows, and denies', async () => {
    const id = await create()
    for (const [reply, state, output] of [
      [{ kind: 'allow' }, 'done', 'ran {"command":"ls"} null'], [{ kind: 'allow', alwaysId: 's0' }, 'done', 'ruleContent'], [{ kind: 'deny', message: 'no thanks' }, 'denied', 'no thanks']
    ] as const) {
      await send(id, 'permission')
      const ask = await pending(id)
      expect(ask).toMatchObject({ kind: 'permission', toolName: 'Bash', description: 'List', reason: 'needs approval', agentId: null, defaultToNo: false, always: [{ id: 's0', label: 'Always allow this command', detail: 'For this session', title: 'Bash(ls)' }] })
      const waiting = await open(id)
      expect(waiting.summary.status).toBe('waiting')
      expect(lastTool(waiting.items).state).toBe('pending')
      value(await backend.api.reply(id, ask.requestId, reply))
      const tool = lastTool((await idle(id)).items)
      expect(tool.state).toBe(state)
      expect(tool.output).toContain(output)
    }
    expect((await backend.api.reply(id, 'gone', { kind: 'allow' })).ok).toBe(false)
  })
  it('passes on a subagent request with its safe default, and withdraws it on interrupt', async () => {
    const id = await create()
    await send(id, 'subagent')
    expect(await pending(id)).toMatchObject({ agentId: 'agent7', defaultToNo: true, always: [] })
    value(await backend.api.interrupt(id))
    const after = await idle(id)
    expect(after.pending).toEqual([])
    expect(events.filter((event) => event.type === 'pending').at(-1)).toMatchObject({ pending: [] })
    expect(lastTool(after.items).state).toBe('error')
  })
  it('answers questions and refuses the wrong kind of reply', async () => {
    const id = await create()
    await send(id, 'question')
    const ask = await pending(id)
    expect(ask.questions[0]).toMatchObject({ question: 'Which?', multiSelect: true })
    expect(await backend.api.reply(id, ask.requestId, { kind: 'allow' })).toMatchObject({ ok: false, code: 'invalid' })
    value(await backend.api.reply(id, ask.requestId, { kind: 'answers', answers: { 'Which?': ['A', 'B'] } }))
    expect(lastTool((await idle(id)).items).output).toContain('"answers":{"Which?":"A, B"}')
  })
  it('rejects and approves plans, and follows the mode the CLI reports', async () => {
    const id = await create({ permissionMode: 'plan' })
    await send(id, 'plan')
    const first = await pending(id)
    expect(first).toMatchObject({ kind: 'plan', plan: '# Plan', autoModeOffered: true })
    value(await backend.api.reply(id, first.requestId, { kind: 'reject-plan', feedback: 'shorter', interrupt: true }))
    expect((await idle(id)).config.permissionMode).toBe('plan')
    await send(id, 'plan')
    value(await backend.api.reply(id, (await pending(id)).requestId, { kind: 'approve-plan', mode: 'acceptEdits' }))
    expect((await idle(id)).config.permissionMode).toBe('acceptEdits')
  })
})

it('changes the model in place, and restarts only while idle for effort and bypass', async () => {
  const id = await create()
  await send(id, 'a'); await idle(id)
  expect(await backend.api.setConfig(id, { model: 'nope' })).toMatchObject({ ok: false, code: 'invalid' })
  value(await backend.api.setConfig(id, { model: 'fake2' }))
  expect(launches()).toHaveLength(1)
  await send(id, 'slow')
  expect(await backend.api.setConfig(id, { effort: 'high' })).toMatchObject({ ok: false, code: 'busy' })
  value(await backend.api.interrupt(id)); await idle(id)
  value(await backend.api.setConfig(id, { effort: 'high', permissionMode: 'bypassPermissions' }))
  await send(id, 'b'); await idle(id)
  expect(launches()[1]!.args).toEqual(expect.arrayContaining(['--effort', 'high', '--permission-mode', 'bypassPermissions', '--allow-dangerously-skip-permissions', '--resume', id]))
  expect((await processInfo([launches()[0]!.pid])).size).toBe(0)
})

describe('accounts', () => {
  const TOKEN = `sk-ant-oat01-${'FAKE_token-0123456789'.repeat(4)}`
  const addAccount = async (code = 'good-code') => {
    const seen = () => events.flatMap((event) => (event.type === 'add-account' ? [event.event] : []))
    const before = seen().length
    value(await backend.api.addAccount('Second'))
    await until(() => seen().slice(before).some((event) => event.phase === 'need-code'))
    value(await backend.api.submitAccountCode(code))
    return until(() => seen().slice(before).find((event) => event.phase === 'done' || event.phase === 'error'))
  }

  it('names the login from its profile, caches its plan, and never replaces a name the user chose', async () => {
    const profile = (name: string) => writeFileSync(join(home, '.claude.json'), JSON.stringify({ oauthAccount: { displayName: name, organizationType: 'claude_pro', emailAddress: 'private-value' } }))
    const login = async () => value(await backend.api.bootstrap()).accounts[0]!
    const relaunch = async () => { await backend.stop(); backend = make() }
    expect(await login()).toMatchObject({ id: 'login', label: 'Account A', ready: true })
    expect((await login()).plan ?? null).toBeNull()
    profile('Sam'); await relaunch()
    expect(await login()).toMatchObject({ label: 'Sam', plan: 'Pro' })
    const id = await create()
    await send(id, 'a'); await idle(id)
    expect((await login()).plan).toBe('Max') // what the CLI itself reports wins
    value(await backend.api.renameAccount('login', 'Mine'))
    profile('Other'); await relaunch()
    expect(await login()).toMatchObject({ label: 'Mine', plan: 'Max' })
    expect(readFileSync(join(userData(), 'accounts.json'), 'utf8')).not.toContain('private-value')
  })
  it('captures a setup-token without it reaching the UI, argv or a plain file', async () => {
    const event = await addAccount()
    if (event.phase !== 'done') throw new Error('not done')
    expect(event.account).toMatchObject({ label: 'Second', kind: 'token', ready: true })
    const id = await create({ accountId: event.account.id })
    await send(id, 'crash')
    await idle(id, 'error')
    const [setup, turn] = [launches()[0]!, launches()[1]!]
    expect(setup.args).toEqual(['setup-token'])
    expect(setup.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
    expect(turn.env.CLAUDE_CODE_OAUTH_TOKEN).toBe(TOKEN)
    expect(turn.args.join(' ')).not.toContain('sk-ant')
    expect(JSON.stringify(events)).not.toContain('sk-ant')
    expect(JSON.stringify(events)).toContain('boom [redacted]')
    expect(value(await backend.api.bootstrap()).accounts[1]!.plan ?? null).toBeNull()
    await backend.stop()
    for (const name of readdirSync(userData())) expect(readFileSync(join(userData(), name), 'utf8')).not.toContain('sk-ant')
    expect(statSync(join(userData(), 'accounts.json')).mode & 0o777).toBe(0o600)
  })
  it('reports a refused code and can be cancelled', async () => {
    expect(await addAccount('bad')).toMatchObject({ phase: 'error' })
    value(await backend.api.addAccount('Third'))
    value(await backend.api.cancelAddAccount())
    expect(value(await backend.api.bootstrap()).accounts).toHaveLength(1)
  })
  it('asks before sending a history to another account, and passes the flag once', async () => {
    const event = await addAccount()
    const other = event.phase === 'done' ? event.account.id : ''
    const id = await create()
    await send(id, 'a'); await idle(id)
    expect(await backend.api.setConfig(id, { accountId: other })).toMatchObject({ ok: false, code: 'account-mismatch' })
    expect((await open(id)).config.accountId).toBe('login')
    value(await backend.api.setConfig(id, { accountId: other }, true))
    await send(id, 'b'); await idle(id)
    const second = launches().at(-1)!
    expect(second.args).toContain('--allow-account-switch')
    expect(second.env.CLAUDE_CODE_OAUTH_TOKEN).toBe(TOKEN)
    value(await backend.api.setConfig(id, { effort: 'low' }))
    await send(id, 'c'); await idle(id)
    expect(launches().at(-1)!.args).not.toContain('--allow-account-switch')
  })
  it('turns a refusal by the CLI into account-mismatch', async () => {
    const id = await create({ model: 'refuse' })
    expect(await backend.api.send(id, 'a', [])).toMatchObject({ ok: false, code: 'account-mismatch' })
  })
})

describe('CLI mode', () => {
  it('never has two processes on one session', async () => {
    const id = await create()
    await send(id, 'a'); await idle(id)
    expect(value(await backend.api.setMode(id, 'cli')).mode).toBe('cli')
    expect((await processInfo([launches()[0]!.pid])).size).toBe(0)
    // The crash record must name the CLI itself, or a leftover would never match it.
    const [record] = JSON.parse(readFileSync(join(userData(), 'processes.json'), 'utf8'))
    expect(record.command).toContain('--resume')
    expect(isSameProcess(record, (await processInfo([record.pid])).get(record.pid))).toBe(true)
    backend.api.ptyResize(id, 77, 20)
    const output = () => events.flatMap((event) => (event.type === 'pty-data' ? [event.data] : [])).join('')
    await until(() => output().includes('FAKE INTERACTIVE'))
    expect(await backend.api.send(id, 'x', [])).toMatchObject({ ok: false, code: 'busy' })
    backend.api.ptyWrite(id, 'typed\r')
    await until(() => output().includes('echo typed 77'))
    const back = value(await backend.api.setMode(id, 'ui'))
    expect((await processInfo([launches()[1]!.pid])).size).toBe(0)
    expect(texts(back.items)).toEqual(['user: a', 'text: You said: a', 'user: typed', 'text: cli: typed'])
    await send(id, 'b'); await idle(id)
  })
  it('is refused during a turn, and reports the exit code', async () => {
    const id = await create()
    await send(id, 'slow')
    expect(await backend.api.setMode(id, 'cli')).toMatchObject({ ok: false, code: 'busy' })
    value(await backend.api.interrupt(id)); await idle(id)
    value(await backend.api.setMode(id, 'cli'))
    await until(() => events.some((event) => event.type === 'pty-data'))
    backend.api.ptyWrite(id, 'exit\r')
    expect(await until(() => events.find((event) => event.type === 'pty-exit'))).toMatchObject({ exitCode: 7 })
  })
})

describe('other processes', () => {
  it('refuses a session that is open elsewhere, and ignores a reused pid', async () => {
    const id = await create()
    await send(id, 'a'); await idle(id)
    await backend.stop()
    const other = spawn('/bin/sleep', ['60'])
    try {
      await until(() => other.pid)
      const { startedAt } = (await processInfo([other.pid!])).get(other.pid!)!
      const record = join(home, '.claude/sessions', `${other.pid}.json`)
      writeFileSync(record, JSON.stringify({ pid: other.pid, sessionId: id, procStart: startedAt }))
      backend = make()
      expect((await open(id)).summary.externallyOpen).toBe(true)
      expect(await backend.api.send(id, 'b', [])).toMatchObject({ ok: false, code: 'open-elsewhere' })
      expect(await backend.api.setMode(id, 'cli')).toMatchObject({ ok: false, code: 'open-elsewhere' })
      writeFileSync(record, JSON.stringify({ pid: other.pid, sessionId: id, procStart: 'Mon Jan  5 10:00:00 2026' }))
      await send(id, 'b'); await idle(id)
    } finally { other.kill() }
  })
  it('stops a leftover only when pid, start time and command all match', async () => {
    const children = [0, 1, 2].map(() => spawn('/bin/sleep', ['60']))
    try {
      await until(() => children.every((child) => child.pid))
      const info = await processInfo(children.map((child) => child.pid!))
      const [match, otherStart, otherCommand] = children.map((child) => ({ ...info.get(child.pid!)!, sessionId: 's' }))
      otherStart!.startedAt = 'Mon Jan 5 10:00:00 2026'
      otherCommand!.command = '/bin/sleep 61'
      expect(isSameProcess(match!, info.get(match!.pid))).toBe(true)
      expect(isSameProcess(match!, undefined)).toBe(false)
      writeFileSync(join(userData(), 'processes.json'), JSON.stringify([match, otherStart, otherCommand]))
      await backend.start()
      expect([...(await processInfo(children.map((child) => child.pid!))).keys()].sort()).toEqual([otherStart!.pid, otherCommand!.pid].sort())
    } finally { for (const child of children) child.kill('SIGKILL') }
  })
  it('stops everything on quit, even mid-turn', async () => {
    const id = await create()
    await send(id, 'slow')
    await backend.stop()
    expect((await processInfo([launches()[0]!.pid])).size).toBe(0)
    expect(JSON.parse(readFileSync(join(userData(), 'processes.json'), 'utf8'))).toEqual([])
  })
})

describe('session list', () => {
  const write = (id: string, rows: object[]): string => {
    const folder = join(home, '.claude/projects', projectFolder(work))
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, `${id}.jsonl`), rows.map((row) => JSON.stringify(row)).join('\n') + '\n')
    return join(folder, `${id}.jsonl`)
  }
  it('uses the newest title, skips empty files, and sees changes', async () => {
    const [named, plain, empty] = [randomUUID(), randomUUID(), randomUUID()]
    const user = (text: string, time: string) => ({ type: 'user', uuid: randomUUID(), parentUuid: null, cwd: work, timestamp: time, message: { role: 'user', content: text } })
    write(named, [user('hello there', '2026-12-01T00:00:00Z'), { type: 'custom-title', customTitle: 'Old' }, { type: 'x', pad: 'y'.repeat(200_000) }, { type: 'custom-title', customTitle: 'New' }])
    const path = write(plain, [user('a b c d e f g', '2026-12-02T00:00:00Z')])
    write(empty, [{ type: 'mode', mode: 'normal' }])
    const boot = value(await backend.api.bootstrap())
    expect(boot.sessions.map((one) => one.title)).toEqual(['a b c d e', 'New'])
    expect(boot.sessions[0]).toMatchObject({ cwd: work, accountId: null, updatedAt: Date.parse('2026-12-02T00:00:00Z') })
    await open(plain)
    await pause(300) // let the watcher start
    appendFileSync(path, JSON.stringify(user('more', '2026-12-03T00:00:00Z')) + '\n')
    await until(() => events.some((event) => event.type === 'items-reset' && event.sessionId === plain))
    value(await backend.api.updateSummary(plain, { title: 'Mine', pinned: true }))
    await backend.stop(); backend = make()
    expect(value(await backend.api.bootstrap()).sessions[0]).toMatchObject({ title: 'Mine', pinned: true })
  })
  it('pages back through a long session without gaps or repeats', async () => {
    const id = randomUUID()
    const rows: any[] = []
    let parentUuid: string | null = null
    const add = (row: object): void => { const uuid = randomUUID(); rows.push({ parentUuid, uuid, cwd: work, timestamp: new Date(1.79e12 + rows.length * 1000).toISOString(), ...row }); parentUuid = uuid }
    for (let i = 0; i < 500; i++) {
      add({ type: 'user', message: { role: 'user', content: `q${i}` } })
      add({ type: 'assistant', message: { id: `m${i}`, content: [{ type: 'text', text: `a${i}` }], stop_reason: 'end_turn' } })
      // A compaction whose recorded parent was never saved.
      if (i === 250) { parentUuid = null; add({ type: 'system', subtype: 'compact_boundary', logicalParentUuid: randomUUID(), compactMetadata: { trigger: 'auto', preTokens: 9 } }) }
    }
    write(id, rows)
    let page: { items: TranscriptItem[]; hasMoreBefore: boolean } = await open(id)
    expect(texts(page.items).at(-1)).toBe('text: a499')
    let all = page.items
    while (page.hasMoreBefore) { page = value(await backend.api.loadBefore(id, page.items[0]!.id)); all = [...page.items, ...all] }
    expect(all.flatMap((item) => (item.type === 'user' ? [item.text] : []))).toEqual(Array.from({ length: 500 }, (_, i) => `q${i}`))
    expect(new Set(all.map((item) => item.id)).size).toBe(all.length)
  })
})

it('waits out a usage limit and goes on by itself, unless told not to', async () => {
  const id = await create()
  const listed = async () => value(await backend.api.bootstrap()).sessions.find((one) => one.id === id)!
  const prompts = async () => value(await backend.api.openSession(id)).items.flatMap((item) => (item.type === 'user' ? [item.text] : []))
  await send(id, 'limit'); await idle(id, 'error')
  expect((await listed()).limit).toMatchObject({ auto: true, weekly: false })
  value(await backend.api.setAutoContinue(id, false))
  backend.resumeDue((await listed()).limit!.resetsAt + 60_000)
  expect(await prompts()).toEqual(['limit'])
  value(await backend.api.setAutoContinue(id, true))
  backend.resumeDue(Date.now())
  expect(await prompts()).toEqual(['limit'])
  backend.resumeDue((await listed()).limit!.resetsAt + 60_000)
  await idle(id)
  expect(await prompts()).toEqual(['limit', 'Continue where you left off.'])
  expect((await listed()).limit).toBeNull()
  const costs = value(await backend.api.getChatCosts())
  expect(costs[id]).toMatchObject({ partial: true })
  expect(costs[id]!.tokens).toBeGreaterThan(0)
})

it('keeps tags, sends a message when its time comes, and lists what is waiting for an answer', async () => {
  const id = await create()
  const listed = async () => value(await backend.api.bootstrap()).sessions.find((one) => one.id === id)!
  value(await backend.api.updateSummary(id, { tags: ['game', ' game ', 'web'] }))
  expect((await listed()).tags).toEqual(['game', 'web'])
  const at = Date.now() + 60_000
  value(await backend.api.sendLater(id, 'see you', [], at))
  value(await backend.api.sendLater(id, 'never', [], at + 1))
  value(await backend.api.cancelLater(id, (await listed()).later[1]!.id))
  backend.sendDue(Date.now())
  expect((await listed()).later.map((one) => one.text)).toEqual(['see you'])
  backend.sendDue(at + 5)
  await idle(id)
  expect((await listed()).later).toEqual([])
  expect(value(await backend.api.openSession(id)).items.some((item) => item.type === 'user' && item.text === 'see you')).toBe(true)
  await send(id, 'permission'); await pending(id)
  expect(value(await backend.api.getInbox())).toMatchObject([{ id, pending: [{ kind: 'permission' }] }])
})

it('lists a project’s folders, and nothing outside it', async () => {
  mkdirSync(join(work, 'src', '.git'), { recursive: true })
  writeFileSync(join(work, 'src', 'a.txt'), 'x')
  expect(value(await backend.api.listDir(work, 'src'))).toEqual([{ name: 'a.txt', path: 'src/a.txt', dir: false }])
  expect(await backend.api.listDir(work, '..')).toMatchObject({ ok: false, code: 'invalid' })
})

it('lets a chat start one the user can talk to, under it, and keeps strangers apart', async () => {
  const id = await create()
  await send(id, 'one'); await idle(id)
  const call = (from: string, name: string, input: object): Promise<string> => (backend as any).chatTool(inner(from), name, input)
  const said = await call(id, 'start_chat', { title: 'Helper', prompt: 'two' })
  const child = /id ([0-9a-f-]{36})/.exec(said)![1]!
  const live = await idle(child)
  expect(live.summary).toMatchObject({ title: 'Helper', parentId: id })
  expect(live.config).toMatchObject({ permissionMode: 'default', cwd: work })
  expect(await call(id, 'read_chat', { id: child })).toContain('You said: two')
  await call(child, 'message_chat', { id, message: 'done' })
  expect((await idle(id)).items.some((item) => item.type === 'user' && item.text.includes('Message from the chat "Helper"'))).toBe(true)
  const stranger = await create()
  await expect(call(stranger, 'message_chat', { id: child, message: 'hi' })).rejects.toThrow('not a chat this one started')
})
