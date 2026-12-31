import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

const alias = { '@shared': resolve('src/shared') }
export default defineConfig({
  main: { resolve: { alias }, build: { rollupOptions: { external: ['node-pty'] } } },
  // Sandboxed preloads must be CommonJS.
  preload: { resolve: { alias }, build: { rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } } },
  renderer: { resolve: { alias }, plugins: [react()] }
})
