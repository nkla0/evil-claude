import { describe, expect, it } from 'vitest'
import type { TranscriptItem } from '@shared/types'
import { Normalizer } from '../src/main/transcript/normalizer'
import { ItemBatcher } from '../src/main/transcript/batcher'
import { history, jsonLines, replay, withoutClocks } from './helpers'

const of = <T extends TranscriptItem['type']>(items: TranscriptItem[], type: T) => items.filter((item) => item.type === type) as Extract<TranscriptItem, { type: T }>[]

describe('live events and history give the same items', () => {
  it('for edits, denials, questions, plans, an interrupt and a compaction', async () => {
    const live = (await replay('main')).list()
    const past = await history('main')
    expect(withoutClocks(live)).toEqual(withoutClocks(past))
    expect(of(past, 'compaction')).toMatchObject([{ trigger: 'manual', preTokens: 35076, postTokens: 11027 }])
    expect(of(past, 'turn-end').filter((turn) => turn.interrupted)).toHaveLength(1)
    const tools = of(past, 'tool')
    expect(tools.filter((tool) => tool.state === 'denied').map((tool) => tool.name)).toEqual(['Bash', 'ExitPlanMode'])
    expect(tools.find((tool) => tool.name === 'Write')?.diff).toMatchObject({ path: '/work/proj/a.txt', added: 1, removed: 0, lines: [{ kind: 'add', newNo: 1, text: 'EDITED BY HOST' }] })
    // The result of the first of two parallel calls hangs off a side branch of the parentUuid chain.
    expect(tools.every((tool) => tool.output !== null)).toBe(true)
  })
  it('for a subagent, with its spend summed per message', async () => {
    const live = (await replay('agent')).list()
    const past = await history('agent')
    expect(withoutClocks(live)).toEqual(withoutClocks(past))
    const agent = of(past, 'tool').find((tool) => tool.agent)!
    expect(agent.name).toBe('Agent')
    const usage = new Map(jsonLines('agent/subagents/agent-a8d6caf013f2895a4.jsonl').filter((row) => row.type === 'assistant').map((row) => [row.message.id, row.message.usage]))
    const spend = [...usage.values()].reduce((sum, use) => sum + use.input_tokens + use.cache_creation_input_tokens + use.output_tokens, 0)
    expect(agent.agent).toEqual({ agentId: 'a8d6caf013f2895a4', type: 'general-purpose', description: 'Run python one-liner', tokens: spend, cost: expect.any(Number), toolUses: 1, lastTool: 'Bash', model: expect.stringMatching(/^claude-/), durationMs: expect.any(Number) })
    expect(of(past, 'turn-end')[0]!.agentTokens).toBe(spend)
    expect(past.filter((item) => item.parentAgentId === 'a8d6caf013f2895a4').map((item) => item.type)).toEqual(['user', 'tool', 'text'])
  })
  it('for summarized thinking', async () => {
    // This transcript had old tool output trimmed on purpose after recording, and later turns added.
    const trimmed = (items: TranscriptItem[]) => items.map((item) => (item.type === 'tool' ? { ...item, output: null } : item))
    const live = trimmed((await replay('thinking')).list())
    const past = trimmed(await history('thinking')).slice(0, live.length)
    expect(withoutClocks(live)).toEqual(withoutClocks(past))
    expect(of(past, 'thinking')[0]!.text).toMatch(/deductions/)
  })
})

const row = (uuid: string, rest: object) => ({ uuid, parentUuid: null, timestamp: '2026-12-28T10:00:00.000Z', ...rest })
const call = (id: string, name: string, input: object) => row(`a-${id}`, { type: 'assistant', message: { id: `m-${id}`, model: 'm', content: [{ type: 'tool_use', id, name, input }], stop_reason: 'tool_use' } })
const result = (id: string, toolUseResult: unknown, text = 'ok', more: object = {}) => row(`r-${id}`, { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] }, toolUseResult, ...more })
const prompt = (uuid: string, content: unknown = uuid) => row(uuid, { type: 'user', message: { role: 'user', content } })
const feed = (rows: object[], active = false): TranscriptItem[] => { const n = new Normalizer(); rows.forEach((one) => n.row(one as any)); n.finishHistory(active); return n.list() }

describe('normalizer', () => {
  it('ignores unknown rows, events and blocks', () => {
    const n = new Normalizer()
    n.row(row('x', { type: 'from-the-future' }))
    n.row({ type: 'no-uuid' })
    n.event({ type: 'wat', uuid: 'q' }); n.event({ type: 'system', subtype: 'new', uuid: 'w' }); n.event({ type: 'stream_event', event: { type: 'new_event' } })
    n.row(row('y', { type: 'assistant', message: { id: 'm', content: [{ type: 'hologram' }, { type: 'text', text: 'hi' }] } }))
    expect(n.list().map((item) => item.type)).toEqual(['text'])
  })
  it('accepts Task and Agent, and follows a background agent to its end', () => {
    for (const name of ['Task', 'Agent']) {
      const items = feed([prompt('p'), call('t1', name, { description: 'd', subagent_type: 'Explore' }), result('t1', { isAsync: true, status: 'async_launched', agentId: 'abc' }, 'Async agent launched'),
        row('n', { type: 'user', origin: { kind: 'task-notification' }, message: { content: '<task-notification>\n<task-id>abc</task-id>\n<tool-use-id>t1</tool-use-id>\n<status>completed</status>\n<summary>s</summary>\n<result>The answer</result>\n</task-notification>' } })])
      expect(of(items, 'tool')[0]).toMatchObject({ state: 'done', output: 'The answer', agent: { agentId: 'abc', type: 'Explore', description: 'd' } })
    }
  })
  it('derives one todo list per turn from TodoWrite', () => {
    const items = feed([prompt('p'), call('t1', 'TodoWrite', { todos: [{ content: 'A', activeForm: 'Doing A', status: 'pending' }] }), result('t1', {}),
      call('t2', 'TodoWrite', { todos: [{ content: 'A', activeForm: 'Doing A', status: 'completed' }] }), result('t2', {})])
    expect(of(items, 'todos')).toMatchObject([{ id: 'todos:p', todos: [{ text: 'A', activeText: 'Doing A', state: 'completed' }] }])
    expect(of(items, 'tool')).toHaveLength(0)
  })
  it('derives todos from TaskCreate and TaskUpdate', () => {
    const items = feed([prompt('p'), call('c1', 'TaskCreate', { subject: 'One', activeForm: 'Doing one' }), result('c1', { task: { id: '1' } }), call('c2', 'TaskCreate', { subject: 'Two' }), result('c2', { task: { id: '2' } }),
      call('u1', 'TaskUpdate', { taskId: '1', status: 'in_progress' }), result('u1', { success: true }), call('u2', 'TaskUpdate', { taskId: '2', status: 'deleted' }), result('u2', { success: true })])
    expect(of(items, 'todos')).toMatchObject([{ todos: [{ text: 'One', activeText: 'Doing one', state: 'in_progress' }] }])
  })
  it('reads the edit patch into numbered lines', () => {
    const [tool] = of(feed([prompt('p'), call('e', 'Edit', {}), result('e', { filePath: '/f', structuredPatch: [{ oldStart: 4, newStart: 4, lines: [' a', '-b', '+c', '+d', '\\ No newline'] }] })]), 'tool')
    expect(tool!.diff).toEqual({ path: '/f', added: 2, removed: 1, lines: [{ kind: 'context', oldNo: 4, newNo: 4, text: 'a' }, { kind: 'del', oldNo: 5, newNo: null, text: 'b' }, { kind: 'add', oldNo: null, newNo: 5, text: 'c' }, { kind: 'add', oldNo: null, newNo: 6, text: 'd' }] })
  })
  it('strips injected reminders and turns file lines and images into attachments', () => {
    const [user] = of(feed([prompt('p', [{ type: 'text', text: '<system-reminder>x</system-reminder>\nlook\n@"/a b/c.txt"' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA' } }])]), 'user')
    expect(user).toMatchObject({ text: 'look', attachments: [{ mediaType: 'image/png', dataBase64: 'AA' }, { name: 'c.txt', path: '/a b/c.txt' }] })
  })
  it('counts repeated usage rows once', () => {
    const usage = { input_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 900, output_tokens: 7 }
    const message = (text: string) => ({ id: 'm', model: 'x', content: [{ type: 'text', text }], stop_reason: 'end_turn', usage })
    const items = feed([prompt('p'), row('a', { type: 'assistant', message: message('1') }), row('b', { type: 'assistant', message: message('2') })])
    expect(of(items, 'turn-end')[0]!.chatTokens).toBe(22)
  })
  it('prices each kind of token at the model’s API rate, and gives no price for a model it does not know', () => {
    const usage = { input_tokens: 1_000_000, cache_creation_input_tokens: 2_000_000, cache_read_input_tokens: 1_000_000, output_tokens: 1_000_000, cache_creation: { ephemeral_1h_input_tokens: 1_000_000 } }
    const turn = (model: string) => of(feed([prompt('p'), row('a', { type: 'assistant', message: { id: 'm', model, content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage } })]), 'turn-end')[0]!
    // Sonnet 5.6: 2 input, 2.50 and 4 for the two cache writes, 0.10 cache read, 10 output.
    expect(turn('claude-sonnet-5-6').chatCost).toBeCloseTo(18.6)
    expect(turn('claude-sonnet-5-6').chatTokens).toBe(4_000_000)
    expect(turn('x').chatCost).toBeNull()
  })
  it('charges each turn only for what a resumed agent did in it', () => {
    const n = new Normalizer()
    const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString()
    const say = (uuid: string, s: number, id: string, content: unknown[], tokens: number) => ({ type: 'assistant', uuid, timestamp: at(s), message: { id, model: 'claude-sonnet-5-6', content, usage: { input_tokens: tokens } } })
    const user = (uuid: string, s: number, content: unknown, result?: unknown) => ({ type: 'user', uuid, timestamp: at(s), toolUseResult: result, message: { content } })
    n.row(user('p1', 1, 'start'))
    n.row(say('a1', 2, 'm1', [{ type: 'tool_use', id: 't1', name: 'Agent', input: { description: 'look' } }], 1))
    n.row(user('r1', 5, [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }], { agentId: 'ag' }))
    n.row(user('p2', 10, 'again'))
    n.row(say('a2', 11, 'm2', [{ type: 'tool_use', id: 't2', name: 'SendMessage', input: { to: 'ag', message: 'more' } }], 1))
    n.row(user('r2', 12, [{ type: 'tool_result', tool_use_id: 't2', content: 'resumed' }], { resumedAgentId: 'ag' }))
    n.finishHistory(false)
    n.setAgentSpend('ag', new Map([['x', { at: Date.parse(at(3)), model: 'claude-sonnet-5-6', usage: { input_tokens: 100 } }], ['y', { at: Date.parse(at(13)), model: 'claude-sonnet-5-6', usage: { input_tokens: 7 } }]]))
    expect(of(n.list(), 'turn-end').map((turn) => turn.agentTokens)).toEqual([100, 7])
    expect(of(n.list(), 'tool').filter((tool) => tool.agent).map((tool) => tool.agent!.tokens)).toEqual([100, 7])
  })
  it('marks a call with no result as failed, unless the session is still open elsewhere', () => {
    expect(of(feed([prompt('p'), call('t', 'Bash', {})]), 'tool')[0]!.state).toBe('error')
    expect(of(feed([prompt('p'), call('t', 'Bash', {})], true), 'tool')[0]!.state).toBe('running')
  })
})

it('batches deltas, and never sends text twice', () => {
  const sent: any[] = []
  const batcher = new ItemBatcher('s', (event) => sent.push(structuredClone(event)), 1e6)
  const n = new Normalizer(batcher)
  const stream = (event: object) => n.event({ type: 'stream_event', event })
  stream({ type: 'message_start', message: { id: 'm' } })
  stream({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
  for (const text of ['a', 'b']) stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })
  batcher.flush()
  for (const text of ['c', 'd']) stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })
  batcher.flush()
  expect(sent).toMatchObject([{ type: 'items', items: [{ id: 'm:0', text: 'ab', streaming: true }] }, { type: 'delta', itemId: 'm:0', append: 'cd' }])
  batcher.discard()
})

describe('a message that wakes a finished subagent', () => {
  it('shows it starting again, and takes its report', () => {
    const normalizer = new Normalizer()
    const at = '2026-01-01T00:00:00.000Z'
    const call = (id: string, name: string, input: object) => normalizer.event({ type: 'assistant', uuid: `a-${id}`, timestamp: at, message: { id: `m-${id}`, content: [{ type: 'tool_use', id, name, input }] } })
    const result = (id: string, extra: object) => normalizer.event({ type: 'user', uuid: `u-${id}`, timestamp: at, message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] }, tool_use_result: extra })
    call('t1', 'Agent', { description: 'Build the map', prompt: 'go' })
    result('t1', { agentId: 'ag1' })
    call('t2', 'SendMessage', { to: 'ag1', message: 'fix the rail' })
    result('t2', { success: true, resumedAgentId: 'ag1' })
    const resumed = () => of(normalizer.list(), 'tool').find((tool) => tool.id === 't2')!
    expect(resumed()).toMatchObject({ state: 'running', agent: { agentId: 'ag1', description: 'Build the map' } })
    normalizer.event({ type: 'system', subtype: 'task_notification', uuid: 's1', task_id: 'ag1', tool_use_id: 't2', status: 'completed', summary: 'done' })
    expect(resumed().state).toBe('done')
  })
})
