// Locates the licensed test assets under assets/ (gitignored). Tests that need them
// must skip with `assetsSkipReason` when they are absent, so CI stays green.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const ROOT = resolve(import.meta.dirname, '../..');
/** Set DNA_THREE_ASSETS to an empty directory to run the suite as CI does (no licensed files). */
export const ASSETS = process.env.DNA_THREE_ASSETS ?? join(ROOT, 'assets');

/** Full head DNA, in M0-TASK.md's order of preference. */
export function findHeadDNA(): string | undefined {
  const exportDir = join(ASSETS, 'export');
  if (existsSync(exportDir)) {
    for (const name of readdirSync(exportDir).sort()) {
      const dir = join(exportDir, name);
      const head = existsSync(dir) ? readdirSync(dir).find((f) => /_Head\.dna$/i.test(f)) : undefined;
      if (head) return join(dir, head);
    }
  }
  const ada = join(ASSETS, 'dna-calibration/Ada.dna');
  return existsSync(ada) ? ada : undefined;
}

export interface Block {
  byteOffset: number;
  byteLength: number;
  shape: [number, number];
}

export interface FixtureHeader {
  format: number;
  dna: { file: string; sha256: string; bytes: number };
  upstream: { commit: string };
  config: Record<string, unknown>;
  seed: number;
  sampleCount: number;
  lods: number[];
  counts: {
    rawControls: number;
    joints: number;
    jointStride: number;
    jointOutputs: number;
    blendShapes: number;
    animatedMaps: number;
  };
  blocks: {
    inputs: Block;
    lods: Record<string, { joints: Block; blendShapes: Block; animatedMaps: Block }>;
  };
}

export interface Fixture {
  header: FixtureHeader;
  dnaPath: string;
  dnaBytes: Uint8Array;
  inputs: Float32Array;
  lod(lod: number): { joints: Float32Array; blendShapes: Float32Array; animatedMaps: Float32Array };
}

function sliceF32(bin: Buffer, b: Block): Float32Array {
  // Copy into an aligned buffer; Buffer's offset into its pool may not be 4-aligned.
  const out = new Float32Array(b.byteLength / 4);
  new Uint8Array(out.buffer).set(bin.subarray(b.byteOffset, b.byteOffset + b.byteLength));
  return out;
}

/** Loads the head DNA and its parity fixture, or returns a reason to skip. */
export function loadFixture(): Fixture | { skip: string } {
  const dnaPath = findHeadDNA();
  if (!dnaPath) {
    return { skip: 'no full head DNA under assets/ (see docs/M0-TASK.md "Before you start")' };
  }
  const stem = dnaPath.replace(/^.*\//, '').replace(/\.dna$/i, '');
  const json = join(ASSETS, 'fixtures', `${stem}.json`);
  const binPath = join(ASSETS, 'fixtures', `${stem}.bin`);
  if (!existsSync(json) || !existsSync(binPath)) {
    return { skip: `no reference fixture for ${stem}; run: pnpm reference:build && pnpm reference --dna ${dnaPath}` };
  }
  const header = JSON.parse(readFileSync(json, 'utf8')) as FixtureHeader;
  // Format 2+: reference built without FMA contraction, matching WASM arithmetic (docs/M0-REPORT.md).
  if (header.format < 2 || header.config.fpContract !== 'off') {
    throw new Error(`fixture ${stem}.json predates the -ffp-contract=off reference; run: pnpm reference:build && pnpm reference --dna ${dnaPath}`);
  }
  const dnaBytes = readFileSync(dnaPath);
  const sha = createHash('sha256').update(dnaBytes).digest('hex');
  if (sha !== header.dna.sha256) {
    throw new Error(`fixture ${stem}.json was generated from a different DNA (sha256 mismatch); regenerate it`);
  }
  const bin = readFileSync(binPath);
  const inputs = sliceF32(bin, header.blocks.inputs);
  return {
    header,
    dnaPath,
    dnaBytes: new Uint8Array(dnaBytes.buffer, dnaBytes.byteOffset, dnaBytes.byteLength),
    inputs,
    lod(lod: number) {
      const b = header.blocks.lods[String(lod)];
      if (!b) throw new Error(`fixture has no LOD ${lod}`);
      return { joints: sliceF32(bin, b.joints), blendShapes: sliceF32(bin, b.blendShapes), animatedMaps: sliceF32(bin, b.animatedMaps) };
    },
  };
}
