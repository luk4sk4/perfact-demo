import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// Una sola web (web/). Todo /api va al servidor de Node (server/), que atiende la escritura
// (corrector, reescritura, sinónimos) y pasa el resto al de investigación (Python, research/).
// `npm run dev` (scripts/dev.mjs) elige el puerto libre y lo deja en API_PORT.
const apiPort = process.env.API_PORT ?? '8787'

export default defineConfig({
  root: 'web',
  plugins: [react(), tailwindcss()],
  // Las pruebas de e2e/ son de Playwright (npm run test:e2e), no de Vitest.
  test: { root: '.', exclude: ['e2e/**', 'demo/*.spec.ts', '**/node_modules/**', '**/dist/**', 'research/**'] },
  server: {
    host: '127.0.0.1',
    port: Number(process.env.PORT ?? 5173),
    proxy: { '/api': `http://127.0.0.1:${apiPort}` },
  },
  build: { outDir: '../dist', emptyOutDir: true, chunkSizeWarningLimit: 1500 },
})
