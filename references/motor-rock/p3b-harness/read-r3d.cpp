#include "res/R3DFile.h"

static_assert(sizeof(int) == 4, "Motor Rock reader expects 32-bit int on this target");
static_assert(sizeof(bool) == 1, "Motor Rock reader expects 8-bit bool on this target");
static_assert(sizeof(float) == 4, "R3D fixture expects 32-bit float");

int main(int argc, char** argv) {
    if (argc != 2) {
        std::cerr << "usage: r3d-reader-harness <file.r3d>\n";
        return 64;
    }

    try {
        std::ifstream stream(argv[1], std::ios::binary);
        if (!stream) throw std::runtime_error("cannot open R3D file");

        r3d::res::MeshData mesh;
        r3d::res::R3DMeshFile reader;
        reader.LoadFromStream(mesh, stream);

        std::cout << std::setprecision(9);
        std::cout << "MESH " << mesh.vb.vertexCount << ' ' << mesh.fb.faceCount << ' ' << mesh.faceGroups.size() << '\n';
        for (uint32_t vertex = 0; vertex < mesh.vb.vertexCount; ++vertex) {
            const auto* values = reinterpret_cast<const float*>(mesh.vb.bytes.data() + static_cast<size_t>(vertex) * mesh.vb.vertexSize);
            std::cout << "V " << vertex;
            for (size_t i = 0; i < 8; ++i) std::cout << ' ' << values[i];
            std::cout << '\n';
        }
        const auto* indices = reinterpret_cast<const uint32_t*>(mesh.fb.bytes.data());
        for (uint32_t face = 0; face < mesh.fb.faceCount; ++face)
            std::cout << "F " << face << ' ' << indices[face * 3] << ' ' << indices[face * 3 + 1] << ' ' << indices[face * 3 + 2] << '\n';
        for (const auto& group : mesh.faceGroups)
            std::cout << "G " << group.mathId << ' ' << group.sFace << ' ' << group.faceCnt << '\n';
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "R3D_READ_ERROR " << error.what() << '\n';
        return 2;
    }
}
