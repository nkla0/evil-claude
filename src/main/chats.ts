import { readFile } from 'node:fs/promises'
import type { ChatMatch } from '@shared/types'
import { parseRow } from './transcript/reader'

const MOST = 40

/** What the user or Claude wrote in one row; tool calls, their output and injected rows don't count. */
export function words(line: string): string {
  const row = parseRow(line)
  if (!row || (row.type !== 'user' && row.type !== 'assistant') || row.isSidechain || row.isMeta || row.isCompactSummary) return ''
  const content = row.message?.content
  const blocks = typeof content === 'string' ? [content] : Array.isArray(content) ? content.map((block) => (block?.type === 'text' ? String(block.text) : '')) : []
  return blocks.filter((text) => !text.startsWith('<')).join(' ')
}

/** Chats whose messages hold the query, in the order given. `stale` stops a search that a newer one has replaced. */
export async function searchChats(files: { id: string; path: string }[], query: string, stale: () => boolean): Promise<ChatMatch[]> {
  const wanted = query.toLowerCase()
  // As it appears inside the file's JSON, to skip most lines without parsing them.
  const raw = JSON.stringify(query).slice(1, -1).toLowerCase()
  const found: ChatMatch[] = []
  for (const { id, path } of files) {
    if (stale() || found.length >= MOST) break
    const text = await readFile(path, 'utf8').catch(() => '')
    if (!text.toLowerCase().includes(raw)) continue
    for (const line of text.split('\n')) {
      if (!line.toLowerCase().includes(raw)) continue
      const said = words(line).replace(/\s+/g, ' ')
      const at = said.toLowerCase().indexOf(wanted)
      if (at < 0) continue
      found.push({ id, snippet: `${at > 30 ? '…' : ''}${said.slice(Math.max(0, at - 30), at + wanted.length + 60)}` })
      break
    }
  }
  return found
}
