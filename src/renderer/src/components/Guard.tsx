import { Component, type ReactNode } from 'react'
import { CircleX } from 'lucide-react'

/** One item that cannot be drawn shows a small error in its place, never a broken conversation. */
export class Guard extends Component<{ resetKey: unknown; children: ReactNode }, { failed: string | null }> {
  state: { failed: string | null } = { failed: null }
  static getDerivedStateFromError(error: unknown): { failed: string } {
    return { failed: error instanceof Error ? error.message : String(error) }
  }
  componentDidUpdate(previous: { resetKey: unknown }): void {
    if (this.state.failed !== null && previous.resetKey !== this.props.resetKey) this.setState({ failed: null })
  }
  render(): ReactNode {
    if (this.state.failed === null) return this.props.children
    return <div className="notice error item-error" title={this.state.failed}><CircleX size={14} aria-hidden /><span>This item could not be shown.</span></div>
  }
}
