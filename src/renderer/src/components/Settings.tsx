import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Bell, CircleUserRound, Gauge, Layers, Mic, Palette, Search, Settings2, Shirt, SquareTerminal, X } from 'lucide-react'
import { Clawd } from '../clawd/Clawd'
import { CLAWD_COLORS, clawdPrefs, type ClawdColor, type ClawdPrefs } from '../clawd/prefs'
import { setPrefs, useForNewSessions, useStore, type SettingsPage } from '../store'
import { ago } from '../lib/format'
import { CustomThreshold, thresholdNote, useThreshold } from './ContextPopover'
import { Bar, kindLabel } from './Sidebar'
import { Wardrobe } from './Wardrobe'
import { DictationSettings, General, Notifications } from './AppSettings'
import { CLI_SETTINGS, CliSettings } from './CliSettings'
import { Row, Select, Switch } from './SettingRows'
import { useNow, useOverlay } from './ui'

const NOTHING: never[] = []
const SIZES = [75, 100, 125, 150] as const
const open = (settings: SettingsPage | null): void => useStore.setState({ settings })

/** What each page holds, which is also what Search looks through. */
const PAGES: { id: SettingsPage; label: string; icon: typeof Gauge; words: string; after?: true }[] = [
  { id: 'accounts', label: 'Accounts', icon: CircleUserRound, words: 'account for new sessions add account rename remove sign in' },
  { id: 'usage', label: 'Usage', icon: Gauge, words: 'plan usage limits 5-hour weekly', after: true },
  { id: 'general', label: 'General', icon: Settings2, words: 'launch login recovery reopen restore idle processes memory tools checklist todowrite todo senduserfile files' },
  { id: 'notifications', label: 'Notifications', icon: Bell, words: 'sound alert test finish permission question limit' },
  { id: 'dictation', label: 'Dictation', icon: Mic, words: 'voice speech microphone language' },
  { id: 'appearance', label: 'Appearance', icon: Palette, words: 'clawd color purple orange size motion animation mascot' },
  { id: 'wardrobe', label: 'Clawd’s wardrobe', icon: Shirt, words: 'clawd costume outfit style teams hats clothes accessories minis', after: true },
  { id: 'code', label: 'Context', icon: Layers, words: 'context auto-compact threshold tokens' },
  { id: 'cli', label: 'Claude Code', icon: SquareTerminal, words: `settings.json json permissions hooks ${CLI_SETTINGS.map((one) => `${one.key} ${one.about}`).join(' ')}` }
]

function Accounts(): ReactNode {
  const accounts = useStore((s) => s.accounts)
  const newId = useStore((s) => s.draftConfig?.accountId)
  return (
    <section aria-labelledby="set-accounts">
      <h3 id="set-accounts">Accounts</h3>
      <Row label="Account for new sessions" note="Each session keeps the account it started with until you change it.">
        <Select label="Account for new sessions" value={accounts.find((a) => a.id === newId)?.label ?? 'None'} disabled={!accounts.length}
          entries={() => accounts.map((a) => ({ label: a.label, checked: a.id === newId, disabled: !a.ready, onSelect: () => useForNewSessions(a.id) }))} />
      </Row>
      {accounts.map((a) => (
        <Row key={a.id} label={a.label} note={[kindLabel(a), a.plan].filter(Boolean).join(' · ')}>
          <div className="set-buttons">
            <button type="button" className="button" aria-label={`Rename ${a.label}`} onClick={() => useStore.setState({ dialog: { kind: 'rename-account', account: a } })}>Rename</button>
            {a.kind !== 'login' && <button type="button" className="button" aria-label={`Remove ${a.label}`} onClick={() => useStore.setState({ dialog: { kind: 'remove-account', account: a } })}>Remove</button>}
          </div>
        </Row>
      ))}
      <Row label="Add another account" note="Sign in through your browser. Your terminal login doesn’t change.">
        <button type="button" className="button" onClick={() => useStore.setState({ dialog: { kind: 'add-account' }, addEvent: null })}>Add account</button>
      </Row>
    </section>
  )
}

function Usage(): ReactNode {
  const accounts = useStore((s) => s.accounts)
  const now = useNow(60_000)
  if (!accounts.length) return <section><h3>Usage</h3><p className="set-empty">Add an account to see its plan limits.</p></section>
  return accounts.map((a) => (
    <section key={a.id} aria-label={`Usage for ${a.label}`}>
      <h3>{a.label}{a.usage && <small> · updated {ago(now - a.usage.asOf)}</small>}</h3>
      {a.usage ? <div className="set-usage"><Bar label="5-hour limit" w={a.usage.fiveHour} /><Bar label="Weekly · all models" w={a.usage.sevenDay} /></div>
        : <p className="set-empty">{a.ready ? 'No usage figures yet. They appear after the first turn.' : 'Not signed in.'}</p>}
    </section>
  ))
}

const swatch = (color: ClawdColor): ReactNode => <i className="swatch" style={{ background: CLAWD_COLORS[color].body }} aria-hidden />
function Appearance(): ReactNode {
  const prefs = clawdPrefs(useStore((s) => s.prefs.clawd))
  const set = (patch: Partial<ClawdPrefs>): void => setPrefs({ clawd: { ...prefs, ...patch } })
  return (
    <section aria-labelledby="set-clawd">
      <h3 id="set-clawd">Clawd</h3>
      {prefs.show && <div className="clawd-preview" aria-hidden><Clawd prefs={prefs} status="idle" items={NOTHING} /></div>}
      <Row label="Show Clawd on the message box" note="Clawd acts out what Claude is doing."><Switch label="Show Clawd on the message box" on={prefs.show} onChange={(show) => set({ show })} /></Row>
      <Row label="Color">
        <Select label="Color" value={CLAWD_COLORS[prefs.color].name} icon={swatch(prefs.color)} disabled={!prefs.show}
          entries={() => (Object.keys(CLAWD_COLORS) as ClawdColor[]).map((color) => ({ label: CLAWD_COLORS[color].name, icon: swatch(color), checked: prefs.color === color, onSelect: () => set({ color }) }))} />
      </Row>
      <Row label="Size">
        <Select label="Size" value={`${prefs.size}%`} disabled={!prefs.show} entries={() => SIZES.map((size) => ({ label: `${size}%`, checked: prefs.size === size, onSelect: () => set({ size }) }))} />
      </Row>
      <Row label="Always animate" note="Clawd keeps moving even when Reduce Motion is on in macOS."><Switch label="Always animate" on={prefs.alwaysMove} disabled={!prefs.show} onChange={(alwaysMove) => set({ alwaysMove })} /></Row>
      <Row label="Outfit" note="You can also type /clawd in the message box, or right-click Clawd."><button type="button" className="button" onClick={() => open('wardrobe')}>Open wardrobe</button></Row>
      <p className="set-credit">Clawd’s animations come from <a className="link accent" href="https://github.com/samyin999/busy-clawd" target="_blank" rel="noreferrer">busy-clawd</a> by samyin999.</p>
    </section>
  )
}

function Code(): ReactNode {
  const threshold = useThreshold()
  return (
    <section aria-labelledby="set-context">
      <h3 id="set-context">Context</h3>
      <Row label="Auto-compact at" note={thresholdNote}><Select label="Auto-compact at" value={threshold.label} disabled={threshold.saving} entries={threshold.entries} /></Row>
      <CustomThreshold {...threshold} />
    </section>
  )
}

const BODY: Record<SettingsPage, (props: { query: string }) => ReactNode> = { general: General, notifications: Notifications, dictation: DictationSettings, cli: CliSettings, accounts: Accounts, usage: Usage, appearance: Appearance, wardrobe: Wardrobe, code: Code }

function Window({ page }: { page: SettingsPage }): ReactNode {
  const ref = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const words = query.trim().toLowerCase()
  const found = useMemo(() => PAGES.filter((p) => `${p.label} ${p.words}`.toLowerCase().includes(words)), [words])
  useOverlay(() => open(null))
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    ref.current?.focus()
    return () => before?.focus()
  }, [])
  useEffect(() => { body.current?.scrollTo(0, 0) }, [page])
  const Page = BODY[page]
  return createPortal(
    <div className="scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) open(null) }}>
      <div ref={ref} className="settings" role="dialog" aria-modal="true" aria-labelledby="settings-title" tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key !== 'Tab' || !ref.current?.contains(e.target as Node)) return
          const f = [...ref.current.querySelectorAll<HTMLElement>('button:not(:disabled), input, textarea, a[href]')]
          const [first, last] = [f[0], f[f.length - 1]]
          if (document.activeElement === (e.shiftKey ? first : last) || (e.shiftKey && document.activeElement === ref.current)) { e.preventDefault(); (e.shiftKey ? last : first)?.focus() }
        }}>
        <header><h2 id="settings-title">Settings</h2><button type="button" className="icon-button" aria-label="Close settings" onClick={() => open(null)}><X size={20} strokeWidth={1.6} /></button></header>
        <nav aria-label="Settings">
          <label className="set-search"><Search size={16} strokeWidth={1.6} aria-hidden /><input type="text" placeholder="Search" aria-label="Search settings" spellCheck={false} value={query}
            onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && found[0]) open(found[0].id) }} /></label>
          {found.map(({ id, label, icon: Icon, after }, i) => (
            <div key={id}>
              <button type="button" className="set-page" aria-current={page === id ? 'page' : undefined} onClick={() => open(id)}><Icon size={17} strokeWidth={1.6} aria-hidden />{label}</button>
              {after && i < found.length - 1 && <hr />}
            </div>
          ))}
          {!found.length && <p className="set-empty" role="status">No settings match “{query.trim()}”.</p>}
        </nav>
        <div ref={body} className="set-body"><Page key={page} query={page === 'cli' && !/claude code/i.test(query) ? query.trim() : ''} /></div>
      </div>
    </div>,
    document.body
  )
}

export function Settings(): ReactNode {
  const page = useStore((s) => s.settings)
  return page && <Window page={page} />
}
