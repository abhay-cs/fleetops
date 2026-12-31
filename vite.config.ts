import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { cloudflare } from '@cloudflare/vite-plugin'
import { tanstackRouter } from '@tanstack/router-plugin/vite'

export default defineConfig({
  plugins: [
    tanstackRouter({ target: 'react', autoCodeSplitting: true, routesDirectory: './src/routes' }),
    react(),
    tailwindcss(),
    cloudflare(),
  ],
  // MapLibre v6 splits into main + worker + a shared chunk; pre-bundling the main entry desyncs it from the worker.
  optimizeDeps: { exclude: ['maplibre-gl'] },
  resolve: {
    alias: {
      // Arc installs into ./registry and imports it as "@/registry/..." (project root); app code uses "~/".
      '@': fileURLToPath(new URL('.', import.meta.url)),
      '~': fileURLToPath(new URL('./src', import.meta.url)),
      '@shared': fileURLToPath(new URL('./shared', import.meta.url)),
    },
  },
})
