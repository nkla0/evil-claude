import type { AppEvent, TranscriptItem } from '@shared/types'
import type { ItemSink } from './normalizer'

/** Groups item changes and text deltas into about 30 updates a second. */
export class ItemBatcher implements ItemSink {
  private readonly changed = new Map<string, TranscriptItem>()
  private readonly deltas = new Map<string, string>()
  private timer: NodeJS.Timeout | null = null
  constructor(private readonly sessionId: string, private readonly send: (event: AppEvent) => void, private readonly intervalMs = 33) {}

  touch(item: TranscriptItem): void {
    this.changed.set(item.id, item)
    this.deltas.delete(item.id) // the whole item is going out, with this text in it
    this.schedule()
  }
  append(item: TranscriptItem, text: string): void {
    if (!this.changed.has(item.id)) this.deltas.set(item.id, (this.deltas.get(item.id) ?? '') + text)
    this.schedule()
  }
  private schedule(): void { this.timer ??= setTimeout(() => this.flush(), this.intervalMs) }

  flush(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (this.changed.size) this.send({ type: 'items', sessionId: this.sessionId, items: [...this.changed.values()].map((item) => ({ ...item })) })
    for (const [itemId, append] of this.deltas) this.send({ type: 'delta', sessionId: this.sessionId, itemId, append })
    this.changed.clear()
    this.deltas.clear()
  }
  discard(): void { this.changed.clear(); this.deltas.clear(); if (this.timer) clearTimeout(this.timer); this.timer = null }
}
