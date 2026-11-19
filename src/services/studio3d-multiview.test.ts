import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectAsset, Studio3DLibraryItem } from '../types';

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

import { prepareStudio3DMultiviewOperation } from './studio3d-asset-contracts';

const ids = ['a'.repeat(64), 'c'.repeat(64), 'd'.repeat(64)];
const inputItem: Studio3DLibraryItem = {
  id: 'riffshot-car', name: 'Riffshot', type: 'vehicle', purpose: 'animation', status: 'ready_to_generate',
  referenceAssetIds: ids, primaryReferenceAssetId: ids[0],
  referenceMetadata: Object.fromEntries(ids.map((assetId, index) => [assetId, {
    perspective: (['front', 'rear', 'left_side'] as const)[index]!, purpose: index === 1 ? 'appearance' : 'geometry_and_appearance',
    priority: 100 - index, selectedForProcessing: true, validationState: 'valid',
    ...(index === 0 ? { camera: { focalLengthMm: 50, cameraPosition: [0, -4, 1] as [number, number, number] } } : {}),
  }])),
  modelFiles: [], projectAssociation: 'C:\\RiffshotRacing', createdAt: 1, updatedAt: 1,
};
const assets: ProjectAsset[] = ids.map((assetId) => ({
  assetId, profileId: 'personal', projectId: 'b'.repeat(64), filename: `${assetId.slice(0, 8)}.png`,
  mime: 'image/png', size: 4, sha256: assetId, addedAt: 1, available: true, fileAvailable: true,
  referenceCount: 1, exports: [],
}));

beforeEach(() => invokeMock.mockReset());

describe('Studio3D multiview backend contract', () => {
  it('forwards all selected references to native orchestration and records the engine single-image limit', async () => {
    invokeMock.mockResolvedValue({
      operationId: '12345678-1234-abcd-1234-1234567890ab',
      receivedReferenceAssetIds: ids,
      acceptedReferenceAssetIds: ids,
      engineInputReferenceAssetIds: [ids[0]],
      capabilities: {
        backend: 'modelado_triposr', mode: 'new_model', inputMode: 'single_image',
        supportsMultipleImages: false, maximumInputImages: 1, supportsCameraMetadata: false,
        preservesExistingGeometry: false, separatesComponents: false, supportsPbrTextureOutput: false,
        gpuBackend: 'DirectML', gpuTarget: 'Modelado runtime', evidence: 'code_contract',
        note: 'CLI consumes one image path.',
      },
    });

    const result = await prepareStudio3DMultiviewOperation({
      item: inputItem, assets, operationId: '12345678-1234-abcd-1234-1234567890ab',
      backend: 'modelado_triposr', mode: 'new_model',
    });

    expect(invokeMock).toHaveBeenCalledTimes(1);
    const [command, args] = invokeMock.mock.calls[0] as [string, { request: { references: Array<{ assetId: string; perspective: string; purpose: string; camera?: { focalLengthMm: number; cameraPosition: [number, number, number] } }> } }];
    expect(command).toBe('studio3d_multiview_preflight');
    expect(args.request.references).toHaveLength(3);
    expect(args.request.references.map((reference) => reference.assetId)).toEqual(ids);
    expect(args.request.references[1]).toMatchObject({ perspective: 'rear', purpose: 'appearance' });
    expect(args.request.references[0]?.camera).toMatchObject({ focalLengthMm: 50, cameraPosition: [0, -4, 1] });
    expect(result.preflight.capabilities.supportsMultipleImages).toBe(false);
    expect(result.preflight.engineInputReferenceAssetIds).toEqual([ids[0]]);
  });

  it('rejects a backend response that claims or reports a different consumed input set', async () => {
    invokeMock.mockResolvedValue({
      operationId: '12345678-1234-abcd-1234-1234567890ab',
      receivedReferenceAssetIds: ids,
      acceptedReferenceAssetIds: ids,
      engineInputReferenceAssetIds: ids,
      capabilities: {
        backend: 'modelado_triposr', mode: 'new_model', inputMode: 'single_image',
        supportsMultipleImages: false, maximumInputImages: 1, supportsCameraMetadata: false,
        preservesExistingGeometry: false, separatesComponents: false, supportsPbrTextureOutput: false,
        gpuBackend: 'DirectML', gpuTarget: 'runtime', evidence: 'code_contract', note: 'single image',
      },
    });
    await expect(prepareStudio3DMultiviewOperation({
      item: inputItem, assets, operationId: '12345678-1234-abcd-1234-1234567890ab',
      backend: 'modelado_triposr', mode: 'new_model',
    })).rejects.toThrow('preflight diverge');
  });
});
