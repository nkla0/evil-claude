import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { TranscriptItem } from '@shared/types'
import { Normalizer } from '../src/main/transcript/normalizer'
import { agentSpend, TranscriptReader } from '../src/main/transcript/reader'

export const fixture = (name: string): string => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url))
export const jsonLines = (name: string): any[] => readFileSync(fixture(name), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))

/** Replays a recorded stdin/stdout log the way a session does. */
export async function replay(name: string): Promise<Normalizer> {
  const normalizer = new Normalizer()
  for (const { dir, m } of jsonLines(`${name}.live.jsonl`)) {
    if (dir === 'in') { if (m.type === 'user') normalizer.prompt(m.uuid, m.message.content) } else normalizer.event(m)
  }
  for (const id of normalizer.agentIds()) {
    const spend = await agentSpend(fixture(`${name}.jsonl`), id)
    if (spend) normalizer.setAgentSpend(id, spend)
  }
  return normalizer
}

export async function history(name: string): Promise<TranscriptItem[]> {
  return (await new TranscriptReader(fixture(`${name}.jsonl`)).tail(new Normalizer(), false)).items
}

/** Clock readings taken by two processes differ by milliseconds, so compare everything else exactly. */
export const withoutClocks = (items: TranscriptItem[]): unknown[] => structuredClone(items).map((item: any) => {
  if (['user', 'turn-end', 'compaction'].includes(item.type)) delete item.at
  if ('durationMs' in item) item.durationMs = item.durationMs === null ? null : 'number'
  return item
})
