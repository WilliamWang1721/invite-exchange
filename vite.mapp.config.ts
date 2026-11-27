// LINUX DO 微应用打包：npm run build:mapp（见 README「LINUX DO 微应用」）
import path from 'node:path'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

const site = (process.env.MAPP_SITE || 'https://exchange.fshark.cloud').replace(/\/+$/, '')

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@': path.resolve(__dirname, './src') },
  },
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
    'import.meta.env.VITE_MAPP': JSON.stringify('1'),
    'import.meta.env.VITE_MAPP_SITE': JSON.stringify(site),
  },
  publicDir: false,
  build: {
    outDir: 'dist/mapp/web',
    emptyOutDir: true,
    target: 'es2022',
    cssCodeSplit: false,
    lib: {
      entry: path.resolve(__dirname, './src/mapp-main.tsx'),
      name: 'InviteExchange',
      formats: ['iife'],
      fileName: () => 'app.js',
      cssFileName: 'app',
    },
  },
})
