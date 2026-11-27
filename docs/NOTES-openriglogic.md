# OpenRigLogic — implementation notes

Upstream: `native/vendor/OpenRigLogic`, branch `5.8`, commit `d3d329bb` ("Import RigLogic v13.2.9-hotfix2 (UE5.8.5) snapshot"). `RL_VERSION` in the root `CMakeLists.txt` is 13.2.9.

Everything below was checked against that commit. Paths are relative to the submodule root. Facts about the fixture DNA come from loading `assets/export/Test/Test_Head.dna` through the upstream Python bindings. Only aggregate metadata (counts, units, axes) is recorded here.

## 0. Versioning: there are no release tags

The repository has no tags and no GitHub releases. `README.md` § "Branching and release strategy" describes "live main, frozen stable": `main` is experimental, and numbered branches such as `5.8` are "Production-Ready" snapshots that only receive hotfixes. Each commit on `5.8` imports one RigLogic version that matches a UE hotfix.

Decision: the submodule tracks branch `5.8` and is pinned to a commit. This replaces "pinned to a release tag" in `CLAUDE.md` and `M0-TASK.md`. `main` (v13.5.x) is ahead of any shipped UE and is not used.

## 1. Loading a DNA from memory

- Stream: `trio::MemoryStream::create(size)` (`include/trio/streams/MemoryStream.h`), then write the bytes in. There is no factory that wraps an existing buffer, so loading costs one copy of the bytes.
- Reader: `dna::BinaryStreamReader::create(stream, DataLayer layer, UnknownLayerPolicy, maxLOD, minLOD)` or `create(stream, const dna::Configuration&)` (`include/dna/BinaryStreamReader.h`). Call `read()`, then check `sc::Status::isOk()`; errors are reported through the global `Status`, not through exceptions.
- Data layers (`include/dna/Configuration.h`, `enum class DataLayer`). Each one implies the layers it depends on:

  | Layer | Implies | Needed by RigLogic |
  | --- | --- | --- |
  | `Descriptor` | — | yes |
  | `Definition` | Descriptor | yes |
  | `Behavior` | Definition | yes |
  | `RBFBehavior` | Behavior | yes, if the DNA has RBF solvers (the fixture head has 1) |
  | `MachineLearnedBehavior` | Definition | yes, if present (fixture: 0 ML controls) |
  | `TwistSwingBehavior` | Definition | yes, if present (fixture head: 0; body: 8 twists, 8 swings) |
  | `JointBehaviorMetadata` | Definition | per-joint metadata such as rotation representation |
  | `Geometry` | Definition | **no** |
  | `GeometryWithoutBlendShapes` | Definition | **no** |

  For RigLogic, load `RBFBehavior | MachineLearnedBehavior | TwistSwingBehavior | JointBehaviorMetadata` and skip `Geometry`. Geometry is most of a head DNA's size.
- `dna::Configuration` can also select LODs (`lods`, `maxLOD`, `minLOD`) and transform the coordinate system on load (`coordinateSystemTransformPolicy`, `coordinateSystem`, `rotationSequence`, `rotationSign`, `faceWindingOrder`). M0 uses `Preserve` on both the reference and the WASM side. M1 should look at `Transform` before writing its own conversion.
- `RigLogic::create(reader, ...)` copies and optimizes everything it needs. After that the reader, the stream and the source bytes can be freed.

## 2. Creating and evaluating a rig

`include/riglogic/riglogic/RigLogic.h`, `RigInstance.h`, `Configuration.h`. Usage is in `examples/Basic.cpp`.

- `rl4::RigLogic::create(reader, Configuration, memRes)` builds the optimized, stateless rig, and `destroy` frees it. One `RigLogic` can drive any number of `RigInstance`s.
- `rl4::RigInstance::create(rigLogic, memRes)` holds the per-character state: control values, the current LOD and the output buffers.
- Inputs:
  - **Raw controls**: `RigInstance::getRawControlValues()` returns a writable `ArrayView<float>`, the rig's real input vector.
  - **GUI controls**: `getGUIControlValues()`, the faceboard controls. `RigLogic::mapGUIToRawControls(instance)` writes raw values from GUI values, and `mapRawToGUIControls` does the reverse. Both are methods on `RigLogic` that take the instance. They are not free functions as the spec implied.
  - PSD, RBF and ML controls are derived during `calculate()` and are read-only from outside.
- `RigLogic::calculate(instance)` runs, in order: raw → PSD/RBF/ML controls → joints → blend shapes → animated maps. Partial evaluators (`calculateJoints`, `calculateBlendShapes` and others) also exist.
- `RigLogic::dump(stream)` and `RigLogic::restore(stream)` serialize the *optimized* rig state, which skips the optimization step at load time. This is a candidate format for the runtime `rig.bin` (see §8).

### `rl4::Configuration` defaults that matter

| Field | Default | Note |
| --- | --- | --- |
| `calculationType` | `AnyVector` | Picks the best vector path compiled in; falls back to `Scalar` |
| `floatingPointType` | `HalfFloat` | Only takes effect if built with `RL_BUILD_WITH_HALF_FLOATS`; otherwise float |
| `rotationType` | `EulerAngles` (3) | `Quaternions` (4) changes the joint output stride |
| `load*` | all `true` | Joints, blend shapes, animated maps, ML, RBF, twist-swing |
| `*PruningThreshold` | `0.0` | Non-zero values change outputs |

Parity requires the reference and the WASM build to use the same configuration. M0 uses the defaults, builds without half floats, and records the configuration in the fixture header.

## 3. Output layouts

Source: `src/riglogic/joints/JointsFactory.cpp` (`copyNeutralValues`, `copyVariableAttributeIndices`) and `src/riglogic/joints/cpu/CPUJointsOutputInstance.cpp`.

- **Joints**: `RigInstance::getJointOutputs()` returns `jointCount × stride` floats, with `stride = translationType + rotationType + scaleType`.
  - Euler (default): stride 9, `[tx ty tz rx ry rz sx sy sz]`.
  - Quaternions: stride 10, `[tx ty tz qx qy qz qw sx sy sz]`.
  - The values are **deltas from the neutral pose**. Before each evaluation the buffer resets to zeros (and identity quaternions), and with an all-zero input every joint output is exactly 0, which was checked on the fixture. Neutral values come separately from `RigLogic::getNeutralJointValues()` in the same layout.
  - Translation is in the DNA's translation unit and Euler rotation in the DNA's rotation unit; RigLogic converts neither. The rotation sequence and signs come from the DNA descriptor (`getRotationSequence`, `getRotationSign`).
  - The buffer covers *all* joints at every LOD. Joints outside the current LOD are simply not written. `getJointIndicesForLOD(lod)` lists the driven joints.
- **Blend shapes**: `getBlendShapeOutputs()` gives one weight per blend shape channel, in DNA channel order.
- **Animated maps**: `getAnimatedMapOutputs()` gives one value per animated map, in DNA order.

## 4. LOD

`RigInstance::setLOD(lod)` and `getLOD()` are state on the instance; `calculate()` uses the current LOD. LOD 0 is the most detailed. `RigLogic::get{Joint,BlendShapeChannel,AnimatedMap}IndicesForLOD(lod)` list what is evaluated at each LOD.

## 5. Coordinate system and units

These are stored per DNA in the descriptor (`DescriptorReader::getTranslationUnit`, `getRotationUnit`, `getCoordinateSystem`). They are not a library constant. The fixture head and body DNA declare:

- translation in **cm**, rotation in **degrees**;
- axes **x = left, y = up, z = front**, which is Y-up and has the same axis directions as glTF (+Y up, +Z forward, +X left). The only difference from glTF is the unit (cm vs m).
- rotation sequence `xyz`, all signs positive.

## 6. Python bindings

- They are built with SWIG from `python/dna/DNA.i` and `python/riglogic/RigLogic.i`, through `-DRL_BUILD_PYTHON_WRAPPER=<exact python version>` on the root CMake project. They expose readers, writers, streams, `RigLogic`, `RigInstance` and `Configuration`. Array getters return Python sequences.
- Upstream CI (`.github/workflows/cmake-multi-platform.yml`) does not build the bindings, so no SWIG version is documented. Two problems came up on macOS arm64, and both are fixed in our own files:
  1. **SWIG ≥ 4.5 fails** (`SWIG_EXPAND_AND_QUOTE_STRING` was removed). SWIG 4.4.1 works and is pinned in `tools/reference/pyproject.toml`.
  2. **Upstream links the modules against libpython** (`Python3::Python`). With a statically linked interpreter (uv's python-build-standalone) the module segfaults on import. `native/python-ref/CMakeLists.txt` aliases `Python3::Python` to `Python3::Module` before adding the submodule.
  3. The modules are produced as `.dylib`, and Python on macOS only imports `.so`. The reference build adds `.so` symlinks after install.
- The reference build uses upstream defaults with no SIMD options, so `AnyVector` resolves to the **Scalar** path. Upstream's NEON option passes `-mfpu=neon`, which is an ARM32 flag.
- The reference is compiled with `-ffp-contract=off`. Apple clang fuses `a*b+c` into FMA by default; WebAssembly has no FMA. With contraction on, the reference drifts by up to 2.19e-4 on the fixture head, purely from rounding (`docs/M0-REPORT.md`).

## 7. Build options for a minimal build

From the root `CMakeLists.txt`:

- `READ_ONLY_SOURCE_TREE=ON`. **Required.** Without it, configuring rewrites `include/riglogic/Defs.h` and `include/riglogic/version/Version.h` inside the submodule.
- `RL_BUILD_TESTS=OFF`, `RL_BUILD_BENCHMARKS=OFF`, `RL_BUILD_EXAMPLES=OFF`. Tests and benchmarks fetch GoogleTest and Google Benchmark from the network.
- `RL_BUILD_WITH_{XYZ,XZY,YXZ,YZX,ZXY,ZYX}_ROTATION_ORDER`. All default ON. Only the order the DNA uses (`xyz`) is needed, and the comments say the others only cost binary size.
- SIMD: `RL_BUILD_WITH_SSE` (adds `-msse4.2`), `RL_BUILD_WITH_AVX`, `RL_BUILD_WITH_NEON`, and `RL_BUILD_WITH_HALF_FLOATS`. Runtime CPU detection (`src/trimd/Platform.h`) uses cpuid or sysctl and does not exist in WASM, so it has to be disabled with `RL_DISABLE_RUNTIME_FEATURE_DETECTION=ON`. `src/trimd/SSE.h` includes `<immintrin.h>`, which Emscripten maps to WASM SIMD128, and the SSE path does compile that way. Measured in M0 (`docs/M0-REPORT.md`): with `-msimd128` the SSE path gives no speedup over compiler auto-vectorization of the scalar path, and outputs are bit-identical, while the module is about 69 KB larger. The SIMD build therefore uses `-msimd128` without `RL_BUILD_WITH_SSE` (`native/CMakeLists.txt`, option `DT_RL_SSE`).
- Emscripten's libc++ does not provide `<type_traits>` transitively the way Apple's does, and `include/pma/ScopedPtr.h` uses `std::remove_pointer` without including it. The WASM build force-includes it (`-include type_traits`) instead of patching the submodule.
- Everything (dna, riglogic, pma, trio, terse, trimd, status, tdm) compiles into one static library, `riglogic4`. There is no separate DNA library target.

## 8. Fixture facts

`assets/export/Test/Test_Head.dna`, about 49 MB, DNA file format generation 2, version 5:

| | Count |
| --- | --- |
| LODs | 8 |
| Joints | 870 (840 driven at LOD 0) |
| Raw controls | 263 = 251 `CTRL_expressions.*` + 12 joint-quaternion components (3 joints × qx/qy/qz/qw) |
| GUI controls | 174 |
| PSD controls | 545 |
| RBF solvers / poses | 1 / 38 (inputs are the 12 quaternion raw controls) |
| ML controls, twist/swing | 0, 0 |
| Blend shape channels | 782 |
| Animated maps | 82 |
| Joint output length | 7830 = 870 × 9 |

Per LOD (joints / blend shape channels / animated maps):

| LOD | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Joints | 840 | 617 | 413 | 301 | 84 | 70 | 41 | 26 |
| Blend shapes | 782 | **0** | 0 | 0 | 0 | 0 | 0 | 0 |
| Animated maps | 82 | 82 | 0 | 0 | 0 | 0 | 0 | 0 |

**Blend shapes exist only at LOD 0**, and the spec's v0.1 scope excludes LOD 0. See spec §13 for the open question.

`Test_Body.dna` (file format 2.8, 4 LODs, 342 joints, 176 raw controls, 72 RBF solvers, 8 twists and 8 swings, no blend shapes) is out of scope for M0.

### Valid ranges for random inputs

The DNA stores no ranges for raw controls. Ranges for the reference generator:

- `CTRL_expressions.*`: [0, 1]. Every GUI→raw mapping writes values in [0, 1] (`getGUIToRawToValues` min 0, max 1).
- Joint-quaternion inputs to the RBF solver (one group of 4 per joint): their valid domain is unit quaternions, not a box, so each group gets a seeded random unit quaternion.
- The edge cases all-zeros and all-ones are applied literally to every raw control, as `M0-TASK.md` asks, even though (0,0,0,0) and (1,1,1,1) are not unit quaternions.
