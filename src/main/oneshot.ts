import { execFile, type ChildProcess } from 'node:child_process'
import { isObject } from './util'

export interface Launch { command: string; cwd: string; env: Record<string, string> }

/** One question to a model, answered in the shape asked for. It has no tools or settings and leaves no chat behind: it can only read what it is given. */
export function askOnce({ command, cwd, env }: Launch, ask: { model: string; system: string; schema: object; input: string }, running?: Set<ChildProcess>): Promise<{ output: Record<string, unknown>; cost: number }> {
  const args = ['-p', '--output-format', 'json', '--no-session-persistence', '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands', '--system-prompt', ask.system, '--json-schema', JSON.stringify(ask.schema)]
  if (ask.model !== 'default') args.push('--model', ask.model)
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, { cwd, env, timeout: 180_000, maxBuffer: 8 * 1024 * 1024 }, (failed, stdout, stderr) => {
      running?.delete(child)
      let out: unknown = null
      try { out = JSON.parse(stdout) } catch { /* reported below */ }
      if (!isObject(out) || out.is_error === true || !isObject(out.structured_output)) {
        return reject(new Error((isObject(out) && out.is_error === true && typeof out.result === 'string' && out.result) || stderr.trim() || failed?.message || 'The model gave no answer.'))
      }
      resolve({ output: out.structured_output, cost: Number(out.total_cost_usd) || 0 })
    })
    running?.add(child)
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(ask.input)
  })
}
