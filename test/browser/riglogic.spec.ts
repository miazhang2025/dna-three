import { mkdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, test } from '@playwright/test';
import { ROOT, loadFixture } from '../support/assets.js';
import { TOLERANCE } from '../support/compare.js';

const fixture = loadFixture();

test('SIMD build in Chromium: first 50 fixture samples match the reference; benchmark', async ({ page, browserName }) => {
  test.skip('skip' in fixture, 'skip' in fixture ? fixture.skip : '');
  if ('skip' in fixture) return;
  const dna = '/' + relative(ROOT, fixture.dnaPath);
  const fx = '/assets/fixtures/' + fixture.dnaPath.replace(/^.*\//, '').replace(/\.dna$/i, '');
  page.on('pageerror', (e) => console.error('[page]', e));
  await page.goto(`/test/browser/index.html?dna=${encodeURIComponent(dna)}&fixture=${encodeURIComponent(fx)}&samples=50&bench=10000`);
  const result = (await page.evaluate(() => (window as unknown as { __result: Promise<unknown> }).__result)) as {
    userAgent: string;
    crossOriginIsolated: boolean;
    parity: Record<string, Record<string, { maxAbs: number; nanMismatch: number; count: number }>>;
    bench: Record<string, { medianUs: number; p95Us: number }>;
  };

  mkdirSync(join(ROOT, 'test-results'), { recursive: true });
  writeFileSync(join(ROOT, 'test-results', `browser-${browserName}.json`), JSON.stringify(result, null, 2));
  console.log(`[browser] ${result.userAgent} crossOriginIsolated=${result.crossOriginIsolated}`);
  for (const [lod, outs] of Object.entries(result.parity)) {
    for (const [out, s] of Object.entries(outs)) console.log(`[browser] parity LOD ${lod} ${out.padEnd(12)} n=${s.count} maxAbs=${s.maxAbs.toExponential(3)}`);
  }
  for (const [lod, b] of Object.entries(result.bench)) {
    console.log(`[browser] evaluate() LOD ${lod}: median ${b.medianUs.toFixed(1)} µs, p95 ${b.p95Us.toFixed(1)} µs`);
  }
  for (const outs of Object.values(result.parity)) {
    for (const s of Object.values(outs)) {
      expect(s.nanMismatch).toBe(0);
      expect(s.maxAbs).toBeLessThanOrEqual(TOLERANCE);
    }
  }
});
