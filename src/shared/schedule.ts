/** Five-field cron, as Claude writes it: minute, hour, day, month, weekday. */
interface Cron { minutes: Set<number>; hours: Set<number>; days: Set<number>; months: Set<number>; weekdays: Set<number>; anyDay: boolean; anyWeekday: boolean }

function field(text: string, from: number, to: number): Set<number> | null {
  const out = new Set<number>()
  for (const part of text.split(',')) {
    const [, range, a, b, step] = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part) ?? []
    if (!range) return null
    const every = step ? Number(step) : 1
    const start = a === undefined ? from : Number(a), end = b !== undefined ? Number(b) : a === undefined || step ? to : Number(a)
    if (!every || start < from || end > to || start > end) return null
    for (let n = start; n <= end; n += every) out.add(n)
  }
  return out
}

function parse(cron: string): Cron | null {
  const parts = cron.trim().split(/\s+/)
  if (parts.length !== 5) return null
  const [minutes, hours, days, months, week] = [field(parts[0]!, 0, 59), field(parts[1]!, 0, 23), field(parts[2]!, 1, 31), field(parts[3]!, 1, 12), field(parts[4]!, 0, 7)]
  if (!minutes || !hours || !days || !months || !week) return null
  return { minutes, hours, days, months, weekdays: new Set([...week].map((day) => day % 7)), anyDay: parts[2] === '*', anyWeekday: parts[4] === '*' }
}

/** When it should run, oldest first: after `from`, up to and including `to`. */
export function slots(cron: string, from: number, to: number, most = 5000): number[] {
  const c = parse(cron)
  if (!c) return []
  const out: number[] = []
  const day = new Date(from); day.setHours(0, 0, 0, 0)
  for (; day.getTime() <= to && out.length < most; day.setDate(day.getDate() + 1)) {
    const [isDay, isWeekday] = [c.days.has(day.getDate()), c.weekdays.has(day.getDay())]
    // With both given, cron runs on either.
    if (!c.months.has(day.getMonth() + 1) || !(c.anyDay || c.anyWeekday ? isDay && isWeekday : isDay || isWeekday)) continue
    for (const hour of c.hours) for (const minute of c.minutes) {
      const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute).getTime()
      if (at > from && at <= to) out.push(at)
    }
  }
  return out.sort((a, b) => a - b)
}
export const nextSlot = (cron: string, after: number): number | null => slots(cron, after, after + 370 * 86_400_000, 1)[0] ?? null

const clock = (hour: number, minute: number): string => `${hour % 12 || 12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`
const WEEK = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** "~Every 2 hours, 8:17 AM to 8:17 PM, every day". The ~ is there because Claude starts runs a few minutes late on purpose. */
export function describeCron(cron: string): string {
  const c = parse(cron)
  const [minute, hour, , month] = cron.trim().split(/\s+/)
  if (!c || !c.anyDay || month !== '*') return cron
  const week = [...c.weekdays].sort()
  const days = week.length === 7 ? 'every day' : week.join() === '1,2,3,4,5' ? 'weekdays' : week.join() === '0,6' ? 'weekends' : week.map((day) => `${WEEK[day]}s`).join(', ')
  if (c.minutes.size > 1) { const [, every] = /^\*\/(\d+)$/.exec(minute!) ?? []; return every && hour === '*' ? `~Every ${every} minutes, ${days}` : cron }
  const at = [...c.minutes][0]!, hours = [...c.hours].sort((a, b) => a - b)
  if (hours.length <= 2) return `~${hours.map((one) => clock(one, at)).join(' and ')}, ${days}`
  const gap = hours[1]! - hours[0]!
  if (!hours.every((one, i) => !i || one - hours[i - 1]! === gap)) return `~${hours.map((one) => clock(one, at)).join(', ')}, ${days}`
  const every = gap === 1 ? '~Every hour' : `~Every ${gap} hours`
  return hours[0]! < gap && hours.at(-1)! + gap > 23 ? `${every}, ${days}` : `${every}, ${clock(hours[0]!, at)} to ${clock(hours.at(-1)!, at)}, ${days}`
}

/** Times it should have run and did not. Claude catches up with one run however many were missed, so each gap is one entry, at its latest missed time. */
export function skips(cron: string, runs: number[], now: number, late: number): { at: number; missed: number }[] {
  const sorted = [...runs].sort((a, b) => a - b)
  return sorted.flatMap((run, i) => {
    const next = sorted[i + 1]
    const missed = slots(cron, run, next ?? now - 15 * 60_000)
    if (next !== undefined) missed.pop() // this one is what the next run made up for
    return missed.length ? [{ at: missed.at(-1)! + late, missed: missed.length }] : []
  })
}
