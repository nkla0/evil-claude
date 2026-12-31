// node-pty's macOS prebuild is published without the execute bit on spawn-helper, which makes every spawn fail.
import { chmodSync, existsSync, globSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'node_modules', 'node-pty')
for (const helper of existsSync(root) ? globSync('{prebuilds/darwin-*,build/Release}/spawn-helper', { cwd: root }) : []) chmodSync(join(root, helper), 0o755)
