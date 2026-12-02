// @vitest-environment jsdom
import { Box3, BoxGeometry, CylinderGeometry, Group, Mesh, MeshStandardMaterial, Vector3 } from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { describe, expect, it } from 'vitest';
import { createStudio3DComponentDefinition, inspectStudio3DGeometryNodes } from './studio3d-components';
import { analyzeStudio3DMechanicalFit } from './studio3d-mechanical-profile';
import { exportStudio3DGlbRoundTrip, restoreStudio3DGlbRoundTripScene, STUDIO3D_GLTF_ROUNDTRIP_METADATA_KEY } from './studio3d-glb-roundtrip';
import type { Studio3DComponentDefinition, Studio3DMechanicalPreparation, Studio3DMechanicalProfile } from '../types';

function arrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function dataUrl(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)));
  }
  return `data:model/gltf-binary;base64,${btoa(binary)}`;
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', arrayBuffer(bytes));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function makeVehicleGlb(): Promise<{ bytes: Uint8Array; assetId: string; components: Studio3DComponentDefinition[]; profile: Studio3DMechanicalProfile; prep: Studio3DMechanicalPreparation }> {
  const scene = new Group();
  const bodyMaterial = new MeshStandardMaterial({ name: 'Body red PBR', color: 0x9c2415, metalness: 0.42, roughness: 0.37 });
  const wheelMaterial = new MeshStandardMaterial({ name: 'Rubber PBR', color: 0x30373b, metalness: 0.05, roughness: 0.88 });
  const body = new Mesh(new BoxGeometry(3.4, 0.7, 0.85), bodyMaterial);
  body.name = 'body.main';
  body.position.set(0, 1.05, 0);
  scene.add(body);
  const wheelData = [
    ['wheel.front_left', 1.1, 0.52, 0.8, 'mount.front.left'],
    ['wheel.front_right', 1.1, 0.52, -0.8, 'mount.front.right'],
    ['wheel.rear_left', -1.1, 0.52, 0.8, 'mount.rear.left'],
    ['wheel.rear_right', -1.1, 0.52, -0.8, 'mount.rear.right'],
  ] as const;
  for (const [name, x, y, z] of wheelData) {
    const wheel = new Mesh(new CylinderGeometry(0.38, 0.38, 0.32, 16), wheelMaterial);
    wheel.name = name;
    wheel.rotation.set(Math.PI / 2, 0, 0);
    wheel.position.set(x, y, z);
    scene.add(wheel);
  }
  const source = await new GLTFExporter().parseAsync(scene, { binary: true });
  if (!(source instanceof ArrayBuffer)) throw new Error('GLTFExporter test fixture did not return GLB bytes.');
  const bytes = new Uint8Array(source);
  const assetId = await sha256(bytes);
  const loaded = await new GLTFLoader().parseAsync(arrayBuffer(bytes), '');
  const inventory = inspectStudio3DGeometryNodes(loaded.scene, assetId);
  const byName = new Map(inventory.bindings.filter((node) => node.assignable && node.center).map((node) => [node.name, node]));
  const bodyNode = byName.get('bodymain');
  if (!bodyNode?.center) throw new Error('PBR body fixture node was not parsed.');
  const components: Studio3DComponentDefinition[] = [createStudio3DComponentDefinition({
    id: 'body.main', name: 'Carroceria', componentType: 'body', geometryNodeId: bodyNode.id,
    parentComponentId: null, nodeCenter: bodyNode.center, currentComponents: [],
  })];
  for (const [name, _x, _y, _z, mountId] of wheelData) {
    const node = byName.get(name.replaceAll('.', ''));
    if (!node?.center) throw new Error(`PBR wheel fixture node ${name} was not parsed.`);
    components.push({
      ...createStudio3DComponentDefinition({
        id: name, name, componentType: 'wheel', geometryNodeId: node.id,
        parentComponentId: 'body.main', nodeCenter: node.center, currentComponents: components,
      }),
      materialIds: ['mat.rubber'],
      motionType: 'rotation', movementAxis: [0, 0, 1],
    });
    void mountId;
  }
  const geometries = inventory.bindings.filter((node) => node.assignable && node.bounds);
  const modelBounds = geometries.reduce((box, node) => box.union(new Box3(new Vector3(...node.bounds!.min), new Vector3(...node.bounds!.max))), new Box3().makeEmpty());
  const profile: Studio3DMechanicalProfile = {
    schemaVersion: 1, profileId: 'roundtrip.vehicle', name: 'Round-trip PBR profile', version: '1.0',
    coordinateSystem: { frame: 'glb_model_local', units: 'm', upAxis: 'Y', forwardAxis: 'X' },
    vehicleBounds: { min: [modelBounds.min.x, modelBounds.min.y, modelBounds.min.z], max: [modelBounds.max.x, modelBounds.max.y, modelBounds.max.z], tolerance: [0.01, 0.01, 0.01] },
    requiredClearance: 0.02,
    wheelMounts: wheelData.map(([id, x, y, z, mountId]) => ({
      id: mountId, name: id, wheelCenter: [x, y, z], axleAxis: [0, 0, 1], suspensionAxis: [0, -1, 0],
      compressionTravel: 0.15, extensionTravel: 0.25, centerTolerance: 0.005, pivotTolerance: 0.005, axisToleranceDegrees: 2,
    })),
  };
  const prep: Studio3DMechanicalPreparation = {
    profileId: profile.profileId, profileName: profile.name, profileVersion: profile.version, profileSha256: 'f'.repeat(64),
    wheelMountAssignments: Object.fromEntries(wheelData.map(([id, _x, _y, _z, mountId]) => [id, mountId])), savedAt: Date.now(),
  };
  return { bytes, assetId, components, profile, prep };
}

function patchGlbJson(bytes: Uint8Array, update: (json: Record<string, unknown>) => void): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const jsonLength = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)).trimEnd()) as Record<string, unknown>;
  update(json);
  const encoded = new TextEncoder().encode(JSON.stringify(json));
  const paddedLength = encoded.length + ((4 - encoded.length % 4) % 4);
  const binaryOffset = 20 + jsonLength;
  const binaryLength = view.getUint32(binaryOffset, true);
  const total = 12 + 8 + paddedLength + 8 + binaryLength;
  const result = new Uint8Array(total);
  const outputView = new DataView(result.buffer);
  outputView.setUint32(0, 0x46546c67, true);
  outputView.setUint32(4, 2, true);
  outputView.setUint32(8, total, true);
  outputView.setUint32(12, paddedLength, true);
  outputView.setUint32(16, 0x4e4f534a, true);
  result.set(encoded, 20);
  result.fill(0x20, 20 + encoded.length, 20 + paddedLength);
  const binStart = 20 + jsonLength;
  const outputBinStart = 20 + paddedLength;
  result.set(bytes.subarray(binStart, binStart + 8 + binaryLength), outputBinStart);
  return result;
}

describe('round-trip GLB P2', () => {
  it('preserva hierarquia, identidade, geometria, PBR e compatibilidade P1; novo SHA difere da origem', async () => {
    const source = await makeVehicleGlb();
    const originalBytes = source.bytes.slice();
    const result = await exportStudio3DGlbRoundTrip({
      dataUrl: dataUrl(source.bytes), sourceAssetId: source.assetId,
      components: source.components, mechanicalPreparation: source.prep,
    });

    expect(result.status).toBe('preserved');
    expect(result.outputBytes).toBeInstanceOf(ArrayBuffer);
    expect(result.outputAssetId).toMatch(/^[a-f0-9]{64}$/);
    expect(result.outputAssetId).not.toBe(source.assetId);
    expect(result.components).toEqual(source.components);
    expect(result.mechanicalPreparation).toEqual(source.prep);
    expect(result.sourceMeshCount).toBe(5);
    expect(result.outputMeshCount).toBe(5);
    expect(result.sourceMaterialSignatures).toBe(5);
    expect(result.outputMaterialSignatures).toBe(5);
    expect(result.checks.some(({ code }) => code === 'roundtrip-verified')).toBe(true);
    expect([...source.bytes]).toEqual([...originalBytes]);

    const p1 = analyzeStudio3DMechanicalFit(source.profile, result.components, result.sceneNodes,
      source.prep.wheelMountAssignments, result.outputAssetId!);
    expect(p1.status).toBe('compatible');

    const gltf = await new GLTFLoader().parseAsync(result.outputBytes!, '');
    const embedded = restoreStudio3DGlbRoundTripScene(gltf.scene);
    expect(embedded?.components).toEqual(source.components);
    expect(embedded?.mechanicalPreparation).toEqual(source.prep);
  });

  it('detecta extensão opcional perdida e bloqueia gravação silenciosa do resultado', async () => {
    const source = await makeVehicleGlb();
    const bytes = patchGlbJson(source.bytes, (json) => {
      json.extensionsUsed = ['EXT_fixture_unhandled'];
      json.extensions = { EXT_fixture_unhandled: { marker: 'preserve-or-report-loss' } };
    });
    const assetId = await sha256(bytes);
    const result = await exportStudio3DGlbRoundTrip({
      dataUrl: dataUrl(bytes), sourceAssetId: assetId,
      components: source.components, mechanicalPreparation: source.prep,
    });
    expect(result.status).toBe('warnings');
    expect(result.checks.some(({ code }) => code === 'optional-extensions-lost' || code === 'root-extensions-changed')).toBe(true);
    expect(result.outputBytes).toBeInstanceOf(ArrayBuffer);
  });

  it('permite exportar novamente uma versão P2 sem dupla aplicação de transforms', async () => {
    const source = await makeVehicleGlb();
    const first = await exportStudio3DGlbRoundTrip({
      dataUrl: dataUrl(source.bytes), sourceAssetId: source.assetId, components: source.components, mechanicalPreparation: source.prep,
    });
    if (!first.outputBytes || !first.outputAssetId) throw new Error('Primeiro round-trip fixture não produziu bytes.');
    const second = await exportStudio3DGlbRoundTrip({
      dataUrl: dataUrl(new Uint8Array(first.outputBytes)), sourceAssetId: first.outputAssetId,
      components: first.components, mechanicalPreparation: first.mechanicalPreparation ?? undefined,
    });
    expect(second.status).toBe('preserved');
    expect(second.outputAssetId).not.toBe(first.outputAssetId);
    expect(second.components).toEqual(first.components);
    const p1 = analyzeStudio3DMechanicalFit(source.profile, second.components, second.sceneNodes,
      source.prep.wheelMountAssignments, second.outputAssetId!);
    expect(p1.status).toBe('compatible');
  });

  it('bloqueia recursos externos referenciados pelo GLB sem acessá-los', async () => {
    const source = await makeVehicleGlb();
    const bytes = patchGlbJson(source.bytes, (json) => {
      json.images = [{ uri: 'https://example.invalid/untrusted.png' }];
    });
    const assetId = await sha256(bytes);
    const result = await exportStudio3DGlbRoundTrip({
      dataUrl: dataUrl(bytes), sourceAssetId: assetId, components: source.components,
    });
    expect(result.status).toBe('blocked');
    expect(result.outputBytes).toBeNull();
    expect(result.checks.some(({ message }) => /recurso externo/.test(message))).toBe(true);
  });

  it('rejeita metadados P2 forjados em GLB reimportado', async () => {
    const source = await makeVehicleGlb();
    const result = await exportStudio3DGlbRoundTrip({
      dataUrl: dataUrl(source.bytes), sourceAssetId: source.assetId, components: source.components,
    });
    expect(result.status).toBe('preserved');
    const gltf = await new GLTFLoader().parseAsync(result.outputBytes!, '');
    const metadataValues: Array<{ components: Studio3DComponentDefinition[] }> = [];
    gltf.scene.traverse((node) => {
      const value = node.userData[STUDIO3D_GLTF_ROUNDTRIP_METADATA_KEY] as { components: Studio3DComponentDefinition[] } | undefined;
      if (value) metadataValues.push(value);
    });
    const metadata = metadataValues[0];
    if (!metadata) throw new Error('Metadados P2 não foram exportados nos extras do GLB.');
    metadata.components[0]!.geometryNodeIds = ['node:root/999'];
    expect(() => restoreStudio3DGlbRoundTripScene(gltf.scene)).toThrow(/metadados Normandy de round-trip inválidos/);
  });
});
