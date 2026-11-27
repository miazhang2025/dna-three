# M0 — RigLogic in the browser

## Goal

Prove that Epic's RigLogic, compiled to WebAssembly, produces the same numbers in a browser as the upstream build does natively, fast enough to run every frame. Nothing is rendered in M0.

When M0 is done, this must be true and backed by a test anyone can rerun:

> Load a sample head `.dna` in Node and in a browser, feed it 1,000 seeded random control vectors, and get joint, blend shape, and animated map outputs that match the upstream Python bindings within tolerance, at under 1 ms per evaluation on a desktop.

## Before you start

M0 uses two kinds of DNA, both under `assets/` (gitignored):

- **Toy DNA** — `assets/openriglogic-sample/Sample.dna` from Fab ("OpenRigLogic Sample Content"). It has only a couple of controls and joints. Use it for fast smoke tests and while developing the shim. It does **not** count toward acceptance.
- **Full head DNA** — a complete MetaHuman head rig (several MB or more, hundreds of joints, hundreds of blend shape channels). All acceptance checks, parity and performance, run on this. Expected locations, in order of preference:
  1. `assets/export/<name>/` — Mia's own character from a UE 5.8 DCC Export (the canonical fixture once it exists);
  2. `assets/dna-calibration/Ada.dna` — the example DNA from Epic's MetaHuman-DNA-Calibration repository (`data/mh4/dna_files/`, stored in git LFS). That repository uses its own license, not MIT: read it before use, keep the file out of git, and note in the report that it is an older rig definition than a 5.8 export.

If no full head DNA is present, do steps 1–4 with the toy DNA, then stop and ask. Do not fetch DNA files from anywhere else.

When the canonical fixture appears later, regenerate the reference data and rerun the parity and benchmark tests on it.

## Steps

### 1. Read upstream first

Add OpenRigLogic as a submodule at `native/vendor/OpenRigLogic`, pinned to its latest release tag. Read its documentation and public headers before writing any code, then write `docs/NOTES-openriglogic.md` covering:

- how a DNA is loaded from memory (stream and reader types), and which data layers can be loaded or skipped;
- how a RigLogic instance is created and evaluated; what the inputs are (raw controls, GUI controls, and the mapping between them);
- the exact layout of each output: joint outputs (values per joint, order, rotation representation, units), blend shape channel outputs, animated map outputs;
- how LOD selection works at evaluation time;
- coordinate system and units used by the DNA;
- what the Python bindings expose and how upstream builds them;
- the build system options that matter for a minimal build (what can be turned off).

Then go through `docs/SPEC.md` section 14 item by item. For each assumption, write confirmed, wrong, or still unknown, with the file you checked. Fix sections 5–7 of the spec where it is wrong.

### 2. Scaffold

Set up the repo per `CLAUDE.md` (pnpm, TypeScript strict, Vite, Vitest, Playwright, `.gitignore` covering `assets/`, MIT `LICENSE`, a `THIRD_PARTY_NOTICES` file carrying Epic's notice and license). Pin emsdk in `.emsdk-version`. Add a CI workflow that builds the WASM, builds the TS, and runs the tests that do not need licensed assets.

### 3. Reference data

Under `tools/reference/`, build the upstream Python bindings the way upstream documents, and write a script that, for a given `.dna`:

- generates 1,000 raw control vectors from a fixed seed, uniformly within each control's valid range, plus two edge cases: all zeros and all ones;
- evaluates each at LOD 0 and LOD 1;
- writes inputs and all three output arrays to a compact binary fixture under `assets/fixtures/` with a small JSON header (counts, LODs, seed, upstream tag, DNA file hash).

Record how to run it in the README. The fixtures are derived from licensed content and stay out of git.

### 4. WASM build

In `native/`, write a thin C shim over the C++ API and an Emscripten build that produces:

- a SIMD build (`-msimd128`) and a non-SIMD fallback;
- ES module output that loads in both Node and browsers, single-threaded, no SharedArrayBuffer;
- no embind; export only the shim functions plus malloc/free;
- the smallest configuration that still loads a full DNA and evaluates a rig (strip what upstream lets you strip).

The shim covers: create a rig from a DNA byte buffer, destroy it, query counts (raw controls, GUI controls, joints, blend shape channels, animated maps, LODs), get pointers to the input and output buffers, map GUI controls to raw controls, evaluate at a given LOD, and read control and joint names.

Report both `.wasm` sizes, raw and gzipped.

### 5. TypeScript wrapper

`src/riglogic/`: a `RigLogic` class with an async `create(buffer)` that picks the SIMD build when the runtime supports it, typed-array views over the input and output buffers, `evaluate()`, LOD selection, name lookups, and `dispose()`. Follow the shape sketched in `docs/SPEC.md` section 6, corrected by what you learned in step 1. No allocation inside `evaluate()`.

`src/dna/`: only what M0 needs — open a DNA from an `ArrayBuffer` and read counts and names. Geometry reading belongs to M1.

### 6. Tests

- **Parity (Vitest, Node):** for every fixture sample and both LODs, compare all three outputs element-wise against the reference. Report max absolute error per output array. Run for the SIMD and the non-SIMD build.
- **Browser smoke (Playwright, Chromium):** load the SIMD build in a real page, run the first 50 fixture samples, assert the same tolerance.
- **Lifecycle:** create and dispose 100 rigs in a loop and assert WASM memory does not keep growing.
- **Benchmark:** median and p95 time of `evaluate()` over 10,000 calls at LOD 0 and LOD 1, in Node and in Chromium.
- Tests that need `assets/` skip with a clear message when it is absent, so CI stays green without licensed files.

### 7. Report

Write `docs/M0-REPORT.md`:

- upstream tag, emsdk version, Node and browser versions, machine;
- parity table: max abs error per output, per LOD, per build;
- benchmark table;
- WASM and JS sizes;
- every place the implementation deviates from the spec and why;
- anything M1 needs to know (coordinate conversion, joint space, memory-growth behaviour, surprises).

## Acceptance

| Check | Target |
| --- | --- |
| Every check below runs on a full head DNA, not `Sample.dna` | report which DNA (path, size, joint / control / blend shape counts) |
| Parity vs upstream Python bindings, all outputs, LOD 0 and 1, 1,002 samples | max abs error ≤ 1e-5 |
| `evaluate()` median, LOD 1, desktop, SIMD build | ≤ 1 ms |
| Works in Node and Chromium | both pass |
| WASM size, gzipped | report it (spec target ≤ 400 KB) |
| No licensed files tracked by git | `git ls-files` shows none |

If the 1e-5 tolerance fails only because of floating-point differences between SIMD paths or compilers, do not change the threshold. Report the measured error distribution, explain the cause, and propose a tolerance (for example a relative one). Mia decides.

## Out of scope for M0

Rendering, three.js, GLB export, textures, the converter, drivers, body DNA correctives, npm publishing. Do not start M1 when M0 passes; write the report and stop.
