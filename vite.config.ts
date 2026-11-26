import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// The app's own UI. Tauri serves it from localhost:1420 in development and from dist/ when built.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { port: 1420, strictPort: true, watch: { ignored: ['**/src-tauri/**', '**/dist-engine/**'] } },
  build: { outDir: 'dist', emptyOutDir: true, target: 'es2022' }
})
