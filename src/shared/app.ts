/** This app's own settings. Claude Code's are in ~/.claude/settings.json. */
export interface AppSettings {
  /** Show the chat that was open when the app was closed. */
  restoreChat: boolean
  openAtLogin: boolean
  /** Sends a short prompt to chats whose turn was cut off by quitting. Uses tokens, so it is off until asked for. */
  continueTurns: boolean
  /** Whether a chat stopped by a usage limit goes on when it resets; the last choice made on such a chat. */
  autoContinue: boolean
  /** Minutes until an idle chat's Claude process is closed; 0 = never. */
  idleMinutes: number
  /** Gives Claude its TodoWrite tool. */
  checklist: boolean
  /** Gives Claude this app's SendUserFile tool. */
  sendFiles: boolean
  notifyDone: boolean
  notifyInput: boolean
  notifyFailed: boolean
  notifyLimits: boolean
  /** A name from SOUNDS, or empty for none. */
  sound: string
  dictationLanguage: string
  dictationSends: boolean
}
export const APP_DEFAULTS: AppSettings = {
  restoreChat: true, openAtLogin: false, continueTurns: false, autoContinue: true, idleMinutes: 15, checklist: true, sendFiles: true,
  notifyDone: true, notifyInput: true, notifyFailed: true, notifyLimits: true, sound: 'Rebound',
  dictationLanguage: 'en-US', dictationSends: false
}
/** macOS's own text and notification tones that are short enough, by their folder. Its other set, in System/Library/Sounds, is for errors. */
const TONES: Record<string, string[]> = {
  EncoreInfinitum: ['Antic', 'Cheers', 'Droplet', 'Milestone', 'Passage', 'Portal', 'Rattle', 'Rebound', 'Slide'],
  Modern: ['Aurora', 'Bamboo', 'Circles', 'Complete', 'Hello', 'Input', 'Keys', 'Popcorn', 'Pulse', 'Synth'],
  Classic: ['Bell', 'Bloom', 'Calypso', 'Ding', 'Electronic', 'Glass', 'Swish', 'Swoosh', 'Tri-Tone', 'Tweet']
}
export const SOUNDS = Object.values(TONES).flat().sort()
export function soundFile(name: string): string | null {
  const folder = Object.keys(TONES).find((one) => TONES[one]!.includes(name))
  return folder ? `/System/Library/PrivateFrameworks/ToneLibrary.framework/Versions/A/Resources/AlertTones/${folder}/${name}${folder === 'EncoreInfinitum' ? '-EncoreInfinitum.caf' : '.m4r'}` : null
}
export const IDLE_CHOICES = [5, 15, 30, 60, 0]

/** The app's tool as Claude sees it, and the desktop app's own, which older chats may hold. */
export const isSendFile = (name: string): boolean => name === 'SendUserFile' || name === 'mcp__app__SendUserFile'
