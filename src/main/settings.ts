import { copyFileSync, constants, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { AppError, isObject, writeFileAtomic, type Json } from './util'

export const MIN_WINDOW = 100_000
export const MAX_WINDOW = 1_000_000

function read(path: string): { text: string; data: Json } {
  if (!existsSync(path)) return { text: '', data: {} }
  const text = readFileSync(path, 'utf8')
  let data: unknown
  try { data = text.trim() ? JSON.parse(text) : {} } catch { throw new AppError('invalid', 'settings.json is not valid JSON, so it was left alone. Fix it first.') }
  if (!isObject(data)) throw new AppError('invalid', 'settings.json does not hold an object, so it was left alone.')
  return { text, data }
}

const windowOf = (value: unknown): number | null => (isObject(value) && typeof value.autoCompactWindow === 'number' ? value.autoCompactWindow : null)

export function getAutoCompact(path: string): { global: number | null; perModel: Record<string, number> } {
  const { data } = read(path)
  const perModel: Record<string, number> = {}
  for (const [model, value] of Object.entries(isObject(data.modelSettings) ? data.modelSettings : {})) { const tokens = windowOf(value); if (tokens !== null) perModel[model] = tokens }
  return { global: windowOf(data), perModel }
}

const PREFIX = 'settings.json.evil-claude-'
const KEEP_BACKUPS = 40

/** Keeps a dated copy in ~/.claude/backups, and only the newest of the copies this app made. */
function backUp(target: string, now: Date): void {
  const folder = join(dirname(target), 'backups')
  mkdirSync(folder, { recursive: true })
  const name = `${PREFIX}${now.toISOString().replace(/[:.]/g, '-')}`
  for (let n = 0; ; n++) try { copyFileSync(target, join(folder, n ? `${name}-${n}` : name), constants.COPYFILE_EXCL); break } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || n > 50) throw error }
  for (const old of readdirSync(folder).filter((one) => one.startsWith(PREFIX)).sort().slice(0, -KEEP_BACKUPS)) rmSync(join(folder, old), { force: true })
}

function write(target: string, before: string, output: string, now: Date): void {
  let mode = 0o600
  if (before) { mode = statSync(target).mode & 0o777; backUp(target, now) }
  if ((existsSync(target) ? readFileSync(target, 'utf8') : '') !== before) throw new AppError('busy', 'settings.json changed while it was being updated. Try again.')
  writeFileAtomic(target, output, mode)
}

/** Every other key, the indentation and the file mode stay as they were. */
function change(path: string, edit: (data: Json) => Json, now: Date): void {
  const target = existsSync(path) ? realpathSync(path) : path
  const { text, data } = read(target)
  const next = edit(structuredClone(data))
  if (JSON.stringify(next) === JSON.stringify(data)) return
  const indent = /^[{[]\r?\n([ \t]+)/.exec(text)?.[1] ?? 2
  write(target, text, JSON.stringify(next, null, indent) + (text === '' || text.endsWith('\n') ? '\n' : ''), now)
}

/** Changes the shared limit, and any per-model limit already set, since those would otherwise win. */
export function setAutoCompact(path: string, tokens: number, now = new Date()): void {
  if (!Number.isInteger(tokens) || tokens < MIN_WINDOW || tokens > MAX_WINDOW) throw new AppError('invalid', `Choose a whole number from ${MIN_WINDOW} to ${MAX_WINDOW}.`)
  change(path, (data) => {
    data.autoCompactWindow = tokens
    for (const value of Object.values(isObject(data.modelSettings) ? data.modelSettings : {})) if (windowOf(value) !== null) (value as Json).autoCompactWindow = tokens
    return data
  }, now)
}

export const readSettings = (path: string): { path: string; text: string } => ({ path, text: existsSync(path) ? readFileSync(path, 'utf8') : '' })

/** `key` is a dotted path. Removing the last key of an object removes the object too. */
export function setSetting(path: string, key: string, value: unknown, now = new Date()): void {
  change(path, (data) => {
    const parts = key.split('.')
    const last = parts.pop()!
    const trail: [Json, string][] = []
    let at = data
    for (const part of parts) {
      if (Object.hasOwn(at, part) && !isObject(at[part])) throw new AppError('invalid', `“${part}” in settings.json is not an object, so ${key} was left alone. Change it in the JSON view.`)
      if (!Object.hasOwn(at, part)) { if (value === null) return data; at[part] = {} }
      trail.push([at, part])
      at = at[part]
    }
    if (value !== null) { at[last] = value; return data }
    delete at[last]
    for (const [parent, part] of trail.reverse()) if (!Object.keys(parent[part]).length) delete parent[part]; else break
    return data
  }, now)
}

export function saveSettings(path: string, text: string, before: string, now = new Date()): void {
  let data: unknown
  try { data = JSON.parse(text) } catch (error) { throw new AppError('invalid', `That is not valid JSON, so nothing was saved. ${error instanceof Error ? error.message : ''}`.trim()) }
  if (!isObject(data)) throw new AppError('invalid', 'The settings have to be one JSON object, so nothing was saved.')
  const target = existsSync(path) ? realpathSync(path) : path
  if (readSettings(target).text !== before) throw new AppError('busy', 'settings.json was changed somewhere else in the meantime. Reload it, then make your change again.')
  if (text !== before) write(target, before, text.endsWith('\n') ? text : `${text}\n`, now)
}
