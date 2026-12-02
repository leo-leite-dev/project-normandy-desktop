"""Temporary Blender 5.x OBJ bridge test for the Motor Rock static R3D subset.

The R3D and DDS inputs are read-only. OBJ/MTL, Blender reports and R3D
round-trip files are created under TemporaryDirectory and deleted after the
comparison. `--emit-isolated-r3d` can copy the edited result only onto the
named marauder.r3d inside this worktree's ignored build/vehicle-lab-runtime.
This is a lab utility, not a production add-on or general R3D converter.
"""

import argparse
import hashlib
import importlib.util
import json
import math
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path


HERE = Path(__file__).resolve().parent
R3D_LAB_PATH = HERE / "r3d-obj-roundtrip-lab.py"
MAX_ATTRIBUTE_ERROR = 2.0e-5


def load_r3d_lab():
    spec = importlib.util.spec_from_file_location("r3d_obj_lab", R3D_LAB_PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


BLENDER_SCRIPT = r'''import bpy, json, math, os, sys
input_obj, output_obj, report_path, delta_text, source_vertices_path = sys.argv[sys.argv.index("--") + 1:]
with open(source_vertices_path, "r", encoding="utf-8") as source_file:
    source_vertices = json.load(source_file)
delta = float(delta_text)
bpy.ops.wm.read_factory_settings(use_empty=True)
result = bpy.ops.wm.obj_import(filepath=input_obj, global_scale=1.0,
    forward_axis="X", up_axis="Z", use_split_objects=False,
    use_split_groups=False, validate_meshes=True)
if "FINISHED" not in result:
    raise RuntimeError("OBJ import did not finish: " + repr(result))
objects = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
if len(objects) != 1:
    raise RuntimeError("expected one mesh object, got %d" % len(objects))
obj = objects[0]
mesh = obj.data
mesh.update()
if len(mesh.vertices) != len(source_vertices):
    raise RuntimeError("OBJ import changed the input vertex count")
if len(mesh.uv_layers) != 1:
    raise RuntimeError("expected one UV layer, got %d" % len(mesh.uv_layers))
input_position_error = max(abs(mesh.vertices[i].co[axis] - source_vertices[i][axis])
    for i in range(len(mesh.vertices)) for axis in range(3))
input_uv_error = max(abs(mesh.uv_layers[0].data[loop.index].uv[axis] - source_vertices[loop.vertex_index][6 + axis])
    for loop in mesh.loops for axis in range(2))
if input_position_error > 1.0e-6 or input_uv_error > 1.0e-6:
    raise RuntimeError("OBJ import changed vertex/UV indexing; refusing a lossy normal remap")
if not mesh.polygons or any(len(poly.vertices) != 3 for poly in mesh.polygons):
    raise RuntimeError("mesh is empty or no longer triangulated")
material_names = [material.name for material in mesh.materials if material]
image_paths = []
image_details = []
for material in mesh.materials:
    if material and material.use_nodes and material.node_tree:
        for node in material.node_tree.nodes:
            if node.type == "TEX_IMAGE" and node.image:
                image_path = bpy.path.abspath(node.image.filepath)
                image_paths.append(image_path)
                image_details.append({"path": image_path, "size": list(node.image.size),
                    "channels": node.image.channels, "has_data": node.image.has_data})
if not material_names:
    raise RuntimeError("OBJ/MTL import created no material")

axis_spans = [max(v.co[axis] for v in mesh.vertices) - min(v.co[axis] for v in mesh.vertices) for axis in range(3)]
long_axis = max(range(3), key=lambda axis: axis_spans[axis])
edited_vertex = None
before = None
after = None
if delta != 0.0:
    edited_vertex = max(range(len(mesh.vertices)), key=lambda i: mesh.vertices[i].co[long_axis])
    before = float(mesh.vertices[edited_vertex].co[long_axis])
    mesh.vertices[edited_vertex].co[long_axis] += delta
    after = float(mesh.vertices[edited_vertex].co[long_axis])
    mesh.update()

# Restore the R3D's per-vertex normals as loop normals after the controlled
# coordinate edit. This distinguishes preserved shading data from Blender's
# automatic recomputation caused by moving a vertex.
loop_normals = [source_vertices[loop.vertex_index][3:6] for loop in mesh.loops]
mesh.normals_split_custom_set(loop_normals)
mesh.update()

bpy.ops.object.select_all(action="DESELECT")
obj.select_set(True)
bpy.context.view_layer.objects.active = obj
export_result = bpy.ops.wm.obj_export(filepath=output_obj, forward_axis="X", up_axis="Z",
    global_scale=1.0, apply_transform=True, export_selected_objects=True,
    export_uv=True, export_normals=True, export_materials=True,
    export_material_groups=True, export_triangulated_mesh=False, path_mode="AUTO")
if "FINISHED" not in export_result:
    raise RuntimeError("OBJ export did not finish: " + repr(export_result))

report = {
  "blender_version": bpy.app.version_string,
  "import_result": list(result),
  "export_result": list(export_result),
  "objects": len(objects),
  "vertices": len(mesh.vertices),
  "polygons": len(mesh.polygons),
  "uv_layers": len(mesh.uv_layers),
  "material_names": material_names,
  "image_paths": image_paths,
  "image_details": image_details,
  "input_position_error": input_position_error,
  "input_uv_error": input_uv_error,
  "custom_normals_restored": True,
  "mesh_attributes": [(attribute.name, attribute.domain, attribute.data_type) for attribute in mesh.attributes],
  "normal_api": [name for name in dir(mesh) if "normal" in name.lower()],
  "axis_spans": axis_spans,
  "long_axis_index": long_axis,
  "object_location": list(obj.location),
  "object_rotation": list(obj.rotation_euler),
  "object_scale": list(obj.scale),
  "edited_vertex": edited_vertex,
  "edit_before": before,
  "edit_after": after,
  "requested_delta": delta
}
with open(report_path, "w", encoding="utf-8") as report_file:
    json.dump(report, report_file, indent=2)
print("BLENDER_R3D_REPORT=" + json.dumps(report, sort_keys=True))
'''


def parse_obj(path):
    positions, uvs, normals = [], [], []
    face_records = []
    material_id = None
    for line_number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        fields = line.split()
        if not fields or fields[0].startswith("#"):
            continue
        if fields[0] == "v":
            positions.append(tuple(float(value) for value in fields[1:4]))
        elif fields[0] == "vt":
            uvs.append(tuple(float(value) for value in fields[1:3]))
        elif fields[0] == "vn":
            normals.append(tuple(float(value) for value in fields[1:4]))
        elif fields[0] == "usemtl":
            match = re.fullmatch(r"r3d_mathid_(\d+)(?:\.\d+)?", fields[1]) if len(fields) == 2 else None
            if not match:
                raise ValueError(f"OBJ line {line_number}: unexpected material identity {fields[1:]}")
            material_id = int(match.group(1))
        elif fields[0] == "f":
            if material_id is None or len(fields) != 4:
                raise ValueError(f"OBJ line {line_number}: expected grouped triangle")
            refs = []
            for ref in fields[1:]:
                parts = ref.split("/")
                if len(parts) != 3 or not all(parts):
                    raise ValueError(f"OBJ line {line_number}: expected v/vt/vn indices")
                parsed = []
                for part, size in zip(parts, (len(positions), len(uvs), len(normals))):
                    index = int(part)
                    index = index - 1 if index > 0 else size + index
                    if not 0 <= index < size:
                        raise ValueError(f"OBJ line {line_number}: attribute index out of range")
                    parsed.append(index)
                refs.append(tuple(parsed))
            face_records.append((material_id, tuple(refs)))

    if not positions or not uvs or not normals or not face_records:
        raise ValueError("OBJ missing positions, UVs, normals or faces")

    # R3D stores one unified vertex index for position/normal/UV. OBJ has three
    # independent index streams, so merge on the complete corner tuple.
    unified, remap, indices, face_ids, face_vertex_indices = [], {}, [], [], []
    for math_id, face in face_records:
        face_ids.append(math_id)
        unified_face = []
        for position_index, uv_index, normal_index in face:
            key = (position_index, uv_index, normal_index)
            if key not in remap:
                remap[key] = len(unified)
                unified.append(positions[position_index] + normals[normal_index] + uvs[uv_index])
            unified_index = remap[key]
            indices.append(unified_index)
            unified_face.append(unified_index)
        face_vertex_indices.append(tuple(unified_face))

    groups = []
    start = 0
    while start < len(face_ids):
        math_id = face_ids[start]
        end = start + 1
        while end < len(face_ids) and face_ids[end] == math_id:
            end += 1
        groups.append((math_id, start, end - start))
        start = end
    if len(groups) != 1:
        raise ValueError(f"lab supports one contiguous mathId group, received {groups}")
    return {
        "vertices": unified,
        "indices": tuple(indices),
        "groups": groups,
        "face_ids": face_ids,
        "face_vertex_indices": face_vertex_indices,
    }


def face_corner_records(mesh):
    records = []
    for face, math_id in enumerate(mesh["face_ids"]):
        corners = []
        for index in mesh["indices"][face * 3:face * 3 + 3]:
            vertex = mesh["vertices"][index]
            corners.append(vertex[:3] + vertex[3:6] + vertex[6:8])
        records.append((math_id, tuple(corners)))
    return records


def max_corner_error(left, right):
    if len(left) != len(right):
        return math.inf
    error = 0.0
    for (group_a, corners_a), (group_b, corners_b) in zip(left, right):
        if group_a != group_b:
            return math.inf
        for ca, cb in zip(corners_a, corners_b):
            if len(ca) != len(cb):
                return math.inf
            error = max(error, *(abs(a - b) for a, b in zip(ca, cb)))
    return error


def max_attribute_error(left, right, start, end):
    if len(left) != len(right):
        return math.inf
    error = 0.0
    for (group_a, corners_a), (group_b, corners_b) in zip(left, right):
        if group_a != group_b:
            return math.inf
        for ca, cb in zip(corners_a, corners_b):
            error = max(error, *(abs(a - b) for a, b in zip(ca[start:end], cb[start:end])))
    return error


def restore_corner_normals_uv_from_r3d(source, obj_mesh):
    """Keep Blender geometry while restoring source R3D corner normals/UV0."""
    if len(source["coverage"]) != len(obj_mesh["face_ids"]):
        raise ValueError("Blender changed face count; cannot restore corner attributes safely")
    vertices = [list(vertex) for vertex in obj_mesh["vertices"]]
    source_indices = source["indices"]
    assigned = {}
    for face, math_id in enumerate(obj_mesh["face_ids"]):
        if math_id != source["coverage"][face]:
            raise ValueError(f"Blender changed material group on face {face}")
        output_face = obj_mesh["face_vertex_indices"][face]
        for corner, output_index in enumerate(output_face):
            source_index = source_indices[face * 3 + corner]
            source_vertex = source["vertices"][source_index]
            attributes = tuple(source_vertex[3:6]) + tuple(source_vertex[6:8])
            previous = assigned.get(output_index)
            if previous is not None and previous != attributes:
                raise ValueError("OBJ merged corners with incompatible R3D normal/UV attributes")
            assigned[output_index] = attributes
            vertices[output_index][3:6] = source_vertex[3:6]
            vertices[output_index][6:8] = source_vertex[6:8]
    obj_mesh["vertices"] = [tuple(vertex) for vertex in vertices]
    return obj_mesh


def bounds(mesh):
    return [
        (min(vertex[axis] for vertex in mesh["vertices"]),
         max(vertex[axis] for vertex in mesh["vertices"]))
        for axis in range(3)
    ]


def run_blender(blender_exe, script_path, obj_in, obj_out, report_path, delta, source_vertices_path):
    result = subprocess.run(
        [str(blender_exe), "--background", "--factory-startup", "--disable-autoexec",
         "--threads", "1", "--python", str(script_path), "--", str(obj_in),
         str(obj_out), str(report_path), str(delta), str(source_vertices_path)],
        check=False, capture_output=True, text=True, timeout=180,
    )
    if result.returncode != 0:
        raise RuntimeError(
            f"Blender exited {result.returncode}\nstdout:\n{result.stdout[-6000:]}\n"
            f"stderr:\n{result.stderr[-6000:]}"
        )
    if not report_path.is_file() or not obj_out.is_file():
        raise RuntimeError("Blender did not create its report and OBJ output")
    report = json.loads(report_path.read_text(encoding="utf-8"))
    print("BLENDER", json.dumps(report, sort_keys=True))
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source_r3d", type=Path, help="isolated Marauder R3D copy")
    parser.add_argument("texture_dds", type=Path, help="isolated matching DDS copy")
    parser.add_argument("blender_exe", type=Path)
    parser.add_argument("--delta", type=float, default=0.01)
    parser.add_argument("--emit-r3d", type=Path, help="optional output path, restricted to isolated runtime Marauder copy")
    args = parser.parse_args()
    if not args.source_r3d.is_file() or not args.texture_dds.is_file() or not args.blender_exe.is_file():
        raise SystemExit("source R3D, DDS or Blender executable does not exist")
    if not math.isfinite(args.delta) or args.delta == 0:
        raise SystemExit("delta must be finite and non-zero")

    lab = load_r3d_lab()
    source_mesh = lab.read_r3d(args.source_r3d)
    source_mesh["face_ids"] = source_mesh["coverage"]
    original_hash = hashlib.sha256(args.source_r3d.read_bytes()).hexdigest()

    with tempfile.TemporaryDirectory(prefix="blender-r3d-5_4_2-", dir=HERE) as temp_name:
        temp = Path(temp_name)
        texture_copy = temp / "marauder.dds"
        shutil.copy2(args.texture_dds, texture_copy)
        input_obj = temp / "marauder-input.obj"
        input_mtl = temp / "marauder-input.mtl"
        lab.export_obj(source_mesh, input_obj, input_mtl)
        input_mtl.write_text(
            "newmtl r3d_mathid_1\nKd 1.0 1.0 1.0\nmap_Kd marauder.dds\n",
            encoding="ascii", newline="\n",
        )

        blender_script = temp / "blender_obj_bridge.py"
        blender_script.write_text(BLENDER_SCRIPT, encoding="utf-8", newline="\n")
        source_vertices_path = temp / "source_vertices.json"
        source_vertices_path.write_text(json.dumps(source_mesh["vertices"]), encoding="utf-8")
        control_obj = temp / "control.obj"
        control_report_path = temp / "control.json"
        edit_obj = temp / "edited.obj"
        edit_report_path = temp / "edited.json"

        control_report = run_blender(
            args.blender_exe, blender_script, input_obj, control_obj, control_report_path, 0.0,
            source_vertices_path,
        )
        edited_report = run_blender(
            args.blender_exe, blender_script, input_obj, edit_obj, edit_report_path, args.delta,
            source_vertices_path,
        )
        control_obj_mesh = parse_obj(control_obj)
        edited_obj_mesh = parse_obj(edit_obj)

        raw_control_corners = face_corner_records(control_obj_mesh)
        raw_control_normal_error = max_attribute_error(face_corner_records(source_mesh), raw_control_corners, 3, 6)
        control_obj_mesh = restore_corner_normals_uv_from_r3d(source_mesh, control_obj_mesh)
        edited_obj_mesh = restore_corner_normals_uv_from_r3d(source_mesh, edited_obj_mesh)

        control_r3d_path = temp / "control.r3d"
        edited_r3d_path = temp / "edited.r3d"
        lab.write_r3d(source_mesh, control_obj_mesh["vertices"], control_obj_mesh["indices"], control_obj_mesh["groups"], control_r3d_path)
        lab.write_r3d(source_mesh, edited_obj_mesh["vertices"], edited_obj_mesh["indices"], edited_obj_mesh["groups"], edited_r3d_path)
        control_mesh = lab.read_r3d(control_r3d_path)
        edited_mesh = lab.read_r3d(edited_r3d_path)
        control_mesh["face_ids"] = control_mesh["coverage"]
        edited_mesh["face_ids"] = edited_mesh["coverage"]

        source_corners = face_corner_records(source_mesh)
        control_corners = face_corner_records(control_mesh)
        edited_corners = face_corner_records(edited_mesh)
        control_error = max_corner_error(source_corners, control_corners)
        control_position_error = max_attribute_error(source_corners, control_corners, 0, 3)
        control_normal_error = max_attribute_error(source_corners, control_corners, 3, 6)
        control_uv_error = max_attribute_error(source_corners, control_corners, 6, 8)
        edit_uv_error = max_corner_error(
            [(g, tuple(c[6:8] for c in cs)) for g, cs in control_corners],
            [(g, tuple(c[6:8] for c in cs)) for g, cs in edited_corners],
        )
        edit_normal_error = max_corner_error(
            [(g, tuple(c[3:6] for c in cs)) for g, cs in control_corners],
            [(g, tuple(c[3:6] for c in cs)) for g, cs in edited_corners],
        )
        group_partition_equal = control_mesh["coverage"] == edited_mesh["coverage"] == source_mesh["coverage"]

        changes = []
        for face in range(len(source_corners)):
            source_group, source_face = source_corners[face]
            edit_group, edit_face = edited_corners[face]
            if source_group != edit_group:
                continue
            for corner, (before, after) in enumerate(zip(source_face, edit_face)):
                delta_vec = tuple(after[i] - before[i] for i in range(3))
                if any(abs(value) > 1e-6 for value in delta_vec):
                    changes.append((face, corner, delta_vec, before, after))

        print("SOURCE_SHA256_UNCHANGED", hashlib.sha256(args.source_r3d.read_bytes()).hexdigest() == original_hash)
        print("BLENDER_RAW_CONTROL_NORMAL_MAX_ERROR", raw_control_normal_error)
        print("BLENDER_CONTROL_FACE_CORNER_MAX_ERROR", control_error)
        print("BLENDER_CONTROL_POSITION_NORMAL_UV_MAX_ERROR", control_position_error, control_normal_error, control_uv_error)
        print("SOURCE_AND_CONTROL_BOUNDS", bounds(source_mesh), bounds(control_mesh))
        print("CONTROL_AND_EDIT_UV_MAX_ERROR", edit_uv_error)
        print("FACE_GROUP_PARTITION_EQUAL", group_partition_equal, control_obj_mesh["groups"])
        print("CONTROL_AND_EDIT_NORMAL_MAX_ERROR", edit_normal_error)
        print("CONTROL_AND_EDIT_FACE_COUNT", len(control_mesh["coverage"]), len(edited_mesh["coverage"]))
        print("GEOMETRY_CHANGED_CORNER_COUNT", len(changes))
        print("BLENDER_EDIT_REPORT", json.dumps(edited_report, sort_keys=True))
        print("CONTROL_R3D_BYTES_IDENTICAL", control_r3d_path.read_bytes() == args.source_r3d.read_bytes())
        print("EDITED_R3D_BYTES_DIFFER", edited_r3d_path.read_bytes() != args.source_r3d.read_bytes())

        if not changes:
            raise SystemExit("controlled Blender edit did not appear in the re-imported R3D")
        if edit_uv_error > MAX_ATTRIBUTE_ERROR:
            raise SystemExit("UVs changed during the controlled edit")
        if not group_partition_equal or len(control_mesh["coverage"]) != len(source_mesh["coverage"]):
            raise SystemExit("face/group data changed during Blender export")
        if control_error > MAX_ATTRIBUTE_ERROR:
            raise SystemExit("no-edit Blender OBJ round-trip differs too much from source geometry/attributes")
        if control_position_error > MAX_ATTRIBUTE_ERROR or control_normal_error > MAX_ATTRIBUTE_ERROR or control_uv_error > MAX_ATTRIBUTE_ERROR:
            raise SystemExit("source corner attributes were not preserved by the R3D reserializer")
        if not any(image["has_data"] and image["size"] == [1024, 1024] for image in control_report["image_details"]):
            raise SystemExit("DDS texture did not load into a Blender image-texture node from the MTL")

        if args.emit_r3d:
            output = args.emit_r3d.resolve()
            allowed_runtime = (HERE.parent.parent / "build" / "vehicle-lab-runtime").resolve()
            if allowed_runtime not in output.parents or output.name.lower() != "marauder.r3d":
                raise SystemExit("--emit-r3d is restricted to build/vehicle-lab-runtime/Data/Car/marauder.r3d")
            if not output.is_file():
                raise SystemExit("isolated runtime Marauder destination must already exist")
            backup = output.with_name("marauder.before-blender-5.4.2.r3d")
            if backup.exists():
                raise SystemExit(f"runtime backup already exists; refusing overwrite: {backup}")
            shutil.copy2(output, backup)
            shutil.copy2(edited_r3d_path, output)
            print("EMITTED_TO_ISOLATED_RUNTIME", output)
            print("RUNTIME_BASELINE_COPY", backup)

        print("Temporary Blender/OBJ/MTL/R3D files removed when this process exits")


if __name__ == "__main__":
    main()
