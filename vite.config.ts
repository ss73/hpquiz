import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// base './' so the built app works from any sub-path (e.g. GitHub Pages) or a local folder
export default defineConfig({
  base: './',
  plugins: [react()],
  // own port so it doesn't collide with other Vite projects on 5173
  server: { port: 5317, strictPort: true },
  preview: { port: 4317, strictPort: true },
})
