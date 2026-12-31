import { useEffect, useState, type ReactNode } from 'react'
import type { ChatCost as Cost } from '@shared/types'
import { api } from '../api'
import { select, useStore } from '../store'
import { money, tokens } from '../lib/format'

const amount = (one: Cost): string => `${money(one.cost)}${one.partial ? '+' : ''}`

/** Read again whenever `key` changes. */
function useChatCosts(key: string): Record<string, Cost> {
  const [costs, setCosts] = useState<Record<string, Cost>>({})
  useEffect(() => {
    let live = true
    void api.getChatCosts().then((r) => { if (live && r.ok) setCosts(r.value) })
    return () => { live = false }
  }, [key])
  return costs
}

/** Beside the chat's name. */
export function ChatCost({ id }: { id: string }): ReactNode {
  const s = useStore((state) => state.sessions.find((one) => one.id === id))
  const one = useChatCosts(`${id} ${s?.status} ${s?.updatedAt}`)[id]
  if (!one?.tokens) return null
  return <span className="chat-cost" title={`This whole chat, subagents included: ${tokens(one.tokens)} tokens. What it would cost at API list prices; it isn’t a bill.${one.partial ? ' Some replies have no known price.' : ''}`}>{amount(one)}</span>
}

export function TopChats(): ReactNode {
  const sessions = useStore((s) => s.sessions)
  const costs = useChatCosts(String(useStore((s) => s.costTick)))
  const top = sessions.flatMap((s) => (costs[s.id]?.cost ? [{ s, one: costs[s.id]! }] : [])).sort((a, b) => b.one.cost - a.one.cost).slice(0, 10)
  if (!top.length) return null
  return (
    <section className="top-chats" aria-label="Most expensive chats">
      <h2>Most expensive chats</h2>
      <ul>{top.map(({ s, one }) => (
        <li key={s.id}><button type="button" onClick={() => select(s.id)}><span>{s.title}</span><strong>{amount(one)}</strong><i style={{ width: `${(one.cost / top[0]!.one.cost) * 100}%` }} /></button></li>
      ))}</ul>
    </section>
  )
}
