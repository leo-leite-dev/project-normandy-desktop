import { invoke } from '@tauri-apps/api/core';
import type { ProjectAsset, Studio3DCameraMetadata, Studio3DLibraryItem } from '../types';
import { studio3dReferenceMetadata } from './studio3d-asset-contracts';
import { linkStudio3DModelFile } from './studio3d-library';

export interface Studio3DVisualHullMaskReport {
  assetId: string;
  width: number;
  height: number;
  source: 'png_alpha_mask' | 'border_color_threshold';
  foregroundFraction: number;
  connectedForegroundComponents: number;
  discardedForegroundFraction: number;
  touchesImageEdge: boolean;
  thresholdRgbDelta: number | null;
  warning: string | null;
}

export interface Studio3DVisualHullCameraReport {
  assetId: string;
  projection: 'orthographic' | 'perspective';
  calibration: 'estimated_canonical' | 'user_supplied';
  position: [number, number, number];
  orientationQuaternion: [number, number, number, number];
  principalPoint: [number, number];
  scaleOrFocalLength: number;
  confidence: number;
}

export interface Studio3DVisualHullReport {
  schema: 'normandy.studio3d.visual-hull-report.v1';
  backend: 'visual_hull_cpu_experimental';
  trainingAssetIds: string[];
  heldOutAssetId: string;
  heldOutSilhouetteIou: number;
  evaluationRasterSize: [number, number];
  worldExtentsXyz: [number, number, number];
  dimensionCalibrationSource: string;
  dimensionViewsUsed: number;
  trainingSilhouetteIouByAsset: [string, number][];
  occupiedVoxels: number;
  resolutionXyz: [number, number, number];
  connectedComponents: number;
  vertices: number;
  triangles: number;
  boundaryEdges: number;
  nonManifoldEdges: number;
  elapsedMs: number;
  estimatedCameras: number;
  maskReports: Studio3DVisualHullMaskReport[];
  cameraReports: Studio3DVisualHullCameraReport[];
  baselinePhase2A: { trainingIouByView: unknown; warning: string };
  limitations: string[];
}

export interface Studio3DVisualHullSilhouetteComparison {
  assetId: string;
  independentHoldout: boolean;
  silhouetteIou: number;
  referencePngDataUrl: string;
  reconstructionPngDataUrl: string;
}

export interface Studio3DVisualHullResult {
  operationId: string;
  asset: ProjectAsset;
  report: Studio3DVisualHullReport;
  silhouetteComparisons: Studio3DVisualHullSilhouetteComparison[];
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isAsset(value: unknown): value is ProjectAsset {
  return record(value) && typeof value.assetId === 'string' && /^[a-f0-9]{64}$/i.test(value.assetId)
    && value.sha256 === value.assetId && value.profileId === 'personal' && value.mime === 'model/gltf-binary'
    && typeof value.filename === 'string' && typeof value.projectId === 'string' && value.fileAvailable === true;
}

function isReport(value: unknown, expectedTrainIds: readonly string[], expectedHoldoutId: string): value is Studio3DVisualHullReport {
  if (!record(value) || value.schema !== 'normandy.studio3d.visual-hull-report.v1'
    || value.backend !== 'visual_hull_cpu_experimental' || value.heldOutAssetId !== expectedHoldoutId
    || !Array.isArray(value.trainingAssetIds) || JSON.stringify(value.trainingAssetIds) !== JSON.stringify(expectedTrainIds)
    || typeof value.heldOutSilhouetteIou !== 'number' || !Number.isFinite(value.heldOutSilhouetteIou)
    || value.heldOutSilhouetteIou < 0 || value.heldOutSilhouetteIou > 1
    || !Array.isArray(value.evaluationRasterSize) || value.evaluationRasterSize.length !== 2
    || !value.evaluationRasterSize.every((dimension) => Number.isSafeInteger(dimension) && dimension >= 16 && dimension <= 4096)
    || !Array.isArray(value.worldExtentsXyz) || value.worldExtentsXyz.length !== 3
    || !value.worldExtentsXyz.every((extent) => typeof extent === 'number' && Number.isFinite(extent) && extent > 0)
    || typeof value.dimensionCalibrationSource !== 'string' || !Number.isSafeInteger(value.dimensionViewsUsed)
    || !Array.isArray(value.trainingSilhouetteIouByAsset) || value.trainingSilhouetteIouByAsset.length !== expectedTrainIds.length
    || !value.trainingSilhouetteIouByAsset.every((entry, index) => Array.isArray(entry) && entry[0] === expectedTrainIds[index]
      && typeof entry[1] === 'number' && Number.isFinite(entry[1]) && entry[1] >= 0 && entry[1] <= 1)
    || !Number.isSafeInteger(value.occupiedVoxels) || (value.occupiedVoxels as number) <= 0
    || !Array.isArray(value.resolutionXyz) || value.resolutionXyz.length !== 3
    || !Number.isSafeInteger(value.connectedComponents) || (value.connectedComponents as number) < 1
    || !Number.isSafeInteger(value.vertices) || (value.vertices as number) < 3
    || !Number.isSafeInteger(value.triangles) || (value.triangles as number) < 1
    || !Number.isSafeInteger(value.boundaryEdges) || (value.boundaryEdges as number) < 0
    || !Number.isSafeInteger(value.nonManifoldEdges) || (value.nonManifoldEdges as number) < 0
    || !Number.isSafeInteger(value.elapsedMs) || (value.elapsedMs as number) < 0
    || !Number.isSafeInteger(value.estimatedCameras) || !Array.isArray(value.maskReports)
    || !value.maskReports.every((mask) => record(mask) && Number.isSafeInteger(mask.connectedForegroundComponents)
      && typeof mask.discardedForegroundFraction === 'number' && Number.isFinite(mask.discardedForegroundFraction)
      && mask.discardedForegroundFraction >= 0 && mask.discardedForegroundFraction <= 1)
    || value.maskReports.length !== expectedTrainIds.length + 1 || !Array.isArray(value.cameraReports)
    || value.cameraReports.length !== expectedTrainIds.length + 1) return false;
  return true;
}

export async function runStudio3DVisualHull(input: {
  item: Studio3DLibraryItem;
  assets: readonly ProjectAsset[];
  evaluationAssetId: string;
  resolution?: 32 | 48 | 64 | 96 | 128;
}): Promise<Studio3DVisualHullResult> {
  const { item, assets, evaluationAssetId } = input;
  const evaluationAsset = assets.find((asset) => asset.assetId === evaluationAssetId);
  const selected = item.referenceAssetIds
    .filter((assetId) => assetId !== evaluationAssetId)
    .filter((assetId) => studio3dReferenceMetadata(item, assetId).selectedForProcessing);
  if (selected.length < 3) throw new Error('O Visual Hull exige ao menos três vistas de treino; a vista de avaliação fica de fora da construção.');
  const trainingAssets = selected.map((assetId) => assets.find((asset) => asset.assetId === assetId));
  if (!evaluationAsset || !trainingAssets.every((asset): asset is ProjectAsset => Boolean(asset))) {
    throw new Error('Uma vista de treino ou de avaliação não está disponível nos Assets pessoais.');
  }
  const allAssets = [...trainingAssets, evaluationAsset];
  if (allAssets.some((asset) => asset.profileId !== 'personal' || !asset.fileAvailable || asset.mime !== 'image/png'
    || asset.sha256.toLowerCase() !== asset.assetId.toLowerCase() || asset.size <= 0 || asset.size > 5 * 1024 * 1024)) {
    throw new Error('Visual Hull experimental exige PNGs pessoais íntegros de até 5 MiB. Converta as vistas e tente novamente.');
  }
  if (new Set(allAssets.map((asset) => asset.projectId)).size !== 1) throw new Error('As vistas de treino e avaliação precisam pertencer ao mesmo escopo de Assets.');
  const operationId = crypto.randomUUID();
  const references = trainingAssets.map((asset) => {
    const metadata = studio3dReferenceMetadata(item, asset.assetId);
    return { assetId: asset.assetId, perspective: metadata.perspective, ...(metadata.camera ? { camera: metadata.camera as Studio3DCameraMetadata } : {}) };
  });
  const evaluationPerspective = studio3dReferenceMetadata(item, evaluationAssetId).perspective;
  const expectedComparisonIds = [evaluationAssetId, ...selected];
  const raw: unknown = await invoke('studio3d_visual_hull_generate', { request: {
    operationId,
    itemId: item.id,
    references,
    evaluationAssetId,
    evaluationPerspective,
    evaluationCamera: studio3dReferenceMetadata(item, evaluationAssetId).camera ?? null,
    resolution: input.resolution ?? 64,
  } });
  if (!record(raw) || raw.operationId !== operationId || !isAsset(raw.asset)
    || !isReport(raw.report, selected, evaluationAssetId) || !Array.isArray(raw.silhouetteComparisons)
    || raw.silhouetteComparisons.length !== selected.length + 1
    || !raw.silhouetteComparisons.every((comparison, index) => record(comparison)
      && comparison.assetId === expectedComparisonIds[index]
      && comparison.independentHoldout === (index === 0) && typeof comparison.silhouetteIou === 'number'
      && Number.isFinite(comparison.silhouetteIou) && comparison.silhouetteIou >= 0 && comparison.silhouetteIou <= 1
      && typeof comparison.referencePngDataUrl === 'string' && comparison.referencePngDataUrl.startsWith('data:image/png;base64,')
      && comparison.referencePngDataUrl.length < 128_000 && typeof comparison.reconstructionPngDataUrl === 'string'
      && comparison.reconstructionPngDataUrl.startsWith('data:image/png;base64,') && comparison.reconstructionPngDataUrl.length < 128_000)) {
    throw new Error('O backend Visual Hull retornou resultado incompleto ou incompatível com as vistas selecionadas.');
  }
  const primaryReferenceAssetId = selected[0]!;
  linkStudio3DModelFile(item.id, raw.asset.assetId, 'generated', {
    primaryReferenceAssetId,
    primaryReferenceSource: 'original',
    primaryReferenceOriginalAssetId: primaryReferenceAssetId,
  });
  return raw as unknown as Studio3DVisualHullResult;
}
