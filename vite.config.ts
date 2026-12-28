import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const port = Number(process.env.AGENTBOARD_PORT || 7420);

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': `http://127.0.0.1:${port}`,
      '/ws': { target: `ws://127.0.0.1:${port}`, ws: true },
    },
  },
  // The browser bundle contains other people's code, so ship their licenses with it.
  build: { outDir: 'dist', license: { fileName: 'THIRD_PARTY_LICENSES.md' }, chunkSizeWarningLimit: 4000 },
});
