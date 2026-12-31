import { expect, it } from 'vitest'
import { agentStats, modelName } from '../src/renderer/src/lib/format'
import { smarten } from '../src/renderer/src/lib/smart'
import { summarize, toBlocks, type ToolItem } from '../src/renderer/src/lib/group'
import { Normalizer } from '../src/main/transcript/normalizer'

const row = (type: string, content: unknown, extra: object = {}) => ({ type, uuid: Math.random().toString(), timestamp: '2026-12-28T20:00:00Z', message: { id: Math.random().toString(), role: type, model: 'claude-haiku-5-5', content }, ...extra })

it('groups subagents like any other tool', () => {
  const agent = (id: string, state = 'done') => ({ type: 'tool', id, name: 'Agent', state, input: {}, agent: { description: id }, images: [], diff: null, parentAgentId: null }) as unknown as ToolItem
  const blocks = toBlocks([agent('a'), agent('b')])
  expect(blocks).toHaveLength(1)
  expect(summarize([agent('a'), agent('b')]).text).toBe('Ran 2 subagents')
  expect(summarize([agent('a'), agent('b', 'running')]).text).toBe('Running a subagent')
})
it('shows the report a subagent handed over, not the note left in its place', () => {
  const n = new Normalizer()
  n.row(row('user', 'go'))
  n.row(row('assistant', [{ type: 'tool_use', id: 't1', name: 'Agent', input: { description: 'Mini', prompt: 'p' } }]))
  n.row(row('user', [{ type: 'tool_result', tool_use_id: 't1', content: 'launched' }], { toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'a1', resolvedModel: 'claude-haiku-5-5' } }))
  n.row(row('assistant', [{ type: 'tool_use', id: 't2', name: 'SubagentHandback', input: { message: 'ok' } }]), 'a1')
  n.row(row('user', '<task-notification>\n<task-id>a1</task-id>\n<tool-use-id>t1</tool-use-id>\n<status>completed</status>\n<summary>done</summary>\n<result>This agent\'s report was delivered to you as a message from "a1" (its SubagentHandback call). Read it there; it is not repeated here.</result>\n<usage><duration_ms>64105</duration_ms></usage>\n</task-notification>'))
  const items = n.list().filter((item) => item.type === 'tool')
  expect(items).toHaveLength(1)
  expect(items[0]).toMatchObject({ output: 'ok', state: 'done', agent: { toolUses: 0, model: 'claude-haiku-5-5', durationMs: 64105 } })
})
it('names models and stats the way Claude does', () => {
  expect(['claude-sonnet-5-6', 'claude-haiku-4-5-20251001', 'claude-opus-5', 'custom-model'].map(modelName)).toEqual(['Sonnet 5.6', 'Haiku 4.5', 'Opus 5', 'custom-model'])
  expect(agentStats(1, 16_246, 0.764, 64_105)).toBe('1 tool call · 16.2K tokens ($0.76) · 1m 04s')
})
it('curls quotes in prose', () => {
  expect(smarten(`"stop all" and "ok". I'll say 'hi' ("x")`)).toBe('“stop all” and “ok”. I’ll say ‘hi’ (“x”)')
  expect(smarten(`" then`, true)).toBe('” then')
  expect(smarten(`'s`, false)).toBe('‘s')
})
