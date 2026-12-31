import { SendLaterButton, Waiting } from './SendLater'
import { GitStatus } from './GitStatus'
import { LimitCard } from './LimitCard'
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowUp, ChevronDown, File, FileText, Folder, Paperclip, Plus, ShieldCheck, Square, SquareSlash, X } from 'lucide-react'
import type { Attachment, CommandInfo, Effort, SessionConfig } from '@shared/types'
import { api } from '../api'
import { configure, continueFresh, draftKey, run, send, setDraft, setPrefs, showUsage, useStore, type Draft } from '../store'
import { basename, effortLabel, modes, modelName } from '../lib/format'
import { inlineSrc } from './Images'
import { ContextMeter, nearCompact } from './ContextPopover'
import { dropQueued } from './Queued'
import { DictationBar, MicButton, useDictation } from './Dictation'
import { Clawd } from '../clawd/Clawd'
import { clawdCommand, clawdPrefs } from '../clawd/prefs'
import { MenuButton, overlays, useOverlay, type MenuEntry } from './ui'

const noItems: never[] = []
const empty: Draft = { text: '', attachments: [] }
const MAX_FILE = 20 * 1024 * 1024

const readFile = (f: File): Promise<Attachment> => new Promise((resolve, reject) => {
  const r = new FileReader()
  r.onload = () => resolve({ name: f.name || 'pasted-image.png', path: null, mediaType: f.type || 'application/octet-stream', dataBase64: String(r.result).split(',')[1] ?? '' })
  r.onerror = () => reject(r.error)
  r.readAsDataURL(f)
})

export async function addFiles(key: string, files: File[]): Promise<void> {
  const tooBig = files.filter((f) => f.size > MAX_FILE)
  if (tooBig.length) useStore.setState({ failure: { code: 'invalid', message: `${tooBig[0]!.name} is larger than 20 MB. Mention it with @ instead.` } })
  try {
    const next = await Promise.all(files.filter((f) => f.size <= MAX_FILE).map(readFile))
    const d = useStore.getState().drafts[key] ?? empty
    setDraft(key, { ...d, attachments: [...d.attachments, ...next] })
  } catch {
    useStore.setState({ failure: { code: 'failed', message: 'That item could not be read. Folders cannot be attached.' } })
  }
}

interface Suggestion { label: string; detail: string; insert: string; start: number; title?: string; group?: string; match: string }

// The contract does not say which commands are built in, so they are told apart by name.
const builtIn = new Set(['add-dir', 'agents', 'clawd', 'clear', 'compact', 'config', 'context', 'cost', 'doctor', 'export', 'help', 'hooks', 'init', 'login', 'logout', 'mcp', 'memory', 'model', 'permissions', 'pr-comments', 'remote-control', 'resume', 'review', 'rewind', 'security-review', 'status', 'statusline', 'usage', 'vim'])

/** Handled here, so they take the place of any the CLI has by the same name. */
const OURS: CommandInfo[] = [
  { name: 'clawd', description: 'Open Clawd’s wardrobe, or turn Clawd on or off', argumentHint: '[on|off]' },
  { name: 'usage', description: 'Show your plan usage, its resets and your pace', argumentHint: '' },
  { name: 'remote-control', description: 'Continue this chat on your phone or in the browser', argumentHint: '[on|off]' }
]

function useSuggestions(id: string | null, cwd: string, text: string, caret: number): { list: Suggestion[]; kind: 'slash' | 'at'; state: 'closed' | 'loading' | 'ready' | 'failed' } {
  const slash = /^\/([\w:-]*)$/.exec(text.slice(0, caret))
  const at = /(^|\s)@([^\s@]*)$/.exec(text.slice(0, caret))
  const [commands, setCommands] = useState<{ of: string; list: CommandInfo[]; failed: boolean } | null>(null)
  const [files, setFiles] = useState<{ q: string; list: string[] } | null>(null)
  const q = at?.[2]
  const of = `${id ?? 'new'} ${cwd}`
  useEffect(() => {
    if (!slash || !cwd) return
    let live = true
    void api.listCommands(id, cwd).then((r) => live && setCommands({ of, list: r.ok ? r.value : [], failed: !r.ok }))
    return () => { live = false }
  }, [!!slash, of])
  useEffect(() => {
    if (q === undefined || !cwd) return
    let live = true
    const t = setTimeout(() => void api.suggestFiles(cwd, q).then((r) => live && setFiles({ q, list: r.ok ? r.value : [] })), 80)
    return () => { live = false; clearTimeout(t) }
  }, [q, cwd])
  return useMemo(() => {
    if (slash && cwd) {
      if (commands?.of !== of) return { list: [], kind: 'slash', state: 'loading' }
      if (commands.failed) return { list: [], kind: 'slash', state: 'failed' }
      const s = slash[1]!.toLowerCase()
      const hits = [...OURS, ...commands.list.map((c) => ({ ...c, name: c.name.replace(/^\//, '') })).filter((c) => !OURS.some((own) => own.name === c.name))].filter((c) => c.name.toLowerCase().includes(s))
        // Names that start with what was typed come first.
        .sort((a, b) => Number(b.name.toLowerCase().startsWith(s)) - Number(a.name.toLowerCase().startsWith(s)))
      return {
        kind: 'slash', state: 'ready',
        list: [['Commands', hits.filter((c) => builtIn.has(c.name))], ['Skills', hits.filter((c) => !builtIn.has(c.name))]]
          .flatMap(([group, list]) => (list as CommandInfo[]).slice(0, 50)
            .map((c) => ({ label: c.name, detail: c.argumentHint, title: c.description, group: group as string, insert: `/${c.name} `, start: 0, match: s })))
      }
    }
    if (q !== undefined && cwd) {
      if (!files) return { list: [], kind: 'at', state: 'loading' }
      return {
        kind: 'at', state: 'ready',
        list: files.list.slice(0, 50).map((f) => ({ label: basename(f), detail: f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '', insert: `@${f} `, start: caret - q.length - 1, match: q.toLowerCase() }))
      }
    }
    return { list: [], kind: 'slash', state: 'closed' }
  }, [slash?.[1], q, commands, files, id, cwd, caret])
}

function Emphasis({ text, match }: { text: string; match: string }): ReactNode {
  const i = match ? text.toLowerCase().indexOf(match) : -1
  if (i < 0) return text
  return <>{text.slice(0, i)}<b>{text.slice(i, i + match.length)}</b>{text.slice(i + match.length)}</>
}

export function Composer({ hero }: { hero?: boolean }): ReactNode {
  const id = useStore((s) => s.activeId)
  const data = useStore((s) => (s.activeId ? s.data[s.activeId] : undefined))
  const session = useStore((s) => s.sessions.find((x) => x.id === s.activeId))
  const draftConfig = useStore((s) => s.draftConfig)
  const accounts = useStore((s) => s.accounts)
  const models = useStore((s) => s.models)
  const sessions = useStore((s) => s.sessions)
  const height = useStore((s) => s.prefs.composerHeight)
  const clawd = clawdPrefs(useStore((s) => s.prefs.clawd))
  const key = draftKey(id)
  const draft = useStore((s) => s.drafts[key]) ?? empty
  const config: SessionConfig | null = id ? (data?.config ?? null) : draftConfig
  const ref = useRef<HTMLTextAreaElement>(null)
  const [caret, setCaret] = useState(0)
  const [active, setActive] = useState(0)
  const [dismissed, setDismissed] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const running = session?.status === 'running' || session?.status === 'waiting'
  const account = accounts.find((a) => a.id === config?.accountId)
  // Chats started elsewhere carry a full model id (claude-sonnet-5-6) where the list has a short one (sonnet).
  const model = models.find((m) => m.value === config?.model) ?? models.find((m) => !!config && m.displayName === modelName(config.model))
  // "Default (recommended)" says less than the model it stands for, which its description starts with.
  const modelLabel = !config ? '' : model?.value === 'default' ? /^[A-Z][a-z]+ [\d.]+(?= · )/.exec(model.description)?.[0] ?? model.displayName : model?.displayName ?? modelName(config.model)
  const blocked = !!session?.externallyOpen
  // A question or plan replaces the composer; a permission request leaves it usable.
  const hidden = !!data?.pending.some((p) => p.kind !== 'permission')
  const asked = !!data?.pending.length
  const defaults = useStore((s) => s.defaults)
  const [dictating, setDictating] = useState(false)
  const suggest = useSuggestions(id, config?.cwd ?? '', draft.text, caret)
  const open = suggest.state !== 'closed' && dismissed !== draft.text && !hidden && !dictating
  useOverlay(() => setDismissed(draft.text), open)
  useEffect(() => setActive(0), [suggest.list.length, draft.text])
  useEffect(() => { if (!asked) ref.current?.focus() }, [key, asked])
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.metaKey && !e.shiftKey && !e.altKey && e.key === 'u' && !blocked && !overlays.length && !useStore.getState().dialog) { e.preventDefault(); void attach() }
      if (e.metaKey && !e.shiftKey && !e.altKey && e.key === 'd' && !blocked && !hidden && !useStore.getState().dialog && !useStore.getState().settings) { e.preventDefault(); if (dictation.phase) dictation.finish(); else if (!overlays.length) dictation.start() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  useLayoutEffect(() => {
    const t = ref.current
    if (!t) return
    t.style.height = '0'
    const min = hero ? 47 : 20
    t.style.height = `${Math.min(Math.max(t.scrollHeight, height || min, min), Math.max(height || 0, innerHeight * 0.4))}px`
  }, [draft.text, height, hero, hidden, key])

  const change = (text: string, attachments = draft.attachments): void => setDraft(key, { text, attachments })
  const canSend = (draft.text.trim().length > 0 || draft.attachments.length > 0) && !blocked && !!config && !sending

  const submit = async (): Promise<void> => {
    if (!canSend) return
    const { text, attachments } = draft
    if (!attachments.length && /^\s*\/usage\s*$/i.test(text)) { setDraft(key, empty); showUsage(key, config!.accountId); return }
    const clawdWants = attachments.length ? null : clawdCommand(text)
    if (clawdWants) {
      setDraft(key, empty)
      if (clawdWants === 'open') useStore.setState({ settings: 'wardrobe' })
      else setPrefs({ clawd: { ...clawd, show: clawdWants === 'on' } })
      return
    }
    setSending(true)
    setDraft(key, empty)
    // Restore what was typed if it could not be sent.
    if (!(await send(text, attachments))) setDraft(useStore.getState().activeId ?? 'new', { text, attachments })
    setSending(false)
  }

  const dictation = useDictation(key, draft.text, Math.min(caret, draft.text.length), (text) => change(text), () => void submit())
  useEffect(() => { setDictating(!!dictation.phase); if (dictation.phase) ref.current?.focus() }, [dictation.phase])
  // The caret follows the speech, also when there is text after it.
  useEffect(() => { if (dictation.spokenTo !== null) ref.current?.setSelectionRange(dictation.spokenTo, dictation.spokenTo) }, [dictation.spokenTo, draft.text])
  const summarizing = useStore((s) => s.summarizing !== null && s.summarizing === s.activeId)

  const accept = (s: Suggestion): void => {
    const next = draft.text.slice(0, s.start) + s.insert + draft.text.slice(caret)
    change(next)
    const pos = s.start + s.insert.length
    setCaret(pos)
    requestAnimationFrame(() => { ref.current?.focus(); ref.current?.setSelectionRange(pos, pos) })
  }

  const insert = (ch: string): void => {
    const next = ch === '/' ? '/' : `${draft.text}${draft.text && !/\s$/.test(draft.text) ? ' ' : ''}@`
    change(next)
    setCaret(next.length)
    requestAnimationFrame(() => { ref.current?.focus(); ref.current?.setSelectionRange(next.length, next.length) })
  }

  const recall = (): boolean => {
    const queued = data?.queue.filter((p) => !p.sending).pop()
    if (queued && id) {
      dropQueued(queued.id)
      void run(api.setQueue(id, (data?.queue ?? []).filter((p) => p !== queued)))
      change(queued.text, queued.attachments)
      return true
    }
    const last = [...(data?.items ?? [])].reverse().find((i) => i.type === 'user' && !i.parentAgentId)
    if (last?.type !== 'user') return false
    change(last.text, last.attachments)
    return true
  }

  const resize = (e: React.PointerEvent): void => {
    const start = e.clientY, from = ref.current?.offsetHeight ?? 20
    const move = (m: PointerEvent): void => setPrefs({ composerHeight: Math.round(Math.max(0, Math.min(innerHeight * 0.6, from + start - m.clientY))) })
    const up = (): void => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const folders = [...new Set(sessions.map((s) => s.cwd))].slice(0, 8)
  const pickFolder = async (): Promise<void> => {
    const cwd = await run(api.pickFolder())
    const d = useStore.getState().draftConfig
    if (cwd && d) useStore.setState({ draftConfig: { ...d, cwd } })
  }
  const attach = async (): Promise<void> => {
    const files = await run(api.pickFiles())
    if (files?.length) {
      const d = useStore.getState().drafts[key] ?? empty
      setDraft(key, { ...d, attachments: [...d.attachments, ...files] })
    }
    ref.current?.focus()
  }

  const mode = modes.find((m) => m.value === config?.permissionMode) ?? modes[1]!
  const fallback = defaults?.permissionMode ?? 'default'
  const modeEntries = (): MenuEntry[] => modes.flatMap((m, i): MenuEntry[] => {
    const bypass = m.value === 'bypassPermissions'
    const entry: MenuEntry = { label: m.label, description: m.description, key: bypass ? undefined : String(i + 1), checked: m.value === config?.permissionMode, danger: bypass, onSelect: () => void configure({ permissionMode: m.value }) }
    return bypass ? ['separator', entry] : [entry]
  })
  const modelEntries = (): MenuEntry[] => [
    ...models.map((m, i): MenuEntry => ({
      label: m.displayName, key: String(i + 1), checked: m === model, badge: m.value === defaults?.model ? 'Default' : undefined,
      onSelect: () => void configure({ model: m.value, effort: config!.effort && m.efforts.includes(config!.effort) ? config!.effort : (m.efforts.includes('medium') ? 'medium' : (m.efforts[0] ?? null)) })
    })),
    ...(model?.efforts.length ? ['separator' as const, {
      label: 'Effort', value: config!.effort ? effortLabel[config!.effort] : '',
      submenu: [
        { note: 'Higher effort means more thorough responses, but takes longer and uses your limits faster.' },
        ...model.efforts.map((e: Effort): MenuEntry => ({ label: effortLabel[e], checked: e === config!.effort, onSelect: () => void configure({ effort: e }) }))
      ]
    }] : [])
  ]

  return (
    <div className={`composer-area${hero ? ' hero' : ''}`}>
      <div className="composer-stack">
          {clawd.show && !hidden && !(id && data?.loading) && <Clawd key={key} prefs={clawd} status={session?.status ?? 'idle'} items={data?.items ?? noItems} onRightClick={() => useStore.setState({ settings: 'wardrobe' })} />}
      {summarizing && <div className="banner" role="status"><span>Claude is writing a summary for the new chat. It opens when that’s done.</span></div>}
      {data?.context && nearCompact(data.context) && id && !summarizing && (
        <div className="banner warning" role="status">
          <span>Context is close to the auto-compact limit.</span>
          <button type="button" className="button" disabled={running || blocked} onClick={() => void run(api.send(id, '/compact', []))}>Compact</button>
          <button type="button" className="button" disabled={running || blocked} title="Claude sums this chat up for a fresh one" onClick={() => void continueFresh(id)}>Continue in new chat</button>
        </div>
      )}
      {session?.limit && id && !running && account && <LimitCard session={session} accountId={account.id} blocked={blocked} />}
      {session && session.later.length > 0 && <Waiting session={session} />}
      {account && !account.ready && <div className="banner warning" role="status"><span>{account.label} is not signed in. Pick another account or add one.</span></div>}
      {blocked && <div className="banner warning" role="status"><span>This session is open in another Claude process, so it is read-only here.</span></div>}
      {!hidden && (
        <div className="composer">
          {!hero && <div className="resize-top" role="separator" aria-orientation="horizontal" aria-label="Resize composer" tabIndex={0} onPointerDown={resize}
            onDoubleClick={() => setPrefs({ composerHeight: 0 })}
            onKeyDown={(e) => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); setPrefs({ composerHeight: Math.max(0, (ref.current?.offsetHeight ?? 20) + (e.key === 'ArrowUp' ? 20 : -20)) }) } }} />}
          {draft.attachments.length > 0 && (
            <ul className="chips" aria-label="Attachments">
              {draft.attachments.map((a, i) => (
                <li key={i}>
                  {inlineSrc(a) ? <img src={inlineSrc(a)!} alt="" /> : <FileText size={14} aria-hidden />}
                  <span>{a.name}</span>
                  <button type="button" aria-label={`Remove ${a.name}`} onClick={() => change(draft.text, draft.attachments.filter((_, j) => j !== i))}><X size={13} /></button>
                </li>
              ))}
            </ul>
          )}
          <div className={`composer-main${dictating ? ' dictating' : ''}`}>
            <MenuButton className="icon-button plus" label="Add" disabled={blocked} menuClass="plus-menu" entries={() => [
              { label: 'Add files or photos', icon: <Paperclip size={16} />, hint: '⌘U', onSelect: () => void attach() },
              { label: 'Slash commands', icon: <SquareSlash size={16} />, disabled: !config?.cwd || !!draft.text, onSelect: () => insert('/') },
              { label: 'Permission mode', icon: <ShieldCheck size={16} />, value: mode.label, submenu: modeEntries() }
            ]}><Plus size={19} /></MenuButton>
            <textarea ref={ref} rows={1} value={draft.text} disabled={blocked} aria-readonly={dictating || undefined} aria-label="Prompt"
              aria-autocomplete="list" aria-expanded={open} aria-controls={open ? 'suggestions' : undefined} aria-activedescendant={open && suggest.list.length ? `sg-${active}` : undefined}
              placeholder={running ? '⌘⏎ to queue' : data?.queue.length ? 'Sends now and resumes the queue' : hero ? 'Describe a task or ask a question' : 'Type / for commands'}
              onChange={(e) => { if (dictating) return; change(e.target.value); setCaret(e.target.selectionStart); setDismissed(null) }}
              onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
              onPaste={(e) => { const f = [...e.clipboardData.files]; if (f.length && !dictating) { e.preventDefault(); void addFiles(key, f) } }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return
                if (dictating) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); dictation.finish(true) } return }
                if (open && suggest.list.length) {
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setActive((active + (e.key === 'ArrowDown' ? 1 : -1) + suggest.list.length) % suggest.list.length); return }
                  if ((e.key === 'Enter' && !e.metaKey && !e.shiftKey) || e.key === 'Tab') {
                    const s = suggest.list[active]!
                    // A fully typed command sends on Enter.
                    if (!(e.key === 'Enter' && s.insert.trim() === draft.text)) { e.preventDefault(); accept(s); return }
                  }
                }
                if (e.key === 'Enter' && !e.shiftKey && !e.altKey) { e.preventDefault(); void submit() }
                else if (e.key === 'ArrowUp' && !draft.text && !draft.attachments.length && !e.metaKey && recall()) e.preventDefault()
              }} />
            {dictating ? <DictationBar {...dictation} /> : <div className="composer-buttons">
              {id && canSend && <SendLaterButton id={id} draftKey={key} text={draft.text} attachments={draft.attachments} account={account} />}
              <MicButton start={dictation.start} disabled={blocked} />
              {running && id && <button type="button" className="icon-button stop" aria-label="Stop (Esc)" title="Stop (Esc)" onClick={() => void run(api.interrupt(id))}><Square size={13} fill="currentColor" /></button>}
              {canSend && <button type="button" className="send" aria-label={running ? 'Queue prompt' : 'Send'} title={running ? 'Queue (⌘⏎)' : 'Send (⏎)'} onClick={() => void submit()}><ArrowUp size={16} /></button>}
            </div>}
          </div>
          {open && (
            <div className={`suggestions popover ${suggest.kind}`} id="suggestions" role="listbox" aria-label="Suggestions">
              {suggest.state === 'loading' && <div className="popover-note" role="status">Loading…</div>}
              {suggest.state === 'failed' && <div className="popover-note" role="status">Couldn’t load commands. You can still type one and send it.</div>}
              {suggest.state === 'ready' && !suggest.list.length && <div className="popover-note">No matches</div>}
              {suggest.list.map((s, i) => (
                <Fragment key={s.insert}>
                  {s.group && s.group !== suggest.list[i - 1]?.group && <>{i > 0 && <hr />}<div className="menu-heading" role="presentation">{s.group}</div></>}
                  <div id={`sg-${i}`} role="option" aria-selected={i === active} className={`suggestion${i === active ? ' on' : ''}`} title={s.title}
                    ref={i === active ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
                    onMouseDown={(e) => { e.preventDefault(); accept(s) }} onMouseEnter={() => setActive(i)}>
                    {suggest.kind === 'at' && <File size={15} aria-hidden />}
                    <span><Emphasis text={s.label} match={s.match} /></span>
                    <small>{s.detail}</small>
                  </div>
                </Fragment>
              ))}
            </div>
          )}
        </div>
      )}
      </div>
      {config && (
        <div className="chin">
          {id ? <span className="chin-item" title={config.cwd}><Folder size={15} aria-hidden />{basename(config.cwd)}</span> : (
            <MenuButton className="chin-button" label="Project folder" entries={() => [
              ...folders.map((f): MenuEntry => ({ label: basename(f), description: f, checked: f === config.cwd, onSelect: () => { const d = useStore.getState().draftConfig; if (d) useStore.setState({ draftConfig: { ...d, cwd: f } }) } })),
              'separator', { label: 'Choose folder…', onSelect: () => void pickFolder() }
            ]}><Folder size={15} aria-hidden />{basename(config.cwd) || 'Choose folder'}<ChevronDown size={13} aria-hidden className="caret" /></MenuButton>
          )}
          <GitStatus cwd={config.cwd} chat={id} busy={running} />
          <span className="spacer" />
          {running ? (
            <button type="button" className="chin-button account-pick" aria-disabled title="The account can’t change while a turn is running">{account?.label ?? 'No account'}</button>
          ) : (
            <MenuButton className="chin-button account-pick" label="Account" align="end" entries={() => [
              ...accounts.map((a): MenuEntry => ({ label: a.label, description: a.ready ? (a.kind === 'login' ? 'CLI login' : 'Token') : 'Not signed in', disabled: !a.ready, checked: a.id === config.accountId, onSelect: () => void configure({ accountId: a.id }) })),
              'separator', { label: 'Add account…', onSelect: () => useStore.setState({ dialog: { kind: 'add-account' }, addEvent: null }) }
            ]}>{account?.label ?? 'No account'}</MenuButton>
          )}
          <MenuButton className="chin-button model" label="Model and effort" align="end" menuClass="model-menu" entries={modelEntries}>
            {modelLabel}
            {config.effort && <span className="muted">{effortLabel[config.effort]}</span>}
            {hero && <ChevronDown size={13} aria-hidden className="caret" />}
          </MenuButton>
          {config.permissionMode !== 'auto' && <span className={`mode-chip mode-${config.permissionMode}`}>
            <MenuButton className="chin-button" label={`Permission mode: ${mode.label}`} align="end" menuClass="mode-menu" entries={() => [{ heading: 'Permission mode' }, ...modeEntries()]}>{mode.label}</MenuButton>
            {config.permissionMode !== fallback && (
              <button type="button" className="chip-x" aria-label={`Leave ${mode.label} mode`} title="Back to your default mode" onClick={() => void configure({ permissionMode: fallback })}><X size={14} /></button>
            )}
          </span>}
          {id && <ContextMeter sessionId={id} context={data?.context ?? null} busy={running || blocked || summarizing} />}
        </div>
      )}
    </div>
  )
}

/** Esc interrupts, unless something else is open to close. */
export function handleEscape(): void {
  const top = overlays[overlays.length - 1]
  if (top) return top()
  const { activeId, sessions, view, data } = useStore.getState()
  const s = sessions.find((x) => x.id === activeId)
  if (view === 'code' && s && s.status === 'running' && data[s.id]?.mode === 'ui') void run(api.interrupt(s.id))
}
