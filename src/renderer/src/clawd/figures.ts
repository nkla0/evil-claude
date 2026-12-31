import type { Look } from './busy-clawd/types'
import { miniLegs, ownHat, worn } from './busy-clawd/hooks/minis'
import { BLUE, body, CLAY, eyes, GOLD, GREEN, INK, LEFT, legs, miniEyes, paint, pick, r, RED, stub } from './busy-clawd/hooks/pixels'
import type { Part } from './busy-clawd/hooks/pixels'
import { dress, sew } from './busy-clawd/hooks/wardrobe'

/** Draws outside his animation, and leaves what that was working with as it was. */
function apart(origin: number, draw: () => void): readonly Part[] {
  const before = { ...paint }
  Object.assign(paint, { parts: [], origin, drop: 0, isBlinking: false, window: undefined, into: 1, lean: 0, shrug: 0, turned: 0, isCoarse: false, isCoarsest: false })
  try { draw(); return paint.parts } finally { dress(); Object.assign(paint, before) }
}

/** Clawd standing still, with the middle of his feet at 36, 48. The same steps as the mod's window.tsx. */
const him = (look: Look): readonly Part[] => apart(LEFT, () => {
  dress(look)
  legs(12, 44)
  stub(8, 36)
  stub(35, 36, true)
  body(12, 28)
  eyes(16, 32, 'open', 14)
  sew()
})

/** Mini `who`, from 1, half his size with its feet at 7, 48. With nothing on it has the plain hat it always wears. */
const mini = (look: Look, who: number): readonly Part[] => apart(0, () => {
  const has = worn(look)
  miniLegs(0)
  for (const x of [0, 12]) { r(x, 41, 2, 2, CLAY); has?.arm(x, 41, x > 0) }
  r(1, 37, 12, 9, CLAY)
  if (has === undefined) ownHat(1, 37, pick([GOLD, GREEN, BLUE, RED, '#ee8fb4'], who - 1))
  else has.body(1, 37, 46)
  has?.face(4, 39)
  miniEyes().forEach((x) => r(x, 39, 1, 2, INK))
})

/** Someone's pieces, measured from the middle of the feet. */
export const figure = (look: Look, who: number): Part[] =>
  (who ? mini(look, who) : him(look)).map(([x, y, w, h, color]) => [x - (who ? 7 : 36), y - 48, w, h, color])
