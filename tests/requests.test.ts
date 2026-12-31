import { expect, it } from 'vitest'
import { Ask } from '../src/main/requests'

const choices = (command: string, ...permission_suggestions: object[]) => {
  const { pending } = new Ask('r', { tool_name: 'Bash', input: { command }, permission_suggestions })
  return pending.kind === 'permission' ? pending.always.map(({ label, detail }) => [label, detail]) : []
}
const rule = (...contents: string[]) => ({ type: 'addRules', behavior: 'allow', destination: 'localSettings', rules: contents.map((ruleContent) => ({ toolName: 'Bash', ruleContent })) })

it('shortens a rule for exactly this command and still spells out a broader one', () => {
  const command = "if [ -e a.md ]; then echo (yes); else printf '# A\\n' > a.md; fi"
  expect(choices(command, rule(command))).toEqual([['Always allow this command', 'In this project']])
  expect(choices(command, rule(command.replace(/[()\\]/g, '\\$&')))).toEqual([['Always allow this command', 'In this project']])
  expect(choices('git push origin main', rule('git push:*'))).toEqual([['Always allow any “git push” command', 'In this project']])
  expect(choices('ls && rm x', rule('ls', 'rm x'))).toEqual([['Always allow Bash(ls), Bash(rm x)', 'In this project']])
  expect(choices('ls', { ...rule(), rules: [{ toolName: 'Bash' }] })).toEqual([['Always allow Bash', 'In this project']])
})
it('names a folder by its last part', () => {
  expect(choices('ls', { type: 'addDirectories', directories: ['/Users/me/Documents/claude'], destination: 'session' })).toEqual([['Allow access to the “claude” folder', 'For this session']])
})
