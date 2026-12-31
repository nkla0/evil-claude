/**
 * List prices of the Claude API in dollars per million tokens, from platform.claude.com/docs/en/about-claude/pricing.
 * A 5-minute cache write is 1.25 times the input price and a 1-hour one twice. Update PRICES_FROM along with them.
 */
export const PRICES_FROM = 'December 28, 2026'
type Price = readonly [input: number, output: number, cacheRead: number]
const PRICES: Readonly<Record<string, Price>> = {
  'fable-5-2': [8, 40, 0.2], 'mythos-5-2': [8, 40, 0.2], 'fable-5-1': [10, 50, 0.25], 'mythos-5-1': [10, 50, 0.25], 'fable-5': [10, 50, 1], 'mythos-5': [10, 50, 1],
  'opus-5-6': [4, 20, 0.2], 'opus-5-5': [4, 20, 0.2], 'opus-5': [5, 25, 0.5], 'opus-4-8': [5, 25, 0.5], 'opus-4-7': [5, 25, 0.5], 'opus-4-6': [5, 25, 0.5], 'opus-4-5': [5, 25, 0.5],
  'opus-4-1': [15, 75, 1.5], 'opus-4': [15, 75, 1.5],
  'sonnet-5-6': [2, 10, 0.1], 'sonnet-5-5': [2, 10, 0.1], 'sonnet-5': [2, 10, 0.2], 'sonnet-4-6': [3, 15, 0.3], 'sonnet-4-5': [3, 15, 0.3], 'sonnet-4': [3, 15, 0.3],
  'haiku-5-5': [0.1, 0.5, 0.01], 'haiku-4-5': [1, 5, 0.1]
}
/** Haiku 5.5 costs five times as much for a prompt over this many tokens, cache included. */
const LONG_PROMPT = 100_000
const SEARCH = 0.01

export const KINDS = ['Input', 'Cache writes', 'Cache reads', 'Output', 'Web searches'] as const
/** Dollars for each of `KINDS`. */
export type Cost = [input: number, writes: number, reads: number, output: number, searches: number]
export interface Spent { input: number; write5m: number; write1h: number; read: number; output: number; searches: number; fast: boolean; us: boolean }

/** claude-haiku-4-5-20251001 and claude-opus-5-6[1m] are priced by their plain name. */
export const plainModel = (model: string): string => model.replace(/\[\w+\]$/, '').replace(/-\d{8}$/, '')

/** What a reply would have cost on the API, or null for a model without a known price. */
export function costOf(model: string, spent: Spent): Cost | null {
  const name = plainModel(model).replace(/^claude-/, ''), price = PRICES[name]
  if (!price) return null
  const long = name === 'haiku-5-5' && spent.input + spent.write5m + spent.write1h + spent.read > LONG_PROMPT
  const by = ((long ? 5 : 1) * (spent.fast ? 2 : 1) * (spent.us ? 1.1 : 1)) / 1_000_000
  const [input, output, read] = price
  return [spent.input * input * by, (spent.write5m * 1.25 + spent.write1h * 2) * input * by, spent.read * read * by, spent.output * output * by, spent.searches * SEARCH]
}
const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0)
type Fields = Readonly<Record<string, unknown>>
const fields = (value: unknown): Fields => (value !== null && typeof value === 'object' ? (value as Fields) : {})

/** The `usage` of one reply, as the CLI writes it, split by what each kind of token costs. */
export function spentFrom(usage: unknown): Spent {
  const u = fields(usage), writes = count(u.cache_creation_input_tokens)
  const write1h = Math.min(writes, count(fields(u.cache_creation).ephemeral_1h_input_tokens))
  return {
    input: count(u.input_tokens), write1h, write5m: writes - write1h, read: count(u.cache_read_input_tokens), output: count(u.output_tokens),
    searches: count(fields(u.server_tool_use).web_search_requests), fast: u.speed === 'fast', us: u.inference_geo === 'us'
  }
}
export const sum = (values: readonly number[]): number => values.reduce((all, one) => all + one, 0)
