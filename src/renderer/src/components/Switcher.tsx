import { useState, type ReactNode } from 'react'
import { select, useStore } from '../store'
import { basename } from '../lib/format'
import { Modal } from './ui'

/** ⌘K: type part of a chat's name, then Return. */
function List(): ReactNode {
  const sessions = useStore((s) => s.sessions)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const q = query.trim().toLowerCase()
  const list = sessions.filter((s) => !s.archived && (q ? `${s.title} ${basename(s.cwd)}`.toLowerCase().includes(q) : !(s.scheduledTask || s.projectThread)))
    .sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 12)
  const close = (): void => useStore.setState({ switcher: false })
  const open = (id: string): void => { close(); select(id) }
  return (
    <Modal title="Go to chat" onClose={close}>
      <input className="field switcher-input" data-autofocus aria-label="Chat name" placeholder="Search chats by name" value={query}
        onChange={(e) => { setQuery(e.target.value); setActive(0) }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (list.length) setActive((active + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length) }
          if (e.key === 'Enter' && list[active]) { e.preventDefault(); open(list[active].id) }
        }} />
      <ul className="switcher-list" role="listbox" aria-label="Chats">
        {list.map((s, i) => (
          <li key={s.id} role="option" aria-selected={i === active} className={i === active ? 'on' : ''} onMouseEnter={() => setActive(i)} onClick={() => open(s.id)}>
            <span>{s.title}</span><small>{basename(s.cwd)}</small>
          </li>
        ))}
        {!list.length && <li className="muted">No chats match.</li>}
      </ul>
    </Modal>
  )
}

export function Switcher(): ReactNode {
  return useStore((s) => s.switcher) ? <List /> : null
}
