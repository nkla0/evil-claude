import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { CircleX, TriangleAlert } from 'lucide-react'

/** A quiet one-line status. Long ones are clamped to three lines until asked for. */
export function Notice({ tone, text }: { tone: 'info' | 'warning' | 'error'; text: string }): ReactNode {
  const ref = useRef<HTMLSpanElement>(null)
  const [open, setOpen] = useState(false)
  const [long, setLong] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current!
    const measure = (): void => { if (el.classList.contains('clamped')) setLong(el.scrollHeight > el.clientHeight + 1) }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [text, open])
  const Icon = tone === 'error' ? CircleX : tone === 'warning' ? TriangleAlert : null
  return (
    <div className={`notice ${tone}`}>
      {Icon && <Icon size={14} aria-label={tone} />}
      <div>
        <span ref={ref} className={`notice-text${open ? '' : ' clamped'}`}>{text}</span>
        {long && <button type="button" className="notice-more" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Show more'}</button>}
      </div>
    </div>
  )
}
