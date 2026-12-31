// Runs the renderer alone in a browser with the mock Api (electron-vite ignores this file).
import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  root: import.meta.dirname,
  resolve: { alias: { '@shared': resolve(import.meta.dirname, '../shared') } },
  plugins: [react()],
  build: { outDir: '/private/tmp/claude-502/s/392504901536/scratchpad/ui/dist', emptyOutDir: true }
})
