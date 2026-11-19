import {
  bindPaintPlanComponentToFaces,
  parseStudio3DFaceProtectionCsv,
  parseValidatedPaintPlan,
  type Studio3DPaintPlanFaceBinding,
  type Studio3DPaintPlanDocument,
} from './studio3d-paint-plan-binding';
import {
  parseStudio3DMultiViewFaceEvidenceCsv,
  parseStudio3DRawSemanticVotesCsv,
} from './studio3d-topology-evidence';
import type { Studio3DTopologyFaceEvidence } from './studio3d-face-topology';

interface StageTargetGeometry {
  libraryItemId: string;
  itemName: string;
  version: number;
  assetId: string;
  sha256: string;
  geometryFingerprint: string;
  copyPath: string;
  meshCount: number;
  meshFaceCounts: number[];
  primitiveCount: number;
  faceCount: number;
}

interface StageDetectorEvidence {
  schemaVersion: string;
  path: string;
  sha256: string;
  sourceGeometrySha256: string;
  meshCount: number;
  meshFaceCounts: number[];
  faceCount: number;
}

interface StageAuxiliaryFaceEvidence {
  schemaVersion: string;
  path: string;
  sha256: string;
  sourceGeometrySha256: string;
  meshCount: number;
  meshFaceCounts: number[];
  faceCount: number;
}

interface StageComponentBinding {
  componentId: string;
  semanticLocation: string;
  bindingEvidence: string;
  requiresHumanConfirmation: boolean;
}

interface StageBindingRequest {
  schemaVersion: 'normandy.paint-binding-request.v1';
  sourcePlanPath: string;
  sourcePlanSha256: string;
  targetGeometry: StageTargetGeometry;
  detectorEvidence: StageDetectorEvidence;
  semanticVotesEvidence: StageAuxiliaryFaceEvidence;
  multiViewEvidence: StageAuxiliaryFaceEvidence;
  componentBindings: StageComponentBinding[];
  previewOnly: true;
  paintAuthorization: 'not_authorized';
  paintExecuted: false;
  bakeExecuted: false;
  finalExportExecuted: false;
}

export interface Studio3DPaintPlanStagePreview {
  plan: Studio3DPaintPlanDocument;
  binding: Studio3DPaintPlanFaceBinding;
  model: { filename: string; mime: 'model/gltf-binary'; dataUrl: string; assetId: string };
  planSha256: string;
  targetV3Sha256: string;
  detectorCsvSha256: string;
  topologyEvidence: Studio3DTopologyFaceEvidence;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function stagePath(value: unknown, context: string): string {
  if (typeof value !== 'string' || !value.startsWith('references/normandy-5b-ai-paint/staging/')
    || value.includes('..') || value.includes('\\') || value.length > 300) {
    throw new Error(`${context}: caminho de staging inválido.`);
  }
  return `/${value}`;
}

async function readStageText(path: string): Promise<string> {
  const response = await fetch(path, { cache: 'no-store' });
  if (!response.ok) throw new Error(`Não foi possível ler o recurso de staging (${response.status}): ${path}`);
  return response.text();
}

async function readStageBytes(path: string): Promise<ArrayBuffer> {
  const response = await fetch(path, { cache: 'no-store' });
  if (!response.ok) throw new Error(`Não foi possível ler o GLB de staging (${response.status}).`);
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength < 12 || bytes.byteLength > 64 * 1024 * 1024) throw new Error('A cópia GLB de staging está vazia ou excede 64 MiB.');
  return bytes;
}

async function sha256Hex(bytes: BufferSource): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error('WebCrypto indisponível; não é possível verificar SHA-256 no preview.');
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('');
}

function bufferToDataUrl(bytes: ArrayBuffer, mime: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Não foi possível preparar a cópia isolada do GLB para visualização.'));
    reader.onload = () => typeof reader.result === 'string'
      ? resolve(reader.result)
      : reject(new Error('A cópia isolada do GLB não foi convertida em data URL.'));
    reader.readAsDataURL(new Blob([bytes], { type: mime }));
  });
}

function parseBindingRequest(value: unknown): StageBindingRequest {
  const root = asRecord(value);
  if (!root || root.schemaVersion !== 'normandy.paint-binding-request.v1' || root.previewOnly !== true
    || root.paintAuthorization !== 'not_authorized' || root.paintExecuted !== false || root.bakeExecuted !== false
    || root.finalExportExecuted !== false || typeof root.sourcePlanPath !== 'string'
    || typeof root.sourcePlanSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(root.sourcePlanSha256)
    || !Array.isArray(root.componentBindings) || root.componentBindings.length !== 1) {
    throw new Error('O pedido de vínculo 5B.2.2A não passou nos gates de preview-only.');
  }
  const target = asRecord(root.targetGeometry);
  const detector = asRecord(root.detectorEvidence);
  const semanticVotes = asRecord(root.semanticVotesEvidence);
  const multiView = asRecord(root.multiViewEvidence);
  const mapping = asRecord(root.componentBindings[0]);
  const validAuxiliaryEvidence = (evidence: Record<string, unknown> | null) => Boolean(evidence
    && typeof evidence.schemaVersion === 'string' && typeof evidence.path === 'string' && typeof evidence.sha256 === 'string'
    && typeof evidence.sourceGeometrySha256 === 'string' && Number.isSafeInteger(evidence.faceCount)
    && Number.isSafeInteger(evidence.meshCount) && Array.isArray(evidence.meshFaceCounts)
    && evidence.meshFaceCounts.every((count) => Number.isSafeInteger(count) && count >= 0));
  if (!target || !detector || !mapping || !validAuxiliaryEvidence(semanticVotes) || !validAuxiliaryEvidence(multiView)
    || typeof target.libraryItemId !== 'string' || typeof target.itemName !== 'string'
    || !Number.isSafeInteger(target.version) || typeof target.assetId !== 'string' || typeof target.sha256 !== 'string'
    || typeof target.geometryFingerprint !== 'string' || !Number.isSafeInteger(target.faceCount)
    || !Number.isSafeInteger(target.meshCount) || !Array.isArray(target.meshFaceCounts)
    || typeof target.primitiveCount !== 'number' || !Number.isSafeInteger(target.primitiveCount) || target.primitiveCount <= 0
    || !target.meshFaceCounts.every((count) => Number.isSafeInteger(count) && count >= 0)
    || typeof detector.path !== 'string' || typeof detector.sha256 !== 'string'
    || typeof detector.sourceGeometrySha256 !== 'string' || !Number.isSafeInteger(detector.faceCount)
    || !Number.isSafeInteger(detector.meshCount) || !Array.isArray(detector.meshFaceCounts)
    || !detector.meshFaceCounts.every((count) => Number.isSafeInteger(count) && count >= 0)
    || typeof mapping.componentId !== 'string' || typeof mapping.semanticLocation !== 'string'
    || typeof mapping.requiresHumanConfirmation !== 'boolean') {
    throw new Error('O pedido 5B.2.2A não contém a identidade completa da geometria, evidência e vínculo semântico.');
  }
  return root as unknown as StageBindingRequest;
}

export async function loadAxelRyderV3PaintPlanPreview(): Promise<Studio3DPaintPlanStagePreview> {
  if (!import.meta.env.DEV) throw new Error('A prévia da prova 5B.2.2A só lê artefatos locais de staging em modo de desenvolvimento.');
  const requestPath = '/references/normandy-5b-ai-paint/staging/run-21-plan-geometry-binding/input/geometry-binding-request.json';
  const requestText = await readStageText(requestPath);
  let rawRequest: unknown;
  try { rawRequest = JSON.parse(requestText) as unknown; }
  catch { throw new Error('O pedido de vínculo 5B.2.2A não contém JSON válido.'); }
  const request = parseBindingRequest(rawRequest);

  const planPath = stagePath(request.sourcePlanPath, 'Plano de pintura');
  const detectorPath = stagePath(request.detectorEvidence.path, 'Evidência do detector');
  const semanticVotesPath = stagePath(request.semanticVotesEvidence.path, 'Votos semânticos 5B.1');
  const multiViewPath = stagePath(request.multiViewEvidence.path, 'Evidência multivista 5B.1.5');
  const v3Path = stagePath(request.targetGeometry.copyPath, 'Cópia V3');
  const [planText, detectorText, semanticVotesText, multiViewText, v3Bytes] = await Promise.all([
    readStageText(planPath), readStageText(detectorPath), readStageText(semanticVotesPath), readStageText(multiViewPath), readStageBytes(v3Path),
  ]);
  const [planSha256, v3Sha256, detectorCsvSha256, semanticVotesSha256, multiViewCsvSha256] = await Promise.all([
    sha256Hex(new TextEncoder().encode(planText)), sha256Hex(v3Bytes), sha256Hex(new TextEncoder().encode(detectorText)),
    sha256Hex(new TextEncoder().encode(semanticVotesText)), sha256Hex(new TextEncoder().encode(multiViewText)),
  ]);

  if (planSha256 !== request.sourcePlanSha256.toLowerCase()) {
    throw new Error('O JSON de plano real diverge do SHA-256 registrado na entrada 5B.2.2A.');
  }
  if (v3Sha256 !== request.targetGeometry.sha256.toLowerCase()
    || request.targetGeometry.assetId.toLowerCase() !== v3Sha256
    || request.detectorEvidence.sourceGeometrySha256.toLowerCase() !== v3Sha256) {
    throw new Error('A cópia V3, o Asset ID e as máscaras não têm o mesmo SHA-256; nenhum faceId será associado.');
  }
  if (detectorCsvSha256 !== request.detectorEvidence.sha256.toLowerCase()) {
    throw new Error('O SHA-256 do CSV de proteção 5B.1.1 diverge do manifesto; nenhum overlay será criado.');
  }
  if (semanticVotesSha256 !== request.semanticVotesEvidence.sha256.toLowerCase()
    || multiViewCsvSha256 !== request.multiViewEvidence.sha256.toLowerCase()) {
    throw new Error('O SHA-256 de uma evidência semântica/multivista diverge do manifesto; a proposta topológica foi bloqueada.');
  }
  if (request.detectorEvidence.faceCount !== request.targetGeometry.faceCount
    || request.detectorEvidence.meshCount !== request.targetGeometry.meshCount
    || request.targetGeometry.primitiveCount !== request.targetGeometry.meshCount
    || request.detectorEvidence.meshCount !== request.detectorEvidence.meshFaceCounts.length
    || request.targetGeometry.meshCount !== request.targetGeometry.meshFaceCounts.length
    || request.targetGeometry.meshFaceCounts.some((count, index) => count !== request.detectorEvidence.meshFaceCounts[index])
    || request.targetGeometry.meshFaceCounts.reduce((sum, count) => sum + count, 0) !== request.targetGeometry.faceCount) {
    throw new Error('A contagem de faces do detector não corresponde à versão V3 declarada.');
  }
  for (const evidence of [request.semanticVotesEvidence, request.multiViewEvidence]) {
    if (evidence.sourceGeometrySha256.toLowerCase() !== v3Sha256
      || evidence.faceCount !== request.targetGeometry.faceCount
      || evidence.meshCount !== request.targetGeometry.meshCount
      || evidence.meshFaceCounts.length !== request.targetGeometry.meshFaceCounts.length
      || evidence.meshCount !== evidence.meshFaceCounts.length
      || evidence.meshFaceCounts.some((count, meshIndex) => count !== request.targetGeometry.meshFaceCounts[meshIndex])) {
      throw new Error('Uma evidência auxiliar não está associada à mesma V3/meshFaceCounts; a proposta topológica foi bloqueada.');
    }
  }
  const plan = parseValidatedPaintPlan(planText);
  const mapping = request.componentBindings[0]!;
  const evidence = parseStudio3DFaceProtectionCsv(detectorText, v3Sha256, detectorCsvSha256, request.detectorEvidence.meshFaceCounts);
  if (evidence.faceCount !== request.targetGeometry.faceCount) throw new Error('O CSV do detector não cobre a contagem de faces da V3.');
  const rawSemantic = parseStudio3DRawSemanticVotesCsv(semanticVotesText, v3Sha256, semanticVotesSha256, request.semanticVotesEvidence.meshFaceCounts);
  const multiView = parseStudio3DMultiViewFaceEvidenceCsv(multiViewText, v3Sha256, multiViewCsvSha256, request.multiViewEvidence.meshFaceCounts);
  const binding = bindPaintPlanComponentToFaces(plan, mapping.componentId, mapping.semanticLocation, {
    libraryItemId: request.targetGeometry.libraryItemId,
    itemName: request.targetGeometry.itemName,
    version: request.targetGeometry.version,
    assetId: v3Sha256,
    sha256: v3Sha256,
    meshFaceCounts: request.targetGeometry.meshFaceCounts,
  }, evidence);

  if (!request.detectorEvidence.sha256 || !request.componentBindings[0]?.requiresHumanConfirmation || !binding.requiresHumanConfirmation) {
    throw new Error('O vínculo não manteve a revisão humana obrigatória.');
  }

  return {
    plan,
    binding,
    model: {
      filename: v3Path.split('/').at(-1) ?? 'axel-ryder-approved-v3.glb',
      mime: 'model/gltf-binary',
      dataUrl: await bufferToDataUrl(v3Bytes, 'model/gltf-binary'),
      assetId: v3Sha256,
    },
    planSha256,
    targetV3Sha256: v3Sha256,
    detectorCsvSha256,
    topologyEvidence: {
      sourceAssetSha256: v3Sha256,
      meshFaceCounts: [...request.targetGeometry.meshFaceCounts],
      engineSupportByMesh: rawSemantic.engineSupportByMesh,
      visiblePixelsByMesh: rawSemantic.visiblePixelsByMesh,
      ambiguousByMesh: rawSemantic.ambiguousByMesh,
      multiviewStateByMesh: multiView.multiviewStateByMesh,
      multiviewStrongViewsByMesh: multiView.multiviewStrongViewsByMesh,
    },
  };
}
