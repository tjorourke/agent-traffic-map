import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  // The server's CSP has no data: font source, so fonts must ship as files.
  build: { outDir: '../server/dist', emptyOutDir: true, rollupOptions: { input: { main: 'index.html', classic: 'classic.html' } }, assetsInlineLimit: (file) => (file.endsWith('.woff2') ? false : undefined) },
  // API=<backend-origin> npx vite  serves these files against the deployed server.
  server: { proxy: Object.fromEntries(['/api', '/auth', '/healthz'].map(p => [p, process.env.API || 'http://localhost:8080'])) },
})
