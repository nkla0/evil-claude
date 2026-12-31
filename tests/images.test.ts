import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readImage } from '../src/main/files'

describe('readImage', () => {
  const folder = mkdtempSync(join(tmpdir(), 'images-'))
  const file = (name: string, text: string): string => { writeFileSync(join(folder, name), text); return name }

  it('reads an SVG, with or without a prolog', async () => {
    expect(await readImage(file('a.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>'), folder)).toMatch(/^data:image\/svg\+xml;base64,/)
    expect(await readImage(file('b.svg', '<?xml version="1.0"?>\n<!-- made by hand -->\n<svg />'), folder)).toMatch(/^data:image\/svg/)
  })
  it('refuses anything that is not an image', async () => {
    await expect(readImage(file('c.svg', 'SECRET=1'), folder)).rejects.toThrow('not an SVG')
    await expect(readImage(file('d.svg', '<html><svg/></html>'), folder)).rejects.toThrow('not an SVG')
    await expect(readImage(file('e.txt', '<svg/>'), folder)).rejects.toThrow('can be shown')
  })
})
