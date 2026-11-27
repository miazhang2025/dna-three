// Element-wise comparison against reference outputs. No Node imports: also used in the browser.

export interface ErrorStats {
  /** Number of values compared. */
  count: number;
  /** Max absolute error. */
  maxAbs: number;
  /** Flat index (into the concatenated samples) of the max absolute error. */
  maxAbsIndex: number;
  /** Reference and actual value at `maxAbsIndex`. */
  maxAbsExpected: number;
  maxAbsActual: number;
  /** Max relative error |a-e| / max(|e|, 1). */
  maxRel: number;
  /** Values whose absolute error exceeds 1e-7, 1e-6, 1e-5 and 1e-4. */
  above: { '1e-7': number; '1e-6': number; '1e-5': number; '1e-4': number };
  /** Values where exactly one side is NaN. */
  nanMismatch: number;
}

export function emptyStats(): ErrorStats {
  return {
    count: 0,
    maxAbs: 0,
    maxAbsIndex: -1,
    maxAbsExpected: 0,
    maxAbsActual: 0,
    maxRel: 0,
    above: { '1e-7': 0, '1e-6': 0, '1e-5': 0, '1e-4': 0 },
    nanMismatch: 0,
  };
}

/** Accumulates the error of `actual` vs `expected[offset .. offset + actual.length)` into `s`. */
export function accumulate(s: ErrorStats, actual: Float32Array, expected: Float32Array, offset: number): void {
  for (let i = 0; i < actual.length; i++) {
    const a = actual[i]!;
    const e = expected[offset + i]!;
    const aNaN = Number.isNaN(a);
    const eNaN = Number.isNaN(e);
    s.count++;
    if (aNaN || eNaN) {
      if (aNaN !== eNaN) s.nanMismatch++;
      continue;
    }
    const d = Math.abs(a - e);
    if (d > s.maxAbs) {
      s.maxAbs = d;
      s.maxAbsIndex = s.count - 1;
      s.maxAbsExpected = e;
      s.maxAbsActual = a;
    }
    const r = d / Math.max(Math.abs(e), 1);
    if (r > s.maxRel) s.maxRel = r;
    if (d > 1e-7) s.above['1e-7']++;
    if (d > 1e-6) s.above['1e-6']++;
    if (d > 1e-5) s.above['1e-5']++;
    if (d > 1e-4) s.above['1e-4']++;
  }
}

export const TOLERANCE = 1e-5;
