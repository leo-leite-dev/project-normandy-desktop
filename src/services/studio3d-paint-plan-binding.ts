import { validatePaintPlanJson } from './paint-plan-experiment';

export const PAINT_FACE_STATE = {
  unknown: 0,
  candidate: 1,
  protected: 2,
} as const;

export const PAINT_FACE_PROTECTION_FLAG = {
  protectedCandidate: 1,
  classBoundary: 2,
  originalAmbiguous: 4,
  unobserved: 8,
  lowConfidence: 16,
} as const;

export type PaintFaceState = typeof PAINT_FACE_STATE[keyof typeof PAINT_FACE_STATE];

export interface Studio3DPaintFaceDecision {
  meshIndex: number;
  faceId: number;
  component: string;
  confidenceVoteShare: number;
  visiblePixels: number;
  protectionReasons: string[];
}

export interface Studio3DSemanticFaceEvidence {
  sourceAssetSha256: string;
  detectorCsvSha256: string;
  faceCount: number;
  meshFaceCounts: number[];
  protectionFlagsByMesh: Uint8Array[];
  decisions: Studio3DPaintFaceDecision[];
}

export interface Studio3DPaintPlanComponent {
  componentId: string;
  requestedDescription: string;
  targetRegion: {
    state: 'SELECT' | 'UNCERTAIN' | 'REJECT';
    description: string | null;
    reason: string;
    requiresConfirmation: boolean;
    preserveIfUnconfirmed: true;
  };
}

export interface Studio3DPaintPlanDocument {
  schemaVersion: 'normandy.paint-plan.v1';
  sourcePrompt: string;
  componentPlans: Studio3DPaintPlanComponent[];
  preservationPolicy: { existingDetails: string[] };
  requiresHumanApproval: true;
  paintAuthorization: 'not_authorized';
}

export interface Studio3DGeometryTarget {
  libraryItemId: string;
  itemName: string;
  version: number;
  assetId: string;
  sha256: string;
  meshFaceCounts: number[];
}

export interface Studio3DPaintProtectionDirective {
  semanticLocation: string;
  candidateFaceIds: number[];
  candidateFaces: Array<{ meshIndex: number; faceId: number }>;
  detectorReasons: string[];
  semanticLocationConfirmed: false;
  requiresHumanConfirmation: true;
  explicitlyPreservedInPlan: boolean;
}

export interface Studio3DFaceIdRange {
  start: number;
  endExclusive: number;
}

export interface Studio3DFaceIdRangesByMesh {
  meshIndex: number;
  candidate: Studio3DFaceIdRange[];
  protected: Studio3DFaceIdRange[];
  unknown: Studio3DFaceIdRange[];
}

export interface Studio3DPaintFaceVisibility {
  candidate: boolean;
  protected: boolean;
  unknown: boolean;
}

export interface Studio3DPaintFaceLayerToggles {
  candidate: boolean;
  protected: boolean;
  unknown: boolean;
  candidatesOnly: boolean;
}

export function visiblePaintFaceLayers(toggles: Studio3DPaintFaceLayerToggles): Studio3DPaintFaceVisibility {
  return {
    candidate: toggles.candidatesOnly || toggles.candidate,
    protected: !toggles.candidatesOnly && toggles.protected,
    unknown: !toggles.candidatesOnly && toggles.unknown,
  };
}

export function visiblePaintFaceIds(states: Uint8Array, visibility: Studio3DPaintFaceVisibility): Record<'candidate' | 'protected' | 'unknown', number[]> {
  const visible: Record<'candidate' | 'protected' | 'unknown', number[]> = { candidate: [], protected: [], unknown: [] };
  for (let faceId = 0; faceId < states.length; faceId += 1) {
    const state = states[faceId];
    if (state === PAINT_FACE_STATE.candidate && visibility.candidate) visible.candidate.push(faceId);
    else if (state === PAINT_FACE_STATE.protected && visibility.protected) visible.protected.push(faceId);
    else if (state === PAINT_FACE_STATE.unknown && visibility.unknown) visible.unknown.push(faceId);
  }
  return visible;
}

export interface Studio3DPaintPlanFaceBinding {
  schemaVersion: 'normandy.paint-face-binding.v1';
  planSchemaVersion: 'normandy.paint-plan.v1';
  planSourcePrompt: string;
  componentId: string;
  requestedDescription: string;
  targetRegionState: Studio3DPaintPlanComponent['targetRegion']['state'];
  semanticLocation: string;
  target: Studio3DGeometryTarget;
  detectorCsvSha256: string;
  faceCount: number;
  faceStatesByMesh: Uint8Array[];
  protectionFlagsByMesh: Uint8Array[];
  faceIdRangesByMesh: Studio3DFaceIdRangesByMesh[];
  counts: Record<'candidate' | 'protected' | 'unknown', number>;
  headlightProtection: Studio3DPaintProtectionDirective;
  requiresHumanConfirmation: true;
  paintAuthorization: 'not_authorized';
  previewOnly: true;
}

const CSV_HEADER = 'face_id,component,confidence_vote_share,visible_pixels,protection_reason_bits,protection_reasons';
const MAX_FACE_COUNT = 2_000_000;
const HEADLIGHT_REASON = 'HEADLIGHT_CANDIDATE';
const UNKNOWN_COMPONENT = 'UNKNOWN_PROTECTED';
const PROTECTED_CANDIDATE_REASONS = new Set([
  'HEADLIGHT_CANDIDATE', 'TAILLIGHT_CANDIDATE', 'GRILLE_CANDIDATE', 'BUMPER_CANDIDATE', 'EXHAUST_CANDIDATE',
]);

function faceIdRanges(states: Uint8Array, meshIndex: number): Studio3DFaceIdRangesByMesh {
  const ranges: Studio3DFaceIdRangesByMesh = { meshIndex, candidate: [], protected: [], unknown: [] };
  if (states.length === 0) return ranges;
  let start = 0;
  let activeState = states[0] ?? PAINT_FACE_STATE.unknown;
  const append = (endExclusive: number) => {
    const label = activeState === PAINT_FACE_STATE.candidate ? 'candidate'
      : activeState === PAINT_FACE_STATE.protected ? 'protected' : 'unknown';
    ranges[label].push({ start, endExclusive });
  };
  for (let faceId = 1; faceId <= states.length; faceId += 1) {
    const state = states[faceId];
    if (faceId < states.length && state === activeState) continue;
    append(faceId);
    start = faceId;
    activeState = state ?? PAINT_FACE_STATE.unknown;
  }
  return ranges;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function parseFaceDecision(line: string, lineNumber: number): Studio3DPaintFaceDecision {
  const columns = line.split(',');
  if (columns.length !== 6) throw new Error(`Linha ${lineNumber}: quantidade de colunas inválida no CSV 5B.1.1.`);
  const [faceIdText, component, confidenceText, visiblePixelsText, reasonBitsText, reasonsText] = columns;
  const faceId = Number(faceIdText);
  const confidenceVoteShare = Number(confidenceText);
  const visiblePixels = Number(visiblePixelsText);
  const reasonBits = Number(reasonBitsText);
  if (!Number.isSafeInteger(faceId) || faceId < 0 || typeof component !== 'string' || !/^[A-Z][A-Z0-9_]{0,79}$/.test(component)
    || !Number.isFinite(confidenceVoteShare) || confidenceVoteShare < 0 || confidenceVoteShare > 1
    || !Number.isSafeInteger(visiblePixels) || visiblePixels < 0
    || !Number.isSafeInteger(reasonBits) || reasonBits < 0) {
    throw new Error(`Linha ${lineNumber}: decisão por face inválida no CSV 5B.1.1.`);
  }
  return {
    meshIndex: 0,
    faceId,
    component,
    confidenceVoteShare,
    visiblePixels,
    protectionReasons: reasonsText ? reasonsText.split(';').filter(Boolean) : [],
  };
}

export function parseStudio3DFaceProtectionCsv(
  csvText: string,
  sourceAssetSha256: string,
  detectorCsvSha256: string,
  meshFaceCounts: readonly number[] = [],
): Studio3DSemanticFaceEvidence {
  if (!/^[a-f0-9]{64}$/i.test(sourceAssetSha256) || !/^[a-f0-9]{64}$/i.test(detectorCsvSha256)) {
    throw new Error('A proveniência SHA-256 da geometria ou do detector é inválida.');
  }
  const lines = csvText.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.length > 0);
  if (lines.length < 2 || lines[0] !== CSV_HEADER || lines.length - 1 > MAX_FACE_COUNT) {
    throw new Error('O CSV de decisões 5B.1.1 não corresponde ao contrato esperado ou excede o limite de faces.');
  }
  const decisions = lines.slice(1).map((line, index) => parseFaceDecision(line, index + 2));
  const resolvedMeshFaceCounts = meshFaceCounts.length > 0 ? [...meshFaceCounts] : [decisions.length];
  if (resolvedMeshFaceCounts.some((count) => !Number.isSafeInteger(count) || count < 0)
    || resolvedMeshFaceCounts.reduce((sum, count) => sum + count, 0) !== decisions.length) {
    throw new Error('A distribuição de faces por malha não corresponde ao CSV do detector.');
  }
  const meshOffsets: number[] = [];
  const protectionFlagsByMesh = resolvedMeshFaceCounts.map((count) => new Uint8Array(count));
  let totalOffset = 0;
  for (const count of resolvedMeshFaceCounts) { meshOffsets.push(totalOffset); totalOffset += count; }
  for (let index = 0; index < decisions.length; index += 1) {
    if (decisions[index]?.faceId !== index) throw new Error(`A sequência de face_id do CSV diverge no índice ${index}.`);
    const meshIndex = resolvedMeshFaceCounts.findIndex((count, mesh) => index >= (meshOffsets[mesh] ?? 0) && index < (meshOffsets[mesh] ?? 0) + count);
    if (meshIndex < 0) throw new Error(`O face_id ${index} não pertence a uma malha da distribuição declarada.`);
    decisions[index]!.meshIndex = meshIndex;
    decisions[index]!.faceId = index - (meshOffsets[meshIndex] ?? 0);
    const decision = decisions[index]!;
    const flags = protectionFlagsByMesh[meshIndex]!;
    if (decision.protectionReasons.some((reason) => PROTECTED_CANDIDATE_REASONS.has(reason))) flags[decision.faceId] = (flags[decision.faceId] ?? 0) | PAINT_FACE_PROTECTION_FLAG.protectedCandidate;
    if (decision.protectionReasons.includes('CLASS_BOUNDARY')) flags[decision.faceId] = (flags[decision.faceId] ?? 0) | PAINT_FACE_PROTECTION_FLAG.classBoundary;
    if (decision.protectionReasons.includes('ORIGINAL_AMBIGUOUS')) flags[decision.faceId] = (flags[decision.faceId] ?? 0) | PAINT_FACE_PROTECTION_FLAG.originalAmbiguous;
    if (decision.protectionReasons.includes('UNOBSERVED')) flags[decision.faceId] = (flags[decision.faceId] ?? 0) | PAINT_FACE_PROTECTION_FLAG.unobserved;
    if (decision.protectionReasons.includes('LOW_CONFIDENCE')) flags[decision.faceId] = (flags[decision.faceId] ?? 0) | PAINT_FACE_PROTECTION_FLAG.lowConfidence;
  }
  return {
    sourceAssetSha256: sourceAssetSha256.toLowerCase(), detectorCsvSha256: detectorCsvSha256.toLowerCase(),
    faceCount: decisions.length, meshFaceCounts: resolvedMeshFaceCounts, protectionFlagsByMesh, decisions,
  };
}

export function parseValidatedPaintPlan(text: string): Studio3DPaintPlanDocument {
  const validation = validatePaintPlanJson(text);
  if (!validation.valid) throw new Error(`O plano 5B.2.1C não valida contra o schema: ${validation.errors.join(' ')}`);
  let parsed: unknown;
  try { parsed = JSON.parse(text) as unknown; }
  catch { throw new Error('O plano 5B.2.1C não é JSON válido.'); }
  const root = record(parsed);
  if (!root || root.schemaVersion !== 'normandy.paint-plan.v1' || root.paintAuthorization !== 'not_authorized' || root.requiresHumanApproval !== true) {
    throw new Error('O plano 5B.2.1C não mantém o contrato de revisão humana e autorização negada.');
  }
  if (!Array.isArray(root.componentPlans)) throw new Error('O plano 5B.2.1C não contém componentPlans válidos.');
  const componentPlans = root.componentPlans.map((value): Studio3DPaintPlanComponent => {
    const component = record(value);
    const target = record(component?.targetRegion);
    if (!component || typeof component.componentId !== 'string' || !component.componentId.trim()
      || typeof component.requestedDescription !== 'string' || !target
      || !['SELECT', 'UNCERTAIN', 'REJECT'].includes(String(target.state))
      || !(target.description === null || typeof target.description === 'string')
      || typeof target.reason !== 'string' || typeof target.requiresConfirmation !== 'boolean'
      || target.preserveIfUnconfirmed !== true) {
      throw new Error('O plano contém um componentPlan que não pode ser associado com segurança.');
    }
    return {
      componentId: component.componentId,
      requestedDescription: component.requestedDescription,
      targetRegion: {
        state: target.state as Studio3DPaintPlanComponent['targetRegion']['state'],
        description: target.description,
        reason: target.reason,
        requiresConfirmation: target.requiresConfirmation,
        preserveIfUnconfirmed: true,
      },
    };
  });
  const preservation = record(root.preservationPolicy);
  if (!preservation || !Array.isArray(preservation.existingDetails)
    || !preservation.existingDetails.every((item) => typeof item === 'string')) {
    throw new Error('O plano não registra os detalhes existentes que devem ser preservados.');
  }
  return {
    schemaVersion: 'normandy.paint-plan.v1',
    sourcePrompt: typeof root.sourcePrompt === 'string' ? root.sourcePrompt : '',
    componentPlans,
    preservationPolicy: { existingDetails: preservation.existingDetails as string[] },
    requiresHumanApproval: true,
    paintAuthorization: 'not_authorized',
  };
}

export function bindPaintPlanComponentToFaces(
  plan: Studio3DPaintPlanDocument,
  componentId: string,
  semanticLocation: string,
  target: Studio3DGeometryTarget,
  evidence: Studio3DSemanticFaceEvidence,
): Studio3DPaintPlanFaceBinding {
  if (!componentId.trim() || !semanticLocation.trim()) throw new Error('Selecione um componentId e uma localização semântica explícitos.');
  if (!/^[a-f0-9]{64}$/i.test(target.sha256) || target.assetId.toLowerCase() !== target.sha256.toLowerCase()
    || evidence.sourceAssetSha256 !== target.sha256.toLowerCase()) {
    throw new Error('O detector e o GLB não têm o mesmo SHA-256; o vínculo por face foi bloqueado.');
  }
  if (!Number.isSafeInteger(target.version) || target.version <= 0 || !target.libraryItemId.trim() || !target.itemName.trim()) {
    throw new Error('A identidade do item e da versão GLB precisa estar explícita.');
  }
  if (evidence.faceCount === 0 || evidence.faceCount !== evidence.decisions.length || evidence.faceCount > MAX_FACE_COUNT
    || target.meshFaceCounts.length === 0 || target.meshFaceCounts.some((count) => !Number.isSafeInteger(count) || count < 0)
    || target.meshFaceCounts.length !== evidence.meshFaceCounts.length
    || target.meshFaceCounts.some((count, meshIndex) => count !== evidence.meshFaceCounts[meshIndex])
    || target.meshFaceCounts.reduce((sum, count) => sum + count, 0) !== evidence.faceCount) {
    throw new Error('A contagem de decisões do detector não corresponde à geometria vinculada.');
  }
  const component = plan.componentPlans.find((entry) => entry.componentId === componentId);
  if (!component) throw new Error(`O componentId “${componentId}” não existe no JSON real da 5B.2.1C.`);
  if (component.targetRegion.state === 'REJECT') throw new Error('A região foi rejeitada pelo plano; nenhuma face candidata será associada.');

  const faceStatesByMesh = target.meshFaceCounts.map((count) => new Uint8Array(count));
  const counts = { candidate: 0, protected: 0, unknown: 0 };
  const candidateFaceIds: number[] = [];
  const protectedFaceIds: number[] = [];
  const unknownFaceIds: number[] = [];
  const headlightCandidateFaceIds: number[] = [];
  const headlightCandidateFaces: Array<{ meshIndex: number; faceId: number }> = [];
  for (const decision of evidence.decisions) {
    const isHeadlightCandidate = decision.protectionReasons.includes(HEADLIGHT_REASON);
    const isProtectedCandidate = decision.protectionReasons.some((reason) => PROTECTED_CANDIDATE_REASONS.has(reason));
    const state = decision.component === semanticLocation
      ? PAINT_FACE_STATE.candidate
      : decision.component !== UNKNOWN_COMPONENT || isProtectedCandidate
        ? PAINT_FACE_STATE.protected
        : PAINT_FACE_STATE.unknown;
    const faceStates = faceStatesByMesh[decision.meshIndex];
    if (!faceStates || decision.faceId >= faceStates.length) throw new Error('Um faceId do detector está fora da malha vinculada.');
    faceStates[decision.faceId] = state;
    if (state === PAINT_FACE_STATE.candidate) { counts.candidate += 1; candidateFaceIds.push(decision.faceId); }
    else if (state === PAINT_FACE_STATE.protected) { counts.protected += 1; protectedFaceIds.push(decision.faceId); }
    else { counts.unknown += 1; unknownFaceIds.push(decision.faceId); }
    if (isHeadlightCandidate) {
      headlightCandidateFaceIds.push(decision.faceId);
      headlightCandidateFaces.push({ meshIndex: decision.meshIndex, faceId: decision.faceId });
    }
  }
  if (counts.candidate === 0) throw new Error(`O detector não possui faces candidatas para a localização semântica “${semanticLocation}”.`);
  const faceIdRangesByMesh = faceStatesByMesh.map(faceIdRanges);

  return {
    schemaVersion: 'normandy.paint-face-binding.v1',
    planSchemaVersion: plan.schemaVersion,
    planSourcePrompt: plan.sourcePrompt,
    componentId: component.componentId,
    requestedDescription: component.requestedDescription,
    targetRegionState: component.targetRegion.state,
    semanticLocation,
    target: { ...target, meshFaceCounts: [...target.meshFaceCounts], sha256: target.sha256.toLowerCase(), assetId: target.assetId.toLowerCase() },
    detectorCsvSha256: evidence.detectorCsvSha256,
    faceCount: evidence.faceCount,
    faceStatesByMesh,
    protectionFlagsByMesh: evidence.protectionFlagsByMesh.map((flags) => flags.slice()),
    faceIdRangesByMesh,
    counts,
    headlightProtection: {
      semanticLocation: 'faróis',
      candidateFaceIds: headlightCandidateFaceIds,
      candidateFaces: headlightCandidateFaces,
      detectorReasons: [HEADLIGHT_REASON],
      semanticLocationConfirmed: false,
      requiresHumanConfirmation: true,
      explicitlyPreservedInPlan: plan.preservationPolicy.existingDetails.some((detail) => /far[oó]is/i.test(detail)),
    },
    requiresHumanConfirmation: component.targetRegion.state === 'UNCERTAIN' || component.targetRegion.requiresConfirmation || plan.requiresHumanApproval,
    paintAuthorization: 'not_authorized',
    previewOnly: true,
  };
}
