import { basename } from 'node:path'
import type { PendingRequest, PermissionMode, Question, RequestReply } from '@shared/types'
import { AppError, isObject, type Json } from './util'

export const MODES: PermissionMode[] = ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions']
const MODE_NAMES: Record<string, string> = { default: 'Manual', acceptEdits: 'Accept edits', plan: 'Plan', auto: 'Auto', bypassPermissions: 'Bypass permissions' }
const WHERE: Record<string, string> = { session: 'For this session', localSettings: 'In this project', projectSettings: 'In this project, for everyone', userSettings: 'Everywhere' }

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

type Choice = { label: string; detail: string; title: string }

/** Short, but never vaguer than the rule: only a rule for exactly the command on the card is called "this command". */
function choice(suggestion: Json, command: string): Choice | null {
  const where = WHERE[suggestion.destination] ?? ''
  if (suggestion.type === 'addRules' && Array.isArray(suggestion.rules)) {
    if (suggestion.behavior !== 'allow') return null
    const rules = suggestion.rules.filter(isObject).map((rule) => ({ tool: text(rule.toolName), content: text(rule.ruleContent) }))
    if (!rules.length) return null
    const full = rules.map(({ tool, content }) => (content ? `${tool}(${content})` : tool)).join(', ')
    const isExact = !!command && rules.length === 1 && [rules[0]!.content, rules[0]!.content.replace(/\\([()\\])/g, '$1')].some((content) => content.trim() === command.trim())
    const prefix = rules.length === 1 && rules[0]!.tool === 'Bash' ? /^([^*]+?)(?::| )\*$/.exec(rules[0]!.content)?.[1] : undefined
    return { label: isExact ? 'Always allow this command' : prefix ? `Always allow any “${prefix}” command` : `Always allow ${full}`, detail: where, title: full }
  }
  if (suggestion.type === 'addDirectories' && Array.isArray(suggestion.directories)) {
    const folders: string[] = suggestion.directories.map(String)
    return { label: `Allow access to the ${folders.map((folder) => `“${basename(folder) || folder}”`).join(', ')} ${folders.length === 1 ? 'folder' : 'folders'}`, detail: where, title: folders.join('\n') }
  }
  if (suggestion.type === 'setMode') {
    return { label: `Switch to ${MODE_NAMES[suggestion.mode] ?? suggestion.mode}`, detail: [where, suggestion.mode === 'acceptEdits' ? 'file edits and commands like rm stop asking' : ''].filter(Boolean).join(' · '), title: '' }
  }
  return null
}

/** One `can_use_tool` request from the CLI, and how to answer it. */
export class Ask {
  readonly pending: PendingRequest
  readonly toolUseId: string
  private readonly input: Json
  private readonly always = new Map<string, Json>()

  constructor(requestId: string, request: Json) {
    this.input = isObject(request.input) ? request.input : {}
    this.toolUseId = text(request.tool_use_id)
    if (request.tool_name === 'AskUserQuestion' && Array.isArray(this.input.questions)) {
      const questions: Question[] = this.input.questions.filter(isObject).map((one) => ({
        question: text(one.question), header: text(one.header), multiSelect: one.multiSelect === true,
        options: Array.isArray(one.options) ? one.options.filter(isObject).map((option) => ({ label: text(option.label), description: text(option.description) })) : []
      }))
      this.pending = { kind: 'question', requestId, questions }
    } else if (request.tool_name === 'ExitPlanMode') {
      this.pending = { kind: 'plan', requestId, plan: text(this.input.plan), autoModeOffered: request.auto_mode_offered === true }
    } else {
      const suggestions = Array.isArray(request.permission_suggestions) && request.auto_mode_unchecked !== true ? request.permission_suggestions.filter(isObject) : []
      const choices: ({ id: string } & Choice)[] = []
      suggestions.forEach((suggestion, index) => {
        if (suggestion.type === 'addRules' && request.suppress_always_allow_rule === true) return
        const one = choice(suggestion, text(this.input.command))
        if (one) { this.always.set(`s${index}`, suggestion); choices.push({ id: `s${index}`, ...one }) }
      })
      this.pending = {
        kind: 'permission', requestId, toolName: text(request.tool_name), description: text(request.description) || text(request.title) || text(request.display_name), input: this.input,
        reason: text(request.decision_reason) || null, agentId: text(request.agent_id) || null, defaultToNo: request.default_to_no === true,
        always: choices
      }
    }
  }

  answer(reply: RequestReply): { response: Json; allowed: boolean; interrupts: boolean } {
    const allow = (extra: Json = {}): { response: Json; allowed: boolean; interrupts: boolean } => ({ response: { behavior: 'allow', updatedInput: this.input, ...extra }, allowed: true, interrupts: false })
    const deny = (message: string, interrupt = false): { response: Json; allowed: boolean; interrupts: boolean } => ({ response: { behavior: 'deny', message, ...(interrupt ? { interrupt: true } : {}) }, allowed: false, interrupts: interrupt })
    const wrong = (): never => { throw new AppError('invalid', 'That answer does not fit this request.') }
    if (reply.kind === 'deny') return deny(reply.message?.trim() || 'The user declined this.')
    if (this.pending.kind === 'question') {
      if (reply.kind !== 'answers') return wrong()
      const answers = Object.fromEntries(Object.entries(reply.answers).map(([question, answer]) => [question, Array.isArray(answer) ? answer.join(', ') : answer]))
      return allow({ updatedInput: { ...this.input, answers } })
    }
    if (this.pending.kind === 'plan') {
      if (reply.kind === 'approve-plan') return allow({ updatedPermissions: [{ type: 'setMode', mode: reply.mode, destination: 'session' }] })
      if (reply.kind === 'reject-plan') return deny(reply.feedback.trim() || 'The user rejected this plan. Ask what to change.', reply.interrupt)
      return wrong()
    }
    if (reply.kind !== 'allow') return wrong()
    if (reply.alwaysId === undefined) return allow()
    const suggestion = this.always.get(reply.alwaysId)
    return suggestion ? allow({ updatedPermissions: [suggestion] }) : wrong()
  }
}
