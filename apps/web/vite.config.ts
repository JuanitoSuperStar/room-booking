import { existsSync, readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const envFile = new URL('../../.env', import.meta.url)
const env = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {}
const apiPort = process.env.PORT ?? env.PORT ?? process.env.APP_PORT ?? env.APP_PORT ?? '3000'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: { '/api': `http://127.0.0.1:${apiPort}` },
  },
})
