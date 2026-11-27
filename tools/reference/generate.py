"""Generate RigLogic parity fixtures from the upstream Python bindings.

Development-only tool. Nothing in the SDK depends on Python.

    pnpm reference:build              # once: build the upstream bindings
    pnpm reference --dna assets/export/Test/Test_Head.dna

Writes <out>.bin and <out>.json (default out: assets/fixtures/<dna stem>).
The fixture is derived from licensed content and must stay out of git.

Inputs: sample 0 = all zeros, sample 1 = all ones, then --count seeded random
vectors. Random values are uniform in [0, 1] for expression controls; each group
of joint-quaternion controls (<joint>.qx/qy/qz/qw, RBF inputs) gets a uniformly
random unit quaternion, since the DNA stores no ranges for raw controls and the
valid domain of those inputs is the unit sphere (docs/NOTES-openriglogic.md §8).

Binary layout (little-endian float32, all arrays row-major [sample][element]):
    inputs                                   sampleCount x rawCount
    for each LOD in header.lods:
        joints                               sampleCount x jointOutputLength
        blendShapes                          sampleCount x blendShapeCount
        animatedMaps                         sampleCount x animatedMapCount
Byte offsets for every block are in the JSON header.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import platform
import subprocess
import sys
import time
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
BINDINGS = ROOT / "native/build/python-install/lib"
UPSTREAM = ROOT / "native/vendor/OpenRigLogic"

sys.path.insert(0, str(BINDINGS))
try:
    import dna  # noqa: E402
    import riglogic  # noqa: E402
except ImportError as e:  # pragma: no cover
    sys.exit(f"Upstream Python bindings not found in {BINDINGS} ({e}). Run: pnpm reference:build")

FORMAT_VERSION = 2  # 2: reference built with -ffp-contract=off (config.fpContract)
QUAT_SUFFIXES = ("qx", "qy", "qz", "qw")

BUILD_INFO = json.loads((BINDINGS / "build-info.json").read_text()) if (BINDINGS / "build-info.json").exists() else {}
if BUILD_INFO.get("fpContract") != "off":
    sys.exit("Bindings were not built with -ffp-contract=off (no build-info.json). Rebuild: pnpm reference:build")


def load_reader(path: Path):
    layers = (
        dna.DataLayer_RBFBehavior
        | dna.DataLayer_MachineLearnedBehavior
        | dna.DataLayer_TwistSwingBehavior
        | dna.DataLayer_JointBehaviorMetadata
    )
    stream = dna.FileStream(str(path), dna.FileStream.AccessMode_Read, dna.FileStream.OpenMode_Binary)
    reader = dna.BinaryStreamReader(stream, layers)
    reader.read()
    if not dna.Status.isOk():
        sys.exit(f"Failed to read {path}: {dna.Status.get().message}")
    return stream, reader


def quaternion_groups(names: list[str]) -> list[list[int]]:
    """Index groups [qx, qy, qz, qw] for joint-quaternion raw controls."""
    by_joint: dict[str, dict[str, int]] = {}
    for i, n in enumerate(names):
        base, _, suffix = n.rpartition(".")
        if suffix in QUAT_SUFFIXES and not n.startswith("CTRL_"):
            by_joint.setdefault(base, {})[suffix] = i
    groups = []
    for joint, comps in by_joint.items():
        if set(comps) != set(QUAT_SUFFIXES):
            sys.exit(f"Incomplete quaternion control group for joint {joint!r}: {sorted(comps)}")
        groups.append([comps[s] for s in QUAT_SUFFIXES])
    return groups


def make_inputs(names: list[str], count: int, seed: int) -> tuple[np.ndarray, list[list[int]]]:
    rng = np.random.default_rng(seed)
    raw = len(names)
    groups = quaternion_groups(names)
    inputs = np.empty((count + 2, raw), dtype=np.float32)
    inputs[0] = 0.0
    inputs[1] = 1.0
    rand = rng.uniform(0.0, 1.0, size=(count, raw))
    for g in groups:
        q = rng.standard_normal(size=(count, 4))
        q /= np.linalg.norm(q, axis=1, keepdims=True)
        rand[:, g] = q
    inputs[2:] = rand.astype(np.float32)
    return inputs, groups


def git_head(path: Path) -> str:
    return subprocess.check_output(["git", "-C", str(path), "rev-parse", "HEAD"], text=True).strip()


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dna", required=True, type=Path)
    ap.add_argument("--out", type=Path, help="output path without extension")
    ap.add_argument("--count", type=int, default=1000, help="random samples (two edge cases are added)")
    ap.add_argument("--seed", type=int, default=20261126)
    ap.add_argument("--lods", default="0,1")
    args = ap.parse_args()

    dna_path: Path = args.dna.resolve()
    out: Path = (args.out or ROOT / "assets/fixtures" / dna_path.stem).resolve()
    lods = [int(x) for x in args.lods.split(",")]
    out.parent.mkdir(parents=True, exist_ok=True)

    data = dna_path.read_bytes()
    sha256 = hashlib.sha256(data).hexdigest()
    del data

    _stream, reader = load_reader(dna_path)
    names = [reader.getRawControlName(i) for i in range(reader.getRawControlCount())]

    config = riglogic.Configuration()
    config.floatingPointType = riglogic.FloatingPointType_Float  # match the WASM build explicitly
    rig = riglogic.RigLogic(reader, config)
    inst = riglogic.RigInstance(rig)
    for lod in lods:
        if lod >= rig.getLODCount():
            sys.exit(f"LOD {lod} out of range (DNA has {rig.getLODCount()})")

    inputs, groups = make_inputs(names, args.count, args.seed)
    n_samples, n_raw = inputs.shape
    assert n_raw == inst.getRawControlCount()
    n_joint = len(inst.getJointOutputs())
    n_bs = len(inst.getBlendShapeOutputs())
    n_am = len(inst.getAnimatedMapOutputs())

    blocks = [("inputs", None, inputs)]
    t0 = time.perf_counter()
    for lod in lods:
        inst.setLOD(lod)
        joints = np.empty((n_samples, n_joint), dtype=np.float32)
        bs = np.empty((n_samples, n_bs), dtype=np.float32)
        am = np.empty((n_samples, n_am), dtype=np.float32)
        for s in range(n_samples):
            row = inputs[s]
            for i in range(n_raw):
                inst.setRawControl(i, float(row[i]))
            rig.calculate(inst)
            joints[s] = inst.getJointOutputs()
            bs[s] = inst.getBlendShapeOutputs()
            am[s] = inst.getAnimatedMapOutputs()
        n_nan = int(np.isnan(joints).sum() + np.isnan(bs).sum() + np.isnan(am).sum())
        print(f"LOD {lod}: {n_samples} samples, NaN outputs: {n_nan}")
        blocks += [("joints", lod, joints), ("blendShapes", lod, bs), ("animatedMaps", lod, am)]
    elapsed = time.perf_counter() - t0

    offsets: dict[str, object] = {"lods": {}}
    pos = 0
    with open(out.with_suffix(".bin"), "wb") as f:
        for name, lod, arr in blocks:
            buf = np.ascontiguousarray(arr, dtype="<f4").tobytes()
            entry = {"byteOffset": pos, "byteLength": len(buf), "shape": list(arr.shape)}
            if lod is None:
                offsets[name] = entry
            else:
                offsets["lods"].setdefault(str(lod), {})[name] = entry  # type: ignore[union-attr]
            f.write(buf)
            pos += len(buf)

    header = {
        "format": FORMAT_VERSION,
        "dna": {"file": dna_path.name, "sha256": sha256, "bytes": dna_path.stat().st_size},
        "upstream": {"repo": "EpicGames/OpenRigLogic", "commit": git_head(UPSTREAM), "riglogic": riglogic.__name__},
        "generator": {
            "python": platform.python_version(),
            "numpy": np.__version__,
            "machine": f"{platform.system()} {platform.machine()}",
            "elapsedSeconds": round(elapsed, 1),
        },
        "config": {
            "calculationType": "AnyVector (resolves to Scalar: reference build has no SIMD options)",
            "floatingPointType": "Float",
            "fpContract": BUILD_INFO["fpContract"],
            "compiler": BUILD_INFO.get("compiler"),
            "rotationType": "EulerAngles",
            "pruningThresholds": [0.0, 0.0, 0.0],
            "dnaLayers": "RBFBehavior|MachineLearnedBehavior|TwistSwingBehavior|JointBehaviorMetadata",
        },
        "seed": args.seed,
        "sampleCount": n_samples,
        "edgeCases": {"allZeros": 0, "allOnes": 1},
        "inputRanges": {"default": [0.0, 1.0], "unitQuaternionGroups": groups},
        "lods": lods,
        "counts": {
            "rawControls": n_raw,
            "joints": n_joint // 9,
            "jointStride": 9,
            "jointOutputs": n_joint,
            "blendShapes": n_bs,
            "animatedMaps": n_am,
        },
        "blocks": offsets,
    }
    out.with_suffix(".json").write_text(json.dumps(header, indent=2) + "\n")
    print(f"Wrote {out.with_suffix('.bin')} ({pos / 2**20:.1f} MiB) and {out.with_suffix('.json')} in {elapsed:.1f}s")


if __name__ == "__main__":
    main()
