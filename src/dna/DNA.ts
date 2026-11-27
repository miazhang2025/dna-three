import { type LoadOptions, lastError, loadModule, readNames, withBytes } from '../riglogic/module.js';

/** Direction of one coordinate axis, as declared by the DNA. */
export type AxisDirection = 'left' | 'right' | 'up' | 'down' | 'front' | 'back';

/** Axis directions of the DNA's coordinate system. */
export interface CoordinateSystem {
  x: AxisDirection;
  y: AxisDirection;
  z: AxisDirection;
}

// tdm::axis_dir order
const AXIS: readonly AxisDirection[] = ['left', 'right', 'up', 'down', 'front', 'back'];

function axis(v: number): AxisDirection {
  const a = AXIS[v];
  if (a === undefined) throw new Error(`unknown axis direction ${v}`);
  return a;
}

/**
 * Read-only view of a DNA file's descriptor and definition: counts, names, units and
 * coordinate system. Geometry is not read (M1).
 *
 * The data is copied out of WASM memory when the DNA is opened, so instances need no
 * disposal.
 */
export class DNA {
  /** DNA file format generation (e.g. 2). */
  readonly fileFormatGeneration: number;
  /** DNA file format version within the generation (e.g. 5). */
  readonly fileFormatVersion: number;
  readonly lodCount: number;
  readonly meshCount: number;
  /** Unit of translations. */
  readonly translationUnit: 'cm' | 'm';
  /** Unit of rotations. */
  readonly rotationUnit: 'degrees' | 'radians';
  readonly coordinateSystem: Readonly<CoordinateSystem>;
  readonly rawControlNames: readonly string[];
  readonly guiControlNames: readonly string[];
  readonly jointNames: readonly string[];
  readonly blendShapeNames: readonly string[];
  readonly animatedMapNames: readonly string[];

  private constructor(fields: DNA) {
    this.fileFormatGeneration = fields.fileFormatGeneration;
    this.fileFormatVersion = fields.fileFormatVersion;
    this.lodCount = fields.lodCount;
    this.meshCount = fields.meshCount;
    this.translationUnit = fields.translationUnit;
    this.rotationUnit = fields.rotationUnit;
    this.coordinateSystem = fields.coordinateSystem;
    this.rawControlNames = fields.rawControlNames;
    this.guiControlNames = fields.guiControlNames;
    this.jointNames = fields.jointNames;
    this.blendShapeNames = fields.blendShapeNames;
    this.animatedMapNames = fields.animatedMapNames;
  }

  /**
   * Opens a DNA from the bytes of a `.dna` file (descriptor and definition layers only).
   *
   * @throws if the bytes are not a readable DNA.
   */
  static async open(bytes: ArrayBuffer | ArrayBufferView, options: LoadOptions = {}): Promise<DNA> {
    const mod = await loadModule(options);
    const h = withBytes(mod, bytes, (ptr, size) => mod._dt_dna_open(ptr, size));
    if (h === 0) throw new Error(`DNA.open: ${lastError(mod)}`);
    try {
      const cs = mod._dt_dna_coordinate_system(h);
      return new DNA({
        fileFormatGeneration: mod._dt_dna_file_format_generation(h),
        fileFormatVersion: mod._dt_dna_file_format_version(h),
        lodCount: mod._dt_dna_lod_count(h),
        meshCount: mod._dt_dna_mesh_count(h),
        translationUnit: mod._dt_dna_translation_unit(h) === 0 ? 'cm' : 'm',
        rotationUnit: mod._dt_dna_rotation_unit(h) === 0 ? 'degrees' : 'radians',
        coordinateSystem: Object.freeze({ x: axis(cs & 0xff), y: axis((cs >>> 8) & 0xff), z: axis((cs >>> 16) & 0xff) }),
        rawControlNames: readNames(mod, mod._dt_dna_raw_control_count(h), (i) => mod._dt_dna_raw_control_name(h, i)),
        guiControlNames: readNames(mod, mod._dt_dna_gui_control_count(h), (i) => mod._dt_dna_gui_control_name(h, i)),
        jointNames: readNames(mod, mod._dt_dna_joint_count(h), (i) => mod._dt_dna_joint_name(h, i)),
        blendShapeNames: readNames(mod, mod._dt_dna_blend_shape_count(h), (i) => mod._dt_dna_blend_shape_name(h, i)),
        animatedMapNames: readNames(mod, mod._dt_dna_animated_map_count(h), (i) => mod._dt_dna_animated_map_name(h, i)),
      });
    } finally {
      mod._dt_dna_close(h);
    }
  }
}
