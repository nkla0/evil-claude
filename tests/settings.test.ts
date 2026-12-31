import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { checkArguments } from '../src/main/ipc'
import { childEnv } from '../src/main/cli/env'
import { readImage } from '../src/main/files'
import { getAutoCompact, setAutoCompact } from '../src/main/settings'
import { SOUNDS, soundFile } from '@shared/app'
import { Store } from '../src/main/store'
import { redact } from '../src/main/util'

let folder: string
let path: string
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'settings-')); path = join(folder, 'settings.json') })

describe('auto-compact setting', () => {
  const original = `{\n    "$schema": "x",\n    "autoCompactWindow": 200000,\n    "future": {"a": [1]},\n    "modelSettings": {"claude-sonnet-5-6": {"autoCompactWindow": 300000, "effortLevel": "medium"}}\n}\n`
  it('changes the shared and per-model limits, keeps the rest, the indentation and the mode, and leaves a backup', () => {
    writeFileSync(path, original); chmodSync(path, 0o664)
    setAutoCompact(path, 400_000, new Date('2026-12-28T00:00:00Z'))
    const text = readFileSync(path, 'utf8')
    expect(JSON.parse(text)).toEqual({ ...JSON.parse(original), autoCompactWindow: 400_000, modelSettings: { 'claude-sonnet-5-6': { autoCompactWindow: 400_000, effortLevel: 'medium' } } })
    expect(Object.keys(JSON.parse(text))).toEqual(Object.keys(JSON.parse(original)))
    expect(text).toMatch(/^\{\n {4}"\$schema"/)
    expect(statSync(path).mode & 0o777).toBe(0o664)
    expect(readFileSync(`${folder}/backups/settings.json.evil-claude-2026-12-28T00-00-00-000Z`, 'utf8')).toBe(original)
    expect(readdirSync(folder)).toHaveLength(2)
    expect(getAutoCompact(path)).toEqual({ global: 400_000, perModel: { 'claude-sonnet-5-6': 400_000 } })
  })
  it('refuses broken files and bad numbers without touching anything', () => {
    writeFileSync(path, '{ broken')
    expect(() => setAutoCompact(path, 400_000)).toThrow(/not valid JSON/)
    expect(readFileSync(path, 'utf8')).toBe('{ broken')
    writeFileSync(path, original)
    for (const bad of [99_999, 1.5, NaN, 2_000_000]) expect(() => setAutoCompact(path, bad)).toThrow()
    expect(readFileSync(path, 'utf8')).toBe(original)
    expect(readdirSync(folder)).toHaveLength(1)
  })
  it('writes through a symlink and creates a missing file', () => {
    const real = join(folder, 'real.json')
    writeFileSync(real, original); symlinkSync(real, path)
    setAutoCompact(path, 500_000)
    expect(getAutoCompact(real).global).toBe(500_000)
    const missing = join(folder, 'new.json')
    expect(getAutoCompact(missing)).toEqual({ global: null, perModel: {} })
    setAutoCompact(missing, 400_000)
    expect(getAutoCompact(missing).global).toBe(400_000)
  })
})

describe('boundaries', () => {
  const id = '4ab3a65b-87cc-4b05-a9db-398681b9c36b'
  it('checks IPC arguments', () => {
    expect(checkArguments('send', [id, 'hi', []])).toEqual([id, 'hi', []])
    expect(checkArguments('setConfig', [id, { effort: null, cwd: '/x', evil: 1 }])).toEqual([id, { effort: null }, undefined])
    for (const [method, args] of [['send', ['../x', 'hi', []]], ['send', [id, 5, []]], ['send', [id, 'x', [], 1]], ['openExternal', ['file:///etc/passwd']], ['openExternal', ['javascript:alert(1)']],
      ['setMode', [id, 'root']], ['setConfig', [id, { model: '--dangerously-skip-permissions' }]], ['suggestFiles', ['relative', '']], ['reply', [id, 'r', { kind: 'eval' }]], ['ptyResize', [id, 0, 5]]] as const) {
      expect(() => checkArguments(method, [...args]), method).toThrow()
    }
  })
  it('builds the environment from an allowlist', () => {
    const env = childEnv({ home: '/h', path: '/p', source: { HOME: '/x', LC_ALL: 'C', CLAUDECODE: '1', ANTHROPIC_AUTH_TOKEN: 'x', GITHUB_TOKEN: 'x', AI_AGENT: '1' } })
    expect(Object.keys(env).sort()).toEqual(['CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING', 'ENABLE_CLAUDEAI_MCP_SERVERS', 'HOME', 'LANG', 'LC_ALL', 'PATH', 'TERM'])
  })
  it('removes tokens from messages', () => {
    expect(redact('a sk-ant-oat01-abc_DEF-1 b secret Bearer xyz.1', 'secret')).toBe('a [redacted] b [redacted] Bearer [redacted]')
  })
  it('reads images by content, not by name', async () => {
    writeFileSync(join(folder, 'a.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]))
    writeFileSync(join(folder, 'fake.png'), 'password=1')
    expect(await readImage('a.png', folder)).toMatch(/^data:image\/png;base64,/)
    await expect(readImage('fake.png', folder)).rejects.toThrow(/Only PNG/)
  })
})

describe('notification sounds', () => {
  it('are all on this Mac, and a sound that is no longer offered becomes the default', () => {
    for (const name of SOUNDS) expect(existsSync(soundFile(name)!), name).toBe(true)
    expect(soundFile('../x')).toBeNull()
    writeFileSync(path, JSON.stringify({ version: 1, sessions: {}, app: { sound: 'Funk' } }))
    expect(new Store(path).state.app).toMatchObject({ sound: 'Rebound' })
    writeFileSync(path, JSON.stringify({ version: 1, sessions: {}, app: { sound: '' } }))
    expect(new Store(path).state.app.sound).toBe('')
  })
})
