import { memo, useMemo, useState, type ReactNode } from 'react'
import type { Everyone, Look } from '../clawd/busy-clawd/types'
import { CREWS } from '../clawd/busy-clawd/hooks/crews'
import { isSameEveryone, NOBODY, WARDROBE } from '../clawd/busy-clawd/hooks/wardrobe'
import { figure } from '../clawd/figures'
import { clawdPrefs, outfitNow, recolor, type ClawdColor } from '../clawd/prefs'
import { setPrefs, useStore } from '../store'

type Slot = 'hat' | 'clothes' | 'accessory'
const TABS = [['teams', 'Teams'], ['hat', 'Hats'], ['clothes', 'Clothes'], ['accessory', 'Accessories']] as const
const SEATS = [0, 1, 2, 3, 4, 5]
const nameOf = (who: number): string => (who ? `Mini ${who}` : 'Clawd')
const lookOf = (all: Everyone, who: number): Look => (who ? all.minis[who - 1] ?? {} : all.him)
const withLook = (all: Everyone, who: number, look: Look): Everyone =>
  who ? { him: all.him, minis: all.minis.map((one, i) => (i === who - 1 ? look : one)) as unknown as Everyone['minis'] } : { ...all, him: look }

const Pieces = ({ look, who, color }: { look: Look; who: number; color: ClawdColor }): ReactNode =>
  figure(look, who).map(([x, y, w, h, fill], i) => <rect key={i} x={x} y={y} width={w} height={h} fill={recolor(fill, color)} />)
/** One of them. A mini is drawn at twice its size, so it fills the same place. */
const One = memo(function One({ look, who, color }: { look: Look; who: number; color: ClawdColor }): ReactNode {
  return <svg viewBox={who ? '-13 -21 26 21' : '-26 -42 52 42'} shapeRendering="crispEdges" aria-hidden><Pieces look={look} who={who} color={color} /></svg>
})
const Team = memo(function Team({ him, minis, color }: Everyone & { color: ClawdColor }): ReactNode {
  return (
    <svg viewBox="-44 -34 88 50" shapeRendering="crispEdges" aria-hidden>
      <Pieces look={him} who={0} color={color} />
      {minis.map((look, i) => <g key={i} transform={`translate(${(i - 2) * 17} 16)`}><Pieces look={look} who={i + 1} color={color} /></g>)}
    </svg>
  )
})

/** What `/clawd` opens: teams for everyone at once, or single things for whoever is selected. */
export function Wardrobe(): ReactNode {
  const kept = useStore((s) => s.prefs.clawd)
  const prefs = useMemo(() => clawdPrefs(kept), [kept])
  const now = useMemo(() => outfitNow(prefs), [prefs])
  const [tab, setTab] = useState<'teams' | Slot>('teams')
  const [who, setWho] = useState(0)
  const { color } = prefs
  const wear = (outfit: Everyone): void => setPrefs({ clawd: { ...prefs, outfit } })
  const toggle = (slot: Slot, id: string): void => {
    // The hat of the season was not picked, so it goes with the first thing that is.
    const all = prefs.outfit ? now : NOBODY
    const { [slot]: before, ...rest } = lookOf(all, who)
    wear(withLook(all, who, before === id ? rest : { ...rest, [slot]: id }))
  }
  return (
    <section aria-labelledby="set-wardrobe">
      <div className="wardrobe-head"><h3 id="set-wardrobe">Clawd’s wardrobe</h3>
        <button type="button" className="button" disabled={isSameEveryone(now, NOBODY)} onClick={() => wear(NOBODY)}>Take everything off</button></div>
      {!prefs.show && <div className="set-row"><div><span>Clawd is hidden</span></div><button type="button" className="button" onClick={() => setPrefs({ clawd: { ...prefs, show: true } })}>Show Clawd</button></div>}
      <div className="wardrobe-seats" role="group" aria-label="Who to dress">
        {SEATS.map((seat) => (
          <button key={seat} type="button" aria-pressed={tab !== 'teams' && who === seat} onClick={() => { setWho(seat); if (tab === 'teams') setTab('hat') }}>
            <One look={lookOf(now, seat)} who={seat} color={color} />{nameOf(seat)}
          </button>
        ))}
      </div>
      <div className="wardrobe-tabs">
        <div className="segmented text" role="group" aria-label="What to pick">{TABS.map(([id, label]) => <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}>{label}</button>)}</div>
        <span className="muted">{tab === 'teams' ? 'Dresses Clawd and all five minis' : `For ${nameOf(who)}. Click again to take it off.`}</span>
      </div>
      <div className={`wardrobe-grid ${tab}`}>
        {tab === 'teams' ? Object.entries(CREWS).map(([id, { name, him, minis }]) => (
          <button key={id} type="button" aria-pressed={isSameEveryone({ him, minis }, now)} onClick={() => wear({ him, minis })}><Team him={him} minis={minis} color={color} /><span>{name}</span></button>
        )) : Object.entries(WARDROBE[tab]).map(([id, { name }]) => (
          <button key={`${tab}/${id}`} type="button" aria-pressed={lookOf(now, who)[tab] === id} onClick={() => toggle(tab, id)}><Item slot={tab} id={id} who={who} color={color} /><span>{name}</span></button>
        ))}
      </div>
    </section>
  )
}
const Item = memo(function Item({ slot, id, who, color }: { slot: Slot; id: string; who: number; color: ClawdColor }): ReactNode {
  const look = useMemo(() => ({ [slot]: id }), [slot, id])
  return <One look={look} who={who} color={color} />
})
