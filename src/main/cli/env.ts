import { execFile } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { userInfo } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { AppError } from '../util'

const ALLOWED = ['HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'TZ', 'SSH_AUTH_SOCK', '__CF_USER_TEXT_ENCODING',
  'DEVELOPER_DIR', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'NODE_EXTRA_CA_CERTS']
const FALLBACK_PATH = '/usr/bin:/bin:/usr/sbin:/sbin'

function askShell(shell: string, flags: string): Promise<string | null> {
  return new Promise((resolve) => {
    const child = execFile(shell, [flags, 'printf "<<PATH>>%s<<END>><<DEV>>%s<<END>>" "$PATH" "$DEVELOPER_DIR"'], { timeout: 5000, killSignal: 'SIGKILL' },
      (_error, stdout) => {
        // Set in the user's shell to choose which developer tools `git` runs from; without it git can refuse to start.
        const tools = /<<DEV>>([\s\S]*?)<<END>>/.exec(String(stdout))?.[1]
        if (tools) process.env.DEVELOPER_DIR ??= tools
        resolve(/<<PATH>>([\s\S]*?)<<END>>/.exec(String(stdout))?.[1] || null)
      })
    child.stdin?.end()
  })
}

/** The PATH the user's terminal has. An app opened from Finder only gets the system one. */
export async function loginShellPath(): Promise<string> {
  const shell = process.env.SHELL || userInfo().shell || '/bin/zsh'
  const found = (await askShell(shell, '-ilc')) ?? (await askShell(shell, '-lc'))
  return found?.includes('/') ? found : process.env.PATH || FALLBACK_PATH
}

/** Built from an allowlist, so no inherited CLAUDE*, ANTHROPIC* or AI_AGENT variable can get through. */
export function childEnv(options: { home: string; path: string; token?: string | null; checklist?: boolean; source?: NodeJS.ProcessEnv }): Record<string, string> {
  const source = options.source ?? process.env
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(source)) if (value !== undefined && (ALLOWED.includes(key) || key.startsWith('LC_'))) env[key] = value
  env.HOME = options.home
  env.PATH = options.path
  env.TERM = 'xterm-256color'
  env.LANG ??= 'en_US.UTF-8'
  env.ENABLE_CLAUDEAI_MCP_SERVERS = 'false'
  env.CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING = 'true'
  // TodoWrite needs both: the first turns to-do tools on, the second picks the older single tool over the Task ones.
  if (options.checklist) { env.CLAUDE_CODE_ENABLE_TODO_TOOLS = '1'; env.CLAUDE_CODE_ENABLE_TASKS = 'false' }
  if (options.token) env.CLAUDE_CODE_OAUTH_TOKEN = options.token
  return env
}

const executable = (path: string): boolean => { try { accessSync(path, constants.X_OK); return true } catch { return false } }

/** Returns the path to spawn. It is deliberately not resolved: updates move the symlink's target. */
export function findClaude(home: string, path: string): string {
  const usual = join(home, '.local/bin/claude')
  if (executable(usual)) return usual
  for (const folder of path.split(delimiter)) {
    const candidate = join(folder, 'claude')
    if (isAbsolute(folder) && executable(candidate)) return candidate
  }
  throw new AppError('cli-missing', 'Claude Code was not found. Install it, or check that `claude` runs in Terminal.')
}
