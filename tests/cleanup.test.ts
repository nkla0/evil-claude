import { mkdtempSync, writeFileSync, chmodSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { Cleanup, digest } from '../src/main/cleanup'

const folder = mkdtempSync(join(tmpdir(), 'clean-'))
const row = (type: string, content: unknown): string => JSON.stringify({ type, uuid: type + Math.random(), message: { content } })
const chat = (name: string, pinned = false) => {
  const path = join(folder, `${name}.jsonl`)
  writeFileSync(path, [row('user', name), row('assistant', [{ type: 'tool_use', name: 'Edit' }, { type: 'text', text: 'done' }])].join('\n'))
  return { id: name, path, title: name, folder: 'work', updatedAt: Date.now(), pinned, scheduled: false }
}

it('sums a chat up by what was said and done in it', async () => {
  expect(await digest(chat('hi'), Date.now())).toMatchObject({ messages: 1, tool_calls: 1, file_edits: 1, first_message: 'hi', last_reply: 'done', days_since_used: 0 })
})

it('keeps the model’s ratings, holds pinned chats low, and remembers them', async () => {
  const command = join(folder, 'claude')
  writeFileSync(command, `#!/bin/sh
cat > /dev/null
echo '{"total_cost_usd":0.001,"structured_output":{"ratings":[{"n":0,"score":250,"reason":"just hi"},{"n":1,"score":90,"reason":"old"},{"n":9,"score":5,"reason":"no such chat"}]}}'
`)
  chmodSync(command, 0o755)
  const file = join(folder, 'cleanup.json')
  const cleanup = new Cleanup(file, () => undefined)
  await cleanup.scan([chat('a'), chat('b', true)], { command, cwd: folder, env: { PATH: '/usr/bin:/bin' } })
  expect(cleanup.current.ratings.map((one) => [one.id, one.score])).toEqual([['a', 100], ['b', 20]])
  expect(cleanup.current).toMatchObject({ running: false, error: null, cost: 0.001, done: 2 })
  expect(new Cleanup(file, () => undefined).current.ratings).toHaveLength(2)
  writeFileSync(command, '#!/bin/sh\necho "not signed in" >&2\nexit 1\n')
  await cleanup.scan([chat('a')], { command, cwd: folder, env: { PATH: '/usr/bin:/bin' } })
  expect(cleanup.current.error).toContain('not signed in')
  expect(JSON.parse(readFileSync(file, 'utf8')).ratings).toHaveLength(2)
})
