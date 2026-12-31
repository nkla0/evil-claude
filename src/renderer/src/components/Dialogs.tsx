import { useState, type ReactNode } from 'react'
import { CircleCheck, LoaderCircle } from 'lucide-react'
import { api } from '../api'
import { confirmSwitch, deleteSession, remoteControl, run, useStore } from '../store'
import { TrimDialog } from './LongChat'
import { Modal } from './ui'

const close = (): void => useStore.setState({ dialog: null, addEvent: null })

function AddAccount(): ReactNode {
  const event = useStore((s) => s.addEvent)
  const [label, setLabel] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [started, setStarted] = useState(false)
  const start = async (): Promise<void> => {
    useStore.setState({ addEvent: null })
    setBusy(true); setCode('')
    const ok = (await run(api.addAccount(label.trim()))) !== undefined
    setStarted(ok); setBusy(false)
    if (!ok) useStore.setState({ addEvent: { phase: 'error', message: useStore.getState().failure?.message ?? 'Sign-in could not start.' }, failure: null })
  }
  const cancel = (): void => {
    if (started && event?.phase !== 'done') void api.cancelAddAccount()
    close()
  }
  const submit = async (): Promise<void> => {
    setBusy(true)
    await run(api.submitAccountCode(code.trim()))
    setBusy(false)
  }
  const phase = event?.phase ?? (started || busy ? 'starting' : 'label')
  return (
    <Modal title="Add account" onClose={cancel}>
      {phase === 'label' && (
        <form onSubmit={(e) => { e.preventDefault(); if (label.trim()) void start() }}>
          <p>A browser window opens so you can sign in. The token is kept by this app and your terminal login is not changed.</p>
          <label>Name<input className="field" data-autofocus value={label} placeholder="Work" onChange={(e) => setLabel(e.target.value)} /></label>
          <div className="modal-actions"><button type="button" className="button" onClick={cancel}>Cancel</button><button type="submit" className="button primary" disabled={!label.trim()}>Continue</button></div>
        </form>
      )}
      {(phase === 'starting' || phase === 'waiting-browser') && (
        <>
          <p className="waiting" role="status"><LoaderCircle size={16} className="spin" aria-hidden />{phase === 'starting' ? 'Starting sign-in…' : 'Waiting for you to finish in the browser…'}</p>
          <div className="modal-actions"><button type="button" className="button" onClick={cancel}>Cancel</button></div>
        </>
      )}
      {phase === 'need-code' && (
        <form onSubmit={(e) => { e.preventDefault(); if (code.trim()) void submit() }}>
          <p>Paste the code shown in the browser.</p>
          <label>Code<input className="field mono" autoFocus value={code} autoComplete="off" spellCheck={false} onChange={(e) => setCode(e.target.value)} /></label>
          <div className="modal-actions"><button type="button" className="button" onClick={cancel}>Cancel</button><button type="submit" className="button primary" disabled={!code.trim() || busy}>{busy ? 'Checking…' : 'Submit code'}</button></div>
        </form>
      )}
      {event?.phase === 'done' && (
        <>
          <p className="waiting" role="status"><CircleCheck size={16} className="ok" aria-hidden />{event.account.label} was added.</p>
          <div className="modal-actions"><button type="button" className="button primary" autoFocus onClick={cancel}>Done</button></div>
        </>
      )}
      {event?.phase === 'error' && (
        <>
          <p className="danger" role="alert">{event.message}</p>
          <div className="modal-actions"><button type="button" className="button" onClick={cancel}>Close</button><button type="button" className="button primary" autoFocus onClick={() => void start()}>Try again</button></div>
        </>
      )}
    </Modal>
  )
}

function Rename({ id, initial }: { id: string; initial: string }): ReactNode {
  const [label, setLabel] = useState(initial)
  return (
    <Modal title="Rename account" onClose={close}>
      <form onSubmit={(e) => { e.preventDefault(); if (label.trim()) void run(api.renameAccount(id, label.trim())).then((v) => v !== undefined && close()) }}>
        <label>Name<input className="field" data-autofocus value={label} onChange={(e) => setLabel(e.target.value)} /></label>
        <div className="modal-actions"><button type="button" className="button" onClick={close}>Cancel</button><button type="submit" className="button primary" disabled={!label.trim()}>Save</button></div>
      </form>
    </Modal>
  )
}

export function Dialogs(): ReactNode {
  const dialog = useStore((s) => s.dialog)
  const accounts = useStore((s) => s.accounts)
  if (!dialog) return null
  switch (dialog.kind) {
    case 'add-account': return <AddAccount />
    case 'trim': return <TrimDialog sessionId={dialog.sessionId} onClose={close} />
    case 'rename-account': return <Rename id={dialog.account.id} initial={dialog.account.label} />
    case 'remove-account':
      return (
        <Modal title={`Remove ${dialog.account.label}?`} onClose={close}>
          <p>The app forgets this account’s token. Your conversations stay.</p>
          <div className="modal-actions">
            <button type="button" className="button" data-autofocus onClick={close}>Cancel</button>
            <button type="button" className="button destructive" onClick={() => void run(api.removeAccount(dialog.account.id)).then((v) => v !== undefined && close())}>Remove</button>
          </div>
        </Modal>
      )
    case 'delete':
      return (
        <Modal title="Delete chat?" onClose={close}>
          <p><strong>{dialog.title}</strong> is removed here and from the Claude app. Its transcript goes to the Trash.</p>
          <div className="modal-actions">
            <button type="button" className="button" data-autofocus onClick={close}>Cancel</button>
            <button type="button" className="button destructive" onClick={() => void deleteSession(dialog.sessionId)}>Delete</button>
          </div>
        </Modal>
      )
    case 'remote':
      return (
        <Modal title="Remote Control is on" onClose={close}>
          <p>Continue this chat from your phone or the web while this app stays open.</p>
          <p className="remote-url selectable">{dialog.url}</p>
          <div className="modal-actions">
            <button type="button" className="button" onClick={() => { close(); void remoteControl(dialog.sessionId, false) }}>Turn off</button>
            <button type="button" className="button" onClick={() => void navigator.clipboard.writeText(dialog.url)}>Copy link</button>
            <button type="button" className="button primary" data-autofocus onClick={() => void run(api.openExternal(dialog.url))}>Open</button>
          </div>
        </Modal>
      )
    case 'bypass':
      return (
        <Modal title="Bypass all permissions?" onClose={close}>
          <p>Claude will run commands, edit and delete files and use the network <strong>without asking you first</strong>. A mistake or a malicious instruction in a file or web page could damage this Mac or leak data.</p>
          <div className="modal-actions">
            <button type="button" className="button" data-autofocus onClick={close}>Cancel</button>
            <button type="button" className="button destructive" onClick={dialog.confirm}>Bypass permissions</button>
          </div>
        </Modal>
      )
    case 'switch-account': {
      const label = accounts.find((a) => a.id === dialog.accountId)?.label ?? 'the other account'
      return (
        <Modal title={`Continue with ${label}?`} onClose={close}>
          <p>This conversation was held on a different account. If you continue, its <strong>full history is sent to {label}</strong>, including file contents and command output that appear in it.</p>
          <div className="modal-actions">
            <button type="button" className="button" data-autofocus onClick={close}>Cancel</button>
            <button type="button" className="button primary" onClick={() => void confirmSwitch(dialog.sessionId, dialog.patch)}>Send history to {label}</button>
          </div>
        </Modal>
      )
    }
  }
}
