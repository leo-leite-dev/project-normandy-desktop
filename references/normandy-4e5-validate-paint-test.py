"""Read-only GLB and geometry validation for the Axel paint test candidate."""

import hashlib
import json
import os
import sys

import bpy

ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(ROOT, "normandy-4e3a-uv-review"))
import prepare_axel_ryder_uv as uv_tools


def glb_digest(path):
    return uv_tools.sha256_file(path)


def import_asset(path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=path)
    objects = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
    if len(objects) != 1:
        raise RuntimeError(f"Esperada uma malha em {path}; encontradas {len(objects)}.")
    return objects[0]


def main(args):
    if len(args) != 3:
        raise RuntimeError("Uso: blender --background --python validator.py -- <input.glb> <candidate.glb> <report.json>")
    source, candidate, report_path = map(os.path.abspath, args)
    source_hash = glb_digest(source)
    candidate_hash = glb_digest(candidate)
    source_obj = import_asset(source)
    source_fingerprint = uv_tools.canonical_geometry_sha256([source_obj])
    source_topology = uv_tools.topology_stats([source_obj])
    source_bounds = [round(float(value), 7) for value in uv_tools.mesh_bounds([source_obj])[3]]
    candidate_obj = import_asset(candidate)
    candidate_fingerprint = uv_tools.canonical_geometry_sha256([candidate_obj])
    candidate_topology = uv_tools.topology_stats([candidate_obj])
    candidate_bounds = [round(float(value), 7) for value in uv_tools.mesh_bounds([candidate_obj])[3]]
    gltf = uv_tools.gltf_geometry_summary(uv_tools.read_glb_json(candidate))
    materials = []
    for material in candidate_obj.data.materials:
        material_data = {"name": material.name, "hasNodes": bool(material.node_tree)}
        if material.node_tree:
            material_data["imageTextureNodes"] = sum(node.type == "TEX_IMAGE" for node in material.node_tree.nodes)
            material_data["linkedImageTextureNodes"] = sum(
                node.type == "TEX_IMAGE" and any(output.is_linked for output in node.outputs)
                for node in material.node_tree.nodes
            )
        materials.append(material_data)
    geometry_unchanged = (
        source_fingerprint == candidate_fingerprint
        and source_topology["triangles"] == candidate_topology["triangles"]
        and source_bounds == candidate_bounds
    )
    texture_linked = bool(materials) and any(item.get("linkedImageTextureNodes", 0) > 0 for item in materials)
    if not geometry_unchanged:
        raise RuntimeError("A comparação de fingerprint, triângulos ou bounds encontrou mudança geométrica.")
    if not texture_linked or gltf["textureCount"] != 1 or gltf["imageCount"] != 1:
        raise RuntimeError("O GLB reimportado não confirmou uma textura base-color ligada ao material.")
    report = {
        "schema": "normandy-4e5-paint-test-validation-v1",
        "status": "passed",
        "sourcePath": source,
        "sourceSha256": source_hash,
        "candidatePath": candidate,
        "candidateSha256": candidate_hash,
        "geometry": {
            "canonicalFingerprintSource": source_fingerprint,
            "canonicalFingerprintCandidate": candidate_fingerprint,
            "fingerprintUnchanged": source_fingerprint == candidate_fingerprint,
            "trianglesSourceCandidate": [source_topology["triangles"], candidate_topology["triangles"]],
            "facesSourceCandidate": [source_topology["faces"], candidate_topology["faces"]],
            "boundsSourceCandidate": [source_bounds, candidate_bounds],
            "boundsUnchanged": source_bounds == candidate_bounds,
            "vertexCountsMayDifferAtUvSeams": [source_topology["vertices"], candidate_topology["vertices"]],
        },
        "gltf": gltf,
        "materials": materials,
        "geometryUnchanged": geometry_unchanged,
        "textureLinked": texture_linked,
        "paintingOnly": True,
    }
    with open(report_path, "x", encoding="utf-8") as stream:
        json.dump(report, stream, ensure_ascii=False, indent=2)
    print("AXEL_PAINT_VALIDATION=" + json.dumps(report, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main(sys.argv[sys.argv.index("--") + 1:])
