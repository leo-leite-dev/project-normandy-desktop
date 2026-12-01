import type {
  ProjectAsset, Studio3DBackendId, Studio3DBackendMode, Studio3DComponentDefinition,
  Studio3DComponentType, Studio3DGeometryNodeBinding, Studio3DLibraryItem, Studio3DMechanicalPreparation,
  Studio3DMechanicalProfile, Studio3DMultiviewInputRequest,
  Studio3DMultiviewPreflightResult, Studio3DReferenceMetadata, Studio3DReferencePurpose,
  Studio3DReferenceValidationState,
} from '../types';
import { invoke } from '@tauri-apps/api/core';

export const STUDIO3D_REFERENCE_PERSPECTIVES = [
  'front', 'rear', 'left_side', 'right_side', 'top', 'bottom', 'front_left_diagonal',
  'front_right_diagonal', 'rear_left_diagonal', 'rear_right_diagonal', 'free_perspective', 'component_detail',
] as const;

export const STUDIO3D_REFERENCE_PURPOSES = ['geometry', 'appearance', 'geometry_and_appearance', 'detail'] as const satisfies readonly Studio3DReferencePurpose[];

export const STUDIO3D_COMPONENT_TYPES = [
  'body', 'wheel', 'steering', 'suspension', 'aerodynamic', 'exhaust', 'mechanical',
  'anatomical', 'creature_part', 'robotic', 'structural', 'object_part', 'joint', 'other',
] as const satisfies readonly Studio3DComponentType[];

/** Suggested stable identifiers for later vehicle segmentation; these do not instantiate components. */
export const STUDIO3D_VEHICLE_COMPONENT_ID_GUIDANCE = [
  { id: 'body.main', componentType: 'body', label: 'Carroceria principal' },
  { id: 'wheel.front_left', componentType: 'wheel', label: 'Roda dianteira esquerda' },
  { id: 'wheel.front_right', componentType: 'wheel', label: 'Roda dianteira direita' },
  { id: 'wheel.rear_left', componentType: 'wheel', label: 'Roda traseira esquerda' },
  { id: 'wheel.rear_right', componentType: 'wheel', label: 'Roda traseira direita' },
  { id: 'steering.front_axle', componentType: 'steering', label: 'Direção dianteira' },
  { id: 'suspension.front_axle', componentType: 'suspension', label: 'Suspensão dianteira' },
  { id: 'suspension.rear_axle', componentType: 'suspension', label: 'Suspensão traseira' },
  { id: 'aerodynamic.spoiler', componentType: 'aerodynamic', label: 'Aerofólio' },
  { id: 'exhaust.system', componentType: 'exhaust', label: 'Escapamentos' },
] as const satisfies readonly { id: string; componentType: Studio3DComponentType; label: string }[];

export const DEFAULT_STUDIO3D_REFERENCE_METADATA: Studio3DReferenceMetadata = {
  perspective: 'other',
  purpose: 'geometry_and_appearance',
  priority: 50,
  selectedForProcessing: true,
  validationState: 'unvalidated',
};

export interface Studio3DReferenceSetValidation {
  valid: boolean;
  errors: string[];
  warnings: string[];
  missingPerspectives: string[];
  referenceStates: Record<string, Studio3DReferenceValidationState>;
  selectedAssetIds: string[];
  primaryAssetId: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const perspectiveLabels: Record<(typeof STUDIO3D_REFERENCE_PERSPECTIVES)[number], string> = {
  front: 'Frente', rear: 'Traseira', left_side: 'Lateral esquerda', right_side: 'Lateral direita',
  top: 'Superior', bottom: 'Inferior', front_left_diagonal: 'Diagonal frontal esquerda',
  front_right_diagonal: 'Diagonal frontal direita', rear_left_diagonal: 'Diagonal traseira esquerda',
  rear_right_diagonal: 'Diagonal traseira direita', free_perspective: 'Perspectiva livre',
  component_detail: 'Detalhe de componente',
};

export function studio3dPerspectiveLabel(value: string): string {
  return perspectiveLabels[value as keyof typeof perspectiveLabels] ?? (value === 'three_quarter' ? '3/4 (legado)' : value === 'side' ? 'Lateral (legado)' : 'Não identificada');
}

export function studio3dReferencePurposeLabel(value: string): string {
  switch (value) {
    case 'geometry': return 'Geometria';
    case 'appearance': return 'Aparência';
    case 'geometry_and_appearance': return 'Geometria e aparência';
    case 'detail': return 'Detalhe de componente';
    default: return 'Geometria e aparência';
  }
}

export function studio3dReferenceMetadata(item: Studio3DLibraryItem, assetId: string): Studio3DReferenceMetadata {
  const saved = item.referenceMetadata?.[assetId];
  if (saved) return { ...saved };
  const legacyView = item.referenceViews?.[assetId];
  const perspective = legacyView === 'front' || legacyView === 'rear' || legacyView === 'left_side'
    || legacyView === 'right_side' || legacyView === 'top' || legacyView === 'bottom'
    || legacyView === 'front_left_diagonal' || legacyView === 'front_right_diagonal'
    || legacyView === 'rear_left_diagonal' || legacyView === 'rear_right_diagonal'
    || legacyView === 'free_perspective' || legacyView === 'component_detail'
    ? legacyView : legacyView === 'three_quarter' || legacyView === 'side' ? 'free_perspective' : 'other';
  return { ...DEFAULT_STUDIO3D_REFERENCE_METADATA, perspective };
}

export function declaredStudio3DBackendCapabilities(backend: Studio3DBackendId, mode: Studio3DBackendMode) {
  if (backend === 'modelado_triposr' && mode === 'new_model') return {
    backend, mode, inputMode: 'single_image' as const, supportsMultipleImages: false, maximumInputImages: 1,
    supportsCameraMetadata: false, preservesExistingGeometry: false, separatesComponents: false,
    supportsPbrTextureOutput: false, gpuBackend: 'DirectML', gpuTarget: 'Detected by Modelado at execution; not probed by preflight',
    evidence: 'code_contract' as const,
    note: 'Modelado/TripoSR CLI receives one image path. Extra references are not consumed by inference.',
  };
  if (backend === 'trellis_cpp' && (mode === 'new_model' || mode === 'geometry_only' || mode === 'full')) return {
    backend, mode, inputMode: 'single_image' as const, supportsMultipleImages: false, maximumInputImages: 1,
    supportsCameraMetadata: false, preservesExistingGeometry: false, separatesComponents: false,
    supportsPbrTextureOutput: mode === 'full', gpuBackend: 'Vulkan', gpuTarget: 'AMD Radeon RX 6750 XT (configured runtime target)',
    evidence: 'code_contract' as const,
    note: 'trellis.cpp accepts one image path. Full mode textures its own generated mesh; this is not texture-only on an approved mesh.',
  };
  throw new Error('Backend ou modo de processamento 3D incompatível.');
}

export function validateStudio3DReferenceSet(
  item: Studio3DLibraryItem,
  assets: readonly ProjectAsset[],
  primaryOverrideAssetId?: string,
): Studio3DReferenceSetValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const referenceStates: Record<string, Studio3DReferenceValidationState> = {};
  const occurrences = new Map<string, number>();
  for (const assetId of item.referenceAssetIds) occurrences.set(assetId, (occurrences.get(assetId) ?? 0) + 1);
  for (const assetId of new Set(item.referenceAssetIds)) {
    const asset = assets.find((candidate) => candidate.assetId === assetId);
    if ((occurrences.get(assetId) ?? 0) > 1) {
      referenceStates[assetId] = 'duplicate';
      errors.push(`A referência ${assetId.slice(0, 12)} está duplicada no item.`);
    } else if (!asset || !asset.fileAvailable || !asset.available) {
      referenceStates[assetId] = 'invalid';
      errors.push(`A imagem ${asset?.filename ?? assetId.slice(0, 12)} não está disponível nos Assets pessoais.`);
    } else if (asset.profileId !== 'personal' || asset.sha256.toLowerCase() !== asset.assetId.toLowerCase()
      || !['image/png', 'image/jpeg', 'image/webp'].includes(asset.mime)) {
      referenceStates[assetId] = 'invalid';
      errors.push(`A referência ${asset.filename} falhou na validação de formato, escopo ou SHA-256.`);
    } else {
      const metadata = studio3dReferenceMetadata(item, assetId);
      const state = metadata.perspective === 'other' ? 'incomplete' : 'valid';
      referenceStates[assetId] = state;
      if (state === 'incomplete') warnings.push(`${asset.filename}: perspectiva não identificada.`);
    }
  }
  const selectedAssetIds = [...new Set(item.referenceAssetIds)].filter((assetId) =>
    studio3dReferenceMetadata(item, assetId).selectedForProcessing && referenceStates[assetId] !== 'invalid'
      && referenceStates[assetId] !== 'duplicate');
  const primaryAssetId = primaryOverrideAssetId ?? item.primaryReferenceAssetId ?? item.referenceAssetIds[0] ?? null;
  if (item.referenceAssetIds.length === 0) errors.push('O item não possui imagens de referência vinculadas.');
  if (!primaryAssetId || !selectedAssetIds.includes(primaryAssetId)) errors.push('A imagem principal precisa ser válida e estar marcada para processamento.');
  if (selectedAssetIds.length === 0) errors.push('Selecione ao menos uma referência válida para processamento.');

  const primary = primaryAssetId ? assets.find((asset) => asset.assetId === primaryAssetId) : undefined;
  const projectIds = new Set(selectedAssetIds.map((assetId) => assets.find((asset) => asset.assetId === assetId)?.projectId).filter((id): id is string => Boolean(id)));
  if (projectIds.size > 1) errors.push('As referências pertencem a escopos de Assets diferentes.');
  if (primary && !selectedAssetIds.includes(primary.assetId)) errors.push('A imagem principal não está no conjunto selecionado.');

  const requiredPerspectives = ['front', 'rear', 'left_side', 'right_side', 'top'] as const;
  const identified = new Set(selectedAssetIds.map((assetId) => studio3dReferenceMetadata(item, assetId).perspective));
  const missingPerspectives = requiredPerspectives.filter((perspective) => !identified.has(perspective)).map(studio3dPerspectiveLabel);
  if (missingPerspectives.length) warnings.push(`Vistas não fornecidas: ${missingPerspectives.join(', ')}. O conjunto incompleto continua permitido.`);

  return { valid: errors.length === 0, errors, warnings, missingPerspectives, referenceStates, selectedAssetIds, primaryAssetId };
}

function parseMultiviewPreflight(value: unknown, expected: Studio3DMultiviewInputRequest): Studio3DMultiviewPreflightResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('O backend retornou um preflight multivista malformado.');
  const result = value as Partial<Studio3DMultiviewPreflightResult>;
  const capability = result.capabilities;
  const expectedIds = expected.references.map((reference) => reference.assetId);
  if (result.operationId !== expected.operationId || !Array.isArray(result.receivedReferenceAssetIds)
    || !Array.isArray(result.acceptedReferenceAssetIds) || !Array.isArray(result.engineInputReferenceAssetIds)
    || !capability || capability.backend !== expected.backend || capability.mode !== expected.mode
    || capability.inputMode !== 'single_image' && capability.inputMode !== 'multi_image'
    || typeof capability.supportsMultipleImages !== 'boolean'
    || !Number.isSafeInteger(capability.maximumInputImages) || capability.maximumInputImages < 1
    || (capability.inputMode === 'single_image' && (capability.supportsMultipleImages || capability.maximumInputImages !== 1))
    || (capability.inputMode === 'multi_image' && (!capability.supportsMultipleImages || capability.maximumInputImages < 2))
    || typeof capability.supportsCameraMetadata !== 'boolean' || typeof capability.preservesExistingGeometry !== 'boolean'
    || typeof capability.separatesComponents !== 'boolean' || typeof capability.supportsPbrTextureOutput !== 'boolean'
    || typeof capability.gpuBackend !== 'string' || typeof capability.gpuTarget !== 'string'
    || !['code_contract', 'runtime_verified', 'inference_verified'].includes(capability.evidence)
    || typeof capability.note !== 'string'
    || JSON.stringify(result.receivedReferenceAssetIds) !== JSON.stringify(expectedIds)
    || JSON.stringify(result.acceptedReferenceAssetIds) !== JSON.stringify(expectedIds)
    || JSON.stringify(result.engineInputReferenceAssetIds) !== JSON.stringify([expected.generationInputAssetId])) {
    throw new Error('O preflight diverge do conjunto de referências enviado; a operação foi bloqueada.');
  }
  return result as Studio3DMultiviewPreflightResult;
}

export async function prepareStudio3DMultiviewOperation(input: {
  item: Studio3DLibraryItem;
  assets: readonly ProjectAsset[];
  operationId: string;
  backend: Studio3DBackendId;
  mode: Studio3DBackendMode;
  generationInputAssetId?: string;
}) : Promise<{ request: Studio3DMultiviewInputRequest; preflight: Studio3DMultiviewPreflightResult; validation: Studio3DReferenceSetValidation }> {
  const { item, assets, operationId, backend, mode } = input;
  if (!/^[a-f0-9-]{36}$/i.test(operationId)) throw new Error('O identificador da operação multivista é inválido.');
  const validation = validateStudio3DReferenceSet(item, assets);
  if (!validation.valid || !validation.primaryAssetId) throw new Error(validation.errors.join(' '));
  const requestReferences = validation.selectedAssetIds.map((assetId) => {
    const metadata = studio3dReferenceMetadata(item, assetId);
    return {
      assetId,
      perspective: metadata.perspective,
      purpose: metadata.purpose,
      priority: metadata.priority,
      selectedForProcessing: true as const,
      ...(metadata.camera ? { camera: { ...metadata.camera } } : {}),
    };
  });
  const inputAssetId = input.generationInputAssetId ?? validation.primaryAssetId;
  const request: Studio3DMultiviewInputRequest = {
    schemaVersion: 'normandy.studio3d.multiview-input.v1',
    operationId,
    projectId: item.projectAssociation ?? item.id,
    studio3DItemId: item.id,
    projectAssociation: item.projectAssociation,
    primaryReferenceAssetId: validation.primaryAssetId,
    generationInputAssetId: inputAssetId,
    references: requestReferences,
    backend,
    mode,
    outputPreferences: {
      format: 'glb',
      includeTextures: mode !== 'geometry_only',
      includePbr: backend === 'trellis_cpp' && mode === 'full',
      preserveGeometry: false,
    },
  };
  const raw: unknown = await invoke('studio3d_multiview_preflight', { request });
  const preflight = parseMultiviewPreflight(raw, request);
  return { request, preflight, validation };
}

function finiteVector(value: unknown, length: 3 | 4): value is number[] {
  return Array.isArray(value) && value.length === length && value.every((coordinate) => typeof coordinate === 'number'
    && Number.isFinite(coordinate) && Math.abs(coordinate) <= 1_000_000);
}

function onlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function unitVector(value: unknown): value is number[] {
  return finiteVector(value, 3) && Math.abs(Math.hypot(...value) - 1) <= 0.001;
}

function validGeometryNodeBounds(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (!isRecord(value) || !onlyKeys(value, ['min', 'max'])
    || !finiteVector(value.min, 3) || !finiteVector(value.max, 3)) return false;
  const minimum = value.min;
  const maximum = value.max;
  return minimum.every((coordinate, axis) => coordinate <= maximum[axis]!);
}

function validMechanicalBounds(value: unknown): boolean {
  if (!isRecord(value) || !onlyKeys(value, ['min', 'max', 'tolerance'])
    || !finiteVector(value.min, 3) || !finiteVector(value.max, 3) || !finiteVector(value.tolerance, 3)) return false;
  const minimum = value.min;
  const maximum = value.max;
  const tolerance = value.tolerance;
  return minimum.every((min, axis) => min < maximum[axis]!
    && tolerance[axis]! >= 0 && tolerance[axis]! <= 2);
}

/** Strict schema for read-only, meter-based profiles expressed in the selected GLB model frame. */
export function validateStudio3DMechanicalProfile(value: unknown): value is Studio3DMechanicalProfile {
  if (!isRecord(value) || !onlyKeys(value, [
    'schemaVersion', 'profileId', 'name', 'version', 'coordinateSystem', 'vehicleBounds', 'requiredClearance', 'wheelMounts',
  ]) || value.schemaVersion !== 1
    || typeof value.profileId !== 'string' || !/^[a-zA-Z0-9_.:-]{1,100}$/.test(value.profileId)
    || typeof value.name !== 'string' || !value.name.trim() || value.name.length > 120
    || typeof value.version !== 'string' || !value.version.trim() || value.version.length > 50
    || !isRecord(value.coordinateSystem) || !onlyKeys(value.coordinateSystem, ['frame', 'units', 'upAxis', 'forwardAxis'])
    || value.coordinateSystem.frame !== 'glb_model_local' || value.coordinateSystem.units !== 'm'
    || value.coordinateSystem.upAxis !== 'Y'
    || !['X', '-X', 'Z', '-Z'].includes(String(value.coordinateSystem.forwardAxis))
    || !validMechanicalBounds(value.vehicleBounds)
    || typeof value.requiredClearance !== 'number' || !Number.isFinite(value.requiredClearance)
    || value.requiredClearance < 0 || value.requiredClearance > 1
    || !Array.isArray(value.wheelMounts) || value.wheelMounts.length < 1 || value.wheelMounts.length > 32) return false;

  const mountIds = new Set<string>();
  for (const mount of value.wheelMounts) {
    if (!isRecord(mount) || !onlyKeys(mount, [
      'id', 'name', 'wheelCenter', 'axleAxis', 'suspensionAxis', 'compressionTravel', 'extensionTravel',
      'centerTolerance', 'pivotTolerance', 'axisToleranceDegrees',
    ]) || typeof mount.id !== 'string' || !/^[a-zA-Z0-9_.:-]{1,100}$/.test(mount.id)
      || mountIds.has(mount.id) || typeof mount.name !== 'string' || !mount.name.trim() || mount.name.length > 120
      || !finiteVector(mount.wheelCenter, 3) || !unitVector(mount.axleAxis) || !unitVector(mount.suspensionAxis)
      || typeof mount.compressionTravel !== 'number' || !Number.isFinite(mount.compressionTravel)
      || typeof mount.extensionTravel !== 'number' || !Number.isFinite(mount.extensionTravel)
      || mount.compressionTravel < 0 || mount.compressionTravel > 5
      || mount.extensionTravel < 0 || mount.extensionTravel > 5
      || (mount.compressionTravel === 0 && mount.extensionTravel === 0)
      || typeof mount.centerTolerance !== 'number' || !Number.isFinite(mount.centerTolerance)
      || mount.centerTolerance < 0 || mount.centerTolerance > 1
      || typeof mount.pivotTolerance !== 'number' || !Number.isFinite(mount.pivotTolerance)
      || mount.pivotTolerance < 0 || mount.pivotTolerance > 1
      || typeof mount.axisToleranceDegrees !== 'number' || !Number.isFinite(mount.axisToleranceDegrees)
      || mount.axisToleranceDegrees < 0 || mount.axisToleranceDegrees > 45) return false;
    mountIds.add(mount.id);
  }
  return true;
}

export function validateStudio3DMechanicalPreparation(value: unknown): value is Studio3DMechanicalPreparation {
  if (!isRecord(value) || !onlyKeys(value, ['profileId', 'profileName', 'profileVersion', 'profileSha256', 'wheelMountAssignments', 'savedAt'])
    || typeof value.profileId !== 'string' || !/^[a-zA-Z0-9_.:-]{1,100}$/.test(value.profileId)
    || typeof value.profileName !== 'string' || !value.profileName.trim() || value.profileName.length > 120
    || typeof value.profileVersion !== 'string' || !value.profileVersion.trim() || value.profileVersion.length > 50
    || typeof value.profileSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(value.profileSha256)
    || !isRecord(value.wheelMountAssignments) || Object.keys(value.wheelMountAssignments).length > 32
    || !Number.isSafeInteger(value.savedAt)) return false;
  const componentIds = Object.keys(value.wheelMountAssignments);
  const mountIds = Object.values(value.wheelMountAssignments);
  return componentIds.every((id) => /^[a-zA-Z0-9_.:-]{1,100}$/.test(id))
    && mountIds.every((id) => typeof id === 'string' && /^[a-zA-Z0-9_.:-]{1,100}$/.test(id))
    && new Set(mountIds).size === mountIds.length;
}

function validRiggingMetadata(value: unknown): boolean {
  if (value === undefined) return true;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const rigging = value as Record<string, unknown>;
  const optionalId = (id: unknown) => id === null || (typeof id === 'string' && /^[a-zA-Z0-9_.:-]{1,100}$/.test(id));
  const limits = rigging.motionLimits;
  const validLimits = limits === null || (isRecord(limits)
    && typeof limits.minimum === 'number' && Number.isFinite(limits.minimum) && Math.abs(limits.minimum) <= 1_000_000
    && typeof limits.maximum === 'number' && Number.isFinite(limits.maximum) && Math.abs(limits.maximum) <= 1_000_000
    && limits.minimum <= limits.maximum && ['radians', 'degrees', 'meters', 'custom'].includes(String(limits.unit)));
  return optionalId(rigging.skeletonId) && optionalId(rigging.boneName) && optionalId(rigging.parentBoneId)
    && ['fixed', 'hinge', 'ball', 'slider', 'custom'].includes(String(rigging.jointType))
    && Number.isSafeInteger(rigging.degreesOfFreedom) && (rigging.degreesOfFreedom as number) >= 0
    && (rigging.degreesOfFreedom as number) <= 6 && validLimits
    && Array.isArray(rigging.weightGroupNames) && rigging.weightGroupNames.length <= 100
    && rigging.weightGroupNames.every((name) => typeof name === 'string' && name.length > 0 && name.length <= 100)
    && new Set(rigging.weightGroupNames).size === rigging.weightGroupNames.length;
}

export function validateStudio3DComponentDefinitions(value: unknown): value is Studio3DComponentDefinition[] {
  if (!Array.isArray(value) || value.length > 500) return false;
  const components = value as Partial<Studio3DComponentDefinition>[];
  const ids = new Set<string>();
  for (const component of components) {
    if (!component || typeof component.id !== 'string' || !/^[a-zA-Z0-9_.:-]{1,100}$/.test(component.id)
      || ids.has(component.id) || typeof component.name !== 'string' || !component.name.trim() || component.name.length > 120
      || !STUDIO3D_COMPONENT_TYPES.includes(component.componentType as Studio3DComponentType)
      || !(component.parentComponentId === null || typeof component.parentComponentId === 'string')
      || !Array.isArray(component.geometryNodeIds) || component.geometryNodeIds.length > 10_000
      || !component.geometryNodeIds.every((id) => typeof id === 'string' && id.length <= 200)
      || !Array.isArray(component.materialIds) || component.materialIds.length > 1_000
      || !component.materialIds.every((id) => typeof id === 'string' && id.length <= 200)
      || component.coordinateSpace !== 'parent_local'
      || component.geometryOriginSpace !== 'model_local'
      || !finiteVector(component.geometryOrigin, 3) || !finiteVector(component.position, 3)
      || !finiteVector(component.orientationQuaternion, 4) || !finiteVector(component.scale, 3)
      || component.scale.some((scale) => scale < 1e-5 || scale > 1e5)
      || component.pivotSpace !== 'component_local' || !finiteVector(component.pivot, 3)
      || component.movementAxisSpace !== 'component_local'
      || !['fixed', 'rotation', 'translation', 'custom'].includes(component.motionType as string)
      || !(component.movementAxis === null || finiteVector(component.movementAxis, 3))
      || !validRiggingMetadata(component.rigging)) return false;
    const quaternionMagnitude = Math.hypot(...component.orientationQuaternion);
    if (quaternionMagnitude < 0.99 || quaternionMagnitude > 1.01
      || (component.movementAxis && Math.hypot(...component.movementAxis) < 1e-8)
      || (component.motionType !== 'fixed' && component.movementAxis === null)) return false;
    ids.add(component.id);
  }
  if (components.some((component) => component.parentComponentId && !ids.has(component.parentComponentId))) return false;
  const parentById = new Map(components.map((component) => [component.id!, component.parentComponentId ?? null]));
  for (const id of ids) {
    const visited = new Set<string>();
    let current: string | null = id;
    while (current) {
      if (visited.has(current)) return false;
      visited.add(current);
      current = parentById.get(current) ?? null;
    }
  }
  return true;
}

/** Strict binding validation for editable GLB components; structural metadata alone is insufficient. */
export function validateStudio3DComponentBindings(
  value: unknown,
  sceneNodes: readonly Studio3DGeometryNodeBinding[],
  expectedAssetId?: string,
): value is Studio3DComponentDefinition[] {
  if (!validateStudio3DComponentDefinitions(value)) return false;
  if (sceneNodes.length > 100_000) return false;
  const totalGeometryBindings = value.reduce((count, component) => count + component.geometryNodeIds.length, 0);
  if (totalGeometryBindings > 10_000) return false;
  const nodesById = new Map(sceneNodes.map((node) => [node.id, node]));
  if (nodesById.size !== sceneNodes.length || sceneNodes.some((node) => !(node.assetId === null || /^[a-f0-9]{64}$/i.test(node.assetId))
    || (expectedAssetId !== undefined && node.assetId?.toLowerCase() !== expectedAssetId.toLowerCase())
    || !/^[a-zA-Z0-9_.:/-]{1,200}$/.test(node.id)
    || typeof node.name !== 'string' || node.name.length > 120 || typeof node.assignable !== 'boolean'
    || !(node.parentNodeId === null || nodesById.has(node.parentNodeId))
    || (node.reason !== undefined && (typeof node.reason !== 'string' || node.reason.length > 300))
    || !(node.center === null || finiteVector(node.center, 3))
    || !validGeometryNodeBounds(node.bounds)
    || (node.assignable && (node.center === null || (node.bounds !== undefined && node.bounds === null))))) return false;
  for (const node of sceneNodes) {
    const visited = new Set<string>([node.id]);
    let parentNodeId = node.parentNodeId;
    while (parentNodeId) {
      if (visited.has(parentNodeId)) return false;
      visited.add(parentNodeId);
      parentNodeId = nodesById.get(parentNodeId)?.parentNodeId ?? null;
    }
  }
  const assignedTo = new Map<string, string>();
  for (const component of value) {
    if (component.geometryNodeIds.length === 0) return false;
    for (const nodeId of component.geometryNodeIds) {
      const node = nodesById.get(nodeId);
      if (!node?.assignable || assignedTo.has(nodeId)) return false;
      assignedTo.set(nodeId, component.id);
    }
  }
  for (const nodeId of assignedTo.keys()) {
    let parentNodeId = nodesById.get(nodeId)?.parentNodeId ?? null;
    const visited = new Set<string>([nodeId]);
    while (parentNodeId) {
      if (assignedTo.has(parentNodeId)) return false;
      if (visited.has(parentNodeId)) return false;
      visited.add(parentNodeId);
      parentNodeId = nodesById.get(parentNodeId)?.parentNodeId ?? null;
    }
  }
  return true;
}
