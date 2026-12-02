import { describe, expect, it } from 'vitest';
import type { ProjectAsset, Studio3DLibraryItem } from '../types';
import { STUDIO3D_VEHICLE_COMPONENT_ID_GUIDANCE, validateStudio3DComponentDefinitions, validateStudio3DReferenceSet } from './studio3d-asset-contracts';

function asset(assetId: string, overrides: Partial<ProjectAsset> = {}): ProjectAsset {
  return {
    assetId, profileId: 'personal', projectId: 'b'.repeat(64), filename: `${assetId.slice(0, 6)}.png`,
    mime: 'image/png', size: 4, sha256: assetId, addedAt: 1, available: true, fileAvailable: true,
    referenceCount: 1, exports: [], ...overrides,
  };
}

function item(referenceAssetIds: string[]): Studio3DLibraryItem {
  return {
    id: 'car-item', name: 'Carro', type: 'vehicle', purpose: 'animation', status: 'ready_to_generate',
    referenceAssetIds, primaryReferenceAssetId: referenceAssetIds[0],
    referenceViews: Object.fromEntries(referenceAssetIds.map((id, index) => [id, (['front', 'rear', 'left_side', 'right_side', 'top'] as const)[index] ?? 'component_detail'])),
    referenceMetadata: Object.fromEntries(referenceAssetIds.map((id, index) => [id, {
      perspective: (['front', 'rear', 'left_side', 'right_side', 'top'] as const)[index] ?? 'component_detail',
      purpose: 'geometry_and_appearance', priority: 100 - index, selectedForProcessing: true, validationState: 'unvalidated',
    }])),
    modelFiles: [], projectAssociation: 'C:\\Riffshot', createdAt: 1, updatedAt: 1,
  };
}

describe('Studio 3D reference and animation contracts', () => {
  it('accepts incomplete view sets, reports missing perspectives and selects valid linked assets', () => {
    const ids = ['a'.repeat(64), 'c'.repeat(64)];
    const result = validateStudio3DReferenceSet(item(ids), ids.map((id) => asset(id)));

    expect(result.valid).toBe(true);
    expect(result.selectedAssetIds).toEqual(ids);
    expect(result.missingPerspectives).toContain('Superior');
    expect(result.warnings.some((warning) => warning.includes('continua permitido'))).toBe(true);
  });

  it('rejects an unavailable, non-image, or cross-scope reference and requires the main image to be selected', () => {
    const ids = ['a'.repeat(64), 'c'.repeat(64)];
    const current = item(ids);
    const result = validateStudio3DReferenceSet(current, [asset(ids[0]!), asset(ids[1]!, { projectId: 'd'.repeat(64) })]);

    expect(result.valid).toBe(false);
    expect(result.errors.join(' ')).toContain('escopos de Assets diferentes');
  });

  it('detects duplicated library references rather than silently dropping them', () => {
    const id = 'a'.repeat(64);
    const current = item([id, id]);
    const result = validateStudio3DReferenceSet(current, [asset(id)]);
    expect(result.valid).toBe(false);
    expect(result.referenceStates[id]).toBe('duplicate');
    expect(result.errors[0]).toContain('duplicada');
  });

  it('validates future independent components, pivots, axes and acyclic hierarchy without creating model data', () => {
    const definitions = [
      { id: 'body', name: 'Carroceria', componentType: 'body', parentComponentId: null, geometryNodeIds: [], materialIds: [], coordinateSpace: 'parent_local', geometryOrigin: [0, 0, 0], geometryOriginSpace: 'model_local', position: [0, 0, 0], orientationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1], pivotSpace: 'component_local', pivot: [0, 0, 0], motionType: 'fixed', movementAxisSpace: 'component_local', movementAxis: null },
      { id: 'wheel-fl', name: 'Roda dianteira esquerda', componentType: 'wheel', parentComponentId: 'body', geometryNodeIds: ['wheel-fl-node'], materialIds: ['tire', 'rim'], coordinateSpace: 'parent_local', geometryOrigin: [1, 0, 0], geometryOriginSpace: 'model_local', position: [1, 0, 0], orientationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1], pivotSpace: 'component_local', pivot: [0, 0, 0], motionType: 'rotation', movementAxisSpace: 'component_local', movementAxis: [0, 1, 0] },
    ];
    expect(validateStudio3DComponentDefinitions(definitions)).toBe(true);
    expect(validateStudio3DComponentDefinitions([
      { ...definitions[0]!, parentComponentId: 'wheel-fl' },
      definitions[1]!,
    ])).toBe(false);
    expect(STUDIO3D_VEHICLE_COMPONENT_ID_GUIDANCE.map(({ id }) => id)).toContain('wheel.front_left');
  });

  it('supports universal creature/robot/object components and optional future skeletal joint metadata', () => {
    const definitions = [
      { id: 'creature.torso', name: 'Torso', componentType: 'anatomical', parentComponentId: null, geometryNodeIds: [], materialIds: [], coordinateSpace: 'parent_local', geometryOrigin: [0, 0, 0], geometryOriginSpace: 'model_local', position: [0, 0, 0], orientationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1], pivotSpace: 'component_local', pivot: [0, 0, 0], motionType: 'fixed', movementAxisSpace: 'component_local', movementAxis: null },
      { id: 'robot.arm.left', name: 'Left arm', componentType: 'robotic', parentComponentId: 'creature.torso', geometryNodeIds: ['arm-left-mesh'], materialIds: [], coordinateSpace: 'parent_local', geometryOrigin: [0.2, 0.4, 0], geometryOriginSpace: 'model_local', position: [0.2, 0.4, 0], orientationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1], pivotSpace: 'component_local', pivot: [0, 0, 0], motionType: 'rotation', movementAxisSpace: 'component_local', movementAxis: [1, 0, 0], rigging: {
        skeletonId: 'skeleton.alpha', boneName: 'arm_left', parentBoneId: 'spine_upper', jointType: 'hinge',
        degreesOfFreedom: 1, motionLimits: { minimum: -1.2, maximum: 1.2, unit: 'radians' }, weightGroupNames: ['arm_left_upper'],
      } },
      { id: 'structure.static', name: 'Static structure', componentType: 'structural', parentComponentId: null, geometryNodeIds: ['mesh-structure'], materialIds: ['mat-stone'], coordinateSpace: 'parent_local', geometryOrigin: [0, 0, 0], geometryOriginSpace: 'model_local', position: [0, 0, 0], orientationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1], pivotSpace: 'component_local', pivot: [0, 0, 0], motionType: 'fixed', movementAxisSpace: 'component_local', movementAxis: null },
    ];
    expect(validateStudio3DComponentDefinitions(definitions)).toBe(true);
    expect(validateStudio3DComponentDefinitions([
      ...definitions,
      { ...definitions[1]!, id: 'robot.arm.right', rigging: { ...definitions[1]!.rigging!, weightGroupNames: ['duplicate', 'duplicate'] } },
    ])).toBe(false);
  });
});
