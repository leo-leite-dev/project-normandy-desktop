import type {
  Studio3DItemType, Studio3DLibraryItem, Studio3DModelFileLink, Studio3DModelQualityStatus,
  Studio3DModelReview, Studio3DPipelineStatus, Studio3DPurpose, Studio3DPreparedReferenceLink,
  Studio3DReferenceConcern, Studio3DReferenceView, Studio3DVisualReview,
} from '../types';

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

const itemTypes: readonly Studio3DItemType[] = ['character', 'creature', 'vehicle', 'object', 'environment', 'other'];
const purposes: readonly Studio3DPurpose[] = ['static', 'rigging', 'animation', 'concept'];
const statuses: readonly Studio3DPipelineStatus[] = ['awaiting_reference', 'ready_to_generate', 'generating', 'generated', 'failed', 'needs_review'];
const referenceViews: readonly Studio3DReferenceView[] = ['front', 'rear', 'side', 'three_quarter', 'other'];
const referenceConcerns: readonly Studio3DReferenceConcern[] = ['complex_background', 'contains_text', 'promotional_art', 'highly_stylized', 'partial_or_complex_object'];
const qualityStatuses: readonly Studio3DModelQualityStatus[] = [
  'failed', 'draft', 'improved', 'promising', 'approved_for_retopology', 'rejected_for_animation',
  'low_fidelity', 'needs_better_references', 'visually_validated', 'ready_for_future_rig',
];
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
  if (!isRecord(value) || !validAssetId(value.assetId) || !(value.source === 'imported' || value.source === 'generated')) return false;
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

function validReviewMap(value: unknown, allowedAssets: readonly string[]): value is Record<string, Studio3DModelReview> {
  return isRecord(value) && Object.keys(value).length <= MAX_ASSETS_PER_ITEM
    && Object.entries(value).every(([assetId, review]) => allowedAssets.includes(assetId)
      && isRecord(review) && qualityStatuses.includes(review.qualityStatus as Studio3DModelQualityStatus)
      && visualReviews.includes(review.visualReview as Studio3DVisualReview)
      && Number.isSafeInteger(review.reviewedAt)
      && (review.observations === undefined || (typeof review.observations === 'string' && review.observations.length <= 500)));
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
      && (file.source === 'imported' || file.source === 'generated'))
    || !(value.projectAssociation === null || (typeof value.projectAssociation === 'string' && value.projectAssociation.length <= 32_768))
    || !Number.isSafeInteger(value.createdAt) || !Number.isSafeInteger(value.updatedAt)
    || (value.lastError !== undefined && (typeof value.lastError !== 'string' || value.lastError.length > 2_000))) return null;
  const modelAssetIds = (value.modelFiles as Studio3DModelFileLink[]).map((file) => file.assetId);
  if ((value.referenceViews !== undefined && !validAssetMap(value.referenceViews, value.referenceAssetIds as string[], referenceViews))
    || (value.referenceConcerns !== undefined && !validConcernMap(value.referenceConcerns, value.referenceAssetIds as string[]))
    || (value.preparedReferences !== undefined && (!Array.isArray(value.preparedReferences)
      || value.preparedReferences.length > MAX_ASSETS_PER_ITEM
      || !value.preparedReferences.every((prepared) => validPreparedReference(prepared, value.referenceAssetIds as string[]))
      || new Set((value.preparedReferences as Studio3DPreparedReferenceLink[]).map((prepared) => prepared.assetId)).size !== value.preparedReferences.length))
    || (value.modelReviews !== undefined && !validReviewMap(value.modelReviews, modelAssetIds))) return null;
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
      status: item.modelFiles.length > 0 ? 'needs_review' : 'ready_to_generate', lastError: undefined,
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

export function setStudio3DReferenceView(itemId: string, assetId: string, view: Studio3DReferenceView): Studio3DLibraryItem {
  if (!validAssetId(assetId) || !referenceViews.includes(view)) throw new Error('Asset ID ou vista da referência 3D inválidos.');
  return updateItem(itemId, (item) => {
    if (!item.referenceAssetIds.includes(assetId)) throw new Error('A imagem não está vinculada a este item 3D.');
    return { ...item, referenceViews: { ...item.referenceViews, [assetId]: view } };
  });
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
  source: Studio3DModelFileLink['source'],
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
