// Thin C interface over OpenRigLogic for the WebAssembly build.
//
// Ownership: every `dt_*_create` returns an opaque handle the caller must pass to
// the matching `dt_*_destroy`. Pointers returned by the accessor functions point
// into WASM linear memory and stay valid for the lifetime of the handle; they
// never move. JS typed-array views over them must be recreated after memory
// growth (the WASM ArrayBuffer is replaced), which the TS wrapper handles.
//
// Errors: functions that can fail return null / non-zero and leave a message
// that `dt_last_error()` returns until the next failing call.

#include <dna/BinaryStreamReader.h>
#include <dna/Configuration.h>
#include <pma/ScopedPtr.h>
#include <riglogic/RigLogic.h>
#include <status/Status.h>
#include <trio/streams/MemoryStream.h>

#include <cstdint>
#include <cstring>
#include <string>
#include <vector>

#define DT_EXPORT extern "C" __attribute__((used, visibility("default")))

namespace {

std::string g_lastError;

void setError(const char* prefix) {
    g_lastError = prefix;
    if (!sc::Status::isOk()) {
        g_lastError += ": ";
        g_lastError += sc::Status::get().message;
    }
}

// The DNA layers RigLogic needs. Geometry is never loaded.
const dna::DataLayer kRigLayers = dna::DataLayer::RBFBehavior | dna::DataLayer::MachineLearnedBehavior |
                                      dna::DataLayer::TwistSwingBehavior | dna::DataLayer::JointBehaviorMetadata;

// The reader keeps a pointer to its stream, so both live together.
struct DnaHandle {
    pma::ScopedPtr<trio::MemoryStream> stream;
    pma::ScopedPtr<dna::BinaryStreamReader> reader;
    std::vector<std::string> rawNames;
    std::vector<std::string> guiNames;
    std::vector<std::string> jointNames;
    std::vector<std::string> blendShapeNames;
    std::vector<std::string> animatedMapNames;
};

template<typename Getter>
std::vector<std::string> collect(std::uint16_t count, Getter get) {
    std::vector<std::string> out;
    out.reserve(count);
    for (std::uint16_t i = 0; i < count; ++i) {
        const auto s = get(i);
        out.emplace_back(s.data(), s.size());
    }
    return out;
}

// Reads a DNA from bytes into `h`. Returns false on failure (message in g_lastError).
// Same reader arguments as the Python reference (UnknownLayerPolicy::Preserve, all LODs).
bool readDNA(DnaHandle& h, const std::uint8_t* bytes, std::uint32_t size, dna::DataLayer layer) {
    h.stream = pma::makeScoped<trio::MemoryStream>(static_cast<std::size_t>(size));
    h.stream->open();
    h.stream->write(reinterpret_cast<const char*>(bytes), size);
    h.stream->seek(0);
    h.reader = pma::makeScoped<dna::BinaryStreamReader>(h.stream.get(), layer, dna::UnknownLayerPolicy::Preserve, 0u);
    h.reader->read();
    h.stream->close();
    if (!sc::Status::isOk()) {
        setError("failed to read DNA");
        return false;
    }
    return true;
}

void releaseDNA(DnaHandle& h) {
    h.reader.reset();
    h.stream.reset();
}

void collectNames(DnaHandle& h) {
    const dna::Reader* r = h.reader.get();
    h.rawNames = collect(r->getRawControlCount(), [r](std::uint16_t i) { return r->getRawControlName(i); });
    h.guiNames = collect(r->getGUIControlCount(), [r](std::uint16_t i) { return r->getGUIControlName(i); });
    h.jointNames = collect(r->getJointCount(), [r](std::uint16_t i) { return r->getJointName(i); });
    h.blendShapeNames =
        collect(r->getBlendShapeChannelCount(), [r](std::uint16_t i) { return r->getBlendShapeChannelName(i); });
    h.animatedMapNames = collect(r->getAnimatedMapCount(), [r](std::uint16_t i) { return r->getAnimatedMapName(i); });
}

struct RigHandle {
    pma::ScopedPtr<rl4::RigLogic> rigLogic;
    pma::ScopedPtr<rl4::RigInstance> instance;
    DnaHandle names;  // reader released after RigLogic::create; only names are kept
    std::uint16_t jointStride = 0;
    std::uint16_t jointCount = 0;
};

const char* nameAt(const std::vector<std::string>& v, std::uint32_t i) {
    return i < v.size() ? v[i].c_str() : nullptr;
}

}  // namespace

// ---------------------------------------------------------------------------
// Errors

DT_EXPORT const char* dt_last_error() {
    return g_lastError.c_str();
}

// ---------------------------------------------------------------------------
// RigLogic

/// Creates a rig from DNA bytes. `rotationType` is 3 (Euler) or 4 (quaternions);
/// `calculationType` follows rl4::CalculationType (0 Scalar, 1 SSE, ..., 4 AnyVector).
DT_EXPORT RigHandle* dt_rig_create(const std::uint8_t* bytes,
                                   std::uint32_t size,
                                   std::uint32_t rotationType,
                                   std::uint32_t calculationType) {
    g_lastError.clear();
    if (rotationType != 3u && rotationType != 4u) {
        g_lastError = "rotationType must be 3 (Euler) or 4 (quaternions)";
        return nullptr;
    }
    if (calculationType > 4u) {
        g_lastError = "calculationType out of range";
        return nullptr;
    }
    auto* h = new RigHandle{};
    if (!readDNA(h->names, bytes, size, kRigLayers)) {
        delete h;
        return nullptr;
    }
#if !defined(RL_BUILD_WITH_XZY_ROTATION_ORDER)
    // This build only carries the xyz rotation order (see native/CMakeLists.txt).
    if (h->names.reader->getRotationSequence() != dna::RotationSequence::xyz) {
        g_lastError = "DNA uses a rotation sequence other than xyz, which this build does not include";
        delete h;
        return nullptr;
    }
#endif

    rl4::Configuration config{};
    config.rotationType = static_cast<rl4::RotationType>(rotationType);
    config.calculationType = static_cast<rl4::CalculationType>(calculationType);
    config.floatingPointType = rl4::FloatingPointType::Float;

    collectNames(h->names);
    h->rigLogic = pma::makeScoped<rl4::RigLogic>(h->names.reader.get(), config);
    if (!h->rigLogic || !sc::Status::isOk()) {
        setError("failed to create RigLogic");
        delete h;
        return nullptr;
    }
    h->instance = pma::makeScoped<rl4::RigInstance>(h->rigLogic.get());
    h->jointCount = h->names.reader->getJointCount();
    h->jointStride = static_cast<std::uint16_t>(3u + rotationType + 3u);
    releaseDNA(h->names);  // RigLogic copied what it needs; free the DNA data
    return h;
}

DT_EXPORT void dt_rig_destroy(RigHandle* h) {
    delete h;
}

DT_EXPORT std::uint32_t dt_rig_lod_count(const RigHandle* h) { return h->rigLogic->getLODCount(); }
DT_EXPORT std::uint32_t dt_rig_raw_control_count(const RigHandle* h) { return h->instance->getRawControlCount(); }
DT_EXPORT std::uint32_t dt_rig_gui_control_count(const RigHandle* h) { return h->instance->getGUIControlCount(); }
DT_EXPORT std::uint32_t dt_rig_joint_count(const RigHandle* h) { return h->jointCount; }
DT_EXPORT std::uint32_t dt_rig_joint_stride(const RigHandle* h) { return h->jointStride; }
DT_EXPORT std::uint32_t dt_rig_joint_output_length(const RigHandle* h) {
    return static_cast<std::uint32_t>(h->instance->getJointOutputs().size());
}
DT_EXPORT std::uint32_t dt_rig_blend_shape_count(const RigHandle* h) {
    return static_cast<std::uint32_t>(h->instance->getBlendShapeOutputs().size());
}
DT_EXPORT std::uint32_t dt_rig_animated_map_count(const RigHandle* h) {
    return static_cast<std::uint32_t>(h->instance->getAnimatedMapOutputs().size());
}

DT_EXPORT float* dt_rig_raw_controls(RigHandle* h) { return h->instance->getRawControlValues().data(); }
DT_EXPORT float* dt_rig_gui_controls(RigHandle* h) { return h->instance->getGUIControlValues().data(); }
DT_EXPORT const float* dt_rig_joint_outputs(const RigHandle* h) { return h->instance->getJointOutputs().data(); }
DT_EXPORT const float* dt_rig_blend_shape_outputs(const RigHandle* h) { return h->instance->getBlendShapeOutputs().data(); }
DT_EXPORT const float* dt_rig_animated_map_outputs(const RigHandle* h) {
    return h->instance->getAnimatedMapOutputs().data();
}
DT_EXPORT const float* dt_rig_neutral_joint_values(const RigHandle* h) {
    return h->rigLogic->getNeutralJointValues().data();
}

/// Joint indices evaluated at `lod`. Writes the count to `*count`.
DT_EXPORT const std::uint16_t* dt_rig_joint_indices_for_lod(const RigHandle* h, std::uint32_t lod, std::uint32_t* count) {
    const auto v = h->rigLogic->getJointIndicesForLOD(static_cast<std::uint16_t>(lod));
    *count = static_cast<std::uint32_t>(v.size());
    return v.data();
}
DT_EXPORT const std::uint16_t* dt_rig_blend_shape_indices_for_lod(const RigHandle* h,
                                                                  std::uint32_t lod,
                                                                  std::uint32_t* count) {
    const auto v = h->rigLogic->getBlendShapeChannelIndicesForLOD(static_cast<std::uint16_t>(lod));
    *count = static_cast<std::uint32_t>(v.size());
    return v.data();
}
DT_EXPORT const std::uint16_t* dt_rig_animated_map_indices_for_lod(const RigHandle* h,
                                                                   std::uint32_t lod,
                                                                   std::uint32_t* count) {
    const auto v = h->rigLogic->getAnimatedMapIndicesForLOD(static_cast<std::uint16_t>(lod));
    *count = static_cast<std::uint32_t>(v.size());
    return v.data();
}

DT_EXPORT std::uint32_t dt_rig_get_lod(const RigHandle* h) { return h->instance->getLOD(); }
DT_EXPORT void dt_rig_set_lod(RigHandle* h, std::uint32_t lod) { h->instance->setLOD(static_cast<std::uint16_t>(lod)); }
DT_EXPORT void dt_rig_map_gui_to_raw(RigHandle* h) { h->rigLogic->mapGUIToRawControls(h->instance.get()); }
DT_EXPORT void dt_rig_evaluate(RigHandle* h) { h->rigLogic->calculate(h->instance.get()); }

DT_EXPORT const char* dt_rig_raw_control_name(const RigHandle* h, std::uint32_t i) { return nameAt(h->names.rawNames, i); }
DT_EXPORT const char* dt_rig_gui_control_name(const RigHandle* h, std::uint32_t i) { return nameAt(h->names.guiNames, i); }
DT_EXPORT const char* dt_rig_joint_name(const RigHandle* h, std::uint32_t i) { return nameAt(h->names.jointNames, i); }
DT_EXPORT const char* dt_rig_blend_shape_name(const RigHandle* h, std::uint32_t i) {
    return nameAt(h->names.blendShapeNames, i);
}
DT_EXPORT const char* dt_rig_animated_map_name(const RigHandle* h, std::uint32_t i) {
    return nameAt(h->names.animatedMapNames, i);
}

// ---------------------------------------------------------------------------
// DNA reader (M0: counts and names only; geometry is M1)

DT_EXPORT DnaHandle* dt_dna_open(const std::uint8_t* bytes, std::uint32_t size) {
    g_lastError.clear();
    auto* h = new DnaHandle{};
    if (!readDNA(*h, bytes, size, dna::DataLayer::Definition)) {
        delete h;
        return nullptr;
    }
    collectNames(*h);
    return h;
}

DT_EXPORT void dt_dna_close(DnaHandle* h) { delete h; }

DT_EXPORT std::uint32_t dt_dna_file_format_generation(const DnaHandle* h) { return h->reader->getFileFormatGeneration(); }
DT_EXPORT std::uint32_t dt_dna_file_format_version(const DnaHandle* h) { return h->reader->getFileFormatVersion(); }
DT_EXPORT std::uint32_t dt_dna_lod_count(const DnaHandle* h) { return h->reader->getLODCount(); }
DT_EXPORT std::uint32_t dt_dna_raw_control_count(const DnaHandle* h) { return h->reader->getRawControlCount(); }
DT_EXPORT std::uint32_t dt_dna_gui_control_count(const DnaHandle* h) { return h->reader->getGUIControlCount(); }
DT_EXPORT std::uint32_t dt_dna_joint_count(const DnaHandle* h) { return h->reader->getJointCount(); }
DT_EXPORT std::uint32_t dt_dna_blend_shape_count(const DnaHandle* h) { return h->reader->getBlendShapeChannelCount(); }
DT_EXPORT std::uint32_t dt_dna_animated_map_count(const DnaHandle* h) { return h->reader->getAnimatedMapCount(); }
DT_EXPORT std::uint32_t dt_dna_mesh_count(const DnaHandle* h) { return h->reader->getMeshCount(); }
/// 0 = cm, 1 = m
DT_EXPORT std::uint32_t dt_dna_translation_unit(const DnaHandle* h) {
    return static_cast<std::uint32_t>(h->reader->getTranslationUnit());
}
/// 0 = degrees, 1 = radians
DT_EXPORT std::uint32_t dt_dna_rotation_unit(const DnaHandle* h) {
    return static_cast<std::uint32_t>(h->reader->getRotationUnit());
}
/// Axis directions as tdm::axis_dir values, packed x | y << 8 | z << 16.
DT_EXPORT std::uint32_t dt_dna_coordinate_system(const DnaHandle* h) {
    const auto cs = h->reader->getCoordinateSystem();
    return static_cast<std::uint32_t>(cs.x) | (static_cast<std::uint32_t>(cs.y) << 8) |
           (static_cast<std::uint32_t>(cs.z) << 16);
}

DT_EXPORT const char* dt_dna_raw_control_name(const DnaHandle* h, std::uint32_t i) { return nameAt(h->rawNames, i); }
DT_EXPORT const char* dt_dna_gui_control_name(const DnaHandle* h, std::uint32_t i) { return nameAt(h->guiNames, i); }
DT_EXPORT const char* dt_dna_joint_name(const DnaHandle* h, std::uint32_t i) { return nameAt(h->jointNames, i); }
DT_EXPORT const char* dt_dna_blend_shape_name(const DnaHandle* h, std::uint32_t i) {
    return nameAt(h->blendShapeNames, i);
}
DT_EXPORT const char* dt_dna_animated_map_name(const DnaHandle* h, std::uint32_t i) {
    return nameAt(h->animatedMapNames, i);
}
