import type { Everyone } from './busy-clawd/types'
import { isInSeason } from './busy-clawd/hooks/schedule'
import { everyoneFrom, NOBODY } from './busy-clawd/hooks/wardrobe'

export type ClawdColor = 'orange' | 'purple'
/** `outfit` is only there once something was picked. */
export interface ClawdPrefs { show: boolean; color: ClawdColor; size: 75 | 100 | 125 | 150; alwaysMove: boolean; outfit?: Everyone }
export const CLAWD_DEFAULTS: ClawdPrefs = { show: true, color: 'orange', size: 100, alwaysMove: false }
export const clawdPrefs = (kept: Partial<ClawdPrefs> | undefined): ClawdPrefs => ({ ...CLAWD_DEFAULTS, ...kept })

/** What everyone wears now. Until something is picked, he has a Santa hat in season. */
export const outfitNow = ({ outfit }: ClawdPrefs, now = Date.now()): Everyone =>
  outfit ? everyoneFrom(outfit) : isInSeason(now) ? { ...NOBODY, him: { hat: 'santa' } } : NOBODY

/** `/clawd`, `/clawd on` and `/clawd off` are for this app, and are never sent to Claude. */
export function clawdCommand(text: string): 'open' | 'on' | 'off' | null {
  const [, word] = /^\s*\/clawd(?:\s+(on|off))?\s*$/i.exec(text) ?? [null, null]
  return word === null ? null : word ? (word.toLowerCase() as 'on' | 'off') : 'open'
}

/** His body and the shaded side of his hands. Purple matches the app icon. */
export const CLAWD_COLORS: Record<ClawdColor, { name: string; body: string; hand: string }> = {
  orange: { name: 'Orange', body: '#d97757', hand: '#bf5f3e' },
  purple: { name: 'Purple', body: '#9a2dff', hand: '#7a1fd1' }
}
export const recolor = (part: string, color: ClawdColor): string =>
  part === CLAWD_COLORS.orange.body ? CLAWD_COLORS[color].body : part === CLAWD_COLORS.orange.hand ? CLAWD_COLORS[color].hand : part
