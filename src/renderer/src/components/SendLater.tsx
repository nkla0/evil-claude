import { useState, type ReactNode } from 'react'
import { Clock, X } from 'lucide-react'
import type { Account, Attachment, SessionSummary } from '@shared/types'
import { api } from '../api'
import { run, setDraft } from '../store'
import { MenuButton, Popover, useNow, type MenuEntry } from './ui'

export const sendsAt = (at: number, now = Date.now()): string => {
  const date = new Date(at), time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return date.toDateString() === new Date(now).toDateString() ? time : `${date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}, ${time}`
}
/** The next time the clock reads this hour. */
const next = (hour: number, now: number): number => { const at = new Date(now); at.setHours(hour, 0, 0, 0); if (at.getTime() <= now) at.setDate(at.getDate() + 1); return at.getTime() }
const local = (at: number): string => new Date(at - new Date(at).getTimezoneOffset() * 60_000).toISOString().slice(0, 16)

export function SendLaterButton({ id, draftKey, text, attachments, account }: { id: string; draftKey: string; text: string; attachments: Attachment[]; account: Account | undefined }): ReactNode {
  const [custom, setCustom] = useState<DOMRect | null>(null)
  const later = (at: number): void => {
    void run(api.sendLater(id, text, attachments, at)).then((ok) => { if (ok !== undefined) setDraft(draftKey, { text: '', attachments: [] }) })
  }
  const entries = (): MenuEntry[] => {
    const now = Date.now(), reset = account?.usage?.fiveHour?.resetsAt
    const at = (label: string, when: number): MenuEntry => ({ label, hint: sendsAt(when, now), onSelect: () => later(when) })
    return [
      { heading: 'Send later' },
      at('In 1 hour', now + 3_600_000), at('In 3 hours', now + 3 * 3_600_000), at('Overnight', next(2, now)), at('Tomorrow morning', next(9, now)),
      ...(reset && reset > now ? [at('When my limit resets', reset + 60_000)] : []),
      { label: 'Pick a time…', onSelect: () => setCustom(document.querySelector('.send-later')?.getBoundingClientRect() ?? null) }
    ]
  }
  return (
    <>
      <MenuButton className="icon-button send-later" label="Send later" align="end" entries={entries}><Clock size={16} /></MenuButton>
      {custom && (
        <Popover anchor={custom} align="end" label="Pick a time" onClose={() => setCustom(null)}>
          <form className="pick-time" onSubmit={(e) => {
            e.preventDefault()
            const at = new Date((e.currentTarget.elements.namedItem('at') as HTMLInputElement).value).getTime()
            if (at > Date.now()) { later(at); setCustom(null) }
          }}>
            <input className="field" type="datetime-local" name="at" aria-label="When to send" autoFocus defaultValue={local(Date.now() + 3_600_000)} min={local(Date.now())} />
            <button type="submit" className="button primary">Schedule</button>
          </form>
        </Popover>
      )}
    </>
  )
}

export function Waiting({ session }: { session: SessionSummary }): ReactNode {
  const now = useNow(60_000)
  return (
    <>
      {session.later.map((one) => (
        <div key={one.id} className={`banner${one.failed ? ' warning' : ''}`} role="status">
          <Clock size={14} aria-hidden />
          <span className="later-text"><strong>{one.failed ? 'Not sent' : `Sends ${sendsAt(one.at, now)}`}</strong> {one.text}</span>
          <button type="button" className="icon-button small" aria-label="Cancel this message" title="Cancel" onClick={() => void run(api.cancelLater(session.id, one.id))}><X size={14} /></button>
        </div>
      ))}
    </>
  )
}
