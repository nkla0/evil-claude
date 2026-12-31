import type { UsageWindow } from './types'

export const SESSION_MS = 5 * 3_600_000
export const WEEK_MS = 7 * 86_400_000
export type Point = [at: number, value: number]

export interface Pace {
  used: number
  /** How much of the time until the reset is gone, 0 to 1. */
  gone: number
  /** Where usage ends up by the reset if it goes on like this, or null when it is too early to say. */
  ends: number | null
  /** When it reaches 100% at that rate, if that is before the reset. */
  runsOutAt: number | null
}
export function pace({ utilization: used, resetsAt }: UsageWindow, length: number, now: number): Pace {
  const gone = Math.min(1, Math.max(0, 1 - (resetsAt - now) / length))
  const ends = gone < 0.03 ? null : used / gone
  return { used, gone, ends, runsOutAt: ends !== null && ends > 1 && used < 1 ? resetsAt - length + (gone * length) / used : null }
}

/**
 * Usage over the session so far. `readings` are Claude's own figures. Between two of them the line rises where tokens were
 * used in the chats on this Mac, so its shape there is an estimate, and straight if there were none.
 */
export function curve({ utilization, resetsAt }: UsageWindow, asOf: number, readings: Point[], activity: Point[]): Point[] {
  const start = resetsAt - SESSION_MS
  const known: Point[] = [[start, 0]]
  for (const one of [...readings, [asOf, utilization] as Point].sort((a, b) => a[0] - b[0])) {
    const last = known.at(-1)!
    if (one[0] > last[0] && one[0] <= asOf && one[1] >= last[1] && one[1] <= utilization) known.push(one)
  }
  return known.flatMap(([at, value], i) => {
    const next = known[i + 1]
    if (!next) return [[at, value] as Point]
    const between = activity.filter(([when]) => when > at && when < next[0])
    const total = between.reduce((sum, [, tokens]) => sum + tokens, 0)
    let sum = 0
    return [[at, value] as Point, ...between.map(([when, tokens]): Point => [when, value + (next[1] - value) * ((sum += tokens) / total)])]
  })
}

/** 2h 04m 09s, or 3d 4h 12m from a day up. */
export function countdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000)), two = (n: number): string => String(n).padStart(2, '0')
  const [d, h, m] = [Math.floor(s / 86_400), Math.floor(s / 3600) % 24, Math.floor(s / 60) % 60]
  return d ? `${d}d ${h}h ${two(m)}m` : h ? `${h}h ${two(m)}m ${two(s % 60)}s` : `${m}m ${two(s % 60)}s`
}
