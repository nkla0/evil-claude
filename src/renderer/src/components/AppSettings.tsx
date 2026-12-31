import { useEffect, useState, type ReactNode } from 'react'
import { IDLE_CHOICES, SOUNDS, type AppSettings } from '@shared/app'
import { api } from '../api'
import { setApp, useStore } from '../store'
import { Row, Select, Switch } from './SettingRows'

type Flag = { [K in keyof AppSettings]: AppSettings[K] extends boolean ? K : never }[keyof AppSettings]
function Toggle({ name, label, note, disabled }: { name: Flag; label: string; note?: string; disabled?: boolean }): ReactNode {
  const on = useStore((s) => s.app[name])
  return <Row label={label} note={note}><Switch label={label} on={on} disabled={disabled} onChange={(next) => void setApp({ [name]: next })} /></Row>
}

const idleLabel = (minutes: number): string => (minutes ? minutes === 60 ? 'After 1 hour' : `After ${minutes} minutes` : 'Never')

export function General(): ReactNode {
  const idle = useStore((s) => s.app.idleMinutes)
  return (
    <>
      <section aria-labelledby="set-launch">
        <h3 id="set-launch">Launch and recovery</h3>
        <Toggle name="openAtLogin" label="Open at login" />
        <Toggle name="restoreChat" label="Reopen the last chat" note="Shows the chat you had open. Nothing is sent to Claude." />
        <Toggle name="continueTurns" label="Pick up interrupted work" note="If the app closed while Claude was working, it tells Claude to go on when you open it again. This uses tokens." />
      </section>
      <section aria-labelledby="set-process">
        <h3 id="set-process">Claude processes</h3>
        <Row label="Close idle ones" note="Each open chat keeps a Claude process in memory. Closing it loses nothing: your next message starts it again, which takes a moment longer. Chats with timers or background work are left alone.">
          <Select label="Close idle ones" value={idleLabel(idle)} entries={() => IDLE_CHOICES.map((n) => ({ label: idleLabel(n), checked: n === idle, onSelect: () => void setApp({ idleMinutes: n }) }))} />
        </Row>
      </section>
      <section aria-labelledby="set-tools">
        <h3 id="set-tools">Tools for Claude</h3>
        <Toggle name="checklist" label="Task checklist" note="Claude’s TodoWrite tool, shown as a checklist in the chat. Claude loads it when a task needs one." />
        <Toggle name="sendFiles" label="Send you files" note="Lets Claude show images and files in the chat with SendUserFile. Takes about 150 tokens of context." />
        <p className="set-credit">Changes apply the next time a chat starts its Claude process.</p>
      </section>
    </>
  )
}

export function Notifications(): ReactNode {
  const sound = useStore((s) => s.app.sound)
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null)
  return (
    <>
      <section aria-labelledby="set-notify">
        <h3 id="set-notify">Notify me when</h3>
        <p className="muted">Only while Evil Claude is not the app in front.</p>
        <Toggle name="notifyDone" label="Claude finishes" />
        <Toggle name="notifyInput" label="Claude needs an answer" note="Permission requests, questions and plans." />
        <Toggle name="notifyFailed" label="Something goes wrong" />
        <Toggle name="notifyLimits" label="A usage limit is close" note="At 75% and 90% of the 5-hour and weekly limits." />
      </section>
      <section aria-labelledby="set-how">
        <h3 id="set-how">How</h3>
        <Row label="Sound">
          <Select label="Sound" value={sound || 'None'} entries={() => ['', ...SOUNDS].map((one) => ({ label: one || 'None', checked: one === sound, onSelect: () => { void setApp({ sound: one }); void api.playSound(one) } }))} />
        </Row>
        <Row label="Test" note={test && <span className={test.ok ? undefined : 'danger'} role="status">{test.text}</span>}>
          <button type="button" className="button" onClick={() => void api.testNotification().then((r) => setTest(r.ok ? { ok: true, text: 'Sent. If nothing showed, a Focus mode may be on, or check System Settings › Notifications › Evil Claude.' } : { ok: false, text: r.message }))}>Send a test</button>
        </Row>
      </section>
    </>
  )
}

const names = new Intl.DisplayNames(['en'], { type: 'language' })
const languageName = (code: string): string => { try { return names.of(code) ?? code } catch { return code } }

export function DictationSettings(): ReactNode {
  const language = useStore((s) => s.app.dictationLanguage)
  const [all, setAll] = useState<string[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { void api.dictationLanguages().then((r) => (r.ok ? setAll(r.value) : setError(r.message))) }, [])
  return (
    <section aria-labelledby="set-dictation">
      <h3 id="set-dictation">Dictation</h3>
      <Row label="Language" note={error ?? 'macOS downloads a language the first time you use it.'}>
        <Select label="Language" value={languageName(language)} disabled={!all} entries={() => [...all!].sort((a, b) => languageName(a).localeCompare(languageName(b))).map((one) => ({ label: languageName(one), checked: one === language, onSelect: () => void setApp({ dictationLanguage: one }) }))} />
      </Row>
      <Toggle name="dictationSends" label="Send when I finish" note="Sends the message as soon as you stop dictating." />
      <p className="set-credit">Press ⌘D or the microphone in the message box to start and stop. Return stops and sends, Esc discards. Speech becomes text on this Mac, and the sound is never saved or sent anywhere.</p>
    </section>
  )
}
