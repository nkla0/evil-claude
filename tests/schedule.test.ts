import { expect, it } from 'vitest'
import { describeCron, nextSlot, skips, slots } from '../src/shared/schedule'

const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime()
const CRON = '17 8-20/2 * * *'

it('says a schedule in words', () => {
  expect(describeCron(CRON)).toBe('~Every 2 hours, 8:17 AM to 8:17 PM, every day')
  expect(describeCron('0 9 * * 1-5')).toBe('~9:00 AM, weekdays')
  expect(describeCron('5 * * * *')).toBe('~Every hour, every day')
  expect(describeCron('*/15 * * * *')).toBe('~Every 15 minutes, every day')
  expect(describeCron('0 9 1 * *')).toBe('0 9 1 * *')
})
it('finds the next run', () => {
  expect(nextSlot(CRON, at(28, 20, 40))).toBe(at(29, 8, 17))
  expect(slots(CRON, at(28, 8, 17), at(28, 12, 17))).toEqual([at(28, 10, 17), at(28, 12, 17)])
  expect(nextSlot('nonsense', at(1, 1))).toBeNull()
})
it('shows each gap once, as the real app did on Dec 26 and 27', () => {
  const runs = [at(25, 20, 28), at(26, 14, 49), at(26, 16, 22), at(26, 18, 22), at(26, 20, 23), at(27, 8, 22), at(27, 10, 29), at(27, 19, 27), at(27, 20, 23)]
  expect(skips(CRON, runs, at(27, 20, 40), 5 * 60_000)).toEqual([{ at: at(26, 12, 22), missed: 3 }, { at: at(27, 16, 22), missed: 3 }])
})
