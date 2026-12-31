import { once } from 'node:events'
import { constants, createWriteStream } from 'node:fs'
import { copyFile, mkdir, open, rename, rm, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { TrimReport } from '@shared/types'
import { LineSplitter } from '../cli/process'
import { AppError, isObject, yieldLoop, type Json } from '../util'
import { fileStamp } from './reader'

const LONG = 2000
const HEAD = 800
const TAIL = 200
/** The newest results are what Claude is working from. */
export const KEEP = 10
const CHUNK = 2 * 1024 * 1024
/** Rough: about four characters to a token, and what a typical screenshot costs. */
const CHARS_PER_TOKEN = 4
const IMAGE_TOKENS = 1500

async function* lines(path: string): AsyncGenerator<string> {
  const file = await open(path, 'r')
  try {
    const ready: string[] = []
    const splitter = new LineSplitter((line) => ready.push(line))
    const buffer = Buffer.allocUnsafe(CHUNK)
    for (;;) {
      const { bytesRead } = await file.read(buffer, 0, CHUNK)
      if (!bytesRead) break
      splitter.push(buffer.subarray(0, bytesRead))
      yield* ready.splice(0)
      await yieldLoop()
    }
    splitter.push(Buffer.from('\n'))
    yield* ready
  } finally { await file.close() }
}

const parse = (line: string): Json | null => { try { const row: unknown = JSON.parse(line); return isObject(row) ? row : null } catch { return null } }
const mayHoldResult = (line: string): boolean => line.includes('"tool_result"')

const short = (text: string, report: TrimReport): string => {
  if (text.length <= LONG) return text
  const cut = text.length - HEAD - TAIL
  report.tokens += Math.round(cut / CHARS_PER_TOKEN)
  return `${text.slice(0, HEAD)}\n\n[${cut.toLocaleString('en-US')} characters of old output removed to save context]\n\n${text.slice(-TAIL)}`
}

/** Shortens the results in one row. Returns null when nothing changed. */
function trimRow(row: Json, images: boolean, report: TrimReport): Json | null {
  const content = row.type === 'user' && isObject(row.message) && Array.isArray(row.message.content) ? row.message.content : null
  if (!content) return null
  const before = report.outputs + report.images
  for (const block of content) {
    if (!isObject(block) || block.type !== 'tool_result') continue
    let cut = false
    if (typeof block.content === 'string') { const next = short(block.content, report); cut = next !== block.content; block.content = next }
    else if (Array.isArray(block.content)) block.content = block.content.map((part: unknown) => {
      if (!isObject(part)) return part
      if (part.type === 'text' && typeof part.text === 'string') { const text = short(part.text, report); if (text === part.text) return part; cut = true; return { ...part, text } }
      if (images && part.type === 'image') { report.images++; report.tokens += IMAGE_TOKENS; return { type: 'text', text: '[Old image removed to save context]' } }
      return part
    })
    if (cut) report.outputs++
  }
  return report.outputs + report.images > before ? row : null
}

/** Shortens old tool results in a chat file. No model is involved. Only what Claude still reads counts: rows after the last compaction, without the newest results. */
export async function trimTranscript(path: string, options: { images: boolean; backup: string | null }): Promise<TrimReport> {
  const report: TrimReport = { outputs: 0, images: 0, tokens: 0 }
  const stamp = await fileStamp(path)
  if (!stamp) return report
  let results: number[] = []
  let index = -1
  for await (const line of lines(path)) {
    index++
    if (line.includes('"compact_boundary"') && parse(line)?.subtype === 'compact_boundary') results = []
    else if (mayHoldResult(line)) { const content = parse(line)?.message?.content; if (Array.isArray(content) && content.some((block) => block?.type === 'tool_result')) results.push(index) }
  }
  const old = new Set(results.slice(0, -KEEP))
  if (!old.size) return report
  if (!options.backup) {
    index = -1
    for await (const line of lines(path)) if (old.has(++index)) { const row = parse(line); if (row) trimRow(row, options.images, report) }
    return report
  }
  const temp = `${path}.trim-${process.pid}.tmp`
  const { mode } = await stat(path)
  const out = createWriteStream(temp, { flags: 'wx', mode: mode & 0o777 })
  const failed = new Promise<never>((_, reject) => out.once('error', reject))
  failed.catch(() => undefined)
  try {
    index = -1
    for await (const line of lines(path)) {
      const row = old.has(++index) ? parse(line) : null
      const next = row && trimRow(row, options.images, report)
      if (!out.write(`${next ? JSON.stringify(next) : line}\n`)) await Promise.race([once(out, 'drain'), failed])
    }
    await Promise.race([new Promise<void>((done) => out.end(done)), failed])
    if (!report.outputs && !report.images) { await rm(temp, { force: true }); return report }
    await mkdir(dirname(options.backup), { recursive: true })
    await copyFile(path, options.backup, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL)
    if (await fileStamp(path) !== stamp) throw new AppError('busy', 'The chat changed while it was being trimmed, so it was left alone. Try again.')
    await rename(temp, path)
    return report
  } catch (error) { out.destroy(); await rm(temp, { force: true }); throw error }
}
