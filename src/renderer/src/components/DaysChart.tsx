import { useState, type PointerEvent, type ReactNode } from 'react'
import type { Point } from '@shared/usage'

// Drawn in a box of this height, and as wide as asked.
export const [W, H, RIGHT_GAP, TOP, BOTTOM] = [340, 138, 6, 8, 116]
export const across = (e: PointerEvent<SVGSVGElement>, width = W): number => { const box = e.currentTarget.getBoundingClientRect(); return ((e.clientX - box.left) / box.width) * width }
const long = (at: number, week: boolean): string => new Date(at).toLocaleDateString('en-US', week ? { weekday: 'long' } : { month: 'short', day: 'numeric' })
const short = (at: number, week: boolean): string => new Date(at).toLocaleDateString('en-US', week ? { weekday: 'short' } : { month: 'short', day: 'numeric' })

/** A bar per day, today last. The heading says the day under the pointer. */
export function DaysChart({ title, days, show, note, width = W }: { title: string; days: Point[]; show: (value: number) => string; note?: string; width?: number }): ReactNode {
  const [over, setOver] = useState<number | null>(null)
  const week = days.length <= 7, right = width - RIGHT_GAP, step = (right - 4) / days.length, thick = Math.max(1, Math.min(24, step - 2))
  const most = Math.max(...days.map(([, value]) => value)), peak = days.findIndex(([, value]) => value === most)
  // As many dates as fit, counted back from today.
  const every = Math.ceil((week ? 40 : 56) / step)
  const index = Math.min(over ?? days.length - 1, days.length - 1)
  const chosen = days[index]!
  return (
    <figure>
      <figcaption><span>{title}</span><span>{over === null || index === days.length - 1 ? 'Today' : long(chosen[0], week)}: {show(chosen[1])}</span></figcaption>
      <svg viewBox={`0 0 ${width} ${H}`} style={{ maxWidth: width * 1.3 }} role="img" aria-label={`${title}: ${days.map(([at, value]) => `${long(at, week)} ${show(value)}`).join(', ')}`}
        onPointerMove={(e) => setOver(Math.max(0, Math.min(days.length - 1, Math.floor((across(e, width) - 4) / step))))} onPointerLeave={() => setOver(null)}>
        <rect width={width} height={H} fill="none" pointerEvents="all" />
        <line className="grid" x1={4} x2={right} y1={BOTTOM} y2={BOTTOM} />
        {days.map(([at, value], i) => {
          const high = value && most ? Math.max(2, (value / most) * (BOTTOM - TOP - 16)) : 0, middle = 4 + i * step + step / 2, left = middle - thick / 2, r = Math.min(4, high, thick / 2)
          const edge = middle > right - 24 ? 'end' : middle < 28 ? 'start' : 'middle', x = edge === 'end' ? right : edge === 'start' ? 4 : middle
          return (
            <g key={at} className={i === index ? 'on' : ''}>
              {high > 0 && <path className="bar" d={`M${left} ${BOTTOM}V${BOTTOM - high + r}q0 ${-r} ${r} ${-r}h${thick - 2 * r}q${r} 0 ${r} ${r}V${BOTTOM}Z`} />}
              {i === peak && most > 0 && <text x={week ? middle : x} y={BOTTOM - high - 5} textAnchor={week ? 'middle' : edge}>{show(value)}</text>}
              {(days.length - 1 - i) % every === 0 && <text x={week ? middle : x} y={H - 5} textAnchor={week ? 'middle' : edge}>{short(at, week)}</text>}
            </g>
          )
        })}
      </svg>
      {note && <p>{note}</p>}
    </figure>
  )
}
