const SEMANTIC_CSV_HEADER = 'face_id,component,confidence,visible_pixels,bodywork_votes,engine_votes,tire_votes,wheel_rim_votes,glass_votes,ambiguous_candidate';
const MULTIVIEW_CSV_HEADER = 'face_id,association_state,reason,prior_5b11_class,prior_vote_share_uncalibrated,prior_5b14_state,mask_pixels_front,mask_pixels_top,mask_pixels_right,strong_sam_views,share_front,share_top,share_right';

export interface Studio3DRawSemanticVotes {
  sourceAssetSha256: string;
  csvSha256: string;
  meshFaceCounts: number[];
  engineSupportByMesh: Float32Array[];
  visiblePixelsByMesh: Uint32Array[];
  ambiguousByMesh: Uint8Array[];
}

export interface Studio3DMultiViewFaceEvidence {
  sourceAssetSha256: string;
  csvSha256: string;
  meshFaceCounts: number[];
  multiviewStateByMesh: Uint8Array[];
  multiviewStrongViewsByMesh: Uint8Array[];
}

const multiviewStateCode: Record<string, number> = {
  NOT_TARGETED: 0,
  CONFIRMED_ENGINE: 1,
  RECOVERED_ENGINE: 2,
  CONFLICT_UNKNOWN: 3,
  UNKNOWN_INSUFFICIENT: 4,
};

function globalFaceLocation(faceId: number, meshFaceCounts: readonly number[]): { meshIndex: number; faceId: number } | null {
  let offset = 0;
  for (let meshIndex = 0; meshIndex < meshFaceCounts.length; meshIndex += 1) {
    const count = meshFaceCounts[meshIndex] ?? 0;
    if (faceId >= offset && faceId < offset + count) return { meshIndex, faceId: faceId - offset };
    offset += count;
  }
  return null;
}

function validateEvidenceIdentity(sourceAssetSha256: string, csvSha256: string, meshFaceCounts: readonly number[]): void {
  if (!/^[a-f0-9]{64}$/i.test(sourceAssetSha256) || !/^[a-f0-9]{64}$/i.test(csvSha256)
    || meshFaceCounts.length === 0 || meshFaceCounts.some((count) => !Number.isSafeInteger(count) || count < 0)
    || meshFaceCounts.reduce((sum, count) => sum + count, 0) === 0) {
    throw new Error('A proveniência/hash ou a distribuição de faces por malha não é válida.');
  }
}

export function parseStudio3DRawSemanticVotesCsv(
  csvText: string,
  sourceAssetSha256: string,
  csvSha256: string,
  meshFaceCounts: readonly number[],
): Studio3DRawSemanticVotes {
  validateEvidenceIdentity(sourceAssetSha256, csvSha256, meshFaceCounts);
  const lines = csvText.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.length > 0);
  if (lines.length < 2 || lines[0] !== SEMANTIC_CSV_HEADER || lines.length - 1 !== meshFaceCounts.reduce((sum, count) => sum + count, 0)) {
    throw new Error('O CSV semântico 5B.1 não corresponde ao contrato ou à contagem de faces declarada.');
  }
  const engineSupportByMesh = meshFaceCounts.map((count) => new Float32Array(count));
  const visiblePixelsByMesh = meshFaceCounts.map((count) => new Uint32Array(count));
  const ambiguousByMesh = meshFaceCounts.map((count) => new Uint8Array(count));
  for (let rowIndex = 1; rowIndex < lines.length; rowIndex += 1) {
    const columns = lines[rowIndex]!.split(',');
    if (columns.length !== 10) throw new Error(`CSV semântico 5B.1: linha ${rowIndex + 1} tem colunas inválidas.`);
    const faceId = Number(columns[0]);
    const confidence = Number(columns[2]);
    const visiblePixels = Number(columns[3]);
    const engineVotes = Number(columns[5]);
    const ambiguous = columns[9];
    const location = globalFaceLocation(faceId, meshFaceCounts);
    if (!Number.isSafeInteger(faceId) || faceId !== rowIndex - 1 || !location
      || !Number.isFinite(confidence) || confidence < 0 || confidence > 1
      || !Number.isSafeInteger(visiblePixels) || visiblePixels < 0
      || !Number.isSafeInteger(engineVotes) || engineVotes < 0 || engineVotes > visiblePixels
      || (ambiguous !== 'True' && ambiguous !== 'False')) {
      throw new Error(`CSV semântico 5B.1: face/evidência inválida na linha ${rowIndex + 1}.`);
    }
    visiblePixelsByMesh[location.meshIndex]![location.faceId] = visiblePixels;
    engineSupportByMesh[location.meshIndex]![location.faceId] = visiblePixels > 0 ? engineVotes / visiblePixels : 0;
    ambiguousByMesh[location.meshIndex]![location.faceId] = ambiguous === 'True' ? 1 : 0;
  }
  return {
    sourceAssetSha256: sourceAssetSha256.toLowerCase(),
    csvSha256: csvSha256.toLowerCase(),
    meshFaceCounts: [...meshFaceCounts],
    engineSupportByMesh,
    visiblePixelsByMesh,
    ambiguousByMesh,
  };
}

export function parseStudio3DMultiViewFaceEvidenceCsv(
  csvText: string,
  sourceAssetSha256: string,
  csvSha256: string,
  meshFaceCounts: readonly number[],
): Studio3DMultiViewFaceEvidence {
  validateEvidenceIdentity(sourceAssetSha256, csvSha256, meshFaceCounts);
  const lines = csvText.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.length > 0);
  if (lines.length < 2 || lines[0] !== MULTIVIEW_CSV_HEADER || lines.length - 1 !== meshFaceCounts.reduce((sum, count) => sum + count, 0)) {
    throw new Error('O CSV multivista 5B.1.5 não corresponde ao contrato ou à contagem de faces declarada.');
  }
  const multiviewStateByMesh = meshFaceCounts.map((count) => new Uint8Array(count));
  const multiviewStrongViewsByMesh = meshFaceCounts.map((count) => new Uint8Array(count));
  for (let rowIndex = 1; rowIndex < lines.length; rowIndex += 1) {
    const columns = lines[rowIndex]!.split(',');
    const faceId = Number(columns[0]);
    const association = columns[1] ?? '';
    const strongViews = Number(columns[9]);
    const location = globalFaceLocation(faceId, meshFaceCounts);
    const stateCode = multiviewStateCode[association];
    if (columns.length !== 13 || !Number.isSafeInteger(faceId) || faceId !== rowIndex - 1 || !location
      || stateCode === undefined || !Number.isSafeInteger(strongViews) || strongViews < 0 || strongViews > 5) {
      throw new Error(`CSV multivista 5B.1.5: face/evidência inválida na linha ${rowIndex + 1}.`);
    }
    multiviewStateByMesh[location.meshIndex]![location.faceId] = stateCode;
    multiviewStrongViewsByMesh[location.meshIndex]![location.faceId] = strongViews;
  }
  return {
    sourceAssetSha256: sourceAssetSha256.toLowerCase(),
    csvSha256: csvSha256.toLowerCase(),
    meshFaceCounts: [...meshFaceCounts],
    multiviewStateByMesh,
    multiviewStrongViewsByMesh,
  };
}
