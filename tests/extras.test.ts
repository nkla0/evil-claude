import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { TranscriptItem } from '../src/shared/types'
import { searchChats } from '../src/main/chats'
import { createWorktree, gitInfo } from '../src/main/git'
import { fileChanges } from '../src/renderer/src/lib/changes'
import { chatMarkdown } from '../src/renderer/src/lib/markdown'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'extras-')))
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('searching inside chats', () => {
  const chat = (id: string, rows: object[]): { id: string; path: string } => {
    const path = join(root, `${id}.jsonl`)
    writeFileSync(path, rows.map((row) => JSON.stringify(row)).join('\n'))
    return { id, path }
  }
  it('finds what was said, and not tool output or injected rows', async () => {
    const files = [
      chat('said', [{ type: 'user', message: { content: 'Where is the "Blue Lagoon" file?' } }]),
      chat('replied', [{ type: 'assistant', message: { content: [{ type: 'text', text: 'The blue lagoon\nis in assets.' }] } }]),
      chat('tool', [{ type: 'user', message: { content: [{ type: 'tool_result', content: 'blue lagoon' }] } }]),
      chat('injected', [{ type: 'user', message: { content: '<system-reminder>blue lagoon</system-reminder>' } }])
    ]
    const found = await searchChats(files, 'Blue Lagoon', () => false)
    expect(found.map((one) => one.id)).toEqual(['said'].concat('replied'))
    expect((await searchChats(files, '"Blue', () => false)).map((one) => one.id)).toEqual(['said'])
  })
})

describe('git', () => {
  const repo = join(root, 'repo')
  const env = { PATH: process.env.PATH, HOME: root, DEVELOPER_DIR: process.env.DEVELOPER_DIR, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' }
  it('names the branch and makes a worktree beside the main checkout', async () => {
    mkdirSync(join(repo, 'sub'), { recursive: true })
    writeFileSync(join(repo, 'sub/a.txt'), 'a')
    for (const args of [['init', '-b', 'main'], ['add', '.'], ['commit', '-m', 'first']]) execFileSync('git', args, { cwd: repo, env })
    expect(await gitInfo(repo, env)).toEqual({ branch: 'main', pr: null })
    expect(await gitInfo(root, env)).toBeNull()

    const made = await createWorktree(join(repo, 'sub'), env)
    expect(made).toMatch(new RegExp(`^${repo}/\\.claude/worktrees/chat-[0-9a-f]{6}/sub$`))
    expect((await gitInfo(made, env))?.branch).toMatch(/^claude\/chat-/)
    const again = await createWorktree(made, env)
    expect(again.startsWith(`${repo}/.claude/worktrees/`)).toBe(true)
    expect(readFileSync(join(repo, '.git/info/exclude'), 'utf8').match(/worktrees/g)).toHaveLength(1)
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: repo, env }).toString()).toBe('')
  })
})

const item = (patch: object): TranscriptItem => ({ id: 'x', at: 0, parentAgentId: null, ...patch }) as TranscriptItem
const edit = (id: string, path: string, added: number, removed: number, state = 'done'): TranscriptItem =>
  item({ id, type: 'tool', state, diff: { path, added, removed, lines: [] } })

describe('changes and export', () => {
  it('adds up the edits that happened, file by file', () => {
    expect(fileChanges([edit('1', '/a', 2, 1), edit('2', '/b', 1, 0), edit('3', '/a', 3, 0), edit('4', '/c', 9, 9, 'denied')]).map((f) => [f.path, f.added, f.removed, f.edits.length]))
      .toEqual([['/a', 5, 1, 2], ['/b', 1, 0, 1]])
  })
  it('writes the conversation without tool calls or subagent talk', () => {
    expect(chatMarkdown('T', [
      item({ type: 'user', text: 'Hi', attachments: [{ name: 'a.pdf', path: null, mediaType: 'application/pdf' }] }),
      item({ type: 'text', text: 'Hello.' }), edit('1', '/a', 1, 0), item({ type: 'text', text: 'Done.' }),
      item({ type: 'text', text: 'inside an agent', parentAgentId: 'agent' })
    ])).toBe('# T\n\n## You\n\nHi\n\n_Attached: a.pdf_\n\n## Claude\n\nHello.\n\nDone.\n')
  })
})
