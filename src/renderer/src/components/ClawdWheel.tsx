import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { figure } from '../clawd/figures'
import { CLAWD_COLORS, clawdPrefs, outfitNow, recolor } from '../clawd/prefs'
import { randomVerb } from '../lib/verbs'
import { useStore } from '../store'

const SPOKES = [0, 30, 60, 90, 120, 150]

/** Clawd running in a wheel, for a wait of unknown length. It only moves by CSS transforms, so it stays smooth while the app is busy. */
export function ClawdWheel({ label }: { label: string }): ReactNode {
  const kept = useStore((s) => s.prefs.clawd)
  const { color, pieces } = useMemo(() => { const prefs = clawdPrefs(kept); return { color: prefs.color, pieces: figure(outfitNow(prefs).him, 0) } }, [kept])
  const [verb, setVerb] = useState(randomVerb)
  useEffect(() => { const timer = setInterval(() => setVerb(randomVerb()), 2200); return () => clearInterval(timer) }, [])
  // His four legs are the only pieces of his own color that are this shape.
  const isLeg = ([, y, w, h, fill]: (typeof pieces)[number]): boolean => fill === CLAWD_COLORS.orange.body && w === 2 && h === 5 && y === -5
  const legs = pieces.filter(isLeg)
  const rect = ([x, y, w, h, fill]: (typeof pieces)[number], key: number, className?: string): ReactNode => <rect key={key} className={className} x={x} y={y} width={w} height={h} fill={recolor(fill, color)} />
  return (
    <div className="clawd-wheel" role="status" aria-label={label}>
      <svg viewBox="-60 -60 120 128" width="168" height="179" aria-hidden>
        <path className="wheel-stand" d="M0 0L-30 65M0 0L30 65M-40 65H40" />
        <g className="wheel-turn">
          <circle className="wheel-rim" r="54" />
          {SPOKES.map((turn) => <path key={turn} className="wheel-spoke" transform={`rotate(${turn})`} d="M-52 0H52" />)}
          {[...SPOKES, ...SPOKES.map((turn) => turn + 180)].map((turn) => <rect key={turn} className="wheel-rung" transform={`rotate(${turn + 15})`} x="50" y="-2" width="5" height="4" rx="1" />)}
        </g>
        <g transform="translate(0 49)" shapeRendering="crispEdges">
          {legs.map((one, i) => rect(one, i, `wheel-leg${i % 2 ? ' other' : ''}`))}
          <g className="wheel-run">{pieces.filter((one) => !isLeg(one)).map((one, i) => rect(one, i))}</g>
        </g>
      </svg>
      <p key={verb} aria-hidden>{verb}…</p>
    </div>
  )
}
