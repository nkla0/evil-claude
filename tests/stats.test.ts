import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { StatsPage } from '../src/main/stats'

const make = (script: string | null) => {
  const home = mkdtempSync(join(tmpdir(), 'stats-')), tracker = join(home, 'tracker')
  mkdirSync(tracker)
  if (script) { writeFileSync(join(tracker, 'stats.py'), script); writeFileSync(join(tracker, 'template.html'), '<html><head></head><body>x</body></html>') }
  return { tracker, page: new StatsPage(tracker, join(home, 'data'), home) }
}
const good = `import os, sys
here = os.path.dirname(os.path.abspath(__file__))
if len(sys.argv) < 2 and FAIL: raise ValueError("bad zip")
open(os.path.join(here, "dashboard.html"), "w").write(open(os.path.join(here, "template.html")).read())`

it('makes the page without writing to the tracker, and skips a bad export', async () => {
  for (const fail of ['False', 'True']) {
    const { tracker, page } = make(good.replace('FAIL', fail))
    expect(await page.updatedAt()).toBeNull()
    expect(await page.refresh()).toBe(await page.updatedAt())
    expect(await page.html()).toContain('--bg:#191919')
    expect(readdirSync(tracker).sort()).toEqual(['stats.py', 'template.html'])
  }
})
it('says what is wrong', async () => {
  await expect(make(null).page.refresh()).rejects.toThrow('could not be read')
  await expect(make('raise ValueError("no luck")').page.refresh()).rejects.toThrow('ValueError: no luck')
})
