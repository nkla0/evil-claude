import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Eye, ImageOff, X } from 'lucide-react'
import type { Attachment } from '@shared/types'
import { api } from '../api'
import { draftKey, run, setDraft, useStore, zoomImage } from '../store'
import { inlineSrc, type GalleryImage } from '../lib/gallery'
import { Menu, useOverlay, type MenuEntry } from './ui'

const KEEP = 60
const cache = new Map<string, string>()
const remember = (key: string, src: string): void => {
  cache.delete(key)
  cache.set(key, src)
  if (cache.size > KEEP) cache.delete(cache.keys().next().value!)
}

export { inlineSrc }

const showMenu = (e: React.MouseEvent, image: { src: string; path: string | null; name: string }): void => {
  e.preventDefault()
  e.stopPropagation()
  useStore.setState({ imageMenu: { ...image, x: e.clientX, y: e.clientY } })
}

/** `held`: the chat and the reference of an image the page came without. It is fetched once it is near the screen. */
export function LocalImage({ path, cwd, name, src: given, thumb, held }: { path: string | null; cwd: string; name: string; src?: string | null; thumb?: boolean; held?: { chat: string; ref: string } }): ReactNode {
  const key = held ? `${held.chat}\n${held.ref}` : `${cwd}\n${path}`
  const [src, setSrc] = useState<string | null>(given ?? cache.get(key) ?? null)
  const [error, setError] = useState<string | null>(null)
  const [near, setNear] = useState(false)
  const waiting = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const el = waiting.current
    if (!el || near) return
    const observer = new IntersectionObserver((entries) => { if (entries.some((one) => one.isIntersecting)) setNear(true) }, { rootMargin: '800px' })
    observer.observe(el)
    return () => observer.disconnect()
  }, [src, near])
  useEffect(() => {
    if (given) return setSrc(given)
    if (src || !near || (!path && !held)) return
    let live = true
    void (held ? api.loadImage(held.chat, held.ref) : api.readImage(path!, cwd)).then((r) => {
      if (!live) return
      if (r.ok && r.value.startsWith('data:image/')) { remember(key, r.value); setSrc(r.value) }
      else setError(r.ok ? 'Not an image' : r.message)
    }, () => live && setError('Could not be read'))
    return () => { live = false }
  }, [key, given, near])
  if (error || (!src && !path && !held)) return <span className="image-missing"><ImageOff size={14} aria-hidden /> {name}: {error ?? 'not available'}</span>
  if (!src) return <span ref={waiting} className={`image-loading${thumb ? ' thumb' : ''}`} role="status" aria-label={`Loading ${name}`} />
  return (
    <span className={`image${thumb ? ' thumb' : ''}`} onContextMenu={(e) => showMenu(e, { src, path, name })}>
      <button type="button" aria-label={`Zoom ${name}`} onClick={(e) => { e.stopPropagation(); zoomImage({ src, path, name, ref: held?.ref, inline: given }) }}>
        <img src={src} alt={name} draggable={false} />
      </button>
      {!thumb && path && (
        <button type="button" className="quicklook" aria-label={`Quick Look ${name}`} title="Quick Look" onClick={() => void run(api.quickLook(path))}><Eye size={14} /></button>
      )}
    </span>
  )
}

export function AttachmentImage({ a, cwd, thumb }: { a: Attachment; cwd: string; thumb?: boolean }): ReactNode {
  const chat = useStore((s) => s.activeId)
  return <LocalImage path={a.path} cwd={cwd} name={a.name} src={inlineSrc(a)} thumb={thumb} held={a.ref && chat ? { chat, ref: a.ref } : undefined} />
}

/** The clipboard takes PNG only, so every other kind is drawn first. */
async function copyImage(src: string): Promise<void> {
  const draw = async (): Promise<Blob> => {
    const image = new Image()
    image.src = src
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    canvas.getContext('2d')!.drawImage(image, 0, 0)
    return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('empty'))), 'image/png'))
  }
  try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': draw() })]) } catch { useStore.setState({ failure: { code: 'failed', message: 'That image could not be copied.' } }) }
}

function attach(src: string, name: string): void {
  const [, mediaType, dataBase64] = /^data:([^;]+);base64,(.*)$/s.exec(src) ?? []
  if (!mediaType || !dataBase64) return
  const { activeId, drafts } = useStore.getState()
  const key = draftKey(activeId), draft = drafts[key] ?? { text: '', attachments: [] }
  setDraft(key, { ...draft, attachments: [...draft.attachments, { name, path: null, mediaType, dataBase64 }] })
  useStore.setState({ zoom: null })
}

/** Set while a press outside the menu closes it, so that press does not also close the image behind. */
let swallow = false

export function ImageMenu(): ReactNode {
  const menu = useStore((s) => s.imageMenu)
  if (!menu) return null
  const { src, path, name, x, y } = menu
  const real = path?.startsWith('/') ? path : null
  const entries: MenuEntry[] = [
    { label: 'Copy image', onSelect: () => void copyImage(src) },
    { label: 'Save image as…', onSelect: () => void run(api.saveImage(src, name)) },
    ...(/^data:image\/(png|jpeg|gif|webp);/.test(src) ? [{ label: 'Add to message', onSelect: () => attach(src, name) }] : []),
    ...(real ? ['separator' as const,
      { label: 'Open in Preview', onSelect: () => void run(api.openImage(real)) },
      { label: 'Quick Look', onSelect: () => void run(api.quickLook(real)) },
      { label: 'Show in Finder', onSelect: () => void run(api.showInFinder(real)) },
      { label: 'Copy path', onSelect: () => void navigator.clipboard.writeText(real) }] : [])
  ]
  return <Menu key={`${x} ${y}`} anchor={new DOMRect(x, y, 0, 0)} entries={entries} label={`Actions for ${name}`} onClose={() => { swallow = window.event?.type === 'mousedown'; useStore.setState({ imageMenu: null }) }} />
}

/** An image of the gallery, read once it is shown or about to be. */
function useImage(image: GalleryImage | undefined, cwd: string, chat: string | null): string | null {
  const [loaded, setLoaded] = useState<[string, string] | null>(null)
  const known = image ? image.src ?? cache.get(image.ref && chat ? `${chat}\n${image.ref}` : `${cwd}\n${image.path}`) ?? null : null
  useEffect(() => {
    if (!image || known) return
    const held = image.ref && chat ? api.loadImage(chat, image.ref) : image.path ? api.readImage(image.path, cwd) : null
    void held?.then((r) => { if (r.ok) setLoaded([image.key, r.value]) })
  }, [image?.key])
  return known ?? (loaded && loaded[0] === image?.key ? loaded[1] : null)
}

export function Lightbox(): ReactNode {
  const zoom = useStore((s) => s.zoom)
  const [full, setFull] = useState(false)
  const close = (): void => { useStore.setState({ zoom: null }); setFull(false) }
  const go = (by: number): void => {
    const now = useStore.getState().zoom
    if (!now) return
    const index = Math.max(0, Math.min(now.images.length - 1, now.index + by))
    setFull(false)
    useStore.setState({ zoom: { ...now, index } })
  }
  useOverlay(close, !!zoom)
  useEffect(() => {
    if (!zoom) return
    const key = (e: KeyboardEvent): void => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      e.preventDefault()
      e.stopPropagation()
      go(e.key === 'ArrowLeft' ? -1 : 1)
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [!!zoom])
  const image = zoom?.images[zoom.index]
  const src = useImage(image, zoom?.cwd ?? '', zoom?.chat ?? null)
  const before = useImage(zoom?.images[zoom.index - 1], zoom?.cwd ?? '', zoom?.chat ?? null)
  const after = useImage(zoom?.images[zoom.index + 1], zoom?.cwd ?? '', zoom?.chat ?? null)
  if (!zoom || !image) return null
  const press = (act: () => void) => (e: React.MouseEvent): void => { e.stopPropagation(); if (swallow) swallow = false; else act() }
  const shown = src ? { src, path: image.path, name: image.name } : null
  return (
    <div className="lightbox" role="dialog" aria-modal="true" aria-label={image.name} onClick={press(close)} onContextMenu={(e) => shown && showMenu(e, shown)}>
      <button type="button" className="icon-button lightbox-close" aria-label="Close image" title="Close (Esc)" autoFocus onClick={close}><X size={22} /></button>
      {before && !full && <img className="peek left" src={before} alt="" onClick={press(() => go(-1))} />}
      {after && !full && <img className="peek right" src={after} alt="" onClick={press(() => go(1))} />}
      <div className={`lightbox-body${full ? ' full' : ''}`}>
        {src ? <img src={src} alt={image.name} onClick={press(() => setFull(!full))} /> : <span className="image-loading" role="status" aria-label={`Loading ${image.name}`} />}
      </div>
      <div className="lightbox-bar" onClick={(e) => e.stopPropagation()}>
        <span>{image.name}</span>
        {zoom.images.length > 1 && (
          <div className="lightbox-nav">
            <button type="button" className="icon-button" aria-label="Previous image" disabled={zoom.index === 0} onClick={() => go(-1)}><ChevronLeft size={20} /></button>
            <span>{zoom.index + 1} of {zoom.images.length}</span>
            <button type="button" className="icon-button" aria-label="Next image" disabled={zoom.index === zoom.images.length - 1} onClick={() => go(1)}><ChevronRight size={20} /></button>
          </div>
        )}
      </div>
    </div>
  )
}
