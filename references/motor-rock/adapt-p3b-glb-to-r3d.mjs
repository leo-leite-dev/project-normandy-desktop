import { createHash } from 'node:crypto';
import { mkdir, open, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { extractP3bMeshes } from './p3b-glb-r3d-mesh.mjs';

const stage = resolve('references/motor-rock/staging/p3b-fixture');
const outputDirectory = resolve('references/motor-rock/staging/p3b-run-001');
const fixturePath = resolve(stage, 'vehicle-fixture.glb');
const fixtureManifest = JSON.parse(await readFile(resolve(stage, 'fixture-manifest.json'), 'utf8'));
const fixtureBytes = await readFile(fixturePath);
const inputSha256 = createHash('sha256').update(fixtureBytes).digest('hex');
if (inputSha256 !== fixtureManifest.glb.sha256) throw new Error('Fixture GLB hash does not match its manifest.');

const meshes = await extractP3bMeshes(fixturePath, fixtureManifest);
await mkdir(outputDirectory, { recursive: true });

function r3dBytes(mesh) {
  const vertexCount = mesh.vertices.length;
  const faceCount = mesh.indices.length / 3;
  const groupCount = mesh.groups.length;
  const headerBytes = 4 + 1 + 1 + 4;
  const vertexBytes = vertexCount * 8 * 4;
  const faceCountBytes = 4;
  const indexBytes = mesh.indices.length * 4;
  const groupCountBytes = 4;
  const groupBytes = groupCount * 3 * 4;
  const output = Buffer.alloc(headerBytes + vertexBytes + faceCountBytes + indexBytes + groupCountBytes + groupBytes);
  let offset = 0;

  output.writeInt32LE(1, offset); offset += 4;
  output.writeUInt8(0, offset); offset += 1;
  output.writeUInt8(1, offset); offset += 1;
  output.writeInt32LE(vertexCount, offset); offset += 4;
  for (const vertex of mesh.vertices) {
    for (const value of vertex) {
      output.writeFloatLE(value, offset);
      offset += 4;
    }
  }
  output.writeInt32LE(faceCount, offset); offset += 4;
  for (const index of mesh.indices) {
    output.writeUInt32LE(index, offset);
    offset += 4;
  }
  output.writeInt32LE(groupCount, offset); offset += 4;
  for (const group of mesh.groups) {
    output.writeInt32LE(group.mathId, offset); offset += 4;
    output.writeInt32LE(group.startFace, offset); offset += 4;
    output.writeInt32LE(group.faceCount, offset); offset += 4;
  }
  if (offset !== output.length) throw new Error('Internal R3D buffer size mismatch.');
  return output;
}

const outputs = [];
for (const mesh of meshes) {
  const bytes = r3dBytes(mesh);
  const outputPath = resolve(outputDirectory, mesh.visualResource);
  const handle = await open(outputPath, 'wx');
  try {
    await handle.writeFile(bytes);
  } finally {
    await handle.close();
  }
  outputs.push({
    componentId: mesh.componentId,
    componentType: mesh.componentType,
    sourceNode: mesh.sourceNode,
    visualResource: mesh.visualResource,
    materialId: mesh.materialId,
    mathId: mesh.mathId,
    transformPolicy: mesh.transformPolicy,
    transformMatrixColumnMajor: mesh.transformMatrixColumnMajor,
    flipsWinding: mesh.flipsWinding,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes: bytes.length,
    vertices: mesh.vertices.length,
    faces: mesh.indices.length / 3,
    groups: mesh.groups,
    bounds: mesh.bounds,
  });
}

const lossReport = [
  'This is a synthetic reader-harness experiment, not a Motor Rock vehicle export.',
  'The C++ reader reads version and leftCoordSys but does not validate or interpret either; output version=1 and leftCoordSys=false are harness choices, not proven runtime values.',
  'GLB coordinates are emitted unchanged; target handedness, units, axis convention and texture-origin convention have not been validated by the game renderer.',
  'Only position, normal and UV0 are serialized. PBR base color, metallic/roughness, alpha, textures, tangents and other GLB extensions are omitted.',
  'Each output contains one contiguous face group. Fixture mathId values are explicit test mappings, not verified Motor Rock material-library entries.',
  'Component transforms are baked for the body; wheel resources keep the wheel component origin as local pivot. The game loader transforms and mount semantics remain untested.',
  'No R3D is installed, copied into another checkout, or used to alter physics/gameplay.',
];

const manifest = {
  schemaVersion: 1,
  adapter: 'normandy.motor-rock-r3d-experimental',
  adapterVersion: '0.1.0-fixture',
  source: {
    path: 'references/motor-rock/staging/p3b-fixture/vehicle-fixture.glb',
    sha256: inputSha256,
    bytes: fixtureBytes.length,
    fixtureManifest: 'references/motor-rock/staging/p3b-fixture/fixture-manifest.json',
  },
  binaryContract: {
    sourceReader: 'Rock3dEngine::R3DMeshFile::LoadFromStream (original R3DFile.cpp, invoked by isolated harness)',
    windowsAbi: { intBytes: 4, boolBytes: 1, floatBytes: 4, endianness: 'little' },
    layout: [
      'int32 version', 'bool leftCoordSys', 'bool storedTexCoord', 'int32 vertexCount',
      'vertex records: float32 position[3], normal[3], uv0[2]', 'int32 faceCount',
      'face index records: uint32[3]', 'int32 faceGroupCount',
      'face groups: int32 mathId, startFace, faceCount',
    ],
    version: 1,
    leftCoordSys: false,
    storedTexCoord: true,
    versionAndCoordinateSemanticsValidatedByRuntime: false,
  },
  coordinateTransform: 'identity for GLB Y-up fixture; no target conversion inferred',
  outputs,
  lossReport,
  compatibility: 'reader-harness validation pending; Motor Rock runtime compatibility not established',
};

const manifestPath = resolve(outputDirectory, 'adapter-manifest.json');
const lossPath = resolve(outputDirectory, 'loss-report.json');
for (const [path, data] of [
  [manifestPath, `${JSON.stringify(manifest, null, 2)}\n`],
  [lossPath, `${JSON.stringify({ schemaVersion: 1, losses: lossReport }, null, 2)}\n`],
]) {
  const handle = await open(path, 'wx');
  try {
    await handle.writeFile(data, 'utf8');
  } finally {
    await handle.close();
  }
}

console.log(JSON.stringify({ outputDirectory, artifacts: outputs.map(({ visualResource, sha256, bytes }) => ({ visualResource, sha256, bytes })), manifest: 'adapter-manifest.json', lossReport: 'loss-report.json' }, null, 2));
