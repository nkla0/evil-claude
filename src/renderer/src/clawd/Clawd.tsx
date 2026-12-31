import { useEffect, useRef, type ReactNode } from 'react'
import type { SessionStatus, TranscriptItem } from '@shared/types'
import { greet, isGreeting, press, step, typing } from './busy-clawd/hooks/clicks'
import { begin, betweenOf, dropOf, FRAME_MS, FRAMES_PER_TICK, hear, idleOf, isMoving, isSwarming, isTypingAway, move, setDials, stillOf, stillTimeOf, tick, timeOf } from './busy-clawd/hooks/motion'
import type { Live } from './busy-clawd/hooks/motion'
import { paint } from './busy-clawd/hooks/pixels'
import type { Part } from './busy-clawd/hooks/pixels'
import { deliver } from './busy-clawd/hooks/post'
import { frame, HEIGHT, HELPER_WIDTH, JUMP, MOST_HELPERS, PER_COLUMN, PER_ROW, WIDTH } from './busy-clawd/hooks/scenes'
import { TINY_HOPS } from './busy-clawd/hooks/tiny'
import { stillPage } from './busy-clawd/hooks/trying'
import { isSameEveryone } from './busy-clawd/hooks/wardrobe'
import { ClawdDriver } from './driver'
import { outfitNow, recolor, type ClawdPrefs } from './prefs'

/** Kept free on the left of the message box when minis line up. */
const FREE = 60

/** The same steps as the mod's own clawd.tsx, for a canvas instead of Claude Code's boxes. */
function draw(live: Live, room: number, isStill: boolean): Part[] {
  paint.isCoarse = false
  paint.isCoarsest = false
  const shown = isStill && live.shown !== undefined ? { ...live.shown, t: stillPage(live.shown.act) } : live.shown
  const helpers = isStill ? live.helpers.map((one) => ({ ...one, age: 60, isBlinking: false, ...(one.leaving !== undefined && { leaving: one.cut === undefined ? JUMP : 3 }) })) : typing(live)
  greet(live, isStill)
  const between = isStill ? stillOf(live) : betweenOf(live)
  const tiny = isStill ? live.tiny.map((one) => ({ ...one, age: 60, isBlinking: false, ...(one.leaving !== undefined && { leaving: TINY_HOPS }) })) : live.tiny
  return frame(live.scene, isStill ? stillTimeOf(live) : timeOf(live), live.computer, shown, { helpers, room, most: live.most, swarm: live.swarm, tiny }, dropOf(live), isStill ? undefined : idleOf(live), !isStill && live.lids.shut > 0, between)
}

/** Stands on the top edge of the nearest positioned box, near its right end. Mount it with the session id as its key. */
export function Clawd({ prefs, status, items, onRightClick }: { prefs: ClawdPrefs; status: SessionStatus; items: readonly TranscriptItem[]; onRightClick?: () => void }): ReactNode {
  const canvas = useRef<HTMLCanvasElement>(null)
  const driver = useRef<ClawdDriver | null>(null)
  const latest = useRef({ prefs, status, items, onRightClick })
  latest.current = { prefs, status, items, onRightClick }

  useEffect(() => { driver.current?.sync(status, items) }, [status, items])

  useEffect(() => {
    const el = canvas.current!
    const box = el.parentElement!
    const mine = new ClawdDriver()
    driver.current = mine
    mine.sync(latest.current.status, latest.current.items)
    const dials = (): { size: number } => ({ size: latest.current.prefs.size })
    const live = begin(mine.doing, outfitNow(latest.current.prefs), undefined, MOST_HELPERS, {}, Date.now(), dials())
    const calm = matchMedia('(prefers-reduced-motion: reduce)')
    const isStill = (): boolean => calm.matches && !latest.current.prefs.alwaysMove
    let width = box.clientWidth
    const roomNow = (): number => {
      const size = latest.current.prefs.size / 100
      return Math.max(0, Math.min(MOST_HELPERS, Math.floor((width - FREE - WIDTH * size) / (HELPER_WIDTH * size))))
    }
    let parts: Part[] = []
    let drawn = ''
    const show = (): void => {
      const room = roomNow()
      const { size, color } = latest.current.prefs
      const scale = (size / 100) * devicePixelRatio
      parts = draw(live, room, isStill())
      const key = `${room} ${scale} ${color} ${JSON.stringify(parts)}`
      if (key === drawn) return
      drawn = key
      const [w, h] = [Math.round((WIDTH + room * HELPER_WIDTH) * scale), Math.round(HEIGHT * scale)]
      if (el.width !== w || el.height !== h) {
        el.width = w
        el.height = h
        el.style.width = `${w / devicePixelRatio}px`
        el.style.height = `${h / devicePixelRatio}px`
      }
      const pen = el.getContext('2d')!
      pen.clearRect(0, 0, w, h)
      for (const [x, y, across, down, fill] of parts) {
        // Whole screen pixels, so neighbouring pieces never show a gap.
        const [left, top] = [Math.round(x * scale), Math.round(y * scale)]
        pen.fillStyle = recolor(fill, color)
        pen.fillRect(left, top, Math.round((x + across) * scale) - left, Math.round((y + down) * scale) - top)
      }
    }
    let frames = 0
    const timer = setInterval(() => {
      if (document.hidden) return
      const room = roomNow()
      const still = isStill()
      if (live.dials.size !== latest.current.prefs.size) setDials(live, dials())
      const outfit = outfitNow(latest.current.prefs)
      if (!isSameEveryone(live.wants, outfit)) live.wants = outfit // he changes behind his computer
      hear(live, mine.doing)
      frames = (frames + 1) % FRAMES_PER_TICK
      live.now = Date.now()
      if (frames === 0) tick(live, document.hasFocus() && !still, room)
      deliver(live, room, still)
      move(live, room, still)
      step(live, still)
      if (frames === 0 || isMoving(live) || isGreeting(live) || isTypingAway(live) || isSwarming(live)) show()
    }, FRAME_MS)
    const resized = new ResizeObserver(() => { width = box.clientWidth; show() })
    resized.observe(box)
    // Listened for on the window, so the empty space around him never blocks the conversation behind it.
    const onPress = (event: MouseEvent, button: 'left' | 'right'): void => {
      const at = el.getBoundingClientRect()
      const scale = latest.current.prefs.size / 100
      const [x, y] = [(event.clientX - at.left) / scale, (event.clientY - at.top) / scale]
      if (x < 0 || y < 0 || x >= at.width / scale || y >= at.height / scale) return
      if (!parts.some(([left, top, w, h]) => x >= left && x < left + w && y >= top && y < top + h)) return
      if (button === 'right') event.preventDefault()
      press(live, roomNow(), { type: 'down', button, x: 0, y: 0, fine: { x: x / PER_COLUMN, y: y / PER_ROW } }, () => draw(live, roomNow(), isStill()), () => latest.current.onRightClick?.())
      show()
    }
    const onDown = (event: PointerEvent): void => { if (event.button === 0) onPress(event, 'left') }
    const onMenu = (event: MouseEvent): void => onPress(event, 'right')
    addEventListener('pointerdown', onDown)
    addEventListener('contextmenu', onMenu)
    show()
    return () => {
      clearInterval(timer)
      resized.disconnect()
      removeEventListener('pointerdown', onDown)
      removeEventListener('contextmenu', onMenu)
      mine.stop()
      driver.current = null
    }
  }, [])

  return <canvas ref={canvas} className="clawd" aria-hidden />
}
