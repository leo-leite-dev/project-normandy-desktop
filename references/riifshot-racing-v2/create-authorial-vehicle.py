"""Create an original, P0-ready four-wheel vehicle model in Blender.

Coordinates use the numeric R3D source frame (X longitudinal, Y lateral,
Z vertical) before Blender's GLB Y-up conversion. Length is intentionally
un-calibrated: this script does not claim that one source unit equals one meter
and does not author a P1 mechanical profile.
"""

from __future__ import annotations

import hashlib
import json
import math
import sys
from pathlib import Path

import bpy
import bmesh
from mathutils import Matrix


SOURCE_FRAME = "R3D numeric frame: X longitudinal, Y lateral, Z vertical"
GLB_BASIS = "GLB Y-up: (x_glb, y_glb, z_glb) = (x_r3d, z_r3d, -y_r3d); numeric scale 1; meters uncalibrated"
WHEEL_MOUNTS_R3D = [
    {"id": "mount.front.positive-y", "componentId": "wheel.front.positive-y", "position": [0.919, 0.754, -0.250], "visualOffset": [0.050, 0.0, 0.0]},
    {"id": "mount.front.negative-y", "componentId": "wheel.front.negative-y", "position": [0.919, -0.754, -0.250], "visualOffset": [0.050, 0.0, 0.0]},
    {"id": "mount.rear.positive-y", "componentId": "wheel.rear.positive-y", "position": [-0.800, 0.754, -0.250], "visualOffset": [0.0, 0.0, 0.0]},
    {"id": "mount.rear.negative-y", "componentId": "wheel.rear.negative-y", "position": [-0.800, -0.754, -0.250], "visualOffset": [0.0, 0.0, 0.0]},
]
BODY_AABB_R3D = {"min": [-1.55339, -0.793131, -0.438524], "max": [1.79646, 0.768305, 0.847951]}
BODY_VISUAL_BOUNDS_R3D = {"min": [-1.558813, -0.781969, -0.599422], "max": [2.063797, 0.836399, 0.912136]}
WHEEL_VISUAL_HALF_EXTENTS_R3D = [0.450065, 0.275597, 0.449649]


def output_directory() -> Path:
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    if len(argv) != 1:
        raise RuntimeError("usage: blender --background --factory-startup --python create-authorial-vehicle.py -- <output-dir>")
    return Path(argv[0]).resolve()


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def gltf_mesh_node_name(blender_object_name: str) -> str:
    # Blender 5.3 preserves object names in exported glTF nodes.
    return blender_object_name


def clean_scene() -> None:
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for data_block in bpy.data.meshes:
        if data_block.users == 0:
            bpy.data.meshes.remove(data_block)
    for data_block in bpy.data.materials:
        if data_block.users == 0:
            bpy.data.materials.remove(data_block)


def make_material(name: str, color: tuple[float, float, float, float], metallic: float, roughness: float, alpha: float = 1.0) -> bpy.types.Material:
    material = bpy.data.materials.new(name)
    material.diffuse_color = color
    material.use_nodes = True
    principled = material.node_tree.nodes.get("Principled BSDF")
    if principled:
        principled.inputs["Base Color"].default_value = color
        principled.inputs["Metallic"].default_value = metallic
        principled.inputs["Roughness"].default_value = roughness
        principled.inputs["Alpha"].default_value = alpha
    if alpha < 1.0:
        if hasattr(material, "surface_render_method"):
            material.surface_render_method = "BLENDED"
        elif hasattr(material, "blend_method"):
            material.blend_method = "BLEND"
        if hasattr(material, "use_screen_refraction"):
            material.use_screen_refraction = True
    return material


def parent_to(obj: bpy.types.Object, parent: bpy.types.Object) -> None:
    obj.parent = parent
    obj.matrix_parent_inverse = Matrix.Identity(4)


def make_empty(name: str, parent: bpy.types.Object | None = None, location: tuple[float, float, float] = (0.0, 0.0, 0.0)) -> bpy.types.Object:
    obj = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(obj)
    obj.empty_display_type = "PLAIN_AXES"
    obj.empty_display_size = 0.12
    if parent:
        parent_to(obj, parent)
    obj.location = location
    return obj


def add_mesh(name: str, vertices: list[tuple[float, float, float]], faces: list[tuple[int, ...]], material: bpy.types.Material, parent: bpy.types.Object) -> bpy.types.Object:
    mesh = bpy.data.meshes.new(name + ".mesh")
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()
    uv_layer = mesh.uv_layers.new(name="UVMap")
    min_x = min(v[0] for v in vertices)
    max_x = max(v[0] for v in vertices)
    min_y = min(v[1] for v in vertices)
    max_y = max(v[1] for v in vertices)
    span_x = max(max_x - min_x, 1e-8)
    span_y = max(max_y - min_y, 1e-8)
    for polygon in mesh.polygons:
        for loop_index in polygon.loop_indices:
            vertex = vertices[mesh.loops[loop_index].vertex_index]
            uv_layer.data[loop_index].uv = ((vertex[0] - min_x) / span_x, (vertex[1] - min_y) / span_y)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    mesh.materials.append(material)
    obj.parent = parent
    obj.matrix_parent_inverse = parent.matrix_world.inverted()
    obj["studio3dComponentHint"] = parent.name
    obj["studio3dMaterialIdHint"] = material.name
    for polygon in mesh.polygons:
        polygon.use_smooth = True
    return obj


def box_mesh(name: str, center: tuple[float, float, float], size: tuple[float, float, float], material: bpy.types.Material, parent: bpy.types.Object, bevel: float = 0.0) -> bpy.types.Object:
    cx, cy, cz = center
    sx, sy, sz = (value / 2.0 for value in size)
    vertices = [
        (cx - sx, cy - sy, cz - sz), (cx + sx, cy - sy, cz - sz),
        (cx + sx, cy + sy, cz - sz), (cx - sx, cy + sy, cz - sz),
        (cx - sx, cy - sy, cz + sz), (cx + sx, cy - sy, cz + sz),
        (cx + sx, cy + sy, cz + sz), (cx - sx, cy + sy, cz + sz),
    ]
    faces = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    obj = add_mesh(name, vertices, faces, material, parent)
    if bevel > 0.0:
        modifier = obj.modifiers.new(name="small authored edge radius", type="BEVEL")
        modifier.width = bevel
        modifier.segments = 2
        modifier.limit_method = "ANGLE"
        bpy.context.view_layer.objects.active = obj
        obj.select_set(True)
        bpy.ops.object.modifier_apply(modifier=modifier.name)
        obj.select_set(False)
    return obj


def loft_body(parent: bpy.types.Object, material: bpy.types.Material) -> bpy.types.Object:
    # Cross-sections deliberately fit inside the verified Marauder body AABB;
    # the profile unit scale remains uncalibrated.
    stations = [
        (-1.47, 0.48, -0.34, 0.12),
        (-1.22, 0.60, -0.39, 0.34),
        (-0.84, 0.66, -0.38, 0.44),
        (-0.45, 0.61, -0.34, 0.48),
        (0.28, 0.58, -0.33, 0.47),
        (0.72, 0.63, -0.35, 0.40),
        (1.27, 0.66, -0.34, 0.25),
        (1.72, 0.49, -0.27, 0.15),
    ]
    vertices: list[tuple[float, float, float]] = []
    for x, half_width, bottom, top in stations:
        chamfer = min(0.10, (top - bottom) * 0.20)
        vertices.extend([
            (x, -half_width * 0.72, bottom), (x, -half_width, bottom + chamfer),
            (x, -half_width, top - chamfer), (x, -half_width * 0.70, top),
            (x, half_width * 0.70, top), (x, half_width, top - chamfer),
            (x, half_width, bottom + chamfer), (x, half_width * 0.72, bottom),
        ])
    faces: list[tuple[int, ...]] = []
    faces.append(tuple(reversed(range(8))))
    for station in range(len(stations) - 1):
        start = station * 8
        next_start = (station + 1) * 8
        for corner in range(8):
            following = (corner + 1) % 8
            faces.append((start + corner, start + following, next_start + following, next_start + corner))
    end = (len(stations) - 1) * 8
    faces.append(tuple(range(end, end + 8)))
    return add_mesh("body.shell", vertices, faces, material, parent)


def tapered_cabin(parent: bpy.types.Object, roof_material: bpy.types.Material) -> None:
    # Trapezoidal glazed cabin between the original body bounds.
    lower = [(-0.70, -0.49, 0.40), (0.32, -0.49, 0.40), (0.32, 0.49, 0.40), (-0.70, 0.49, 0.40)]
    upper = [(-0.43, -0.34, 0.81), (0.13, -0.34, 0.81), (0.13, 0.34, 0.81), (-0.43, 0.34, 0.81)]
    vertices = lower + upper
    faces = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    add_mesh("body.cabin.frame", vertices, faces, roof_material, parent)


def window_mesh(name: str, points: list[tuple[float, float, float]], material: bpy.types.Material, parent: bpy.types.Object) -> None:
    add_mesh(name, points, [tuple(range(len(points)))], material, parent)


def fender_arch(name: str, center_x: float, center_y: float, center_z: float, material: bpy.types.Material, parent: bpy.types.Object) -> None:
    # A raised, faceted arch follows only the upper tyre half; it is visual trim.
    sides = 16
    inner_radius, outer_radius = 0.47, 0.58
    width = 0.09
    vertices: list[tuple[float, float, float]] = []
    for y in (center_y - width / 2.0, center_y + width / 2.0):
        for radius in (inner_radius, outer_radius):
            for step in range(sides + 1):
                angle = math.pi * step / sides
                vertices.append((center_x + math.cos(angle) * radius, y, center_z + math.sin(angle) * radius))
    faces: list[tuple[int, ...]] = []
    layer = (sides + 1) * 2
    for side in range(2):
        base = side * layer
        for step in range(sides):
            i0 = base + step
            i1 = base + step + 1
            faces.append((i0, i0 + sides + 1, i1 + sides + 1, i1))
    for radius_index in range(2):
        base = radius_index * (sides + 1)
        other = layer + base
        for step in range(sides):
            faces.append((base + step, base + step + 1, other + step + 1, other + step))
    for step in (0, sides):
        a = step
        b = sides + 1 + step
        c = layer + sides + 1 + step
        d = layer + step
        faces.append((a, b, c, d))
    add_mesh(name, vertices, faces, material, parent)


def torus_y(name: str, major_radius: float, minor_radius: float, major_segments: int, minor_segments: int, material: bpy.types.Material, parent: bpy.types.Object) -> bpy.types.Object:
    vertices: list[tuple[float, float, float]] = []
    faces: list[tuple[int, int, int, int]] = []
    for major in range(major_segments):
        theta = 2.0 * math.pi * major / major_segments
        for minor in range(minor_segments):
            phi = 2.0 * math.pi * minor / minor_segments
            radius = major_radius + minor_radius * math.cos(phi)
            vertices.append((radius * math.cos(theta), minor_radius * math.sin(phi), radius * math.sin(theta)))
    for major in range(major_segments):
        for minor in range(minor_segments):
            a = major * minor_segments + minor
            b = ((major + 1) % major_segments) * minor_segments + minor
            c = ((major + 1) % major_segments) * minor_segments + (minor + 1) % minor_segments
            d = major * minor_segments + (minor + 1) % minor_segments
            faces.append((a, b, c, d))
    return add_mesh(name, vertices, faces, material, parent)


def cylinder_y(name: str, radius: float, half_depth: float, segments: int, material: bpy.types.Material, parent: bpy.types.Object) -> bpy.types.Object:
    vertices: list[tuple[float, float, float]] = []
    for y in (-half_depth, half_depth):
        for step in range(segments):
            angle = 2.0 * math.pi * step / segments
            vertices.append((math.cos(angle) * radius, y, math.sin(angle) * radius))
    faces: list[tuple[int, ...]] = [tuple(reversed(range(segments))), tuple(range(segments, 2 * segments))]
    for step in range(segments):
        nxt = (step + 1) % segments
        faces.append((step, nxt, segments + nxt, segments + step))
    return add_mesh(name, vertices, faces, material, parent)


def radial_spoke(name: str, angle: float, material: bpy.types.Material, parent: bpy.types.Object) -> bpy.types.Object:
    inner, outer, width, half_depth = 0.07, 0.225, 0.038, 0.025
    ux, uz = math.cos(angle), math.sin(angle)
    px, pz = -uz * width, ux * width
    vertices: list[tuple[float, float, float]] = []
    for y in (-half_depth, half_depth):
        vertices.extend([
            (ux * inner + px, y, uz * inner + pz), (ux * outer + px, y, uz * outer + pz),
            (ux * outer - px, y, uz * outer - pz), (ux * inner - px, y, uz * inner - pz),
        ])
    faces = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    return add_mesh(name, vertices, faces, material, parent)


def make_wheel_assembly(root: bpy.types.Object, mount: dict[str, object], materials: dict[str, bpy.types.Material]) -> list[str]:
    component_id = str(mount["componentId"])
    x, lateral, z = (float(v) for v in mount["position"])
    visual_offset = tuple(float(v) for v in mount["visualOffset"])
    assembly = make_empty(component_id, root, (x, lateral, z))
    visual_center = make_empty(component_id + ".visual-center", assembly, visual_offset)
    names = []
    names.append(torus_y(component_id + ".tire", 0.315, 0.115, 32, 10, materials["rubber"], visual_center).name)
    names.append(cylinder_y(component_id + ".rim.core", 0.248, 0.052, 24, materials["alloy"], visual_center).name)
    names.append(torus_y(component_id + ".rim.outer-ring", 0.246, 0.018, 24, 8, materials["alloy"], visual_center).name)
    names.append(cylinder_y(component_id + ".hub", 0.085, 0.068, 16, materials["hub"], visual_center).name)
    for spoke in range(6):
        names.append(radial_spoke(component_id + f".spoke.{spoke + 1:02d}", 2.0 * math.pi * spoke / 6.0, materials["alloy"], visual_center).name)
    # Small circumferential lugs create visible tread geometry without textures.
    for tread in range(24):
        angle = 2.0 * math.pi * tread / 24.0
        x0 = 0.424 * math.cos(angle)
        z0 = 0.424 * math.sin(angle)
        names.append(box_mesh(component_id + f".tread.{tread + 1:02d}", (x0, 0.0, z0), (0.048, 0.11, 0.022), materials["rubber"], visual_center, 0.004).name)
    return names


def export_model(out_dir: Path) -> None:
    if out_dir.exists() and any(out_dir.iterdir()):
        raise RuntimeError(f"Refusing to overwrite non-empty output directory: {out_dir}")
    out_dir.mkdir(parents=True, exist_ok=True)
    clean_scene()
    scene = bpy.context.scene
    scene.unit_settings.system = "NONE"
    scene.render.engine = "BLENDER_EEVEE"

    root = make_empty("vehicle.rrr2.authorial.scout01")
    root["authorship"] = "Normandy dev/3d authoring task; original generated geometry"
    root["coordinateSource"] = SOURCE_FRAME
    root["coordinateMappingToGlb"] = GLB_BASIS
    root["unitCalibration"] = "UNVERIFIED: legacy R3D numerical unit has not been calibrated to meters"
    body = make_empty("body.main", root)
    materials = {
        "paint": make_material("PBR · Turquesa acetinado", (0.025, 0.36, 0.43, 1.0), 0.62, 0.28),
        "trim": make_material("PBR · Grafite estrutural", (0.035, 0.055, 0.07, 1.0), 0.25, 0.48),
        "glass": make_material("PBR · Vidro fumê", (0.025, 0.11, 0.15, 0.72), 0.18, 0.16, 0.72),
        "rubber": make_material("PBR · Borracha com banda", (0.035, 0.042, 0.048, 1.0), 0.02, 0.86),
        "alloy": make_material("PBR · Liga escovada", (0.54, 0.62, 0.68, 1.0), 0.88, 0.31),
        "hub": make_material("PBR · Cubo anodizado", (0.12, 0.22, 0.28, 1.0), 0.72, 0.34),
        "light": make_material("PBR · Lente âmbar", (0.95, 0.39, 0.07, 1.0), 0.12, 0.25),
    }
    loft_body(body, materials["paint"])
    tapered_cabin(body, materials["trim"])

    # Glazing panels sit on the trapezoidal cabin faces.
    window_mesh("body.glass.windshield", [(0.22, -0.405, 0.51), (0.22, 0.405, 0.51), (0.08, 0.29, 0.735), (0.08, -0.29, 0.735)], materials["glass"], body)
    window_mesh("body.glass.rear", [(-0.59, 0.405, 0.49), (-0.59, -0.405, 0.49), (-0.40, -0.29, 0.735), (-0.40, 0.29, 0.735)], materials["glass"], body)
    for side in (-1.0, 1.0):
        window_mesh(f"body.glass.side.{int(side):+d}", [(-0.48, side * 0.352, 0.53), (0.00, side * 0.352, 0.53), (0.045, side * 0.295, 0.735), (-0.38, side * 0.295, 0.735)], materials["glass"], body)
    box_mesh("body.front.bumper", (1.63, 0.0, -0.23), (0.18, 1.12, 0.14), materials["trim"], body, 0.028)
    box_mesh("body.rear.bumper", (-1.42, 0.0, -0.23), (0.18, 1.10, 0.14), materials["trim"], body, 0.028)
    box_mesh("body.front.grille", (1.55, 0.0, 0.045), (0.035, 0.30, 0.18), materials["trim"], body, 0.008)
    for side in (-1.0, 1.0):
        box_mesh(f"body.light.front.{int(side):+d}", (1.48, side * 0.43, 0.105), (0.055, 0.23, 0.12), materials["light"], body, 0.012)
        box_mesh(f"body.light.rear.{int(side):+d}", (-1.25, side * 0.47, 0.12), (0.06, 0.18, 0.12), materials["light"], body, 0.008)
        for axle, wheel_x in (("front", 0.919), ("rear", -0.800)):
            fender_arch(f"body.fender.{axle}.{int(side):+d}", wheel_x, side * 0.64, -0.25, materials["trim"], body)
    box_mesh("body.hood.vent.left", (0.78, -0.30, 0.31), (0.40, 0.08, 0.025), materials["trim"], body, 0.006)
    box_mesh("body.hood.vent.right", (0.78, 0.30, 0.31), (0.40, 0.08, 0.025), materials["trim"], body, 0.006)
    box_mesh("body.roof.rack.left", (-0.15, -0.27, 0.835), (0.85, 0.035, 0.025), materials["alloy"], body, 0.008)
    box_mesh("body.roof.rack.right", (-0.15, 0.27, 0.835), (0.85, 0.035, 0.025), materials["alloy"], body, 0.008)

    wheel_components = []
    for mount in WHEEL_MOUNTS_R3D:
        objects = make_wheel_assembly(root, mount, materials)
        wheel_components.append({
            "id": mount["componentId"],
            "name": mount["componentId"].replace(".", " ").title(),
            "componentType": "wheel",
            "parentComponentId": "body.main",
            "geometryNodeNames": [gltf_mesh_node_name(name) for name in objects],
            "blenderObjectNames": objects,
            "sourceMountId": mount["id"],
            "mountR3dNumeric": mount["position"],
            "visualOffsetR3dNumeric": mount["visualOffset"],
            "movementAxisGlbCandidate": [0.0, 0.0, -1.0],
            "motionType": "rotation",
        })

    body_names = [obj.name for obj in bpy.data.objects if obj.type == "MESH" and obj.parent == body]
    components = [{
        "id": "body.main",
        "name": "Carroceria Scout 01",
        "componentType": "body",
        "parentComponentId": None,
        "geometryNodeNames": [gltf_mesh_node_name(name) for name in body_names],
        "blenderObjectNames": body_names,
        "motionType": "fixed",
        "movementAxisGlbCandidate": None,
    }, *wheel_components]

    scene.render.resolution_x = 1280
    scene.render.resolution_y = 720
    scene.render.resolution_percentage = 100
    scene.world.color = (0.035, 0.045, 0.055)
    bpy.ops.wm.save_as_mainfile(filepath=str(out_dir / "rrr2-scout-01.blend"))
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.export_scene.gltf(
        filepath=str(out_dir / "rrr2-scout-01.glb"),
        export_format="GLB",
        export_yup=True,
        export_apply=False,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
        export_extras=True,
        export_cameras=False,
        export_lights=False,
    )
    glb_path = out_dir / "rrr2-scout-01.glb"
    if not glb_path.is_file() or glb_path.stat().st_size <= 20:
        raise RuntimeError("Blender did not produce a non-empty binary GLB.")
    manifest = {
        "schemaVersion": 1,
        "status": "authoring-glb-created; P0-component-map-draft; P1-unit-calibration-blocked; no-P2-roundtrip",
        "blenderVersion": bpy.app.version_string,
        "modelName": "RIFFSHOT Scout 01",
        "sourceFrame": SOURCE_FRAME,
        "glbCoordinateMapping": GLB_BASIS,
        "sourceUnits": "un-calibrated game numeric units; GLB meters not asserted",
        "reference": {
            "bodyAabbR3dNumeric": BODY_AABB_R3D,
            "bodyVisualBoundsR3dNumeric": BODY_VISUAL_BOUNDS_R3D,
            "wheelVisualHalfExtentsR3dNumeric": WHEEL_VISUAL_HALF_EXTENTS_R3D,
            "wheelMountsR3dNumericAndOrder": WHEEL_MOUNTS_R3D,
            "unchangedGamePhysics": True,
        },
        "p0ComponentMapDraft": components,
        "materials": [
            {"id": name, "pbr": {"baseColor": list(material.diffuse_color), "metallic": material.node_tree.nodes.get("Principled BSDF").inputs["Metallic"].default_value, "roughness": material.node_tree.nodes.get("Principled BSDF").inputs["Roughness"].default_value}}
            for name, material in materials.items()
        ],
        "r3dAdapterStatus": {
            "p1ProfileValidated": False,
            "blockers": [
                "R3D numeric units have not been calibrated to meters; do not write a meter-based P1 profile by assumption.",
                "Source Marauder suspensionTravel is total travel; P1 compression/extension split and clearance/tolerance policy are not in the verified source profile.",
                "GLB PBR materials have no explicit mapping to the external R3D material library/DDS atlas."
            ],
            "noR3dProduced": True,
        },
        "files": {
            "blend": {"name": "rrr2-scout-01.blend", "bytes": (out_dir / "rrr2-scout-01.blend").stat().st_size, "sha256": sha256_file(out_dir / "rrr2-scout-01.blend")},
            "glb": {"name": glb_path.name, "bytes": glb_path.stat().st_size, "sha256": sha256_file(glb_path)},
        },
    }
    (out_dir / "p0-component-map-and-p1-blockers.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"blenderVersion": manifest["blenderVersion"], "outputDirectory": str(out_dir), "files": manifest["files"], "meshCount": sum(1 for obj in bpy.data.objects if obj.type == "MESH"), "components": len(components), "p1Validated": False}, indent=2))


export_model(output_directory())
