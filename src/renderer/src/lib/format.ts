import type { Effort, ErrorCode, PermissionMode } from '@shared/types'

export function tokens(n: number): string {
  if (n < 1000) return String(Math.round(n))
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 100_000 ? 1 : 0).replace(/\.0$/, '')}k`
  return `${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`
}

export function duration(ms: number): string {
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  const s = Math.round(ms / 1000)
  return `${Math.floor(s / 60)}m ${s % 60}s`
}

export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`
}

export const money = (dollars: number): string => (dollars > 0 && dollars < 0.005 ? '<$0.01' : `$${dollars.toFixed(2)}`)

/** 60k ($0.52), or just the tokens when the price isn't known. */
export function tokensAndCost(n: number, cost: number | null): string {
  return cost === null ? `${tokens(n)} tokens` : `${tokens(n)} (${money(cost)})`
}

/** 1 tool call · 16.2K tokens · 1m 04s */
export function agentStats(calls: number, spent: number, cost: number | null, ms: number | null): string {
  const s = ms === null ? 0 : Math.round(ms / 1000)
  return [`${calls} tool ${calls === 1 ? 'call' : 'calls'}`, `${tokens(spent).replace('k', 'K')} tokens${cost === null ? '' : ` (${money(cost)})`}`, ms === null ? '' : s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`].filter(Boolean).join(' · ')
}

/** claude-sonnet-5-6 → Sonnet 5.6. Anything that is not such an id stays as it is. */
export function modelName(id: string): string {
  const [, family, major, minor] = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(?:\[\w+\])?$/.exec(id) ?? []
  return family ? `${family[0]!.toUpperCase()}${family.slice(1)} ${major}${minor ? `.${minor}` : ''}` : id
}

export function ago(ms: number): string {
  const m = Math.floor(ms / 60_000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  return h < 24 ? `${h}h ago` : `${Math.floor(h / 24)}d ago`
}

export function until(at: number): string {
  const m = Math.ceil((at - Date.now()) / 60_000)
  if (m <= 0) return 'reset due'
  if (m < 60) return `resets in ${m}m`
  const h = Math.floor(m / 60)
  return h < 24 ? `resets in ${h}h ${m % 60}m` : `resets in ${Math.floor(h / 24)}d ${h % 24}h`
}

export const basename = (p: string): string => p.replace(/\/+$/, '').split('/').pop() || p

export const effortLabel: Record<Effort, string> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra', max: 'Max' }

/** In the order the permission menu lists them; bypass is set apart below a rule. */
export const modes: { value: PermissionMode; label: string; description: string }[] = [
  { value: 'auto', label: 'Auto', description: 'Runs what it judges lower-risk, blocks the rest, rarely asks' },
  { value: 'default', label: 'Manual', description: 'Asks before edits and most commands' },
  { value: 'acceptEdits', label: 'Accept edits', description: 'Edits and deletes project files without asking' },
  { value: 'plan', label: 'Plan', description: 'Explores and presents a plan before editing' },
  { value: 'bypassPermissions', label: 'Bypass permissions', description: 'Runs everything without asking' }
]

/** "11:20 PM", or "Sun 12:00 PM" for a later day. */
export function resetTime(at: number): string {
  if (at <= Date.now()) return 'Reset due'
  const d = new Date(at)
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  return at - Date.now() < 20 * 3_600_000 ? `Resets at ${time}` : `Resets ${d.toLocaleDateString('en-US', { weekday: 'short' })} ${time}`
}

export function errorText(code: ErrorCode, message: string): { title: string; body: string } {
  switch (code) {
    case 'open-elsewhere': return { title: 'Open in another process', body: message || 'This session is open in another Claude process. Close it there, then try again.' }
    case 'account-mismatch': return { title: 'Different account', body: message || 'This conversation belongs to another account.' }
    case 'account-not-ready': return { title: 'Account not ready', body: message || 'Sign in to this account, or pick another one.' }
    case 'cli-missing': return { title: 'Claude Code was not found', body: message || 'Install the Claude Code command line tool, then try again.' }
    case 'busy': return { title: 'Still working', body: message || 'Wait for the current turn to finish, or press Esc to interrupt it.' }
    case 'invalid': return { title: 'That was not accepted', body: message || 'Check the value and try again.' }
    case 'failed': return { title: 'Something went wrong', body: message || 'The action did not complete.' }
  }
}

/** Today at 7:02 PM, Yesterday at 7:02 PM, Dec 21 at 7:02 PM */
export function dayAndTime(at: number, now = Date.now()): string {
  const date = new Date(at), today = new Date(now)
  const days = Math.round((new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() - new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()) / 86_400_000)
  const day = days === 0 ? 'Today' : days === 1 ? 'Yesterday' : days === -1 ? 'Tomorrow' : date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(date.getFullYear() !== today.getFullYear() && { year: 'numeric' }) })
  return `${day} at ${date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`
}
