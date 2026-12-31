import { useEffect, useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import type { ContextUsage } from '@shared/types'
import { api } from '../api'
import { continueFresh, run, useStore } from '../store'
import { tokens } from '../lib/format'
import { openTrim } from './LongChat'
import { MenuButton, Popover, type MenuEntry } from './ui'

const palette = ['#4d8ae6', '#d9703a', '#4aa58a', '#cc9633']
const presets = [200_000, 300_000, 400_000]
type Category = ContextUsage['categories'][number]
const upper = (n: number): string => tokens(n).toUpperCase()

export const nearCompact = (c: ContextUsage | null): boolean => !!c?.autoCompactThreshold && c.totalTokens >= c.autoCompactThreshold * 0.85

export const thresholdNote = 'Lower uses less of your limit. Claude summarizes older messages sooner. This applies to every model and is shared with Claude Code, so it also affects your terminal sessions.'

export function useThreshold(model?: string): { label: string; saving: boolean; custom: string | null; setCustom: (text: string | null) => void; save: (n: number) => Promise<void>; entries: () => MenuEntry[] } {
  const [current, setCurrent] = useState<number | null | undefined>(undefined)
  const [custom, setCustom] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    void run(api.getAutoCompact()).then((v) => { if (v) setCurrent((model ? v.perModel[model] : undefined) ?? v.global) })
  }, [model])
  const save = async (n: number): Promise<void> => {
    setSaving(true)
    if ((await run(api.setAutoCompact(n))) !== undefined) { setCurrent(n); setCustom(null) }
    setSaving(false)
  }
  return {
    label: typeof current === 'number' ? upper(current) : 'Default', saving, custom, setCustom, save,
    entries: () => [
      ...presets.map((p) => ({ label: upper(p), checked: current === p, onSelect: () => void save(p) })),
      { label: 'Custom…', checked: typeof current === 'number' && !presets.includes(current), onSelect: () => setCustom(String(current ?? 150_000)) }
    ]
  }
}

export function CustomThreshold({ custom, setCustom, save, saving }: Pick<ReturnType<typeof useThreshold>, 'custom' | 'setCustom' | 'save' | 'saving'>): ReactNode {
  if (custom === null) return null
  const value = Number(custom.replace(/[,_\s]/g, '').replace(/k$/i, '000'))
  return (
    <>
      <form onSubmit={(e) => { e.preventDefault(); if (value >= 100_000) void save(value) }}>
        <input className="field" autoFocus inputMode="numeric" aria-label="Custom threshold in tokens" value={custom} onChange={(e) => setCustom(e.target.value)} />
        <button type="submit" className="button primary" disabled={!(value >= 100_000) || saving}>Set</button>
        <button type="button" className="button" onClick={() => setCustom(null)}>Cancel</button>
      </form>
      {!(value >= 100_000) && <p className="danger">Enter at least 100,000 tokens.</p>}
    </>
  )
}

function Threshold(): ReactNode {
  const threshold = useThreshold(useStore((s) => (s.activeId ? s.data[s.activeId]?.context?.model : undefined)))
  return (
    <div className="threshold">
      <div className="threshold-row">
        <span>Auto-compact at</span>
        <MenuButton className="threshold-pick" label="Auto-compact threshold" align="end" disabled={threshold.saving} entries={threshold.entries}>{threshold.label}<ChevronDown size={15} aria-hidden /></MenuButton>
      </div>
      <CustomThreshold {...threshold} />
      <p>{thresholdNote}</p>
    </div>
  )
}

export function ContextMeter({ sessionId, context, busy }: { sessionId: string; context: ContextUsage | null; busy: boolean }): ReactNode {
  const hasMessages = useStore((s) => !!s.data[sessionId]?.items.length)
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const [state, setState] = useState<'idle' | 'loading'>('idle')
  const pct = context ? context.totalTokens / context.maxTokens : 0
  const refresh = (): void => { setState('loading'); void run(api.refreshContext(sessionId)).then(() => setState('idle')) }

  const all = context?.categories ?? []
  const used = all.filter((c) => c.kind === 'used').sort((a, b) => b.tokens - a.tokens)
  const reserved = [...all.filter((c) => c.kind === 'buffer'), ...all.filter((c) => c.kind === 'free')]
  const deferred = all.filter((c) => c.kind === 'deferred')
  const color = (c: Category): string => c.kind === 'free' ? '#3d3d3d' : c.kind === 'used' ? (palette[used.indexOf(c)] ?? '#969696') : '#5c5c5c'
  const row = (c: Category): ReactNode => (
    <li key={c.id} className={c.kind}>
      <i style={{ background: color(c) }} aria-hidden />
      <span>{c.name}{c.kind === 'deferred' && !/deferred/i.test(c.name) ? ' (deferred)' : ''}</span>
      <span className="num">{upper(c.tokens)}</span>
      <span className="share">{c.kind === 'deferred' ? '—' : `${((c.tokens / context!.maxTokens) * 100).toFixed(1)}%`}</span>
    </li>
  )

  return (
    <>
      <button type="button" className={`context-meter${nearCompact(context) ? ' near' : ''}`} aria-haspopup="dialog" aria-expanded={!!anchor}
        aria-label={context ? `Context window ${Math.round(pct * 100)}% used` : 'Context window'} title={context ? `Context: ${tokens(context.totalTokens)} of ${tokens(context.maxTokens)}` : 'Context window'}
        onClick={(e) => { setAnchor(anchor ? null : e.currentTarget.getBoundingClientRect()); if (!anchor) refresh() }}>
        <span><span style={{ width: `${Math.max(25, pct * 100)}%` }} /></span>
      </button>
      {anchor && (
        <Popover anchor={anchor} onClose={() => setAnchor(null)} className="context-popover" align="end" label="Context window">
          <div className="context-title">Context</div>
          {context ? (
            <>
              <div className="context-head"><span>{Math.round(pct * 100)}% used</span><span>{upper(context.totalTokens)} / {upper(context.maxTokens)}</span></div>
              <div className="context-bar" aria-hidden>
                {[...used, ...reserved.filter((c) => c.kind === 'buffer')].map((c) => <span key={c.id} style={{ width: `${(c.tokens / context.maxTokens) * 100}%`, background: color(c) }} />)}
              </div>
              <Threshold />
              <ul>{used.map(row)}</ul>
              <ul>{reserved.map(row)}</ul>
              {deferred.length > 0 && <ul>{deferred.map(row)}</ul>}
            </>
          ) : (
            <>
              <p className="popover-note" role="status">{state === 'loading' ? 'Measuring…' : 'No figures yet. They appear after the first turn.'}</p>
              <Threshold />
            </>
          )}
          {hasMessages && (
            <div className="context-actions">
              <button type="button" className="button" disabled={busy} title="Claude sums up older messages in this chat" onClick={() => { setAnchor(null); void run(api.send(sessionId, '/compact', [])) }}>Compact</button>
              <button type="button" className="button" disabled={busy} title="Cuts down old tool output without using tokens" onClick={() => { setAnchor(null); openTrim(sessionId) }}>Trim…</button>
              <button type="button" className="button" disabled={busy} title="Claude sums this chat up for a fresh one" onClick={() => { setAnchor(null); void continueFresh(sessionId) }}>Continue in new chat</button>
            </div>
          )}
        </Popover>
      )}
    </>
  )
}
