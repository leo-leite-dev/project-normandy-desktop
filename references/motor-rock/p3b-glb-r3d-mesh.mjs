import { readFile } from 'node:fs/promises';
import { Matrix3, Matrix4, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

function finite(value, label) {
  if (!Number.isFinite(value)) throw new Error(`${label} contains a non-finite value.`);
  return Math.fround(value);
}

function checkedMatrix(component, mesh, componentType) {
  if (componentType === 'body') return mesh.matrixWorld.clone();
  return component.matrixWorld.clone().invert().multiply(mesh.matrixWorld);
}

function componentMesh(component, componentId) {
  const meshes = [];
  component.traverse((object) => {
    if (object.isMesh) meshes.push(object);
  });
  if (meshes.length !== 1) throw new Error(`${componentId} must resolve to exactly one mesh in this controlled fixture.`);
  const [mesh] = meshes;
  if (!mesh || Array.isArray(mesh.material)) throw new Error(`${componentId} must resolve to one unambiguous material.`);
  if (mesh.geometry.groups.length > 1 || mesh.geometry.groups.some((group) => group.materialIndex !== 0)) {
    throw new Error(`${componentId} contains multiple or unsupported geometry groups.`);
  }
  return mesh;
}

export async function extractP3bMeshes(glbPath, fixtureManifest) {
  const bytes = await readFile(glbPath);
  const source = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const gltf = await new GLTFLoader().parseAsync(source, '');
  gltf.scene.updateMatrixWorld(true);

  const objects = new Map();
  gltf.scene.traverse((object) => {
    const metadata = object.userData?.normandyP3bFixture;
    if (!metadata) return;
    if (objects.has(metadata.componentId)) throw new Error(`Duplicate fixture component ${metadata.componentId}.`);
    objects.set(metadata.componentId, { object, metadata });
  });
  if (objects.size !== fixtureManifest.components.length) throw new Error('GLB and fixture manifest component counts differ.');

  return fixtureManifest.components.map((record) => {
    const found = objects.get(record.componentId);
    if (!found || found.metadata.componentType !== record.componentType
      || found.metadata.materialId !== record.materialId
      || found.metadata.targetMathId !== record.proposedMathId) {
      throw new Error(`GLB extras do not match fixture manifest for ${record.componentId}.`);
    }
    if (!Number.isInteger(record.proposedMathId) || record.proposedMathId < 0) {
      throw new Error(`Invalid proposed mathId for ${record.componentId}.`);
    }
    if (!/^[A-Za-z0-9_.-]+\.r3d$/i.test(record.visualResource)) {
      throw new Error(`Unsafe fixture output name for ${record.componentId}.`);
    }

    const mesh = componentMesh(found.object, record.componentId);
    const position = mesh.geometry.getAttribute('position');
    const normal = mesh.geometry.getAttribute('normal');
    const uv = mesh.geometry.getAttribute('uv');
    if (!position || !normal || !uv || position.count === 0
      || normal.count !== position.count || uv.count !== position.count) {
      throw new Error(`${record.componentId} must have aligned non-empty position, normal, and UV0 attributes.`);
    }

    const transform = checkedMatrix(found.object, mesh, record.componentType);
    const normalTransform = new Matrix3().getNormalMatrix(transform);
    const flipsWinding = transform.determinant() < 0;
    const vertices = [];
    const bounds = [[Infinity, -Infinity], [Infinity, -Infinity], [Infinity, -Infinity]];
    for (let index = 0; index < position.count; index += 1) {
      const point = new Vector3(position.getX(index), position.getY(index), position.getZ(index)).applyMatrix4(transform);
      const transformedNormal = new Vector3(normal.getX(index), normal.getY(index), normal.getZ(index))
        .applyMatrix3(normalTransform);
      if (!Number.isFinite(transformedNormal.lengthSq()) || transformedNormal.lengthSq() < 1e-12) {
        throw new Error(`${record.componentId} has a zero or invalid transformed normal.`);
      }
      transformedNormal.normalize();
      const vertex = [
        finite(point.x, 'position'), finite(point.y, 'position'), finite(point.z, 'position'),
        finite(transformedNormal.x, 'normal'), finite(transformedNormal.y, 'normal'), finite(transformedNormal.z, 'normal'),
        finite(uv.getX(index), 'UV0'), finite(uv.getY(index), 'UV0'),
      ];
      for (let axis = 0; axis < 3; axis += 1) {
        bounds[axis][0] = Math.min(bounds[axis][0], vertex[axis]);
        bounds[axis][1] = Math.max(bounds[axis][1], vertex[axis]);
      }
      vertices.push(vertex);
    }

    const sourceIndices = mesh.geometry.index
      ? Array.from(mesh.geometry.index.array, Number)
      : Array.from({ length: position.count }, (_, index) => index);
    if (sourceIndices.length === 0 || sourceIndices.length % 3 !== 0) {
      throw new Error(`${record.componentId} is not a non-empty triangle list.`);
    }
    const indices = [];
    for (let offset = 0; offset < sourceIndices.length; offset += 3) {
      const face = sourceIndices.slice(offset, offset + 3);
      if (face.some((index) => !Number.isInteger(index) || index < 0 || index >= position.count)) {
        throw new Error(`${record.componentId} has an out-of-range GLB triangle index.`);
      }
      if (flipsWinding) [face[1], face[2]] = [face[2], face[1]];
      indices.push(...face);
    }

    const geometryFaceCount = indices.length / 3;
    if (mesh.geometry.groups.length === 1) {
      const group = mesh.geometry.groups[0];
      if (group.start !== 0 || group.count !== indices.length) {
        throw new Error(`${record.componentId} has a partial material group; refusing ambiguous mapping.`);
      }
    }

    return {
      componentId: record.componentId,
      componentType: record.componentType,
      sourceNode: record.node,
      visualResource: record.visualResource,
      materialId: record.materialId,
      mathId: record.proposedMathId,
      transformPolicy: record.transformPolicy,
      transformMatrixColumnMajor: transform.toArray().map((value) => finite(value, 'transform')),
      flipsWinding,
      vertices,
      indices,
      groups: [{ mathId: record.proposedMathId, startFace: 0, faceCount: geometryFaceCount }],
      bounds,
    };
  });
}
