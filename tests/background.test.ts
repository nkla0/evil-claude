import { describe, expect, it } from 'vitest'
import { backgroundLine, readUser } from '../src/main/transcript/content'

describe('background command notices', () => {
  it('shows the description, not the script', () => {
    expect(backgroundLine({ description: 'Build the app', command: 'cd x && y' }, 'completed', 'Background command "cd x" completed (exit code 0)')).toBe('Background command finished: Build the app')
    expect(backgroundLine({ command: `python3 - <<'E'\n${'x'.repeat(500)}` }, 'completed', '')).toBe("Background command finished: python3 - <<'E'")
    expect(backgroundLine({ command: 'y'.repeat(500) }, 'completed', '').length).toBeLessThan(115)
    expect(backgroundLine({ description: 'Test' }, 'failed', 'x failed (exit code 2)')).toBe('Background command failed (exit code 2): Test')
    expect(backgroundLine({}, 'killed', '')).toBe('Background command stopped')
  })
  it('undoes the escaping once', () => {
    const what = readUser('<task-notification>\n<task-id>a</task-id>\n<status>completed</status>\n<summary>a &amp;&amp; b &lt;c&gt; &amp;lt;</summary>\n</task-notification>', { meta: false, summary: false, notRun: false, origin: null })
    expect(what).toMatchObject({ kind: 'task', summary: 'a && b <c> &lt;' })
  })
})
