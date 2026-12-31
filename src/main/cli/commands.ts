import { randomUUID } from 'node:crypto'
import type { CommandInfo } from '@shared/types'
import { isObject, type Json } from '../util'
import type { ProcessRegistry } from '../sessions/processes'
import { ClaudeProcess, launchArgs } from './process'

const KEEP = 60_000

export const readCommands = (init: Json): CommandInfo[] => (Array.isArray(init.commands) ? init.commands.filter(isObject) : [])
  .map((command) => ({ name: String(command.name), description: String(command.description ?? ''), argumentHint: String(command.argumentHint ?? '') }))

/** Answers from the CLI that no session is needed for, such as the slash commands of a folder. It is started just to ask: no prompt is sent, no hooks or MCP servers run and no session is saved. */
export class FolderCommands {
  private readonly known = new Map<string, { at: number; list: Promise<CommandInfo[]> }>()
  private readonly running = new Set<ClaudeProcess>()
  constructor(private readonly host: { command(): string; env(token: string | null): Record<string, string>; registry: ProcessRegistry }) {}

  list(cwd: string): Promise<CommandInfo[]> {
    const known = this.known.get(cwd)
    if (known && Date.now() - known.at < KEEP) return known.list
    const list = this.ask(cwd, async (_, init) => readCommands(init))
    this.known.set(cwd, { at: Date.now(), list })
    list.catch(() => this.known.delete(cwd))
    return list
  }

  /** Plan usage of the CLI's own login. */
  usage(cwd: string): Promise<Json> {
    return this.ask(cwd, (child) => child.control({ subtype: 'get_usage', skip_behaviors: true }, 15_000))
  }

  private async ask<T>(cwd: string, use: (child: ClaudeProcess, init: Json) => Promise<T>): Promise<T> {
    const id = randomUUID()
    const args = [...launchArgs({ sessionId: id, resume: false, model: 'default', permissionMode: 'default', effort: null, allowAccountSwitch: false }),
      '--no-session-persistence', '--strict-mcp-config', '--settings', '{"disableAllHooks":true}']
    const child = new ClaudeProcess(this.host.command(), args, { cwd, env: this.host.env(null) }, { message: () => undefined, permission: () => undefined, cancelled: () => undefined, exit: () => { if (child.pid) this.host.registry.remove(child.pid) } })
    this.running.add(child)
    try {
      await child.started
      await this.host.registry.add(child.pid!, id)
      if (!child.alive) this.host.registry.remove(child.pid!)
      return await use(child, await child.control({ subtype: 'initialize' }, 20_000))
    } finally { void child.stop(false).then(() => this.running.delete(child)) }
  }

  async close(): Promise<void> { await Promise.all([...this.running].map((child) => child.stop(false))) }
}
