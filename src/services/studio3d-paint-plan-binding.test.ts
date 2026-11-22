import { describe, expect, it } from 'vitest';
const originalFixtures = import.meta.glob<string>([
  '/references/normandy-5b-ai-paint/staging/run-21-plan-geometry-binding/input/paint-plan-output.json',
  '/references/normandy-5b-ai-paint/staging/run-01-protection-refinement/masks/5b11-face-protection-decisions.csv',
], { eager: true, query: '?raw', import: 'default' });
const realPaintPlanText = originalFixtures['/references/normandy-5b-ai-paint/staging/run-21-plan-geometry-binding/input/paint-plan-output.json'] ?? null;
const v3ProtectionCsv = originalFixtures['/references/normandy-5b-ai-paint/staging/run-01-protection-refinement/masks/5b11-face-protection-decisions.csv'] ?? null;
const planFixtureIt = realPaintPlanText === null ? it.skip : it;
import {
  bindPaintPlanComponentToFaces, parseStudio3DFaceProtectionCsv, parseValidatedPaintPlan, PAINT_FACE_STATE,
  visiblePaintFaceIds, visiblePaintFaceLayers,
} from './studio3d-paint-plan-binding';

const v3Sha256 = '8847eccb1c4a575e9a3621c3323e6cf6ecf40a7db927546be317f495ae07eb69';
const detectorSha256 = '6607dfa973dc105e725c99a756a136d9f232635988e0cfbe1330ca3b847543fc';
const v3DecisionCsv = [
  'face_id,component,confidence_vote_share,visible_pixels,protection_reason_bits,protection_reasons',
  '0,ENGINE_EXPOSED,0.96000,12,0,',
  '1,BODYWORK,0.99000,20,0,',
  '2,UNKNOWN_PROTECTED,0.40000,4,32,HEADLIGHT_CANDIDATE',
  '3,UNKNOWN_PROTECTED,0.25000,0,16,UNOBSERVED',
].join('\n');

describe('vínculo genérico do plano às decisões por face', () => {
  planFixtureIt('associa componentId à semântica explícita, mantém UNKNOWN/proteções e exige confirmação para UNCERTAIN', () => {
    if (realPaintPlanText === null) return;
    const plan = parseValidatedPaintPlan(realPaintPlanText);
    const evidence = parseStudio3DFaceProtectionCsv(v3DecisionCsv, v3Sha256, detectorSha256);
    const binding = bindPaintPlanComponentToFaces(plan, 'motor', 'ENGINE_EXPOSED', {
      libraryItemId: '0fb41241-6126-4472-a064-30d3893b5892',
      itemName: 'Carro Axel Ryder',
      version: 3,
      assetId: v3Sha256,
      sha256: v3Sha256,
      meshFaceCounts: [4],
    }, evidence);

    expect(binding).toMatchObject({
      componentId: 'motor', semanticLocation: 'ENGINE_EXPOSED', targetRegionState: 'UNCERTAIN',
      requiresHumanConfirmation: true, paintAuthorization: 'not_authorized', previewOnly: true,
      counts: { candidate: 1, protected: 2, unknown: 1 },
      headlightProtection: { semanticLocation: 'faróis', candidateFaceIds: [2], semanticLocationConfirmed: false, requiresHumanConfirmation: true, explicitlyPreservedInPlan: true },
    });
    expect(binding.faceStatesByMesh[0]).toEqual(new Uint8Array([
      PAINT_FACE_STATE.candidate, PAINT_FACE_STATE.protected, PAINT_FACE_STATE.protected, PAINT_FACE_STATE.unknown,
    ]));
    expect(binding.faceIdRangesByMesh).toEqual([{ meshIndex: 0, candidate: [{ start: 0, endExclusive: 1 }], protected: [{ start: 1, endExclusive: 3 }], unknown: [{ start: 3, endExclusive: 4 }] }]);
    expect(binding.headlightProtection.candidateFaceIds).not.toContain(999);
  });

  planFixtureIt('recusa aplicar as mesmas decisões a outro SHA/GLB', () => {
    if (realPaintPlanText === null) return;
    const plan = parseValidatedPaintPlan(realPaintPlanText);
    const evidence = parseStudio3DFaceProtectionCsv(v3DecisionCsv, v3Sha256, detectorSha256);
    expect(() => bindPaintPlanComponentToFaces(plan, 'motor', 'ENGINE_EXPOSED', {
      libraryItemId: '0fb41241-6126-4472-a064-30d3893b5892',
      itemName: 'Outro GLB',
      version: 1,
      assetId: 'a'.repeat(64),
      sha256: 'a'.repeat(64),
      meshFaceCounts: [4],
    }, evidence)).toThrow('não têm o mesmo SHA-256');
  });

  planFixtureIt('mapeia IDs globais do detector para malhas distintas sem coordenadas específicas', () => {
    if (realPaintPlanText === null) return;
    const plan = parseValidatedPaintPlan(realPaintPlanText);
    const csv = [
      'face_id,component,confidence_vote_share,visible_pixels,protection_reason_bits,protection_reasons',
      '0,ENGINE_EXPOSED,0.95,8,0,',
      '1,UNKNOWN_PROTECTED,0.4,2,16,UNOBSERVED',
      '2,BODYWORK_HOOD,0.98,12,0,',
      '3,ENGINE_EXPOSED,0.92,7,0,',
    ].join('\n');
    const evidence = parseStudio3DFaceProtectionCsv(csv, v3Sha256, detectorSha256, [2, 2]);
    const binding = bindPaintPlanComponentToFaces(plan, 'motor', 'ENGINE_EXPOSED', {
      libraryItemId: 'item_generic_fixture', itemName: 'Fixture GLB', version: 1,
      assetId: v3Sha256, sha256: v3Sha256, meshFaceCounts: [2, 2],
    }, evidence);

    expect(binding.faceStatesByMesh).toEqual([
      new Uint8Array([PAINT_FACE_STATE.candidate, PAINT_FACE_STATE.unknown]),
      new Uint8Array([PAINT_FACE_STATE.protected, PAINT_FACE_STATE.candidate]),
    ]);
    expect(binding.faceIdRangesByMesh.map((mesh) => mesh.meshIndex)).toEqual([0, 1]);
    expect(binding.counts).toEqual({ candidate: 2, protected: 1, unknown: 1 });
  });

  it('altera apenas a visibilidade dos overlays e não modifica os estados reais das faces', () => {
    const faceStates = new Uint8Array([PAINT_FACE_STATE.candidate, PAINT_FACE_STATE.protected, PAINT_FACE_STATE.unknown]);
    const before = faceStates.slice();

    expect(visiblePaintFaceIds(faceStates, { candidate: true, protected: true, unknown: true })).toEqual({
      candidate: [0], protected: [1], unknown: [2],
    });
    expect(visiblePaintFaceIds(faceStates, { candidate: true, protected: false, unknown: false })).toEqual({
      candidate: [0], protected: [], unknown: [],
    });
    expect(faceStates).toEqual(before);
  });

  it('modo somente candidatas exibe overlay sobre o modelo base e restaura os toggles anteriores sem editar estados', () => {
    const layerToggles = { candidate: false, protected: true, unknown: true, candidatesOnly: false };
    const originalToggles = { ...layerToggles };
    expect(visiblePaintFaceLayers({ ...layerToggles, candidatesOnly: true })).toEqual({ candidate: true, protected: false, unknown: false });
    expect(visiblePaintFaceLayers(layerToggles)).toEqual({ candidate: false, protected: true, unknown: true });
    expect(layerToggles).toEqual(originalToggles);
  });

  planFixtureIt('não inventa um componentId ou uma localização semântica ausente', () => {
    if (realPaintPlanText === null) return;
    const plan = parseValidatedPaintPlan(realPaintPlanText);
    const evidence = parseStudio3DFaceProtectionCsv(v3DecisionCsv, v3Sha256, detectorSha256);
    const target = { libraryItemId: '0fb41241-6126-4472-a064-30d3893b5892', itemName: 'Carro Axel Ryder', version: 3, assetId: v3Sha256, sha256: v3Sha256, meshFaceCounts: [4] };
    expect(() => bindPaintPlanComponentToFaces(plan, 'motor-inventado', 'ENGINE_EXPOSED', target, evidence))
      .toThrow('não existe no JSON real');
    expect(() => bindPaintPlanComponentToFaces(plan, 'motor', 'TURBINE_UNSEEN', target, evidence))
      .toThrow('não possui faces candidatas');
  });

  it.skipIf(realPaintPlanText === null || v3ProtectionCsv === null)('vincula o motor aos IDs detector existentes da V3 e mantém candidatos de farol protegidos', () => {
    if (realPaintPlanText === null || v3ProtectionCsv === null) return;
    const plan = parseValidatedPaintPlan(realPaintPlanText);
    const evidence = parseStudio3DFaceProtectionCsv(v3ProtectionCsv, v3Sha256, detectorSha256);
    const binding = bindPaintPlanComponentToFaces(plan, 'motor', 'ENGINE_EXPOSED', {
      libraryItemId: '0fb41241-6126-4472-a064-30d3893b5892',
      itemName: 'Carro Axel Ryder',
      version: 3,
      assetId: v3Sha256,
      sha256: v3Sha256,
      meshFaceCounts: [137_919],
    }, evidence);

    expect(evidence.faceCount).toBe(137_919);
    expect(binding.counts.candidate).toBe(675);
    expect(binding.headlightProtection.candidateFaceIds).toHaveLength(261);
    expect(binding.headlightProtection.candidateFaceIds.every((faceId) => binding.faceStatesByMesh[0]?.[faceId] === PAINT_FACE_STATE.protected)).toBe(true);
    expect(binding.counts.candidate + binding.counts.protected + binding.counts.unknown).toBe(137_919);
    expect(binding.targetRegionState).toBe('UNCERTAIN');
    expect(binding.requiresHumanConfirmation).toBe(true);
  });
});
