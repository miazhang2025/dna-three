# dna-three

A three.js SDK that loads characters exported from Unreal Engine's MetaHuman Creator and drives the face rig in the browser with Epic's open-source RigLogic compiled to WebAssembly.

- Design: `docs/SPEC.md` (in Chinese; it is the source of truth for scope and architecture)
- Current milestone: **M0** — see `docs/M0-TASK.md`. Work only on the current milestone. When it is done, write the report it asks for and stop.

## Ground rules

1. **Source beats spec.** `docs/SPEC.md` section 14 lists assumptions nobody has checked against the OpenRigLogic source. Before relying on any of them, read the upstream headers and docs. When the spec is wrong, fix the spec in the same change and say so in your summary. Never bend the code to match a wrong spec.
2. **No licensed assets in git.** Everything under `assets/` is gitignored and must stay that way: Fab sample content, any `.dna`, any exported character, and any file derived from them (GLB, KTX2, reference fixtures). Never paste their contents into code, tests, docs, or commit messages. Tests that need them must skip with a clear message when the files are absent.
3. **Trademarks.** "MetaHuman" and "RigLogic" are Epic trademarks. Do not use them in the package name, repo name, or exported top-level identifiers of the public brand. Descriptive use ("for MetaHuman characters", a class named `MetaHumanLoader`, a module named `riglogic`) is fine. Keep Epic's copyright notice and MIT license text alongside anything built from OpenRigLogic.
4. **Evidence before "done".** Do not report something as working without the evidence the task asks for:
   - numeric work: the comparison test output (max abs error, sample count);
   - performance: the benchmark numbers and the machine they ran on;
   - anything visual: a screenshot. If you cannot produce a screenshot, say the visual result is unverified.
   If a target is missed, report the real number. Do not loosen a tolerance or a target to make a test pass; propose the change and wait.
5. **Ask instead of guessing** when: a required asset is missing; an acceptance criterion looks unachievable; upstream's API makes a spec decision impossible; a step needs an Epic, npm, or GitHub account action.
6. **Do not publish.** No `npm publish`, no pushing tags, no making the repo public. Mia does those.

## Stack

- TypeScript (strict), ES modules only. One published package with subpath exports: `.` (CLI), `./riglogic`, `./three`, `./drivers`.
- pnpm, Vite (library mode) for builds, Vitest for unit tests, Playwright for browser tests.
- Emscripten for the WASM builds. Pin the emsdk version in `.emsdk-version` and use that exact version in CI.
- OpenRigLogic is a git submodule at `native/vendor/OpenRigLogic`, tracking the stable branch for the UE version we target (currently `5.8`) and pinned to a specific commit. Upstream publishes no tags or releases. Never edit files inside the submodule; put shims in `native/`. Always configure upstream with `READ_ONLY_SOURCE_TREE=ON`, or CMake rewrites headers inside the submodule.
- three.js is a peer dependency. Target `WebGPURenderer` and TSL node materials; the legacy `WebGLRenderer` is out of scope.
- Python is allowed only under `tools/` for development-time reference data. Nothing a user installs or runs may depend on Python.
- Use the current Node LTS. Record exact tool versions in the README when you scaffold.

## Layout

```
native/              C shim, CMake/Emscripten build, vendor/OpenRigLogic (submodule)
src/riglogic/        WASM loader + TS wrapper for RigLogic
src/dna/             WASM-backed DNA reader
src/converter/       DCC Export -> web assets (M1+)
src/three/           Loader, MHCharacter, materials (M1+)
src/drivers/         Input drivers (M4)
src/cli.ts           CLI entry (M1+)
test/                Vitest + Playwright tests
tools/reference/     Python scripts that generate reference data from upstream bindings
examples/            Demo pages
assets/              gitignored: sample DNA, exports, generated fixtures
docs/                SPEC.md, task briefs, milestone reports, notes
```

## Conventions

- Hot paths (anything called per frame) allocate nothing. Inputs and outputs are typed-array views over WASM memory; document when a view is invalidated (for example after memory growth).
- Index-based wiring between DNA, WASM outputs, and three.js objects. No per-frame string lookups.
- Public API gets TSDoc. Internal code gets comments only where the reason is not obvious from the code.
- Small commits with messages that say what changed and why. Update `docs/SPEC.md` in the same commit as any decision that changes it.

## Commands

- Install: `pnpm install`
- Build WASM: `pnpm build:wasm` (emsdk version must match `.emsdk-version`)
- Build TS: `pnpm build`; type check: `pnpm typecheck`
- Test (Vitest, includes parity when assets exist): `pnpm test`
- Browser test (Playwright, Chromium): `pnpm test:browser`
- Benchmark: `pnpm bench` (Node); Chromium numbers come from `pnpm test:browser`
- Reference data: `pnpm reference:build`, then `pnpm reference --dna <path>`
- Run as CI does (no licensed assets): `DNA_THREE_ASSETS=<empty dir> pnpm test`
