import type { DirEntry } from '@shared/types'
import { execFile } from 'node:child_process'
import { open, readdir, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { homedir } from 'node:os'
import { AppError } from './util'

const MAX_IMAGE_FILE = 20 * 1024 * 1024
const SIGNATURES: [string, (bytes: Buffer) => boolean][] = [
  ['image/png', (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
  ['image/jpeg', (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['image/gif', (b) => /^GIF8[79]a/.test(b.toString('latin1', 0, 6))],
  ['image/webp', (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP']
]

/** Checks what the file is by its contents, so a renamed file cannot be read through this. */
export async function readImage(path: string, cwd: string): Promise<string> {
  const plain = path.startsWith('~/') ? join(homedir(), path.slice(2)) : path
  const target = await realpath(isAbsolute(plain) ? plain : resolve(cwd, plain)).catch(() => { throw new AppError('invalid', 'That image was not found.') })
  if (!(await stat(target)).isFile()) throw new AppError('invalid', 'That is not a file.')
  const file = await open(target, 'r')
  try {
    const { size } = await file.stat()
    if (size > MAX_IMAGE_FILE) throw new AppError('invalid', 'That image is too large to show.')
    const head = Buffer.alloc(16)
    await file.read(head, 0, 16, 0)
    const known = SIGNATURES.find(([, matches]) => matches(head))?.[0]
    const maybeSvg = !known && /\.svg$/i.test(target)
    if (!known && !maybeSvg) throw new AppError('invalid', 'Only PNG, JPEG, GIF, WebP and SVG images can be shown.')
    const data = Buffer.alloc(size)
    const { bytesRead } = await file.read(data, 0, size, 0)
    // The page shows this in an <img>, where SVG scripts and outside links never run.
    if (maybeSvg && !/^\uFEFF?\s*(?:<\?xml[^>]*>\s*|<!--[\s\S]*?-->\s*|<!DOCTYPE[^>]*>\s*)*<svg[\s>]/i.test(data.toString('utf8', 0, Math.min(bytesRead, 8192)))) throw new AppError('invalid', 'That file is not an SVG image.')
    const type = known ?? 'image/svg+xml'
    return `data:${type};base64,${data.toString('base64', 0, bytesRead)}`
  } finally { await file.close() }
}

const MAX_FILES = 30_000
const listings = new Map<string, { at: number; files: Promise<string[]> }>()

async function walk(root: string): Promise<string[]> {
  const out: string[] = []
  const folders = [root]
  while (folders.length && out.length < MAX_FILES) {
    const folder = folders.shift()!
    for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'Library') continue
      const path = join(folder, entry.name)
      if (entry.isDirectory()) folders.push(path)
      else if (entry.isFile() && out.length < MAX_FILES) out.push(relative(root, path))
    }
  }
  return out
}

const gitFiles = (cwd: string): Promise<string[] | null> => new Promise((done) => execFile('/usr/bin/git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
  { cwd, maxBuffer: 32 * 1024 * 1024, timeout: 5000 }, (error, stdout) => done(error ? null : stdout.split('\0').filter(Boolean).slice(0, MAX_FILES))))

/** Paths relative to cwd. Best match first: file name starts with it, file name contains it, path contains it. */
export async function suggestFiles(cwd: string, query: string): Promise<string[]> {
  if (!(await stat(cwd).then((info) => info.isDirectory(), () => false))) throw new AppError('invalid', 'That folder does not exist.')
  let listing = listings.get(cwd)
  if (!listing || Date.now() - listing.at > 30_000) {
    listing = { at: Date.now(), files: gitFiles(cwd).then((files) => files ?? walk(cwd)) }
    listings.set(cwd, listing)
    if (listings.size > 8) listings.delete(listings.keys().next().value!)
  }
  const wanted = query.toLowerCase()
  const scored: { path: string; score: number }[] = []
  for (const path of await listing.files) {
    const lower = path.toLowerCase()
    const name = lower.slice(lower.lastIndexOf('/') + 1)
    const score = name.startsWith(wanted) ? 0 : name.includes(wanted) ? 1 : lower.includes(wanted) ? 2 : -1
    if (score >= 0) scored.push({ path, score })
  }
  return scored.sort((a, b) => a.score - b.score || a.path.length - b.path.length || a.path.localeCompare(b.path)).slice(0, 50).map(({ path }) => path)
}

/** One folder of the project, for the file browser. `path` is relative to `cwd`, empty for its top. */
export async function listDir(cwd: string, path: string): Promise<DirEntry[]> {
  const folder = resolve(cwd, path)
  const inside = relative(cwd, folder)
  if (inside.startsWith('..') || isAbsolute(inside)) throw new AppError('invalid', 'That folder is outside the project.')
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => { throw new AppError('invalid', 'That folder can’t be read.') })
  return entries.filter((one) => one.name !== '.git' && one.name !== '.DS_Store')
    .map((one) => ({ name: one.name, path: inside ? `${inside}/${one.name}` : one.name, dir: one.isDirectory() }))
    .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)).slice(0, 1000)
}
