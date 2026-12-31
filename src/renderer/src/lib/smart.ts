interface Node { type: string; value?: string; children?: Node[] }

/** Straight quotes in prose become curly ones, as in Claude. Code is left alone, and so is what the copy button copies. */
export const smarten = (text: string, follows = false): string => text
  .replace(/"/g, (_, at: number) => (opens(text, at, follows) ? '“' : '”'))
  .replace(/'/g, (_, at: number) => (opens(text, at, follows) && !/^'\d\d(s|\b)/.test(text.slice(at)) ? '‘' : '’'))

/** `follows` is true when the text continues straight after something else on the line, such as code. */
const opens = (text: string, at: number, follows: boolean): boolean => {
  const next = text[at + 1]
  return (at ? /[\s([{—–/"'“‘-]/.test(text[at - 1]!) : !follows || (!!next && /\w/.test(next))) && !(next !== undefined && /[\s.,;:!?)\]}]/.test(next))
}

export const smartQuotes = () => (tree: Node): void => {
  const walk = (node: Node): void => node.children?.forEach((child, i) => {
    if (child.type === 'text' && child.value) child.value = smarten(child.value, i > 0)
    else walk(child)
  })
  walk(tree)
}
