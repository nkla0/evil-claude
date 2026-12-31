/** The few types busy-clawd's files take from Claude Code. */
declare module 'claude-code' {
  export interface PluginState {}
  export interface ClientPointerEvent { type: 'down' | 'up' | 'move'; button?: 'left' | 'right' | 'middle'; x: number; y: number; fine?: { x: number; y: number } }
  export interface EngineInterface { clock: { after(ms: number, then: () => void): { cancel(): void }; now(): Promise<number> } }
}
