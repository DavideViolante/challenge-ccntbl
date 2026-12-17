import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// The API has no /api prefix; the dev server and nginx both strip it, which keeps cookies same-origin.
const apiProxy = {
  '/api': { target: process.env.API_URL ?? 'http://127.0.0.1:3000', rewrite: (path: string) => path.replace(/^\/api/, '') },
};

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { host: true, port: 5173, proxy: apiProxy },
  preview: { proxy: apiProxy },
  test: { environment: 'jsdom', setupFiles: ['./src/test/setup.ts'], globals: true, css: false },
});
