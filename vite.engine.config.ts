import { defineConfig } from 'vite'

// The script injected into Spotify's web player. One self-contained file, embedded into the Rust binary.
export default defineConfig({
  build: {
    outDir: 'dist-engine',
    emptyOutDir: true,
    target: 'es2022',
    minify: false,
    lib: { entry: 'src/engine/index.ts', formats: ['iife'], name: 'RustifyEngine', fileName: () => 'engine.js' }
  }
})
