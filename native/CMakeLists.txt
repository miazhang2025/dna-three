# Emscripten build of OpenRigLogic + the dna-three C shim.
#
# Configure with emcmake, one build directory per variant (native/build.mjs does this):
#   DT_SIMD=ON   -> -msimd128: the compiler auto-vectorizes RigLogic's scalar path
#   DT_SIMD=OFF  -> scalar fallback, no SIMD instructions
#
# DT_RL_SSE=ON additionally compiles RigLogic's hand-written SSE path (Emscripten maps
# SSE intrinsics to SIMD128). Measured in M0 (docs/M0-REPORT.md): same speed and
# bit-identical outputs as auto-vectorization alone, but ~69 KB larger, so it is off.
cmake_minimum_required(VERSION 3.15)
project(dna_three_wasm LANGUAGES C CXX)

if(NOT EMSCRIPTEN)
    message(FATAL_ERROR "Configure with emcmake (Emscripten toolchain).")
endif()

option(DT_SIMD "Build the WASM SIMD variant" ON)
option(DT_RL_SSE "Also compile RigLogic's SSE code path in the SIMD variant" OFF)
set(DT_OUTPUT_NAME "riglogic" CACHE STRING "Base name of the emitted .mjs/.wasm")

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# Flags for upstream and the shim. Upstream uses no exceptions and no RTTI.
set(DT_COMPILE_FLAGS -O3 -flto -fno-exceptions -fno-rtti)
if(DT_SIMD)
    list(APPEND DT_COMPILE_FLAGS -msimd128)
endif()
add_compile_options(${DT_COMPILE_FLAGS})
# Upstream headers rely on transitive standard-library includes that Emscripten's
# libc++ does not provide (e.g. pma/ScopedPtr.h uses std::remove_pointer without
# <type_traits>). Force-include them instead of patching the submodule.
add_compile_options("$<$<COMPILE_LANGUAGE:CXX>:SHELL:-include type_traits>")

# ---- Upstream (submodule is read-only) ----
set(READ_ONLY_SOURCE_TREE ON CACHE BOOL "" FORCE)
set(RL_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(RL_BUILD_BENCHMARKS OFF CACHE BOOL "" FORCE)
set(RL_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(RL_BUILD_PYTHON_WRAPPER "" CACHE STRING "" FORCE)
# WASM has no cpuid/sysctl; the feature set is fixed at compile time.
set(RL_DISABLE_RUNTIME_FEATURE_DETECTION ON CACHE BOOL "" FORCE)
set(RL_BUILD_WITH_HALF_FLOATS OFF CACHE BOOL "" FORCE)
set(RL_BUILD_WITH_AVX OFF CACHE BOOL "" FORCE)
set(RL_BUILD_WITH_NEON OFF CACHE BOOL "" FORCE)
if(DT_SIMD AND DT_RL_SSE)
    set(RL_BUILD_WITH_SSE ON CACHE BOOL "" FORCE)
else()
    set(RL_BUILD_WITH_SSE OFF CACHE BOOL "" FORCE)
endif()
# MetaHuman DNAs use xyz (checked at load time by the shim). Other orders cost size only.
set(RL_BUILD_WITH_XYZ_ROTATION_ORDER ON CACHE BOOL "" FORCE)
foreach(order XZY YXZ YZX ZXY ZYX)
    set(RL_BUILD_WITH_${order}_ROTATION_ORDER OFF CACHE BOOL "" FORCE)
endforeach()

add_subdirectory(vendor/OpenRigLogic ${CMAKE_CURRENT_BINARY_DIR}/openriglogic EXCLUDE_FROM_ALL)

# ---- Shim + module ----
add_executable(dt_module src/shim.cpp)
target_link_libraries(dt_module PRIVATE riglogic4)
set_target_properties(dt_module PROPERTIES OUTPUT_NAME ${DT_OUTPUT_NAME} SUFFIX ".mjs")

set(DT_EXPORTS
    _malloc _free _dt_last_error
    _dt_rig_create _dt_rig_destroy
    _dt_rig_lod_count _dt_rig_raw_control_count _dt_rig_gui_control_count _dt_rig_joint_count _dt_rig_joint_stride
    _dt_rig_joint_output_length _dt_rig_blend_shape_count _dt_rig_animated_map_count
    _dt_rig_raw_controls _dt_rig_gui_controls _dt_rig_joint_outputs _dt_rig_blend_shape_outputs
    _dt_rig_animated_map_outputs _dt_rig_neutral_joint_values
    _dt_rig_joint_indices_for_lod _dt_rig_blend_shape_indices_for_lod _dt_rig_animated_map_indices_for_lod
    _dt_rig_get_lod _dt_rig_set_lod _dt_rig_map_gui_to_raw _dt_rig_evaluate
    _dt_rig_raw_control_name _dt_rig_gui_control_name _dt_rig_joint_name _dt_rig_blend_shape_name _dt_rig_animated_map_name
    _dt_dna_open _dt_dna_close
    _dt_dna_file_format_generation _dt_dna_file_format_version _dt_dna_lod_count
    _dt_dna_raw_control_count _dt_dna_gui_control_count _dt_dna_joint_count _dt_dna_blend_shape_count
    _dt_dna_animated_map_count _dt_dna_mesh_count
    _dt_dna_translation_unit _dt_dna_rotation_unit _dt_dna_coordinate_system
    _dt_dna_raw_control_name _dt_dna_gui_control_name _dt_dna_joint_name _dt_dna_blend_shape_name _dt_dna_animated_map_name)
list(JOIN DT_EXPORTS "," DT_EXPORTS_CSV)

target_link_options(dt_module PRIVATE
    ${DT_COMPILE_FLAGS}
    -sMODULARIZE=1
    -sEXPORT_ES6=1
    -sEXPORT_NAME=createRigLogicModule
    -sENVIRONMENT=web,worker,node
    -sFILESYSTEM=0
    -sALLOW_MEMORY_GROWTH=1
    -sINITIAL_MEMORY=64MB
    -sSTACK_SIZE=1MB
    -sDYNAMIC_EXECUTION=0
    -sASSERTIONS=0
    -sSUPPORT_LONGJMP=0
    -sEXPORTED_FUNCTIONS=${DT_EXPORTS_CSV}
    -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAPF32,HEAPU16,HEAPU32,UTF8ToString
    -sINCOMING_MODULE_JS_API=locateFile,wasmBinary,instantiateWasm
    --no-entry)
