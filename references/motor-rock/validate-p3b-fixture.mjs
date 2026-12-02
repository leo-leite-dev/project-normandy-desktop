import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Box3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const stage = resolve('references/motor-rock/staging/p3b-fixture');
const manifest = JSON.parse(await readFile(resolve(stage, 'fixture-manifest.json'), 'utf8'));
const bytes = await readFile(resolve(stage, manifest.glb.path));
const sha256 = createHash('sha256').update(bytes).digest('hex');
assert.equal(bytes.length, manifest.glb.bytes, 'GLB byte length differs from manifest');
assert.equal(sha256, manifest.glb.sha256, 'GLB SHA-256 differs from manifest');

const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
const { scene } = await new GLTFLoader().parseAsync(arrayBuffer, '');
scene.updateMatrixWorld(true);

const components = [];
scene.traverse((object) => {
  const metadata = object.userData?.normandyP3bFixture;
  if (!metadata) return;
  const meshes = [];
  object.traverse((child) => {
    if (!child.isMesh) return;
    const geometry = child.geometry;
    const positions = geometry.getAttribute('position');
    const normals = geometry.getAttribute('normal');
    const uvs = geometry.getAttribute('uv');
    assert.ok(positions?.count > 0, `${metadata.componentId}: missing positions`);
    assert.ok(normals?.count === positions.count, `${metadata.componentId}: normal count mismatch`);
    assert.ok(uvs?.count === positions.count, `${metadata.componentId}: UV count mismatch`);
    const triangleCount = geometry.index ? geometry.index.count / 3 : positions.count / 3;
    assert.ok(Number.isInteger(triangleCount) && triangleCount > 0, `${metadata.componentId}: invalid triangle count`);
    const bounds = new Box3().setFromObject(child);
    assert.ok(!bounds.isEmpty(), `${metadata.componentId}: empty world bounds`);
    meshes.push({
      positions: positions.count,
      normals: normals.count,
      uvs: uvs.count,
      triangles: triangleCount,
      materialCount: Array.isArray(child.material) ? child.material.length : 1,
      worldBounds: { min: bounds.min.toArray(), max: bounds.max.toArray() },
    });
  });
  components.push({
    componentId: metadata.componentId,
    componentType: metadata.componentType,
    materialId: metadata.materialId,
    proposedMathId: metadata.targetMathId,
    meshes,
  });
});

assert.equal(components.length, 5, 'expected one body and four wheel components');
assert.equal(components.filter((component) => component.componentType === 'body').length, 1);
assert.equal(components.filter((component) => component.componentType === 'wheel').length, 4);
assert.equal(components.reduce((sum, component) => sum + component.meshes.length, 0), 5);
assert.deepEqual(
  components.map(({ componentId, componentType, proposedMathId }) => ({ componentId, componentType, proposedMathId })),
  manifest.components.map(({ componentId, componentType, proposedMathId }) => ({ componentId, componentType, proposedMathId })),
  'GLB component inventory differs from manifest',
);

console.log(JSON.stringify({
  glbSha256: sha256,
  glbBytes: bytes.length,
  validatedComponents: components.length,
  totalTriangles: components.reduce((sum, component) => sum + component.meshes.reduce((meshSum, mesh) => meshSum + mesh.triangles, 0), 0),
  components,
  targetR3dCompatibility: 'not tested; this validates the GLB fixture only',
}, null, 2));
