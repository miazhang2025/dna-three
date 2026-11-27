import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// Dev server for the Playwright tests. Serves the repo root so the page can import
// src/ directly and fetch the (gitignored, local-only) assets/.
const root = resolve(import.meta.dirname, '../..');

export default defineConfig({
  root,
  server: {
    port: 4173,
    strictPort: true,
    fs: { allow: [root] },
    // Cross-origin isolation gives performance.now() ~5 µs resolution instead of ~100 µs.
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  optimizeDeps: { noDiscovery: true, include: [] },
});
