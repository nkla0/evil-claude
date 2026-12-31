import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, ExternalLink } from 'lucide-react'
import { fileChanges } from '../lib/changes'
import { loadAll, openFile, useStore } from '../store'
import { Diff } from './ToolGroup'

export function Changes({ sessionId, cwd }: { sessionId: string; cwd: string }): ReactNode {
  const items = useStore((s) => s.data[sessionId]?.items)
  const files = useMemo(() => fileChanges(items ?? []), [items])
  const [closed, setClosed] = useState<string[]>([])
  const [whole, setWhole] = useState<boolean | null>(null)
  // Edits from before the part of the chat on screen count too.
  useEffect(() => { void loadAll(sessionId).then(setWhole) }, [sessionId])
  const added = files.reduce((sum, f) => sum + f.added, 0), removed = files.reduce((sum, f) => sum + f.removed, 0)
  return (
    <div className="pane-body changes" tabIndex={0}>
      <p className="muted" role="status">
        {whole === null ? 'Reading the whole chat…' : `${files.length} ${files.length === 1 ? 'file' : 'files'} changed`}
        {whole === false && ' (earlier messages could not be read)'}
        {files.length > 0 && <> <span className="added">+{added}</span> <span className="removed">−{removed}</span></>}
      </p>
      {files.map((file) => {
        const open = !closed.includes(file.path)
        const name = file.path.startsWith(`${cwd}/`) ? file.path.slice(cwd.length + 1) : file.path
        return (
          <section key={file.path} className="change">
            <div className="change-head">
              <button type="button" className="change-name" aria-expanded={open} title={file.path} onClick={() => setClosed(open ? [...closed, file.path] : closed.filter((one) => one !== file.path))}>
                {open ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
                <span>{name}</span><span className="added">+{file.added}</span><span className="removed">−{file.removed}</span>
              </button>
              <button type="button" className="icon-button small" aria-label={`Open ${name}`} title="Open file" onClick={() => void openFile(file.path, cwd)}><ExternalLink size={13} /></button>
            </div>
            {open && file.edits.map((edit) => <Diff key={edit.id} lines={edit.lines} />)}
          </section>
        )
      })}
    </div>
  )
}
