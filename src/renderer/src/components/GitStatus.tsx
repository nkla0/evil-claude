import { useEffect, useState, type ReactNode } from 'react'
import { GitBranch, GitPullRequest } from 'lucide-react'
import type { GitInfo } from '@shared/types'
import { api } from '../api'
import { useStore } from '../store'

/** The folder's branch and its pull request; in a new chat, also the choice of a worktree. */
export function GitStatus({ cwd, chat, busy }: { cwd: string; chat: string | null; busy: boolean }): ReactNode {
  const [info, setInfo] = useState<{ cwd: string; git: GitInfo | null } | null>(null)
  const worktree = useStore((s) => s.worktree)
  // Looked at again after each turn and on coming back to the app, when the branch may have changed.
  const [focused, setFocused] = useState(0)
  useEffect(() => {
    const back = (): void => setFocused((n) => n + 1)
    window.addEventListener('focus', back)
    return () => window.removeEventListener('focus', back)
  }, [])
  useEffect(() => {
    let live = true
    void api.gitInfo(cwd).then((r) => { if (!live) return; setInfo({ cwd, git: r.ok ? r.value : null }); if (!chat && !(r.ok && r.value)) useStore.setState({ worktree: false }) })
    return () => { live = false }
  }, [cwd, busy, focused])
  const git = info?.cwd === cwd ? info.git : null
  if (!git) return null
  return (
    <>
      <span className="chin-item branch" title={`Branch ${git.branch}`}><GitBranch size={14} aria-hidden /><span>{git.branch}</span></span>
      {git.pr && (
        <button type="button" className={`chin-button pr ${git.pr.state}`} title={`Pull request ${git.pr.state}`} onClick={() => void api.openExternal(git.pr!.url)}>
          <GitPullRequest size={14} aria-hidden />#{git.pr.number} {git.pr.state}
        </button>
      )}
      {!chat && <label className="chin-item worktree" title="Start this chat on a new branch in its own copy of the folder"><input type="checkbox" checked={worktree} onChange={(e) => useStore.setState({ worktree: e.target.checked })} />Worktree</label>}
    </>
  )
}
