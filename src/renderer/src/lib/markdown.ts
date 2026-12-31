import type { TranscriptItem } from '@shared/types'

/** The conversation as it reads: prompts and replies, without tool calls or subagents' own talk. */
export function chatMarkdown(title: string, items: TranscriptItem[]): string {
  const parts: string[] = [`# ${title}`]
  let speaker = ''
  for (const item of items) {
    if (item.parentAgentId || (item.type !== 'user' && item.type !== 'text')) continue
    const files = item.type === 'user' ? item.attachments.map((a) => `_Attached: ${a.name}_`) : []
    const body = [item.text.trim(), ...files].filter(Boolean).join('\n\n')
    if (!body) continue
    const who = item.type === 'user' ? 'You' : 'Claude'
    if (who !== speaker) parts.push(`## ${(speaker = who)}`)
    parts.push(body)
  }
  return `${parts.join('\n\n')}\n`
}
