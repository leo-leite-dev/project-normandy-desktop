import bpy
import hashlib
import json
import os
import struct
import sys
from mathutils import Matrix, Vector


def read_glb(path):
    with open(path, "rb") as stream:
        header = stream.read(12)
        if len(header) != 12 or header[:4] != b"glTF":
            raise RuntimeError("GLB sem cabeçalho válido: " + path)
        version, total = struct.unpack("<II", header[4:])
        if version != 2 or total != os.path.getsize(path):
            raise RuntimeError("Versão ou tamanho GLB inválido: " + path)
        chunk_length, chunk_type = struct.unpack("<I4s", stream.read(8))
        if chunk_type != b"JSON":
            raise RuntimeError("Chunk JSON ausente no GLB: " + path)
        return json.loads(stream.read(chunk_length).decode("utf-8"))


def sha256(path):
    value = hashlib.sha256()
    with open(path, "rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            value.update(chunk)
    return value.hexdigest()


def silhouette(path):
    image = bpy.data.images.load(path, check_existing=False)
    width, height = image.size
    pixels = list(image.pixels)
    mask = set()
    min_x, min_y, max_x, max_y = width, height, -1, -1
    for y in range(height):
        for x in range(width):
            alpha = pixels[(y * width + x) * 4 + 3]
            if alpha > 0.5:
                mask.add(y * width + x)
                min_x, min_y = min(min_x, x), min(min_y, y)
                max_x, max_y = max(max_x, x), max(max_y, y)
    bpy.data.images.remove(image)
    bbox = None if not mask else [min_x, min_y, max_x + 1, max_y + 1]
    return mask, {"foregroundPixels": len(mask), "bbox": bbox}


def gltf_summary(document):
    meshes = document.get("meshes", [])
    primitives = [primitive for mesh in meshes for primitive in mesh.get("primitives", [])]
    triangles = 0
    for primitive in primitives:
        if primitive.get("mode", 4) != 4:
            raise RuntimeError("O GLB de refinamento contém primitiva que não é TRIANGLES.")
        accessors = document.get("accessors", [])
        index_accessor = primitive.get("indices")
        if index_accessor is None:
            position_accessor = primitive.get("attributes", {}).get("POSITION")
            if position_accessor is None or position_accessor >= len(accessors):
                raise RuntimeError("Primitiva GLB sem atributo POSITION válido.")
            count = accessors[position_accessor]["count"]
        else:
            if not isinstance(index_accessor, int) or index_accessor >= len(accessors):
                raise RuntimeError("Primitiva GLB referencia índice inválido.")
            count = accessors[index_accessor]["count"]
        triangles += count // 3
    return {
        "meshCount": len(meshes),
        "primitiveCount": len(primitives),
        "triangles": triangles,
        "uvPrimitiveCount": sum("TEXCOORD_0" in primitive.get("attributes", {}) for primitive in primitives),
        "materialCount": len(document.get("materials", [])),
        "textureCount": len(document.get("textures", [])),
        "imageCount": len(document.get("images", [])),
    }


def mesh_statistics(objects):
    stats = {
        "meshObjects": len(objects), "vertices": 0, "edges": 0,
        "faces": 0, "triangles": 0, "connectedParts": 0,
        "boundaryEdges": 0, "nonManifoldEdges": 0,
        "degenerateTriangles": 0, "dimensions": [0.0, 0.0, 0.0],
    }
    corners = []
    for obj in objects:
        mesh = obj.data
        vertex_count = len(mesh.vertices)
        stats["vertices"] += vertex_count
        stats["edges"] += len(mesh.edges)
        stats["faces"] += len(mesh.polygons)
        mesh.calc_loop_triangles()
        stats["triangles"] += len(mesh.loop_triangles)
        edge_faces = {}
        parent = list(range(vertex_count))
        sizes = [1] * vertex_count

        def find(vertex):
            while parent[vertex] != vertex:
                parent[vertex] = parent[parent[vertex]]
                vertex = parent[vertex]
            return vertex

        def union(left, right):
            root_left, root_right = find(left), find(right)
            if root_left == root_right:
                return
            if sizes[root_left] < sizes[root_right]:
                root_left, root_right = root_right, root_left
            parent[root_right] = root_left
            sizes[root_left] += sizes[root_right]

        for triangle in mesh.loop_triangles:
            a, b, c = triangle.vertices
            if a == b or b == c or c == a:
                stats["degenerateTriangles"] += 1
                continue
            union(a, b)
            union(b, c)
            union(c, a)
            for left, right in ((a, b), (b, c), (c, a)):
                key = (min(left, right), max(left, right))
                edge_faces[key] = edge_faces.get(key, 0) + 1
        stats["boundaryEdges"] += sum(count == 1 for count in edge_faces.values())
        stats["nonManifoldEdges"] += sum(count > 2 for count in edge_faces.values())
        stats["connectedParts"] += len({find(index) for index in range(vertex_count)})
        corners.extend(obj.matrix_world @ Vector(corner) for corner in obj.bound_box)

    if corners:
        stats["dimensions"] = [
            round(float(max(point[axis] for point in corners) - min(point[axis] for point in corners)), 6)
            for axis in range(3)
        ]
    return stats


def scene_for_render(output_dir):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    engines = {item.identifier for item in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items}
    scene.render.engine = "BLENDER_EEVEE_NEXT" if "BLENDER_EEVEE_NEXT" in engines else "BLENDER_EEVEE"
    scene.render.resolution_x = 960
    scene.render.resolution_y = 720
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.film_transparent = True
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "Medium High Contrast"
    world = bpy.data.worlds.new("Normandy geometry review world")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.09, 0.11, 0.14, 1.0)
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.6
    scene.world = world

    neutral = bpy.data.materials.new("Neutral gray review material (memory only)")
    neutral.diffuse_color = (0.55, 0.58, 0.62, 1.0)
    neutral.use_nodes = True
    shader = neutral.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = (0.55, 0.58, 0.62, 1.0)
    shader.inputs["Metallic"].default_value = 0.0
    shader.inputs["Roughness"].default_value = 0.68
    for name, location, energy, size, color in (
        ("Key", (4, -5, 7), 750, 5.0, (1.0, 0.78, 0.62)),
        ("Fill", (2, 5, 4), 600, 4.0, (0.55, 0.68, 1.0)),
        ("Rim", (-5, -1, 5), 800, 3.5, (1.0, 0.34, 0.12)),
    ):
        data = bpy.data.lights.new(name, "AREA")
        data.energy, data.shape, data.size, data.color = energy, "DISK", size, color
        lamp = bpy.data.objects.new(name, data)
        scene.collection.objects.link(lamp)
        lamp.location = location

    views = {
        "front": (Vector((1, -0.08, 0.22)), "ORTHO", 7.2),
        "side": (Vector((0, -1, 0.18)), "ORTHO", 7.2),
        "top": (Vector((0, 0, 1)), "ORTHO", 7.2),
        "perspective": (Vector((1.2, -1.7, 0.85)), "PERSP", 0.0),
    }
    cameras = {}
    for view, (_, kind, scale) in views.items():
        data = bpy.data.cameras.new("Review " + view)
        data.type = kind
        if kind == "ORTHO":
            data.ortho_scale = scale
        else:
            data.lens = 50
        camera = bpy.data.objects.new("Review " + view, data)
        scene.collection.objects.link(camera)
        cameras[view] = camera
    scene.render.filepath = output_dir
    return scene, neutral, views, cameras


def normalize(objects, target_xy=5.2):
    corners = [obj.matrix_world @ Vector(corner) for obj in objects for corner in obj.bound_box]
    minimum = Vector(tuple(min(point[axis] for point in corners) for axis in range(3)))
    maximum = Vector(tuple(max(point[axis] for point in corners) for axis in range(3)))
    dimensions = maximum - minimum
    scale = target_xy / max(dimensions.x, dimensions.y)
    transform = Matrix.Translation(Vector((
        -((minimum.x + maximum.x) * 0.5) * scale,
        -((minimum.y + maximum.y) * 0.5) * scale,
        -minimum.z * scale,
    ))) @ Matrix.Scale(scale, 4)
    for obj in objects:
        obj.matrix_world = transform @ obj.matrix_world
    return [round(float(value * scale), 6) for value in dimensions]


def render_glb(path, label, output_dir, detailed_topology):
    os.makedirs(output_dir, exist_ok=False)
    scene, neutral, views, cameras = scene_for_render(output_dir)
    document = read_glb(path)
    summary = gltf_summary(document)
    bpy.ops.import_scene.gltf(filepath=path)
    objects = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
    if not objects:
        raise RuntimeError("O GLB não contém malhas: " + path)
    dimensions = normalize(objects)
    for obj in objects:
        obj.data.materials.clear()
        obj.data.materials.append(neutral)
    mesh = mesh_statistics(objects) if detailed_topology else None
    scene.view_layers[0].update()
    normalized = Vector(dimensions)
    target = Vector((0, 0, normalized.z * 0.5))
    radius = max(normalized.x, normalized.y, normalized.z, 0.1)
    renders = {}
    masks = {}
    for view, (direction, kind, _) in views.items():
        direction = direction.normalized()
        camera = cameras[view]
        camera.location = target + direction * (radius * (2.4 if kind == "PERSP" else 3.0))
        camera.rotation_euler = (target - camera.location).to_track_quat("-Z", "X" if view == "top" else "Y").to_euler()
        scene.camera = camera
        render_path = os.path.join(output_dir, label + "-" + view + ".png")
        scene.render.filepath = render_path
        bpy.ops.render.render(write_still=True)
        mask, mask_summary = silhouette(render_path)
        renders[view] = {"path": render_path, **mask_summary}
        masks[view] = mask
    return {"path": path, "sha256": sha256(path), "bytes": os.path.getsize(path), "gltf": summary,
            "mesh": mesh, "normalizedDimensions": dimensions, "renders": renders, "masks": masks}


def compare_masks(reference, candidate):
    report = {}
    for view in ("front", "side", "top", "perspective"):
        left, right = reference["masks"][view], candidate["masks"][view]
        union = left | right
        intersection = left & right
        report[view] = {
            "referencePixels": len(left), "candidatePixels": len(right),
            "intersectionOverUnion": round(len(intersection) / len(union), 6) if union else 1.0,
            "referenceBounds": reference["renders"][view]["bbox"],
            "candidateBounds": candidate["renders"][view]["bbox"],
        }
    return report


if __name__ == "__main__":
    arguments = sys.argv[sys.argv.index("--") + 1:]
    if len(arguments) != 6:
        raise SystemExit("Usage: blender --background --python studio3d_geometry_refinement.py -- <source.glb> <refined.obj> <output.glb> <source-evidence-dir> <refined-evidence-dir> <report.json>")
    source_glb, refined_obj, output_glb, source_evidence_dir, refined_evidence_dir, report_path = map(os.path.abspath, arguments)
    if any(os.path.exists(path) for path in (output_glb, report_path, source_evidence_dir, refined_evidence_dir)):
        raise RuntimeError("Uma saída do refinamento já existe; nenhum arquivo será sobrescrito.")

    source = render_glb(source_glb, "source-raw", source_evidence_dir, False)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.wm.obj_import(filepath=refined_obj, global_scale=1.0, forward_axis="Y", up_axis="Z",
                          use_split_objects=False, use_split_groups=False, validate_meshes=False)
    meshes = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
    if len(meshes) != 1:
        raise RuntimeError("O OBJ de pós-processamento deve conter uma única malha.")
    refined_object = meshes[0]
    refined_object.data.materials.clear()
    refined_object.data.polygons.foreach_set("use_smooth", [True] * len(refined_object.data.polygons))
    refined_object.data.update()
    obj_face_count = len(refined_object.data.polygons)
    obj_vertex_count = len(refined_object.data.vertices)
    bpy.ops.object.select_all(action="DESELECT")
    refined_object.select_set(True)
    bpy.context.view_layer.objects.active = refined_object
    bpy.ops.export_scene.gltf(filepath=output_glb, export_format="GLB", use_selection=True,
                              export_materials="NONE", export_texcoords=False, export_normals=True,
                              export_apply=False, export_cameras=False, export_lights=False,
                              export_animations=False)

    output_document = read_glb(output_glb)
    output_summary = gltf_summary(output_document)
    if any(output_summary[key] for key in ("uvPrimitiveCount", "materialCount", "textureCount", "imageCount")):
        raise RuntimeError("O GLB refinado contém materiais, UVs ou imagens inesperados.")
    refined = render_glb(output_glb, "refined", refined_evidence_dir, True)
    duplicate_face_difference = obj_face_count - output_summary["triangles"]
    report = {
        "schema": "normandy-studio3d-geometry-refinement-v1",
        "status": "completed_for_manual_review",
        "blenderVersion": bpy.app.version_string,
        "renderer": "BLENDER_EEVEE",
        "resolution": [960, 720],
        "neutralMaterialOverrideInMemory": True,
        "sourceRaw": {key: value for key, value in source.items() if key != "masks"},
        "refinedGeometryOnly": {
            key: value for key, value in refined.items() if key != "masks"
        },
        "blenderExport": {
            "objVertices": obj_vertex_count,
            "objTriangles": obj_face_count,
            "glbTriangles": output_summary["triangles"],
            "triangleCountDifference": duplicate_face_difference,
            "objImporterValidation": False,
            "smoothNormalsInMemoryOnly": True,
        },
        "silhouetteComparisonToRaw": compare_masks(source, refined),
        "withinViewerFileSizeLimit": refined["bytes"] <= 64 * 1024 * 1024,
        "withinViewerTopologyAnalysisLimit": refined["gltf"]["triangles"] <= 250_000,
        "notes": [
            "PBR/UV/material export is disabled; neutral material and camera framing are temporary review overrides.",
            "Triangle-count difference, if nonzero, is reported explicitly for review.",
        ],
    }
    with open(report_path, "x", encoding="utf-8") as stream:
        json.dump(report, stream, ensure_ascii=False, indent=2)
    print("GEOMETRY_REFINEMENT_REPORT=" + json.dumps(report, ensure_ascii=False), flush=True)
