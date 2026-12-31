import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import type { DictationEvent } from '@shared/types'
import { LineSplitter } from './cli/process'
import { AppError, isObject } from './util'

/** Runs the bundled speech helper, which uses macOS's own on-device engine. Nothing is sent anywhere or saved. */
export class Dictation {
  private child: ChildProcessWithoutNullStreams | null = null
  constructor(private readonly helper: string, private readonly emit: (event: DictationEvent) => void) {}

  start(language: string): void {
    this.stop(true)
    const child = spawn(this.helper, [language], { stdio: ['pipe', 'pipe', 'pipe'], env: { HOME: process.env.HOME ?? '', PATH: '/usr/bin:/bin' } })
    this.child = child
    let over = false
    const finish = (event: DictationEvent): void => {
      if (over) return
      over = true
      if (this.child !== child) return // cancelled or replaced
      this.child = null
      this.emit(event)
    }
    const splitter = new LineSplitter((line) => {
      let message: unknown
      try { message = JSON.parse(line) } catch { return }
      if (!isObject(message) || this.child !== child) return
      if (message.type === 'partial' || message.type === 'final') this.emit({ phase: message.type, text: String(message.text) })
      else if (message.type === 'ready' || message.type === 'downloading') this.emit({ phase: message.type })
      else if (message.type === 'done') finish({ phase: 'done' })
      else if (message.type === 'error') finish({ phase: 'error', message: String(message.message) })
    })
    child.stdout.on('data', (chunk: Buffer) => splitter.push(chunk))
    child.stderr.resume()
    child.stdin.on('error', () => undefined)
    child.on('error', () => finish({ phase: 'error', message: 'The speech helper could not be started.' }))
    child.on('close', () => finish({ phase: 'error', message: 'The speech helper stopped unexpectedly.' }))
  }

  audio(samples: Uint8Array): void { if (this.child?.stdin.writable) this.child.stdin.write(Buffer.from(samples)) }

  stop(cancel: boolean): void {
    const { child } = this
    if (!child) return
    if (cancel) { this.child = null; child.kill('SIGTERM') } else child.stdin.end()
  }

  languages(): Promise<string[]> {
    return new Promise((resolve, reject) => execFile(this.helper, ['--locales'], { timeout: 10_000 }, (error, stdout) => {
      try { resolve((JSON.parse(stdout) as { locales: string[] }).locales) } catch { reject(new AppError('failed', error ? 'Dictation needs macOS 26 or later.' : 'The languages could not be read.')) }
    }))
  }
}
