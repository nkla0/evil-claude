import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import type { Account, AddAccountEvent, UsageReport, UsageWindow } from '@shared/types'
import { stripAnsi } from './transcript/content'
import { Terminal } from './pty'
import { AppError, isObject, writeFileAtomic, type Json } from './util'

export const LOGIN = 'login'

/** Electron's safeStorage, or a stand-in under test. */
export interface Vault { available(): boolean; encrypt(text: string): Buffer; decrypt(data: Buffer): string }

interface Saved { id: string; label: string; kind: 'login' | 'token'; /** safeStorage ciphertext, base64 */ sealed?: string; usage: Account['usage']
  /** The 5-hour figures of the last hours, for the graph. */
  readings?: UsageReport['readings']
  /** Login only: false once the user has named it, so a profile name never replaces theirs. */
  autoLabel?: boolean
  plan?: string }

const TOKEN = /sk-ant-oat\d+-[\w-]{20,}/

/** "Claude Pro" and "claude_pro" both become "Pro". */
export function planName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const words = value.replace(/^claude[\s_-]*/i, '').split(/[\s_-]+/).filter(Boolean)
  return words.map((word) => word[0]!.toUpperCase() + word.slice(1)).join(' ').slice(0, 40) || undefined
}

export class Accounts {
  private saved: Saved[] = []
  private readonly failing = new Set<string>()
  private setup: { terminal: Terminal; cancelled: boolean; askedCode: boolean } | null = null

  constructor(private readonly file: string, private readonly vault: Vault, private readonly changed: (accounts: Account[]) => void) {
    try {
      const data: unknown = JSON.parse(readFileSync(file, 'utf8'))
      if (Array.isArray(data)) this.saved = data.filter((one) => isObject(one) && typeof one.id === 'string' && typeof one.label === 'string') as Saved[]
    } catch { /* first launch */ }
    if (!this.saved.some((one) => one.id === LOGIN)) this.saved.unshift({ id: LOGIN, label: 'Account A', kind: 'login', usage: null, autoLabel: true })
  }

  private save(): void { writeFileAtomic(this.file, JSON.stringify(this.saved, null, 1)); this.changed(this.list()) }
  list(): Account[] {
    return this.saved.map(({ id, label, kind, sealed, usage, plan }) => ({ id, label, kind, usage, ...(kind === 'login' && plan ? { plan } : {}), ready: (kind === 'login' || (!!sealed && this.vault.available())) && !this.failing.has(id) }))
  }
  has(id: string): boolean { return this.saved.some((one) => one.id === id) }
  private find(id: string): Saved {
    const found = this.saved.find((one) => one.id === id)
    if (!found) throw new AppError('account-not-ready', 'That account is no longer in this app. Choose another one for this session.')
    return found
  }

  /** The token for a child process's environment. `null` means "use the CLI's own login". Main process only. */
  token(id: string): string | null {
    const account = this.find(id)
    if (account.kind === 'login') return null
    try {
      if (!account.sealed || !this.vault.available()) throw new Error()
      return this.vault.decrypt(Buffer.from(account.sealed, 'base64'))
    } catch { throw new AppError('account-not-ready', `The saved sign-in for “${account.label}” could not be unlocked. Remove the account and add it again.`) }
  }

  rename(id: string, label: string): void {
    const account = this.find(id)
    account.label = label
    delete account.autoLabel
    this.save()
  }

  /** Default name and plan of the CLI's login, from two profile fields in ~/.claude.json. Read-only; nothing else in it is used. */
  async readProfile(file: string): Promise<void> {
    const login = this.find(LOGIN)
    try {
      const data: unknown = JSON.parse(await readFile(file, 'utf8'))
      const profile = isObject(data) && isObject(data.oauthAccount) ? data.oauthAccount : {}
      const name = typeof profile.displayName === 'string' ? profile.displayName.trim().slice(0, 100) : ''
      const label = login.autoLabel ? name || 'Account A' : login.label
      const plan = login.plan ?? planName(profile.organizationType)
      if (label === login.label && plan === login.plan) return
      login.label = label
      if (plan) login.plan = plan
      this.save()
    } catch { /* not signed in yet, or being rewritten: the defaults stay */ }
  }
  /** What the running CLI reports replaces the cached plan. */
  setPlan(id: string, subscription: unknown): void {
    const account = this.saved.find((one) => one.id === id)
    const plan = planName(subscription)
    if (account?.kind !== 'login' || !plan || account.plan === plan) return
    account.plan = plan
    this.save()
  }
  remove(id: string): void {
    if (id === LOGIN) throw new AppError('invalid', 'The Claude Code login belongs to the CLI and cannot be removed here.')
    this.find(id)
    this.saved = this.saved.filter((one) => one.id !== id)
    this.save()
  }

  /** A refused sign-in is shown as not ready. It is still used when asked for: nothing switches accounts by itself. */
  setFailing(id: string, failing: boolean): void {
    if (this.failing.has(id) === failing) return
    if (failing) this.failing.add(id); else this.failing.delete(id)
    this.changed(this.list())
  }

  private setUsage(id: string, fiveHour: UsageWindow | null | undefined, sevenDay: UsageWindow | null | undefined): void {
    const account = this.saved.find((one) => one.id === id)
    if (!account || (!fiveHour && !sevenDay)) return
    account.usage = { fiveHour: fiveHour ?? account.usage?.fiveHour ?? null, sevenDay: sevenDay ?? account.usage?.sevenDay ?? null, asOf: Date.now() }
    if (fiveHour) account.readings = [...(account.readings ?? []).filter(([at]) => at > Date.now() - 6 * 3_600_000), [Date.now(), fiveHour.utilization, fiveHour.resetsAt] as [number, number, number]].slice(-500)
    this.save()
  }
  readings(id: string): UsageReport['readings'] { return this.find(id).readings ?? [] }
  asOf(id: string): number { return this.find(id).usage?.asOf ?? 0 }
  /** `rate_limit_event`: utilization is 0..1 and times are in seconds. */
  usageFromEvent(id: string, info: unknown): void {
    if (!isObject(info)) return
    const window = (value: unknown): UsageWindow | null => (isObject(value) && typeof value.utilization === 'number' && typeof value.resetsAt === 'number' ? { utilization: value.utilization, resetsAt: value.resetsAt * 1000 } : null)
    const windows: Json = isObject(info.unifiedWindows) ? info.unifiedWindows : {}
    this.setUsage(id, window(windows.five_hour), window(windows.seven_day))
  }
  /** `get_usage`: utilization is a percentage and times are ISO dates. */
  usageFromQuery(id: string, response: Json): void {
    const limits = isObject(response.rate_limits) ? response.rate_limits : null
    if (!limits) return
    const window = (value: unknown): UsageWindow | null => {
      if (!isObject(value)) return null
      const [percent, resetsAt] = [value.utilization_precise ?? value.utilization, Date.parse(value.resets_at)]
      return typeof percent === 'number' && !Number.isNaN(resetsAt) ? { utilization: percent / 100, resetsAt } : null
    }
    this.setUsage(id, window(limits.five_hour), window(limits.seven_day))
  }

  /** Runs `claude setup-token` out of sight. The token is read here and goes straight into the vault. */
  add(label: string, launch: { command: string; cwd: string; env: Record<string, string>; timeoutMs?: number }, emit: (event: AddAccountEvent) => void): void {
    if (this.setup) throw new AppError('busy', 'Another account is already being added.')
    if (!this.vault.available()) throw new AppError('failed', 'macOS encryption is not available, so the sign-in could not be stored safely.')
    let output = ''
    let announced = false
    const done = (token: string | null, failure: string): void => {
      if (this.setup !== setup) return
      this.setup = null
      clearTimeout(timeout)
      clearTimeout(settle)
      output = ''
      void setup.terminal.stop()
      if (setup.cancelled) return
      if (!token) { emit({ phase: 'error', message: failure }); return }
      try {
        const id = randomUUID()
        this.saved.push({ id, label, kind: 'token', sealed: this.vault.encrypt(token).toString('base64'), usage: null })
        this.save()
        emit({ phase: 'done', account: this.list().find((one) => one.id === id)! })
      } catch { emit({ phase: 'error', message: 'The sign-in worked, but it could not be stored.' }) }
    }
    let settle: NodeJS.Timeout | undefined
    // Very wide, so the token is never wrapped across lines.
    const terminal = new Terminal(launch.command, ['setup-token'], { cwd: launch.cwd, env: launch.env, cols: 1000, rows: 50 }, (data) => {
      output = (output + data).slice(-200_000)
      const text = stripAnsi(output)
      if (!announced) { announced = true; emit({ phase: 'waiting-browser' }) }
      if (TOKEN.test(text)) {
        clearTimeout(settle) // the rest of it may still be arriving
        settle = setTimeout(() => done(TOKEN.exec(stripAnsi(output))?.[0] ?? null, 'No sign-in was returned.'), 300)
      } else if (!setup.askedCode && /paste\s*(?:the\s*)?code/i.test(text)) { setup.askedCode = true; emit({ phase: 'need-code' }) }
      else if (setup.askedCode && /invalid code|oauth error|press enter to retry/i.test(text)) done(null, 'Claude did not accept that code. Start again to get a new one.')
    })
    const setup = { terminal, cancelled: false, askedCode: false }
    this.setup = setup
    const timeout = setTimeout(() => done(null, 'Adding the account took too long. Try again.'), launch.timeoutMs ?? 10 * 60_000)
    void terminal.exited.then(() => done(TOKEN.exec(stripAnsi(output))?.[0] ?? null, 'Claude Code stopped before the sign-in finished.'))
  }
  submitCode(code: string): void {
    if (!this.setup) throw new AppError('invalid', 'No account is being added.')
    const { terminal } = this.setup
    terminal.write(code.trim())
    setTimeout(() => terminal.write('\r'), 100) // sent apart from the code, or a paste swallows it
  }
  async cancel(): Promise<void> {
    const { setup } = this
    if (!setup) return
    setup.cancelled = true
    this.setup = null
    await setup.terminal.stop()
  }
}
