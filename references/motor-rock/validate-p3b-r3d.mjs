import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, open, readFile, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { extractP3bMeshes } from './p3b-glb-r3d-mesh.mjs';

const sourceRoot = resolve(process.argv[2] ?? process.env.MOTOR_ROCK_SOURCE ?? 'D:/Projetos/Games/Motor-Rock/src');
const readerSource = join(sourceRoot, 'Rock3dEngine', 'source', 'res', 'R3DFile.cpp');
const readerHeader = join(sourceRoot, 'Rock3dEngine', 'header', 'res', 'R3DFile.h');
const outputDirectory = resolve('references/motor-rock/staging/p3b-run-001');
const harnessDirectory = resolve('references/motor-rock/p3b-harness');
const harnessOutput = join(outputDirectory, 'reader-harness');
const fixtureManifest = JSON.parse(await readFile(resolve('references/motor-rock/staging/p3b-fixture/fixture-manifest.json'), 'utf8'));
const adapterManifest = JSON.parse(await readFile(join(outputDirectory, 'adapter-manifest.json'), 'utf8'));

for (const path of [readerSource, readerHeader]) {
  await readFile(path);
}

const vswhere = process.env.VSWHERE ?? 'C:/Program Files (x86)/Microsoft Visual Studio/Installer/vswhere.exe';
const installation = spawnSync(vswhere, ['-latest', '-property', 'installationPath'], { encoding: 'utf8' });
if (installation.status !== 0 || !installation.stdout.trim()) {
  throw new Error('Visual Studio installation not found; provide VSWHERE pointing to vswhere.exe.');
}
const vswhereResult = spawnSync(vswhere, ['-latest', '-find', 'VC\\Tools\\MSVC\\**\\bin\\Hostx64\\x64\\cl.exe'], { encoding: 'utf8' });
const clPath = vswhereResult.stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
const vcvars = join(installation.stdout.trim(), 'VC', 'Auxiliary', 'Build', 'vcvars64.bat');
if (!clPath || vswhereResult.status !== 0) throw new Error('MSVC x64 compiler was not found by vswhere.');

await mkdir(harnessOutput, { recursive: true });
const executable = join(harnessOutput, 'r3d-reader-harness.exe');
const objectDirectory = join(harnessOutput, 'obj');
await mkdir(objectDirectory, { recursive: true });
const quote = (value) => `"${String(value)}"`;
const compilerArgs = [
  '/nologo', '/std:c++17', '/EHsc', '/utf-8', '/W4',
  '/I', harnessDirectory,
  join(harnessDirectory, 'read-r3d.cpp'),
  readerSource,
  `/Fo:${objectDirectory}\\\\`,
  `/Fe:${executable}`,
];
const compileScript = join(harnessOutput, `compile-${Date.now()}.cmd`);
const compileScriptText = [
  '@echo off',
  `call ${quote(vcvars)} >nul`,
  'if errorlevel 1 exit /b %errorlevel%',
  `${quote(clPath)} ${compilerArgs.map(quote).join(' ')}`,
  'exit /b %errorlevel%',
  '',
].join('\r\n');
await writeFile(compileScript, compileScriptText, { flag: 'wx', encoding: 'utf8' });
const compile = spawnSync('cmd.exe', ['/d', '/c', compileScript], { encoding: 'utf8', timeout: 120_000 });
if (compile.error || compile.status !== 0) {
  throw new Error(`Could not compile the original R3D reader harness.\n${compile.stdout ?? ''}\n${compile.stderr ?? ''}`);
}

const expectedMeshes = await extractP3bMeshes(
  resolve('references/motor-rock/staging/p3b-fixture/vehicle-fixture.glb'),
  fixtureManifest,
);
const outputs = [];
const tolerance = 1e-6;
for (const artifact of adapterManifest.outputs) {
  const filePath = join(outputDirectory, artifact.visualResource);
  const bytes = await readFile(filePath);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  assert.equal(sha256, artifact.sha256, `${artifact.visualResource}: R3D SHA differs from adapter manifest`);

  const reader = spawnSync(executable, [filePath], { encoding: 'utf8', timeout: 30_000 });
  if (reader.error || reader.status !== 0) {
    throw new Error(`Original C++ reader rejected ${artifact.visualResource}.\n${reader.stdout ?? ''}\n${reader.stderr ?? ''}`);
  }
  const parsed = parseReaderOutput(reader.stdout);
  const expected = expectedMeshes.find((mesh) => mesh.visualResource === artifact.visualResource);
  assert.ok(expected, `${artifact.visualResource}: expected GLB component missing`);
  assert.deepEqual(parsed.headerCounts, [expected.vertices.length, expected.indices.length / 3, expected.groups.length]);
  assert.deepEqual(parsed.groups, expected.groups.map(({ mathId, startFace, faceCount }) => [mathId, startFace, faceCount]));
  assert.deepEqual(parsed.indices, expected.indices, `${artifact.visualResource}: triangle indices/winding differ`);
  assert.equal(parsed.vertices.length, expected.vertices.length);

  let maxPositionError = 0;
  let maxNormalError = 0;
  let maxUvError = 0;
  for (let vertex = 0; vertex < expected.vertices.length; vertex += 1) {
    const actual = parsed.vertices[vertex];
    const reference = expected.vertices[vertex];
    maxPositionError = Math.max(maxPositionError, ...actual.slice(0, 3).map((value, i) => Math.abs(value - reference[i])));
    maxNormalError = Math.max(maxNormalError, ...actual.slice(3, 6).map((value, i) => Math.abs(value - reference[i + 3])));
    maxUvError = Math.max(maxUvError, ...actual.slice(6, 8).map((value, i) => Math.abs(value - reference[i + 6])));
  }
  assert.ok(maxPositionError <= tolerance, `${artifact.visualResource}: position error ${maxPositionError} exceeds ${tolerance}`);
  assert.ok(maxNormalError <= tolerance, `${artifact.visualResource}: normal error ${maxNormalError} exceeds ${tolerance}`);
  assert.ok(maxUvError <= tolerance, `${artifact.visualResource}: UV error ${maxUvError} exceeds ${tolerance}`);

  outputs.push({
    file: artifact.visualResource,
    sha256,
    reader: 'original R3DMeshFile::LoadFromStream compiled from the supplied R3DFile.cpp',
    vertices: parsed.vertices.length,
    faces: parsed.indices.length / 3,
    groups: parsed.groups,
    maxPositionError,
    maxNormalError,
    maxUvError,
    indicesAndWindingExact: true,
    originalReaderReachedEndOfStream: true,
  });
}

const report = {
  schemaVersion: 1,
  status: 'reader-harness-passed; Motor Rock runtime compatibility unvalidated',
  readerSources: {
    cpp: { path: readerSource, sha256: createHash('sha256').update(await readFile(readerSource)).digest('hex') },
    header: { path: readerHeader, sha256: createHash('sha256').update(await readFile(readerHeader)).digest('hex') },
  },
  harness: {
    compiler: clPath,
    method: 'unmodified original R3DFile.cpp compiled into an isolated harness; engine resource storage/API is replaced by a bounds-checking memory shim under p3b-harness',
    fullEngineRuntimeLinked: false,
  },
  binaryContractTarget: { intBytes: 4, boolBytes: 1, floatBytes: 4, endianness: 'little' },
  adapterManifestSha256: createHash('sha256').update(await readFile(join(outputDirectory, 'adapter-manifest.json'))).digest('hex'),
  outputs,
  limits: [
    'The harness invokes the original parser function but does not link the full Rock3dEngine resource runtime.',
    'The reader ignores version and leftCoordSys values; this proves parsing/stream structure, not that a game build accepts the chosen values.',
    'No Motor Rock loader, material library, renderer, garage, physics, or gameplay was executed.',
  ],
};
const reportPath = join(outputDirectory, 'reader-validation.json');
const handle = await open(reportPath, 'wx');
try {
  await handle.writeFile(`${JSON.stringify(report, null, 2)}\n`, 'utf8');
} finally {
  await handle.close();
}
console.log(JSON.stringify(report, null, 2));

function parseReaderOutput(text) {
  let headerCounts = null;
  const vertices = [];
  const indices = [];
  const groups = [];
  for (const line of text.split(/\r?\n/)) {
    const fields = line.trim().split(/\s+/);
    if (fields[0] === 'MESH') headerCounts = fields.slice(1).map(Number);
    else if (fields[0] === 'V') {
      const vertexIndex = Number(fields[1]);
      assert.equal(vertexIndex, vertices.length, 'reader returned a non-sequential vertex index');
      vertices.push(fields.slice(2).map(Number));
    } else if (fields[0] === 'F') {
      const faceIndex = Number(fields[1]);
      assert.equal(faceIndex, indices.length / 3, 'reader returned a non-sequential face index');
      indices.push(...fields.slice(2).map(Number));
    } else if (fields[0] === 'G') groups.push(fields.slice(1).map(Number));
  }
  assert.ok(headerCounts, 'reader did not report parsed mesh counts');
  return { headerCounts, vertices, indices, groups };
}
