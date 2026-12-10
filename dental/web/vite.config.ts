import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Built into ../src/dashboard/web-dist so the Lambda zip (src/) carries it.
// Served by src/dashboard/next.js at /app under a CSP with no inline script or style.
export default defineConfig({
  base: '/app/',
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(import.meta.dirname, './src') } },
  build: {
    outDir: '../src/dashboard/web-dist',
    emptyOutDir: true,
    assetsInlineLimit: 0, // no data: URIs for scripts/styles
    modulePreload: { polyfill: false }, // the polyfill is an inline script
    chunkSizeWarningLimit: 900
  },
  server: {
    port: 5173,
    proxy: { '/api': 'http://localhost:8787' }
  }
});
