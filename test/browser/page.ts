// Runs in Chromium under Playwright. Query params:
//   dna=<url>  fixture=<url without extension>  samples=<n>  bench=<calls>
import { RigLogic } from '../../src/riglogic/index.js';
import { type ErrorStats, accumulate, emptyStats } from '../support/compare.js';

interface Block { byteOffset: number; byteLength: number }
interface Header {
  sampleCount: number;
  lods: number[];
  counts: { rawControls: number; jointOutputs: number; blendShapes: number; animatedMaps: number };
  blocks: { inputs: Block; lods: Record<string, { joints: Block; blendShapes: Block; animatedMaps: Block }> };
}

const q = new URLSearchParams(location.search);
const log = document.getElementById('log')!;

async function run() {
  const [dna, header, bin] = await Promise.all([
    fetch(q.get('dna')!).then((r) => r.arrayBuffer()),
    fetch(`${q.get('fixture')}.json`).then((r) => r.json() as Promise<Header>),
    fetch(`${q.get('fixture')}.bin`).then((r) => r.arrayBuffer()),
  ]);
  const f32 = (b: Block) => new Float32Array(bin, b.byteOffset, b.byteLength / 4);
  const samples = Math.min(Number(q.get('samples') ?? 50), header.sampleCount);
  const benchCalls = Number(q.get('bench') ?? 10000);
  const batch = 10;

  const rig = await RigLogic.create(dna, { variant: 'simd' });
  const raw = header.counts.rawControls;
  const inputs = f32(header.blocks.inputs);
  const parity: Record<string, Record<string, ErrorStats>> = {};
  const bench: Record<string, { medianUs: number; p95Us: number; calls: number; batch: number }> = {};

  for (const lod of header.lods) {
    const ref = header.blocks.lods[String(lod)]!;
    const [rj, rb, ra] = [f32(ref.joints), f32(ref.blendShapes), f32(ref.animatedMaps)];
    const s = { joints: emptyStats(), blendShapes: emptyStats(), animatedMaps: emptyStats() };
    rig.setLOD(lod);
    for (let i = 0; i < samples; i++) {
      rig.rawControls.set(inputs.subarray(i * raw, (i + 1) * raw));
      rig.evaluate();
      accumulate(s.joints, rig.jointDeltas, rj, i * header.counts.jointOutputs);
      accumulate(s.blendShapes, rig.blendShapeWeights, rb, i * header.counts.blendShapes);
      accumulate(s.animatedMaps, rig.animatedMapWeights, ra, i * header.counts.animatedMaps);
    }
    parity[lod] = s;

    // Benchmark on a fixed random sample; warm up first.
    rig.rawControls.set(inputs.subarray(2 * raw, 3 * raw));
    for (let i = 0; i < 2000; i++) rig.evaluate();
    const per = new Float64Array(benchCalls / batch);
    for (let b = 0; b < per.length; b++) {
      const t0 = performance.now();
      for (let i = 0; i < batch; i++) rig.evaluate();
      per[b] = ((performance.now() - t0) / batch) * 1000;
    }
    per.sort();
    bench[lod] = {
      medianUs: per[Math.floor(per.length / 2)]!,
      p95Us: per[Math.floor(per.length * 0.95)]!,
      calls: benchCalls,
      batch,
    };
  }
  rig.dispose();
  const result = { userAgent: navigator.userAgent, crossOriginIsolated, samples, parity, bench };
  log.textContent = JSON.stringify(result, null, 2);
  return result;
}

(window as unknown as { __result: Promise<unknown> }).__result = run().catch((e: unknown) => {
  log.textContent = String(e);
  throw e;
});
