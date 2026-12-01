#pragma once

#include "stdafx.h"

constexpr int D3DFMT_INDEX32 = 32;

namespace r3d::res {

struct VertexData {
    enum Element { vtPos3 = 0, vtPos4, vtNormal, vtColor, vtTex0, vtTex1, vtTangent, vtBinormal, cElementEnd };
    struct Format {
        std::array<bool, cElementEnd> elements{};
        void set(Element element, bool enabled = true) { elements[static_cast<size_t>(element)] = enabled; }
        bool test(Element element) const { return elements[static_cast<size_t>(element)]; }
    };

    void SetFormat(const Format& value) {
        format = value;
        vertexSize = (format.test(vtPos3) ? 12U : 0U)
            + (format.test(vtPos4) ? 16U : 0U)
            + (format.test(vtNormal) ? 12U : 0U)
            + (format.test(vtColor) ? 4U : 0U)
            + (format.test(vtTex0) ? 8U : 0U)
            + (format.test(vtTex1) ? 8U : 0U)
            + (format.test(vtTangent) ? 12U : 0U)
            + (format.test(vtBinormal) ? 12U : 0U);
    }
    void SetVertexCount(int count) {
        if (count < 0) throw std::runtime_error("negative R3D vertex count");
        vertexCount = static_cast<uint32_t>(count);
    }
    void Init() { bytes.assign(static_cast<size_t>(vertexCount) * vertexSize, 0); }
    char* GetData() { return reinterpret_cast<char*>(bytes.data()); }
    unsigned GetSize() const { return static_cast<unsigned>(bytes.size()); }
    void Update() {}

    Format format;
    uint32_t vertexCount = 0;
    uint32_t vertexSize = 0;
    std::vector<uint8_t> bytes;
};

struct FaceData {
    void SetIndexFormat(int formatValue) { format = formatValue; }
    void SetFaceCount(int count) {
        if (count < 0) throw std::runtime_error("negative R3D face count");
        faceCount = static_cast<uint32_t>(count);
    }
    void Init() { bytes.assign(static_cast<size_t>(faceCount) * 3U * sizeof(uint32_t), 0); }
    char* GetData() { return reinterpret_cast<char*>(bytes.data()); }
    unsigned GetSize() const { return static_cast<unsigned>(bytes.size()); }
    void Update() {}

    int format = 0;
    uint32_t faceCount = 0;
    std::vector<uint8_t> bytes;
};

struct FaceGroup {
    int mathId = 0;
    int sFace = 0;
    int faceCnt = 0;
    int sVertex = 0;
    int vertexCnt = 0;
};

struct FormatRegistry {
    template <class T>
    void Add(const char*) {}
};

class MeshData {
public:
    using ResFormats = FormatRegistry;
    static ResFormats& GetResFormats() {
        static ResFormats registry;
        return registry;
    }

    void Init() {}
    void Update() {
        if (vb.vertexSize != 32 || !vb.format.test(VertexData::vtPos3)
            || !vb.format.test(VertexData::vtNormal) || !vb.format.test(VertexData::vtTex0)) {
            throw std::runtime_error("unexpected R3D vertex format");
        }
        uint32_t coveredFaces = 0;
        for (const auto& group : faceGroups) {
            if (group.sFace < 0 || group.faceCnt < 0 || group.sFace != static_cast<int>(coveredFaces))
                throw std::runtime_error("R3D groups are not a contiguous face partition");
            coveredFaces += static_cast<uint32_t>(group.faceCnt);
        }
        if (coveredFaces != fb.faceCount) throw std::runtime_error("R3D groups do not cover all faces");
        const auto* indices = reinterpret_cast<const uint32_t*>(fb.bytes.data());
        for (size_t i = 0; i < fb.bytes.size() / sizeof(uint32_t); ++i)
            if (indices[i] >= vb.vertexCount) throw std::runtime_error("R3D index out of range");
    }

    VertexData vb;
    FaceData fb;
    std::vector<FaceGroup> faceGroups;
};

class R3DMeshFile : public lsl::IOResource<MeshData> {
public:
    static void RegistredFile();
    void LoadFromStream(Resource& outData, std::istream& stream) override;
    void SaveToStream(const Resource& inData, std::ostream& stream) override;
};

}
