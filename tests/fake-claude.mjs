#!/usr/bin/env node
// Stands in for the claude CLI in tests: speaks stream-json, writes transcripts, and never touches a network or real login.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const args = process.argv.slice(2)
const home = process.env.HOME
const claude = join(home, '.claude')
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null)
appendFileSync(join(home, 'launches.jsonl'), JSON.stringify({ pid: process.pid, args, env: process.env }) + '\n')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

if (args[0] === 'setup-token') {
  process.stdout.write('\x1b[2JOpening browser to sign in\x1b[1C...\r\nhttps://claude.ai/oauth/authorize?code=true\r\n')
  await sleep(50)
  process.stdout.write('Paste\x1b[1Ccode\x1b[1Chere if prompted > ')
  createInterface({ input: process.stdin }).once('line', async (code) => {
    if (!code.includes('good-code')) { process.stdout.write('\r\nOAuth error: Invalid code\r\n'); return }
    const token = 'sk-ant-oat01-' + 'FAKE_token-0123456789'.repeat(4)
    process.stdout.write('\r\nYour OAuth token (valid for 1 year):\r\n\x1b[33m' + token.slice(0, 40))
    await sleep(60)
    process.stdout.write(token.slice(40) + '\x1b[0m\r\n\r\nStore this token securely.\r\n')
    setTimeout(() => process.exit(0), 50)
  })
} else {
  const resume = flag('--resume')
  const id = resume ?? flag('--session-id')
  const folder = join(claude, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'))
  const file = join(folder, `${id}.jsonl`)
  if (resume && !existsSync(file)) { console.error('No conversation found with session ID'); process.exit(1) }
  if (!args.includes('--no-session-persistence')) mkdirSync(folder, { recursive: true })
  mkdirSync(join(claude, 'sessions'), { recursive: true })
  const record = join(claude, 'sessions', `${process.pid}.json`)
  const procStart = execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(process.pid)], { env: { TZ: 'UTC', LC_ALL: 'C' } }).toString().trim()
  writeFileSync(record, JSON.stringify({ pid: process.pid, sessionId: id, procStart, status: 'idle' }))
  process.on('exit', () => rmSync(record, { force: true }))
  process.on('SIGHUP', () => process.exit(129))
  let parent = resume ? JSON.parse(readFileSync(file, 'utf8').trim().split('\n').at(-1)).uuid : null
  const save = (row) => { const uuid = row.uuid ?? randomUUID(); appendFileSync(file, JSON.stringify({ parentUuid: parent, cwd: process.cwd(), sessionId: id, timestamp: new Date().toISOString(), ...row, uuid }) + '\n'); parent = uuid; return uuid }

  if (!args.includes('-p')) {
    process.stdout.write('FAKE INTERACTIVE\r\n')
    createInterface({ input: process.stdin }).on('line', (line) => {
      if (line === 'exit') process.exit(7)
      save({ type: 'user', message: { role: 'user', content: line } })
      save({ type: 'assistant', message: { id: `msg_${randomUUID()}`, model: 'fake', role: 'assistant', content: [{ type: 'text', text: `cli: ${line}` }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } } })
      process.stdout.write(`echo ${line} ${process.stdout.columns}\r\n`)
    })
  } else {
    if (flag('--model') === 'refuse') { console.error('This session was started with another account and this run would send its history using yours. Use --allow-account-switch.'); process.exit(1) }
    let mode = flag('--permission-mode')
    const out = (message) => process.stdout.write(JSON.stringify({ session_id: id, uuid: randomUUID(), ...message }) + '\n')
    const waiting = new Map()
    let abort = null
    let queue = Promise.resolve()
    const inbox = []
    const lifecycle = (command_uuid, state) => out({ type: 'command_lifecycle', command_uuid, state })
    const ask = (request) => new Promise((resolve) => { const request_id = randomUUID(); waiting.set(request_id, resolve); out({ type: 'control_request', request_id, request: { subtype: 'can_use_tool', ...request } }) })
    const message = (content, stop, usage) => ({ id: `msg_${randomUUID()}`, model: 'fake', role: 'assistant', content, stop_reason: stop, usage: { input_tokens: 10, cache_read_input_tokens: 1000, output_tokens: 5, ...usage } })
    const say = async (text, stop = 'end_turn') => {
      const whole = message([{ type: 'text', text }], stop)
      const event = (inner) => out({ type: 'stream_event', event: inner, parent_tool_use_id: null })
      event({ type: 'message_start', message: { ...whole, content: [], usage: { input_tokens: 10, output_tokens: 1 } } })
      event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
      for (const part of text.match(/.{1,4}/gs)) event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: part } })
      const row = { type: 'assistant', message: whole, uuid: randomUUID(), timestamp: new Date().toISOString() }
      save(row)
      out({ ...row, message: { ...whole, stop_reason: null }, parent_tool_use_id: null })
      event({ type: 'content_block_stop', index: 0 })
      event({ type: 'message_delta', delta: { stop_reason: stop }, usage: whole.usage })
    }
    const tool = async (name, input, request = {}) => {
      const tool_use_id = `toolu_${randomUUID()}`
      const row = { type: 'assistant', message: message([{ type: 'tool_use', id: tool_use_id, name, input }], 'tool_use'), uuid: randomUUID(), timestamp: new Date().toISOString() }
      save(row); out({ ...row, parent_tool_use_id: null })
      const answer = await Promise.race([ask({ tool_name: name, input, tool_use_id, ...request }), new Promise((resolve) => { abort = () => resolve(null) })])
      const denied = answer?.behavior !== 'allow'
      const result = { type: 'user', uuid: randomUUID(), timestamp: new Date().toISOString(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id, content: denied ? answer?.message ?? 'interrupted' : `ran ${JSON.stringify(answer.updatedInput)} ${JSON.stringify(answer.updatedPermissions ?? null)}`, is_error: denied }] } }
      save({ ...result, ...(denied ? { toolDenialKind: 'permission-rule', ...(answer ? {} : { toolCallEnded: 'x' }) } : {}) })
      out({ ...result, parent_tool_use_id: null, tool_result_meta: [{ id: tool_use_id, ...(denied ? { non_execution_kind: 'permission-rule', ...(answer ? {} : { call_ended: 'x' }) } : {}) }] })
      const next = answer?.updatedPermissions?.find((one) => one.type === 'setMode')
      if (next) { mode = next.mode; out({ type: 'system', subtype: 'status', status: null, permissionMode: mode }) }
      return answer
    }
    const interrupted = () => { save({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } }); out({ type: 'result', subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_streaming', errors: ['x'] }) }
    const turn = async ({ uuid, message: { content } }) => {
      const text = typeof content === 'string' ? content : content.map((block) => block.text ?? `[${block.type}]`).join(' ')
      abort = null
      save({ type: 'user', uuid, message: { role: 'user', content }, permissionMode: mode })
      out({ type: 'system', subtype: 'init', permissionMode: mode, model: 'fake' })
      let answer = {}
      if (text === 'crash') { console.error(`boom ${process.env.CLAUDE_CODE_OAUTH_TOKEN ?? 'no-token'}`); process.exit(3) }
      if (text === 'limit') {
        out({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: Math.floor(Date.now() / 1000) + 3600, rateLimitType: 'five_hour' } })
        const row = { type: 'assistant', message: message([{ type: 'text', text: "You've hit your 5-hour limit" }], 'end_turn'), uuid: randomUUID(), timestamp: new Date().toISOString(), error: 'rate_limit' }
        save({ ...row, isApiErrorMessage: true }); out({ ...row, parent_tool_use_id: null })
        out({ type: 'result', subtype: 'success', is_error: true, result: "You've hit your 5-hour limit" }); return
      }
      if (text === 'fail') { out({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['it broke'] }); return }
      if (text === 'slow') { await say('Working', null); await new Promise((resolve) => { abort = resolve }); interrupted(); return }
      if (text === 'wait') await sleep(300)
      if (text === 'fold') {
        await sleep(400)
        for (const one of inbox.splice(0)) { lifecycle(one.uuid, 'started'); save({ type: 'attachment', attachment: { type: 'queued_command', prompt: one.message.content, source_uuid: one.uuid } }); lifecycle(one.uuid, 'completed') }
      }
      if (text === 'permission') answer = await tool('Bash', { command: 'ls' }, { description: 'List', decision_reason: 'needs approval', permission_suggestions: [{ type: 'addRules', behavior: 'allow', rules: [{ toolName: 'Bash', ruleContent: 'ls' }], destination: 'session' }] })
      if (text === 'subagent') answer = await tool('Bash', { command: 'ls' }, { agent_id: 'agent7', default_to_no: true, suppress_always_allow_rule: true, permission_suggestions: [{ type: 'addRules', behavior: 'allow', rules: [{ toolName: 'Bash' }], destination: 'session' }] })
      if (text === 'question') answer = await tool('AskUserQuestion', { questions: [{ question: 'Which?', header: 'H', multiSelect: true, options: [{ label: 'A', description: 'a' }, { label: 'B', description: 'b' }] }] }, { requires_user_interaction: true })
      if (text === 'plan') answer = await tool('ExitPlanMode', { plan: '# Plan' }, { auto_mode_offered: true })
      if (text === 'loop') await tool('CronCreate', { cron: '* * * * *' })
      if (text === 'mcp') { const rpc = async (method, params) => (await new Promise((resolve) => { const request_id = randomUUID(); waiting.set(request_id, resolve); out({ type: 'control_request', request_id, request: { subtype: 'mcp_message', server_name: 'app', message: { jsonrpc: '2.0', id: 7, method, params } } }) })).mcp_response
        const found = [await rpc('tools/list'), await rpc('tools/call', { name: 'SendUserFile', arguments: { files: [join(process.cwd(), 'here.txt')] } }), await rpc('tools/call', { name: 'SendUserFile', arguments: { files: ['/no/such/file'] } })]
        writeFileSync(join(home, 'mcp.json'), JSON.stringify(found)) }
      if (answer === null || answer?.interrupt) { interrupted(); return }
      await say(`You said: ${text}`)
      out({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { five_hour: { utilization: 0.25, resetsAt: 1800000000 }, seven_day: { utilization: 0.5, resetsAt: 1800500000 } } } })
      out({ type: 'result', subtype: 'success', is_error: false, terminal_reason: 'completed', result: 'ok', user_message_uuids: [uuid] })
    }
    const lines = createInterface({ input: process.stdin })
    lines.on('line', (line) => {
      const received = JSON.parse(line)
      if (received.type === 'user') {
        inbox.push(received); lifecycle(received.uuid, 'queued')
        queue = queue.then(async () => { const at = inbox.indexOf(received); if (at < 0) return; inbox.splice(at, 1); lifecycle(received.uuid, 'started'); await turn(received); lifecycle(received.uuid, 'completed') })
        return
      }
      if (received.type === 'control_response') { const { request_id, response } = received.response; waiting.get(request_id)?.(response); waiting.delete(request_id); return }
      const { request_id, request } = received
      const reply = (response) => out({ type: 'control_response', response: { subtype: 'success', request_id, response } })
      const refuse = (error, error_code) => out({ type: 'control_response', response: { subtype: 'error', request_id, error, error_code } })
      if (request.subtype === 'initialize') reply({ account: { subscriptionType: 'Claude Max' }, models: [{ value: 'fake', displayName: 'Fake', description: 'd', supportedEffortLevels: ['low', 'high', 'future'] }], commands: [{ name: 'compact', description: 'c', argumentHint: '' }] })
      else if (request.subtype === 'interrupt') { if (request.cancel_queued) for (const one of inbox.splice(0)) lifecycle(one.uuid, 'cancelled'); reply({ still_queued: [] }); for (const key of waiting.keys()) out({ type: 'control_cancel_request', request_id: key }); waiting.clear(); abort?.() }
      else if (request.subtype === 'set_model') { if (request.model === 'nope') refuse("Model 'nope' not found", 'not_found'); else reply({ model: request.model }) }
      else if (request.subtype === 'set_permission_mode') { mode = request.mode; reply({ mode }) }
      else if (request.subtype === 'get_context_usage') reply({ model: 'fake', totalTokens: 5, maxTokens: 100, autoCompactThreshold: 90, isAutoCompactEnabled: true, categories: [{ id: 'free', name: 'Free', tokens: 95, kind: 'free' }] })
      else if (request.subtype === 'get_usage') reply({ rate_limits: { five_hour: { utilization: 31, utilization_precise: 30.5, resets_at: '2027-01-01T00:00:00Z' }, seven_day: null } })
      else refuse('unknown', 'unsupported_request')
    })
    lines.on('close', () => queue.then(() => process.exit(0)))
  }
}
