import { createHash } from 'node:crypto';
import { mkdir, open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { BoxGeometry, CylinderGeometry, Group, Mesh, MeshStandardMaterial } from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';

const outputDirectory = resolve('references/motor-rock/staging/p3b-fixture');
const fixturePath = resolve(outputDirectory, 'vehicle-fixture.glb');
const manifestPath = resolve(outputDirectory, 'fixture-manifest.json');

class NodeFileReader {
  result = null;
  onloadend = null;
  onerror = null;

  readAsArrayBuffer(blob) {
    blob.arrayBuffer().then((result) => {
      this.result = result;
      this.onloadend?.({ target: this });
    }, (error) => this.onerror?.(error));
  }

  readAsDataURL(blob) {
    blob.arrayBuffer().then((buffer) => {
      this.result = `data:${blob.type || 'application/octet-stream'};base64,${Buffer.from(buffer).toString('base64')}`;
      this.onloadend?.({ target: this });
    }, (error) => this.onerror?.(error));
  }
}

globalThis.FileReader = NodeFileReader;

function attachFixtureMetadata(object, component) {
  object.userData = {
    normandyP3bFixture: {
      schemaVersion: 1,
      componentId: component.id,
      componentType: component.type,
      materialId: component.materialId,
      targetMathId: component.mathId,
      coordinateFrame: 'glTF_RH_Y_UP_fixture_only',
      transformDisposition: 'bake_component_world_transform_into_this_visual_mesh',
    },
  };
}

const root = new Group();
root.name = 'p3b.vehicle.fixture';

const bodyMaterial = new MeshStandardMaterial({
  name: 'fixture.body.paint',
  color: 0x9c2415,
  metalness: 0.3,
  roughness: 0.55,
});
const tireMaterial = new MeshStandardMaterial({
  name: 'fixture.wheel.rubber',
  color: 0x30373b,
  metalness: 0,
  roughness: 0.9,
});

const bodyComponent = new Group();
bodyComponent.name = 'component.body.main';
bodyComponent.position.set(0, 0.82, 0);
attachFixtureMetadata(bodyComponent, {
  id: 'body.main', type: 'body', materialId: 'fixture.body.paint', mathId: 1,
});
const bodyMesh = new Mesh(new BoxGeometry(1.55, 0.78, 3.1), bodyMaterial);
bodyMesh.name = 'geometry.body.main';
bodyComponent.add(bodyMesh);
root.add(bodyComponent);

const wheels = [
  { id: 'wheel.front.left', x: -0.88, z: 1.02, mount: 'fixture.front.left' },
  { id: 'wheel.front.right', x: 0.88, z: 1.02, mount: 'fixture.front.right' },
  { id: 'wheel.rear.left', x: -0.88, z: -1.02, mount: 'fixture.rear.left' },
  { id: 'wheel.rear.right', x: 0.88, z: -1.02, mount: 'fixture.rear.right' },
];

for (const wheel of wheels) {
  const component = new Group();
  component.name = `component.${wheel.id}`;
  component.position.set(wheel.x, 0.43, wheel.z);
  attachFixtureMetadata(component, {
    id: wheel.id, type: 'wheel', materialId: 'fixture.wheel.rubber', mathId: 2,
  });
  const mesh = new Mesh(new CylinderGeometry(0.36, 0.36, 0.26, 16, 1, false), tireMaterial);
  mesh.name = `geometry.${wheel.id}`;
  mesh.rotation.z = Math.PI / 2;
  component.add(mesh);
  root.add(component);
}

const exported = await new GLTFExporter().parseAsync(root, { binary: true });
if (!(exported instanceof ArrayBuffer)) throw new Error('GLTFExporter did not return binary GLB bytes.');
const glbBytes = Buffer.from(exported);
const digest = createHash('sha256').update(glbBytes).digest('hex');
const manifest = {
  schemaVersion: 1,
  purpose: 'controlled P3B adapter fixture; not a Motor Rock vehicle asset',
  glb: { path: 'vehicle-fixture.glb', bytes: glbBytes.length, sha256: digest },
  source: { generator: 'Three.js GLTFExporter', threeVersion: '0.180.0', sourceAssetId: null },
  coordinateFrame: {
    fixture: 'glTF right-handed, Y-up; synthetic dimensions only',
    destinationR3d: 'unknown; no conversion applied or inferred',
  },
  components: [
    {
      componentId: 'body.main', componentType: 'body', node: 'component.body.main',
      materialId: 'fixture.body.paint', proposedMathId: 1, visualResource: 'body.r3d',
      transformPolicy: 'bake this component node transform into body.r3d vertices',
    },
    ...wheels.map((wheel) => ({
      componentId: wheel.id, componentType: 'wheel', node: `component.${wheel.id}`,
      mountId: wheel.mount, materialId: 'fixture.wheel.rubber', proposedMathId: 2,
      visualResource: `${wheel.id}.r3d`,
      transformPolicy: 'emit local wheel mesh; preserve component origin as the visual pivot; no physical mount semantics',
    })),
  ],
  lossesExpected: [
    'GLB PBR materials are not converted to Motor Rock material-library or texture resources.',
    'Component hierarchy, mount labels, and animation semantics are not represented by R3D.',
    'Math IDs are fixture mapping proposals only and have not been checked against a vehicle loader.',
  ],
  compatibility: 'unvalidated; no R3D output has been generated',
};

await mkdir(outputDirectory, { recursive: true });
for (const [path, bytes] of [[fixturePath, glbBytes], [manifestPath, Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8')]]) {
  const handle = await open(path, 'wx');
  try {
    await handle.writeFile(bytes);
  } finally {
    await handle.close();
  }
}

console.log(JSON.stringify({ outputDirectory, glb: manifest.glb, manifest: 'fixture-manifest.json' }, null, 2));
