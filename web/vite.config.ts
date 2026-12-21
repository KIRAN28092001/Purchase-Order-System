import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// BASE_PATH lets the app live under a sub-path, e.g. /purchase-order-system/ on GitHub Pages.
export default defineConfig({
  base: process.env.BASE_PATH || '/',
  plugins: [react()],
})
