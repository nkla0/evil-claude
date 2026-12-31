import { contextBridge, ipcRenderer } from 'electron'
import type { Api, AppEvent } from '@shared/types'

const call = (method: string) => (...args: unknown[]): Promise<any> => ipcRenderer.invoke('api', method, args)
const METHODS = ['bootstrap', 'saveUiState', 'openSession', 'loadBefore', 'createSession', 'updateSummary', 'setConfig', 'send', 'interrupt', 'reply', 'setQueue', 'sendQueuedNow', 'refreshContext',
  'listCommands', 'suggestFiles', 'getUsage', 'getCosts', 'listTasks', 'getChatCosts', 'sendLater', 'cancelLater', 'getInbox', 'listDir', 'masterRecap', 'masterRoute', 'continueNow', 'setAutoContinue', 'getCleanup', 'scanCleanup', 'stopCleanup', 'openClaude', 'getStats', 'refreshStats', 'setMode', 'addAccount', 'submitAccountCode', 'cancelAddAccount', 'renameAccount', 'removeAccount', 'getAutoCompact', 'setAutoCompact',
  'pickFolder', 'pickFiles', 'readImage', 'quickLook', 'openExternal', 'getCliSettings', 'setCliSetting', 'saveCliSettings', 'getApp', 'setApp', 'testNotification', 'playSound', 'trimChat', 'undoTrim', 'canUndoTrim', 'summarize',
  'startDictation', 'stopDictation', 'dictationLanguages', 'loadImage', 'saveImage', 'openImage', 'showInFinder', 'fileSizes',
  'deleteSession', 'setRemoteControl', 'openFile', 'openInBrowser', 'runCommand', 'stopCommand', 'searchChats', 'gitInfo', 'createWorktree', 'saveText'] as const satisfies readonly (keyof Api)[]
type Missing = Exclude<keyof Api, (typeof METHODS)[number] | 'ptyWrite' | 'ptyResize' | 'dictationAudio' | 'onEvent'>
const complete: [Missing] extends [never] ? true : Missing = true
void complete

const api = {
  ...Object.fromEntries(METHODS.map((method) => [method, call(method)])),
  ptyWrite: (id: string, data: string) => ipcRenderer.send('pty', 'ptyWrite', [id, data]),
  ptyResize: (id: string, cols: number, rows: number) => ipcRenderer.send('pty', 'ptyResize', [id, cols, rows]),
  dictationAudio: (samples: Uint8Array) => ipcRenderer.send('pty', 'dictationAudio', [samples]),
  onEvent: (listener: (event: AppEvent) => void) => {
    const handler = (_event: unknown, event: AppEvent): void => listener(event)
    ipcRenderer.on('app-event', handler)
    return () => { ipcRenderer.removeListener('app-event', handler) }
  }
} as unknown as Api

contextBridge.exposeInMainWorld('api', api)
