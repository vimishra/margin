import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// In `npm run dev` the Rust server answers the API, the notes' files and the guides (scripts/dev.mjs).
const api = `http://127.0.0.1:${process.env.MARGIN_API_PORT || 4322}`

export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist', chunkSizeWarningLimit: 2000 },
  server: { proxy: { '/api': api, '/files': api, '/docs': api } },
})
