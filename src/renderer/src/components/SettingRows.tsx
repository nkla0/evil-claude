import type { ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { MenuButton, type MenuEntry } from './ui'

export function Row({ label, note, children }: { label: ReactNode; note?: ReactNode; children?: ReactNode }): ReactNode {
  return <div className="set-row"><div><span>{label}</span>{note && <p>{note}</p>}</div>{children}</div>
}
export function Switch({ label, on, disabled, onChange }: { label: string; on: boolean; disabled?: boolean; onChange: (on: boolean) => void }): ReactNode {
  return <button type="button" role="switch" className="switch" aria-label={label} aria-checked={on} disabled={disabled} onClick={() => onChange(!on)}><i aria-hidden /></button>
}
export function Select({ label, value, icon, disabled, entries }: { label: string; value: string; icon?: ReactNode; disabled?: boolean; entries: () => MenuEntry[] }): ReactNode {
  return <MenuButton className="select" label={`${label}: ${value}`} align="end" menuClass="select-menu" disabled={disabled} entries={entries}>{icon}<span className="ellipsis">{value}</span><ChevronDown size={14} aria-hidden /></MenuButton>
}
