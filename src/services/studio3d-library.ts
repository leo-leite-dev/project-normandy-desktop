import type {
  Studio3DComponentDefinition, Studio3DGeometryNodeBinding, Studio3DItemType, Studio3DLibraryItem, Studio3DModelFileLink, Studio3DModelQualityStatus,
  Studio3DModelReview, Studio3DPipelineStatus, Studio3DPurpose, Studio3DPreparedReferenceLink,
  Studio3DGeometryRefinementLink,
  Studio3DReferenceConcern, Studio3DReferenceMetadata, Studio3DReferencePurpose,
  Studio3DReferenceValidationState, Studio3DReferenceView, Studio3DVisualReview, Studio3DMechanicalPreparation,
  Studio3DMultiviewTrace, Studio3DMultiviewOperationState, Studio3DVisualHullSettings,
} from '../types';
import {
  validateStudio3DComponentBindings, validateStudio3DComponentDefinitions,
  validateStudio3DMechanicalPreparation,
} from './studio3d-asset-contracts';

export const STUDIO_3D_LIBRARY_CHANGED_EVENT = 'normandy:studio-3d-library-changed';
export const STUDIO_3D_ITEM_SELECT_EVENT = 'normandy:studio-3d-item-select';
const STORAGE_KEY = 'normandy:studio-3d-library:v1';
const MAX_STUDIO_ITEMS = 500;
const MAX_ASSETS_PER_ITEM = 100;

export interface NewStudio3DItem {
  name: string;
  type: Studio3DItemType;
  purpose: Studio3DPurpose;
}

export interface Studio3DItemDeletionPlan {
  item: Studio3DLibraryItem;
  exclusiveModelAssetIds: string[];
  preservedModelAssetIds: string[];
}

const itemTypes: readonly Studio3DItemType[] = ['character', 'creature', 'vehicle', 'object', 'environment', 'other'];
const purposes: readonly Studio3DPurpose[] = ['static', 'rigging', 'animation', 'concept'];
const statuses: readonly Studio3DPipelineStatus[] = ['awaiting_reference', 'ready_to_generate', 'generating', 'generated', 'failed', 'needs_review'];
const referenceViews: readonly Studio3DReferenceView[] = [
  'front', 'rear', 'left_side', 'right_side', 'top', 'bottom', 'front_left_diagonal', 'front_right_diagonal',
  'rear_left_diagonal', 'rear_right_diagonal', 'free_perspective', 'component_detail', 'side', 'three_quarter', 'other',
];
const referenceConcerns: readonly Studio3DReferenceConcern[] = ['complex_background', 'contains_text', 'promotional_art', 'highly_stylized', 'partial_or_complex_object'];
const referencePurposes: readonly Studio3DReferencePurpose[] = ['geometry', 'appearance', 'geometry_and_appearance', 'detail'];
const referenceValidationStates: readonly Studio3DReferenceValidationState[] = ['unvalidated', 'valid', 'invalid', 'duplicate', 'incomplete'];
const qualityStatuses: readonly Studio3DModelQualityStatus[] = [
  'failed', 'draft', 'improved', 'promising', 'approved_for_retopology', 'rejected_for_animation',
  'low_fidelity', 'needs_better_references', 'visually_validated', 'ready_for_future_rig',
];
const visualHullResolutions = [32, 48, 64, 96, 128] as const;
const visualReviews: readonly Studio3DVisualReview[] = ['not_reviewed', 'geometry_acceptable', 'geometry_deformed', 'insufficient_detail', 'not_ready_for_rig'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validAssetId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
}

function validPreparedReference(value: unknown, referenceAssetIds: readonly string[]): value is Studio3DPreparedReferenceLink {
  return isRecord(value) && validAssetId(value.assetId) && validAssetId(value.originalAssetId)
    && value.assetId !== value.originalAssetId && referenceAssetIds.includes(value.originalAssetId)
    && Number.isSafeInteger(value.preparedAt) && typeof value.sourceWidth === 'number' && Number.isSafeInteger(value.sourceWidth) && value.sourceWidth > 0 && value.sourceWidth <= 16_384
    && typeof value.sourceHeight === 'number' && Number.isSafeInteger(value.sourceHeight) && value.sourceHeight > 0 && value.sourceHeight <= 16_384
    && typeof value.backgroundRemoved === 'boolean' && typeof value.croppedAndCentered === 'boolean';
}

function validModelFileLink(
  value: unknown,
  referenceAssetIds: readonly string[],
  preparedReferences: readonly Studio3DPreparedReferenceLink[],
): value is Studio3DModelFileLink {
  if (!isRecord(value) || !validAssetId(value.assetId)
    || !(value.source === 'imported' || value.source === 'generated' || value.source === 'refined')) return false;
  const geometry = value.geometryRefinement;
  if (value.source === 'refined') {
    if (!isRecord(geometry) || typeof geometry.operationId !== 'string' || !/^[a-f0-9-]{36}$/i.test(geometry.operationId)
      || typeof geometry.sourceOperationId !== 'string' || !/^[a-f0-9-]{36}$/i.test(geometry.sourceOperationId)
      || !validAssetId(geometry.parentGlbSha256) || !validAssetId(geometry.refinedSha256)
      || geometry.refinedSha256 !== value.assetId || !Number.isSafeInteger(geometry.approvedAt)
      || geometry.approvalKind !== 'visual_for_future_texturing'
      || !Array.isArray(geometry.topologyWarnings) || geometry.topologyWarnings.length > 32
      || !geometry.topologyWarnings.every((warning) => typeof warning === 'string' && warning.length <= 500)) return false;
  } else if (geometry !== undefined) {
    return false;
  }
  if (value.primaryReferenceAssetId === undefined) {
    return value.primaryReferenceSource === undefined && value.primaryReferenceOriginalAssetId === undefined;
  }
  if (value.source !== 'generated' || !validAssetId(value.primaryReferenceAssetId)
    || !(value.primaryReferenceSource === 'original' || value.primaryReferenceSource === 'prepared')
    || !validAssetId(value.primaryReferenceOriginalAssetId) || !referenceAssetIds.includes(value.primaryReferenceOriginalAssetId)) return false;
  if (value.primaryReferenceSource === 'original') return value.primaryReferenceAssetId === value.primaryReferenceOriginalAssetId;
  return preparedReferences.some((prepared) => prepared.assetId === value.primaryReferenceAssetId
    && prepared.originalAssetId === value.primaryReferenceOriginalAssetId);
}

function validAssetMap<T extends string>(value: unknown, allowedAssets: readonly string[], allowedValues: readonly T[]): value is Record<string, T> {
  return isRecord(value) && Object.keys(value).length <= MAX_ASSETS_PER_ITEM
    && Object.entries(value).every(([assetId, entry]) => allowedAssets.includes(assetId) && allowedValues.includes(entry as T));
}

function validConcernMap(value: unknown, allowedAssets: readonly string[]): value is Record<string, Studio3DReferenceConcern[]> {
  return isRecord(value) && Object.keys(value).length <= MAX_ASSETS_PER_ITEM
    && Object.entries(value).every(([assetId, concerns]) => allowedAssets.includes(assetId)
      && Array.isArray(concerns) && concerns.length <= referenceConcerns.length
      && concerns.every((concern) => referenceConcerns.includes(concern as Studio3DReferenceConcern))
      && new Set(concerns).size === concerns.length);
}

function validCameraMetadata(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const scalar = (entry: unknown, minimum: number, maximum: number) => entry === undefined
    || (typeof entry === 'number' && Number.isFinite(entry) && entry >= minimum && entry <= maximum);
  const vector = (entry: unknown, length: number) => entry === undefined || (Array.isArray(entry) && entry.length === length
    && entry.every((coordinate) => typeof coordinate === 'number' && Number.isFinite(coordinate) && Math.abs(coordinate) <= 1_000_000));
  return scalar(value.focalLengthMm, 1, 2_000) && scalar(value.sensorWidthMm, 1, 200)
    && (value.projection === undefined || value.projection === 'orthographic' || value.projection === 'perspective')
    && scalar(value.orthographicScale, 0.01, 10_000) && vector(value.principalPoint, 2)
    && (!Array.isArray(value.principalPoint) || value.principalPoint.every((coordinate) => coordinate >= 0 && coordinate <= 1))
    && scalar(value.calibrationConfidence, 0, 1) && vector(value.cameraPosition, 3)
    && vector(value.cameraOrientationQuaternion, 4);
}

function validReferenceMetadataMap(value: unknown, allowedAssets: readonly string[]): value is Record<string, Studio3DReferenceMetadata> {
  return isRecord(value) && Object.keys(value).length <= MAX_ASSETS_PER_ITEM
    && Object.entries(value).every(([assetId, metadata]) => allowedAssets.includes(assetId) && isRecord(metadata)
      && referenceViews.includes(metadata.perspective as Studio3DReferenceView)
      && referencePurposes.includes(metadata.purpose as Studio3DReferencePurpose)
      && Number.isSafeInteger(metadata.priority) && (metadata.priority as number) >= 0 && (metadata.priority as number) <= 100
      && typeof metadata.selectedForProcessing === 'boolean'
      && referenceValidationStates.includes(metadata.validationState as Studio3DReferenceValidationState)
      && (metadata.camera === undefined || validCameraMetadata(metadata.camera)));
}

function validMultiviewTrace(value: unknown): value is Studio3DMultiviewTrace {
  if (!isRecord(value) || typeof value.operationId !== 'string' || !/^[a-f0-9-]{36}$/i.test(value.operationId)
    || !Number.isSafeInteger(value.createdAt) || !['prepared', 'submitted', 'completed', 'failed'].includes(String(value.state))
    || typeof value.projectId !== 'string' || value.projectId.length > 32_768
    || !(value.projectAssociation === null || (typeof value.projectAssociation === 'string' && value.projectAssociation.length <= 32_768))
    || !['modelado_triposr', 'trellis_cpp'].includes(String(value.backend))
    || !['new_model', 'geometry_only', 'full'].includes(String(value.mode))
    || !validAssetId(value.primaryReferenceAssetId) || !validAssetId(value.generationInputAssetId)
    || !Array.isArray(value.expectedEngineInputReferenceAssetIds) || value.expectedEngineInputReferenceAssetIds.length > MAX_ASSETS_PER_ITEM
    || !value.expectedEngineInputReferenceAssetIds.every(validAssetId)
    || !Array.isArray(value.errors) || value.errors.length > 32
    || !value.errors.every((error) => typeof error === 'string' && error.length <= 500)
    || !Array.isArray(value.references) || value.references.length === 0 || value.references.length > MAX_ASSETS_PER_ITEM) return false;
  if (![value.generationInputAssetId, value.primaryReferenceAssetId].every(validAssetId)) return false;
  const capabilities = value.capabilities;
  if (!isRecord(capabilities) || capabilities.backend !== value.backend || capabilities.mode !== value.mode
    || !['single_image', 'multi_image'].includes(String(capabilities.inputMode))
    || typeof capabilities.supportsMultipleImages !== 'boolean' || !Number.isSafeInteger(capabilities.maximumInputImages)
    || (capabilities.maximumInputImages as number) < 1 || typeof capabilities.supportsCameraMetadata !== 'boolean'
    || typeof capabilities.preservesExistingGeometry !== 'boolean' || typeof capabilities.separatesComponents !== 'boolean'
    || typeof capabilities.supportsPbrTextureOutput !== 'boolean' || typeof capabilities.gpuBackend !== 'string'
    || capabilities.gpuBackend.length > 100 || typeof capabilities.gpuTarget !== 'string' || capabilities.gpuTarget.length > 200
     || !['code_contract', 'runtime_verified', 'inference_verified'].includes(String(capabilities.evidence))
     || typeof capabilities.note !== 'string' || capabilities.note.length > 1_000) return false;
  const output = value.outputPreferences;
  if (!isRecord(output) || output.format !== 'glb' || typeof output.includeTextures !== 'boolean'
    || typeof output.includePbr !== 'boolean' || typeof output.preserveGeometry !== 'boolean'
    || output.includeTextures !== (value.mode !== 'geometry_only')
    || output.preserveGeometry !== capabilities.preservesExistingGeometry
    || (output.includePbr && !capabilities.supportsPbrTextureOutput)) return false;
  if (value.expectedEngineInputReferenceAssetIds.length > (capabilities.maximumInputImages as number)
    || new Set(value.expectedEngineInputReferenceAssetIds as string[]).size !== value.expectedEngineInputReferenceAssetIds.length
    || (capabilities.inputMode === 'single_image' && (capabilities.supportsMultipleImages !== false || capabilities.maximumInputImages !== 1))
    || (value.state === 'prepared' && value.references.some((reference) => isRecord(reference) && reference.passedToGenerationEngine === true))) return false;
  const ids = new Set<string>();
  return value.references.every((reference) => isRecord(reference) && validAssetId(reference.assetId)
    && !ids.has(reference.assetId as string)
    && (() => {
      ids.add(reference.assetId as string);
      return referenceViews.includes(reference.perspective as Studio3DReferenceView)
        && referencePurposes.includes(reference.purpose as Studio3DReferencePurpose)
        && Number.isSafeInteger(reference.priority) && (reference.priority as number) >= 0 && (reference.priority as number) <= 100
        && (reference.camera === undefined || validCameraMetadata(reference.camera))
        && typeof reference.selectedForProcessing === 'boolean' && typeof reference.forwardedToOrchestrator === 'boolean'
        && typeof reference.receivedByNativeBackend === 'boolean'
        && typeof reference.passedToGenerationEngine === 'boolean'
        && (reference.consumedByEngine === null || typeof reference.consumedByEngine === 'boolean')
        && (reference.ignoredReason === null || (typeof reference.ignoredReason === 'string' && reference.ignoredReason.length <= 500));
    })());
}

function validReviewMap(value: unknown, allowedAssets: readonly string[]): value is Record<string, Studio3DModelReview> {
  return isRecord(value) && Object.keys(value).length <= MAX_ASSETS_PER_ITEM
    && Object.entries(value).every(([assetId, review]) => allowedAssets.includes(assetId)
      && isRecord(review) && qualityStatuses.includes(review.qualityStatus as Studio3DModelQualityStatus)
      && visualReviews.includes(review.visualReview as Studio3DVisualReview)
      && Number.isSafeInteger(review.reviewedAt)
      && (review.observations === undefined || (typeof review.observations === 'string' && review.observations.length <= 500)));
}

function validModelComponentsMap(value: unknown, allowedAssets: readonly string[]): value is Record<string, Studio3DComponentDefinition[]> {
  return isRecord(value) && Object.keys(value).length <= MAX_ASSETS_PER_ITEM
    && Object.entries(value).every(([assetId, components]) => allowedAssets.includes(assetId)
      && validateStudio3DComponentDefinitions(components)
      && components.every((component) => component.geometryNodeIds.length > 0)
      && components.reduce((count, component) => count + component.geometryNodeIds.length, 0) <= 10_000
      && new Set(components.flatMap((component) => component.geometryNodeIds)).size
        === components.reduce((count, component) => count + component.geometryNodeIds.length, 0));
}

function validModelMechanicalPreparationsMap(value: unknown, allowedAssets: readonly string[]): value is Record<string, Studio3DMechanicalPreparation> {
  return isRecord(value) && Object.keys(value).length <= MAX_ASSETS_PER_ITEM
    && Object.entries(value).every(([assetId, preparation]) => allowedAssets.includes(assetId)
      && validateStudio3DMechanicalPreparation(preparation));
}

function validVisualHullSettings(value: unknown, referenceAssetIds: readonly string[]): value is Studio3DVisualHullSettings {
  return isRecord(value) && visualHullResolutions.includes(value.resolution as (typeof visualHullResolutions)[number])
    && (value.holdoutAssetId === null || (validAssetId(value.holdoutAssetId) && referenceAssetIds.includes(value.holdoutAssetId)));
}

function parseItem(value: unknown): Studio3DLibraryItem | null {
  if (!isRecord(value)
    || typeof value.id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(value.id)
    || typeof value.name !== 'string' || !value.name.trim() || value.name.length > 120
    || !itemTypes.includes(value.type as Studio3DItemType)
    || !purposes.includes(value.purpose as Studio3DPurpose)
    || !statuses.includes(value.status as Studio3DPipelineStatus)
    || !Array.isArray(value.referenceAssetIds) || value.referenceAssetIds.length > MAX_ASSETS_PER_ITEM || !value.referenceAssetIds.every(validAssetId)
    || (value.primaryReferenceAssetId !== undefined && (!validAssetId(value.primaryReferenceAssetId)
      || !value.referenceAssetIds.includes(value.primaryReferenceAssetId)))
    || !Array.isArray(value.modelFiles) || value.modelFiles.length > MAX_ASSETS_PER_ITEM
    || !value.modelFiles.every((file) => isRecord(file) && validAssetId(file.assetId)
      && (file.source === 'imported' || file.source === 'generated' || file.source === 'refined'))
    || !(value.projectAssociation === null || (typeof value.projectAssociation === 'string' && value.projectAssociation.length <= 32_768))
    || !Number.isSafeInteger(value.createdAt) || !Number.isSafeInteger(value.updatedAt)
    || (value.lastError !== undefined && (typeof value.lastError !== 'string' || value.lastError.length > 2_000))) return null;
  const modelAssetIds = (value.modelFiles as Studio3DModelFileLink[]).map((file) => file.assetId);
  if ((value.referenceViews !== undefined && !validAssetMap(value.referenceViews, value.referenceAssetIds as string[], referenceViews))
    || (value.referenceMetadata !== undefined && !validReferenceMetadataMap(value.referenceMetadata, value.referenceAssetIds as string[]))
    || (value.referenceConcerns !== undefined && !validConcernMap(value.referenceConcerns, value.referenceAssetIds as string[]))
    || (value.multiviewTraces !== undefined && (!Array.isArray(value.multiviewTraces) || value.multiviewTraces.length > 50
      || !value.multiviewTraces.every((trace) => validMultiviewTrace(trace))))
     || (value.preparedReferences !== undefined && (!Array.isArray(value.preparedReferences)
       || value.preparedReferences.length > MAX_ASSETS_PER_ITEM
       || !value.preparedReferences.every((prepared) => validPreparedReference(prepared, value.referenceAssetIds as string[]))
       || new Set((value.preparedReferences as Studio3DPreparedReferenceLink[]).map((prepared) => prepared.assetId)).size !== value.preparedReferences.length))
      || (value.visualHullSettings !== undefined && !validVisualHullSettings(value.visualHullSettings, value.referenceAssetIds as string[]))
       || (value.modelReviews !== undefined && !validReviewMap(value.modelReviews, modelAssetIds))
       || (value.modelComponents !== undefined && !validModelComponentsMap(value.modelComponents, modelAssetIds))
       || (value.modelMechanicalPreparations !== undefined && !validModelMechanicalPreparationsMap(value.modelMechanicalPreparations, modelAssetIds))) return null;
  const preparedReferences = (value.preparedReferences ?? []) as Studio3DPreparedReferenceLink[];
  if (!(value.modelFiles as unknown[]).every((file) => validModelFileLink(file, value.referenceAssetIds as string[], preparedReferences))) return null;
  return value as unknown as Studio3DLibraryItem;
}

export function listStudio3DItems(): Studio3DLibraryItem[] {
  if (typeof localStorage === 'undefined') return [];
  const stored = localStorage.getItem(STORAGE_KEY);
  if (stored === null) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(stored); }
  catch { throw new Error('A biblioteca local do Estúdio 3D está malformada; os dados originais foram preservados.'); }
  if (!isRecord(parsed) || parsed.schemaVersion !== 1 || !Array.isArray(parsed.items)
    || parsed.items.length > MAX_STUDIO_ITEMS || !parsed.items.every((item) => parseItem(item) !== null)) {
    throw new Error('A biblioteca local do Estúdio 3D não passou na validação; os dados originais foram preservados.');
  }
  return parsed.items.map((item) => parseItem(item)!);
}

function saveStudio3DItems(items: readonly Studio3DLibraryItem[]): void {
  if (typeof localStorage === 'undefined') throw new Error('O armazenamento local do Estúdio 3D não está disponível.');
  if (items.length > MAX_STUDIO_ITEMS || items.some((item) => parseItem(item) === null)) {
    throw new Error('Os dados do item 3D não passaram na validação local.');
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ schemaVersion: 1, items }));
  } catch {
    throw new Error('Não foi possível salvar o índice local do Estúdio 3D. Nenhum Asset existente foi alterado.');
  }
  window.dispatchEvent(new Event(STUDIO_3D_LIBRARY_CHANGED_EVENT));
}

export function createStudio3DItem(input: NewStudio3DItem): Studio3DLibraryItem {
  const name = input.name.trim();
  if (!name || name.length > 120 || !itemTypes.includes(input.type) || !purposes.includes(input.purpose)) {
    throw new Error('Informe um nome de até 120 caracteres, um tipo e uma finalidade para o modelo 3D.');
  }
  const items = listStudio3DItems();
  if (items.length >= MAX_STUDIO_ITEMS) throw new Error('A biblioteca do Estúdio 3D atingiu o limite de 500 itens.');
  const now = Date.now();
  const item: Studio3DLibraryItem = {
    id: crypto.randomUUID(), name, type: input.type, purpose: input.purpose,
    status: 'awaiting_reference', referenceAssetIds: [], modelFiles: [], projectAssociation: null,
    createdAt: now, updatedAt: now,
  };
  saveStudio3DItems([...items, item]);
  return item;
}

function updateItem(itemId: string, update: (item: Studio3DLibraryItem) => Studio3DLibraryItem): Studio3DLibraryItem {
  const items = listStudio3DItems();
  const current = items.find((item) => item.id === itemId);
  if (!current) throw new Error('O item do Estúdio 3D não existe mais na biblioteca.');
  const updated = { ...update(current), updatedAt: Date.now() };
  saveStudio3DItems(items.map((item) => item.id === itemId ? updated : item));
  return updated;
}

export function linkStudio3DReference(itemId: string, assetId: string, view: Studio3DReferenceView = 'other'): Studio3DLibraryItem {
  if (!validAssetId(assetId)) throw new Error('A referência não possui um assetId/SHA-256 válido.');
  if (!referenceViews.includes(view)) throw new Error('A vista da referência 3D não é válida.');
  return updateItem(itemId, (item) => {
    const referenceAssetIds = item.referenceAssetIds.includes(assetId) ? item.referenceAssetIds : [...item.referenceAssetIds, assetId];
    if (referenceAssetIds.length > MAX_ASSETS_PER_ITEM) throw new Error('O item excede 100 imagens de referência.');
    return {
      ...item, referenceAssetIds,
      primaryReferenceAssetId: item.primaryReferenceAssetId ?? referenceAssetIds[0],
      referenceViews: { ...item.referenceViews, [assetId]: view },
      referenceMetadata: item.referenceMetadata?.[assetId] ? item.referenceMetadata : {
        ...item.referenceMetadata,
        [assetId]: {
          perspective: view,
          purpose: 'geometry_and_appearance',
          priority: Math.max(1, 100 - (referenceAssetIds.length - 1)),
          selectedForProcessing: true,
          validationState: 'unvalidated',
        },
      },
      status: item.modelFiles.length > 0 ? 'needs_review' : 'ready_to_generate', lastError: undefined,
    };
  });
}

/** Removes an item-to-reference link only; the private Asset bytes are never deleted. */
export function unlinkStudio3DReference(itemId: string, assetId: string): Studio3DLibraryItem {
  if (!validAssetId(assetId)) throw new Error('O Asset ID da referência a remover é inválido.');
  return updateItem(itemId, (item) => {
    if (!item.referenceAssetIds.includes(assetId)) throw new Error('A referência não está vinculada a este item.');
    const preparedIds = (item.preparedReferences ?? []).filter((prepared) => prepared.originalAssetId === assetId).map((prepared) => prepared.assetId);
    const inUse = item.modelFiles.some((model) => model.primaryReferenceOriginalAssetId === assetId
      || (model.primaryReferenceSource === 'prepared' && preparedIds.includes(model.primaryReferenceAssetId ?? '')));
    if (inUse) throw new Error('A referência está citada pela proveniência de uma versão GLB existente e foi mantida para preservar o histórico.');
    const referenceAssetIds = item.referenceAssetIds.filter((id) => id !== assetId);
    const referenceViews = { ...item.referenceViews };
    const referenceMetadata = { ...item.referenceMetadata };
    const referenceConcerns = { ...item.referenceConcerns };
    delete referenceViews[assetId];
    delete referenceMetadata[assetId];
    delete referenceConcerns[assetId];
    const preparedReferences = (item.preparedReferences ?? []).filter((prepared) => prepared.originalAssetId !== assetId);
    return {
      ...item,
      referenceAssetIds,
      primaryReferenceAssetId: item.primaryReferenceAssetId === assetId ? referenceAssetIds[0] : item.primaryReferenceAssetId,
      referenceViews,
      referenceMetadata,
      referenceConcerns,
      preparedReferences,
      visualHullSettings: item.visualHullSettings?.holdoutAssetId === assetId
        ? { ...item.visualHullSettings, holdoutAssetId: null }
        : item.visualHullSettings,
      status: referenceAssetIds.length === 0 ? 'awaiting_reference' : item.status,
    };
  });
}

export function setStudio3DPrimaryReference(itemId: string, assetId: string): Studio3DLibraryItem {
  if (!validAssetId(assetId)) throw new Error('A referência principal não possui um Asset ID/SHA-256 válido.');
  return updateItem(itemId, (item) => {
    if (!item.referenceAssetIds.includes(assetId)) throw new Error('A referência principal não está vinculada a este item 3D.');
    return { ...item, primaryReferenceAssetId: assetId };
  });
}

export function setStudio3DVisualHullSettings(itemId: string, settings: Studio3DVisualHullSettings): Studio3DLibraryItem {
  if (!visualHullResolutions.includes(settings.resolution)
    || (settings.holdoutAssetId !== null && !validAssetId(settings.holdoutAssetId))) {
    throw new Error('A resolução ou a vista holdout do Visual Hull é inválida.');
  }
  return updateItem(itemId, (item) => {
    if (settings.holdoutAssetId !== null && !item.referenceAssetIds.includes(settings.holdoutAssetId)) {
      throw new Error('A vista holdout do Visual Hull não está vinculada ao item.');
    }
    return { ...item, visualHullSettings: { ...settings } };
  });
}

export function setStudio3DReferenceView(itemId: string, assetId: string, view: Studio3DReferenceView): Studio3DLibraryItem {
  if (!validAssetId(assetId) || !referenceViews.includes(view)) throw new Error('Asset ID ou vista da referência 3D inválidos.');
  return updateItem(itemId, (item) => {
    if (!item.referenceAssetIds.includes(assetId)) throw new Error('A imagem não está vinculada a este item 3D.');
    const current = item.referenceMetadata?.[assetId];
    return {
      ...item,
      referenceViews: { ...item.referenceViews, [assetId]: view },
      referenceMetadata: {
        ...item.referenceMetadata,
        [assetId]: {
          perspective: view,
          purpose: current?.purpose ?? 'geometry_and_appearance',
          priority: current?.priority ?? 50,
          selectedForProcessing: current?.selectedForProcessing ?? true,
          validationState: 'unvalidated',
          ...(current?.camera ? { camera: current.camera } : {}),
        },
      },
    };
  });
}

export function setStudio3DReferenceMetadata(itemId: string, assetId: string, metadata: Studio3DReferenceMetadata): Studio3DLibraryItem {
  if (!validAssetId(assetId) || !referenceViews.includes(metadata.perspective) || !referencePurposes.includes(metadata.purpose)
    || !Number.isSafeInteger(metadata.priority) || metadata.priority < 0 || metadata.priority > 100
    || typeof metadata.selectedForProcessing !== 'boolean' || !referenceValidationStates.includes(metadata.validationState)
    || (metadata.camera !== undefined && !validCameraMetadata(metadata.camera))) {
    throw new Error('Os metadados multivista da referência não passaram na validação.');
  }
  return updateItem(itemId, (item) => {
    if (!item.referenceAssetIds.includes(assetId)) throw new Error('A referência não está vinculada ao item selecionado.');
    return {
      ...item,
      referenceViews: { ...item.referenceViews, [assetId]: metadata.perspective },
      referenceMetadata: { ...item.referenceMetadata, [assetId]: { ...metadata, camera: metadata.camera ? { ...metadata.camera } : undefined } },
    };
  });
}

export function setStudio3DReferenceValidationStates(
  itemId: string,
  states: Readonly<Record<string, Studio3DReferenceValidationState>>,
): Studio3DLibraryItem {
  return updateItem(itemId, (item) => {
    const metadata = { ...item.referenceMetadata };
    for (const [assetId, validationState] of Object.entries(states)) {
      if (!item.referenceAssetIds.includes(assetId) || !referenceValidationStates.includes(validationState)) continue;
      const current = metadata[assetId] ?? {
        perspective: item.referenceViews?.[assetId] ?? 'other', purpose: 'geometry_and_appearance' as const,
        priority: 50, selectedForProcessing: true, validationState: 'unvalidated' as const,
      };
      metadata[assetId] = { ...current, validationState };
    }
    return { ...item, referenceMetadata: metadata };
  });
}

export function saveStudio3DMultiviewTrace(itemId: string, trace: Studio3DMultiviewTrace): Studio3DLibraryItem {
  return updateItem(itemId, (item) => {
    const currentIds = new Set([...item.referenceAssetIds, ...(item.preparedReferences ?? []).map((reference) => reference.assetId)]);
    if (!validMultiviewTrace(trace) || !item.referenceAssetIds.includes(trace.primaryReferenceAssetId)
      || !currentIds.has(trace.generationInputAssetId)
      || trace.references.some((reference) => !item.referenceAssetIds.includes(reference.assetId))) {
      throw new Error('O registro de rastreabilidade multivista não corresponde ao item selecionado.');
    }
    const current = item.multiviewTraces ?? [];
    const next = current.filter((entry) => entry.operationId !== trace.operationId);
    next.push(trace);
    return { ...item, multiviewTraces: next.slice(-50) };
  });
}

export function readStudio3DMultiviewTrace(itemId: string, operationId: string): Studio3DMultiviewTrace | null {
  const item = listStudio3DItems().find((candidate) => candidate.id === itemId);
  return item?.multiviewTraces?.find((trace) => trace.operationId === operationId) ?? null;
}

export function setStudio3DMultiviewTraceState(
  itemId: string,
  operationId: string,
  state: Studio3DMultiviewOperationState,
  consumedAssetIds: readonly string[] | null = null,
  error?: string,
): Studio3DLibraryItem {
  if (!/^[a-f0-9-]{36}$/i.test(operationId) || !['prepared', 'submitted', 'completed', 'failed'].includes(state)
    || (consumedAssetIds !== null && (consumedAssetIds.length > MAX_ASSETS_PER_ITEM || !consumedAssetIds.every(validAssetId)))
    || (error !== undefined && error.length > 500)) throw new Error('O estado final da operação multivista é inválido.');
  return updateItem(itemId, (item) => ({
    ...item,
    multiviewTraces: (item.multiviewTraces ?? []).map((trace) => {
      if (trace.operationId !== operationId || (['completed', 'failed'].includes(trace.state) && ['prepared', 'submitted'].includes(state))) return trace;
      return {
        ...trace,
        state,
        references: trace.references.map((reference) => ({
          ...reference,
          passedToGenerationEngine: ['submitted', 'completed'].includes(state)
            ? reference.assetId === trace.primaryReferenceAssetId
            : reference.passedToGenerationEngine,
          consumedByEngine: consumedAssetIds === null ? reference.consumedByEngine
            : consumedAssetIds.includes(reference.assetId),
        })),
        errors: error ? [...trace.errors, error.slice(0, 500)].slice(-32) : trace.errors,
      };
    }),
  }));
}

export function setStudio3DReferenceConcerns(itemId: string, assetId: string, concerns: readonly Studio3DReferenceConcern[]): Studio3DLibraryItem {
  if (!validAssetId(assetId) || concerns.length > referenceConcerns.length
    || concerns.some((concern) => !referenceConcerns.includes(concern)) || new Set(concerns).size !== concerns.length) {
    throw new Error('Os alertas selecionados para a referência 3D não são válidos.');
  }
  return updateItem(itemId, (item) => {
    if (!item.referenceAssetIds.includes(assetId)) throw new Error('A imagem não está vinculada a este item 3D.');
    const referenceConcernsByAsset = { ...item.referenceConcerns };
    if (concerns.length > 0) referenceConcernsByAsset[assetId] = [...concerns];
    else delete referenceConcernsByAsset[assetId];
    return { ...item, referenceConcerns: referenceConcernsByAsset };
  });
}

export function linkStudio3DPreparedReference(
  itemId: string,
  input: Omit<Studio3DPreparedReferenceLink, 'preparedAt'>,
): Studio3DLibraryItem {
  if (!validAssetId(input.assetId) || !validAssetId(input.originalAssetId) || input.assetId === input.originalAssetId
    || !Number.isSafeInteger(input.sourceWidth) || input.sourceWidth < 1 || input.sourceWidth > 16_384
    || !Number.isSafeInteger(input.sourceHeight) || input.sourceHeight < 1 || input.sourceHeight > 16_384
    || typeof input.backgroundRemoved !== 'boolean' || typeof input.croppedAndCentered !== 'boolean') {
    throw new Error('Os metadados da imagem preparada não passaram na validação local.');
  }
  return updateItem(itemId, (item) => {
    if (!item.referenceAssetIds.includes(input.originalAssetId)) throw new Error('A imagem preparada não corresponde a uma referência original deste item.');
    const existing = item.preparedReferences ?? [];
    if (existing.some((prepared) => prepared.assetId === input.assetId)) return item;
    if (existing.length >= MAX_ASSETS_PER_ITEM) throw new Error('O item excede 100 versões de imagens preparadas.');
    return { ...item, preparedReferences: [...existing, { ...input, preparedAt: Date.now() }] };
  });
}

export function moveStudio3DReference(itemId: string, assetId: string, direction: -1 | 1): Studio3DLibraryItem {
  if (!validAssetId(assetId) || ![-1, 1].includes(direction)) throw new Error('A referência ou direção de ordenação 3D é inválida.');
  return updateItem(itemId, (item) => {
    const currentIndex = item.referenceAssetIds.indexOf(assetId);
    const nextIndex = currentIndex + direction;
    if (currentIndex < 0 || nextIndex < 0 || nextIndex >= item.referenceAssetIds.length) return item;
    const referenceAssetIds = [...item.referenceAssetIds];
    [referenceAssetIds[currentIndex], referenceAssetIds[nextIndex]] = [referenceAssetIds[nextIndex]!, referenceAssetIds[currentIndex]!];
    return { ...item, referenceAssetIds };
  });
}

export function linkStudio3DModelFile(
  itemId: string,
  assetId: string,
  source: 'imported' | 'generated',
  provenance?: { primaryReferenceAssetId: string; primaryReferenceSource: 'original' | 'prepared'; primaryReferenceOriginalAssetId: string },
): Studio3DLibraryItem {
  if (!validAssetId(assetId)) throw new Error('O modelo não possui um assetId/SHA-256 válido.');
  if (provenance && (!validAssetId(provenance.primaryReferenceAssetId) || !validAssetId(provenance.primaryReferenceOriginalAssetId)
    || !(provenance.primaryReferenceSource === 'original' || provenance.primaryReferenceSource === 'prepared') || source !== 'generated')) {
    throw new Error('A proveniência da imagem só pode ser vinculada a uma geração com Asset ID válido.');
  }
  return updateItem(itemId, (item) => {
    if (provenance) {
      if (!item.referenceAssetIds.includes(provenance.primaryReferenceOriginalAssetId)) {
        throw new Error('A referência original da geração não está vinculada ao item selecionado.');
      }
      if (provenance.primaryReferenceSource === 'original'
        ? provenance.primaryReferenceAssetId !== provenance.primaryReferenceOriginalAssetId
        : !(item.preparedReferences ?? []).some((prepared) => prepared.assetId === provenance.primaryReferenceAssetId
          && prepared.originalAssetId === provenance.primaryReferenceOriginalAssetId)) {
        throw new Error('A imagem efetivamente enviada não corresponde à origem registrada.');
      }
    }
    const existing = item.modelFiles.find((file) => file.assetId === assetId);
    const modelFiles = existing
      ? item.modelFiles.map((file) => file.assetId === assetId
        ? { ...file, source: source === 'generated' ? 'generated' : file.source, ...(provenance ?? {}) }
        : file)
      : [...item.modelFiles, { assetId, source, ...(provenance ?? {}) }];
    if (modelFiles.length > MAX_ASSETS_PER_ITEM) throw new Error('O item excede 100 versões de modelo 3D.');
    const modelReviews = { ...item.modelReviews };
    if (!modelReviews[assetId]) modelReviews[assetId] = { qualityStatus: 'draft', visualReview: 'not_reviewed', reviewedAt: Date.now() };
    return { ...item, modelFiles, modelReviews, status: source === 'generated' ? 'generated' : 'needs_review', lastError: undefined };
  });
}

export function linkStudio3DRefinedGeometry(
  itemId: string,
  assetId: string,
  provenance: Studio3DGeometryRefinementLink,
): Studio3DLibraryItem {
  if (!validAssetId(assetId) || provenance.refinedSha256 !== assetId
    || !/^[a-f0-9-]{36}$/i.test(provenance.operationId)
    || !/^[a-f0-9-]{36}$/i.test(provenance.sourceOperationId)
    || !validAssetId(provenance.parentGlbSha256)
    || !Number.isSafeInteger(provenance.approvedAt) || provenance.approvedAt < 0
    || provenance.approvalKind !== 'visual_for_future_texturing'
    || !Array.isArray(provenance.topologyWarnings) || provenance.topologyWarnings.length > 32
    || provenance.topologyWarnings.some((warning) => typeof warning !== 'string' || warning.length > 500)) {
    throw new Error('A proveniência da geometria aprovada não passou na validação local.');
  }
  return updateItem(itemId, (item) => {
    const existing = item.modelFiles.find((file) => file.assetId === assetId);
    const modelFiles = existing
      ? item.modelFiles.map((file) => file.assetId === assetId ? { ...file, source: 'refined' as const, geometryRefinement: provenance } : file)
      : [...item.modelFiles, { assetId, source: 'refined' as const, geometryRefinement: provenance }];
    if (modelFiles.length > MAX_ASSETS_PER_ITEM) throw new Error('O item excede 100 versões de modelo 3D.');
    const modelReviews = { ...item.modelReviews };
    if (!modelReviews[assetId]) modelReviews[assetId] = { qualityStatus: 'draft', visualReview: 'not_reviewed', reviewedAt: Date.now() };
    return { ...item, modelFiles, modelReviews, status: 'needs_review', lastError: undefined };
  });
}

export interface FutureRigReadinessEvidence {
  confirmedByUser: boolean;
  topologyAnalysis: 'complete' | 'limit-exceeded';
  meshesWithNormals: number;
  connectedParts: number | null;
  boundaryEdges: number | null;
  nonManifoldEdges: number | null;
  degenerateTriangles: number | null;
  visualReview: Studio3DVisualReview;
}

export function setStudio3DModelReview(
  itemId: string,
  assetId: string,
  qualityStatus: Studio3DModelQualityStatus,
  visualReview: Studio3DVisualReview,
  futureRigEvidence?: FutureRigReadinessEvidence,
  observations = '',
): Studio3DLibraryItem {
  if (!validAssetId(assetId) || !qualityStatuses.includes(qualityStatus) || !visualReviews.includes(visualReview)
    || typeof observations !== 'string' || observations.length > 500) {
    throw new Error('O status de qualidade ou parecer visual do modelo não é válido.');
  }
  if (qualityStatus === 'visually_validated' && visualReview !== 'geometry_acceptable') {
    throw new Error('Marque “Geometria aceitável” manualmente antes de validar visualmente o modelo.');
  }
  if (qualityStatus === 'ready_for_future_rig'
    && (!futureRigEvidence?.confirmedByUser || futureRigEvidence.topologyAnalysis !== 'complete'
      || futureRigEvidence.connectedParts === null || futureRigEvidence.connectedParts < 1
      || futureRigEvidence.meshesWithNormals < 1
      || futureRigEvidence.boundaryEdges !== 0 || futureRigEvidence.nonManifoldEdges !== 0
      || futureRigEvidence.degenerateTriangles !== 0 || futureRigEvidence.visualReview !== 'geometry_acceptable'
      || visualReview !== 'geometry_acceptable')) {
    throw new Error('“Pronto para rig futuro” exige confirmação manual, geometria aceitável e inspeção topológica completa sem arestas abertas, arestas não-manifold ou triângulos degenerados. Isso ainda não declara o modelo pronto para animação.');
  }
  return updateItem(itemId, (item) => {
    if (!item.modelFiles.some((file) => file.assetId === assetId)) throw new Error('O GLB selecionado não está vinculado a este item.');
    return {
      ...item,
      modelReviews: {
        ...item.modelReviews,
        [assetId]: { qualityStatus, visualReview, reviewedAt: Date.now(), ...(observations.trim() ? { observations: observations.trim() } : {}) },
      },
    };
  });
}

/** Saves an editable hierarchy for the exact GLB Asset ID without changing the GLB bytes. */
export function setStudio3DModelComponents(
  itemId: string,
  assetId: string,
  components: readonly Studio3DComponentDefinition[],
  sceneNodes: readonly Studio3DGeometryNodeBinding[],
): Studio3DLibraryItem {
  if (!validAssetId(assetId) || !validateStudio3DComponentBindings(components, sceneNodes, assetId)) {
    throw new Error('A estrutura não corresponde aos nós de geometria reais deste GLB. Verifique vínculos, hierarquia e componentes duplicados.');
  }
  return updateItem(itemId, (item) => {
    if (!item.modelFiles.some((modelFile) => modelFile.assetId === assetId)) {
      throw new Error('O GLB selecionado não está vinculado a este item.');
    }
    const modelComponents = { ...item.modelComponents };
    if (components.length === 0) delete modelComponents[assetId];
    else modelComponents[assetId] = components.map((component) => ({
      ...component,
      geometryNodeIds: [...component.geometryNodeIds],
      materialIds: [...component.materialIds],
      position: [...component.position] as [number, number, number],
      geometryOrigin: [...component.geometryOrigin] as [number, number, number],
      orientationQuaternion: [...component.orientationQuaternion] as [number, number, number, number],
      scale: [...component.scale] as [number, number, number],
      pivot: [...component.pivot] as [number, number, number],
      movementAxis: component.movementAxis ? [...component.movementAxis] as [number, number, number] : null,
      ...(component.rigging ? { rigging: { ...component.rigging, weightGroupNames: [...component.rigging.weightGroupNames] } } : {}),
    }));
    return { ...item, modelComponents };
  });
}

/** Persists only profile identity and wheel-to-mount associations; the external profile bytes/values stay read-only. */
export function setStudio3DModelMechanicalPreparation(
  itemId: string,
  assetId: string,
  preparation: Studio3DMechanicalPreparation | null,
): Studio3DLibraryItem {
  if (!validAssetId(assetId) || (preparation !== null && !validateStudio3DMechanicalPreparation(preparation))) {
    throw new Error('A associação ao perfil mecânico não passou na validação.');
  }
  return updateItem(itemId, (item) => {
    if (!item.modelFiles.some((modelFile) => modelFile.assetId === assetId)) {
      throw new Error('O GLB selecionado não está vinculado a este item.');
    }
    const wheelComponentIds = (item.modelComponents?.[assetId] ?? [])
      .filter((component) => component.componentType === 'wheel')
      .map((component) => component.id);
    if (preparation && (wheelComponentIds.length !== Object.keys(preparation.wheelMountAssignments).length
      || wheelComponentIds.some((componentId) => !Object.hasOwn(preparation.wheelMountAssignments, componentId)))) {
      throw new Error('A associação deve conter exatamente todas as rodas do GLB selecionado.');
    }
    const modelMechanicalPreparations = { ...item.modelMechanicalPreparations };
    if (preparation === null) delete modelMechanicalPreparations[assetId];
    else modelMechanicalPreparations[assetId] = {
      ...preparation,
      wheelMountAssignments: { ...preparation.wheelMountAssignments },
    };
    return { ...item, modelMechanicalPreparations };
  });
}

/** Adds a verified GLB round-trip as a new linked version; the source Asset remains untouched. */
export function linkStudio3DRoundTripModelVersion(
  itemId: string,
  sourceAssetId: string,
  outputAssetId: string,
  components: readonly Studio3DComponentDefinition[],
  sceneNodes: readonly Studio3DGeometryNodeBinding[],
  mechanicalPreparation: Studio3DMechanicalPreparation | null,
): Studio3DLibraryItem {
  if (!validAssetId(sourceAssetId) || !validAssetId(outputAssetId)
    || !validateStudio3DComponentBindings(components, sceneNodes, outputAssetId)
    || (mechanicalPreparation !== null && !validateStudio3DMechanicalPreparation(mechanicalPreparation))) {
    throw new Error('O round-trip GLB, seus nós ou metadados não passaram na validação antes da persistência.');
  }
  return updateItem(itemId, (item) => {
    if (!item.modelFiles.some((modelFile) => modelFile.assetId === sourceAssetId)) {
      throw new Error('A versão GLB original não está vinculada ao item selecionado.');
    }
    const wheelComponentIds = components.filter((component) => component.componentType === 'wheel').map((component) => component.id);
    if (mechanicalPreparation && (wheelComponentIds.length !== Object.keys(mechanicalPreparation.wheelMountAssignments).length
      || wheelComponentIds.some((componentId) => !Object.hasOwn(mechanicalPreparation.wheelMountAssignments, componentId)))) {
      throw new Error('A associação de perfil P1 do round-trip não corresponde a todas as rodas exportadas.');
    }
    const existingVersion = item.modelFiles.some((modelFile) => modelFile.assetId === outputAssetId);
    const modelFiles = existingVersion ? item.modelFiles : [...item.modelFiles, { assetId: outputAssetId, source: 'imported' as const }];
    if (modelFiles.length > MAX_ASSETS_PER_ITEM) throw new Error('O round-trip excederia o limite de versões GLB do item.');
    const modelComponents = { ...item.modelComponents, [outputAssetId]: components.map((component) => ({
      ...component,
      geometryNodeIds: [...component.geometryNodeIds], materialIds: [...component.materialIds],
      geometryOrigin: [...component.geometryOrigin] as [number, number, number],
      position: [...component.position] as [number, number, number],
      orientationQuaternion: [...component.orientationQuaternion] as [number, number, number, number],
      scale: [...component.scale] as [number, number, number],
      pivot: [...component.pivot] as [number, number, number],
      movementAxis: component.movementAxis ? [...component.movementAxis] as [number, number, number] : null,
      ...(component.rigging ? { rigging: { ...component.rigging, weightGroupNames: [...component.rigging.weightGroupNames] } } : {}),
    })) };
    const modelReviews = { ...item.modelReviews };
    if (!modelReviews[outputAssetId]) modelReviews[outputAssetId] = { qualityStatus: 'draft', visualReview: 'not_reviewed', reviewedAt: Date.now() };
    const modelMechanicalPreparations = { ...item.modelMechanicalPreparations };
    if (mechanicalPreparation) modelMechanicalPreparations[outputAssetId] = {
      ...mechanicalPreparation,
      wheelMountAssignments: { ...mechanicalPreparation.wheelMountAssignments },
    };
    else delete modelMechanicalPreparations[outputAssetId];
    return {
      ...item, modelFiles, modelComponents, modelReviews, modelMechanicalPreparations,
      status: 'needs_review', lastError: undefined,
    };
  });
}

export function setStudio3DPipelineStatus(itemId: string, status: Studio3DPipelineStatus, lastError?: string): Studio3DLibraryItem {
  if (!statuses.includes(status) || (lastError !== undefined && (lastError.length > 2_000 || status !== 'failed'))) {
    throw new Error('O status de pipeline ou seu diagnóstico não passou na validação.');
  }
  return updateItem(itemId, (item) => ({ ...item, status, ...(lastError ? { lastError } : { lastError: undefined }) }));
}

export function associateStudio3DItemWithProject(itemId: string, projectDirectory: string): Studio3DLibraryItem {
  const directory = projectDirectory.trim();
  if (!directory || directory.length > 32_768) throw new Error('Selecione um projeto ativo antes de preparar o vínculo.');
  return updateItem(itemId, (item) => {
    if (item.modelFiles.length === 0) throw new Error('Importe um arquivo GLB/GLTF antes de preparar o uso no projeto.');
    return { ...item, projectAssociation: directory };
  });
}

export function disassociateStudio3DItemFromProject(itemId: string): Studio3DLibraryItem {
  return updateItem(itemId, (item) => ({ ...item, projectAssociation: null }));
}

export function planStudio3DItemDeletion(itemId: string): Studio3DItemDeletionPlan {
  const items = listStudio3DItems();
  const item = items.find((candidate) => candidate.id === itemId);
  if (!item) throw new Error('O modelo não existe mais na biblioteca.');

  const otherItems = items.filter((candidate) => candidate.id !== itemId);
  const modelAssetUsage = new Map<string, number>();
  const referencedAssets = new Set<string>();
  for (const candidate of items) {
    for (const assetId of candidate.referenceAssetIds) referencedAssets.add(assetId);
    for (const prepared of candidate.preparedReferences ?? []) referencedAssets.add(prepared.assetId);
  }
  for (const candidate of otherItems) {
    for (const modelFile of candidate.modelFiles) {
      modelAssetUsage.set(modelFile.assetId, (modelAssetUsage.get(modelFile.assetId) ?? 0) + 1);
    }
  }

  const modelAssetIds = [...new Set(item.modelFiles.map((modelFile) => modelFile.assetId))];
  const exclusiveModelAssetIds = modelAssetIds.filter((assetId) =>
    !modelAssetUsage.has(assetId) && !referencedAssets.has(assetId));
  const exclusive = new Set(exclusiveModelAssetIds);
  const preservedModelAssetIds = modelAssetIds.filter((assetId) => !exclusive.has(assetId));
  return { item, exclusiveModelAssetIds, preservedModelAssetIds };
}

export function deleteStudio3DItem(itemId: string): Studio3DItemDeletionPlan {
  const plan = planStudio3DItemDeletion(itemId);
  const items = listStudio3DItems();
  saveStudio3DItems(items.filter((candidate) => candidate.id !== itemId));
  return plan;
}

export function subscribeStudio3DLibrary(callback: () => void): () => void {
  const listener = () => callback();
  window.addEventListener(STUDIO_3D_LIBRARY_CHANGED_EVENT, listener);
  return () => window.removeEventListener(STUDIO_3D_LIBRARY_CHANGED_EVENT, listener);
}

export function selectStudio3DItem(itemId: string): void {
  if (/^[a-zA-Z0-9_-]{1,100}$/.test(itemId)) window.dispatchEvent(new CustomEvent(STUDIO_3D_ITEM_SELECT_EVENT, { detail: itemId }));
}

export function isStudio3DItemSelection(event: Event): event is CustomEvent<string> {
  return event instanceof CustomEvent && typeof event.detail === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(event.detail);
}
