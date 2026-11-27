import {
  type LoadOptions,
  type Ptr,
  type WasmModule,
  type WasmVariant,
  lastError,
  loadModule,
  readNames,
  resolveVariant,
  withBytes,
} from './module.js';

/**
 * Rotation representation of joint outputs.
 * - `'euler'`: 9 values per joint, `[tx ty tz rx ry rz sx sy sz]` (upstream default).
 * - `'quaternion'`: 10 values per joint, `[tx ty tz qx qy qz qw sx sy sz]`.
 */
export type RotationType = 'euler' | 'quaternion';

/**
 * Which RigLogic evaluation path to use inside the WASM module. `'auto'` (default)
 * is upstream's `AnyVector`: the vector path if the build has one, else scalar.
 * `'scalar'` forces the scalar path, even in the SIMD build.
 */
export type CalculationType = 'auto' | 'scalar';

/** Options for {@link RigLogic.create}. */
export interface RigLogicOptions extends LoadOptions {
  /** Joint output rotation representation. Default `'euler'`. */
  rotationType?: RotationType;
  /** Evaluation path. Default `'auto'`. */
  calculationType?: CalculationType;
}

const ROTATION_TYPE: Record<RotationType, number> = { euler: 3, quaternion: 4 };
// rl4::CalculationType: Scalar = 0, SSE = 1, AVX = 2, NEON = 3, AnyVector = 4
const CALCULATION_TYPE: Record<CalculationType, number> = { scalar: 0, auto: 4 };

/**
 * A RigLogic rig instance running in WebAssembly, created from a DNA file.
 *
 * Inputs and outputs are `Float32Array` views directly over WASM memory: write
 * {@link rawControls} (or {@link guiControls} followed by {@link mapGUIToRawControls}),
 * call {@link evaluate}, then read {@link jointDeltas}, {@link blendShapeWeights} and
 * {@link animatedMapWeights}. `evaluate()` and the view getters allocate nothing.
 *
 * **View invalidation.** All rigs of one WASM variant share one linear memory. When it
 * grows (only while creating a rig or opening a DNA, never during `evaluate()`), every
 * previously obtained view is detached. The getters detect this and return fresh views,
 * so read them through the getters each frame (or after creating another rig) rather
 * than keeping them across such calls.
 *
 * Output values are in the DNA's own units (centimetres and degrees for MetaHuman
 * DNAs); joint values are deltas from the neutral pose ({@link neutralJointValues}).
 */
export class RigLogic {
  /** Which WASM build this rig runs on. */
  readonly variant: WasmVariant;
  /** Number of levels of detail. LOD 0 is the most detailed. */
  readonly lodCount: number;
  /** Number of raw controls (the length of {@link rawControls}). */
  readonly rawControlCount: number;
  /** Number of GUI (faceboard) controls (the length of {@link guiControls}). */
  readonly guiControlCount: number;
  /** Number of joints. */
  readonly jointCount: number;
  /** Values per joint in {@link jointDeltas}: 9 (Euler) or 10 (quaternion). */
  readonly jointStride: number;
  /** Number of blend shape channels. */
  readonly blendShapeCount: number;
  /** Number of animated maps. */
  readonly animatedMapCount: number;
  /** Joint output rotation representation. */
  readonly rotationType: RotationType;

  /** Raw control names, by index. */
  readonly rawControlNames: readonly string[];
  /** GUI control names, by index. */
  readonly guiControlNames: readonly string[];
  /** Joint names, by index. */
  readonly jointNames: readonly string[];
  /** Blend shape channel names, by index. */
  readonly blendShapeNames: readonly string[];
  /** Animated map names, by index. */
  readonly animatedMapNames: readonly string[];

  #mod: WasmModule | null;
  #h: Ptr;
  #buffer: ArrayBufferLike | null = null;
  #raw!: Float32Array;
  #gui!: Float32Array;
  #joints!: Float32Array;
  #blendShapes!: Float32Array;
  #animatedMaps!: Float32Array;
  #neutral!: Float32Array;
  readonly #ptrs: Readonly<Record<'raw' | 'gui' | 'joints' | 'blendShapes' | 'animatedMaps' | 'neutral', Ptr>>;
  readonly #jointOutputLength: number;

  private constructor(mod: WasmModule, h: Ptr, variant: WasmVariant, rotationType: RotationType) {
    this.#mod = mod;
    this.#h = h;
    this.variant = variant;
    this.rotationType = rotationType;
    this.lodCount = mod._dt_rig_lod_count(h);
    this.rawControlCount = mod._dt_rig_raw_control_count(h);
    this.guiControlCount = mod._dt_rig_gui_control_count(h);
    this.jointCount = mod._dt_rig_joint_count(h);
    this.jointStride = mod._dt_rig_joint_stride(h);
    this.blendShapeCount = mod._dt_rig_blend_shape_count(h);
    this.animatedMapCount = mod._dt_rig_animated_map_count(h);
    this.#jointOutputLength = mod._dt_rig_joint_output_length(h);
    this.#ptrs = {
      raw: mod._dt_rig_raw_controls(h),
      gui: mod._dt_rig_gui_controls(h),
      joints: mod._dt_rig_joint_outputs(h),
      blendShapes: mod._dt_rig_blend_shape_outputs(h),
      animatedMaps: mod._dt_rig_animated_map_outputs(h),
      neutral: mod._dt_rig_neutral_joint_values(h),
    };
    this.rawControlNames = readNames(mod, this.rawControlCount, (i) => mod._dt_rig_raw_control_name(h, i));
    this.guiControlNames = readNames(mod, this.guiControlCount, (i) => mod._dt_rig_gui_control_name(h, i));
    this.jointNames = readNames(mod, this.jointCount, (i) => mod._dt_rig_joint_name(h, i));
    this.blendShapeNames = readNames(mod, this.blendShapeCount, (i) => mod._dt_rig_blend_shape_name(h, i));
    this.animatedMapNames = readNames(mod, this.animatedMapCount, (i) => mod._dt_rig_animated_map_name(h, i));
  }

  /**
   * Creates a rig from the bytes of a `.dna` file. Only the behavior layers are read;
   * geometry is skipped. The bytes are copied into WASM memory and freed after loading.
   *
   * @throws if the DNA cannot be read or the rig cannot be built.
   */
  static async create(dna: ArrayBuffer | ArrayBufferView, options: RigLogicOptions = {}): Promise<RigLogic> {
    const variant = resolveVariant(options.variant);
    const mod = await loadModule({ ...options, variant });
    const rotationType = options.rotationType ?? 'euler';
    const calc = CALCULATION_TYPE[options.calculationType ?? 'auto'];
    const h = withBytes(mod, dna, (ptr, size) => mod._dt_rig_create(ptr, size, ROTATION_TYPE[rotationType], calc));
    if (h === 0) throw new Error(`RigLogic.create: ${lastError(mod)}`);
    return new RigLogic(mod, h, variant, rotationType);
  }

  #module(): WasmModule {
    if (this.#mod === null) throw new Error('RigLogic has been disposed');
    return this.#mod;
  }

  // Recreates the typed-array views if WASM memory has grown since they were made.
  #views(): void {
    const mod = this.#module();
    const buffer = mod.HEAPU8.buffer;
    if (buffer === this.#buffer) return;
    const f32 = (ptr: Ptr, length: number) => new Float32Array(buffer, ptr, length);
    this.#raw = f32(this.#ptrs.raw, this.rawControlCount);
    this.#gui = f32(this.#ptrs.gui, this.guiControlCount);
    this.#joints = f32(this.#ptrs.joints, this.#jointOutputLength);
    this.#blendShapes = f32(this.#ptrs.blendShapes, this.blendShapeCount);
    this.#animatedMaps = f32(this.#ptrs.animatedMaps, this.animatedMapCount);
    this.#neutral = f32(this.#ptrs.neutral, this.#jointOutputLength);
    this.#buffer = buffer;
  }

  /** Raw control values (writable), one per raw control. The rig's actual input vector. */
  get rawControls(): Float32Array {
    this.#views();
    return this.#raw;
  }

  /** GUI control values (writable). Call {@link mapGUIToRawControls} after writing them. */
  get guiControls(): Float32Array {
    this.#views();
    return this.#gui;
  }

  /**
   * Joint outputs from the last {@link evaluate}: `jointCount × jointStride` values, deltas
   * from the neutral pose, in DNA units. Joints not evaluated at the current LOD stay 0
   * (identity for quaternions).
   */
  get jointDeltas(): Float32Array {
    this.#views();
    return this.#joints;
  }

  /** Blend shape channel weights from the last {@link evaluate}. */
  get blendShapeWeights(): Float32Array {
    this.#views();
    return this.#blendShapes;
  }

  /** Animated map (wrinkle map) values from the last {@link evaluate}. */
  get animatedMapWeights(): Float32Array {
    this.#views();
    return this.#animatedMaps;
  }

  /** Neutral joint transforms, same layout as {@link jointDeltas}. */
  get neutralJointValues(): Float32Array {
    this.#views();
    return this.#neutral;
  }

  /** Current level of detail. */
  get lod(): number {
    return this.#module()._dt_rig_get_lod(this.#h);
  }

  set lod(value: number) {
    this.setLOD(value);
  }

  /** Sets the level of detail used by subsequent {@link evaluate} calls. */
  setLOD(lod: number): void {
    if (!Number.isInteger(lod) || lod < 0 || lod >= this.lodCount) {
      throw new RangeError(`LOD ${lod} out of range [0, ${this.lodCount - 1}]`);
    }
    this.#module()._dt_rig_set_lod(this.#h, lod);
  }

  /** Writes raw controls from the current GUI control values (upstream `mapGUIToRawControls`). */
  mapGUIToRawControls(): void {
    this.#module()._dt_rig_map_gui_to_raw(this.#h);
  }

  /** Evaluates the rig at the current LOD. Allocates nothing. */
  evaluate(): void {
    this.#module()._dt_rig_evaluate(this.#h);
  }

  /** Indices of the joints evaluated at `lod` (a copy). */
  jointIndicesForLOD(lod: number): Uint16Array {
    return this.#indices(lod, (m, h, l, c) => m._dt_rig_joint_indices_for_lod(h, l, c));
  }

  /** Indices of the blend shape channels evaluated at `lod` (a copy). */
  blendShapeIndicesForLOD(lod: number): Uint16Array {
    return this.#indices(lod, (m, h, l, c) => m._dt_rig_blend_shape_indices_for_lod(h, l, c));
  }

  /** Indices of the animated maps evaluated at `lod` (a copy). */
  animatedMapIndicesForLOD(lod: number): Uint16Array {
    return this.#indices(lod, (m, h, l, c) => m._dt_rig_animated_map_indices_for_lod(h, l, c));
  }

  #indices(lod: number, get: (m: WasmModule, h: Ptr, lod: number, countOut: Ptr) => Ptr): Uint16Array {
    const mod = this.#module();
    if (!Number.isInteger(lod) || lod < 0 || lod >= this.lodCount) {
      throw new RangeError(`LOD ${lod} out of range [0, ${this.lodCount - 1}]`);
    }
    const countPtr = mod._malloc(4);
    try {
      const ptr = get(mod, this.#h, lod, countPtr);
      const count = mod.HEAPU32[countPtr >>> 2] ?? 0;
      return mod.HEAPU16.slice(ptr >>> 1, (ptr >>> 1) + count);
    } finally {
      mod._free(countPtr);
    }
  }

  /** Frees the rig's WASM memory. The rig and all views obtained from it become unusable. */
  dispose(): void {
    if (this.#mod === null) return;
    this.#mod._dt_rig_destroy(this.#h);
    this.#mod = null;
    this.#h = 0;
    this.#buffer = null;
  }
}
