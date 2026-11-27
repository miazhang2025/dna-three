#!/bin/sh
# Builds the upstream OpenRigLogic Python bindings (development only) into
# native/build/python-install/lib, using the uv environment in tools/reference.
#
# Workarounds (details in docs/NOTES-openriglogic.md, section 6):
#   - native/python-ref/CMakeLists.txt links the modules against Python3::Module, not libpython.
#   - SWIG is pinned to 4.4.1 in pyproject.toml (4.5 removed a macro upstream uses).
#   - Python on macOS only imports .so; upstream emits .dylib, so we symlink.
#
# Floating-point contraction is disabled (-ffp-contract=off). WebAssembly has no FMA,
# so a reference whose compiler fuses a*b+c would round differently from the WASM
# build. M0 measured 2.19e-4 of such drift on a MetaHuman head (docs/M0-REPORT.md).
# The flag is recorded in build-info.json and checked by generate.py.
set -eu
root=$(cd "$(dirname "$0")/../.." && pwd)
ref="$root/tools/reference"
build="$root/native/build/python"
prefix="$root/native/build/python-install"

uv sync --project "$ref" --quiet
py="$ref/.venv/bin/python"
pyver=$("$py" -c 'import sys; print(f"{sys.version_info[0]}.{sys.version_info[1]}")')

cmake -S "$root/native/python-ref" -B "$build" -G Ninja \
  -DCMAKE_BUILD_TYPE=Release \
  -DRL_BUILD_PYTHON_WRAPPER="$pyver" \
  -DPython3_EXECUTABLE="$py" \
  -DSWIG_EXECUTABLE="$ref/.venv/bin/swig" \
  -DCMAKE_C_FLAGS="-ffp-contract=off" \
  -DCMAKE_CXX_FLAGS="-ffp-contract=off"
cmake --build "$build"
cmake --install "$build" --prefix "$prefix" >/dev/null

cd "$prefix/lib"
for mod in _py3dna _py3riglogic; do
  lib=$(ls ${mod}[0-9]*_[0-9]*_[0-9]*.dylib 2>/dev/null | grep -v '\.[0-9]*\.dylib$' | head -n 1 || true)
  if [ -n "$lib" ]; then ln -sf "$lib" "${lib%.dylib}.so"; fi
done
printf '{"fpContract": "off", "compiler": "%s"}\n' "$(c++ --version | head -n 1)" > build-info.json
echo "Python bindings installed in $prefix/lib"
