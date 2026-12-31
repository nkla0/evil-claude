import { createRoot } from 'react-dom/client'
import '@xterm/xterm/css/xterm.css'
import './styles.css'
import { setApi } from './api'
import { App } from './App'

async function start(): Promise<void> {
  if (window.api) setApi(window.api, false)
  else setApi((await import('./mock/mockApi')).createMockApi(), true)
  createRoot(document.getElementById('root')!).render(<App />)
}
void start()
