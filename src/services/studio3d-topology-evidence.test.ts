import { describe, expect, it } from 'vitest';
import { MULTIVIEW_ENGINE_STATE } from './studio3d-face-topology';
import { parseStudio3DMultiViewFaceEvidenceCsv, parseStudio3DRawSemanticVotesCsv } from './studio3d-topology-evidence';

const originalFixtures = import.meta.glob<string>([
  '/references/normandy-5b-ai-paint/staging/run-02-visual-refinement/masks/face-component-decisions.csv',
  '/references/normandy-5b-ai-paint/staging/run-13-sam-multiview-proof/masks/5b15-multiview-face-decisions.csv',
], { eager: true, query: '?raw', import: 'default' });
const v3SemanticVotesCsv = originalFixtures['/references/normandy-5b-ai-paint/staging/run-02-visual-refinement/masks/face-component-decisions.csv'] ?? null;
const v3MultiViewDecisionsCsv = originalFixtures['/references/normandy-5b-ai-paint/staging/run-13-sam-multiview-proof/masks/5b15-multiview-face-decisions.csv'] ?? null;

const sourceSha = 'a'.repeat(64);
const csvSha = 'b'.repeat(64);

describe('evidência geométrica multivista 5B', () => {
  it('valida votos e separa IDs globais em malhas conforme a distribuição explicitamente fornecida', () => {
    const csv = [
      'face_id,component,confidence,visible_pixels,bodywork_votes,engine_votes,tire_votes,wheel_rim_votes,glass_votes,ambiguous_candidate',
      '0,ENGINE_EXPOSED,0.9,10,0,9,0,0,1,False',
      '1,UNKNOWN_PROTECTED,0.4,8,2,5,0,0,1,False',
      '2,ENGINE_EXPOSED,0.95,20,0,20,0,0,0,False',
    ].join('\n');
    const evidence = parseStudio3DRawSemanticVotesCsv(csv, sourceSha, csvSha, [2, 1]);

    expect(evidence.engineSupportByMesh[0]?.[0]).toBeCloseTo(0.9);
    expect(evidence.engineSupportByMesh[0]?.[1]).toBeCloseTo(0.625);
    expect(evidence.engineSupportByMesh[1]?.[0]).toBe(1);
    expect(evidence.visiblePixelsByMesh.map((values) => [...values])).toEqual([[10, 8], [20]]);
    expect(evidence.meshFaceCounts).toEqual([2, 1]);
  });

  it('reconhece apenas estados multivista previstos e exige pelo menos duas vistas para usar recuperação', () => {
    const csv = [
      'face_id,association_state,reason,prior_5b11_class,prior_vote_share_uncalibrated,prior_5b14_state,mask_pixels_front,mask_pixels_top,mask_pixels_right,strong_sam_views,share_front,share_top,share_right',
      '0,RECOVERED_ENGINE,SAM_MULTI_VIEW,UNKNOWN_PROTECTED,0.8,3,10,8,0,2,1,0.9,0',
      '1,UNKNOWN_INSUFFICIENT,LOW_SUPPORT,UNKNOWN_PROTECTED,0.6,3,2,0,0,1,0.2,0,0',
    ].join('\n');
    const evidence = parseStudio3DMultiViewFaceEvidenceCsv(csv, sourceSha, csvSha, [2]);

    expect([...evidence.multiviewStateByMesh[0]!]).toEqual([MULTIVIEW_ENGINE_STATE.recovered, MULTIVIEW_ENGINE_STATE.insufficient]);
    expect([...evidence.multiviewStrongViewsByMesh[0]!]).toEqual([2, 1]);
  });

  it('falha fechada para IDs fora de sequência e associações multivista desconhecidas', () => {
    const raw = 'face_id,component,confidence,visible_pixels,bodywork_votes,engine_votes,tire_votes,wheel_rim_votes,glass_votes,ambiguous_candidate\n1,ENGINE_EXPOSED,0.9,10,0,9,0,0,1,False';
    const multiview = 'face_id,association_state,reason,prior_5b11_class,prior_vote_share_uncalibrated,prior_5b14_state,mask_pixels_front,mask_pixels_top,mask_pixels_right,strong_sam_views,share_front,share_top,share_right\n0,AUTOMATICALLY_SELECTED,reason,UNKNOWN_PROTECTED,0.8,3,1,1,0,2,1,1,0';
    expect(() => parseStudio3DRawSemanticVotesCsv(raw, sourceSha, csvSha, [1])).toThrow('face/evidência inválida');
    expect(() => parseStudio3DMultiViewFaceEvidenceCsv(multiview, sourceSha, csvSha, [1])).toThrow('face/evidência inválida');
  });

  it.skipIf(v3SemanticVotesCsv === null || v3MultiViewDecisionsCsv === null)('lê a evidência multivista real V3 sem alterar a associação original 5B.1.1', () => {
    if (v3SemanticVotesCsv === null || v3MultiViewDecisionsCsv === null) return;
    const sourceV3 = '8847eccb1c4a575e9a3621c3323e6cf6ecf40a7db927546be317f495ae07eb69';
    const raw = parseStudio3DRawSemanticVotesCsv(
      v3SemanticVotesCsv, sourceV3, '42df8b7ded513bf33f1d3883ca187a968261c34f6e6f4730c652598853790165', [137_919],
    );
    const multiview = parseStudio3DMultiViewFaceEvidenceCsv(
      v3MultiViewDecisionsCsv, sourceV3, 'cb5019ccc1bc0db368fb749357331c04a332d23f0af18663e437fafc486b9fa7', [137_919],
    );
    const states = multiview.multiviewStateByMesh[0]!;
    const count = (state: number) => states.reduce((sum, value) => sum + Number(value === state), 0);

    expect(raw.meshFaceCounts).toEqual([137_919]);
    expect(raw.engineSupportByMesh[0]?.length).toBe(137_919);
    expect(count(MULTIVIEW_ENGINE_STATE.confirmed)).toBe(37);
    expect(count(MULTIVIEW_ENGINE_STATE.recovered)).toBe(42);
    expect(count(MULTIVIEW_ENGINE_STATE.conflict)).toBe(36);
    expect(count(MULTIVIEW_ENGINE_STATE.insufficient)).toBe(1_015);
  });
});
