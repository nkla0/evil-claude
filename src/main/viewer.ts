import { randomUUID } from 'node:crypto'
import { open, readFile, realpath, stat } from 'node:fs/promises'
import { basename, dirname, extname, join, sep } from 'node:path'
import type { OpenedFile } from '@shared/types'
import { resolvePath } from './cli/tools'
import { AppError } from './util'

const MAX_TEXT = 2 * 1024 * 1024
export const MIME: Record<string, string> = {
  '.pdf': 'application/pdf', '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav'
}
/** Files the user opened, by a random token. Nothing else can be fetched through the viewer. */
const served = new Map<string, string>()

/** The file behind a viewer URL's path, `/token/name`. A page may also load the assets beside it. */
export async function servedFile(pathname: string): Promise<string | null> {
  const [, token = '', ...rest] = pathname.split('/')
  const opened = served.get(token)
  if (!opened || !rest.length) return null
  const wanted = rest.map(decodeURIComponent).join('/')
  if (wanted === basename(opened)) return opened
  if (!/\.html?$/i.test(opened) || !MIME[extname(wanted).toLowerCase()]) return null
  const root = dirname(opened)
  const target = await realpath(join(root, wanted)).catch(() => null)
  return target?.startsWith(root + sep) ? target : null
}

async function readText(path: string, size: number): Promise<string | null> {
  const file = await open(path, 'r')
  try {
    const head = Buffer.alloc(Math.min(size, MAX_TEXT))
    const { bytesRead } = await file.read(head, 0, head.length, 0)
    if (head.subarray(0, 8192).includes(0)) return null
    return head.toString('utf8', 0, bytesRead) + (size > MAX_TEXT ? '\n\n… the rest of this file is not shown' : '')
  } finally { await file.close() }
}

export async function openFile(path: string, cwd: string): Promise<OpenedFile> {
  // Links may carry a line number, as in file.ts:12.
  let wanted = resolvePath(path, cwd)
  if (!(await stat(wanted).catch(() => null))) wanted = wanted.replace(/(?::\d+){1,2}$|#L?\d+.*$/, '')
  const target = await realpath(wanted).catch(() => { throw new AppError('invalid', 'That file was not found.') })
  const info = await stat(target)
  if (!info.isFile()) throw new AppError('invalid', 'That is not a file.')
  const name = basename(target)
  const extension = extname(name).toLowerCase()
  const kind = extension === '.pdf' ? 'pdf' : extension === '.html' || extension === '.htm' ? 'html' : extension === '.md' || extension === '.markdown' ? 'markdown'
    : MIME[extension]?.startsWith('image/') ? 'image' : null
  if (kind === 'pdf' || kind === 'html' || kind === 'image') {
    const token = randomUUID()
    served.set(token, target)
    return { path: target, name, kind, url: `viewer://file/${token}/${encodeURIComponent(name)}`, text: null }
  }
  const text = await readText(target, info.size)
  return { path: target, name, kind: text === null ? 'other' : kind ?? 'text', url: null, text }
}

export const readServed = (path: string): Promise<Buffer> => readFile(path)
