import type { Attachment, TranscriptItem } from '@shared/types'
import { isSendFile } from '@shared/app'

export interface GalleryImage { key: string; name: string; path: string | null; src: string | null; ref: string | null }

const IMAGE = /\.(png|jpe?g|gif|webp|svg)$/i
const MARKDOWN = /!\[([^\]]*)\]\(<?([^)\s>]+)>?[^)]*\)/g
const name = (path: string): string => path.split('/').pop()!

/** One image is the same wherever it shows up: by where it was left, its contents or its file. */
export const imageKey = (cwd: string, image: { path: string | null; src?: string | null; ref?: string | null }): string =>
  image.ref ?? image.src ?? (image.path && !/^[/~]/.test(image.path) ? `${cwd}/${image.path.replace(/^\.\//, '')}` : image.path ?? '')

export const inlineSrc = (a: Attachment): string | null =>
  a.dataBase64 && /^image\/(png|jpe?g|gif|webp|svg\+xml|heic|bmp)$/.test(a.mediaType) ? `data:${a.mediaType};base64,${a.dataBase64}` : null

/** Every image of the conversation, in the order it appears. */
export function chatImages(items: TranscriptItem[], cwd: string): GalleryImage[] {
  const found = new Map<string, GalleryImage>()
  const add = (image: Omit<GalleryImage, 'key'>): void => {
    const key = imageKey(cwd, image)
    if (key && !found.has(key)) found.set(key, { key, ...image })
  }
  const attached = (a: Attachment): void => { if (a.mediaType.startsWith('image/')) add({ name: a.name, path: a.path, src: inlineSrc(a), ref: a.ref ?? null }) }
  const file = (path: string, label?: string): void => add({ name: label || name(path), path, src: null, ref: null })
  for (const item of items) {
    if (item.type === 'user') item.attachments.forEach(attached)
    else if (item.type === 'text') for (const [, alt, src] of item.text.matchAll(MARKDOWN)) { if (!/^(?!file:)[a-z][a-z0-9+.-]+:/i.test(src!)) file(decodeURI(src!.replace(/^file:\/\//, '')), alt) }
    else if (item.type === 'tool') {
      item.images.forEach(attached)
      if (isSendFile(item.name) && item.state === 'done' && Array.isArray(item.input.files)) for (const one of item.input.files) if (typeof one === 'string' && IMAGE.test(one)) file(one)
    }
  }
  return [...found.values()]
}
