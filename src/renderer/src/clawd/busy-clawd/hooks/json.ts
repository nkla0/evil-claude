/**
 * Reads the files that people write themselves. Where one goes wrong it says so in plain words and on which line, which the
 * engine's own reader doesn't everywhere, and it lets a comma too many and a `//` comment pass. All that ever comes out is data.
 */
export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json }
/** What is wrong with a file, in a sentence that is shown as it is. */
export class Wrong extends Error {}

/** Nothing anybody would write goes deeper than this. */
const DEEPEST = 12
const ESCAPED: Readonly<Record<string, string>> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' }
/** Names that mean something to the engine. No file needs them. */
const RESERVED: readonly string[] = ['__proto__', 'constructor', 'prototype']

export const readJson = (text: string): Json => {
  let at = text.startsWith('\ufeff') ? 1 : 0
  const wrong = (says: string, where = at): never => {
    throw new Wrong(`line ${text.slice(0, where).split('\n').length}: ${says}`)
  }
  /** On to the next thing that counts. */
  const skip = (): string | undefined => {
    for (;;) {
      while (/\s/.test(text[at] ?? 'x')) at += 1
      if (!text.startsWith('//', at)) return text[at]
      while (at < text.length && text[at] !== '\n') at += 1
    }
  }
  const string = (): string => {
    const from = at
    let all = ''
    for (at += 1; text[at] !== '"'; at += 1) {
      const one = text[at]
      if (one === undefined || one === '\n') return wrong('the " at the end of a text is missing', from)
      if (one !== '\\') all += one
      else if (text[at + 1] === 'u' && /^[\da-f]{4}$/i.test(text.slice(at + 2, at + 6))) {
        all += String.fromCharCode(parseInt(text.slice(at + 2, at + 6), 16))
        at += 5
      } else {
        at += 1
        all += ESCAPED[text[at] ?? ''] ?? wrong('a \\ in a text has to be written \\\\')
      }
    }
    at += 1

    return all
  }
  /** What is between two brackets, one after another. `one` reads each of them. */
  const list = (end: string, one: () => void): void => {
    const from = at
    at += 1
    for (let next = skip(); next !== end; next = skip()) {
      if (next === undefined) return wrong(`the ${end} that belongs to this is missing`, from)
      one()
      const after = skip()
      if (after === ',') at += 1
      else if (after !== end) wrong(after === undefined ? `the ${end} at the end is missing` : 'there is a comma missing before this')
    }
    at += 1
  }
  const value = (deep: number): Json => {
    const next = skip()
    if (deep > DEEPEST) return wrong('this goes too deep')
    if (next === '"') return string()
    if (next === '[') {
      const all: Json[] = []
      list(']', () => all.push(value(deep + 1)))
      return all
    }
    if (next === '{') {
      const all = new Map<string, Json>()
      list('}', () => {
        const from = at
        if (text[at] !== '"') wrong('a name in " " is expected here')
        const key = string()
        if (RESERVED.includes(key) || all.has(key)) wrong(all.has(key) ? `“${plain(key)}” is there twice` : 'nothing can have this name', from)
        if (skip() !== ':') wrong(`there is a : missing after “${plain(key)}”`)
        at += 1
        all.set(key, value(deep + 1))
      })
      return Object.fromEntries(all)
    }
    const [word = ''] = /^[\w+.-]+/.exec(text.slice(at, at + 40)) ?? []
    if (word === 'true' || word === 'false' || word === 'null') {
      at += word.length
      return word === 'null' ? null : word === 'true'
    }
    if (!/^-?\d+(\.\d+)?$/.test(word)) return wrong(next === undefined ? 'something is missing at the end' : 'this is neither a text in " ", a number, nor a list')
    at += word.length

    return Number(word)
  }
  const all = value(0)
  if (skip() !== undefined) wrong('there is something after the end')

  return all
}

/** Something from a file as it may be shown: on one line, with nothing in it that a screen would act on, and no longer than this. */
export const plain = (text: string, most = 30): string => {
  const line = [...text.replace(/[\p{C}\p{Z}\s]+/gu, ' ').trim()]

  return line.length > most ? `${line.slice(0, most - 1).join('')}…` : line.join('')
}
