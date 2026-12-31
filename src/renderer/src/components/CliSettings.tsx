import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Search } from 'lucide-react'
import type { Result } from '@shared/types'
import { api } from '../api'
import catalogue from '../lib/cliSettings.json'
import { Row, Select } from './SettingRows'

interface Setting { key: string; topic: string; kind: string; options?: string[]; fallback: string; about: string }
export const CLI_SETTINGS = catalogue as Setting[]
type File = { path: string; text: string }
type Save = (work: Promise<Result<File>>) => Promise<boolean>

const valueAt = (data: unknown, key: string): unknown => key.split('.').reduce<any>((at, part) => (at && typeof at === 'object' && !Array.isArray(at) && Object.hasOwn(at, part) ? at[part] : undefined), data)
/** "autoCompactEnabled" reads better as "Auto compact enabled". */
const title = (key: string): string => { const words = key.split('.').map((part) => part.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(' ').map((w) => (/^[A-Z]{2,}s?$/.test(w) ? w : w.toLowerCase())).join(' ')).join(' › '); return words[0]!.toUpperCase() + words.slice(1) }

/** One line of text or a number. Saved on Return or when left; empty goes back to the default. */
function Line({ s, value, save }: { s: Setting; value: unknown; save: Save }): ReactNode {
  const saved = value === undefined ? '' : String(value)
  const [text, setText] = useState(saved)
  useEffect(() => setText(saved), [saved])
  const commit = async (): Promise<void> => {
    const plain = text.trim()
    if (plain === saved) return setText(saved)
    const next = !plain ? null : s.kind === 'number' ? Number(plain.replace(/[, ]/g, '')) : plain
    if (typeof next === 'number' && !Number.isFinite(next)) return setText(saved)
    if (!(await save(api.setCliSetting(s.key, next)))) setText(saved)
  }
  return <input className="field set-line" aria-label={title(s.key)} placeholder="Default" spellCheck={false} inputMode={s.kind === 'number' ? 'decimal' : undefined} value={text} onChange={(e) => setText(e.target.value)} onBlur={() => void commit()} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} />
}

function Big({ s, value, save, onClose }: { s: Setting; value: unknown; save: Save; onClose: () => void }): ReactNode {
  const list = s.kind === 'list' && (value === undefined || (Array.isArray(value) && value.every((one) => typeof one === 'string')))
  const [text, setText] = useState(value === undefined ? '' : list ? (value as string[]).join('\n') : JSON.stringify(value, null, 2))
  const [error, setError] = useState<string | null>(null)
  const commit = async (): Promise<void> => {
    let next: unknown = null
    if (text.trim()) try { next = list ? text.split('\n').map((one) => one.trim()).filter(Boolean) : JSON.parse(text) } catch (e) { return setError(e instanceof Error ? e.message : 'That is not valid JSON.') }
    if (await save(api.setCliSetting(s.key, next))) onClose()
  }
  return (
    <div className="set-big">
      <textarea className="field mono" autoFocus rows={Math.min(14, Math.max(4, text.split('\n').length + 1))} spellCheck={false} aria-label={title(s.key)} placeholder={list ? 'One per line' : 'JSON'} value={text} onChange={(e) => { setText(e.target.value); setError(null) }} />
      {error && <p className="danger" role="alert">{error}</p>}
      <div className="set-buttons"><button type="button" className="button primary" onClick={() => void commit()}>Save</button><button type="button" className="button" onClick={onClose}>Cancel</button><span className="muted">{list ? 'One per line. ' : ''}Leave it empty for the default.</span></div>
    </div>
  )
}

function Item({ s, value, save }: { s: Setting; value: unknown; save: Save }): ReactNode {
  const [open, setOpen] = useState(false)
  const name = title(s.key)
  const set = (next: unknown): void => { void save(api.setCliSetting(s.key, next)) }
  // A value of another kind than expected is only shown and edited as JSON.
  const odd = value !== undefined && ((s.kind === 'bool' && typeof value !== 'boolean') || (['enum', 'text'].includes(s.kind) && typeof value !== 'string') || (s.kind === 'number' && typeof value !== 'number'))
  const big = odd || s.kind === 'json' || s.kind === 'list'
  const count = Array.isArray(value) ? value.length : value && typeof value === 'object' ? Object.keys(value).length : null
  return (
    <>
      <Row label={<>{name}{value !== undefined && <i className="set-dot" title="Changed from the default" />}</>} note={<>{s.about}. <span className="set-default">Default: {s.fallback || 'unset'}</span></>}>
        {big ? <button type="button" className="button" aria-expanded={open} aria-label={`Edit ${name}`} onClick={() => setOpen(!open)}>{count === null ? value === undefined ? 'Set…' : 'Edit…' : `Edit ${count}…`}</button>
          : s.kind === 'bool' ? <Select label={name} value={value === undefined ? 'Default' : value ? 'On' : 'Off'} entries={() => [['Default', null], ['On', true], ['Off', false]].map(([label, next]) => ({ label: String(label), checked: (value ?? null) === next, onSelect: () => set(next) }))} />
          : s.kind === 'enum' ? <Select label={name} value={value === undefined ? 'Default' : String(value)} entries={() => [{ label: 'Default', checked: value === undefined, onSelect: () => set(null) }, ...s.options!.map((one) => ({ label: one, checked: one === value, onSelect: () => set(one) }))]} />
          : <Line s={s} value={value} save={save} />}
      </Row>
      {open && big && <Big s={odd ? { ...s, kind: 'json' } : s} value={value} save={save} onClose={() => setOpen(false)} />}
    </>
  )
}

function Raw({ file, save, reload }: { file: File; save: Save; reload: () => void }): ReactNode {
  const [text, setText] = useState(file.text)
  useEffect(() => setText(file.text), [file.text])
  const problem = useMemo(() => { try { JSON.parse(text); return null } catch (e) { return e instanceof Error ? e.message : 'Not valid JSON' } }, [text])
  return (
    <div className="set-raw">
      <textarea className="field mono" spellCheck={false} aria-label="settings.json" value={text} onChange={(e) => setText(e.target.value)} />
      {problem && text !== file.text && <p className="danger" role="status">{problem}</p>}
      <div className="set-buttons"><button type="button" className="button primary" disabled={text === file.text || !!problem} onClick={() => void save(api.saveCliSettings(text, file.text))}>Save</button><button type="button" className="button" onClick={() => { setText(file.text); reload() }}>Reload from disk</button></div>
    </div>
  )
}

export function CliSettings({ query }: { query: string }): ReactNode {
  const [file, setFile] = useState<File | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [raw, setRaw] = useState(false)
  const [changed, setChanged] = useState(false)
  const [filter, setFilter] = useState(query)
  const save: Save = async (work) => {
    const r = await work
    if (r.ok) { setFile(r.value); setError(null) } else setError(r.message)
    return r.ok
  }
  const reload = (): void => { void save(api.getCliSettings()) }
  useEffect(reload, [])
  const parsed = useMemo((): { data: unknown } | null => { try { return { data: file?.text.trim() ? JSON.parse(file.text) : {} } } catch { return null } }, [file])
  const words = filter.trim().toLowerCase()
  if (!file) return error ? <p className="danger" role="alert">{error}</p> : null
  const shown = CLI_SETTINGS.filter((s) => (!words || `${s.key} ${title(s.key)} ${s.about} ${s.topic}`.toLowerCase().includes(words)) && (!changed || valueAt(parsed?.data, s.key) !== undefined))
  const broken = !parsed
  return (
    <>
      <section aria-labelledby="set-cli">
        <div className="set-top">
          <h3 id="set-cli">Claude Code</h3>
          <div className="segmented text" role="group" aria-label="View"><button type="button" aria-pressed={!raw && !broken} disabled={broken} onClick={() => setRaw(false)}>List</button><button type="button" aria-pressed={raw || broken} onClick={() => setRaw(true)}>JSON</button></div>
        </div>
        <p className="set-credit">These are saved in {file.path.replace(/^\/Users\/[^/]+/, '~')} and also apply in the terminal. New chats use them right away. A copy of the file is kept in ~/.claude/backups before every change.</p>
        {error && <p className="danger" role="alert">{error}</p>}
        {broken && <p className="danger" role="alert">The file isn’t valid JSON, so the list can’t be shown. Fix it below.</p>}
        {!raw && !broken && (
          <div className="set-filter">
            <label className="set-search"><Search size={16} strokeWidth={1.6} aria-hidden /><input type="text" placeholder={`Search ${CLI_SETTINGS.length} settings`} aria-label="Search Claude Code settings" spellCheck={false} value={filter} onChange={(e) => setFilter(e.target.value)} /></label>
            <button type="button" className={`button${changed ? ' on' : ''}`} aria-pressed={changed} onClick={() => setChanged(!changed)}>Only changed</button>
          </div>
        )}
      </section>
      {raw || broken ? <Raw file={file} save={save} reload={reload} /> : [...new Set(shown.map((s) => s.topic))].map((topic) => (
        <section key={topic} className="set-topic" aria-label={topic}>
          <h3>{topic}</h3>
          {shown.filter((s) => s.topic === topic).map((s) => <Item key={s.key} s={s} value={valueAt(parsed!.data, s.key)} save={save} />)}
        </section>
      ))}
      {!raw && !broken && !shown.length && <p className="set-empty" role="status">No settings match.</p>}
    </>
  )
}
