import type { DiffLine, TranscriptItem } from '@shared/types'

export interface FileChange { path: string; added: number; removed: number; edits: { id: string; lines: DiffLine[] }[] }

/** Every file the chat edited, in the order it was first touched, subagents' edits included. */
export function fileChanges(items: TranscriptItem[]): FileChange[] {
  const files = new Map<string, FileChange>()
  for (const item of items) {
    if (item.type !== 'tool' || item.state !== 'done' || !item.diff) continue
    const file = files.get(item.diff.path) ?? { path: item.diff.path, added: 0, removed: 0, edits: [] }
    file.added += item.diff.added
    file.removed += item.diff.removed
    file.edits.push({ id: item.id, lines: item.diff.lines })
    files.set(file.path, file)
  }
  return [...files.values()]
}
