import { slots } from '@shared/schedule'
// Invented data for developing the renderer without the main process.
import type { Account, DiffLine, ModelInfo, PendingRequest, SessionSummary, TranscriptItem } from '@shared/types'

const now = Date.now()
const min = 60_000
export const ROOT = '/Users/sam/Projects'
type Tool = Extract<TranscriptItem, { type: 'tool' }>
let seq = 0
const base = (parentAgentId: string | null = null) => ({ id: `i${++seq}`, at: now - 5 * min, parentAgentId })
export const user = (text: string): TranscriptItem => ({ ...base(), type: 'user', text, attachments: [] })
export const say = (text: string, parent: string | null = null): TranscriptItem => ({ ...base(parent), type: 'text', text, streaming: false, model: 'sonnet' })
export const think = (text: string): TranscriptItem => ({ ...base(), type: 'thinking', text, streaming: false, durationMs: 4200 })
export const end = (durationMs: number, chatTokens: number, agentTokens = 0, interrupted = false): TranscriptItem => ({ ...base(), type: 'turn-end', durationMs, chatTokens, agentTokens, chatCost: chatTokens * 0.00001, agentCost: agentTokens * 0.00001, interrupted })
export const tool = (name: string, input: Record<string, unknown>, extra: Partial<Tool> = {}): Tool => {
  const b = base(extra.parentAgentId ?? null)
  return { ...b, type: 'tool', toolUseId: `u${b.id}`, name, input, state: 'done', startedAt: now - 8000, endedAt: now - 5000, output: null, outputTruncated: false, images: [], diff: null, agent: null, ...extra }
}
const add = (n: number, text: string): DiffLine => ({ kind: 'add', oldNo: null, newNo: n, text })
const del = (n: number, text: string): DiffLine => ({ kind: 'del', oldNo: n, newNo: null, text })
const ctx = (n: number, text: string): DiffLine => ({ kind: 'context', oldNo: n, newNo: n, text })

const picture = btoa('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="#e06a3f"/><rect x="170" y="40" width="300" height="320" rx="30" fill="#24272e"/><rect x="195" y="65" width="250" height="90" rx="10" fill="#15171b"/><g fill="#f0e6d8"><circle cx="230" cy="200" r="24"/><circle cx="290" cy="200" r="24"/><circle cx="350" cy="200" r="24"/><circle cx="410" cy="200" r="24"/><circle cx="230" cy="265" r="24"/><circle cx="290" cy="265" r="24"/><circle cx="350" cy="265" r="24"/><circle cx="410" cy="265" r="24"/></g></svg>')
export const PICTURE = `data:image/svg+xml;base64,${picture}`
const shot = { name: 'preview.svg', path: `${ROOT}/demo/preview.svg`, mediaType: 'image/svg+xml', dataBase64: picture }

export const accounts: Account[] = [
  { id: 'personal', label: 'Personal', kind: 'login', plan: 'Pro', ready: true, usage: { fiveHour: { utilization: 0.42, resetsAt: now + 132 * min }, sevenDay: { utilization: 0.78, resetsAt: now + 3 * 1440 * min }, asOf: now - 2 * min } },
  { id: 'work', label: 'Work', kind: 'token', plan: 'Max', ready: true, usage: { fiveHour: { utilization: 0.93, resetsAt: now + 41 * min }, sevenDay: { utilization: 0.31, resetsAt: now + 5 * 1440 * min }, asOf: now - 190 * min } },
  { id: 'side', label: 'Side project', kind: 'token', ready: false, usage: null }
]
export const models: ModelInfo[] = [
  { value: 'opus', displayName: 'Opus 5.6', description: 'For the hardest problems', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
  { value: 'sonnet', displayName: 'Sonnet 5.6', description: 'Everyday work', efforts: ['low', 'medium', 'high'] },
  { value: 'haiku', displayName: 'Haiku 5.5', description: 'Fast and light', efforts: [] }
]

export interface MockSession {
  summary: SessionSummary
  items: TranscriptItem[]
  older?: TranscriptItem[]
  pending?: PendingRequest[]
  contextTokens?: number
  fail?: 'failed' | 'open-elsewhere' | 'cli-missing'
  mode?: 'ui' | 'cli'
}

function session(id: string, title: string, folder: string, age: number, items: TranscriptItem[], extra: Partial<SessionSummary> & Omit<Partial<MockSession>, 'summary' | 'items'> = {}): MockSession {
  const { older, pending, contextTokens, fail, mode, ...summary } = extra
  return { summary: { id, title, cwd: `${ROOT}/${folder}`, updatedAt: now - age * min, status: 'idle', unread: false, pinned: false, archived: false, accountId: 'personal', scheduledTask: null, run: null, projectThread: false, parentId: null, tags: [], later: [], limit: null, externallyOpen: false, remoteUrl: null, ...summary }, items, older, pending, contextTokens, fail, mode }
}

const markdown = [
  user('a reply with a heading, list and code block'),
  say('## Sample Reply\n\nHere’s a short example with all three elements:\n\n- **Heading:** the title above\n- **List:** these bullet points\n- **Code block:** the snippet below\n\n```python\ndef greet(name: str) -> str:\n    return f"Hello, {name}!"\n\nprint(greet("world"))\n```'),
  end(3100, 1200)
]

const demoPath = '/private/tmp/scratch/demo.txt'
export const toolDemo = (): TranscriptItem[] => [
  user('show something so i can click a grey row like "Loaded tools, opened..." to open it, ideally showing Bash and Edit'),
  tool('Write', { file_path: demoPath }, { diff: { path: demoPath, added: 2, removed: 0, lines: [add(1, 'Hello from the demo.'), add(2, 'Status: before edit')] } }),
  tool('Edit', { file_path: demoPath }, { diff: { path: demoPath, added: 1, removed: 1, lines: [ctx(1, 'Hello from the demo.'), del(2, 'Status: before edit'), add(2, 'Status: after edit')] } }),
  tool('Bash', { command: `cat ${demoPath} && date`, description: 'Showed the demo file and current time' }, { output: 'Hello from the demo.\nStatus: after edit\nMon Dec 28 19:20:32 PST 2026' }),
  tool('ToolSearch', { query: 'select:WebSearch' }, { output: 'WebSearch' }),
  say('I ran the tool calls, so you should now have a grey row above this message to click. It may read a bit differently from “Loaded tools, opened…”, for example mentioning created, edited or ran.\n\nOpening it should show:\n\n- **Loaded tools:** one tool, WebSearch (loaded only, not used).\n- **Write:** created a small `demo.txt` in the scratchpad, outside your project.\n- **Edit:** changed `Status: before edit` to `Status: after edit`. Click this one to see the diff.\n- **Bash:** printed the file and the date. Click it to see the command and its output.\n\nIf the calls show up as several rows instead of one, click each to expand it.'),
  end(14200, 3400)
]

const agentTool = tool('Task', { description: 'Audit the input handling', prompt: 'Strictly read-only. Look through the key handling and report anything that drops input.' }, {
  state: 'running', startedAt: now - 46_000, endedAt: null,
  agent: { agentId: 'ag1', type: 'general-purpose', description: 'Audit the input handling', tokens: 18_900, cost: 0.02, toolUses: 3, lastTool: 'Grep', model: 'claude-haiku-5-5', durationMs: null }
})
const nestedAgent = tool('Task', { description: 'Check the tests' }, {
  parentAgentId: 'ag1', agent: { agentId: 'ag2', type: 'Explore', description: 'Check the tests', tokens: 4_100, cost: 0.01, toolUses: 2, lastTool: null, model: 'claude-haiku-5-5', durationMs: 64_100 }, output: 'The key handling has no tests yet.'
})

const rich: TranscriptItem[] = [
  user('Add keyboard support to the calculator and show me how it looks.'),
  think('The user wants key handling. I should read the current component first.\n\nThen add a keydown listener, map the keys, and check focus behaviour with a screenshot.'),
  tool('Read', { file_path: `${ROOT}/demo/src/Keypad.tsx` }, { output: 'export function Keypad() { … }' }),
  tool('Grep', { pattern: 'onClick' }, { output: 'src/Keypad.tsx:14\nsrc/Keypad.tsx:22' }),
  tool('Bash', { command: 'npm test -- keypad', description: 'Ran the keypad tests' }, { state: 'error', output: 'FAIL  keypad.test.ts\n  expected "8" to equal "88"' }),
  tool('WebFetch', { url: 'https://example.com/keys' }, { state: 'denied' }),
  tool('Edit', { file_path: `${ROOT}/demo/src/Keypad.tsx` }, { diff: { path: `${ROOT}/demo/src/Keypad.tsx`, added: 3, removed: 1, lines: [ctx(12, 'export function Keypad({ press }: Props) {'), del(13, '  const keys = ["7", "8", "9"]'), add(13, '  const keys = ["7", "8", "9", "="]'), add(14, '  useKeys(press)'), add(15, '  // Enter behaves like ='), ctx(16, '  return (')] } }),
  tool('mcp__browser__screenshot', { width: 390 }, { output: 'Captured 640 × 400', images: [{ ...shot, path: null, dataBase64: undefined, ref: 'x/0' }] }),
  say(`Keyboard input works now. Here is the result:\n\n![Calculator preview](${ROOT}/demo/preview.svg)\n\n| Key | Action |\n| --- | --- |\n| \`0-9\` | Type a digit |\n| \`Enter\` | Evaluate |\n\nSee the [key reference](https://example.com/keys) for the names. <img src=x onerror=alert(1)>`),
  { id: 'todo1', at: now, parentAgentId: null, type: 'todos', todos: [{ text: 'Read the keypad', activeText: 'Reading the keypad', state: 'completed' }, { text: 'Add key handling', activeText: 'Adding key handling', state: 'completed' }] },
  { id: 'n1', at: now, parentAgentId: null, type: 'notice', tone: 'info', text: 'Background command finished: Run the keypad tests' },
  { id: 'n1b', at: now, parentAgentId: null, type: 'notice', tone: 'info', text: 'Background command finished: Type-check the project' },
  { id: 'n1c', at: now, parentAgentId: null, type: 'notice', tone: 'info', text: 'Local command output: ' + 'a-very-long-unbroken-path/'.repeat(30) },
  { id: 'n2', at: now, parentAgentId: null, type: 'notice', tone: 'warning', text: 'The 5-hour limit is close.' },
  { id: 'n3', at: now, parentAgentId: null, type: 'notice', tone: 'error', text: 'The API returned an overloaded error. Retrying.' },
  { id: 'c1', at: now, parentAgentId: null, type: 'compaction', trigger: 'auto', preTokens: 342_000, postTokens: 24_000 },
  tool('mcp__app__SendUserFile', { files: [`${ROOT}/demo/preview.svg`, `${ROOT}/demo/report.pdf`, `${ROOT}/demo/gone.csv`], caption: 'The new keypad, and the test report' }),
  end(64_000, 3400, 18_900),
  user('now a running subagent'),
  agentTool,
  tool('Grep', { pattern: 'keydown' }, { parentAgentId: 'ag1', output: '3 matches' }),
  tool('Read', { file_path: `${ROOT}/demo/src/useKeys.ts` }, { parentAgentId: 'ag1' }),
  nestedAgent,
  tool('Read', { file_path: `${ROOT}/demo/tests/keys.test.ts` }, { parentAgentId: 'ag2' }),
  say('A subagent is running in the background now. It only reads files, and I’ll tell you when it finishes.')
]

const checklist: TranscriptItem[] = [
  user('now  the task checklist'),
  say('Here’s a demo checklist that ticks off as I run a few read-only steps.'),
  { id: 'todo2', at: now, parentAgentId: null, type: 'todos', todos: [{ text: 'List the project folder', activeText: 'Listing the project folder', state: 'in_progress' }, { text: 'Count the files', activeText: 'Counting files', state: 'pending' }, { text: 'Check the folder size', activeText: 'Checking the size', state: 'pending' }, { text: 'Check today’s date', activeText: 'Checking the date', state: 'pending' }] },
  tool('Bash', { command: 'sleep 4; ls .', description: 'Listing the project folder slowly' }, { state: 'running', startedAt: Date.now() - 7000, endedAt: null })
]

function long(prefix: string, turns: number): TranscriptItem[] {
  return Array.from({ length: turns }, (_, i) => [
    user(`${prefix} question ${i + 1}: what does step ${i + 1} do?`),
    tool('Read', { file_path: `${ROOT}/pipeline/step${i + 1}.ts` }),
    say(`Step ${i + 1} reads its input, checks it, and writes the result.\n\n- It takes \`batch-${i + 1}\`\n- It returns a summary`),
    end(1200 + i, 300 + i)
  ]).flat()
}

export const sessions: MockSession[] = [
  session('tools', 'Clickable "Loaded tools" row', 'chatstatus', 3, toolDemo(), { contextTokens: 61_000 }),
  session('md', 'Markdown formatting test reply', 'chatstatus', 4, markdown),
  session('waiting', 'waiting', 'chatstatus', 1, [user('a multiple-choice question')], {
    status: 'waiting', pending: [{ kind: 'question', requestId: 'q1', questions: [
      { question: 'You wrote "a multiple-choice question". What would you like me to do with that?', header: 'Intent', multiSelect: false, options: [
        { label: 'Quiz me', description: 'I ask you a multiple-choice question on a topic you pick.' }, { label: 'Write one for me', description: 'I draft a multiple-choice question for you to use, such as in a test or survey.' },
        { label: 'Answer one', description: 'You paste a question and its choices, and I answer it.' }, { label: 'Just testing the picker', description: 'You wanted to see how this question box looks.' }] },
      { question: 'Which topics should it cover?', header: 'Topics', multiSelect: true, options: [{ label: 'Science', description: '' }, { label: 'History', description: '' }, { label: 'Games', description: '' }] }
    ] }]
  }),
  session('plan', 'Example plan awaiting approval', 'chatstatus', 2, [
    user('do something so i can see an example of a plan waiting for approval'),
    tool('Write', { file_path: '/private/tmp/scratch/plan.md' }, { diff: { path: '/private/tmp/scratch/plan.md', added: 14, removed: 0, lines: [add(1, '# Demo plan')] } }),
    tool('ExitPlanMode', { plan: '# Demo plan: add a "hello" note (example only)' }, { state: 'running', endedAt: null })
  ], { status: 'waiting', pending: [{ kind: 'plan', requestId: 'p1', autoModeOffered: true, plan: '# Demo plan: add a "hello" note (example only)\n\n## Context\n\nYou asked to see what a plan waiting for approval looks like. This is a harmless example.\n\n## Steps\n\n1. Create `hello.txt` in the project.\n2. Put one line in it: `Hello from an approved plan.`\n\n## Verification\n\nRead `hello.txt` and check that it holds that line.' }] }),
  session('permission', 'Permission request', 'chatstatus', 6, [user('a permission request'), tool('Bash', { command: 'git push origin main' }, { state: 'pending', endedAt: null })], {
    status: 'waiting', pending: [{ kind: 'permission', requestId: 'r1', toolName: 'Bash', description: 'Push the current branch to the remote.', input: { command: 'git push origin main' }, reason: 'This command is not on your allow list.', agentId: null, defaultToNo: false, always: [{ id: 's0', label: 'Always allow this command', detail: 'In this project', title: 'Bash(git push origin main)' }, { id: 's1', label: 'Always allow any “git push” command', detail: 'In this project', title: 'Bash(git push:*)' }, { id: 's2', label: 'Allow access to the “claude” folder', detail: 'For this session', title: '/Users/me/Documents/claude' }] }]
  }),
  session('working', 'Mid-reply screenshot with spinner', 'chatstatus', 1, [
    user('do something so i can get a screenshot of you mid-reply, with the spinner and stop button'),
    say('I’ll hold a harmless 90-second wait, so the spinner and stop button stay up. Take your screenshot now.'),
    tool('Bash', { command: 'sleep 90', description: 'Waiting 90 seconds so you can take a screenshot' }, { state: 'running', startedAt: Date.now() - 8000, endedAt: null })
  ], { status: 'running' }),
  session('checklist', 'Task checklist demo', 'chatstatus', 9, checklist, { status: 'running' }),
  session('rich', 'Keyboard support for the calculator', 'calculator', 12, rich, { status: 'running', contextTokens: 352_000 }),
  session('unread', 'unread', 'calculator', 30, markdown, { unread: true }),
  session('long', 'Long history (3,000 items)', 'pipeline', 60, long('Recent', 750), { older: long('Older', 100) }),
  session('empty', 'Empty session', 'pipeline', 80, []),
  session('elsewhere', 'Open in the terminal', 'pipeline', 100, markdown, { externallyOpen: true }),
  session('broken', 'Transcript that fails to load', 'pipeline', 140, [], { fail: 'failed', status: 'error' }),
  session('cli', 'Terminal view demo', 'pipeline', 160, markdown, { mode: 'cli' }),
  session('pin1', 'Release checklist', 'website', 200, markdown, { pinned: true }),
  session('pin2', 'Landing page copy (paused)', 'website', 300, markdown, { pinned: true, accountId: 'work' }),
  session('a1', 'Realistic racing game planning discussion', 'games', 400, markdown),
  session('a2', 'Addictive game design patterns', 'games', 500, markdown),
  ...slots('17 8-20/2 * * *', now - 6 * 86_400_000, now).reverse().filter((_, i) => i % 9 !== 7 && i % 9 !== 8).map((at, i) => session(`sched${i}`, 'Check build status', 'website', (now - at) / 60_000 - 5, markdown, {
    scheduledTask: 'check-build-status', unread: i % 3 === 0, run: { at: at + 5.9 * 60_000, error: i === 2 ? 'You\'ve hit your 5-hour limit · resets 6:20pm (America/Los_Angeles)' : null }
  })),
  session('thread', '<wake reason="mention" current-time', 'games', 20, markdown, { projectThread: true }),
  session('swarm', 'Ran 16 subagents', 'games', 25, [user('can you spawn 16 subagents with minimal token usage to test clawd'), say('One limit first: Busy Clawd shows at most five mini Clawds, so 16 won\'t all be drawn. I\'ll spawn all 16, each to reply "ok".'),
    ...Array.from({ length: 16 }, (_, i) => [
      tool('Agent', { description: `Mini Clawd ${i + 1}`, prompt: 'Visual test, no review. Run `sleep 60` once, then reply only: ok' }, { id: `mc${i}`, output: 'ok', agent: { agentId: `mca${i}`, type: 'general-purpose', description: `Mini Clawd ${i + 1}`, tokens: 16_246, cost: 0.01, toolUses: 1, lastTool: 'Bash', model: 'claude-haiku-5-5', durationMs: 64_105 } }),
      tool('Bash', { command: 'sleep 60', description: 'Pause for 60 seconds' }, { parentAgentId: `mca${i}` })
    ]).flat(), say('I spawned all 16 subagents, each set to wait 60 seconds and reply "ok".'), end(17_000, 12_500)]),
  session('arch', 'Old spike', 'games', 9000, markdown, { archived: true })
]
