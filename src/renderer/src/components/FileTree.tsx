import { useEffect, useState, type ReactNode } from 'react'
import { AtSign, ChevronDown, ChevronRight, FileText, Folder } from 'lucide-react'
import type { DirEntry } from '@shared/types'
import { api } from '../api'
import { draftKey, openFile, setDraft, useStore } from '../store'

/** Adds the file to what is being written. */
function mention(path: string): void {
  const { activeId, drafts } = useStore.getState()
  const key = draftKey(activeId), draft = drafts[key] ?? { text: '', attachments: [] }
  setDraft(key, { ...draft, text: `${draft.text}${draft.text && !/\s$/.test(draft.text) ? ' ' : ''}@${path.includes(' ') ? `"${path}"` : path} ` })
  document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus()
}

function Entry({ cwd, entry, depth }: { cwd: string; entry: DirEntry; depth: number }): ReactNode {
  const [open, setOpen] = useState(false)
  return (
    <>
      <li className="tree-row" style={{ paddingLeft: depth * 14 }}>
        <button type="button" aria-expanded={entry.dir ? open : undefined} title={entry.path} onClick={() => (entry.dir ? setOpen(!open) : void openFile(`${cwd}/${entry.path}`, cwd))}>
          {entry.dir ? (open ? <ChevronDown size={13} aria-hidden /> : <ChevronRight size={13} aria-hidden />) : <span className="tree-gap" />}
          {entry.dir ? <Folder size={14} aria-hidden /> : <FileText size={14} aria-hidden />}<span>{entry.name}</span>
        </button>
        <button type="button" className="tree-mention" aria-label={`Mention ${entry.path}`} title="Mention in your message" onClick={() => mention(entry.dir ? `${entry.path}/` : entry.path)}><AtSign size={13} /></button>
      </li>
      {open && <Level cwd={cwd} path={entry.path} depth={depth + 1} />}
    </>
  )
}

function Level({ cwd, path, depth }: { cwd: string; path: string; depth: number }): ReactNode {
  const [list, setList] = useState<DirEntry[] | null>(null)
  useEffect(() => {
    let live = true
    void api.listDir(cwd, path).then((r) => { if (live) setList(r.ok ? r.value : []) })
    return () => { live = false }
  }, [cwd, path])
  return <>{list?.map((entry) => <Entry key={entry.path} cwd={cwd} entry={entry} depth={depth} />)}</>
}

export function FileTree({ cwd }: { cwd: string }): ReactNode {
  return (
    <section className="file-tree" aria-label="Project files">
      <h3>Project files</h3>
      <ul><Level key={cwd} cwd={cwd} path="" depth={0} /></ul>
    </section>
  )
}
