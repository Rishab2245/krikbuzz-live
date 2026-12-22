import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

// The scorecard maths is shared with the server (server/src/cricket) so the client
// renders exactly what the API would compute.
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { '@cricket': path.resolve(__dirname, '../server/src/cricket') },
  },
  server: {
    port: 5173,
    fs: { allow: ['..'] },
    proxy: {
      '/api': 'http://localhost:4000',
      '/ws': { target: 'ws://localhost:4000', ws: true },
    },
  },
});
