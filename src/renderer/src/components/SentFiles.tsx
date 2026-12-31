import { useEffect, useState, type ReactNode } from 'react'
import { FileText, FolderOpen } from 'lucide-react'
import { api } from '../api'
import { openFile, run } from '../store'
import { basename } from '../lib/format'
import type { ToolItem } from '../lib/group'
import { LocalImage } from './Images'

const IMAGE = /\.(png|jpe?g|gif|webp|svg)$/i
const sizeOf = (bytes: number): string => bytes < 1000 ? `${bytes} bytes` : bytes < 1e6 ? `${Math.round(bytes / 1000)} KB` : `${(bytes / 1e6).toFixed(1)} MB`

/** What Claude handed over with SendUserFile. */
export function SentFiles({ tool, cwd }: { tool: ToolItem; cwd: string }): ReactNode {
  const files = (Array.isArray(tool.input.files) ? tool.input.files : []).filter((one): one is string => typeof one === 'string').map((one) => (/^[/~]/.test(one) ? one : `${cwd}/${one}`))
  const others = files.filter((one) => !IMAGE.test(one))
  const [sizes, setSizes] = useState<(number | null)[] | null>(null)
  useEffect(() => { if (others.length) void api.fileSizes(others, cwd).then((r) => { if (r.ok) setSizes(r.value) }) }, [others.join('\n')])
  return (
    <div className="sent-files">
      {files.length > others.length && <div className="images">{files.filter((one) => IMAGE.test(one)).map((path) => <LocalImage key={path} path={path} cwd={cwd} name={basename(path)} />)}</div>}
      {others.map((path, i) => {
        const gone = sizes !== null && sizes[i] === null
        return (
          <div key={path} className="sent-file">
            <button type="button" title={path} disabled={gone} onClick={() => void openFile(path, cwd)}>
              <em className="file-kind">{/\.(\w{1,5})$/.exec(path)?.[1]?.toUpperCase() ?? <FileText size={14} aria-hidden />}</em><span><b>{basename(path)}</b><small>{gone ? 'No longer there' : sizes ? sizeOf(sizes[i]!) : ' '}</small></span>
            </button>
            <button type="button" className="icon-button" aria-label={`Show ${basename(path)} in Finder`} title="Show in Finder" disabled={gone} onClick={() => void run(api.showInFinder(path))}><FolderOpen size={16} /></button>
          </div>
        )
      })}
      {typeof tool.input.caption === 'string' && tool.input.caption && <p>{tool.input.caption}</p>}
    </div>
  )
}
