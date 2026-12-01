import { createHash } from 'node:crypto';
import { mkdir, open, readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';

const motorRockRoot = resolve(process.argv[2] ?? 'D:/Projetos/Games/Motor-Rock');
const sourceRoot = join(motorRockRoot, 'src');
const assetsRoot = join(motorRockRoot, 'downloads', 'Motor-Rock-Assets', 'SourceDir', 'program files', 'Motor Rock');
const carDirectory = join(assetsRoot, 'Data', 'Car');
const reader = resolve('references/motor-rock/staging/p3b-run-001/reader-harness/r3d-reader-harness.exe');
const outputDirectory = resolve('references/motor-rock/staging/p3c-preflight');

const evidenceFiles = [
  ['code:DataBase.cpp', join(sourceRoot, 'Rock3dGame', 'source', 'game', 'DataBase.cpp')],
  ['code:GameCar.cpp', join(sourceRoot, 'Rock3dGame', 'source', 'game', 'GameCar.cpp')],
  ['code:ResourceManager.cpp', join(sourceRoot, 'Rock3dGame', 'source', 'game', 'ResourceManager.cpp')],
  ['code:R3DFile.cpp', join(sourceRoot, 'Rock3dEngine', 'source', 'res', 'R3DFile.cpp')],
  ['asset:marauder.r3d', join(carDirectory, 'marauder.r3d')],
  ['asset:marauderWheel.r3d', join(carDirectory, 'marauderWheel.r3d')],
  ['asset:marauderWheel.txt', join(carDirectory, 'marauderWheel.txt')],
  ['asset:marauder.txt', join(carDirectory, 'marauder.txt')],
  ['asset:marauder.dds', join(carDirectory, 'marauder.dds')],
  ['asset:marauderCrush.r3d', join(carDirectory, 'marauderCrush.r3d')],
  ['asset:marauderCrush.dds', join(carDirectory, 'marauderCrush.dds')],
  ['runtime:MR.exe', join(assetsRoot, 'MR.exe')],
  ['runtime:Rock3dGame.dll', join(assetsRoot, 'Rock3dGame.dll')],
  ['runtime:PhysXLoader.dll', join(assetsRoot, 'PhysXLoader.dll')],
  ['runtime:PhysXCooking.dll', join(assetsRoot, 'PhysXCooking.dll')],
  ['runtime:PhysXDevice.dll', join(assetsRoot, 'PhysXDevice.dll')],
  ['runtime:PhysXCore.dll', join(assetsRoot, 'PhysXCore.dll')],
  ['runtime:NetLib.dll', join(assetsRoot, 'NetLib.dll')],
  ['runtime:db.xml', join(assetsRoot, 'db.xml')],
  ['runtime:game.xml', join(assetsRoot, 'game.xml')],
  ['runtime:race.xml', join(assetsRoot, 'race.xml')],
  ['runtime:garage.xml', join(assetsRoot, 'garage.xml')],
];

const hashes = [];
const sourceBuffers = new Map();
for (const [label, path] of evidenceFiles) {
  const bytes = await readFile(path);
  sourceBuffers.set(label, bytes);
  hashes.push({ label, path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
}

const r3dSummaries = [];
for (const filename of ['marauder.r3d', 'marauderWheel.r3d', 'marauderCrush.r3d']) {
  const path = join(carDirectory, filename);
  const bytes = sourceBuffers.get(`asset:${filename}`);
  const run = spawnSync(reader, [path], { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024, timeout: 30_000 });
  if (run.error || run.status !== 0) {
    throw new Error(`The read-only P3B reader harness rejected ${filename}: ${run.stderr ?? run.error}`);
  }
  let counts = null;
  const vertices = [];
  const groups = [];
  for (const line of run.stdout.split(/\r?\n/)) {
    const fields = line.trim().split(/\s+/);
    if (fields[0] === 'MESH') counts = fields.slice(1).map(Number);
    else if (fields[0] === 'V') vertices.push(fields.slice(2).map(Number));
    else if (fields[0] === 'G') groups.push(fields.slice(1).map(Number));
  }
  if (!counts || vertices.length !== counts[0]) throw new Error(`${filename}: inconsistent reader summary.`);
  const bounds = [[Infinity, -Infinity], [Infinity, -Infinity], [Infinity, -Infinity]];
  const uvBounds = [[Infinity, -Infinity], [Infinity, -Infinity]];
  for (const vertex of vertices) {
    for (let axis = 0; axis < 3; axis += 1) {
      bounds[axis][0] = Math.min(bounds[axis][0], vertex[axis]);
      bounds[axis][1] = Math.max(bounds[axis][1], vertex[axis]);
    }
    for (let axis = 0; axis < 2; axis += 1) {
      uvBounds[axis][0] = Math.min(uvBounds[axis][0], vertex[6 + axis]);
      uvBounds[axis][1] = Math.max(uvBounds[axis][1], vertex[6 + axis]);
    }
  }
  r3dSummaries.push({
    file: filename,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    header: {
      version: bytes.readInt32LE(0),
      leftCoordSys: bytes.readUInt8(4) !== 0,
      storedTexCoord: bytes.readUInt8(5) !== 0,
    },
    vertices: counts[0],
    faces: counts[1],
    groups: groups.map(([mathId, firstFace, faceCount]) => ({ mathId, firstFace, faceCount })),
    bounds,
    uv0Bounds: uvBounds,
    readByOriginalReaderHarness: true,
  });
}

const ddsSummaries = ['marauder.dds', 'marauderCrush.dds'].map((filename) => {
  const bytes = sourceBuffers.get(`asset:${filename}`);
  return {
    file: filename,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    magic: bytes.toString('ascii', 0, 4),
    height: bytes.readUInt32LE(12),
    width: bytes.readUInt32LE(16),
    fourCC: bytes.toString('ascii', 84, 88),
  };
});

const report = {
  schemaVersion: 1,
  readOnlyInspection: true,
  gameExecuted: false,
  checkoutRoot: motorRockRoot,
  assetSource: assetsRoot,
  chosenVehicle: 'marauder',
  hashes,
  r3dSummaries,
  ddsSummaries,
  wheelPositionFile: sourceBuffers.get('asset:marauderWheel.txt').toString('utf8').trim().split(/\r?\n/),
  unusedComparedFile: {
    file: 'marauder.txt',
    note: 'DataBase::LoadCar passes marauderWheel.txt for the inspected car; this alternate file is not on that call path.',
  },
  note: 'This is a static source/asset baseline, not proof that these extracted assets match an installed runtime build.',
};

await mkdir(outputDirectory, { recursive: true });
const reportPath = join(outputDirectory, 'asset-baseline-14ccb25.json');
const handle = await open(reportPath, 'wx');
try {
  await handle.writeFile(`${JSON.stringify(report, null, 2)}\n`, 'utf8');
} finally {
  await handle.close();
}
console.log(JSON.stringify(report, null, 2));
