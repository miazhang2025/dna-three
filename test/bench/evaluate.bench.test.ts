// Benchmark: median and p95 of a single evaluate() over 10,000 calls, per LOD and build.
// Run with `pnpm bench`. Needs the fixture head DNA; skips otherwise.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, platform, release, totalmem } from 'node:os';
import { join } from 'node:path';
import { it } from 'vitest';
import { RigLogic } from '../../src/riglogic/index.js';
import { ROOT, findHeadDNA } from '../support/assets.js';

const CALLS = 10_000;
const WARMUP = 2_000;
const dnaPath = findHeadDNA();

it.skipIf(!dnaPath)('evaluate() timing', async () => {
  const bytes = readFileSync(dnaPath!);
  const results: Record<string, Record<string, { medianUs: number; p95Us: number; minUs: number; calls: number }>> = {};
  for (const variant of ['simd', 'scalar'] as const) {
    const rig = await RigLogic.create(bytes, { variant });
    results[variant] = {};
    // Deterministic mid-range input (not all-zero, which takes fast paths).
    for (let i = 0; i < rig.rawControlCount; i++) rig.rawControls[i] = 0.3 + (0.4 * ((i * 7919) % 13)) / 13;
    for (const lod of [0, 1]) {
      rig.setLOD(lod);
      for (let i = 0; i < WARMUP; i++) rig.evaluate();
      const t = new Float64Array(CALLS);
      for (let i = 0; i < CALLS; i++) {
        const t0 = performance.now();
        rig.evaluate();
        t[i] = (performance.now() - t0) * 1000;
      }
      t.sort();
      results[variant][lod] = {
        medianUs: t[CALLS >> 1]!,
        p95Us: t[Math.floor(CALLS * 0.95)]!,
        minUs: t[0]!,
        calls: CALLS,
      };
      console.log(
        `[bench] node ${variant.padEnd(6)} LOD ${lod}: median ${results[variant][lod]!.medianUs.toFixed(1)} µs, ` +
          `p95 ${results[variant][lod]!.p95Us.toFixed(1)} µs`,
      );
    }
    rig.dispose();
  }
  const machine = {
    cpu: cpus()[0]?.model,
    cores: cpus().length,
    memoryGiB: totalmem() / 2 ** 30,
    os: `${platform()} ${release()}`,
    node: process.version,
    arch: process.arch,
  };
  mkdirSync(join(ROOT, 'test-results'), { recursive: true });
  writeFileSync(join(ROOT, 'test-results', 'bench-node.json'), JSON.stringify({ machine, results }, null, 2));
}, 600_000);
