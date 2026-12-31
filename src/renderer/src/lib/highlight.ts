import { useEffect, useState } from 'react'
import type { HighlighterCore, ThemedToken } from 'shiki/core'

const theme = {
  name: 'remake-dark',
  type: 'dark' as const,
  colors: { 'editor.foreground': '#eaecf0', 'editor.background': '#191919' },
  tokenColors: [
    { scope: ['comment', 'punctuation.definition.comment'], settings: { foreground: '#7f848e' } },
    { scope: ['keyword', 'storage', 'storage.type', 'storage.modifier'], settings: { foreground: '#c686e0' } },
    { scope: ['keyword.operator'], settings: { foreground: '#eaecf0' } },
    { scope: ['string', 'string.quoted'], settings: { foreground: '#ace775' } },
    { scope: ['entity.name.function', 'support.function', 'entity.name.command', 'support.function.builtin'], settings: { foreground: '#81b6f9' } },
    { scope: ['support.type', 'entity.name.type', 'support.class', 'variable.parameter', 'entity.other.attribute-name'], settings: { foreground: '#eeae6b' } },
    { scope: ['constant.numeric', 'constant.language', 'constant.character', 'punctuation.definition.template-expression', 'punctuation.section.embedded', 'constant.character.format'], settings: { foreground: '#79dbe0' } },
    { scope: ['entity.name.tag'], settings: { foreground: '#f08a8f' } }
  ]
}

const langs: Record<string, () => Promise<unknown>> = {
  typescript: () => import('shiki/langs/typescript.mjs'), tsx: () => import('shiki/langs/tsx.mjs'),
  javascript: () => import('shiki/langs/javascript.mjs'), jsx: () => import('shiki/langs/jsx.mjs'),
  json: () => import('shiki/langs/json.mjs'), python: () => import('shiki/langs/python.mjs'),
  bash: () => import('shiki/langs/bash.mjs'), css: () => import('shiki/langs/css.mjs'),
  html: () => import('shiki/langs/html.mjs'), markdown: () => import('shiki/langs/markdown.mjs'),
  yaml: () => import('shiki/langs/yaml.mjs'), rust: () => import('shiki/langs/rust.mjs'),
  go: () => import('shiki/langs/go.mjs'), swift: () => import('shiki/langs/swift.mjs'),
  lua: () => import('shiki/langs/lua.mjs'), luau: () => import('shiki/langs/luau.mjs'),
  sql: () => import('shiki/langs/sql.mjs'), diff: () => import('shiki/langs/diff.mjs')
}
const alias: Record<string, string> = { ts: 'typescript', js: 'javascript', py: 'python', sh: 'bash', shell: 'bash', zsh: 'bash', md: 'markdown', yml: 'yaml', rs: 'rust' }

let core: Promise<HighlighterCore> | null = null
function highlighter(): Promise<HighlighterCore> {
  // The JavaScript regex engine avoids WebAssembly, so the CSP needs no eval exception.
  core ??= Promise.all([import('shiki/core'), import('shiki/engine/javascript')]).then(([s, e]) =>
    s.createHighlighterCore({ themes: [theme], langs: [], engine: e.createJavaScriptRegexEngine({ forgiving: true }) }))
  return core
}

const cache = new Map<string, ThemedToken[][]>()

export function useTokens(code: string, language: string): ThemedToken[][] | null {
  const lang = alias[language] ?? language
  const key = `${lang}\n${code}`
  const [, bump] = useState(0)
  const supported = lang in langs && code.length < 60_000
  useEffect(() => {
    if (!supported || cache.has(key)) return
    let live = true
    // Debounced so a streaming block is not tokenised on every delta.
    const timer = setTimeout(async () => {
      try {
        const h = await highlighter()
        await h.loadLanguage((await langs[lang]!()) as never)
        if (cache.size > 300) cache.clear()
        cache.set(key, h.codeToTokensBase(code, { lang: lang as never, theme: 'remake-dark' }))
        if (live) bump((n) => n + 1)
      } catch { /* leave the block unhighlighted */ }
    }, 60)
    return () => { live = false; clearTimeout(timer) }
  }, [key, supported, code, lang])
  return supported ? (cache.get(key) ?? null) : null
}
