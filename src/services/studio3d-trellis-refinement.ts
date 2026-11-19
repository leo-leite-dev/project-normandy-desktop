import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { Studio3DGenerationMode } from './studio3d-trellis';

export interface Studio3DRefinementSource {
  sourceOperationId: string;
  referenceAssetId: string;
  referenceFilename: string;
  generationMode: Studio3DGenerationMode;
  generationResolution: number;
  sourceGlbSha256: string;
  sourceGlbBytes: number;
  sourceVertices: number;
  sourceTriangles: number;
  sourcePlyBytes: number;
  completedAt: number;
}

export interface Studio3DRefinementMetrics {
  sourceVertices: number;
  sourceTriangles: number;
  vertices: number;
  triangles: number;
  bytes: number;
  sha256: string;
  connectedParts: number | null;
  boundaryEdges: number | null;
  nonManifoldEdges: number | null;
  degenerateTriangles: number | null;
  topologyAnalysis: 'complete' | 'limit_exceeded';
  silhouetteIou: Record<'front' | 'side' | 'top' | 'perspective', Studio3DRefinementSilhouette>;
  blenderExportTriangleDifference: number;
  withinViewerFileLimit: boolean;
  withinViewerTopologyLimit: boolean;
}

export interface Studio3DRefinementSilhouette {
  referencePixels: number;
  candidatePixels: number;
  intersectionOverUnion: number;
  referenceBounds: number[];
  candidateBounds: number[];
}

export interface Studio3DRefinementProgress {
  operationId: string;
  sourceOperationId: string;
  stage: string;
  message: string;
  completed: number | null;
  total: number | null;
  logsDirectory: string;
}

export interface Studio3DRefinementCompleted {
  operationId: string;
  sourceOperationId: string;
  referenceAssetId: string;
  outputPath: string;
  logsDirectory: string;
  resultLabel: 'Geometria refinada — aguardando revisão';
  metrics: Studio3DRefinementMetrics;
  provenance: Record<string, unknown>;
  warnings: string[];
}

export interface Studio3DRefinementFailed {
  operationId: string;
  sourceOperationId: string;
  logsDirectory: string;
  stage: string;
  error: string;
  cancelled: boolean;
  timedOut: boolean;
}

export type Studio3DRefinementSnapshot =
  | { status: 'running'; result: Studio3DRefinementProgress }
  | { status: 'completed'; result: Studio3DRefinementCompleted }
  | { status: 'failed'; result: Studio3DRefinementFailed };

export interface Studio3DRefinementPreview extends Omit<Studio3DRefinementCompleted, 'outputPath' | 'logsDirectory' | 'referenceAssetId'> {
  filename: 'generated-refined-geometry-only.glb';
  mime: 'model/gltf-binary';
  size: number;
  sha256: string;
  dataUrl: string;
}

export type Studio3DGeometryReviewDecision = 'approved_visual_for_texturing' | 'adjustments_requested' | 'rejected';

export interface Studio3DGeometryReviewEntry {
  decision: Studio3DGeometryReviewDecision;
  reviewedAt: number;
  notes: string;
  geometrySha256: string;
}

export interface Studio3DGeometryReviewState {
  history: Studio3DGeometryReviewEntry[];
  approvedSnapshotSha256: string | null;
  registeredAssetId: string | null;
  registeredItemId: string | null;
  registeredAt: number | null;
}

export interface Studio3DRefinementReviewSummary {
  operationId: string;
  sourceOperationId: string;
  referenceAssetId: string;
  referenceFilename: string;
  sourceGlbSha256: string;
  resultLabel: string;
  metrics: Studio3DRefinementMetrics;
  warnings: string[];
  review: Studio3DGeometryReviewState;
}

export interface Studio3DRefinementSourcePreview {
  operationId: string;
  sourceOperationId: string;
  filename: 'generated-original-copy.glb';
  mime: 'model/gltf-binary';
  size: number;
  sha256: string;
  dataUrl: string;
}

export interface Studio3DApprovedGeometryFile {
  operationId: string;
  sourceOperationId: string;
  filename: 'generated-refined-geometry-only.approved.glb';
  mime: 'model/gltf-binary';
  size: number;
  sha256: string;
  dataUrl: string;
  approvedAt: number;
}

type RecordValue = Record<string, unknown>;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/i;
const MAX_PREVIEW_BYTES = 64 * 1024 * 1024;

function isRecord(value: unknown): value is RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function safeString(value: unknown, limit = 32_768): value is string {
  return typeof value === 'string' && value.length <= limit && !/[\u0000-\u001f\u007f]/.test(value);
}

function safeReviewNotes(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 2_000
    && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
}

function safeCount(value: unknown, max = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max;
}

function optionalCount(value: unknown): value is number | null {
  return value === null || safeCount(value);
}

function parseSource(value: unknown): Studio3DRefinementSource {
  if (!isRecord(value) || typeof value.sourceOperationId !== 'string' || !UUID.test(value.sourceOperationId)
    || typeof value.referenceAssetId !== 'string' || !SHA256.test(value.referenceAssetId)
    || !safeString(value.referenceFilename, 180)
    || !(value.generationMode === 'full' || value.generationMode === 'geometry_only')
    || !safeCount(value.generationResolution) || !safeString(value.sourceGlbSha256, 64) || !SHA256.test(value.sourceGlbSha256)
    || !safeCount(value.sourceGlbBytes, MAX_PREVIEW_BYTES * 2) || !safeCount(value.sourceVertices)
    || !safeCount(value.sourceTriangles) || !safeCount(value.sourcePlyBytes, 256 * 1024 * 1024)
    || !safeCount(value.completedAt)) {
    throw new Error('A lista de fontes de geometria TRELLIS está malformada.');
  }
  return value as unknown as Studio3DRefinementSource;
}

function parseMetrics(value: unknown): Studio3DRefinementMetrics {
  if (!isRecord(value) || !safeCount(value.sourceVertices) || !safeCount(value.sourceTriangles)
    || !safeCount(value.vertices) || !safeCount(value.triangles) || !safeCount(value.bytes, MAX_PREVIEW_BYTES)
    || typeof value.sha256 !== 'string' || !SHA256.test(value.sha256)
    || !optionalCount(value.connectedParts) || !optionalCount(value.boundaryEdges)
    || !optionalCount(value.nonManifoldEdges) || !optionalCount(value.degenerateTriangles)
    || !(value.topologyAnalysis === 'complete' || value.topologyAnalysis === 'limit_exceeded')
    || typeof value.blenderExportTriangleDifference !== 'number' || !Number.isSafeInteger(value.blenderExportTriangleDifference)
    || typeof value.withinViewerFileLimit !== 'boolean' || typeof value.withinViewerTopologyLimit !== 'boolean') {
    throw new Error('As métricas da geometria refinada estão malformadas.');
  }
  const silhouetteIou = value.silhouetteIou;
  const isBounds = (bounds: unknown): bounds is number[] => Array.isArray(bounds) && bounds.length === 4
    && bounds.every((coordinate) => safeCount(coordinate, 960));
  if (!isRecord(silhouetteIou)
    || !(['front', 'side', 'top', 'perspective'] as const).every((view) => {
      const silhouette = silhouetteIou[view];
      return isRecord(silhouette) && safeCount(silhouette.referencePixels, 960 * 720)
        && safeCount(silhouette.candidatePixels, 960 * 720)
        && typeof silhouette.intersectionOverUnion === 'number'
        && Number.isFinite(silhouette.intersectionOverUnion)
        && silhouette.intersectionOverUnion >= 0 && silhouette.intersectionOverUnion <= 1
        && isBounds(silhouette.referenceBounds) && isBounds(silhouette.candidateBounds);
    })) {
    throw new Error('As métricas de silhueta da geometria refinada estão malformadas.');
  }
  return value as unknown as Studio3DRefinementMetrics;
}

function parseCompleted(value: unknown): Studio3DRefinementCompleted {
  if (!isRecord(value) || typeof value.operationId !== 'string' || !UUID.test(value.operationId)
    || typeof value.sourceOperationId !== 'string' || !UUID.test(value.sourceOperationId)
    || !safeString(value.outputPath) || !safeString(value.logsDirectory)
    || value.resultLabel !== 'Geometria refinada — aguardando revisão'
    || !isRecord(value.provenance) || !Array.isArray(value.warnings) || value.warnings.length > 32
    || !value.warnings.every((warning) => safeString(warning, 500))) {
    throw new Error('O evento de conclusão do refinamento está malformado.');
  }
  return { ...value, metrics: parseMetrics(value.metrics) } as unknown as Studio3DRefinementCompleted;
}

function parseSnapshot(value: unknown): Studio3DRefinementSnapshot | null {
  if (value === null) return null;
  if (!isRecord(value) || !isRecord(value.result)) throw new Error('O status do refinamento está malformado.');
  if (value.status === 'running') {
    const progress = value.result;
    if (typeof progress.operationId !== 'string' || !UUID.test(progress.operationId)
      || typeof progress.sourceOperationId !== 'string' || !UUID.test(progress.sourceOperationId)
      || !safeString(progress.stage, 80) || !safeString(progress.message, 500)
      || !optionalCount(progress.completed) || !optionalCount(progress.total) || !safeString(progress.logsDirectory)) {
      throw new Error('O progresso do refinamento está malformado.');
    }
    return { status: 'running', result: progress as unknown as Studio3DRefinementProgress };
  }
  if (value.status === 'completed') return { status: 'completed', result: parseCompleted(value.result) };
  if (value.status === 'failed') {
    const failure = value.result;
    if (typeof failure.operationId !== 'string' || !UUID.test(failure.operationId)
      || typeof failure.sourceOperationId !== 'string' || !UUID.test(failure.sourceOperationId)
      || !safeString(failure.logsDirectory) || !safeString(failure.stage, 80) || !safeString(failure.error, 2_000)
      || typeof failure.cancelled !== 'boolean' || typeof failure.timedOut !== 'boolean') {
      throw new Error('O erro de refinamento está malformado.');
    }
    return { status: 'failed', result: failure as unknown as Studio3DRefinementFailed };
  }
  throw new Error('O refinamento retornou um estado desconhecido.');
}

function parsePreview(value: unknown): Studio3DRefinementPreview {
  if (!isRecord(value) || value.filename !== 'generated-refined-geometry-only.glb'
    || value.mime !== 'model/gltf-binary' || !safeCount(value.size, MAX_PREVIEW_BYTES)
    || typeof value.sha256 !== 'string' || !SHA256.test(value.sha256)
    || typeof value.dataUrl !== 'string' || !value.dataUrl.startsWith('data:model/gltf-binary;base64,')
    || value.dataUrl.length > Math.ceil(MAX_PREVIEW_BYTES * 4 / 3) + 64
    || typeof value.operationId !== 'string' || !UUID.test(value.operationId)
    || typeof value.sourceOperationId !== 'string' || !UUID.test(value.sourceOperationId)
    || value.resultLabel !== 'Geometria refinada — aguardando revisão'
    || !isRecord(value.provenance) || !Array.isArray(value.warnings) || value.warnings.length > 32
    || !value.warnings.every((warning) => safeString(warning, 500))) {
    throw new Error('O GLB de pré-visualização não passou na validação de tipo/tamanho.');
  }
  return {
    operationId: value.operationId,
    sourceOperationId: value.sourceOperationId,
    filename: value.filename,
    mime: value.mime,
    size: value.size,
    sha256: value.sha256,
    dataUrl: value.dataUrl,
    resultLabel: value.resultLabel,
    metrics: parseMetrics(value.metrics),
    provenance: value.provenance,
    warnings: value.warnings,
  };
}

function parseReviewState(value: unknown): Studio3DGeometryReviewState {
  const decisions: readonly Studio3DGeometryReviewDecision[] = ['approved_visual_for_texturing', 'adjustments_requested', 'rejected'];
  if (!isRecord(value) || !Array.isArray(value.history) || value.history.length > 100
    || !(value.approvedSnapshotSha256 === null || (typeof value.approvedSnapshotSha256 === 'string' && SHA256.test(value.approvedSnapshotSha256)))
    || !(value.registeredAssetId === null || (typeof value.registeredAssetId === 'string' && SHA256.test(value.registeredAssetId)))
    || !(value.registeredItemId === null || (typeof value.registeredItemId === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value.registeredItemId)))
    || !(value.registeredAt === null || safeCount(value.registeredAt))) {
    throw new Error('O registro persistido da revisão geométrica está malformado.');
  }
  const history = value.history.map((entry): Studio3DGeometryReviewEntry => {
    if (!isRecord(entry) || !decisions.includes(entry.decision as Studio3DGeometryReviewDecision)
      || !safeCount(entry.reviewedAt) || !safeReviewNotes(entry.notes)
      || typeof entry.geometrySha256 !== 'string' || !SHA256.test(entry.geometrySha256)) {
      throw new Error('Uma decisão no histórico de revisão geométrica está malformada.');
    }
    return entry as unknown as Studio3DGeometryReviewEntry;
  });
  const hasApproval = history.some((entry) => entry.decision === 'approved_visual_for_texturing');
  if ((value.approvedSnapshotSha256 !== null) !== hasApproval
    || (value.registeredAssetId !== null) !== (value.registeredItemId !== null)
    || (value.registeredAssetId !== null) !== (value.registeredAt !== null)
    || (value.registeredAssetId !== null && value.registeredAssetId !== value.approvedSnapshotSha256)) {
    throw new Error('A aprovação, o snapshot e o vínculo de biblioteca não correspondem ao histórico.');
  }
  return {
    history,
    approvedSnapshotSha256: value.approvedSnapshotSha256 as string | null,
    registeredAssetId: value.registeredAssetId as string | null,
    registeredItemId: value.registeredItemId as string | null,
    registeredAt: value.registeredAt as number | null,
  };
}

function parseReviewSummary(value: unknown): Studio3DRefinementReviewSummary {
  if (!isRecord(value) || typeof value.operationId !== 'string' || !UUID.test(value.operationId)
    || typeof value.sourceOperationId !== 'string' || !UUID.test(value.sourceOperationId)
    || typeof value.referenceAssetId !== 'string' || !SHA256.test(value.referenceAssetId)
    || !safeString(value.referenceFilename, 180) || typeof value.sourceGlbSha256 !== 'string' || !SHA256.test(value.sourceGlbSha256)
    || value.resultLabel !== 'Geometria refinada — aguardando revisão'
    || !Array.isArray(value.warnings) || value.warnings.length > 32 || !value.warnings.every((warning) => safeString(warning, 500))) {
    throw new Error('O resumo de uma geometria para revisão está malformado.');
  }
  return {
    operationId: value.operationId,
    sourceOperationId: value.sourceOperationId,
    referenceAssetId: value.referenceAssetId,
    referenceFilename: value.referenceFilename,
    sourceGlbSha256: value.sourceGlbSha256,
    resultLabel: value.resultLabel,
    metrics: parseMetrics(value.metrics),
    warnings: value.warnings,
    review: parseReviewState(value.review),
  };
}

function parseSourcePreview(value: unknown): Studio3DRefinementSourcePreview {
  if (!isRecord(value) || typeof value.operationId !== 'string' || !UUID.test(value.operationId)
    || typeof value.sourceOperationId !== 'string' || !UUID.test(value.sourceOperationId)
    || value.filename !== 'generated-original-copy.glb' || value.mime !== 'model/gltf-binary'
    || !safeCount(value.size, MAX_PREVIEW_BYTES) || typeof value.sha256 !== 'string' || !SHA256.test(value.sha256)
    || typeof value.dataUrl !== 'string' || !value.dataUrl.startsWith('data:model/gltf-binary;base64,')
    || value.dataUrl.length > Math.ceil(MAX_PREVIEW_BYTES * 4 / 3) + 64) {
    throw new Error('A geometria anterior não passou na validação de tipo, hash e tamanho.');
  }
  return value as unknown as Studio3DRefinementSourcePreview;
}

function parseApprovedGeometry(value: unknown): Studio3DApprovedGeometryFile {
  if (!isRecord(value) || typeof value.operationId !== 'string' || !UUID.test(value.operationId)
    || typeof value.sourceOperationId !== 'string' || !UUID.test(value.sourceOperationId)
    || value.filename !== 'generated-refined-geometry-only.approved.glb' || value.mime !== 'model/gltf-binary'
    || !safeCount(value.size, MAX_PREVIEW_BYTES) || typeof value.sha256 !== 'string' || !SHA256.test(value.sha256)
    || !safeCount(value.approvedAt) || typeof value.dataUrl !== 'string'
    || !value.dataUrl.startsWith('data:model/gltf-binary;base64,')
    || value.dataUrl.length > Math.ceil(MAX_PREVIEW_BYTES * 4 / 3) + 64) {
    throw new Error('O snapshot imutável aprovado não passou na validação de tipo, hash e tamanho.');
  }
  return value as unknown as Studio3DApprovedGeometryFile;
}

export const studio3dTrellisRefinement = {
  async sources(): Promise<Studio3DRefinementSource[]> {
    const value: unknown = await invoke('studio3d_trellis_refinement_sources');
    if (!Array.isArray(value) || value.length > 50) throw new Error('A lista de fontes de geometria TRELLIS excede o limite.');
    return value.map(parseSource);
  },
  start(operationId: string, sourceOperationId: string): Promise<string> {
    return invoke('studio3d_trellis_refinement_start', { operationId, sourceOperationId });
  },
  cancel(operationId: string): Promise<boolean> {
    return invoke('studio3d_trellis_refinement_cancel', { operationId });
  },
  async status(operationId: string): Promise<Studio3DRefinementSnapshot | null> {
    const value: unknown = await invoke('studio3d_trellis_refinement_status', { operationId });
    return parseSnapshot(value);
  },
  async readResult(operationId: string): Promise<Studio3DRefinementPreview> {
    const value: unknown = await invoke('studio3d_trellis_refinement_read_result', { operationId });
    return parsePreview(value);
  },
  async reviews(): Promise<Studio3DRefinementReviewSummary[]> {
    const value: unknown = await invoke('studio3d_trellis_refinement_reviews');
    if (!Array.isArray(value) || value.length > 50) throw new Error('A lista de revisões geométricas excede o limite.');
    return value.map(parseReviewSummary);
  },
  async review(operationId: string, decision: Studio3DGeometryReviewDecision, notes: string): Promise<Studio3DGeometryReviewState> {
    if (!UUID.test(operationId) || notes.length > 2_000 || !['approved_visual_for_texturing', 'adjustments_requested', 'rejected'].includes(decision)) {
      throw new Error('A decisão ou as observações da revisão geométrica são inválidas.');
    }
    const value: unknown = await invoke('studio3d_trellis_refinement_review', { operationId, decision, notes });
    return parseReviewState(value);
  },
  async readSource(operationId: string): Promise<Studio3DRefinementSourcePreview> {
    const value: unknown = await invoke('studio3d_trellis_refinement_read_source', { operationId });
    return parseSourcePreview(value);
  },
  async readApproved(operationId: string): Promise<Studio3DApprovedGeometryFile> {
    const value: unknown = await invoke('studio3d_trellis_refinement_read_approved', { operationId });
    return parseApprovedGeometry(value);
  },
  async markRegistered(operationId: string, assetId: string, itemId: string): Promise<Studio3DGeometryReviewState> {
    if (!UUID.test(operationId) || !SHA256.test(assetId) || !/^[a-zA-Z0-9_-]{1,100}$/.test(itemId)) {
      throw new Error('O vínculo confirmado da geometria refinada é inválido.');
    }
    const value: unknown = await invoke('studio3d_trellis_refinement_mark_registered', { operationId, assetId, itemId });
    return parseReviewState(value);
  },
  listen(onProgress: (progress: Studio3DRefinementProgress) => void,
    onTerminal: (snapshot: Extract<Studio3DRefinementSnapshot, { status: 'completed' | 'failed' }>) => void): Promise<() => void> {
    return Promise.all([
      listen<Studio3DRefinementProgress>('normandy:studio3d-trellis-refinement-progress', ({ payload }) => {
        const parsed = parseSnapshot({ status: 'running', result: payload });
        if (parsed?.status === 'running') onProgress(parsed.result);
      }),
      listen<Studio3DRefinementCompleted>('normandy:studio3d-trellis-refinement-completed', ({ payload }) => {
        onTerminal({ status: 'completed', result: parseCompleted(payload) });
      }),
      listen<Studio3DRefinementFailed>('normandy:studio3d-trellis-refinement-failed', ({ payload }) => {
        const parsed = parseSnapshot({ status: 'failed', result: payload });
        if (parsed?.status === 'failed') onTerminal(parsed);
      }),
    ]).then((disposers) => () => disposers.forEach((dispose) => dispose()));
  },
};
