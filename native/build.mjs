#!/usr/bin/env node
// Builds the RigLogic WASM modules (SIMD + scalar) with the pinned emsdk.
//
// Finds Emscripten via, in order: `emcc` on PATH, $EMSDK, ~/.local/opt/emsdk.
// Fails if `emcc --version` does not match .emsdk-version.
// Output: src/riglogic/wasm/riglogic-{simd,scalar}.{mjs,wasm}
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const wanted = readFileSync(join(root, '.emsdk-version'), 'utf8').trim();

function findEmsdkEnv() {
  const which = (cmd) => {
    try {
      return execFileSync('sh', ['-c', `command -v ${cmd}`], { encoding: 'utf8' }).trim();
    } catch {
      return '';
    }
  };
  if (which('emcc')) return { ...process.env };
  for (const dir of [process.env.EMSDK, join(homedir(), '.local/opt/emsdk')]) {
    if (!dir) continue;
    const upstream = join(dir, 'upstream/emscripten');
    if (existsSync(join(upstream, 'emcc'))) {
      const env = {
        ...process.env,
        EMSDK: dir,
        PATH: `${upstream}:${join(dir, 'upstream/bin')}:${process.env.PATH}`,
      };
      // emcc runs on whatever python3 is first on PATH unless EMSDK_PYTHON is set;
      // prefer the Python that emsdk installed for itself.
      if (!env.EMSDK_PYTHON) {
        const pyRoot = join(dir, 'python');
        const bundled = existsSync(pyRoot)
          ? readdirSync(pyRoot).map((v) => join(pyRoot, v, 'bin/python3')).find((p) => existsSync(p))
          : undefined;
        if (bundled) env.EMSDK_PYTHON = bundled;
      }
      return env;
    }
  }
  throw new Error('Emscripten not found. Install emsdk ' + wanted + ' (see README) or put emcc on PATH.');
}

const env = findEmsdkEnv();
const version = execFileSync('emcc', ['--version'], { env, encoding: 'utf8' }).split('\n')[0] ?? '';
if (!version.includes(` ${wanted} `)) {
  throw new Error(`emcc version mismatch: want ${wanted}, got "${version}"`);
}

const outDir = join(root, 'src/riglogic/wasm');
mkdirSync(outDir, { recursive: true });

const only = process.argv[2]; // optional: "simd" | "scalar"
for (const variant of ['simd', 'scalar']) {
  if (only && only !== variant) continue;
  const buildDir = join(root, 'native/build', `wasm-${variant}`);
  const name = `riglogic-${variant}`;
  const run = (cmd, args) => execFileSync(cmd, args, { env, stdio: 'inherit', cwd: root });
  console.log(`\n== ${name}`);
  run('emcmake', [
    'cmake', '-S', 'native', '-B', buildDir, '-G', 'Ninja',
    '-DCMAKE_BUILD_TYPE=Release',
    `-DDT_SIMD=${variant === 'simd' ? 'ON' : 'OFF'}`,
    `-DDT_OUTPUT_NAME=${name}`,
  ]);
  run('cmake', ['--build', buildDir]);
  for (const ext of ['mjs', 'wasm']) {
    copyFileSync(join(buildDir, `${name}.${ext}`), join(outDir, `${name}.${ext}`));
  }
  // Type declaration for the Emscripten factory; the module shape lives in src/riglogic/module.ts.
  writeFileSync(
    join(outDir, `${name}.d.mts`),
    "import type { ModuleFactory } from '../module.js';\ndeclare const factory: ModuleFactory;\nexport default factory;\n",
  );
  console.log(`${name}.wasm: ${statSync(join(outDir, `${name}.wasm`)).size} bytes`);
}
