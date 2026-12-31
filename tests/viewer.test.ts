import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { Runner } from '../src/main/runner'
import { openFile, servedFile } from '../src/main/viewer'

const folder = realpathSync(mkdtempSync(join(tmpdir(), 'viewer-')))
afterAll(() => rmSync(folder, { recursive: true, force: true }))
const file = (name: string, text: string): string => { writeFileSync(join(folder, name), text); return name }

describe('files in the side pane', () => {
  it('reads text, and serves a PDF only by its token', async () => {
    expect(await openFile(`${file('a.py', 'print(1)')}:3`, folder)).toMatchObject({ kind: 'text', text: 'print(1)', url: null })
    const pdf = await openFile(file('r.pdf', '%PDF-1.4'), folder)
    const path = new URL(pdf.url!).pathname
    expect(await servedFile(path)).toBe(join(folder, 'r.pdf'))
    expect(await servedFile(path.replace('r.pdf', 'a.py'))).toBeNull()
    expect(await servedFile('/nope/r.pdf')).toBeNull()
  })
  it('lets a page load assets beside it but nothing above its folder', async () => {
    file('s.css', 'a{}')
    const page = new URL((await openFile(file('p.html', '<p>'), folder)).url!).pathname
    expect(await servedFile(page.replace('p.html', 's.css'))).toBe(join(folder, 's.css'))
    expect(await servedFile(page.replace('p.html', '..%2F..%2Fetc%2Fx.js'))).toBeNull()
  })
})

describe('the Run button', () => {
  it('reports what a command prints and how it ended', async () => {
    const done = await new Promise<[string, number]>((resolve) => new Runner((_, output, code) => { if (code !== null) resolve([output, code]) }).start('1', 'echo hi; exit 3', folder, { PATH: '/usr/bin:/bin' }))
    expect(done).toEqual(['hi\n', 3])
  })
})
