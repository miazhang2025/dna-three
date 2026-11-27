// Tests that need no licensed assets (run in CI), plus lifecycle and DNA reader checks
// on the fixture DNA when it is present.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DNA, RigLogic, simdSupported } from '../../src/riglogic/index.js';
import { loadModule } from '../../src/riglogic/module.js';
import { findHeadDNA } from '../support/assets.js';

describe('WASM module (no assets)', () => {
  it('detects SIMD support in Node', () => {
    expect(simdSupported()).toBe(true);
  });

  for (const variant of ['simd', 'scalar'] as const) {
    it(`${variant}: rejects bytes that are not a DNA with a readable error`, async () => {
      const garbage = new Uint8Array(64).fill(7);
      await expect(RigLogic.create(garbage, { variant })).rejects.toThrow(/RigLogic\.create: failed to read DNA/);
      await expect(DNA.open(garbage, { variant })).rejects.toThrow(/DNA\.open: failed to read DNA/);
    });
  }
});

const headPath = findHeadDNA();
if (!headPath) console.warn('[riglogic] DNA tests skipped: no full head DNA under assets/');

describe.skipIf(!headPath)('with the fixture head DNA', () => {
  const bytes = headPath ? readFileSync(headPath) : new Uint8Array();

  it('DNA reader reports counts, units and axes that match RigLogic', async () => {
    const dna = await DNA.open(bytes);
    const rig = await RigLogic.create(bytes);
    try {
      expect(dna.lodCount).toBe(rig.lodCount);
      expect(dna.rawControlNames).toEqual(rig.rawControlNames);
      expect(dna.jointNames).toEqual(rig.jointNames);
      expect(dna.blendShapeNames.length).toBe(rig.blendShapeCount);
      expect(dna.animatedMapNames.length).toBe(rig.animatedMapCount);
      expect(dna.translationUnit).toBe('cm');
      expect(dna.rotationUnit).toBe('degrees');
      expect(dna.coordinateSystem).toEqual({ x: 'left', y: 'up', z: 'front' });
    } finally {
      rig.dispose();
    }
  });

  it('joint outputs are deltas: all-zero input gives all-zero joints', async () => {
    const rig = await RigLogic.create(bytes);
    try {
      expect(rig.jointStride).toBe(9);
      expect(rig.jointDeltas.length).toBe(rig.jointCount * 9);
      rig.rawControls.fill(0);
      rig.evaluate();
      expect(rig.jointDeltas.every((v) => v === 0)).toBe(true);
      expect(rig.neutralJointValues.some((v) => v !== 0)).toBe(true);
    } finally {
      rig.dispose();
    }
  });

  it('quaternion mode uses 10 values per joint and identity rotation at rest', async () => {
    const rig = await RigLogic.create(bytes, { rotationType: 'quaternion' });
    try {
      expect(rig.jointStride).toBe(10);
      rig.rawControls.fill(0);
      rig.evaluate();
      expect(rig.jointDeltas[6]).toBe(1); // qw of joint 0
    } finally {
      rig.dispose();
    }
  });

  it('LOD index lists and setLOD validation', async () => {
    const rig = await RigLogic.create(bytes);
    try {
      expect(rig.jointIndicesForLOD(0).length).toBeGreaterThan(rig.jointIndicesForLOD(1).length);
      rig.lod = 1;
      expect(rig.lod).toBe(1);
      expect(() => rig.setLOD(rig.lodCount)).toThrow(RangeError);
    } finally {
      rig.dispose();
    }
  });

  for (const variant of ['simd', 'scalar'] as const) {
    it(`${variant}: create + dispose 100 rigs does not keep growing WASM memory`, async () => {
      const mod = await loadModule({ variant });
      const cycle = async () => {
        const rig = await RigLogic.create(bytes, { variant });
        rig.evaluate();
        rig.dispose();
      };
      for (let i = 0; i < 5; i++) await cycle(); // let the heap reach its working size
      const before = mod.HEAPU8.length;
      for (let i = 0; i < 100; i++) await cycle();
      const after = mod.HEAPU8.length;
      console.log(`[lifecycle] ${variant}: heap ${before / 2 ** 20} MiB -> ${after / 2 ** 20} MiB after 100 rigs`);
      expect(after).toBe(before);
    });
  }

  it('views stay correct after another rig grows memory', async () => {
    const a = await RigLogic.create(bytes);
    const mod = await loadModule();
    const before = mod.HEAPU8.buffer;
    const extra: RigLogic[] = [];
    try {
      // Keep creating rigs until the shared memory grows.
      while (mod.HEAPU8.buffer === before && extra.length < 50) extra.push(await RigLogic.create(bytes));
      expect(mod.HEAPU8.buffer).not.toBe(before);
      a.rawControls.fill(0.5);
      a.evaluate();
      expect(a.jointDeltas.some((v) => v !== 0)).toBe(true);
    } finally {
      a.dispose();
      for (const r of extra) r.dispose();
    }
  });
});
