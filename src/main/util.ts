import { closeSync, fchmodSync, fsyncSync, mkdirSync, openSync, renameSync, writeSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { dirname } from 'node:path'
import type { ErrorCode, Result } from '@shared/types'

/** An error whose message is safe to show, carrying the contract's error code. */
export class AppError extends Error {
  constructor(readonly code: ErrorCode, message: string) { super(message) }
}

export const ok = <T>(value: T): Result<T> => ({ ok: true, value })

export async function toResult<T>(work: () => Promise<T> | T): Promise<Result<T>> {
  try { return ok(await work()) } catch (error) {
    if (error instanceof AppError) return { ok: false, code: error.code, message: redact(error.message) }
    return { ok: false, code: 'failed', message: redact(error instanceof Error ? error.message : 'Something went wrong') }
  }
}

/** Removes anything token-shaped. Applied to every message that leaves the main process. */
export function redact(text: string, ...secrets: (string | null | undefined)[]): string {
  let out = text
  for (const secret of secrets) if (secret) out = out.split(secret).join('[redacted]')
  return out.replace(/sk-ant-[\w-]+/g, '[redacted]').replace(/(bearer\s+)[\w.~+/=-]+/gi, '$1[redacted]')
}

/** Write to a temporary file in the same folder, sync, then rename over the target. */
export function writeFileAtomic(path: string, data: string, mode = 0o600): void {
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  const fd = openSync(temp, 'wx', mode)
  try { fchmodSync(fd, mode); writeSync(fd, data); fsyncSync(fd) } finally { closeSync(fd) }
  renameSync(temp, path)
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
export const yieldLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

/** Resolves to true when the promise settles in time, false otherwise. */
export async function settles(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), ms) })
  try { return await Promise.race([promise.then(() => true, () => true), timeout]) } finally { clearTimeout(timer) }
}

/** Runs async work one at a time, in order. */
export class Mutex {
  private tail: Promise<unknown> = Promise.resolve()
  run<T>(work: () => Promise<T>): Promise<T> {
    const next = this.tail.then(work, work)
    this.tail = next.catch(() => undefined)
    return next
  }
}

export type Json = Record<string, any>
export const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
