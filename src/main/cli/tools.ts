import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { isObject, type Json } from '../util'

/** Claude's own SendUserFile is only offered inside Anthropic's apps, so this app brings one, served over the same pipe as everything else. */
const SEND_FILE = {
  name: 'SendUserFile',
  description: 'Show finished files to the user in the chat: images appear inline, other files as cards they can open. Use it when the user will want to see a file you made or found.',
  inputSchema: { type: 'object', properties: { files: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'Absolute paths' }, caption: { type: 'string', description: 'One short line' } }, required: ['files'] },
  annotations: { readOnlyHint: true },
  _meta: { 'anthropic/alwaysLoad': true }
}
const text = (description: string): Json => ({ type: 'string', description })
const chatTool = (name: string, description: string, properties: Json, required: string[]): Json => ({ name, description, inputSchema: { type: 'object', properties, required }, _meta: { 'anthropic/alwaysLoad': true } })
/** Subagents answer only to the chat that runs them. These make chats of their own, which the user can open and talk in. */
const CHAT_TOOLS = [
  chatTool('start_chat', 'Start a separate chat that does a task, which the user can open and talk to. Use it when the user asks for an agent, worker or chat they can talk to; the Agent tool\'s subagents cannot be talked to. It appears in the sidebar under this chat and runs on its own.',
    { title: text('A few words naming it'), prompt: text('The whole task. It sees nothing of this conversation.'), folder: text('Absolute path to work in; this chat\'s folder if left out'), model: text('Model to use; this chat\'s if left out') }, ['title', 'prompt']),
  chatTool('message_chat', 'Send a message to a chat started by this one, or to the chat that started this one. Replies are not returned here: the other chat answers with its own message_chat.', { id: text('The chat id'), message: text('What to tell it') }, ['id', 'message']),
  { ...chatTool('read_chat', 'See whether a chat started by this one (or the one that started this one) is still working, and its latest reply.', { id: text('The chat id') }, ['id']), annotations: { readOnlyHint: true } }
]
/** Starting and messaging chats is left to the permission mode, so the user is asked wherever they would be for anything else. */
export const toolArgs = (files: boolean): string[] => ['--mcp-config', '{"mcpServers":{"app":{"type":"sdk","name":"app"}}}', '--allowedTools', [...(files ? ['mcp__app__SendUserFile'] : []), 'mcp__app__read_chat'].join(',')]
export interface AppTools {
  files: boolean
  /** Runs a chat tool, giving back what to tell Claude. */
  chat(name: string, input: Json): Promise<string>
}

export const resolvePath = (path: string, cwd: string): string => path.startsWith('~/') ? join(homedir(), path.slice(2)) : isAbsolute(path) ? path : resolve(cwd, path)

async function sendFile(input: unknown, cwd: string): Promise<Json> {
  const files = isObject(input) && Array.isArray(input.files) ? input.files.filter((one) => typeof one === 'string') : []
  const missing: string[] = []
  for (const file of files) if (!(await stat(resolvePath(file, cwd)).then((info) => info.isFile(), () => false))) missing.push(file)
  const text = !files.length ? 'No files were given.' : missing.length ? `Not shown, because there is no such file: ${missing.join(', ')}` : `${files.length} ${files.length === 1 ? 'file' : 'files'} shown to the user.`
  return { content: [{ type: 'text', text }], ...(missing.length || !files.length ? { isError: true } : {}) }
}

/** Answers one JSON-RPC message from the CLI to the `app` tool server. */
export async function answerTool(message: Json, cwd: string, tools: AppTools): Promise<Json> {
  const reply = (body: Json): Json => ({ jsonrpc: '2.0', id: message.id ?? 0, ...body })
  const offered = [...(tools.files ? [SEND_FILE] : []), ...CHAT_TOOLS]
  switch (message.method) {
    case 'initialize': return reply({ result: { protocolVersion: message.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'app', version: '1' } } })
    case 'tools/list': return reply({ result: { tools: offered } })
    case 'tools/call': {
      const name = String(message.params?.name)
      if (!offered.some((one) => one.name === name)) return reply({ error: { code: -32602, message: 'Unknown tool' } })
      if (name === SEND_FILE.name) return reply({ result: await sendFile(message.params?.arguments, cwd) })
      const input = isObject(message.params?.arguments) ? message.params.arguments : {}
      return reply({ result: await tools.chat(name, input).then((said) => ({ content: [{ type: 'text', text: said }] }), (error: Error) => ({ content: [{ type: 'text', text: error.message }], isError: true })) })
    }
    default: return reply(message.id === undefined || message.method === 'ping' ? { result: {} } : { error: { code: -32601, message: 'Not supported' } })
  }
}
