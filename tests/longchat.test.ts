import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AppEvent, Result, TranscriptItem } from '@shared/types'
import { Backend } from '../src/main/backend'
import { checkArguments } from '../src/main/ipc'
import { projectFolder } from '../src/main/sessions/index'
import { readSettings, saveSettings, setSetting } from '../src/main/settings'
import { limitItems, storedImage } from '../src/main/transcript/reader'
import { KEEP, trimTranscript } from '../src/main/transcript/trim'

const FAKE = fileURLToPath(new URL('./fake-claude.mjs', import.meta.url))
const vault = { available: () => true, encrypt: (text: string) => Buffer.from(text), decrypt: (data: Buffer) => data.toString() }
const value = <T>(result: Result<T>): T => { if (!result.ok) throw new Error(`${result.code}: ${result.message}`); return result.value }
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function until<T>(check: () => T | undefined | false | null, ms = 8000): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end;) { const found = check(); if (found) return found; await pause(10) }
  throw new Error('timed out')
}
const PNG = Buffer.from('fake picture').toString('base64')
const LONG = 'start ' + 'x'.repeat(9000) + ' finish'
const result = (n: number, content: unknown) => JSON.stringify({ type: 'user', uuid: `r${n}`, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${n}`, content }] } })
const call = (n: number) => JSON.stringify({ type: 'assistant', uuid: `a${n}`, message: { id: `m${n}`, role: 'assistant', content: [{ type: 'tool_use', id: `t${n}`, name: 'Read', input: {} }] } })

let home: string
let notes: { title: string; body: string }[]
let events: AppEvent[]
let backend: Backend
const make = (): Backend => new Backend({ home, userData: join(home, 'userData'), vault, path: `${dirname(process.execPath)}:/usr/bin:/bin`, emit: (event) => events.push(event), notify: (note) => notes.push(note) })
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'long-')))
  for (const one of ['work', '.local/bin', '.claude/projects']) mkdirSync(join(home, one), { recursive: true })
  symlinkSync(FAKE, join(home, '.local/bin/claude'))
  events = []; notes = []
  backend = make()
})
afterEach(async () => { await backend.stop(); rmSync(home, { recursive: true, force: true }) })
const inner = (id: string) => (backend as any).sessions.get(id)
const create = async (): Promise<string> => value(await backend.api.createSession({ cwd: join(home, 'work'), accountId: 'login', model: 'fake', effort: null, permissionMode: 'default' })).summary.id
const send = async (id: string, text: string) => { value(await backend.api.send(id, text, [])); await until(() => inner(id).status === 'idle' && !inner(id).busy) }
const file = (id: string) => join(home, '.claude/projects', projectFolder(join(home, 'work')), `${id}.jsonl`)
const launches = () => (existsSync(join(home, 'launches.jsonl')) ? readFileSync(join(home, 'launches.jsonl'), 'utf8').trim().split('\n').length : 0)

describe('trimming', () => {
  const write = (lines: string[]) => { const path = join(home, 'chat.jsonl'); writeFileSync(path, lines.join('\n') + '\n'); return path }
  it('cuts old outputs only, leaves every other line exactly as it was, and keeps a copy', async () => {
    const odd = '{"type":"user",  "uuid":"u1","message":{"role":"user","content":"' + 'y'.repeat(5000) + '"},"future":1.0}'
    const lines = [odd, call(0), result(0, LONG), call(1), result(1, [{ type: 'text', text: LONG }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }]), result(2, 'short'),
      ...Array.from({ length: KEEP }, (_, i) => result(10 + i, LONG))]
    const path = write(lines), before = readFileSync(path, 'utf8')
    const counted = await trimTranscript(path, { images: false, backup: null })
    expect(counted).toMatchObject({ outputs: 2, images: 0 })
    expect(counted.tokens).toBeGreaterThan(3500)
    expect(readFileSync(path, 'utf8')).toBe(before)
    const backup = join(home, 'b/one.jsonl')
    expect(await trimTranscript(path, { images: false, backup })).toEqual(counted)
    expect(readFileSync(backup, 'utf8')).toBe(before)
    const after = readFileSync(path, 'utf8').trim().split('\n')
    expect(after).toHaveLength(lines.length)
    lines.forEach((line, i) => { if (i !== 2 && i !== 4) expect(after[i]).toBe(line) })
    const cut = JSON.parse(after[2]!).message.content[0]
    expect(cut.tool_use_id).toBe('t0')
    expect(cut.content).toMatch(/^start x+\n\n\[[\d,]+ characters of old output removed to save context\]\n\nx+ finish$/)
    expect(JSON.parse(after[4]!).message.content[0].content[1].type).toBe('image')
    expect(await trimTranscript(path, { images: true, backup: null })).toMatchObject({ outputs: 0, images: 1 })
    expect(readdirSync(home).filter((one) => one.endsWith('.tmp'))).toEqual([])
  })
  it('ignores what a compaction already put away', async () => {
    const path = write([result(0, LONG), '{"type":"system","subtype":"compact_boundary","uuid":"c"}', ...Array.from({ length: KEEP + 1 }, (_, i) => result(10 + i, LONG))])
    expect((await trimTranscript(path, { images: false, backup: null })).outputs).toBe(1)
  })
  it('works in a chat, can be undone, and not after the chat has gone on', async () => {
    const id = await create()
    await send(id, 'hello')
    const extra = Array.from({ length: KEEP + 2 }, (_, i) => result(i, LONG)).join('\n') + '\n'
    await inner(id).lock.run(() => inner(id).stopProcess())
    writeFileSync(file(id), readFileSync(file(id), 'utf8') + extra)
    const before = readFileSync(file(id), 'utf8')
    expect(value(await backend.api.trimChat(id, { images: false, apply: true })).outputs).toBe(2)
    expect(readFileSync(file(id), 'utf8').length).toBeLessThan(before.length)
    expect(events.some((event) => event.type === 'items-reset')).toBe(true)
    expect(value(await backend.api.canUndoTrim(id))).toBe(true)
    value(await backend.api.undoTrim(id))
    expect(readFileSync(file(id), 'utf8')).toBe(before)
    value(await backend.api.trimChat(id, { images: false, apply: true }))
    writeFileSync(file(id), readFileSync(file(id), 'utf8') + result(99, 'later') + '\n')
    expect(value(await backend.api.canUndoTrim(id))).toBe(false)
    expect((await backend.api.undoTrim(id)).ok).toBe(false)
  })
  it('refuses while a turn runs', async () => {
    const id = await create()
    value(await backend.api.send(id, 'slow', []))
    await until(() => inner(id).busy)
    expect(await backend.api.trimChat(id, { images: false, apply: true })).toMatchObject({ ok: false, code: 'busy' })
    value(await backend.api.interrupt(id))
  })
})

describe('images left out of a page', () => {
  it('get a reference that finds them again in the file', async () => {
    const image = (data: string) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data } })
    const path = join(home, 'images.jsonl')
    writeFileSync(path, [JSON.stringify({ type: 'user', uuid: 'u1', message: { role: 'user', content: [{ type: 'text', text: 'look' }, image(PNG)] } }), result(1, [image('AAAA'), image(PNG)])].join('\n') + '\n')
    const big = 'A'.repeat(13 * 1024 * 1024)
    const base = { at: 0, parentAgentId: null }
    const items = [{ ...base, id: 'u1', type: 'user', text: '', attachments: [{ name: 'a', path: null, mediaType: 'image/png', dataBase64: PNG }] }, { ...base, id: 'u2', type: 'user', text: '', attachments: [{ name: 'b', path: null, mediaType: 'image/png', dataBase64: big }] }] as TranscriptItem[]
    const refs = limitItems(items).flatMap((item) => (item.type === 'user' ? item.attachments.map((one) => one.ref) : []))
    expect(refs).toContain('u2/0')
    expect(await storedImage(path, 'u1/0')).toBe(`data:image/png;base64,${PNG}`)
    expect(await storedImage(path, 't1/1')).toBe(`data:image/png;base64,${PNG}`)
    expect(await storedImage(path, 'nope/0')).toBeNull()
  })
})

describe('processes', () => {
  it('rest once idle, and the next prompt goes on', async () => {
    const id = await create()
    await send(id, 'one')
    await inner(id).rest(60_000)
    expect(inner(id).process?.alive).toBe(true)
    await pause(5)
    await inner(id).rest(0)
    expect(inner(id).process?.alive ?? false).toBe(false)
    expect(inner(id).status).toBe('idle')
    await send(id, 'two')
    expect(launches()).toBe(2)
  })
  it('stay when something in them is still timed', async () => {
    const id = await create()
    value(await backend.api.send(id, 'loop', []))
    const ask: any = await until(() => inner(id).pending[0])
    value(await backend.api.reply(id, ask.requestId, { kind: 'allow' }))
    await until(() => !inner(id).busy)
    await pause(5)
    await inner(id).rest(0)
    expect(inner(id).process?.alive).toBe(true)
  })
  it('answer the file tool, and say so when a file is not there', async () => {
    writeFileSync(join(home, 'work/here.txt'), 'x')
    const id = await create()
    await send(id, 'mcp')
    const [list, good, bad] = JSON.parse(readFileSync(join(home, 'mcp.json'), 'utf8'))
    expect(list).toMatchObject({ jsonrpc: '2.0', id: 7, result: { tools: [{ name: 'SendUserFile' }, { name: 'start_chat' }, { name: 'message_chat' }, { name: 'read_chat' }] } })
    expect(good.result).toEqual({ content: [{ type: 'text', text: '1 file shown to the user.' }] })
    expect(bad.result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('/no/such/file') }] })
  })
  it('get neither the checklist nor the file tool when both are switched off', async () => {
    value(await backend.api.setApp({ checklist: false, sendFiles: false }))
    const id = await create()
    await send(id, 'one')
    const { args, env } = JSON.parse(readFileSync(join(home, 'launches.jsonl'), 'utf8').trim())
    expect(args[args.indexOf('--allowedTools') + 1]).toBe('mcp__app__read_chat')
    expect(Object.keys(env).filter((key) => /TODO|TASKS/.test(key))).toEqual([])
  })
})

describe('summaries, notifications and recovery', () => {
  it('returns the summary Claude wrote and where the chat is', async () => {
    const id = await create()
    expect((await backend.api.summarize(id)).ok).toBe(false)
    await send(id, 'one')
    const text = value(await backend.api.summarize(id))
    expect(text).toContain('You said: Write a handoff summary')
    expect(text).toContain(file(id))
  })
  it('notifies about what is wanted only', async () => {
    const id = await create()
    await send(id, 'one')
    expect(notes).toEqual([{ title: 'one', body: 'You said: one', sessionId: id }])
    value(await backend.api.setApp({ notifyDone: false }))
    await send(id, 'two')
    expect(notes).toHaveLength(1)
    value(await backend.api.send(id, 'permission', []))
    await until(() => notes.length === 2)
    expect(notes[1]!.body).toContain('needs permission')
    value(await backend.api.interrupt(id))
  })
  it('goes on after a restart only when that is switched on, and once', async () => {
    const id = await create()
    value(await backend.api.send(id, 'slow', []))
    await until(() => inner(id).busy && launches() === 1 && existsSync(file(id)))
    await backend.stop()
    const saved = readFileSync(join(home, 'userData/state.json'), 'utf8')
    expect(JSON.parse(saved).sessions[id].turnOpen).toBe(true)
    backend = make(); value(await backend.api.bootstrap())
    await pause(300)
    expect(launches()).toBe(1)
    await backend.stop()
    const state = JSON.parse(saved); state.app.continueTurns = true
    writeFileSync(join(home, 'userData/state.json'), JSON.stringify(state))
    backend = make(); value(await backend.api.bootstrap())
    await until(() => launches() === 2 && inner(id) && !inner(id).busy)
    await backend.stop()
    backend = make(); value(await backend.api.bootstrap())
    await pause(300)
    expect(launches()).toBe(2)
  })
})

describe('Claude Code settings', () => {
  const path = () => join(home, '.claude/settings.json')
  it('sets and clears nested keys without touching the rest', () => {
    writeFileSync(path(), '{\n    "model": "opus",\n    "permissions": {"allow": ["Read"]}\n}\n')
    setSetting(path(), 'permissions.defaultMode', 'plan')
    setSetting(path(), 'sandbox.network.allowLocalBinding', true)
    expect(JSON.parse(readSettings(path()).text)).toEqual({ model: 'opus', permissions: { allow: ['Read'], defaultMode: 'plan' }, sandbox: { network: { allowLocalBinding: true } } })
    setSetting(path(), 'sandbox.network.allowLocalBinding', null)
    setSetting(path(), 'nothing.here', null)
    expect(JSON.parse(readSettings(path()).text)).toEqual({ model: 'opus', permissions: { allow: ['Read'], defaultMode: 'plan' } })
    expect(readSettings(path()).text).toMatch(/^\{\n {4}"model"/)
    expect(readdirSync(join(home, '.claude/backups'))).toHaveLength(3)
    expect(() => setSetting(path(), 'model.x', 1)).toThrow(/not an object/)
  })
  it('saves the whole file only when it is valid and unchanged since it was read', () => {
    writeFileSync(path(), '{"a":1}')
    expect(() => saveSettings(path(), '{ nope', '{"a":1}')).toThrow(/not valid JSON/)
    expect(() => saveSettings(path(), '[]', '{"a":1}')).toThrow(/one JSON object/)
    expect(() => saveSettings(path(), '{}', '{"a":0}')).toThrow(/somewhere else/)
    expect(readFileSync(path(), 'utf8')).toBe('{"a":1}')
    saveSettings(path(), '{"b":2}', '{"a":1}')
    expect(readFileSync(path(), 'utf8')).toBe('{"b":2}\n')
  })
  it('refuses odd arguments from the page', () => {
    for (const [method, args] of [['setCliSetting', ['__proto__.x', 1]], ['setCliSetting', ['a.constructor', 1]], ['setCliSetting', ['a b', 1]], ['setApp', [{ nope: true }]], ['setApp', [{ sound: '../x' }]], ['setApp', [{ idleMinutes: 3 }]],
      ['startDictation', ['--help']], ['playSound', ['../../x']], ['saveImage', ['https://x', 'a']], ['openImage', ['relative.png']]] as const) expect(() => checkArguments(method as any, args as any), `${method} ${JSON.stringify(args)}`).toThrow()
    expect(() => checkArguments('setApp', [{ sound: 'Glass', idleMinutes: 0, dictationLanguage: 'zh-Hans-CN' }])).not.toThrow()
  })
})
