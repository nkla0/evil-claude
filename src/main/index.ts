import { app, BrowserWindow, dialog, ipcMain, Notification, protocol, safeStorage, screen, session, shell, systemPreferences, type IpcMainEvent, type IpcMainInvokeEvent, type Rectangle } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Api, AppEvent, Attachment } from '@shared/types'
import { soundFile } from '@shared/app'
import { Backend } from './backend'
import { Dictation } from './dictation'
import { checkArguments, isMethod } from './ipc'
import { IMAGE_TYPES, mediaTypeOf } from './transcript/content'
import { StatsPage } from './stats'
import { AppError, toResult, writeFileAtomic } from './util'
import { MIME, readServed, servedFile } from './viewer'

const here = fileURLToPath(new URL('.', import.meta.url))
const pageFile = join(here, '../renderer/index.html')
const devUrl = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL
const pageUrl = devUrl ?? pathToFileURL(pageFile).href
let window: BrowserWindow | null = null

/** True only for this app's own page: the same file, or the dev server's origin. */
function isOwnPage(url: string): boolean {
  try {
    const [found, own] = [new URL(url), new URL(pageUrl)]
    return devUrl ? found.origin === own.origin : found.protocol === 'file:' && found.pathname === own.pathname
  } catch { return false }
}
const fromOwnPage = (event: IpcMainInvokeEvent | IpcMainEvent): boolean =>
  window !== null && event.sender === window.webContents && event.senderFrame !== null && event.senderFrame === event.sender.mainFrame && isOwnPage(event.senderFrame.url)

const isWeb = (url: string): boolean => /^https?:\/\//i.test(url)
const openLink = (url: string): void => { if (isWeb(url)) void shell.openExternal(url) }
const PREVIEW = 'persist:preview'

const boundsFile = (): string => join(app.getPath('userData'), 'window.json')
function savedBounds(): Partial<Rectangle> {
  try {
    const bounds = JSON.parse(readFileSync(boundsFile(), 'utf8')) as Rectangle
    const { workArea } = screen.getDisplayMatching(bounds)
    const visible = bounds.x < workArea.x + workArea.width - 80 && bounds.x + bounds.width > workArea.x + 80 && bounds.y >= workArea.y - 10 && bounds.y < workArea.y + workArea.height - 40
    return visible ? bounds : { width: bounds.width, height: bounds.height }
  } catch { return {} }
}

function createWindow(): void {
  const created = new BrowserWindow({
    width: 1280, height: 820, ...savedBounds(), minWidth: 640, minHeight: 480, show: false,
    titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 17, y: 15 }, backgroundColor: '#191919',
    webPreferences: { preload: join(here, '../preload/index.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: true /* the preview pane; held down in will-attach-webview */, spellcheck: true, plugins: true /* Chromium's PDF viewer */ }
  })
  window = created
  created.once('ready-to-show', () => created.show())
  created.webContents.setWindowOpenHandler(({ url }) => { openLink(url); return { action: 'deny' } })
  created.webContents.on('will-navigate', (event) => { if (!isOwnPage(event.url)) event.preventDefault() })
  // A previewed page gets no preload, no Node and a storage of its own, whatever the element asked for.
  created.webContents.on('will-attach-webview', (event, preferences, params) => {
    delete preferences.preload
    Object.assign(preferences, { nodeIntegration: false, nodeIntegrationInSubFrames: false, contextIsolation: true, sandbox: true, webSecurity: true, plugins: false })
    if (!isWeb(params.src ?? '') || params.partition !== PREVIEW) event.preventDefault()
  })
  let timer: NodeJS.Timeout | undefined
  const remember = (): void => { clearTimeout(timer); timer = setTimeout(() => { if (!created.isDestroyed() && !created.isFullScreen()) try { writeFileAtomic(boundsFile(), JSON.stringify(created.getNormalBounds())) } catch { /* only a convenience */ } }, 400) }
  created.on('resize', remember)
  created.on('move', remember)
  created.on('closed', () => { clearTimeout(timer); if (window === created) window = null })
  void (devUrl ? created.loadURL(devUrl) : created.loadFile(pageFile))
}

const emit = (event: AppEvent): void => {
  // The Dock counts the chats that are stopped until the user answers.
  if (event.type === 'sessions') app.dock?.setBadge(String(event.sessions.filter((one) => one.status === 'waiting' && !one.archived).length || ''))
  if (window && !window.isDestroyed()) window.webContents.send('app-event', event)
}

/** For hearing a tone while choosing it. A notification carries its own, so macOS silences the two together. */
let playing: ReturnType<typeof execFile> | null = null
const playSound = (name: string): void => {
  playing?.kill()
  const file = soundFile(name)
  playing = file ? execFile('/usr/bin/afplay', [file], () => undefined) : null
}
/** Electron takes a notification away again once nothing refers to it. */
const notes: Notification[] = []

/** Resolves once macOS has taken it, or says why it didn't. */
function showNotification(note: { title: string; body: string; sessionId: string | null }, sound: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const shown = new Notification({ title: note.title, body: note.body, silent: !sound, ...(sound && existsSync(join(process.resourcesPath, `${sound}.caf`)) ? { sound: `${sound}.caf` } : {}) })
    notes.push(shown)
    if (notes.length > 30) notes.shift()
    const timer = setTimeout(resolve, 3000)
    shown.once('show', () => { clearTimeout(timer); resolve() })
    shown.once('failed', (_event, error) => { clearTimeout(timer); reject(new AppError('failed', `macOS did not show it. Check System Settings › Notifications › Evil Claude. (${error})`)) })
    shown.on('click', () => {
      if (!window) createWindow()
      window?.show()
      window?.focus()
      if (note.sessionId) emit({ type: 'show-session', sessionId: note.sessionId })
    })
    shown.show()
  })
}

function start(): void {
  const backend = new Backend({
    home: app.getPath('home'), userData: app.getPath('userData'), emit,
    trash: (path) => shell.trashItem(path),
    notify: (note) => {
      // Nothing while the app is in front: what it would say is already on screen.
      if (window?.isFocused()) return
      showNotification(note, backend.app.sound).catch(() => undefined)
    },
    appChanged: ({ openAtLogin }) => { if (app.isPackaged && app.getLoginItemSettings().openAtLogin !== openAtLogin) app.setLoginItemSettings({ openAtLogin }) },
    vault: { available: () => safeStorage.isEncryptionAvailable(), encrypt: (text) => safeStorage.encryptString(text), decrypt: (data) => safeStorage.decryptString(data) }
  })
  const stats = new StatsPage(join(app.getPath('home'), 'Documents/claude-usage'), join(app.getPath('userData'), 'stats'), app.getPath('home'))
  const dictation = new Dictation(app.isPackaged ? join(process.resourcesPath, 'dictate') : join(app.getAppPath(), 'build/dictate'), (event) => emit({ type: 'dictation', event }))
  // The tracker's page runs its own scripts, so it gets an origin of its own, away from this app's page and files, and no network.
  protocol.handle('stats', async (request) => {
    if (new URL(request.url).host !== 'page') return new Response(null, { status: 404 })
    const html = await stats.html().catch(() => null)
    return html === null ? new Response(null, { status: 404 }) : new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; base-uri 'none'; form-action 'none'" } })
  })
  protocol.handle('viewer', async (request) => {
    const path = await servedFile(new URL(request.url).pathname)
    const body = path ? await readServed(path).catch(() => null) : null
    if (!path || !body) return new Response(null, { status: 404 })
    return new Response(new Uint8Array(body), { headers: { 'content-type': MIME[extname(path).toLowerCase()] ?? 'application/octet-stream', 'cache-control': 'no-store' } })
  })
  const api: Omit<Api, 'onEvent'> = {
    ...backend.api,
    openClaude: () => toResult(() => new Promise<null>((resolve, reject) => {
      execFile('/usr/bin/open', ['-b', 'com.anthropic.claudefordesktop'], (error) => { if (error) reject(new AppError('failed', 'The Claude app could not be opened.')); else resolve(null) })
    })),
    getStats: () => toResult(() => stats.updatedAt()),
    refreshStats: () => toResult(() => stats.refresh()),
    pickFolder: () => toResult(async () => {
      const picked = await dialog.showOpenDialog(window!, { properties: ['openDirectory', 'createDirectory'] })
      return picked.canceled ? null : picked.filePaths[0] ?? null
    }),
    pickFiles: () => toResult(async () => {
      const picked = await dialog.showOpenDialog(window!, { properties: ['openFile', 'multiSelections'] })
      return Promise.all(picked.filePaths.map(async (path): Promise<Attachment> => {
        const mediaType = mediaTypeOf(path)
        const inline = mediaType.startsWith('image/') && (await stat(path)).size < 3_700_000
        return { name: basename(path), path, mediaType, ...(inline ? { dataBase64: (await readFile(path)).toString('base64') } : {}) }
      }))
    }),
    quickLook: (path) => toResult(async () => {
      if (!(await stat(path).then(() => true, () => false))) throw new AppError('invalid', 'That file no longer exists.')
      window?.previewFile(path)
      return null
    }),
    openExternal: (url) => toResult(async () => { await shell.openExternal(url); return null }),
    testNotification: () => toResult(async () => { await showNotification({ title: 'Evil Claude', body: 'Notifications work.', sessionId: null }, backend.app.sound); return null }),
    playSound: (name) => toResult(() => { playSound(name); return null }),
    startDictation: (language) => toResult(async () => {
      if (!(await systemPreferences.askForMediaAccess('microphone'))) throw new AppError('invalid', 'Evil Claude may not use the microphone. Turn it on in System Settings › Privacy & Security › Microphone.')
      dictation.start(language)
      return null
    }),
    dictationAudio: (samples) => dictation.audio(samples),
    stopDictation: (cancel) => toResult(() => { dictation.stop(cancel); return null }),
    dictationLanguages: () => toResult(() => dictation.languages()),
    saveImage: (src, name) => toResult(async () => {
      const type = /^data:([^;]+)/.exec(src)![1]!
      const extension = type === 'image/svg+xml' ? '.svg' : Object.keys(IMAGE_TYPES).find((one) => IMAGE_TYPES[one] === type) ?? '.png'
      const plain = basename(name).replace(/[/:]/g, '-') || 'image'
      const { canceled, filePath } = await dialog.showSaveDialog(window!, { defaultPath: join(app.getPath('downloads'), extname(plain).toLowerCase() === extension ? plain : `${plain}${extension}`) })
      if (canceled || !filePath) return false
      await writeFile(filePath, Buffer.from(src.slice(src.indexOf(',') + 1), 'base64'))
      return true
    }),
    // Images only: opening any other file could run it.
    openImage: (path) => toResult(async () => {
      if (mediaTypeOf(path) === 'application/octet-stream' && !/\.svg$/i.test(path)) throw new AppError('invalid', 'Only images can be opened from here.')
      const problem = await shell.openPath(path)
      if (problem) throw new AppError('failed', problem)
      return null
    }),
    saveText: (name, text) => toResult(async () => {
      const plain = basename(name).replace(/[/:]/g, '-') || 'chat'
      const { canceled, filePath } = await dialog.showSaveDialog(window!, { defaultPath: join(app.getPath('downloads'), `${plain}.md`) })
      if (canceled || !filePath) return false
      await writeFile(filePath, text)
      return true
    }),
    openInBrowser: (path) => toResult(async () => {
      if (!/\.(pdf|html?|png|jpe?g|gif|webp|svg|txt|md)$/i.test(path)) throw new AppError('invalid', 'That kind of file can only be shown in Finder.')
      const problem = await shell.openPath(path)
      if (problem) throw new AppError('failed', problem)
      return null
    }),
    showInFinder: (path) => toResult(async () => {
      if (!(await stat(path).then(() => true, () => false))) throw new AppError('invalid', 'That file no longer exists.')
      shell.showItemInFolder(path)
      return null
    })
  }

  ipcMain.handle('api', (event, method: unknown, args: unknown) => toResult(() => {
    if (!fromOwnPage(event) || !isMethod(method) || !Array.isArray(args)) throw new AppError('invalid', 'Request refused.')
    return checkArguments(method, args)
  }).then((checked) => (checked.ok ? (api[method as keyof typeof api] as (...values: unknown[]) => unknown)(...checked.value) : checked)))
  ipcMain.on('pty', (event, method: unknown, args: unknown) => {
    if (!fromOwnPage(event) || (method !== 'ptyWrite' && method !== 'ptyResize' && method !== 'dictationAudio') || !Array.isArray(args)) return
    try { (api[method] as (...values: unknown[]) => void)(...checkArguments(method, args)) } catch { /* refused */ }
  })

  // The page may write to the clipboard (copy buttons), use the microphone (dictation, never the camera), and nothing else.
  session.defaultSession.setPermissionRequestHandler((contents, permission, answer, details) => answer(permission === 'clipboard-sanitized-write'
    || (permission === 'media' && contents === window?.webContents && isOwnPage(details.requestingUrl) && 'mediaTypes' in details && details.mediaTypes?.join() === 'audio')))
  const preview = session.fromPartition(PREVIEW)
  preview.setPermissionRequestHandler((_contents, _permission, answer) => answer(false))
  preview.setPermissionCheckHandler(() => false)
  preview.on('will-download', (event) => event.preventDefault())
  app.on('web-contents-created', (_event, contents) => {
    if (contents.getType() !== 'webview') return
    // A link that wants a new window opens in the same pane.
    contents.setWindowOpenHandler(({ url }) => { if (isWeb(url)) void contents.loadURL(url).catch(() => undefined); return { action: 'deny' } })
    contents.on('will-navigate', (event) => { if (!isWeb(event.url)) event.preventDefault() })
    contents.on('will-redirect', (event) => { if (!isWeb(event.url)) event.preventDefault() })
  })
  void backend.start().catch(() => undefined)
  createWindow()
  app.on('activate', () => { if (!window) createWindow() })
  app.on('second-instance', () => { if (!window) createWindow(); window?.show(); window?.focus() })

  let stopped = false
  let stopping = false
  app.on('before-quit', (event) => {
    if (stopped) return
    event.preventDefault()
    if (stopping) return
    stopping = true
    dictation.stop(true)
    // Electron ignores a quit made while this event is still being handled, so the second one waits for the next tick.
    void backend.stop().catch(() => undefined).finally(() => setTimeout(() => { stopped = true; app.quit() }, 0))
  })
}

protocol.registerSchemesAsPrivileged([{ scheme: 'stats', privileges: { standard: true, secure: true } }, { scheme: 'viewer', privileges: { standard: true, secure: true, stream: true } }])

// One instance only: two would each think they own the same sessions.
if (app.requestSingleInstanceLock()) {
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => app.quit())
  void app.whenReady().then(start)
} else app.quit()
