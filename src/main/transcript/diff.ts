import type { DiffLine } from '@shared/types'
import { isObject } from '../util'

const MAX_LINES = 4000
export interface FileDiff { path: string; lines: DiffLine[]; added: number; removed: number }

/** Reads the `structuredPatch` that Write and Edit results carry. A new file has no patch, so every line is an addition. */
export function diffFromResult(result: unknown): FileDiff | null {
  if (!isObject(result) || typeof result.filePath !== 'string' || !Array.isArray(result.structuredPatch)) return null
  const lines: DiffLine[] = []
  let added = 0
  let removed = 0
  const push = (line: DiffLine): void => { if (lines.length < MAX_LINES) lines.push(line) }
  for (const hunk of result.structuredPatch) {
    if (!isObject(hunk) || !Array.isArray(hunk.lines)) continue
    let oldNo = Number(hunk.oldStart) || 1
    let newNo = Number(hunk.newStart) || 1
    for (const raw of hunk.lines) {
      if (typeof raw !== 'string' || raw.startsWith('\\')) continue
      const text = raw.slice(1)
      if (raw[0] === '+') { added++; push({ kind: 'add', oldNo: null, newNo: newNo++, text }) }
      else if (raw[0] === '-') { removed++; push({ kind: 'del', oldNo: oldNo++, newNo: null, text }) }
      else push({ kind: 'context', oldNo: oldNo++, newNo: newNo++, text })
    }
  }
  if (!result.structuredPatch.length) {
    if (result.type !== 'create' || typeof result.content !== 'string') return null
    const content = result.content.split('\n')
    if (content.at(-1) === '') content.pop()
    content.forEach((text, index) => { added++; push({ kind: 'add', oldNo: null, newNo: index + 1, text }) })
  }
  return { path: result.filePath, lines, added, removed }
}
