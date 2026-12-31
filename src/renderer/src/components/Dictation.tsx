import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowUp, Mic, Square } from 'lucide-react'
import { api } from '../api'
import { onDictation, run, useStore } from '../store'
import { useOverlay } from './ui'

type Phase = 'starting' | 'downloading' | 'listening' | 'finishing'
interface Take { before: string; after: string; original: string; done: string; partial: string; sends: boolean; endAudio: () => void }
const RATE = 16_000
/** More than the widest message box shows; the oldest run off its left edge. */
const BARS = 120

/** Opens the microphone and passes on what it hears as 16-bit samples, with the loudness of each piece. */
async function listen(heard: (loudness: number) => void): Promise<() => void> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
  const context = new AudioContext({ sampleRate: RATE })
  const source = context.createMediaStreamSource(stream)
  // Deprecated, but it needs no separate script file and is plenty for speech.
  const tap = context.createScriptProcessor(2048, 1, 1)
  tap.onaudioprocess = (e) => {
    const input = e.inputBuffer.getChannelData(0)
    const samples = new Int16Array(input.length)
    let sum = 0
    for (let i = 0; i < input.length; i++) { const v = Math.max(-1, Math.min(1, input[i]!)); samples[i] = v * 32767; sum += v * v }
    api.dictationAudio(new Uint8Array(samples.buffer))
    heard(Math.sqrt(sum / input.length))
  }
  source.connect(tap)
  tap.connect(context.destination)
  return () => { tap.onaudioprocess = null; tap.disconnect(); source.disconnect(); stream.getTracks().forEach((track) => track.stop()); void context.close() }
}

export interface DictationControls { phase: Phase | null; levels: number[]; /** Where the spoken text ends in the draft. */ spokenTo: number | null; start: () => void; finish: (sends?: boolean) => void; cancel: () => void }

/** Puts speech into the draft where the caret is. `send` is called with the finished text already in place. */
export function useDictation(key: string, text: string, caret: number, change: (text: string) => void, send: () => void): DictationControls {
  const [phase, setPhase] = useState<Phase | null>(null)
  const [levels, setLevels] = useState<number[]>([])
  const take = useRef<Take | null>(null)
  const latest = useRef({ change, send })
  latest.current = { change, send }

  const write = (t: Take): void => latest.current.change(t.before + (t.done + t.partial).trimStart() + t.after)
  const end = (): void => { take.current?.endAudio(); take.current = null; setPhase(null); setLevels([]) }
  const cancel = (): void => {
    const t = take.current
    if (!t) return
    end()
    latest.current.change(t.original)
    void api.stopDictation(true)
  }

  useEffect(() => onDictation((event) => {
    const t = take.current
    if (!t) return
    if (event.phase === 'partial') { t.partial = event.text; write(t) }
    else if (event.phase === 'final') { t.done += event.text; t.partial = ''; write(t) }
    else if (event.phase === 'downloading') setPhase('downloading')
    else if (event.phase === 'ready') setPhase((now) => (now === 'finishing' ? now : 'listening'))
    else if (event.phase === 'error') { end(); useStore.setState({ failure: { code: 'failed', message: event.message } }) }
    else if (event.phase === 'done') { const sends = t.sends && !!(t.done + t.partial).trim(); end(); if (sends) setTimeout(() => latest.current.send(), 0) }
  }), [])
  // Leaving the chat ends it; what was said so far stays in that chat's draft.
  useEffect(() => () => { if (take.current) { end(); void api.stopDictation(true) } }, [key])
  useOverlay(cancel, !!phase)

  const start = (): void => {
    if (take.current) return
    const { app } = useStore.getState()
    const before = text.slice(0, caret), after = text.slice(caret)
    const mine: Take = { before: before && !/\s$/.test(before) ? `${before} ` : before, after: after && !/^\s/.test(after) ? ` ${after}` : after, original: text, done: '', partial: '', sends: app.dictationSends, endAudio: () => undefined }
    take.current = mine
    setPhase('starting')
    void (async () => {
      if ((await run(api.startDictation(app.dictationLanguage))) === undefined) { if (take.current === mine) end(); return }
      try {
        const stop = await listen((level) => setLevels((all) => [...all, level].slice(-BARS)))
        if (take.current === mine) mine.endAudio = stop; else stop()
      } catch {
        if (take.current !== mine) return
        end()
        void api.stopDictation(true)
        useStore.setState({ failure: { code: 'failed', message: 'The microphone could not be opened.' } })
      }
    })()
  }
  const finish = (sends?: boolean): void => {
    const t = take.current
    if (!t) return
    if (sends) t.sends = true
    if (phase === 'finishing') return
    if (phase === 'starting' || phase === 'downloading') return cancel()
    setPhase('finishing')
    // The last piece of sound is still on its way.
    setTimeout(() => { if (take.current !== t) return; t.endAudio(); t.endAudio = () => undefined; void api.stopDictation(false) }, 180)
  }
  const t = take.current
  return { phase, levels, spokenTo: t ? t.before.length + (t.done + t.partial).trimStart().length : null, start, finish, cancel }
}

const LABEL: Record<Phase, string> = { starting: 'Starting…', downloading: 'Getting the language from Apple…', listening: 'Listening', finishing: 'Finishing…' }

/** A dot for quiet, a bar for sound. */
const barHeight = (loudness: number): number => (loudness < 0.008 ? 2 : Math.min(14, 4 + loudness * 110))

export function DictationBar({ phase, levels, finish }: DictationControls): ReactNode {
  return (
    <>
      <div className="dictation" role="status" aria-label={LABEL[phase!]}>
        {phase === 'downloading' ? <span className="muted">{LABEL.downloading}</span>
          : <span className="wave" aria-hidden>{Array.from({ length: BARS }, (_, i) => <i key={i} style={{ height: barHeight(levels[levels.length - BARS + i] ?? 0) }} />)}</span>}
      </div>
      <button type="button" className="send dictation-stop" aria-label="Stop dictating (⌘D)" title="Stop dictating (⌘D). Esc discards." disabled={phase === 'finishing'} onClick={() => finish()}><Square size={12} fill="currentColor" /></button>
      <button type="button" className="send dictation-send" aria-label="Stop and send (⏎)" title="Stop and send (⏎)" onClick={() => finish(true)}><ArrowUp size={16} /></button>
    </>
  )
}

export function MicButton({ start, disabled }: { start: () => void; disabled: boolean }): ReactNode {
  return <button type="button" className="icon-button mic" aria-label="Dictate (⌘D)" title="Dictate (⌘D)" disabled={disabled} onClick={start}><Mic size={17} strokeWidth={1.7} /></button>
}
