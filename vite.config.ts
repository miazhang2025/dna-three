import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { type Plugin, defineConfig } from 'vite';

const wasmSrc = resolve(import.meta.dirname, 'src/riglogic/wasm');

// Library mode inlines every asset as base64, which would turn the .wasm binaries into
// ~37% larger JS strings that cannot be compiled while streaming. Keep the Emscripten
// glue external instead and ship it, with the .wasm next to it, as plain files.
function emscriptenModules(): Plugin {
  return {
    name: 'dna-three:emscripten-modules',
    enforce: 'pre',
    resolveId(source) {
      if (/(^|\/)wasm\/riglogic-(simd|scalar)\.mjs$/.test(source)) {
        return { id: `./wasm/${basename(source)}`, external: true };
      }
      return null;
    },
    closeBundle() {
      const out = resolve(import.meta.dirname, 'dist/riglogic/wasm');
      mkdirSync(out, { recursive: true });
      for (const f of readdirSync(wasmSrc)) {
        if (/\.(mjs|wasm)$/.test(f)) copyFileSync(join(wasmSrc, f), join(out, f));
      }
    },
  };
}

// One entry per subpath export.
export default defineConfig({
  plugins: [emscriptenModules()],
  build: {
    target: 'es2023',
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: true,
    lib: {
      entry: { 'riglogic/index': 'src/riglogic/index.ts' },
      formats: ['es'],
    },
    rollupOptions: {
      external: [/^node:/],
    },
  },
});
