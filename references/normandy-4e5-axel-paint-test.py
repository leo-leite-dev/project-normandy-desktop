"""Create a non-generative two-color paint test on the prepared Axel V3 copy."""

import array
import hashlib
import json
import math
import os
import sys

import bpy
from mathutils import Vector


ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(ROOT, "normandy-4e3a-uv-review"))
import prepare_axel_ryder_uv as uv_tools

INPUT_SHA256 = "c4636a0a9489628181f7444c632444934f179c9ff90d645b731aa8c227668cda"
IMAGE_SIZE = 2048
BLACK = (0.012, 0.014, 0.018, 1.0)
RED = (0.68, 0.012, 0.025, 1.0)


def sha256(path):
    return uv_tools.sha256_file(path)


def mesh_object():
    meshes = [item for item in bpy.context.scene.objects if item.type == "MESH"]
    if len(meshes) != 1:
        raise RuntimeError(f"Esperada uma malha no GLB técnico, encontradas {len(meshes)}.")
    return meshes[0]


def report_json(path, data):
    with open(path, "x", encoding="utf-8") as stream:
        json.dump(data, stream, ensure_ascii=False, indent=2)


def frame_review_cameras(cameras):
    for camera, _direction in cameras.values():
        if camera.data.type == "ORTHO":
            camera.data.ortho_scale = 1.35


def is_red_panel(center, normal, bounds_min, bounds_max):
    """Coarse symmetric door-side region; color follows existing face centers only."""
    width = bounds_max.x - bounds_min.x
    length = bounds_max.y - bounds_min.y
    height = bounds_max.z - bounds_min.z
    side_surface = abs(normal.x) >= 0.78 and abs(center.x) >= width * 0.27
    central_side = abs(center.y) <= length * 0.19
    door_height = bounds_min.z + height * 0.43 <= center.z <= bounds_min.z + height * 0.68
    return side_surface and central_side and door_height


def make_two_color_texture(obj, filepath):
    mesh = obj.data
    if not mesh.uv_layers:
        raise RuntimeError("A malha técnica de entrada não possui UVs.")
    mesh.calc_loop_triangles()
    uv_layer = mesh.uv_layers.active
    if uv_layer is None:
        raise RuntimeError("Não há camada UV ativa.")

    bounds_min = Vector(tuple(min(vertex.co[axis] for vertex in mesh.vertices) for axis in range(3)))
    bounds_max = Vector(tuple(max(vertex.co[axis] for vertex in mesh.vertices) for axis in range(3)))
    red_faces = set()
    for polygon in mesh.polygons:
        if is_red_panel(polygon.center, polygon.normal, bounds_min, bounds_max):
            red_faces.add(polygon.index)

    # Rasterize the existing UV triangles to flat black/red texels. No graphics,
    # gradients, labels, decals, geometry, or face boundaries are introduced.
    pixels = array.array("f", [BLACK[0], BLACK[1], BLACK[2], 1.0]) * (IMAGE_SIZE * IMAGE_SIZE)
    red_triangle_pixels = 0
    colored_triangle_count = 0
    for triangle in mesh.loop_triangles:
        if triangle.polygon_index not in red_faces:
            continue
        colored_triangle_count += 1
        uvs = [Vector(uv_layer.data[loop_index].uv) for loop_index in triangle.loops]
        ax, ay = uvs[0].x * IMAGE_SIZE, uvs[0].y * IMAGE_SIZE
        bx, by = uvs[1].x * IMAGE_SIZE, uvs[1].y * IMAGE_SIZE
        cx, cy = uvs[2].x * IMAGE_SIZE, uvs[2].y * IMAGE_SIZE
        denominator = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
        if abs(denominator) <= 1e-10:
            raise RuntimeError("Triângulo UV degenerado encontrado ao rasterizar a pintura.")
        x0 = max(0, int(math.floor(min(ax, bx, cx))))
        x1 = min(IMAGE_SIZE - 1, int(math.ceil(max(ax, bx, cx))))
        y0 = max(0, int(math.floor(min(ay, by, cy))))
        y1 = min(IMAGE_SIZE - 1, int(math.ceil(max(ay, by, cy))))
        for y in range(y0, y1 + 1):
            py = y + 0.5
            row = y * IMAGE_SIZE
            for x in range(x0, x1 + 1):
                px = x + 0.5
                wa = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / denominator
                wb = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / denominator
                wc = 1.0 - wa - wb
                if min(wa, wb, wc) >= -1e-8:
                    pixel_index = (row + x) * 4
                    pixels[pixel_index] = RED[0]
                    pixels[pixel_index + 1] = RED[1]
                    pixels[pixel_index + 2] = RED[2]
                    red_triangle_pixels += 1

    if not red_faces or not colored_triangle_count or not red_triangle_pixels:
        raise RuntimeError("A regra de pintura não selecionou faces UV; nenhum GLB será produzido.")

    image = bpy.data.images.new("Axel Ryder — black red paint test", width=IMAGE_SIZE, height=IMAGE_SIZE, alpha=True)
    image.pixels.foreach_set(pixels)
    image.filepath_raw = filepath
    image.file_format = "PNG"
    image.save()
    image.pack()

    material = bpy.data.materials.new("Axel Ryder — black and red paint test")
    material.diffuse_color = (BLACK[0], BLACK[1], BLACK[2], 1.0)
    material.use_nodes = True
    nodes = material.node_tree.nodes
    shader = nodes.get("Principled BSDF")
    shader.inputs["Metallic"].default_value = 0.05
    shader.inputs["Roughness"].default_value = 0.48
    tex = nodes.new("ShaderNodeTexImage")
    tex.name = "Black and red base color texture"
    tex.image = image
    tex.interpolation = "Linear"
    material.node_tree.links.new(tex.outputs["Color"], shader.inputs["Base Color"])
    return material, image, {
        "faceCountRed": len(red_faces),
        "faceCountTotal": len(mesh.polygons),
        "triangleCountRed": colored_triangle_count,
        "redRasterSamples": red_triangle_pixels,
        "rule": "Symmetric central door-side faces selected by existing face center and normal; all other faces black.",
    }


def main(args):
    if len(args) != 2:
        raise RuntimeError("Uso: blender --background --python script.py -- <technical-copy.glb> <new-staging-dir>")
    source, output_dir = map(os.path.abspath, args)
    if sha256(source) != INPUT_SHA256:
        raise RuntimeError("A entrada não corresponde ao GLB técnico UV aprovado para este teste.")
    if os.path.exists(output_dir):
        raise RuntimeError("O staging de saída já existe; recusando sobrescrita.")
    os.makedirs(output_dir, exist_ok=False)

    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene, cameras = uv_tools.create_review_scene()
    frame_review_cameras(cameras)
    bpy.ops.import_scene.gltf(filepath=source)
    obj = mesh_object()
    geometry_before = uv_tools.canonical_geometry_sha256([obj])
    topology_before = uv_tools.topology_stats([obj])
    bounds_before = uv_tools.mesh_bounds([obj])[3]
    before_material = uv_tools.create_material("Temporary neutral geometry comparison")
    before_renders = uv_tools.render_views([obj], cameras, os.path.join(output_dir, "renders-before"), before_material)

    texture_path = os.path.join(output_dir, "axel-ryder-black-red-basecolor.png")
    paint_material, image, paint_stats = make_two_color_texture(obj, texture_path)
    obj.data.materials.clear()
    obj.data.materials.append(paint_material)
    painted_renders = uv_tools.render_views([obj], cameras, os.path.join(output_dir, "preview"), paint_material)
    preview = painted_renders["perspective"]

    candidate = os.path.join(output_dir, "axel-ryder-v3-black-red-paint-test.glb")
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.export_scene.gltf(
        filepath=candidate, export_format="GLB", use_selection=True,
        export_materials="EXPORT", export_texcoords=True, export_normals=True,
        export_apply=False, export_cameras=False, export_lights=False, export_animations=False,
    )
    if not os.path.isfile(candidate) or os.path.getsize(candidate) > uv_tools.MAX_GLB_BYTES:
        raise RuntimeError("GLB texturizado não foi criado ou excede o limite de tamanho.")
    candidate_hash = sha256(candidate)
    gltf_summary = uv_tools.gltf_geometry_summary(uv_tools.read_glb_json(candidate))
    if gltf_summary["uvPrimitiveCount"] != 1 or gltf_summary["materialCount"] != 1 or gltf_summary["textureCount"] != 1 or gltf_summary["imageCount"] != 1:
        raise RuntimeError(f"Material/textura/UV faltando no GLB exportado: {gltf_summary}")

    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene, cameras = uv_tools.create_review_scene()
    frame_review_cameras(cameras)
    bpy.ops.import_scene.gltf(filepath=candidate)
    imported = mesh_object()
    geometry_after = uv_tools.canonical_geometry_sha256([imported])
    topology_after = uv_tools.topology_stats([imported])
    bounds_after = uv_tools.mesh_bounds([imported])[3]
    if geometry_after != geometry_before:
        raise RuntimeError("A geometria canônica mudou entre entrada e GLB reimportado.")
    if len(imported.data.uv_layers) < 1 or not imported.data.materials:
        raise RuntimeError("UV ou material não sobreviveu à reimportação.")
    if not imported.data.materials[0].node_tree or not any(node.type == "TEX_IMAGE" for node in imported.data.materials[0].node_tree.nodes):
        raise RuntimeError("A textura incorporada não está ligada ao material reimportado.")

    report = {
        "schema": "normandy-4e5-axel-black-red-paint-test-v1",
        "status": "temporary_textured_glb_validated",
        "inputPath": source,
        "inputSha256": INPUT_SHA256,
        "outputPath": candidate,
        "outputSha256": candidate_hash,
        "outputBytes": os.path.getsize(candidate),
        "texturePath": texture_path,
        "textureSha256": sha256(texture_path),
        "previewPath": preview,
        "beforeRenders": before_renders,
        "previewRenders": painted_renders,
        "paint": {
            "source": "procedural two-color pixel fill from existing UV triangles; no generative model or external artwork",
            "resolution": [IMAGE_SIZE, IMAGE_SIZE],
            "blackLinear": list(BLACK),
            "redLinear": list(RED),
            **paint_stats,
        },
        "material": {"name": paint_material.name, "metallic": 0.05, "roughness": 0.48},
        "geometryComparison": {
            "canonicalFingerprintBefore": geometry_before,
            "canonicalFingerprintAfterReimport": geometry_after,
            "canonicalFingerprintUnchanged": geometry_before == geometry_after,
            "faceCountBeforeAfter": [topology_before["faces"], topology_after["faces"]],
            "trianglesBeforeAfter": [topology_before["triangles"], topology_after["triangles"]],
            "boundsBeforeAfter": [
                [round(float(value), 7) for value in bounds_before],
                [round(float(value), 7) for value in bounds_after],
            ],
        },
        "gltfSummary": gltf_summary,
        "paintingPerformed": True,
        "generativeInferencePerformed": False,
        "sourceGlbWritten": False,
    }
    report_json(os.path.join(output_dir, "paint-test-report.json"), report)
    print("AXEL_BLACK_RED_PAINT_TEST=" + json.dumps(report, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main(sys.argv[sys.argv.index("--") + 1:])
