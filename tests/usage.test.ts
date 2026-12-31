import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { byDay, costRows, TokenLog } from '../src/main/usage'
import { costOf, sum, type Spent } from '../src/shared/pricing'
import { countdown, curve, pace, SESSION_MS } from '../src/shared/usage'

const MIN = 60_000, start = 1_800_000_000_000, resetsAt = start + SESSION_MS

it('compares usage with the time gone', () => {
  expect(pace({ utilization: 0.25, resetsAt }, SESSION_MS, start + 150 * MIN)).toEqual({ used: 0.25, gone: 0.5, ends: 0.5, runsOutAt: null })
  expect(pace({ utilization: 0.8, resetsAt }, SESSION_MS, start + 120 * MIN).runsOutAt).toBeCloseTo(start + 150 * MIN, -1)
  expect(pace({ utilization: 0.01, resetsAt }, SESSION_MS, start + MIN).ends).toBeNull()
  expect(pace({ utilization: 1, resetsAt }, SESSION_MS, start + 120 * MIN).runsOutAt).toBeNull()
})
it('goes through every reading, and follows the tokens between them', () => {
  const line = curve({ utilization: 0.4, resetsAt }, start + 100 * MIN, [[start + 50 * MIN, 0.2], [start - MIN, 0.9]], [[start + 10 * MIN, 300], [start + 20 * MIN, 100]])
  expect(line.map(([at, value]) => [(at - start) / MIN, Number(value.toFixed(3))])).toEqual([[0, 0], [10, 0.15], [20, 0.2], [50, 0.2], [100, 0.4]])
})
it('counts down', () => {
  expect([9 * 1000, 2 * 3_600_000 + 4 * MIN + 9000, 3 * 86_400_000 + 4 * 3_600_000, -5].map(countdown)).toEqual(['0m 09s', '2h 04m 09s', '3d 4h 00m', '0m 00s'])
})
it('counts each reply once, and only reads what is new', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'usage-')), now = new Date(2026, 11, 28, 20).getTime()
  const row = (id: string, at: number, output: number): string => JSON.stringify({ type: 'assistant', timestamp: new Date(at).toISOString(), message: { id, model: 'claude-opus-5-6', usage: { input_tokens: 1, cache_creation_input_tokens: 10, cache_read_input_tokens: 9999, output_tokens: output } } }) + '\n'
  mkdirSync(join(folder, 'p/s/subagents'), { recursive: true })
  writeFileSync(join(folder, 'p/a.jsonl'), row('1', now - MIN, 1) + row('1', now - MIN, 9) + '{"broken\n' + row('old', now - 30 * 86_400_000, 5))
  writeFileSync(join(folder, 'p/s/subagents/b.jsonl'), row('1', now - MIN, 9) + row('2', now - 86_400_000, 4) + row('3', now, 1).trim())
  const log = new TokenLog(folder), week = now - 7 * 86_400_000
  expect((await log.since(week)).map(({ tokens }) => tokens)).toEqual([15, 20])
  appendFileSync(join(folder, 'p/s/subagents/b.jsonl'), '\n')
  const all = await log.since(week)
  expect(all.map(({ tokens }) => tokens)).toEqual([15, 20, 12])
  expect(byDay(all, now).map(([, tokens]) => tokens)).toEqual([0, 0, 0, 0, 0, 15, 32])
  // Older chats are still there when more is asked for, and a week asked for first does not lose them.
  expect((await log.since(0)).map(({ tokens }) => tokens)).toEqual([16, 15, 20, 12])
  expect(costRows(all).map(({ tokens }) => tokens)).toEqual([15, 32])
  expect(costRows(all)[0]!.cost!.map((one) => Number((one * 1e6).toFixed(3)))).toEqual([4, 50, 1999.8, 80, 0])
})
it('costs what the price list says', () => {
  const spent = (some: Partial<Spent>): Spent => ({ input: 0, write5m: 0, write1h: 0, read: 0, output: 0, searches: 0, fast: false, us: false, ...some })
  const total = (model: string, some: Partial<Spent>): number => Number(sum(costOf(model, spent(some))!).toFixed(6))
  expect(total('claude-opus-5-6', { input: 10_000, read: 40_000, output: 15_000 })).toBe(0.348) // the example on the pricing page
  expect(total('claude-sonnet-5-6[1m]', { write5m: 1e6, write1h: 1e6 })).toBe(6.5)
  expect(total('claude-haiku-4-5-20251001', { input: 1e6, output: 1e6 })).toBe(6)
  expect(total('claude-haiku-5-5', { input: 100_000 })).toBe(0.01)
  expect(total('claude-haiku-5-5', { read: 200_000 })).toBe(0.01)
  expect(total('claude-opus-5-6', { input: 1e6, fast: true, us: true, searches: 2 })).toBe(8.82)
  expect(costOf('claude-3-5-haiku-20241022', spent({ input: 1 }))).toBeNull()
})
