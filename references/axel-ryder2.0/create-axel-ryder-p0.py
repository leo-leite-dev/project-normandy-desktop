"""Author an editable, detailed P0 Axel Ryder scene from the existing visual hull.

The source GLB is read-only. This script imports a copy, separates disconnected
mesh islands, adds independently-pivoted wheels and authored visual details, then
saves a Blender project, GLB preview, and five camera renders in a new directory.
"""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import bpy
from mathutils import Vector


SOURCE_GLB = Path(
    "references/normandy-4e4k2-visual-hull-poc/cycle-3-isolated/"
    "b-cycle3-copyonly-vs/axel-mv8-preflight-20261120/"
    "run-v7-controlled-20261120-01/seven-view-geometry.glb"
)
MODEL_NAME = "Axel Ryder 2.0"
SOURCE_TO_MODEL = ((0, 1, 0), (-1, 0, 0), (0, 0, 1))


def output_directory() -> Path:
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    if len(argv) != 1:
        raise RuntimeError("usage: blender --background --python create-axel-ryder-p0.py -- <new-output-dir>")
    return Path(argv[0]).resolve()


def clear_scene() -> None:
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for block in bpy.data.collections:
        if block.name != bpy.context.scene.collection.name:
            bpy.data.collections.remove(block)


def collection(name: str) -> bpy.types.Collection:
    result = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(result)
    return result


def move_to_collection(obj: bpy.types.Object, target: bpy.types.Collection) -> None:
    for owner in tuple(obj.users_collection):
        owner.objects.unlink(obj)
    target.objects.link(obj)


def make_empty(name: str, location: tuple[float, float, float], parent: bpy.types.Object | None, target: bpy.types.Collection) -> bpy.types.Object:
    obj = bpy.data.objects.new(name, None)
    target.objects.link(obj)
    obj.empty_display_type = "PLAIN_AXES"
    obj.empty_display_size = 0.07
    obj.location = location
    obj.parent = parent
    return obj


def material(name: str, color: tuple[float, float, float, float], metallic: float, roughness: float, emission: float = 0.0) -> bpy.types.Material:
    result = bpy.data.materials.new(name)
    result.diffuse_color = color
    result.use_nodes = True
    shader = result.node_tree.nodes.get("Principled BSDF")
    if shader:
        shader.inputs["Base Color"].default_value = color
        shader.inputs["Metallic"].default_value = metallic
        shader.inputs["Roughness"].default_value = roughness
        if emission:
            shader.inputs["Emission Color"].default_value = color
            shader.inputs["Emission Strength"].default_value = emission
    return result


def create_paint() -> bpy.types.Material:
    result = material("Paint | carbon black + deep racing red", (0.08, 0.012, 0.018, 1), 0.72, 0.24)
    nodes, links = result.node_tree.nodes, result.node_tree.links
    shader = nodes.get("Principled BSDF")
    tex = nodes.new("ShaderNodeTexCoord")
    split = nodes.new("ShaderNodeSeparateXYZ")
    links.new(tex.outputs["Object"], split.inputs["Vector"])
    stripe_center = nodes.new("ShaderNodeMath")
    stripe_center.operation = "ABSOLUTE"
    centered = nodes.new("ShaderNodeMath")
    centered.operation = "SUBTRACT"
    links.new(split.outputs["Y"], centered.inputs[0])
    links.new(centered.outputs[0], stripe_center.inputs[0])
    ramp = nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements.remove(ramp.color_ramp.elements[1])
    ramp.color_ramp.elements[0].position = 0.0
    ramp.color_ramp.elements[0].color = (0.54, 0.012, 0.022, 1)
    stripe_edge = ramp.color_ramp.elements.new(0.082)
    stripe_edge.color = (0.42, 0.008, 0.018, 1)
    outside = ramp.color_ramp.elements.new(0.105)
    outside.color = (0.012, 0.018, 0.027, 1)
    links.new(stripe_center.outputs[0], ramp.inputs["Fac"])
    centered.inputs[1].default_value = 0.0
    links.new(ramp.outputs["Color"], shader.inputs["Base Color"])
    noise = nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 170.0
    noise.inputs["Detail"].default_value = 2.0
    links.new(tex.outputs["Object"], noise.inputs["Vector"])
    bump = nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.045
    bump.inputs["Distance"].default_value = 0.002
    links.new(noise.outputs["Fac"], bump.inputs["Height"])
    links.new(bump.outputs["Normal"], shader.inputs["Normal"])
    return result


def bevel_cube(name: str, location: tuple[float, float, float], size: tuple[float, float, float], mat: bpy.types.Material, target: bpy.types.Collection, parent: bpy.types.Object | None = None, bevel: float = 0.012) -> bpy.types.Object:
    bpy.ops.mesh.primitive_cube_add(size=1, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.dimensions = size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    modifier = obj.modifiers.new("machined edge radii", "BEVEL")
    modifier.width = min(bevel, min(size) * 0.28)
    modifier.segments = 3
    obj.modifiers.new("weighted face normals", "WEIGHTED_NORMAL")
    obj.data.materials.append(mat)
    if parent:
        obj.parent = parent
    move_to_collection(obj, target)
    return obj


def cylinder(name: str, location: tuple[float, float, float], radius: float, depth: float, mat: bpy.types.Material, target: bpy.types.Collection, rotation: tuple[float, float, float] = (0, 0, 0), vertices: int = 48, parent: bpy.types.Object | None = None) -> bpy.types.Object:
    bpy.ops.mesh.primitive_cylinder_add(vertices=vertices, radius=radius, depth=depth, location=location, rotation=rotation)
    obj = bpy.context.object
    obj.name = name
    obj.data.materials.append(mat)
    for poly in obj.data.polygons:
        poly.use_smooth = True
    bevel = obj.modifiers.new("soft machined edge", "BEVEL")
    bevel.width = min(radius * 0.08, depth * 0.18)
    bevel.segments = 2
    obj.modifiers.new("weighted face normals", "WEIGHTED_NORMAL")
    if parent:
        obj.parent = parent
    move_to_collection(obj, target)
    return obj


def torus(name: str, location: tuple[float, float, float], major: float, minor: float, mat: bpy.types.Material, target: bpy.types.Collection, rotation: tuple[float, float, float] = (0, 0, 0), parent: bpy.types.Object | None = None) -> bpy.types.Object:
    bpy.ops.mesh.primitive_torus_add(major_radius=major, minor_radius=minor, major_segments=64, minor_segments=12, location=location, rotation=rotation)
    obj = bpy.context.object
    obj.name = name
    obj.data.materials.append(mat)
    for poly in obj.data.polygons:
        poly.use_smooth = True
    if parent:
        obj.parent = parent
    move_to_collection(obj, target)
    return obj


def curve_tube(name: str, points: list[tuple[float, float, float]], radius: float, mat: bpy.types.Material, target: bpy.types.Collection, parent: bpy.types.Object | None = None, resolution: int = 12) -> bpy.types.Object:
    curve = bpy.data.curves.new(name, "CURVE")
    curve.dimensions = "3D"
    curve.resolution_u = 16
    curve.bevel_depth = radius
    curve.bevel_resolution = 4
    spline = curve.splines.new("BEZIER")
    spline.bezier_points.add(len(points) - 1)
    for point, coordinate in zip(spline.bezier_points, points):
        point.co = coordinate
        point.handle_left_type = "AUTO"
        point.handle_right_type = "AUTO"
    obj = bpy.data.objects.new(name, curve)
    target.objects.link(obj)
    obj.data.materials.append(mat)
    if parent:
        obj.parent = parent
    return obj


def flat_polygon(name: str, points: list[tuple[float, float]], origin: tuple[float, float, float], axis: str, mat: bpy.types.Material, target: bpy.types.Collection, parent: bpy.types.Object | None = None) -> bpy.types.Object:
    ox, oy, oz = origin
    if axis == "side+":
        vertices = [(ox + u, oy, oz + v) for u, v in points]
    elif axis == "side-":
        vertices = [(ox + u, oy, oz + v) for u, v in points]
    elif axis == "top":
        vertices = [(ox + u, oy + v, oz) for u, v in points]
    else:
        raise ValueError(axis)
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], triangulate_polygon(points))
    mesh.materials.append(mat)
    obj = bpy.data.objects.new(name, mesh)
    target.objects.link(obj)
    if parent:
        obj.parent = parent
    return obj


def triangulate_polygon(points: list[tuple[float, float]]) -> list[tuple[int, int, int]]:
    """Ear-clip a simple 2D polygon so concave insignia/flame silhouettes stay valid."""
    remaining = list(range(len(points)))
    area = sum(points[a][0] * points[(a + 1) % len(points)][1] - points[(a + 1) % len(points)][0] * points[a][1] for a in remaining)
    if area < 0:
        remaining.reverse()
    triangles: list[tuple[int, int, int]] = []

    def cross(a: int, b: int, c: int) -> float:
        pa, pb, pc = points[a], points[b], points[c]
        return (pb[0] - pa[0]) * (pc[1] - pa[1]) - (pb[1] - pa[1]) * (pc[0] - pa[0])

    def inside(p: tuple[float, float], a: tuple[float, float], b: tuple[float, float], c: tuple[float, float]) -> bool:
        def side(u: tuple[float, float], v: tuple[float, float], w: tuple[float, float]) -> float:
            return (v[0] - u[0]) * (w[1] - u[1]) - (v[1] - u[1]) * (w[0] - u[0])
        vals = (side(a, b, p), side(b, c, p), side(c, a, p))
        return all(value >= -1e-9 for value in vals)

    guard = len(points) * len(points)
    while len(remaining) > 3 and guard > 0:
        guard -= 1
        found = False
        for position in range(len(remaining)):
            a = remaining[position - 1]
            b = remaining[position]
            c = remaining[(position + 1) % len(remaining)]
            if cross(a, b, c) <= 1e-10:
                continue
            if any(inside(points[index], points[a], points[b], points[c]) for index in remaining if index not in (a, b, c)):
                continue
            triangles.append((a, b, c))
            del remaining[position]
            found = True
            break
        if not found:
            raise ValueError("Could not triangulate a self-intersecting or degenerate polygon")
    if len(remaining) == 3:
        triangles.append(tuple(remaining))
    return triangles


def disc_on_plane(name: str, center: tuple[float, float, float], radius_u: float, radius_v: float, normal_axis: str, mat: bpy.types.Material, target: bpy.types.Collection, parent: bpy.types.Object | None = None) -> bpy.types.Object:
    x, y, z = center
    vertices = []
    for step in range(32):
        angle = 2 * math.pi * step / 32
        u, v = math.cos(angle) * radius_u, math.sin(angle) * radius_v
        if normal_axis == "y":
            vertices.append((x + u, y, z + v))
        elif normal_axis == "z":
            vertices.append((x + u, y + v, z))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], [tuple(range(len(vertices)))])
    mesh.materials.append(mat)
    obj = bpy.data.objects.new(name, mesh)
    target.objects.link(obj)
    if parent:
        obj.parent = parent
    return obj


def add_skull(prefix: str, center: tuple[float, float, float], plane: str, scale: float, target: bpy.types.Collection, ivory: bpy.types.Material, black: bpy.types.Material, red: bpy.types.Material, parent: bpy.types.Object) -> None:
    x, y, z = center
    if plane == "side+":
        y = 0.337
        eye_y = y + 0.012
        normal = "y"
    elif plane == "side-":
        y = -0.337
        eye_y = y - 0.012
        normal = "y"
    else:
        z += 0.005
        eye_y = z + 0.012
        normal = "z"
    bpy.ops.mesh.primitive_uv_sphere_add(segments=32, ring_count=20, location=(x, y, z))
    head = bpy.context.object
    head.name = prefix + " | sculpted ivory cranium"
    head.scale = (scale * .53, .0045, scale * .62) if normal == "y" else (scale * .53, scale * .62, .0045)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    head.data.materials.append(ivory)
    head.parent = parent
    move_to_collection(head, target)
    jaw_center = (x, y, z - scale * .40) if normal == "y" else (x, y, z - scale * .40)
    bpy.ops.mesh.primitive_uv_sphere_add(segments=24, ring_count=12, location=jaw_center)
    jaw = bpy.context.object
    jaw.name = prefix + " | jaw plate"
    jaw.scale = (scale * .38, .0048, scale * .22) if normal == "y" else (scale * .38, scale * .22, .0048)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    jaw.data.materials.append(ivory)
    jaw.parent = parent
    move_to_collection(jaw, target)
    if plane.startswith("side"):
        disc_on_plane(prefix + " | left eye socket", (x - scale * .22, eye_y, z + scale * .18), scale * .13, scale * .12, "y", black, target, parent)
        disc_on_plane(prefix + " | right eye socket", (x + scale * .22, eye_y, z + scale * .18), scale * .13, scale * .12, "y", black, target, parent)
        disc_on_plane(prefix + " | nasal cavity", (x, eye_y, z + scale * .00), scale * .09, scale * .12, "y", black, target, parent)
        for index in range(4):
            curve_tube(prefix + f" | tooth {index + 1}", [(x + (index - 1.5) * scale * .13, eye_y, z - scale * .34), (x + (index - 1.5) * scale * .13, eye_y, z - scale * .48)], .0015, black, target, parent)
        for side in (-1, 1):
            sign = 1 if plane == "side+" else -1
            curve_tube(prefix + f" | lightning {side}", [(x + side * scale * .30, y, z + scale * .30), (x + side * scale * .68, y, z + scale * .48), (x + side * scale * .48, y, z + scale * .12), (x + side * scale * .72, y, z + scale * .08)], scale * .055, ivory, target, parent)
    else:
        disc_on_plane(prefix + " | left eye socket", (x - scale * .22, y + scale * .18, eye_y), scale * .13, scale * .12, "z", black, target, parent)
        disc_on_plane(prefix + " | right eye socket", (x + scale * .22, y + scale * .18, eye_y), scale * .13, scale * .12, "z", black, target, parent)
        disc_on_plane(prefix + " | nasal cavity", (x, y, eye_y), scale * .09, scale * .12, "z", black, target, parent)


def create_wheels(root: bpy.types.Object, wheels_collection: bpy.types.Collection, mats: dict[str, bpy.types.Material]) -> list[dict[str, object]]:
    created = []
    for axle, x in (("front", 0.305), ("rear", -0.305)):
        for side, y in (("left", 0.285), ("right", -0.285)):
            center = (x, y, -0.135)
            component = make_empty(f"Wheel_{axle}_{side}_pivot", center, root, wheels_collection)
            rotation = (math.pi / 2, 0, 0)
            torus(f"Tire_{axle}_{side}_wide_sidewall", (0, 0, 0), .123, .038, mats["rubber"], wheels_collection, rotation, component)
            torus(f"Tire_{axle}_{side}_shoulder_bead", (0, 0, 0), .145, .009, mats["gold"], wheels_collection, rotation, component)
            cylinder(f"Wheel_{axle}_{side}_rim_barrel", (0, 0, 0), .103, .105, mats["rim"], wheels_collection, rotation, 48, component)
            for face in (-1, 1):
                face_y = face * .055
                torus(f"Wheel_{axle}_{side}_rim_lip_{face}", (0, face_y, 0), .091, .008, mats["silver"], wheels_collection, rotation, component)
                cylinder(f"Wheel_{axle}_{side}_hub_{face}", (0, face_y, 0), .036, .013, mats["graphite"], wheels_collection, rotation, 32, component)
                cylinder(f"Wheel_{axle}_{side}_center_cap_{face}", (0, face_y + face * .009, 0), .021, .008, mats["red"], wheels_collection, rotation, 32, component)
                for spoke in range(6):
                    angle = 2 * math.pi * spoke / 6
                    spoke_obj = bevel_cube(
                        f"Wheel_{axle}_{side}_spoke_{face}_{spoke + 1}",
                        (math.cos(angle) * .057, face_y, math.sin(angle) * .057),
                        (.058, .012, .014), mats["silver"], wheels_collection, component, .004,
                    )
                    spoke_obj.rotation_euler[1] = -angle
                cylinder(f"Wheel_{axle}_{side}_brake_disc_{face}", (0, face_y - face * .012, 0), .075, .009, mats["steel"], wheels_collection, rotation, 48, component)
                for bolt in range(10):
                    angle = 2 * math.pi * bolt / 10
                    cylinder(
                        f"Wheel_{axle}_{side}_lug_{face}_{bolt + 1}",
                        (math.cos(angle) * .079, face_y + face * .008, math.sin(angle) * .079),
                        .004, .006, mats["gold"], wheels_collection, rotation, 12, component,
                    )
            created.append({"id": f"wheel.{axle}.{side}", "pivot": list(center), "axis": [0, 1, 0], "motionType": "rotation"})
    return created


def add_flames(body_collection: bpy.types.Collection, mats: dict[str, bpy.types.Material], root: bpy.types.Object) -> None:
    silhouettes = [
        [(-.50, -.060), (-.105, -.060), (-.115, -.020), (-.155, .030), (-.185, .012), (-.215, .104), (-.252, .040), (-.282, .132), (-.315, .035), (-.350, .094), (-.378, .022), (-.414, .067), (-.445, .000), (-.480, .010)],
        [(.080, -.060), (.500, -.060), (.482, -.010), (.450, .010), (.421, .080), (.389, .030), (.360, .139), (.326, .042), (.292, .108), (.260, .025), (.226, .086), (.192, .016), (.155, .050), (.122, -.008), (.095, .010)],
    ]
    for side, y in (("left", .337), ("right", -.337)):
        for index, silhouette in enumerate(silhouettes, start=1):
            center_x = sum(point[0] for point in silhouette) / len(silhouette)
            center_z = sum(point[1] for point in silhouette) / len(silhouette)
            for layer, factor, rise, mat in (("red outline", 1.0, 0.0, mats["flame_red"]), ("orange body", .78, .004, mats["flame_orange"]), ("gold core", .48, .008, mats["gold"])):
                points = [(center_x + (x - center_x) * factor, center_z + (z - center_z) * factor + rise) for x, z in silhouette]
                flat_polygon(f"Flame {side} {index} | {layer}", points, (0, y + (0.002 if y > 0 else -.002), 0), "side+" if y > 0 else "side-", mat, body_collection, root)


def add_powertrain(power_collection: bpy.types.Collection, mats: dict[str, bpy.types.Material], root: bpy.types.Object) -> None:
    # Distinct triple-inlet supercharger sits above the forward engine bay.
    bevel_cube("Supercharger | red intake manifold", (.105, 0, .105), (.245, .245, .080), mats["red"], power_collection, root, .025)
    bevel_cube("Supercharger | polished top plate", (.115, 0, .149), (.220, .220, .018), mats["silver"], power_collection, root, .007)
    for index, y in enumerate((-.074, 0, .074), start=1):
        center = (.128, y, .200)
        cylinder(f"Triple intake {index} | black throat", center, .045, .072, mats["graphite"], power_collection, vertices=48, parent=root)
        torus(f"Triple intake {index} | machined silver lip", (.128, y, .239), .042, .008, mats["silver"], power_collection, parent=root)
        cylinder(f"Triple intake {index} | amber mesh face", (.128, y, .240), .033, .004, mats["amber"], power_collection, vertices=32, parent=root)
        for dot in range(12):
            angle = 2 * math.pi * dot / 12
            cylinder(f"Triple intake {index} | grille perforation {dot + 1}", (.128 + math.cos(angle) * .018, y + math.sin(angle) * .018, .243), .0022, .002, mats["gold"], power_collection, vertices=8, parent=root)
    for side in (-1, 1):
        curve_tube(f"Supercharger feed pipe {side}", [(0.02, side * .10, .10), (-.005, side * .13, .15), (.04, side * .13, .19), (.10, side * .10, .19)], .013, mats["steel"], power_collection, root)
        for ring in range(5):
            x = -.005 + ring * .018
            torus(f"Feed-pipe collar {side}-{ring + 1}", (x, side * .13, .15 + ring * .010), .014, .0025, mats["gold"], power_collection, (math.pi / 2, 0, 0), root)


def add_exhausts(power_collection: bpy.types.Collection, mats: dict[str, bpy.types.Material], root: bpy.types.Object) -> None:
    for side in (-1, 1):
        for pipe in range(4):
            x = .12 - pipe * .045
            y = side * .365
            curve_tube(
                f"Side exhaust {side}_{pipe + 1} | formed steel header",
                [(x, y, -.105), (x + .025, y, -.15), (x + .005, y, -.185), (x - .055, y, -.19)],
                .012, mats["steel"], power_collection, root,
            )
            torus(f"Side exhaust {side}_{pipe + 1} | amber outlet", (x - .055, y, -.19), .014, .0035, mats["amber"], power_collection, (math.pi / 2, 0, 0), root)


def add_armor_and_lights(armor: bpy.types.Collection, lights: bpy.types.Collection, mats: dict[str, bpy.types.Material], root: bpy.types.Object) -> None:
    # Wide armored splitter, six vertical braces, and amber edge lighting.
    bevel_cube("Front splitter | armored lower blade", (.535, 0, -.195), (.145, .66, .035), mats["graphite"], armor, root, .010)
    bevel_cube("Front splitter | red leading edge", (.612, 0, -.183), (.014, .66, .012), mats["red"], armor, root, .004)
    for index, y in enumerate((-.27, -.16, -.055, .055, .16, .27), start=1):
        bevel_cube(f"Front splitter | vertical strake {index}", (.515, y, -.225), (.10, .018, .095), mats["silver"], armor, root, .005)
    bevel_cube("Front fascia | recessed central grille", (.535, 0, -.065), (.025, .30, .074), mats["graphite"], armor, root, .008)
    bevel_cube("Front fascia | amber grille accent", (.551, 0, -.101), (.008, .24, .006), mats["amber"], lights, root, .002)
    # Rear diffuser fins and reinforced bumper armor.
    bevel_cube("Rear bumper | armored crossbar", (-.535, 0, -.102), (.105, .58, .075), mats["graphite"], armor, root, .012)
    for index, y in enumerate((-.23, -.12, 0, .12, .23), start=1):
        bevel_cube(f"Rear diffuser | fin {index}", (-.535, y, -.19), (.13, .018, .12), mats["steel"], armor, root, .004)
    # Twin raised wing with reinforced end plates and three supports.
    bevel_cube("Rear wing | carbon main plane", (-.405, 0, .396), (.145, .72, .035), mats["graphite"], armor, root, .010)
    bevel_cube("Rear wing | red trailing stripe", (-.331, 0, .399), (.009, .64, .012), mats["red"], armor, root, .003)
    for side in (-1, 1):
        bevel_cube(f"Rear wing | endplate {side}", (-.405, side * .355, .355), (.16, .018, .115), mats["gold"], armor, root, .012)
        for post in (-1, 0, 1):
            bevel_cube(f"Rear wing | upright {side}_{post + 2}", (-.385, side * .20, .235), (.025, .018, .29), mats["steel"], armor, root, .007).rotation_euler[1] = -.16
    # Riveted fender lips and armor appliques.
    for axle_x in (-.305, .305):
        for side in (-1, 1):
            curve_tube(f"Fender armor lip {axle_x}_{side}", [(axle_x + .155 * math.cos(a), side * .342, -.135 + .155 * math.sin(a)) for a in [math.pi * i / 16 for i in range(17)]], .009, mats["red"], armor, root)
            for bolt in range(9):
                angle = math.pi * bolt / 8
                cylinder(f"Fender rivet {axle_x}_{side}_{bolt + 1}", (axle_x + .159 * math.cos(angle), side * .347, -.135 + .159 * math.sin(angle)), .004, .006, mats["gold"], armor, (math.pi / 2, 0, 0), 12, root)
    for side in (-1, 1):
        bevel_cube(f"Headlamp housing {side}", (.535, side * .205, -.005), (.028, .105, .035), mats["graphite"], armor, root, .008)
        for lamp in range(3):
            bevel_cube(f"Headlamp amber element {side}_{lamp + 1}", (.554, side * (.178 + lamp * .026), -.002), (.009, .014, .019), mats["amber"], lights, root, .004)
        bevel_cube(f"Rear lamp housing {side}", (-.535, side * .205, .018), (.025, .12, .041), mats["graphite"], armor, root, .008)
        for bar in range(3):
            bevel_cube(f"Rear amber light bar {side}_{bar + 1}", (-.551, side * .205, .004 + bar * .014), (.008, .087, .006), mats["amber"], lights, root, .002)
    # Amber rocker strips and armor bolts.
    for side in (-1, 1):
        bevel_cube(f"Rocker armor | side {side}", (-.01, side * .348, -.174), (.34, .028, .035), mats["graphite"], armor, root, .008)
        curve_tube(f"Rocker amber strip {side}", [(-.17, side * .366, -.151), (.14, side * .366, -.151)], .003, mats["amber"], lights, root)
        for bolt in range(8):
            x = -.16 + bolt * .043
            cylinder(f"Rocker rivet {side}_{bolt + 1}", (x, side * .365, -.169), .0035, .004, mats["gold"], armor, (math.pi / 2, 0, 0), 12, root)


def station_loft(name: str, stations: list[tuple[float, float, float, float, float]], mat: bpy.types.Material, target: bpy.types.Collection, parent: bpy.types.Object, sides: int = 10, subdivision: int = 2) -> bpy.types.Object:
    """Build a smooth, closed vehicle shell from longitudinal width/height stations."""
    vertices: list[tuple[float, float, float]] = []
    for x, half_width, bottom, shoulder, crown in stations:
        section = [
            (-half_width * .82, bottom), (half_width * .82, bottom),
            (half_width, bottom + .035), (half_width, shoulder),
            (half_width * .86, shoulder + .055), (half_width * .58, crown),
            (-half_width * .58, crown), (-half_width * .86, shoulder + .055),
            (-half_width, shoulder), (-half_width, bottom + .035),
        ]
        if sides != len(section):
            raise ValueError("station loft cross-section requires ten sides")
        vertices.extend((x, y, z) for y, z in section)
    faces: list[tuple[int, ...]] = [tuple(reversed(range(sides)))]
    for row in range(len(stations) - 1):
        for column in range(sides):
            a = row * sides + column
            b = row * sides + (column + 1) % sides
            faces.append((a, b, b + sides, a + sides))
    last = (len(stations) - 1) * sides
    faces.append(tuple(range(last, last + sides)))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], faces)
    mesh.materials.append(mat)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    target.objects.link(obj)
    obj.parent = parent
    for polygon in mesh.polygons:
        polygon.use_smooth = True
    if subdivision:
        modifier = obj.modifiers.new("continuous formed body surfacing", "SUBSURF")
        modifier.levels = subdivision
        modifier.render_levels = subdivision
    return obj


def author_body_geometry(body_collection: bpy.types.Collection, root: bpy.types.Object, mats: dict[str, bpy.types.Material]) -> int:
    main = station_loft(
        "Body shell | hand-authored continuous muscle-car hull",
        [
            (-.51, .22, -.17, -.015, .045), (-.48, .28, -.18, -.005, .075),
            (-.40, .315, -.18, .005, .095), (-.30, .325, -.18, .005, .105),
            (-.18, .29, -.18, -.005, .105), (.00, .282, -.18, .000, .102),
            (.18, .30, -.18, .012, .116), (.32, .325, -.17, .018, .120),
            (.43, .31, -.16, .005, .095), (.49, .255, -.145, .012, .070),
            (.51, .18, -.12, .020, .055),
        ], mats["paint"], body_collection, root,
    )
    # Tapered fastback cabin; shared loft primitive keeps the editable shell smooth.
    station_loft(
        "Cabin shell | tapered fastback roof",
        [(-.285, .238, .045, .105, .258), (-.235, .244, .060, .116, .284),
         (-.105, .231, .065, .124, .292), (.055, .218, .060, .120, .282),
         (.225, .184, .045, .090, .105)],
        mats["paint"], body_collection, root, subdivision=2,
    )
    # Black glazing on both side windows, plus a raked windshield and rear light.
    for side in (-1, 1):
        y = side * .241
        flat_polygon(f"Cabin glazing | rear quarter {side}", [(-.205, .133), (-.090, .144), (-.122, .255), (-.205, .238)], (0, y, 0), "side+" if side > 0 else "side-", mats["glass"], body_collection, root)
        flat_polygon(f"Cabin glazing | door window {side}", [(-.075, .145), (.045, .145), (.142, .243), (-.104, .258)], (0, y + side * .003, 0), "side+" if side > 0 else "side-", mats["glass"], body_collection, root)
    windshield = bpy.data.meshes.new("Front windshield | dark laminated glass")
    windshield.from_pydata([(.205, -.172, .118), (.205, .172, .118), (.065, .211, .269), (.065, -.211, .269)], [], [(0, 1, 2, 3)])
    windshield.materials.append(mats["glass"])
    windshield_obj = bpy.data.objects.new("Front windshield | dark laminated glass", windshield)
    body_collection.objects.link(windshield_obj)
    windshield_obj.parent = root
    rear_glass = bpy.data.meshes.new("Fastback rear glass")
    rear_glass.from_pydata([(-.27, -.18, .112), (-.27, .18, .112), (-.20, .215, .255), (-.20, -.215, .255)], [], [(0, 1, 2, 3)])
    rear_glass.materials.append(mats["glass"])
    rear_obj = bpy.data.objects.new("Fastback rear glass", rear_glass)
    body_collection.objects.link(rear_obj)
    rear_obj.parent = root
    # Recessed side scoop and door armor establish distinct muscle-car side planes.
    for side in (-1, 1):
        bevel_cube(f"Rear-quarter scoop | graphite inset {side}", (-.245, side * .337, -.008), (.105, .012, .075), mats["graphite"], body_collection, root, .012)
        for slot in range(4):
            bevel_cube(f"Rear-quarter scoop | louver {side}_{slot + 1}", (-.278 + slot * .022, side * .346, -.008), (.008, .008, .052), mats["gold"], body_collection, root, .002)
        bevel_cube(f"Door armor belt | side {side}", (-.005, side * .337, -.071), (.31, .025, .045), mats["graphite"], body_collection, root, .009)
        curve_tube(f"Door armor red pinstripe | side {side}", [(-.17, side * .353, -.048), (.15, side * .353, -.048)], .0035, mats["red"], body_collection, root)
    return len(main.data.vertices)


def add_studio(stage: bpy.types.Collection, target: Vector) -> None:
    floor_mat = material("Stage | midnight graphite", (0.014, 0.020, 0.028, 1), .32, .31)
    bpy.ops.mesh.primitive_plane_add(size=200, location=(0, 0, -.285))
    floor = bpy.context.object
    floor.name = "Studio cyclorama floor"
    floor.data.materials.append(floor_mat)
    move_to_collection(floor, stage)
    world = bpy.context.scene.world or bpy.data.worlds.new("Studio World")
    bpy.context.scene.world = world
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (.025, .035, .052, 1)
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = .32
    lights = [
        ((1.8, -2.8, 3.8), 850, 4.2, (1.0, .79, .55)),
        ((-2.4, 2.1, 2.8), 1050, 3.4, (.48, .62, 1.0)),
        ((-2.7, -1.7, 1.6), 330, 2.8, (1.0, .16, .075)),
        ((2.0, 2.6, 1.4), 480, 2.4, (1.0, .38, .08)),
    ]
    for index, (location, power, size, color) in enumerate(lights, start=1):
        data = bpy.data.lights.new(f"Studio softbox {index}", "AREA")
        data.energy, data.shape, data.size, data.color = power, "DISK", size, color
        obj = bpy.data.objects.new(data.name, data)
        stage.objects.link(obj)
        obj.location = location
        obj.rotation_euler = (Vector(target) - obj.location).to_track_quat("-Z", "Y").to_euler()


def render_cameras(out_dir: Path, stage: bpy.types.Collection, target: Vector) -> list[str]:
    scene = bpy.context.scene
    # This Blender distribution exposes EEVEE only (no Cycles render engine).
    scene.render.engine = "BLENDER_EEVEE"
    scene.eevee.taa_render_samples = 48
    scene.render.resolution_x = 1280
    scene.render.resolution_y = 900
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.view_settings.view_transform = "AgX"
    scene.render.film_transparent = False
    names = {
        "front": (Vector((3.0, 0, 1.15)), Vector((.0, 0, .02))),
        "lateral": (Vector((0, 3.0, .72)), Vector((0, 0, .02))),
        "rear": (Vector((-3.0, 0, 1.05)), Vector((0, 0, .02))),
        "top": (Vector((0, 0, 4.2)), Vector((0, 0, .02))),
        "three-quarter": (Vector((2.7, 2.8, 1.9)), Vector((0, 0, .02))),
    }
    render_paths = []
    for name, (position, look_at) in names.items():
        camera_data = bpy.data.cameras.new(f"Camera | {name}")
        camera_data.type = "ORTHO"
        camera_data.ortho_scale = 1.88 if name != "top" else 1.68
        camera = bpy.data.objects.new(camera_data.name, camera_data)
        stage.objects.link(camera)
        camera.location = position
        camera.rotation_euler = (look_at - position).to_track_quat("-Z", "Y").to_euler()
        scene.camera = camera
        path = out_dir / f"axel-ryder-{name}.png"
        scene.render.filepath = str(path)
        bpy.ops.render.render(write_still=True)
        render_paths.append(path.name)
    return render_paths


def export_vehicle_glb(out_dir: Path, root: bpy.types.Object) -> str:
    bpy.ops.object.select_all(action="DESELECT")
    vehicle_objects = []
    for obj in bpy.context.scene.objects:
        ancestor = obj
        while ancestor and ancestor != root:
            ancestor = ancestor.parent
        if ancestor == root:
            obj.select_set(True)
            vehicle_objects.append(obj)
    root.select_set(True)
    bpy.context.view_layer.objects.active = root
    path = out_dir / "axel-ryder-2.0-p0.glb"
    bpy.ops.export_scene.gltf(
        filepath=str(path), export_format="GLB", use_selection=True,
        export_apply=True, export_materials="EXPORT", export_cameras=False,
        export_lights=False, export_extras=True,
    )
    if not path.is_file() or path.stat().st_size < 1024:
        raise RuntimeError("Blender GLB preview export is missing or unexpectedly small")
    return path.name


def create_model(out_dir: Path) -> None:
    if not SOURCE_GLB.is_file():
        raise FileNotFoundError(f"Approved 3D visual-hull source not found: {SOURCE_GLB.resolve()}")
    if out_dir.exists() and any(out_dir.iterdir()):
        raise RuntimeError(f"Refusing to overwrite non-empty output directory: {out_dir}")
    out_dir.mkdir(parents=True, exist_ok=True)
    clear_scene()
    cols = {name: collection(name) for name in ("00 | Vehicle root", "01 | Body and source hull", "02 | Independent wheels", "03 | Armor and aero", "04 | Powertrain and exhaust", "05 | Decals and identity", "06 | Amber lighting", "90 | Studio")}
    root = make_empty("Axel Ryder 2.0 | P0 model root", (0, 0, 0), None, cols["00 | Vehicle root"])
    root.scale.x = 1.3
    body_root = make_empty("Body | fixed primary component", (0, 0, 0), root, cols["01 | Body and source hull"])
    mats = {
        "paint": create_paint(), "graphite": material("Armor | blackened steel", (.018, .025, .036, 1), .78, .3),
        "red": material("Armor | deep red enamel", (.44, .012, .022, 1), .65, .25), "rubber": material("Tires | carbon rubber", (.012, .016, .021, 1), .05, .78),
        "rim": material("Wheel | dark forged alloy", (.045, .060, .073, 1), .88, .26), "silver": material("Armor | brushed steel", (.34, .40, .46, 1), .82, .27),
        "steel": material("Exhaust | heat-treated titanium", (.21, .25, .29, 1), .91, .22), "gold": material("Trim | aged brass", (.78, .34, .045, 1), .75, .22),
        "amber": material("Lighting | amber emissive", (1.0, .28, .015, 1), .22, .19, 4.0), "flame_red": material("Livery | flame vermilion", (.74, .018, .018, 1), .42, .25),
        "flame_orange": material("Livery | flame orange", (1.0, .18, .008, 1), .32, .23, .22), "ivory": material("Insignia | bone ivory", (.83, .79, .67, 1), .32, .36),
        "black": material("Insignia | socket black", (.008, .009, .012, 1), .12, .5),
        "glass": material("Cabin | smoked racing glass", (.006, .014, .023, 1), .56, .16),
    }
    wheels = {}
    for axle, x in (("front", .305), ("rear", -.305)):
        for side, y in (("left", .285), ("right", -.285)):
            key = f"{axle}_{side}"
            wheels[key] = make_empty(f"Wheel | {axle} {side} | spin pivot", (x, y, -.135), root, cols["02 | Independent wheels"])
    vertex_count = author_body_geometry(cols["01 | Body and source hull"], body_root, mats)
    wheel_bindings = create_wheels(root, cols["02 | Independent wheels"], mats)
    add_flames(cols["05 | Decals and identity"], mats, root)
    add_skull("Door insignia | left", (0.00, .337, -.005), "side+", .095, cols["05 | Decals and identity"], mats["ivory"], mats["black"], mats["red"], root)
    add_skull("Door insignia | right", (0.00, -.337, -.005), "side-", .095, cols["05 | Decals and identity"], mats["ivory"], mats["black"], mats["red"], root)
    add_skull("Hood insignia", (.330, 0, .132), "top", .075, cols["05 | Decals and identity"], mats["ivory"], mats["black"], mats["red"], root)
    add_powertrain(cols["04 | Powertrain and exhaust"], mats, root)
    add_exhausts(cols["04 | Powertrain and exhaust"], mats, root)
    add_armor_and_lights(cols["03 | Armor and aero"], cols["06 | Amber lighting"], mats, root)
    add_studio(cols["90 | Studio"], Vector((0, 0, .02)))
    scene = bpy.context.scene
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.resolution_percentage = 100
    scene.unit_settings.system = "METRIC"
    scene.render.filepath = str(out_dir / "axel-ryder")
    scene.world.color = (.025, .035, .05)
    # Set a useful perspective viewport on opening the editable project.
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type == "VIEW_3D":
                area.spaces.active.region_3d.view_distance = 2.6
                area.spaces.active.region_3d.view_location = (0, 0, 0)
                area.spaces.active.region_3d.view_rotation = Vector((1, 1, .8)).to_track_quat("Z", "Y")
    blend_path = out_dir / "axel-ryder-2.0-p0.blend"
    bpy.ops.wm.save_as_mainfile(filepath=str(blend_path))
    renders = render_cameras(out_dir, cols["90 | Studio"], Vector((0, 0, .02)))
    # Save the editable scene with the final active camera and render settings.
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(blend_path))
    glb_name = export_vehicle_glb(out_dir, root)
    manifest = {
        "stage": "P0 visual approval only",
        "model": MODEL_NAME,
        "visualAuthority": "references/axel-ryder2.0/axel-ryder-concept.png",
        "supportingReferences": "references/axel-ryder/multiview/",
        "sourceGeometry": str(SOURCE_GLB),
        "sourceMeshTopology": "Existing seven-view GLB assessed: one primitive, 1,289,616 vertices, 56 connected components, 115,895 boundary edges, 124,529 non-manifold edges; not suitable as a renderable production body.",
        "sourcePreservedReadOnly": True,
        "authorialBodyVertexCount": vertex_count,
        "wheelComponents": wheel_bindings,
        "componentHierarchy": "P0 Blender object/collection organization with independent wheel spin pivots; no P1/P2/P3 data authored",
        "glbPreview": glb_name,
        "renders": renders,
        "limitations": [
            "The source visual-hull GLB was unsuitable as a body foundation; this P0 rebuild uses a smooth station-loft shell guided by the approved concept and approximate source proportions, not hand-sculpted production surfacing.",
            "Flame and skull identity marks are authored curves and simple sculpted geometry rather than high-resolution painted texture maps.",
            "Wheel pivots and added detailing are visual P0 placement only; no calibrated mechanical or game coordinate profile is claimed.",
        ],
    }
    (out_dir / "p0-visual-review.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"outputDirectory": str(out_dir), "blend": blend_path.name, "glbPreview": glb_name, "renders": renders, "bodyVertices": vertex_count, "wheelComponents": len(wheel_bindings), "stage": "P0 visual approval only"}, indent=2))


create_model(output_directory())
