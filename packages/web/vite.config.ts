import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig } from 'vite';

// In dev, the LogicBoard server runs separately (default 127.0.0.1:4317); Vite proxies API + WebSocket to it.
const server = process.env.LOGICBOARD_SERVER ?? 'http://127.0.0.1:4317';

export default defineConfig({
  plugins: [react()],
  resolve: { conditions: ['@logicboard/source', ...defaultClientConditions] },
  server: {
    port: 5173,
    proxy: {
      '/api': server,
      '/ws': { target: server.replace(/^http/, 'ws'), ws: true },
    },
  },
  build: { outDir: 'dist', chunkSizeWarningLimit: 4000 },
});
