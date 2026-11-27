# Development-only build of the upstream OpenRigLogic Python bindings, used by
# tools/reference/ to generate parity fixtures. Not part of the SDK.
#
# Why this wrapper exists instead of configuring the submodule directly:
#   Upstream links its SWIG modules against Python3::Python (libpython). With a
#   statically linked interpreter (python-build-standalone, which uv installs)
#   that loads a second Python runtime into the process and segfaults on import.
#   On macOS/Linux an extension module should link Python3::Module instead and
#   resolve symbols from the host interpreter. We pre-define Python3::Python as
#   an alias of Python3::Module; FindPython does not recreate a target that
#   already exists, so upstream picks up ours. The submodule stays untouched.
cmake_minimum_required(VERSION 3.15)
project(dna_three_python_ref LANGUAGES C CXX)

if(NOT RL_BUILD_PYTHON_WRAPPER)
    message(FATAL_ERROR "Set -DRL_BUILD_PYTHON_WRAPPER=<exact python version>, e.g. 3.12")
endif()

find_package(Python3 ${RL_BUILD_PYTHON_WRAPPER} EXACT REQUIRED COMPONENTS Interpreter Development.Module)
if(NOT TARGET Python3::Python)
    add_library(Python3::Python INTERFACE IMPORTED)
    target_link_libraries(Python3::Python INTERFACE Python3::Module)
endif()

set(READ_ONLY_SOURCE_TREE ON CACHE BOOL "" FORCE)
set(RL_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(RL_BUILD_BENCHMARKS OFF CACHE BOOL "" FORCE)
set(RL_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)

add_subdirectory(${CMAKE_CURRENT_SOURCE_DIR}/../vendor/OpenRigLogic ${CMAKE_CURRENT_BINARY_DIR}/openriglogic)
