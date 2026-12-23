import { defineConfig } from 'vite'
import preact from '@preact/preset-vite'

export default defineConfig(({ command }) => ({
  base: command === 'build' ? '/cyrus/' : '/',
  plugins: [preact()],
  server: {
    port: 5173,
  },
  preview: {
    port: 4173,
  },
}))
