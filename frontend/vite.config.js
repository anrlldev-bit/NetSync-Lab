import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Dev server stays on localhost: it proxies to the node, so exposing it would let the LAN control this laptop.
const node = { target: 'http://127.0.0.1:8765', changeOrigin: true };

export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/events': node, '/cmd': node } },
});
