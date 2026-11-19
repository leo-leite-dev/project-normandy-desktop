import { BufferGeometry, Float32BufferAttribute, Mesh, Uint32BufferAttribute, MeshBasicMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import { PAINT_FACE_PROTECTION_FLAG, PAINT_FACE_STATE, type Studio3DPaintPlanFaceBinding } from './studio3d-paint-plan-binding';
import { compressFaceIdRanges, MULTIVIEW_ENGINE_STATE, proposeConnectedEngineFaces, type Studio3DTopologyFaceEvidence } from './studio3d-face-topology';

const sourceSha256 = 'a'.repeat(64);

function fourFaceStrip(): Mesh {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute([
    0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 2, 0, 0, 2, 1, 0,
  ], 3));
  geometry.setIndex(new Uint32BufferAttribute([0, 1, 2, 1, 3, 2, 1, 4, 3, 4, 5, 3], 1));
  return new Mesh(geometry, new MeshBasicMaterial());
}

function baseBinding(faceStates: Uint8Array, protectionFlags = new Uint8Array(faceStates.length)): Studio3DPaintPlanFaceBinding {
  return {
    schemaVersion: 'normandy.paint-face-binding.v1', planSchemaVersion: 'normandy.paint-plan.v1',
    planSourcePrompt: 'motor', componentId: 'motor', requestedDescription: 'motor', targetRegionState: 'UNCERTAIN',
    semanticLocation: 'ENGINE_EXPOSED', target: {
      libraryItemId: 'fixture', itemName: 'fixture', version: 1, assetId: sourceSha256, sha256: sourceSha256,
      meshFaceCounts: [faceStates.length],
    },
    detectorCsvSha256: 'b'.repeat(64), faceCount: faceStates.length, faceStatesByMesh: [faceStates],
    faceIdRangesByMesh: [], protectionFlagsByMesh: [protectionFlags],
    counts: { candidate: faceStates.filter((state) => state === PAINT_FACE_STATE.candidate).length, protected: 0, unknown: 0 },
    headlightProtection: {
      semanticLocation: 'headlights', candidateFaceIds: [], candidateFaces: [], detectorReasons: [],
      semanticLocationConfirmed: false, requiresHumanConfirmation: true, explicitlyPreservedInPlan: true,
    },
    requiresHumanConfirmation: true, paintAuthorization: 'not_authorized', previewOnly: true,
  };
}

function topologyEvidence(faceCount: number): Studio3DTopologyFaceEvidence {
  return {
    sourceAssetSha256: sourceSha256,
    meshFaceCounts: [faceCount],
    engineSupportByMesh: [new Float32Array([0.95, 0.9, 0.9, 0])],
    visiblePixelsByMesh: [new Uint32Array([10, 10, 10, 0])],
    ambiguousByMesh: [new Uint8Array(faceCount)],
    multiviewStateByMesh: [new Uint8Array(faceCount)],
    multiviewStrongViewsByMesh: [new Uint8Array(faceCount)],
  };
}

describe('proposta topológica de faces de motor', () => {
  it('comprime IDs de faces em intervalos determinísticos para inspeção de regiões', () => {
    expect(compressFaceIdRanges([8, 1, 2, 3, 10, 12, 12, -1])).toEqual([
      { start: 1, endExclusive: 4 }, { start: 8, endExclusive: 9 }, { start: 10, endExclusive: 11 }, { start: 12, endExclusive: 13 },
    ]);
  });

  it('expande somente por aresta conectada, suporte do detector e continuidade normal, deixando a base intacta', () => {
    const mesh = fourFaceStrip();
    const states = new Uint8Array([PAINT_FACE_STATE.candidate, PAINT_FACE_STATE.candidate, PAINT_FACE_STATE.unknown, PAINT_FACE_STATE.unknown]);
    const originalStates = states.slice();
    const proposal = proposeConnectedEngineFaces([mesh], baseBinding(states), topologyEvidence(4));

    expect(proposal.baselineCandidateFaceIdsByMesh[0]).toEqual([0, 1]);
    expect(proposal.topologyAddedFaceIdsByMesh[0]).toEqual([2]);
    expect(proposal.uncertainFaceIdsByMesh[0]).toEqual([3]);
    expect(proposal.normalBoundaryThresholdDegrees).not.toBeNull();
    expect(proposal.requiresHumanConfirmation).toBe(true);
    expect(proposal.changesBaseFaceStates).toBe(false);
    expect(states).toEqual(originalStates);
  });

  it('trata a fronteira de uma face protegida como incerta e não a atravessa', () => {
    const mesh = fourFaceStrip();
    const states = new Uint8Array([PAINT_FACE_STATE.candidate, PAINT_FACE_STATE.candidate, PAINT_FACE_STATE.unknown, PAINT_FACE_STATE.protected]);
    const flags = new Uint8Array([0, 0, 0, PAINT_FACE_PROTECTION_FLAG.protectedCandidate]);
    const proposal = proposeConnectedEngineFaces([mesh], baseBinding(states, flags), topologyEvidence(4));

    expect(proposal.topologyAddedFaceIdsByMesh[0]).toEqual([]);
    expect(proposal.uncertainFaceIdsByMesh[0]).toEqual([2]);
    expect(proposal.changesBaseFaceStates).toBe(false);
  });

  it('não atravessa uma fronteira de material, mesmo com faces contíguas e suporte de votos', () => {
    const mesh = fourFaceStrip();
    mesh.geometry.clearGroups();
    mesh.geometry.addGroup(0, 6, 0);
    mesh.geometry.addGroup(6, 6, 1);
    mesh.material = [new MeshBasicMaterial(), new MeshBasicMaterial()];
    const states = new Uint8Array([PAINT_FACE_STATE.candidate, PAINT_FACE_STATE.candidate, PAINT_FACE_STATE.unknown, PAINT_FACE_STATE.unknown]);
    const proposal = proposeConnectedEngineFaces([mesh], baseBinding(states), topologyEvidence(4));

    expect(proposal.graph.materialBoundaries).toBeGreaterThan(0);
    expect(proposal.topologyAddedFaceIdsByMesh[0]).toEqual([]);
    expect(proposal.uncertainFaceIdsByMesh[0]).toContain(2);
  });

  it('usa RECOVERED_ENGINE multivista como semente proposta, sem promovê-la à classificação-base', () => {
    const mesh = fourFaceStrip();
    const states = new Uint8Array([PAINT_FACE_STATE.candidate, PAINT_FACE_STATE.unknown, PAINT_FACE_STATE.unknown, PAINT_FACE_STATE.unknown]);
    const evidence = topologyEvidence(4);
    evidence.multiviewStateByMesh[0]![1] = MULTIVIEW_ENGINE_STATE.recovered;
    evidence.multiviewStrongViewsByMesh[0]![1] = 2;
    const proposal = proposeConnectedEngineFaces([mesh], baseBinding(states), evidence);

    expect(proposal.multiviewRecoveredFaceIdsByMesh[0]).toEqual([1]);
    expect(proposal.baselineCandidateFaceIdsByMesh[0]).toEqual([0]);
    expect(states[1]).toBe(PAINT_FACE_STATE.unknown);
    expect(proposal.changesBaseFaceStates).toBe(false);
  });
});
