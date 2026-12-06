import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  build: {
    // Keep @media (min-width: ...) syntax intact for Safari iOS 15.8.8 (no MQ4 range syntax).
    cssTarget: 'safari15',
  },
  server: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: true,
    hmr: false,
  },
})
