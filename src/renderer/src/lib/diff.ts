import type { DiffLine } from '@shared/types'

export interface Segment { text: string; changed: boolean }

/** Word-level LCS between two lines; null when they are too different for highlights to help. */
export function wordDiff(a: string, b: string): [Segment[], Segment[]] | null {
  const split = (s: string): string[] => s.match(/\w+|\s+|[^\w\s]/g) ?? []
  const x = split(a), y = split(b)
  if (x.length * y.length > 40_000) return null
  const t = Array.from({ length: x.length + 1 }, () => new Uint16Array(y.length + 1))
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--)
      t[i]![j] = x[i] === y[j] ? t[i + 1]![j + 1]! + 1 : Math.max(t[i + 1]![j]!, t[i]![j + 1]!)
  const left: Segment[] = [], right: Segment[] = []
  const push = (list: Segment[], text: string, changed: boolean): void => {
    const last = list[list.length - 1]
    if (last && last.changed === changed) last.text += text
    else list.push({ text, changed })
  }
  let i = 0, j = 0, same = 0
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) {
      same += x[i]!.trim().length
      push(left, x[i++]!, false); push(right, y[j++]!, false)
    } else if (j >= y.length || (i < x.length && t[i + 1]![j]! >= t[i]![j + 1]!)) push(left, x[i++]!, true)
    else push(right, y[j++]!, true)
  }
  return same < Math.min(a.trim().length, b.trim().length) * 0.3 ? null : [left, right]
}

export function highlights(lines: DiffLine[]): Map<number, Segment[]> {
  const out = new Map<number, Segment[]>()
  for (let i = 0; i < lines.length; ) {
    if (lines[i]!.kind !== 'del') { i++; continue }
    let d = i; while (lines[d]?.kind === 'del') d++
    let a = d; while (lines[a]?.kind === 'add') a++
    for (let k = 0; k < Math.min(d - i, a - d); k++) {
      const pair = wordDiff(lines[i + k]!.text, lines[d + k]!.text)
      if (pair) { out.set(i + k, pair[0]); out.set(d + k, pair[1]) }
    }
    i = a
  }
  return out
}
