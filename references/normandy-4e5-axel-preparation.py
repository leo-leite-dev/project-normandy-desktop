"""Prepare an isolated Axel Ryder V3 copy for projection; never write the source."""

import hashlib
import json
import math
import os
import shutil
import sys

import bmesh
import bpy


ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(ROOT, "normandy-4e2c-mesh-repair"))
import diagnose_axel_mesh as mesh_tools
sys.path.insert(0, os.path.join(ROOT, "normandy-4e3a-uv-review"))
import prepare_axel_ryder_uv as uv_tools
from repair_axel_normals import winding_plan

SOURCE_SHA256 = uv_tools.EXPECTED_ASSET_SHA256
FLAT_COLOR = (0.72, 0.75, 0.78, 1.0)
FLIP_FACE_COUNT = 7


def sha256(path):
    return uv_tools.sha256_file(path)


def get_mesh():
    meshes = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
    if len(meshes) != 1:
        raise RuntimeError(f"Esperada uma única malha; encontradas {len(meshes)}.")
    return meshes[0]


def apply_confirmed_winding_fix(obj):
    faces, same_direction_edges, conflicts = winding_plan(obj.data)
    if len(faces) != FLIP_FACE_COUNT or len(same_direction_edges) != FLIP_FACE_COUNT or conflicts:
        raise RuntimeError("O diagnóstico de winding divergiu da auditoria aprovada; cancelando.")
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.faces.ensure_lookup_table()
    bmesh.ops.reverse_faces(bm, faces=[bm.faces[index] for index in faces])
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()
    remaining_faces, remaining_edges, remaining_conflicts = winding_plan(obj.data)
    if remaining_faces or remaining_edges or remaining_conflicts:
        raise RuntimeError("Persistiram conflitos de orientação após correção localizada.")
    return faces


def make_material():
    material = bpy.data.materials.new("Axel Ryder — neutral projection base")
    material.diffuse_color = FLAT_COLOR
    material.use_nodes = True
    shader = material.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = FLAT_COLOR
    shader.inputs["Metallic"].default_value = 0.0
    shader.inputs["Roughness"].default_value = 0.72
    return material


def write_json(path, payload):
    with open(path, "x", encoding="utf-8") as stream:
        json.dump(payload, stream, ensure_ascii=False, indent=2)


def main(args):
    if len(args) != 2:
        raise RuntimeError("Uso: blender --background --python script.py -- <approved-v3.glb> <candidate-dir>")
    source, output_dir = map(os.path.abspath, args)
    if sha256(source) != SOURCE_SHA256:
        raise RuntimeError("A origem não corresponde ao hash da V3 aprovada.")
    if os.path.exists(output_dir):
        raise RuntimeError("O destino já existe; recusando sobrescrita.")
    os.makedirs(output_dir, exist_ok=False)
    staged_source = os.path.join(output_dir, "approved-v3-source-copy.glb")
    shutil.copy2(source, staged_source)
    if sha256(staged_source) != SOURCE_SHA256:
        raise RuntimeError("A cópia isolada não corresponde à V3 aprovada.")

    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene, cameras = uv_tools.create_review_scene()
    bpy.ops.import_scene.gltf(filepath=staged_source)
    obj = get_mesh()
    before_fingerprint = uv_tools.canonical_geometry_sha256([obj])
    before_topology = uv_tools.topology_stats([obj])
    before_bounds = uv_tools.mesh_bounds([obj])
    flipped_faces = apply_confirmed_winding_fix(obj)

    neutral = uv_tools.create_material("Axel Ryder neutral preview")
    before_renders = uv_tools.render_views([obj], cameras, os.path.join(output_dir, "renders-geometry"), neutral)
    obj.data.materials.clear()
    uv = obj.data.uv_layers.new(name="UVMap")
    obj.data.uv_layers.active = uv
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(
        angle_limit=math.radians(82.0), island_margin=0.0002,
        area_weight=0.0, correct_aspect=True, scale_to_bounds=False,
    )
    bpy.ops.uv.pack_islands(margin=0.0003, rotate=True, scale=True)
    bpy.ops.object.mode_set(mode="OBJECT")
    uv_metrics = uv_tools.uv_analysis(obj)
    if uv_metrics["degenerateUvTriangles"] != 0 or uv_metrics["trianglesOutsideUnitSquare"] != 0:
        raise RuntimeError("Auditoria UV detectou UVs degenerados ou fora do espaço unitário.")
    if uv_metrics["overlapSampling"]["overlapPercentOfOccupiedPixels"] > 2.0:
        raise RuntimeError("Sobreposição UV amostrada excede o limite de 2%; não exportando candidato.")
    after_uv_fingerprint = uv_tools.canonical_geometry_sha256([obj])
    if after_uv_fingerprint != before_fingerprint:
        raise RuntimeError("O fingerprint geométrico mudou durante o unwrap.")

    uv_checker = uv_tools.create_material("Temporary UV checker — not exported", checker=True)
    checker_renders = uv_tools.render_views([obj], cameras, os.path.join(output_dir, "renders-uv-checker"), uv_checker)
    layout_path = os.path.join(output_dir, "uv-island-layout.png")
    layout_result = uv_tools.export_uv_layout(obj, layout_path)

    obj.data.materials.clear()
    obj.data.materials.append(make_material())
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    candidate = os.path.join(output_dir, "axel-ryder-v3-projection-prep.glb")
    bpy.ops.export_scene.gltf(
        filepath=candidate, export_format="GLB", use_selection=True,
        export_materials="EXPORT", export_texcoords=True, export_normals=True,
        export_apply=False, export_cameras=False, export_lights=False, export_animations=False,
    )
    if not os.path.isfile(candidate) or os.path.getsize(candidate) > uv_tools.MAX_GLB_BYTES:
        raise RuntimeError("GLB candidato ausente ou acima do limite de tamanho.")
    candidate_hash = sha256(candidate)
    candidate_json = uv_tools.read_glb_json(candidate)
    gltf_summary = uv_tools.gltf_geometry_summary(candidate_json)
    if gltf_summary["uvPrimitiveCount"] != 1 or gltf_summary["materialCount"] != 1:
        raise RuntimeError("O GLB exportado não contém exatamente um primitive com UV e material.")

    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene, cameras = uv_tools.create_review_scene()
    bpy.ops.import_scene.gltf(filepath=candidate)
    imported = get_mesh()
    after_fingerprint = uv_tools.canonical_geometry_sha256([imported])
    after_topology = uv_tools.topology_stats([imported])
    if after_fingerprint != before_fingerprint:
        raise RuntimeError("Fingerprint geométrico divergente após exportação/reimportação.")
    if not imported.data.uv_layers or not imported.data.materials:
        raise RuntimeError("UV ou material não sobreviveu à reimportação do GLB.")
    validation_material = uv_tools.create_material("Neutral export validation render")
    after_renders = uv_tools.render_views([imported], cameras, os.path.join(output_dir, "renders-glb-reimport"), validation_material)
    silhouette = {}
    for view in ("front", "side", "top", "perspective"):
        before_mask, _ = mesh_tools.neutral.silhouette(before_renders[view])
        after_mask, _ = mesh_tools.neutral.silhouette(after_renders[view])
        union = before_mask | after_mask
        silhouette[view] = round(len(before_mask & after_mask) / len(union), 8) if union else 1.0

    report = {
        "schema": "normandy-4e5-axel-projection-preparation-v1",
        "status": "isolated_projection_preparation_candidate",
        "sourcePath": source,
        "sourceSha256": SOURCE_SHA256,
        "stagedSourcePath": staged_source,
        "stagedSourceSha256": sha256(staged_source),
        "candidatePath": candidate,
        "candidateSha256": candidate_hash,
        "candidateBytes": os.path.getsize(candidate),
        "blenderVersion": bpy.app.version_string,
        "geometryRepair": {
            "operation": "reverse face winding only on seven locally inconsistent faces",
            "faceIndices": flipped_faces,
            "positionsChanged": False,
            "facesAddedOrDeleted": False,
            "sourceTopology": before_topology,
            "topologyAfterReimport": after_topology,
            "remainingBoundaryEdges": before_topology["boundaryEdges"],
            "remainingNonManifoldEdges": before_topology["nonManifoldEdges"],
            "boundaryAssessment": "222 edges in 134 small, branched/open groups; no safe missing-face loop identified. Preserve openings including wheel arches, grille/intakes, exhaust gaps and diffuser.",
            "nonManifoldAssessment": "520 edges in 374 localized intersection groups (219 edges with 3 incident faces, 301 with 4); interpreted as overlapping/intersecting surfaces, no indiscriminate merge/fill.",
            "unresolvedVisualDefects": "irregular rocker/exhaust transitions and dents/facets remain; references do not constrain hidden surfaces enough for a safe reconstruction.",
        },
        "geometryFingerprint": {
            "source": before_fingerprint,
            "afterUv": after_uv_fingerprint,
            "afterGlbReimport": after_fingerprint,
            "unchanged": before_fingerprint == after_uv_fingerprint == after_fingerprint,
            "bounds": [round(float(value), 6) for value in before_bounds[3]],
        },
        "uv": {
            "method": "Blender Smart UV Project (82 degrees) + Pack Islands",
            "metrics": uv_metrics,
            "layoutPath": layout_path if layout_result.get("saved") else None,
            "checkerRenders": checker_renders,
        },
        "material": {
            "name": "Axel Ryder — neutral projection base",
            "baseColorLinear": list(FLAT_COLOR),
            "metallic": 0.0,
            "roughness": 0.72,
            "textures": 0,
        },
        "gltfSummary": gltf_summary,
        "silhouetteIouBeforeVsReimport": silhouette,
        "rendersBefore": before_renders,
        "rendersAfterReimport": after_renders,
        "sourceWritten": False,
        "paintingPerformed": False,
    }
    write_json(os.path.join(output_dir, "preparation-report.json"), report)
    print("AXEL_PROJECTION_PREP=" + json.dumps(report, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main(sys.argv[sys.argv.index("--") + 1:])
