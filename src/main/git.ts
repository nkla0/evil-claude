import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFile, mkdir, readFile, realpath, stat } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import type { GitInfo } from '@shared/types'
import { AppError } from './util'

function call(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { cwd, env, timeout: 15_000 }, (error, stdout, stderr) => (error ? reject(new Error(stderr.trim() || error.message)) : resolve(stdout.trim())))
  })
}
// A folder's own config must not get to run a file watcher just because its branch is being shown.
const git = (cwd: string, env: NodeJS.ProcessEnv, ...args: string[]): Promise<string> => call('git', ['-c', 'core.fsmonitor=false', ...args], cwd, env)

/** null when the folder is not in a git repository. */
export async function gitInfo(cwd: string, env: NodeJS.ProcessEnv): Promise<GitInfo | null> {
  const branch = await git(cwd, env, 'symbolic-ref', '--short', '-q', 'HEAD').catch(() => git(cwd, env, 'rev-parse', '--short', 'HEAD')).catch(() => null)
  if (branch === null) return null
  // No GitHub CLI, no sign-in, no remote and no pull request all look the same here: there is nothing to show.
  const pr = branch === 'main' || branch === 'master' ? null : await call('gh', ['pr', 'view', '--json', 'number,state,url,isDraft'], cwd, env)
    .then((text): GitInfo['pr'] => {
      const one = JSON.parse(text) as { number: number; state: string; url: string; isDraft: boolean }
      return { number: one.number, state: one.isDraft && one.state === 'OPEN' ? 'draft' : one.state.toLowerCase(), url: one.url }
    }).catch(() => null)
  return { branch, pr }
}

/** A new branch checked out in its own folder inside the repository. Answers with the folder matching `cwd` there. */
export async function createWorktree(cwd: string, env: NodeJS.ProcessEnv): Promise<string> {
  try {
    const here = await realpath(cwd)
    const top = await git(here, env, 'rev-parse', '--show-toplevel')
    // From inside a worktree, the new one still belongs beside the others, in the main checkout.
    const common = await git(here, env, 'rev-parse', '--path-format=absolute', '--git-common-dir')
    const root = common.endsWith('/.git') ? dirname(common) : top
    const name = `chat-${randomBytes(3).toString('hex')}`
    const folder = join(root, '.claude/worktrees', name)
    const exclude = join(common, 'info/exclude')
    const excluded = await readFile(exclude, 'utf8').catch(() => '')
    if (!excluded.includes('.claude/worktrees/')) {
      await mkdir(dirname(exclude), { recursive: true })
      await appendFile(exclude, `${excluded && !excluded.endsWith('\n') ? '\n' : ''}.claude/worktrees/\n`)
    }
    await git(root, env, 'worktree', 'add', '-b', `claude/${name}`, folder)
    const inside = join(folder, relative(top, here))
    return await stat(inside).then(() => inside, () => folder)
  } catch (error) {
    throw new AppError('failed', `The worktree could not be made. ${error instanceof Error ? error.message : ''}`)
  }
}
