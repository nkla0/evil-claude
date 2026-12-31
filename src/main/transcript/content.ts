import { basename, extname } from 'node:path'
import type { Attachment } from '@shared/types'
import { isObject, type Json } from '../util'

export const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp'
}
export const mediaTypeOf = (path: string): string => IMAGE_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream'

// eslint-disable-next-line no-control-regex
export const stripAnsi = (text: string): string => text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g, '')

/** What a `user` row or event really is. Both live events and history go through this. */
export type UserContent =
  | { kind: 'results'; blocks: Json[] }
  | { kind: 'prompt'; text: string; attachments: Attachment[] }
  | { kind: 'notice'; tone: 'info' | 'error'; text: string }
  | { kind: 'interrupted' }
  | { kind: 'task'; taskId: string | null; toolUseId: string | null; status: string; summary: string; result: string | null; durationMs: number | null }
  | { kind: 'report'; agentId: string; text: string | null }
  | { kind: 'ignore' }

const tag = (text: string, name: string): string | null =>
  new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1]?.trim() ?? null

function images(blocks: Json[]): Attachment[] {
  const out: Attachment[] = []
  for (const block of blocks) {
    if ((block.type !== 'image' && block.type !== 'document') || !isObject(block.source) || typeof block.source.data !== 'string') continue
    out.push({ name: `${block.type} ${out.length + 1}`, path: null, mediaType: String(block.source.media_type ?? 'image/png'), dataBase64: block.source.data })
  }
  return out
}

/** Attached files travel as `@path` lines at the end of the prompt; turn them back into attachments. */
function splitFileLines(text: string): { text: string; files: Attachment[] } {
  const lines = text.split('\n')
  const files: Attachment[] = []
  for (let last = lines.at(-1); last !== undefined; last = lines.at(-1)) {
    const path = /^@(?:"(\/[^"]+)"|(\/\S+))$/.exec(last)
    const found = path?.[1] ?? path?.[2]
    if (!found) break
    files.unshift({ name: basename(found), path: found, mediaType: mediaTypeOf(found) })
    lines.pop()
  }
  return files.length ? { text: lines.join('\n').trimEnd(), files } : { text, files }
}

export const fileLine = (path: string): string => (/\s/.test(path) ? `@"${path}"` : `@${path}`)

/** The CLI escapes these inside a task notification. `&amp;` goes last, so `&amp;lt;` stays `&lt;`. */
const unescape = <T extends string | null>(text: T): T => (text === null ? text : text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&')) as T

/** One short line about a finished background command. The CLI's own summary can repeat a whole script. */
export function backgroundLine(input: Json, status: string, summary: string): string {
  const code = /\(exit code (\d+)\)\s*$/.exec(summary)?.[1]
  const what = status === 'killed' ? 'stopped' : status === 'failed' || (code !== undefined && code !== '0') ? `failed${code && code !== '0' ? ` (exit code ${code})` : ''}` : 'finished'
  const described = typeof input.description === 'string' ? input.description : typeof input.command === 'string' ? input.command : ''
  const line = described.trim().split('\n')[0]!.trim()
  return `Background command ${what}${line ? `: ${line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line}` : ''}`
}

export function readUser(content: unknown, flags: { meta: boolean; summary: boolean; notRun: boolean; origin: Json | null }): UserContent {
  const blocks: Json[] = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content.filter(isObject) : []
  const results = blocks.filter((block) => block.type === 'tool_result')
  if (results.length) return { kind: 'results', blocks: results }
  if (flags.summary) return { kind: 'ignore' }
  let text = blocks.filter((block) => block.type === 'text' && typeof block.text === 'string').map((block) => block.text).join('\n')
  const origin = flags.origin
  if (origin?.kind === 'peer' && origin.handback) {
    return { kind: 'report', agentId: String(origin.senderTaskId ?? origin.from), text: typeof origin.handbackReportText === 'string' ? origin.handbackReportText : null }
  }
  if (text.trimStart().startsWith('<task-notification>')) {
    return { kind: 'task', taskId: tag(text, 'task-id'), toolUseId: tag(text, 'tool-use-id'), status: tag(text, 'status') ?? 'completed', summary: unescape(tag(text, 'summary') ?? ''), result: unescape(tag(text, 'result')), durationMs: Number(tag(text, 'duration_ms')) || null }
  }
  if (flags.meta) return { kind: 'ignore' }
  if (text.startsWith('[Request interrupted by user')) return { kind: 'interrupted' }
  const command = /^\s*<command-/.test(text) ? tag(text, 'command-name') : null
  if (command) return flags.notRun ? { kind: 'ignore' } : { kind: 'prompt', text: `${command} ${tag(text, 'command-args') ?? ''}`.trim(), attachments: [] }
  const shell = /^\s*<bash-input>/.test(text) ? tag(text, 'bash-input') : null
  if (shell) return { kind: 'prompt', text: `! ${shell}`, attachments: [] }
  const out = /^\s*<(local-command-stdout|local-command-stderr|bash-stdout|bash-stderr)>/.exec(text)
  if (out) {
    const body = stripAnsi(tag(text, out[1]!) ?? '').trim()
    if (!body || /^(Set model to |Compacted$)/.test(body)) return { kind: 'ignore' }
    return { kind: 'notice', tone: out[1]!.endsWith('stderr') ? 'error' : 'info', text: body }
  }
  const scheduled = /^<scheduled-task name="([^"]*)"/.exec(text)
  if (scheduled) return { kind: 'prompt', text: `Scheduled task: ${scheduled[1]}`, attachments: [] }
  text = text.replace(/^\s*(?:<system-reminder>[\s\S]*?<\/system-reminder>\s*)+/, '')
  const { text: body, files } = splitFileLines(text)
  const attachments = [...images(blocks), ...files]
  return body.trim() || attachments.length ? { kind: 'prompt', text: body, attachments } : { kind: 'ignore' }
}

const MAX_OUTPUT = 60_000
export function resultOutput(content: unknown): { output: string; truncated: boolean; images: Attachment[] } {
  const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content.filter(isObject) : []
  const text = blocks.map((block) => block.type === 'text' ? String(block.text ?? '') : block.type === 'tool_reference' ? String(block.tool_name) : '')
    .filter(Boolean).join('\n').replace(/^<tool_use_error>([\s\S]*)<\/tool_use_error>$/, '$1')
  return { output: text.slice(0, MAX_OUTPUT), truncated: text.length > MAX_OUTPUT, images: images(blocks) }
}
