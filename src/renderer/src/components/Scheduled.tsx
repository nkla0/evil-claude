import { useEffect, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronUp, CircleCheck, CircleX, Clock, CodeXml, FastForward, Folder, Info } from 'lucide-react'
import type { ScheduledTask, SessionSummary } from '@shared/types'
import { describeCron, nextSlot, skips } from '@shared/schedule'
import { loadTasks, openTask, run as attempt, select, useStore } from '../store'
import { api } from '../api'
import { dayAndTime, modes } from '../lib/format'
import { Status } from './Sidebar'
import { Empty } from './ui'

const startOf = (run: SessionSummary): number => run.run?.at || run.updatedAt
const title = (id: string): string => { const words = id.replace(/[-_]+/g, ' ').trim(); return words.charAt(0).toUpperCase() + words.slice(1) }
const middle = (text: string): string => text.replace(/^(Today|Yesterday|Tomorrow)/, (day) => day.toLowerCase())

/** Tasks from Claude, and any whose runs are still here after the task itself was deleted. */
export function useTasks(): { task: ScheduledTask; runs: SessionSummary[]; gone: boolean }[] {
  const tasks = useStore((s) => s.tasks)
  const sessions = useStore((s) => s.sessions)
  const runs = new Map<string, SessionSummary[]>()
  for (const one of sessions) if (one.scheduledTask && !one.archived) runs.set(one.scheduledTask, [...(runs.get(one.scheduledTask) ?? []), one])
  const known = new Set(tasks?.map((task) => task.id))
  const gone = tasks === null ? [] : [...runs].filter(([id]) => !known.has(id)).map(([id, list]) => ({
    gone: true, task: { id, name: title(id), description: '', instructions: '', cron: null, enabled: false, cwd: list[0]!.cwd, permissionMode: 'default' as const, allowed: [], lateMs: 0 }
  }))
  return [...(tasks ?? []).map((task) => ({ task, gone: false })), ...gone].map((one) => ({ ...one, runs: (runs.get(one.task.id) ?? []).sort((a, b) => startOf(b) - startOf(a)) }))
}

function List({ all }: { all: ReturnType<typeof useTasks> }): ReactNode {
  const groups = [['Active', all.filter((one) => one.task.enabled)], ['Paused', all.filter((one) => !one.task.enabled && !one.gone)], ['Deleted', all.filter((one) => one.gone)]] as const
  return (
    <div className="scheduled"><div className="scheduled-list">
      <h1>Scheduled tasks</h1>
      {groups.map(([name, list]) => list.length > 0 && (
        <section key={name} aria-label={name}>
          <h2>{name}</h2>
          {list.map(({ task, runs }) => {
            const live = runs.find((one) => one.status === 'waiting' || one.status === 'running')
            return (
              <button key={task.id} type="button" className="task-row" onClick={() => openTask(task.id)}>
                <span className="task-icon" aria-hidden><CodeXml size={15} strokeWidth={1.75} /></span>
                <span className="task-text"><span>{task.name}</span><small>{[task.cron ? describeCron(task.cron) : `${runs.length} ${runs.length === 1 ? 'run' : 'runs'}`, task.description].filter(Boolean).join('  ·  ')}</small></span>
                {live ? <Status s={live} /> : runs.some((one) => one.unread) && <em className="new-run">New run</em>}
              </button>
            )
          })}
        </section>
      ))}
      <p className="scheduled-note">Scheduled tasks run in the Claude app, only while it’s open and your computer is awake and online.</p>
    </div></div>
  )
}

function Instructions({ text }: { text: string }): ReactNode {
  const [open, setOpen] = useState(false)
  const long = text.length > 240 || text.split('\n').length > 3
  return (
    <>
      <div className={`task-instructions${long && !open ? ' cut' : ''}`}>{text}</div>
      {long && <button type="button" className="show-all" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Show all'}{open ? <ChevronUp size={15} aria-hidden /> : <ChevronDown size={15} aria-hidden />}</button>}
    </>
  )
}

function Detail({ task, runs, gone }: ReturnType<typeof useTasks>[number]): ReactNode {
  const now = Date.now()
  const next = task.enabled && task.cron ? nextSlot(task.cron, now - task.lateMs) : null
  const mode = modes.find((one) => one.value === task.permissionMode)
  const missed = task.enabled && task.cron ? skips(task.cron, runs.map(startOf), now, task.lateMs) : []
  const history = [...runs.map((one) => ({ at: startOf(one), run: one, missed: 0 })), ...missed.map((one) => ({ ...one, run: null }))].sort((a, b) => b.at - a.at)
  return (
    <div className="scheduled"><div className="task-detail">
      <div>
        {task.description && <section><h2>Description</h2><p>{task.description}</p></section>}
        <section>
          <h2>Status</h2>
          <p className="task-status"><span className={`task-state${task.enabled ? ' on' : ''}`}>{task.enabled && <CircleCheck size={13} aria-hidden />}{gone ? 'Deleted' : task.enabled ? 'Active' : 'Paused'}</span>
            {next !== null && <span className="muted">Next run: {middle(dayAndTime(next + task.lateMs))}</span>}</p>
        </section>
        {task.cwd && <section><h2>Folder</h2><p><span className="task-folder"><Folder size={13} aria-hidden />{task.cwd.replace(/^\/Users\/[^/]+/, '~')}</span></p></section>}
        {task.cron && <section><h2>Repeats</h2><p>{describeCron(task.cron)}</p></section>}
        {!gone && <section><h2>Always allowed</h2>
          <ul className="task-allowed"><li><FastForward size={16} strokeWidth={1.5} aria-hidden />{mode?.label ?? task.permissionMode}</li>
            {task.permissionMode !== 'auto' && task.allowed.map((rule) => <li key={rule} className="rule">{rule}</li>)}</ul></section>}
      </div>
      <div>
        {task.instructions && <section><h2>Instructions</h2><Instructions text={task.instructions} /></section>}
        <section>
          <h2>History</h2>
          {!history.length && <p className="muted">No runs yet.</p>}
          <ul className="task-history">
            {history.map(({ at, run, missed: count }) => run ? (
              <li key={run.id}><button type="button" onClick={() => select(run.id)}>
                {run.run?.error ? <CircleX size={12} className="failed" aria-hidden /> : <CircleCheck size={12} aria-hidden />}
                <span>{dayAndTime(at)}</span>
                {run.run?.error && <small title={run.run.error}>Failed · {run.run.error}</small>}
                <Status s={run} />
              </button></li>
            ) : (
              <li key={`skip${at}`} className="skipped" title={`${count === 1 ? 'This run was' : `${count} runs were`} missed. Your computer was probably asleep, or Claude wasn’t open.`}>
                <i aria-hidden /><span>{dayAndTime(at)}</span><small>Skipped <Info size={12} aria-hidden /></small>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div></div>
  )
}

/** Breadcrumbs and actions for one task, in the window's header. */
export function TaskHeader({ id }: { id: string }): ReactNode {
  const found = useTasks().find((one) => one.task.id === id)
  return (
    <>
      <h1 className="crumbs"><button type="button" onClick={() => openTask(null)}>Scheduled tasks</button><i aria-hidden>/</i><span>{found?.task.name ?? title(id)}</span></h1>
      <span className="spacer" />
      {found && !found.gone && <button type="button" className="button primary" title="Claude runs this task, so it is changed there" onClick={() => void attempt(api.openClaude())}>Edit in Claude</button>}
    </>
  )
}

export function Scheduled(): ReactNode {
  const id = useStore((s) => s.taskId)
  const tasks = useStore((s) => s.tasks)
  const all = useTasks()
  useEffect(() => {
    void loadTasks()
    const timer = setInterval(() => void loadTasks(), 30_000)
    return () => clearInterval(timer)
  }, [])
  if (tasks === null) return <div className="scheduled" />
  const one = all.find((entry) => entry.task.id === id)
  if (one) return <Detail key={one.task.id} {...one} />
  if (!all.length) return <Empty title="No scheduled tasks" icon={<Clock size={22} aria-hidden />}><p>Tasks you schedule in Claude show up here, with every run.</p></Empty>
  return <List all={all} />
}
