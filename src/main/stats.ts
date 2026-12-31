import { execFile } from 'node:child_process'
import { access, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AppError } from './util'

const PYTHONS = ['/Library/Developer/CommandLineTools/usr/bin/python3', '/opt/homebrew/bin/python3', '/usr/local/bin/python3', '/usr/bin/python3']

/** This app's colours over the tracker's own, and the shortcuts that would otherwise stop at the frame's edge. */
const THEME = `<style>
:root{--bg:#191919;--raise:#242424;--well:#141414;--line:#292929;--line2:#3a3a3a;--hover:#ffffff0d;--on:#3a3a3c}
main{padding-top:16px}main>header{justify-content:flex-end;margin-bottom:20px}main>header h1{display:none}
</style><script>addEventListener('keydown',e=>{if(e.metaKey&&!e.altKey&&!e.shiftKey&&['n','b',','].includes(e.key)){e.preventDefault();parent.postMessage({shortcut:e.key},'*')}})</script>`
export const themed = (html: string): string => html.replace('</head>', () => `${THEME}</head>`)

/** Runs the user's own usage tracker, unchanged. It writes its page beside the script's path, so a link to it here keeps the user's folder as it is. */
export class StatsPage {
  private readonly page: string
  private running: Promise<number> | null = null
  constructor(private readonly tracker: string, private readonly folder: string, private readonly home: string) { this.page = join(folder, 'dashboard.html') }

  /** When the page was last made, or null if it never was. */
  updatedAt(): Promise<number | null> { return stat(this.page).then((info) => info.mtimeMs, () => null) }
  async html(): Promise<string> { return themed(await readFile(this.page, 'utf8')) }
  refresh(): Promise<number> { return (this.running ??= this.make().finally(() => { this.running = null })) }

  private async make(): Promise<number> {
    const has = (path: string): Promise<boolean> => access(path).then(() => true, () => false)
    await mkdir(this.folder, { recursive: true })
    for (const name of ['stats.py', 'template.html']) {
      if (!(await has(join(this.tracker, name)))) throw new AppError('failed', `Your usage tracker could not be read. It should be at ${join(this.tracker, name)}.`)
      await rm(join(this.folder, name), { force: true })
      await symlink(join(this.tracker, name), join(this.folder, name))
    }
    let python: string | undefined
    for (const path of PYTHONS) if (!python && await has(path)) python = path
    if (!python) throw new AppError('failed', 'Stats needs Python 3, which is not installed. Running "xcode-select --install" in a terminal adds it.')
    const none = join(this.folder, 'no-export.json')
    await writeFile(none, '[]')
    // The tracker also looks for a claude.ai export in Downloads, and stops on a zip that only looks like one. Then it runs without.
    await this.run(python, []).catch(() => this.run(python, [none]))
    const at = await this.updatedAt()
    if (at === null) throw new AppError('failed', 'Your usage tracker ran but made no page.')
    return at
  }

  private run(python: string, args: string[]): Promise<void> {
    return new Promise((resolve, reject) => {
      execFile(python, [join(this.folder, 'stats.py'), ...args], { cwd: this.folder, timeout: 120_000, env: { HOME: this.home, PATH: '/usr/bin:/bin', PYTHONDONTWRITEBYTECODE: '1' } }, (error, _out, stderr) => {
        if (error) reject(new AppError('failed', `Your usage tracker stopped: ${stderr.trim().split('\n').pop() || error.message}`))
        else resolve()
      })
    })
  }
}
