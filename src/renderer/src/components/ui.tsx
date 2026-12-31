import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronRight, Info } from 'lucide-react'

export function useNow(interval: number, active = true): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), interval)
    return () => clearInterval(t)
  }, [interval, active])
  return now
}

/** Open overlays, so Esc closes the top one instead of interrupting the turn. */
export const overlays: (() => void)[] = []
export function useOverlay(close: () => void, open = true): void {
  const ref = useRef(close)
  ref.current = close
  useEffect(() => {
    if (!open) return
    const fn = (): void => ref.current()
    overlays.push(fn)
    return () => { overlays.splice(overlays.indexOf(fn), 1) }
  }, [open])
}

export function Popover({ anchor, onClose, children, className = '', align = 'start', label, role = 'dialog' }: {
  anchor: DOMRect; onClose: () => void; children: ReactNode; className?: string; align?: 'start' | 'end'; label: string; role?: 'dialog' | 'menu' | 'listbox'
}): ReactNode {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  useOverlay(onClose)
  useLayoutEffect(() => {
    const el = ref.current!
    const w = el.offsetWidth, h = el.offsetHeight
    const left = align === 'end' ? anchor.right - w : anchor.left
    const below = anchor.bottom + 4
    const top = below + h <= innerHeight - 8 ? below : Math.max(8, anchor.top - h - 4)
    setPos({ left: Math.max(8, Math.min(left, innerWidth - w - 8)), top })
  }, [anchor, align])
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    ref.current?.querySelector<HTMLElement>('[data-autofocus], [role^="menuitem"], button, input')?.focus({ preventScroll: true })
    const down = (e: MouseEvent): void => {
      // A press on the opening button is left to its own click, which toggles.
      const onAnchor = e.clientX >= anchor.left && e.clientX <= anchor.right && e.clientY >= anchor.top && e.clientY <= anchor.bottom
      if (!onAnchor && !ref.current?.contains(e.target as Node)) onClose()
    }
    window.addEventListener('mousedown', down, true)
    return () => {
      window.removeEventListener('mousedown', down, true)
      if (ref.current?.contains(document.activeElement)) before?.focus({ preventScroll: true })
    }
  }, [])
  return createPortal(
    <div ref={ref} className={`popover ${className}`} role={role} aria-label={label} style={pos ?? { left: 0, top: 0, visibility: 'hidden' }}
>
      {children}
    </div>,
    document.body
  )
}

export type MenuEntry =
  | 'separator'
  | { heading: string }
  | { note: string }
  | {
      label: string; onSelect?: () => void; icon?: ReactNode; badge?: string; hint?: string; value?: string; description?: string; title?: string
      /** Pressing this while the menu is open picks the row. */
      key?: string; checked?: boolean; disabled?: boolean; danger?: boolean; submenu?: MenuEntry[]
    }

function MenuList({ entries, onClose }: { entries: MenuEntry[]; onClose: () => void }): ReactNode {
  const [sub, setSub] = useState<{ index: number; rect: DOMRect; focus: boolean } | null>(null)
  const open = sub ? entries[sub.index] : undefined
  const pick = (e: MenuEntry): void => { if (typeof e === 'object' && 'label' in e && e.onSelect) { onClose(); e.onSelect() } }
  return (
    <div data-level
      onKeyDown={(e) => {
        const level = e.currentTarget
        const items = [...level.children].filter((c): c is HTMLButtonElement => c.matches('[role^="menuitem"]:not(:disabled)'))
        const i = items.indexOf(document.activeElement as HTMLButtonElement)
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault(); e.stopPropagation()
          items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
          return
        }
        if (e.key === 'ArrowRight' && i >= 0 && items[i]!.getAttribute('aria-haspopup')) {
          e.preventDefault(); e.stopPropagation()
          setSub({ index: Number(items[i]!.dataset.index), rect: items[i]!.getBoundingClientRect(), focus: true })
          return
        }
        if (e.metaKey) return
        const hit = entries.find((x) => typeof x === 'object' && 'key' in x && x.key === e.key.toUpperCase())
        if (hit) { e.preventDefault(); e.stopPropagation(); pick(hit) }
      }}>
      {entries.map((e, i) => e === 'separator' ? <hr key={i} />
        : 'heading' in e ? <div key={i} className="menu-heading">{e.heading}</div>
        : 'note' in e ? <p key={i} className="menu-note">{e.note}</p>
        : (
          <button key={i} type="button" data-index={i} role={e.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={e.checked} disabled={e.disabled} title={e.title}
            aria-haspopup={e.submenu ? 'menu' : undefined} aria-expanded={e.submenu ? sub?.index === i : undefined}
            className={`menu-item${e.danger ? ' danger' : ''}${e.description ? ' tall' : ''}${sub?.index === i ? ' on' : ''}`}
            onPointerEnter={(ev) => { ev.currentTarget.focus({ preventScroll: true }); setSub(e.submenu ? { index: i, rect: ev.currentTarget.getBoundingClientRect(), focus: false } : null) }}
            onClick={(ev) => { if (e.submenu) setSub({ index: i, rect: ev.currentTarget.getBoundingClientRect(), focus: ev.detail === 0 }); else pick(e) }}>
            {e.icon && <span className="menu-icon" aria-hidden>{e.icon}</span>}
            <span className="menu-text">
              <span className="menu-label">{e.label}{e.badge && <em className="menu-badge"><Info size={12} aria-hidden />{e.badge}</em>}</span>
              {e.description && <small>{e.description}</small>}
            </span>
            {e.value && <span className="menu-hint">{e.value}</span>}
            {e.checked ? <Check size={17} strokeWidth={1.5} className="menu-check" aria-hidden />
              : e.submenu ? <ChevronRight size={15} className="menu-chevron" aria-hidden />
              : (e.hint ?? e.key) && <span className="menu-hint">{e.hint ?? e.key}</span>}
          </button>
        ))}
      {sub && open && typeof open === 'object' && 'submenu' in open && open.submenu && (
        <Submenu rect={sub.rect} focus={sub.focus} label={open.label}
          onBack={() => { const i = sub.index; setSub(null); document.querySelector<HTMLElement>(`[data-level] > [data-index="${i}"]`)?.focus() }}>
          <MenuList entries={open.submenu} onClose={onClose} />
        </Submenu>
      )}
    </div>
  )
}

function Submenu({ rect, focus, label, onBack, children }: { rect: DOMRect; focus: boolean; label: string; onBack: () => void; children: ReactNode }): ReactNode {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    const el = ref.current!, parent = el.parentElement!.closest('.popover')!.getBoundingClientRect()
    const w = el.offsetWidth, h = el.offsetHeight
    const right = parent.right + 4
    setPos({ left: right + w <= innerWidth - 8 ? right : Math.max(8, parent.left - w - 4), top: Math.max(8, Math.min(rect.top - 6, innerHeight - h - 8)) })
  }, [rect])
  useEffect(() => { if (focus && pos) ref.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus() }, [focus, !!pos])
  return (
    <div ref={ref} className="popover menu submenu" role="menu" aria-label={label} style={pos ?? { left: 0, top: 0, visibility: 'hidden' }}
      onKeyDown={(e) => { if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); onBack() } }}>
      {children}
    </div>
  )
}

export function Menu({ anchor, entries, onClose, label, align, className = '' }: { anchor: DOMRect; entries: MenuEntry[]; onClose: () => void; label: string; align?: 'start' | 'end'; className?: string }): ReactNode {
  return (
    <Popover anchor={anchor} onClose={onClose} className={`menu ${className}`} label={label} role="menu" align={align}>
      <MenuList entries={entries} onClose={onClose} />
    </Popover>
  )
}

/** A button that toggles a menu anchored to itself. */
export function MenuButton({ entries, label, children, className = '', align, disabled, menuClass }: {
  entries: () => MenuEntry[]; label: string; children: ReactNode; className?: string; align?: 'start' | 'end'; disabled?: boolean; menuClass?: string
}): ReactNode {
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const close = useCallback(() => setAnchor(null), [])
  return (
    <>
      <button type="button" className={className} aria-label={label} title={label} aria-haspopup="menu" aria-expanded={!!anchor} disabled={disabled}
        onClick={(e) => { e.stopPropagation(); setAnchor(anchor ? null : e.currentTarget.getBoundingClientRect()) }}>
        {children}
      </button>
      {anchor && <Menu anchor={anchor} entries={entries()} onClose={close} label={label} align={align} className={menuClass} />}
    </>
  )
}

export function Modal({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }): ReactNode {
  const ref = useRef<HTMLDivElement>(null)
  useOverlay(onClose)
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    ;(ref.current?.querySelector<HTMLElement>('[data-autofocus]') ?? ref.current)?.focus()
    return () => before?.focus()
  }, [])
  return createPortal(
    <div className="scrim">
      <div ref={ref} className="modal" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key !== 'Tab') return
          const f = [...ref.current!.querySelectorAll<HTMLElement>('button:not(:disabled), input, textarea, select')]
          const edge = e.shiftKey ? f[0] : f[f.length - 1]
          if (document.activeElement === edge) { e.preventDefault(); (e.shiftKey ? f[f.length - 1] : f[0])?.focus() }
        }}>
        <h2>{title}</h2>
        {children}
      </div>
    </div>,
    document.body
  )
}

export const Keys = ({ keys }: { keys: string[] }): ReactNode => (
  <span className="keys" aria-hidden>{keys.map((k) => <kbd key={k}>{k}</kbd>)}</span>
)

export function Dots(): ReactNode {
  return <span className="dots" aria-hidden><i /><i /><i /><i /></span>
}

export function Empty({ title, children, icon }: { title: string; children?: ReactNode; icon?: ReactNode }): ReactNode {
  return <div className="empty">{icon}<h2>{title}</h2>{children}</div>
}
