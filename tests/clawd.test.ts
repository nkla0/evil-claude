import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TranscriptItem } from '../src/shared/types'
import { CLAY, HAND } from '../src/renderer/src/clawd/busy-clawd/hooks/pixels'
import { ClawdDriver } from '../src/renderer/src/clawd/driver'
import { CREWS } from '../src/renderer/src/clawd/busy-clawd/hooks/crews'
import { NOBODY, WARDROBE } from '../src/renderer/src/clawd/busy-clawd/hooks/wardrobe'
import { figure } from '../src/renderer/src/clawd/figures'
import { CLAWD_COLORS, clawdCommand, clawdPrefs, outfitNow, recolor } from '../src/renderer/src/clawd/prefs'

const base = { at: 0, parentAgentId: null }
const user = (text: string): TranscriptItem => ({ ...base, id: 'u', type: 'user', text, attachments: [] })
const text = (streaming: boolean): TranscriptItem => ({ ...base, id: 't', type: 'text', text: 'x', streaming, model: null })
const tool = (id: string, name: string, state: 'running' | 'done' | 'error', agent = false): TranscriptItem =>
  ({ ...base, id, type: 'tool', toolUseId: id, name, input: {}, state, startedAt: 0, endedAt: null, output: null, outputTruncated: false, images: [], diff: null, agent: agent ? { agentId: id, type: 'x', description: '', tokens: 0, cost: 0, toolUses: 0, lastTool: null, model: null, durationMs: null } : null })
const end = (interrupted = false): TranscriptItem => ({ ...base, id: 'e', type: 'turn-end', durationMs: 1, chatTokens: 0, agentTokens: 0, chatCost: 0, agentCost: 0, interrupted })

describe('Clawd', () => {
  let clawd: ClawdDriver
  beforeEach(() => { vi.useFakeTimers(); clawd = new ClawdDriver(() => 0.5) })
  afterEach(() => { clawd.stop(); vi.useRealTimers() })

  it('acts out a turn', () => {
    clawd.sync('idle', []); expect(clawd.doing.act).toBe('idle')
    clawd.sync('running', [user('hi')]); expect(clawd.doing.act).toBe('ponder')
    clawd.sync('running', [user('hi'), tool('a', 'Bash', 'running')]); expect(clawd.doing.act).toBe('command')
    clawd.sync('running', [user('hi'), tool('a', 'Bash', 'done'), tool('b', 'Edit', 'running')]); expect(clawd.doing.act).toBe('code')
    clawd.sync('running', [user('hi'), tool('b', 'Edit', 'done')]); expect(clawd.doing.act).toBe('think')
    clawd.sync('running', [user('hi'), text(true)]); expect(clawd.doing.act).toBe('reply')
    clawd.sync('idle', [user('hi'), text(false), end()]); expect(clawd.doing.act).toBe('done')
  })
  it('has a mini for each running subagent, also when opened halfway', () => {
    clawd.sync('running', [user('hi'), tool('a', 'Task', 'running', true), tool('b', 'Task', 'running', true)])
    expect(clawd.doing.helpers).toHaveLength(2)
    clawd.sync('running', [user('hi'), tool('a', 'Task', 'done', true), tool('b', 'Task', 'error', true)])
    expect(clawd.doing.helpers).toHaveLength(0)
  })
  it('does not celebrate a stopped turn, and squashes for /compact', () => {
    clawd.sync('running', [user('hi')]); clawd.sync('idle', [user('hi'), end(true)])
    expect(clawd.doing.act).not.toBe('done')
    clawd.sync('running', [user('/compact')]); expect(clawd.doing.act).toBe('compact')
  })
  it('answers /clawd itself, and nothing that only looks like it', () => {
    expect(['/clawd', '/clawd ', '/clawd off', '/CLAWD on'].map(clawdCommand)).toEqual(['open', 'open', 'off', 'on'])
    expect(['/clawdette', '/clawd dance', 'what is /clawd', '/clawd on please'].map(clawdCommand)).toEqual([null, null, null, null])
  })
  it('wears what was picked, and a Santa hat in season until then', () => {
    const [winter, summer] = [new Date(2026, 11, 24).getTime(), new Date(2026, 6, 1).getTime()]
    expect(outfitNow(clawdPrefs(undefined), winter).him.hat).toBe('santa')
    expect(outfitNow(clawdPrefs(undefined), summer)).toEqual(NOBODY)
    expect(outfitNow(clawdPrefs({ outfit: NOBODY }), winter)).toEqual(NOBODY)
    expect(outfitNow(clawdPrefs({ outfit: { him: { hat: 'gone', clothes: 'suit' }, minis: CREWS.pirates!.minis } }), summer)).toEqual({ him: { clothes: 'suit' }, minis: CREWS.pirates!.minis })
  })
  it('has a picture of everything there is to wear', () => {
    for (const slot of ['hat', 'clothes', 'accessory'] as const) for (const id of Object.keys(WARDROBE[slot])) for (const who of [0, 1])
      expect(JSON.stringify(figure({ [slot]: id }, who)), `${slot} ${id} ${who}`).not.toBe(JSON.stringify(figure({}, who)))
  })
  it('swaps only his own colors', () => {
    expect([CLAY, HAND]).toEqual([CLAWD_COLORS.orange.body, CLAWD_COLORS.orange.hand])
    expect([CLAY, HAND, '#1f1e1d'].map((one) => recolor(one, 'purple'))).toEqual(['#9a2dff', '#7a1fd1', '#1f1e1d'])
  })
})
