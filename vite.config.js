import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'
import path from 'path'
import { assertDeployEnv } from './scripts/checkDeployEnv.mjs'

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  // On Vercel: previews never use the live database, production always does.
  // Reads Vercel's own settings (process.env), not local .env files.
  if (command === 'build') assertDeployEnv(process.env)
  if (command === 'build' && env.VITE_DEV_AUTH_BYPASS === 'true') {
    throw new Error('VITE_DEV_AUTH_BYPASS=true is development-only and must not be set for production builds.')
  }

  return {
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    port: 5174,
    host: true,
  },
  }
})
