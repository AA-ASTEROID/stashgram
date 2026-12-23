import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  main: {
    build: { externalizeDeps: false },
    resolve: { alias: { 'better-sqlite3': fileURLToPath(new URL('./src/main/no-sqlite.ts', import.meta.url)) } },
  },
  preload: {
    build: { externalizeDeps: false, rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } },
  },
  renderer: { plugins: [react()] },
})
