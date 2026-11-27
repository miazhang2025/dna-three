# M0 report: RigLogic in the browser

2026-11-26

## Result

RigLogic and the DNA reader build to WebAssembly (SIMD and scalar), load a full MetaHuman head DNA in Node and in Chromium, and evaluate in **about 41 µs at LOD 1**, roughly 24× under the 1 ms target.

**Parity passes at the unchanged 1e-5 threshold**: max abs error **3.815e-6** (Node, both builds, 1,002 samples, LOD 0 and 1) and 1.907e-6 (Chromium, 50 samples). This is against the upstream Python bindings built with `-ffp-contract=off`.

The first run, against the bindings built with upstream's default flags, missed the target with 2.19e-4. The cause was floating-point contraction (FMA) in the *native reference*: WebAssembly has no FMA, so the two sides rounded differently. The tolerance was kept and the reference build changed instead (decided 2026-11-26; see [Decision](#decision)). Both runs are documented below.

| Check | Target | Result |
| --- | --- | --- |
| Checks run on a full head DNA | report which | `assets/export/Test/Test_Head.dna` (own UE 5.8 DCC Export), 51,760,941 bytes, DNA 2.5, 8 LODs, 870 joints, 263 raw / 174 GUI controls, 782 blend shape channels, 82 animated maps ✅ |
| Parity, all outputs, LOD 0 and 1, 1,002 samples | max abs ≤ 1e-5 | ✅ **3.815e-6** (reference built with `-ffp-contract=off`). The first run against the default-built reference gave 2.19e-4 |
| `evaluate()` median, LOD 1, desktop, SIMD | ≤ 1 ms | ✅ 41.1 µs in Node, 41.5 µs in Chromium |
| Works in Node and Chromium | both pass | ✅ `pnpm test`: 12/12; `pnpm test:browser`: 1/1 |
| WASM size, gzipped | report (target ≤ 400 KB) | SIMD 206,026 B, scalar 205,014 B ✅ |
| No licensed files tracked by git | `git ls-files` shows none | ✅ (checked at commit; see the end of this report) |

## Environment

| | |
| --- | --- |
| Machine | Apple M5 (4 performance + 6 efficiency cores), 24 GiB, macOS 26.6 (Darwin 25.6.0), arm64 |
| Node | 26.13.1, native arm64 |
| Browser | Chrome Headless Shell 159.0.8154.6 (Playwright 1.65.1), cross-origin isolated. The page's user agent says "Windows" because Playwright's `Desktop Chrome` preset sets one; the browser ran on the Mac above |
| Emscripten | 7.0.1 |
| Upstream | EpicGames/OpenRigLogic, branch `5.8`, commit `d3d329bbd6992ac38adc1c1b24203ceb998f75c0` (RigLogic 13.2.9-hotfix2, UE 5.8.5) |
| Reference | Upstream Python bindings, Release, Apple clang 21.0.0, `-ffp-contract=off`, Python 3.12.16, SWIG 4.4.1, NumPy 2.5.5 |

## Parity

Fixture: seed 20261126, 1,002 samples (sample 0 all zeros, sample 1 all ones, 1,000 random), evaluated at LOD 0 and LOD 1. Expression controls are uniform in [0, 1]. The 12 joint-quaternion controls feeding the RBF solver get random unit quaternions (`docs/NOTES-openriglogic.md` §8). Both sides use the upstream default `Configuration`, Euler rotations and float precision.

### Acceptance: against the reference built with `-ffp-contract=off`

Node, both WASM builds (bit-identical to each other):

| LOD | Output | Values | Max abs | > 1e-6 | > 1e-5 |
| --- | --- | --- | --- | --- | --- |
| 0 | joints | 7,845,660 | **3.815e-6** | 27 | 0 |
| 0 | blend shapes | 783,564 | 4.470e-8 | 0 | 0 |
| 0 | animated maps | 82,164 | 0 | 0 | 0 |
| 1 | joints | 7,845,660 | **3.815e-6** | 27 | 0 |
| 1 | blend shapes | 783,564 | 0 | 0 | 0 |
| 1 | animated maps | 82,164 | 0 | 0 | 0 |

Chromium, SIMD build, first 50 samples: joints 1.907e-6, blend shapes 4.47e-8 (LOD 0) and 0 (LOD 1), animated maps 0. No NaN and no NaN mismatches anywhere.

### First run: against the reference as upstream builds it by default

Node, both WASM builds. **The SIMD and scalar builds produce bit-identical outputs**, so one table covers both.

| LOD | Output | Values | Max abs | Max rel¹ | > 1e-6 | > 1e-5 | > 1e-4 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | joints | 7,845,660 | **2.193e-4** | 1.73e-4 | 92,897 | 17,854 | 74 |
| 0 | blend shapes | 783,564 | **2.618e-5** | 2.62e-5 | 3,031 | 85 | 0 |
| 0 | animated maps | 82,164 | 2.384e-7 | 2.38e-7 | 0 | 0 | 0 |
| 1 | joints | 7,845,660 | **2.110e-4** | 1.73e-4 | 81,385 | 16,383 | 54 |
| 1 | blend shapes | 783,564 | 0 | 0 | 0 | 0 | 0 |
| 1 | animated maps | 82,164 | 2.384e-7 | 2.38e-7 | 0 | 0 | 0 |

¹ |a−e| / max(|e|, 1). No NaN anywhere, and no NaN mismatches.

Chromium, SIMD build, first 50 samples: joints max 9.727e-5 (LOD 0 and 1), blend shapes 1.266e-5 (LOD 0) and 0 (LOD 1), animated maps 1.19e-7.

Distribution of the joint error (LOD 0, compared with the default reference):

- Only translation and rotation are affected. Max by attribute: tx 5.9e-5, ty 3.7e-5, tz 6.1e-5 (cm); rx 2.19e-4, ry 1.44e-4, rz 1.87e-4 (degrees); scale 0.
- 130 of 870 joints and 187 of 1,002 samples have at least one value above 1e-5. The all-zeros sample is exact.
- Where the error exceeds 1e-5, the reference value has a median magnitude of 2.57 and a maximum of 33.6. The worst cases are on the order of 10⁵ ULPs of the result, which points to cancellation in long sums rather than one rounding step.

### Cause: FMA contraction in the native reference

Apple clang at `-O3` on arm64 contracts `a*b + c` into fused multiply-add (`-ffp-contract=on`). WebAssembly has no FMA instruction (relaxed SIMD aside), so the WASM build rounds each multiply and each add separately. Rebuilding only the reference with `-ffp-contract=off` (scratch build, not committed) gives:

| LOD | Output | default ref vs no-FMA ref | WASM vs default ref | **WASM vs no-FMA ref** | bit-identical to no-FMA ref |
| --- | --- | --- | --- | --- | --- |
| 0 | joints | 2.19e-4 | 2.19e-4 | **3.81e-6** | 99.52 % |
| 0 | blend shapes | 2.62e-5 | 2.62e-5 | **4.47e-8** | 96.05 % |
| 0 | animated maps | 2.38e-7 | 2.38e-7 | **0** | 100 % |
| 1 | joints | 2.11e-4 | 2.11e-4 | **3.81e-6** | 99.55 % |
| 1 | blend shapes | 0 | 0 | 0 | 100 % |
| 1 | animated maps | 2.38e-7 | 2.38e-7 | 0 | 100 % |

So the upstream reference itself moves by 2.19e-4 depending on one compiler flag, and the WASM build matches the non-FMA reference to within 3.81e-6. In physical terms the largest discrepancy is 0.0002° of rotation and 0.6 µm of translation.

### Decision

Decided 2026-11-26. Mia delegated the choice; the reasoning is recorded here and in `docs/SPEC.md` §13.

- **The threshold stays at 1e-5 absolute.** The reference is now built with `-ffp-contract=off` (`tools/reference/build-bindings.sh`), so both sides do the same arithmetic. The bindings write `build-info.json`; `generate.py` refuses to run without it; the fixture header (format 2) records `config.fpContract: "off"`; and the tests reject older fixtures.
- **Rejected alternative:** keep the default reference and loosen joints and blend shapes to about 5e-4. That would hide real regressions of up to 50× the true WASM error.
- **Not verified:** whether UE's own runtime uses FMA. MSVC on x64 does not contract by default, and UE's x64 path is SSE without FMA, so the non-FMA reference is probably the closer match to UE. Nobody has checked.

## Benchmark

Deterministic mid-range input, 2,000 warm-up calls, then 10,000 timed calls per LOD. In Node each call is timed on its own. In Chromium each sample is a batch of 10 calls divided by 10, because even with cross-origin isolation `performance.now()` resolves only to about 5 µs.

| Runtime | Build | LOD 0 median | LOD 0 p95 | LOD 1 median | LOD 1 p95 |
| --- | --- | --- | --- | --- | --- |
| Node 26.13.1 | SIMD | 52.6 µs | 59.5 µs | **41.1 µs** | 47.0 µs |
| Node 26.13.1 | scalar | 128.6 µs | 144.2 µs | 97.2 µs | 106.6 µs |
| Chromium 159 | SIMD | 52.5 µs | 55.0 µs | **41.5 µs** | 44.0 µs |

Other timings, measured once and not benchmarked: `RigLogic.create` from the 49 MB DNA takes about 44 ms (SIMD) and 63 ms (scalar) in Node.

**The SIMD speedup comes from the compiler, not from RigLogic's SSE code.** RigLogic's hand-written SSE path compiles under Emscripten. With and without it, the `-msimd128` build ran at the same speed (LOD 1: 41.0 vs 40.9 µs) and gave bit-identical outputs, so the shipped SIMD build leaves it out (`DT_RL_SSE=OFF`, 69 KB smaller). Inside a build, `CalculationType` `AnyVector`, `SSE` and `Scalar` also measured the same.

## Sizes

| File | Raw | gzip -9 | brotli -q 11 |
| --- | --- | --- | --- |
| `riglogic-simd.wasm` | 690,414 | **206,026** | 146,749 |
| `riglogic-scalar.wasm` | 694,694 | **205,014** | 144,134 |
| `riglogic-simd.mjs` (Emscripten glue) | 10,170 | 3,306 | 2,962 |
| `riglogic/index.js` (wrapper) | 7,566 | 2,409 | 2,135 |

Both WASM builds contain RigLogic and the DNA reader together, because upstream builds them as one library. The SIMD build with RigLogic's SSE path compiled in would be 759,306 B raw (217,177 B gzip).

## Lifecycle and memory

- Creating and disposing 100 rigs, after 5 warm-up cycles, leaves the WASM heap at **119.94 MiB before and after**, for both builds.
- Loading the 49 MB DNA grows the shared heap to about 120 MiB, and WASM memory never shrinks. The DNA bytes are copied in once and freed after `RigLogic` is built, and Geometry is never parsed.
- When memory grows, every existing typed-array view is detached. The wrapper's getters notice the new buffer and rebuild their views (tested: a rig created before the growth still evaluates correctly afterwards). `evaluate()` itself never allocates.

## Deviations from the spec and the task brief

1. **The submodule is pinned to a commit on branch `5.8`, not to a release tag.** Upstream has no tags or releases. `5.8` is its "Production-Ready" branch, and each commit on it corresponds to a UE hotfix. CLAUDE.md, the spec and THIRD_PARTY_NOTICES say so.
2. **The SIMD build is `-msimd128` without RigLogic's SSE path**, for the reasons measured above. The spec's "turn on `-msimd128`" still holds; the sentence about the SSE path was corrected.
3. **The browser benchmark times batches of 10**, because of timer resolution. The test server sends COOP/COEP headers to get the finer timer.
4. **Inputs for the joint-quaternion controls are random unit quaternions**, not uniform [0, 1]. The DNA stores no ranges for raw controls, and the valid domain of these inputs is the unit sphere. The all-zeros and all-ones edge cases are applied literally, as the brief asks.
5. **Only the `xyz` rotation order is compiled in.** The shim refuses a DNA with another order and gives a clear error. This saves size; both fixture DNAs use `xyz`.
6. **The reference bindings need three workarounds** (`docs/NOTES-openriglogic.md` §6): SWIG pinned to 4.4.1, a CMake wrapper that links `Python3::Module` instead of libpython, and `.so` symlinks. The submodule is untouched.
7. **The WASM build force-includes `<type_traits>`**, because one upstream header relies on it being included transitively.
8. **CI builds the WASM and TS and runs every test, but the asset tests skip there.** Parity and benchmarks only run locally, because the assets cannot be in CI.
9. **API additions beyond spec §6:** `lod` getter and setter next to `setLOD`; `guiControls` with `mapGUIToRawControls()`; `neutralJointValues`; name arrays; `*IndicesForLOD(lod)`; options `variant`, `rotationType` and `calculationType`. `DNA.open()` returns counts, names, units and axes.
10. **`package.json` has `"private": true`** so nothing can be published by accident. Remove it at release.

The spec was corrected in `docs/SPEC.md` §5–7 and §13–14 (commit 95ec840 and this one): Y-up coordinates instead of Z-up, joint stride depending on rotation type, the actual export file names, and the new open question below.

## For M1

- **Blend shapes exist only at LOD 0** in this DNA: 782 channels at LOD 0, none at LOD 1–7. Decided 2026-11-26: v0.1 includes head LOD 0, and body stays at LOD 1–3. M1 is accepted at LOD 1 (joints only); LOD 0 and sparse morphs come in M2. Check in M1 that the Geometry layer also carries blendshape targets only on LOD 0 meshes, since M0 only looked at the behavior-layer channel mapping. Switching between LOD 0 and 1 drops every blendshape at once, so `lod: 'auto'` needs hysteresis and a short fade (spec §13 risks).
- **Coordinates:** the DNA declares x left, y up, z front, which are glTF's axis directions, with units of cm and degrees and rotation order `xyz`. Converting to glTF should only need translations × 0.01 and degrees → radians. The DNA library can also transform on load (`dna::Configuration::coordinateSystemTransformPolicy`), and that is worth trying first.
- **Joint outputs are deltas from the neutral pose** (all-zero input gives exactly 0; the neutral pose is not zero). Applying neutral + delta to the joint's local transform is the documented model. Whether Euler deltas add component-wise, as assumed, still has to be checked visually in M1.
- **`rig.bin`:** two candidates. A DNA with Geometry stripped, or `RigLogic::dump()`, which saves the optimized state and skips the optimization at load (about 44 ms today). Compare size and load time.
- **Loading cost:** the 49 MB head DNA leaves a 120 MiB heap that never shrinks. A behavior-only `rig.bin` should cut that substantially. Not measured yet.
- **The head rig includes RBF** (1 solver, 38 poses, driven by 3 neck-joint quaternions), so whatever drives the rig in M1 must write those 12 raw controls from the actual neck pose. The body DNA has 72 RBF solvers plus twist/swing; it is out of scope but loads with the same code.
- **WASM memory growth detaches views.** Code in M1 that caches `rig.jointDeltas` across a `RigLogic.create` will read stale views. Read through the getters each frame.

## Reproduce

```sh
pnpm install && pnpm build:wasm
pnpm reference:build
pnpm reference --dna assets/export/Test/Test_Head.dna
pnpm test            # parity (Node), lifecycle, DNA reader
pnpm test:browser    # parity on 50 samples + benchmark (Chromium)
pnpm bench           # Node benchmark
```

Results are written to `test-results/*.json`.
