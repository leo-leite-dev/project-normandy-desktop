import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, open, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { BufferGeometry, Float32BufferAttribute, Mesh, MeshBasicMaterial, Scene } from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const baselinePath = resolve('references/motor-rock/staging/p3c-preflight/asset-baseline-14ccb25.json');
const runId = process.env.P3F_RUN_ID ?? 'control-002';
if (!/^[a-z0-9-]{1,40}$/i.test(runId)) throw new Error('P3F_RUN_ID must be a short alphanumeric run identifier.');
const stageDirectory = resolve('references/motor-rock/staging', `p3f-${runId}`);
const readerPath = resolve('references/motor-rock/staging/p3b-run-001/reader-harness/r3d-reader-harness.exe');
const baseline = JSON.parse(await readFile(baselinePath, 'utf8'));
const assetRoot = baseline.assetSource;
const expected = new Map([
  ['marauder.r3d', 'a1f3648c2c8c2595e394df58770c42f35a04b97c5d003cda093849f25d052708'],
  ['marauderWheel.r3d', '916b239a07f6e6ee031ebcb697f0d676a37e6a38dbc9219a0e31ec76500471c9'],
]);
const tolerance = 1e-6;
const auxiliaryExpected = new Map([
  ['Data/Car/marauder.dds', '9e6bb9c0c0829a02fc1cd3d18c43188944cc10555fb813c3c9b5c19d85837253'],
  ['Data/Car/marauderWheel.txt', 'f0dcd12f14a8d893e14e35e9bb2f5b899a3d252db4cdf144c05029456c24ec6d'],
  ['Data/Car/marauder.txt', '88c8a80e464a695215ccc233e0cf5e143c047b75834ae1d89fe69055adafb8a8'],
  ['Data/Car/marauderCrush.r3d', 'be2abdc9f0efdb96e167dadca4a4fe1ceba5250b6eea69549d241a49fe9e049f'],
  ['Data/Car/marauderCrush.dds', 'bb83fa915731eff3f464a64d495e4929d79ab0d760c45f61e918312cf49a9577'],
  ['db.xml', '43350ce9bcdffdd06e64cc5102a46b0ca5429e476111610b1110e23029e9db75'],
  ['game.xml', 'b8a4d5d8918240ec507bfbcd1fc180b0ba329eb9caf0f82ca2e377c402164c52'],
  ['race.xml', '8b9036f043b2b6201e1224f31c18104a177405714b01aeef8596f92144c6f4ba'],
  ['garage.xml', '8bdb09fb233f3a1cd792d6dc33dc7f26ced5273b57e7c627718182da32766f02'],
]);

await mkdir(stageDirectory, { recursive: true });
if ((await readdir(stageDirectory)).length > 0) {
  throw new Error(`Refusing to overwrite non-empty isolated staging directory: ${stageDirectory}`);
}

if (typeof globalThis.FileReader === 'undefined') {
  globalThis.FileReader = class NodeFileReader {
    result = null;
    onloadend = null;
    readAsArrayBuffer(blob) {
      blob.arrayBuffer().then((result) => {
        this.result = result;
        this.onloadend?.();
      });
    }
    readAsDataURL(blob) {
      blob.arrayBuffer().then((result) => {
        this.result = `data:${blob.type || 'application/octet-stream'};base64,${Buffer.from(result).toString('base64')}`;
        this.onloadend?.();
      });
    }
  };
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function parseR3d(bytes, label) {
  let offset = 0;
  const ensure = (length) => {
    if (offset + length > bytes.length) throw new Error(`${label}: truncated R3D at byte ${offset}.`);
  };
  const readInt = () => { ensure(4); const value = bytes.readInt32LE(offset); offset += 4; return value; };
  const version = readInt();
  ensure(2);
  const leftCoordSysByte = bytes.readUInt8(offset++);
  const storedTexCoordByte = bytes.readUInt8(offset++);
  if (leftCoordSysByte > 1 || storedTexCoordByte > 1) throw new Error(`${label}: invalid serialized bool.`);
  const vertexCount = readInt();
  if (vertexCount <= 0 || vertexCount > 1_000_000) throw new Error(`${label}: invalid vertex count ${vertexCount}.`);
  ensure(vertexCount * 32);
  const vertices = [];
  for (let i = 0; i < vertexCount; i += 1) {
    const vertex = [];
    for (let attribute = 0; attribute < 8; attribute += 1) {
      const value = bytes.readFloatLE(offset);
      offset += 4;
      if (!Number.isFinite(value)) throw new Error(`${label}: non-finite vertex attribute at ${i}:${attribute}.`);
      vertex.push(value);
    }
    vertices.push(vertex);
  }
  const faceCount = readInt();
  if (faceCount <= 0 || faceCount > 2_000_000) throw new Error(`${label}: invalid face count ${faceCount}.`);
  ensure(faceCount * 12);
  const indices = [];
  for (let i = 0; i < faceCount * 3; i += 1) {
    const index = bytes.readUInt32LE(offset);
    offset += 4;
    if (index >= vertexCount) throw new Error(`${label}: index ${index} exceeds vertex count.`);
    indices.push(index);
  }
  const groupCount = readInt();
  if (groupCount <= 0 || groupCount > 1_000) throw new Error(`${label}: invalid group count ${groupCount}.`);
  ensure(groupCount * 12);
  const groups = [];
  for (let i = 0; i < groupCount; i += 1) groups.push([readInt(), readInt(), readInt()]);
  if (offset !== bytes.length) throw new Error(`${label}: ${bytes.length - offset} trailing bytes.`);
  return {
    version,
    leftCoordSys: leftCoordSysByte !== 0,
    storedTexCoord: storedTexCoordByte !== 0,
    vertices,
    indices,
    groups,
    bounds: boundsOf(vertices),
    uv0Bounds: uvBoundsOf(vertices),
  };
}

function boundsOf(vertices) {
  const bounds = Array.from({ length: 3 }, () => [Infinity, -Infinity]);
  for (const vertex of vertices) {
    for (let axis = 0; axis < 3; axis += 1) {
      bounds[axis][0] = Math.min(bounds[axis][0], vertex[axis]);
      bounds[axis][1] = Math.max(bounds[axis][1], vertex[axis]);
    }
  }
  return bounds;
}

function uvBoundsOf(vertices) {
  const bounds = [[Infinity, -Infinity], [Infinity, -Infinity]];
  for (const vertex of vertices) {
    for (let axis = 0; axis < 2; axis += 1) {
      bounds[axis][0] = Math.min(bounds[axis][0], vertex[6 + axis]);
      bounds[axis][1] = Math.max(bounds[axis][1], vertex[6 + axis]);
    }
  }
  return bounds;
}

function assertCloseArrays(actual, reference, label) {
  assert.equal(actual.length, reference.length, `${label}: array length differs`);
  let maximum = 0;
  for (let i = 0; i < actual.length; i += 1) {
    const error = Math.abs(actual[i] - reference[i]);
    maximum = Math.max(maximum, error);
    assert.ok(error <= tolerance, `${label}: difference ${error} at index ${i} exceeds ${tolerance}`);
  }
  return maximum;
}

async function writeNew(path, data) {
  const handle = await open(path, 'wx');
  try { await handle.writeFile(data); } finally { await handle.close(); }
}

function readWithCppReader(path) {
  const result = spawnSync(readerPath, [path], { encoding: 'utf8', timeout: 30_000 });
  if (result.error || result.status !== 0) {
    throw new Error(`Original C++ R3D reader rejected ${path}.\n${result.stdout ?? ''}\n${result.stderr ?? ''}`);
  }
  let counts;
  const vertices = [];
  const indices = [];
  const groups = [];
  for (const line of result.stdout.split(/\r?\n/)) {
    const fields = line.trim().split(/\s+/);
    if (fields[0] === 'MESH') counts = fields.slice(1).map(Number);
    else if (fields[0] === 'V') vertices.push(fields.slice(2).map(Number));
    else if (fields[0] === 'F') indices.push(...fields.slice(2).map(Number));
    else if (fields[0] === 'G') groups.push(fields.slice(1).map(Number));
  }
  assert.ok(counts, `${path}: no MESH record from original reader.`);
  assert.deepEqual(counts, [vertices.length, indices.length / 3, groups.length]);
  return { vertices, indices, groups };
}

function readGlbJson(bytes, label) {
  if (bytes.length < 20 || bytes.readUInt32LE(0) !== 0x46546c67 || bytes.readUInt32LE(4) !== 2) {
    throw new Error(`${label}: invalid GLB header.`);
  }
  const jsonLength = bytes.readUInt32LE(12);
  if (bytes.readUInt32LE(16) !== 0x4e4f534a || 20 + jsonLength > bytes.length) {
    throw new Error(`${label}: invalid GLB JSON chunk.`);
  }
  return JSON.parse(bytes.toString('utf8', 20, 20 + jsonLength).trim());
}

function serializeR3d(mesh) {
  const vertexCount = mesh.vertices.length;
  const faceCount = mesh.indices.length / 3;
  const group = [1, 0, faceCount];
  const output = Buffer.alloc(4 + 1 + 1 + 4 + vertexCount * 32 + 4 + faceCount * 12 + 4 + 12);
  let offset = 0;
  output.writeInt32LE(0, offset); offset += 4;
  output.writeUInt8(0, offset++);
  output.writeUInt8(1, offset++);
  output.writeInt32LE(vertexCount, offset); offset += 4;
  for (const vertex of mesh.vertices) for (const value of vertex) { output.writeFloatLE(value, offset); offset += 4; }
  output.writeInt32LE(faceCount, offset); offset += 4;
  for (const index of mesh.indices) { output.writeUInt32LE(index, offset); offset += 4; }
  output.writeInt32LE(1, offset); offset += 4;
  for (const value of group) { output.writeInt32LE(value, offset); offset += 4; }
  assert.equal(offset, output.length, 'R3D output buffer size mismatch.');
  return output;
}

const artifactReports = [];
for (const [name, expectedHash] of expected) {
  const sourcePath = join(assetRoot, 'Data', 'Car', name);
  const inputBytes = await readFile(sourcePath);
  const inputHash = sha256(inputBytes);
  assert.equal(inputHash, expectedHash, `${name}: source hash differs from the P3C baseline.`);
  const source = parseR3d(inputBytes, name);
  assert.equal(source.version, 0);
  assert.equal(source.leftCoordSys, false);
  assert.equal(source.storedTexCoord, true);
  assert.deepEqual(source.groups, [[1, 0, source.indices.length / 3]]);

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(source.vertices.flatMap((vertex) => vertex.slice(0, 3)), 3));
  geometry.setAttribute('normal', new Float32BufferAttribute(source.vertices.flatMap((vertex) => vertex.slice(3, 6)), 3));
  geometry.setAttribute('uv', new Float32BufferAttribute(source.vertices.flatMap((vertex) => vertex.slice(6, 8)), 2));
  geometry.setIndex(source.indices);
  geometry.addGroup(0, source.indices.length, 0);
  const scene = new Scene();
  scene.add(new Mesh(geometry, new MeshBasicMaterial({ color: 0xffffff })));
  const glb = await new GLTFExporter().parseAsync(scene, { binary: true });
  const glbBytes = Buffer.from(glb);
  const glbJson = readGlbJson(glbBytes, name);
  assert.equal(glbJson.asset.version, '2.0');
  assert.equal(glbJson.meshes?.length, 1, `${name}: GLB must contain one mesh.`);
  assert.equal(glbJson.meshes[0].primitives?.length, 1, `${name}: GLB must contain one material primitive.`);
  assert.equal(glbJson.meshes[0].primitives[0].mode ?? 4, 4, `${name}: GLB primitive is not triangles.`);
  assert.ok(glbJson.meshes[0].primitives[0].material !== undefined, `${name}: GLB primitive has no material binding.`);
  assert.ok(glbJson.meshes[0].primitives[0].attributes?.POSITION !== undefined, `${name}: GLB primitive has no positions.`);
  assert.ok(glbJson.meshes[0].primitives[0].attributes?.NORMAL !== undefined, `${name}: GLB primitive has no normals.`);
  assert.ok(glbJson.meshes[0].primitives[0].attributes?.TEXCOORD_0 !== undefined, `${name}: GLB primitive has no UV0.`);
  assert.ok(glbJson.meshes[0].primitives[0].indices !== undefined, `${name}: GLB primitive must retain indexed geometry.`);
  const glbName = name.replace('.r3d', '.control.glb');
  await writeNew(join(stageDirectory, glbName), glbBytes);
  const gltf = await new GLTFLoader().parseAsync(glbBytes.buffer.slice(glbBytes.byteOffset, glbBytes.byteOffset + glbBytes.byteLength), '');
  const meshes = [];
  gltf.scene.traverse((object) => { if (object.isMesh) meshes.push(object); });
  assert.equal(meshes.length, 1, `${name}: GLB round-trip must contain one mesh.`);
  const mesh = meshes[0];
  mesh.updateWorldMatrix(true, false);
  assert.deepEqual(mesh.matrixWorld.toArray(), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], `${name}: GLB round-trip changed coordinates/transforms.`);
  assert.ok(!Array.isArray(mesh.material), `${name}: GLB round-trip introduced multiple material bindings.`);
  const position = mesh.geometry.getAttribute('position');
  const normal = mesh.geometry.getAttribute('normal');
  const uv = mesh.geometry.getAttribute('uv');
  assert.ok(position && normal && uv, `${name}: GLB round-trip dropped a required vertex attribute.`);
  assert.equal(position.count, source.vertices.length);
  assert.equal(normal.count, source.vertices.length);
  assert.equal(uv.count, source.vertices.length);
  const reloadedVertices = [];
  for (let i = 0; i < position.count; i += 1) {
    reloadedVertices.push([
      position.getX(i), position.getY(i), position.getZ(i),
      normal.getX(i), normal.getY(i), normal.getZ(i), uv.getX(i), uv.getY(i),
    ]);
  }
  const reloadedIndices = mesh.geometry.index ? Array.from(mesh.geometry.index.array, Number) : [];
  assert.deepEqual(reloadedIndices, source.indices, `${name}: GLB changed index order or winding.`);
  const sourceFlat = source.vertices.flat();
  const reloadedFlat = reloadedVertices.flat();
  const maxGlbAttributeError = assertCloseArrays(reloadedFlat, sourceFlat, `${name} GLB attributes`);

  const roundTrip = {
    version: 0,
    leftCoordSys: false,
    storedTexCoord: true,
    vertices: reloadedVertices,
    indices: reloadedIndices,
  };
  const outputBytes = serializeR3d(roundTrip);
  const outputName = name;
  const outputPath = join(stageDirectory, outputName);
  await writeNew(outputPath, outputBytes);
  const outputHash = sha256(outputBytes);
  const serialized = parseR3d(outputBytes, `${name} output`);
  assert.equal(serialized.version, 0);
  assert.equal(serialized.leftCoordSys, false);
  assert.equal(serialized.storedTexCoord, true);
  assert.deepEqual(serialized.groups, [[1, 0, source.indices.length / 3]]);
  assert.deepEqual(serialized.indices, source.indices, `${name}: serialized indices/winding differ.`);
  const maxSerializedAttributeError = assertCloseArrays(serialized.vertices.flat(), sourceFlat, `${name} serialized attributes`);
  const maxBoundsError = assertCloseArrays(serialized.bounds.flat(), source.bounds.flat(), `${name} bounds`);
  const maxUvBoundsError = assertCloseArrays(serialized.uv0Bounds.flat(), source.uv0Bounds.flat(), `${name} UV bounds`);

  const sourceCpp = readWithCppReader(sourcePath);
  const outputCpp = readWithCppReader(outputPath);
  assert.deepEqual(outputCpp.indices, sourceCpp.indices, `${name}: original C++ reader sees changed indices/winding.`);
  assert.deepEqual(outputCpp.groups, [[1, 0, source.indices.length / 3]], `${name}: original reader group mismatch.`);
  assert.equal(outputCpp.vertices.length, sourceCpp.vertices.length);
  const cppAttributeError = assertCloseArrays(outputCpp.vertices.flat(), sourceCpp.vertices.flat(), `${name} original C++ reader attributes`);

  artifactReports.push({
    file: name,
    source: { path: sourcePath, bytes: inputBytes.length, sha256: inputHash },
    intermediateGlb: { file: glbName, bytes: glbBytes.length, sha256: sha256(glbBytes), meshCount: meshes.length, primitiveCount: glbJson.meshes[0].primitives.length },
    output: { file: outputName, bytes: outputBytes.length, sha256: outputHash },
    header: { version: serialized.version, leftCoordSys: serialized.leftCoordSys, storedTexCoord: serialized.storedTexCoord },
    counts: { vertices: serialized.vertices.length, faces: serialized.indices.length / 3 },
    groups: serialized.groups,
    bounds: serialized.bounds,
    uv0Bounds: serialized.uv0Bounds,
    validations: {
      glbAttributesMaxAbsError: maxGlbAttributeError,
      serializedAttributesMaxAbsError: maxSerializedAttributeError,
      cppReaderAttributesMaxAbsError: cppAttributeError,
      boundsMaxAbsError: maxBoundsError,
      uvBoundsMaxAbsError: maxUvBoundsError,
      indicesAndWindingExact: true,
      originalCppReaderAcceptedAndReachedEof: true,
      tolerance: 1e-6,
    },
  });
}

const auxiliaryHashes = {};
for (const [relativePath, expectedHash] of auxiliaryExpected) {
  const bytes = await readFile(join(assetRoot, relativePath));
  const actualHash = sha256(bytes);
  assert.equal(actualHash, expectedHash, `${relativePath}: source hash differs from the P3C baseline.`);
  auxiliaryHashes[relativePath] = { bytes: bytes.length, sha256: actualHash, baselineUnchanged: true };
}

const readerBytes = await readFile(readerPath);
const cppSource = await readFile(join(baseline.checkoutRoot, 'src', 'Rock3dEngine', 'source', 'res', 'R3DFile.cpp'));
const cppHeader = await readFile(join(baseline.checkoutRoot, 'src', 'Rock3dEngine', 'header', 'res', 'R3DFile.h'));
assert.equal(sha256(cppSource), 'c14ca1e27828dbd65f8ab471cd112eaedb875d0d5b374bc3dc75c2bc7ba177f8');
assert.equal(sha256(cppHeader), '665c79f2909d04c68303f517f0f30058d5ac8300d55aa45028888d9f071b6bc5');

const report = {
  schemaVersion: 1,
  status: 'offline-control-roundtrip-passed; runtime-visual-validation-not-run',
  checkpoint: '9f0dcf2',
  runId,
  pipeline: 'original R3D -> Three.js BufferGeometry -> GLBExporter binary GLB -> GLTFLoader -> R3D serializer',
  threeVersion: '0.180.0',
  tolerance,
  representationNotes: ['GLB stores position, normal, UV0, indices, one primitive/material group, and identity node transform.', 'R3D header flags and mathId are explicit target adapter fields; the GLB does not encode Motor Rock mathId/version semantics.'],
  originalReader: {
    executable: readerPath,
    executableSha256: sha256(readerBytes),
    cppSourceSha256: sha256(cppSource),
    cppHeaderSha256: sha256(cppHeader),
    method: 'existing harness invokes original R3DMeshFile::LoadFromStream with the isolated P3B MeshData shim; no full engine linked',
  },
  outputs: artifactReports,
  preservedInputs: auxiliaryHashes,
  losses: [
    'The R3D format contains no texture path or PBR material; GLB used a neutral untextured material and the original external DDS/library binding remains outside the conversion.',
    'No axis, handedness, unit, UV-origin, scale, pivot, or component transform conversion was applied; identity coordinates were preserved for this control only.',
    'R3D version and leftCoordSys semantics are not validated by the original reader or GLB pipeline.',
    'The report validates serialization and parser compatibility, not Motor Rock loader, renderer, visual appearance, runtime build provenance, physics, or gameplay.',
  ],
};
await writeFile(join(stageDirectory, 'control-report.json'), `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx', encoding: 'utf8' });
console.log(JSON.stringify({ status: report.status, stageDirectory, outputs: artifactReports.map(({ file, source, output, counts, validations }) => ({ file, sourceSha256: source.sha256, outputSha256: output.sha256, counts, validations })), preservedInputCount: Object.keys(auxiliaryHashes).length }, null, 2));
