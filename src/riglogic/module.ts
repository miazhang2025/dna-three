// Loading of the Emscripten-built WASM module and the raw C shim surface (native/src/shim.cpp).

/** Pointer into WASM linear memory. */
export type Ptr = number;

/** The functions exported by native/src/shim.cpp, plus the Emscripten runtime bits we use. */
export interface WasmModule {
  HEAPU8: Uint8Array;
  HEAPF32: Float32Array;
  HEAPU16: Uint16Array;
  HEAPU32: Uint32Array;
  UTF8ToString(ptr: Ptr): string;
  _malloc(size: number): Ptr;
  _free(ptr: Ptr): void;
  _dt_last_error(): Ptr;

  _dt_rig_create(bytes: Ptr, size: number, rotationType: number, calculationType: number): Ptr;
  _dt_rig_destroy(h: Ptr): void;
  _dt_rig_lod_count(h: Ptr): number;
  _dt_rig_raw_control_count(h: Ptr): number;
  _dt_rig_gui_control_count(h: Ptr): number;
  _dt_rig_joint_count(h: Ptr): number;
  _dt_rig_joint_stride(h: Ptr): number;
  _dt_rig_joint_output_length(h: Ptr): number;
  _dt_rig_blend_shape_count(h: Ptr): number;
  _dt_rig_animated_map_count(h: Ptr): number;
  _dt_rig_raw_controls(h: Ptr): Ptr;
  _dt_rig_gui_controls(h: Ptr): Ptr;
  _dt_rig_joint_outputs(h: Ptr): Ptr;
  _dt_rig_blend_shape_outputs(h: Ptr): Ptr;
  _dt_rig_animated_map_outputs(h: Ptr): Ptr;
  _dt_rig_neutral_joint_values(h: Ptr): Ptr;
  _dt_rig_joint_indices_for_lod(h: Ptr, lod: number, countOut: Ptr): Ptr;
  _dt_rig_blend_shape_indices_for_lod(h: Ptr, lod: number, countOut: Ptr): Ptr;
  _dt_rig_animated_map_indices_for_lod(h: Ptr, lod: number, countOut: Ptr): Ptr;
  _dt_rig_get_lod(h: Ptr): number;
  _dt_rig_set_lod(h: Ptr, lod: number): void;
  _dt_rig_map_gui_to_raw(h: Ptr): void;
  _dt_rig_evaluate(h: Ptr): void;
  _dt_rig_raw_control_name(h: Ptr, i: number): Ptr;
  _dt_rig_gui_control_name(h: Ptr, i: number): Ptr;
  _dt_rig_joint_name(h: Ptr, i: number): Ptr;
  _dt_rig_blend_shape_name(h: Ptr, i: number): Ptr;
  _dt_rig_animated_map_name(h: Ptr, i: number): Ptr;

  _dt_dna_open(bytes: Ptr, size: number): Ptr;
  _dt_dna_close(h: Ptr): void;
  _dt_dna_file_format_generation(h: Ptr): number;
  _dt_dna_file_format_version(h: Ptr): number;
  _dt_dna_lod_count(h: Ptr): number;
  _dt_dna_raw_control_count(h: Ptr): number;
  _dt_dna_gui_control_count(h: Ptr): number;
  _dt_dna_joint_count(h: Ptr): number;
  _dt_dna_blend_shape_count(h: Ptr): number;
  _dt_dna_animated_map_count(h: Ptr): number;
  _dt_dna_mesh_count(h: Ptr): number;
  _dt_dna_translation_unit(h: Ptr): number;
  _dt_dna_rotation_unit(h: Ptr): number;
  _dt_dna_coordinate_system(h: Ptr): number;
  _dt_dna_raw_control_name(h: Ptr, i: number): Ptr;
  _dt_dna_gui_control_name(h: Ptr, i: number): Ptr;
  _dt_dna_joint_name(h: Ptr, i: number): Ptr;
  _dt_dna_blend_shape_name(h: Ptr, i: number): Ptr;
  _dt_dna_animated_map_name(h: Ptr, i: number): Ptr;
}

/** Options accepted by the Emscripten module factory. */
export interface ModuleOptions {
  locateFile?: (path: string, prefix: string) => string;
  wasmBinary?: ArrayBuffer | Uint8Array;
}

export type ModuleFactory = (options?: ModuleOptions) => Promise<WasmModule>;

/** Which WASM build to use. */
export type WasmVariant = 'simd' | 'scalar';

/** Options for loading the WASM module. */
export interface LoadOptions {
  /**
   * Which build to load. `'auto'` (default) picks `'simd'` when the runtime supports
   * WebAssembly SIMD and `'scalar'` otherwise.
   */
  variant?: WasmVariant | 'auto';
  /** Override where the `.wasm` file is fetched from (passed to Emscripten's `locateFile`). */
  locateFile?: (path: string, prefix: string) => string;
  /** Provide the `.wasm` bytes directly instead of fetching them. */
  wasmBinary?: ArrayBuffer | Uint8Array;
}

// Smallest module using a v128 instruction (same probe as wasm-feature-detect).
const SIMD_PROBE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11,
]);

/** True if the current runtime supports WebAssembly SIMD (128-bit). */
export function simdSupported(): boolean {
  try {
    return WebAssembly.validate(SIMD_PROBE);
  } catch {
    return false;
  }
}

export function resolveVariant(variant: WasmVariant | 'auto' | undefined): WasmVariant {
  if (variant === 'simd' || variant === 'scalar') return variant;
  return simdSupported() ? 'simd' : 'scalar';
}

const cache = new Map<WasmVariant, Promise<WasmModule>>();

/**
 * Loads (once per variant) and returns the shared WASM module instance. All rigs and
 * DNA readers of one variant share one linear memory.
 */
export function loadModule(options: LoadOptions = {}): Promise<WasmModule> {
  const variant = resolveVariant(options.variant);
  const custom = options.locateFile !== undefined || options.wasmBinary !== undefined;
  const cached = custom ? undefined : cache.get(variant);
  if (cached) return cached;

  const factoryOptions: ModuleOptions = {};
  if (options.locateFile) factoryOptions.locateFile = options.locateFile;
  if (options.wasmBinary) factoryOptions.wasmBinary = options.wasmBinary;

  // Literal import paths so bundlers can see and emit both builds.
  const promise = (
    variant === 'simd' ? import('./wasm/riglogic-simd.mjs') : import('./wasm/riglogic-scalar.mjs')
  ).then((m) => m.default(factoryOptions));
  if (!custom) {
    cache.set(variant, promise);
    promise.catch(() => cache.delete(variant));
  }
  return promise;
}

/** Copies `bytes` into WASM memory, calls `fn` with the pointer, then frees the copy. */
export function withBytes<T>(mod: WasmModule, bytes: ArrayBuffer | ArrayBufferView, fn: (ptr: Ptr, size: number) => T): T {
  const view =
    bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ptr = mod._malloc(view.byteLength);
  if (ptr === 0) throw new Error(`WASM allocation of ${view.byteLength} bytes failed`);
  try {
    mod.HEAPU8.set(view, ptr);
    return fn(ptr, view.byteLength);
  } finally {
    mod._free(ptr);
  }
}

export function lastError(mod: WasmModule): string {
  return mod.UTF8ToString(mod._dt_last_error()) || 'unknown error';
}

export function readNames(mod: WasmModule, count: number, get: (i: number) => Ptr): string[] {
  const out = new Array<string>(count);
  for (let i = 0; i < count; i++) out[i] = mod.UTF8ToString(get(i));
  return out;
}
