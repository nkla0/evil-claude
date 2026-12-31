// Usage: node scripts/package.mjs [output folder]. Builds "Evil Claude.app" from out/ and signs it for this Mac only.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { packager } from '@electron/packager'

const root = join(import.meta.dirname, '..')
// --release makes a copy to hand to others: without Apple's alert tones, and without this Mac's certificate.
const release = process.argv.includes('--release')
const out = process.argv.slice(2).find((one) => !one.startsWith('--')) ?? join(root, 'dist')
execFileSync('/usr/bin/xcrun', ['swiftc', '-parse-as-library', '-O', '-swift-version', '5', join(root, 'native/dictate.swift'), '-o', join(root, 'build/dictate')], { stdio: 'inherit' })
const keep = ['', '/package.json', '/out', '/node_modules', '/node_modules/node-pty'] // everything else is already bundled into out/
const [folder] = await packager({
  dir: root, out, overwrite: true, platform: 'darwin', arch: 'arm64',
  name: 'Evil Claude', appBundleId: 'local.evil-claude', appCategoryType: 'public.app-category.developer-tools',
  icon: join(root, 'build/icon.icns'), prune: false, asar: { unpack: '**/node-pty/**' }, darwinDarkModeSupport: true, extraResource: [join(root, 'build/dictate')],
  extendInfo: { NSMicrophoneUsageDescription: 'Evil Claude listens while you dictate a message. Speech is turned into text on this Mac.' },
  ignore: (path) => !(keep.includes(path) || path.startsWith('/out/') || (path.startsWith('/node_modules/node-pty/') && !/\/(prebuilds\/(?!darwin-arm64)[^/]+|deps|third_party|src|build)(\/|$)/.test(path)))
})
const app = join(folder, 'Evil Claude.app')
// A notification can only play a sound from inside the app, and only in some formats.
const tones = readFileSync(join(root, 'src/shared/app.ts'), 'utf8').match(/const TONES[^=]*= (\{[\s\S]*?\n\})/)[1]
for (const [set, names] of release ? [] : Object.entries(new Function(`return ${tones}`)())) {
  for (const name of names) {
    const file = set === 'EncoreInfinitum' ? `${name}-EncoreInfinitum.caf` : `${name}.m4r`
    execFileSync('/usr/bin/afconvert', ['-f', 'caff', '-d', 'LEI16', `/System/Library/PrivateFrameworks/ToneLibrary.framework/Versions/A/Resources/AlertTones/${set}/${file}`, join(app, 'Contents/Resources', `${name}.caf`)])
  }
}
// A fixed certificate keeps macOS treating each build as the same app, so it doesn't ask for folder access again.
// Without one (another Mac, or it was removed) the build is signed ad hoc, as before.
const CERTIFICATE = 'Evil Claude Local Signing'
const signer = !release && execFileSync('/usr/bin/security', ['find-identity', '-p', 'codesigning'], { encoding: 'utf8' }).includes(`"${CERTIFICATE}"`) ? CERTIFICATE : '-'
execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', signer, app], { stdio: 'inherit' })
execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' })
console.log(app)
