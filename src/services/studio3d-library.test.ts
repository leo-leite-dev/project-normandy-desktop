// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  associateStudio3DItemWithProject, createStudio3DItem, linkStudio3DModelFile, linkStudio3DReference,
  linkStudio3DPreparedReference, listStudio3DItems, moveStudio3DReference, setStudio3DModelReview, setStudio3DPipelineStatus,
  setStudio3DPrimaryReference, setStudio3DReferenceConcerns, setStudio3DReferenceView,
} from './studio3d-library';

const storageKey = 'normandy:studio-3d-library:v1';

describe('índice local do Estúdio 3D', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  it('mantém metadados e versões como referências a Asset IDs, sem copiar bytes para o índice', () => {
    const item = createStudio3DItem({ name: 'Carro conceitual', type: 'vehicle', purpose: 'rigging' });
    linkStudio3DReference(item.id, 'a'.repeat(64));
    linkStudio3DModelFile(item.id, 'b'.repeat(64), 'imported');
    associateStudio3DItemWithProject(item.id, 'C:/Projects/Riffshot');

    const stored = listStudio3DItems()[0]!;
    expect(stored).toMatchObject({
      id: item.id, name: 'Carro conceitual', type: 'vehicle', purpose: 'rigging', status: 'needs_review',
      referenceAssetIds: ['a'.repeat(64)], modelFiles: [{ assetId: 'b'.repeat(64), source: 'imported' }],
      projectAssociation: 'C:/Projects/Riffshot',
    });
    expect(localStorage.getItem(storageKey)).not.toContain('data:image');
    expect(localStorage.getItem(storageKey)).not.toContain('model/gltf-binary');
  });

  it('preserva uma biblioteca malformada em vez de substituí-la', () => {
    const malformed = '{"schemaVersion":1,"items":[{"id":"bad"}]}';
    localStorage.setItem(storageKey, malformed);

    expect(() => listStudio3DItems()).toThrow(/não passou na validação/);
    expect(localStorage.getItem(storageKey)).toBe(malformed);
  });

  it('aceita estados futuros do pipeline e limita diagnósticos de falha', () => {
    const item = createStudio3DItem({ name: 'Objeto', type: 'object', purpose: 'static' });
    setStudio3DPipelineStatus(item.id, 'generating');
    expect(listStudio3DItems()[0]?.status).toBe('generating');
    setStudio3DPipelineStatus(item.id, 'failed', 'Provider local indisponível.');
    expect(listStudio3DItems()[0]).toMatchObject({ status: 'failed', lastError: 'Provider local indisponível.' });
    expect(() => setStudio3DPipelineStatus(item.id, 'generated', 'diagnóstico fora de estado de falha')).toThrow(/status de pipeline/);
  });

  it('organiza várias vistas e alertas por Asset sem duplicar os bytes', () => {
    const item = createStudio3DItem({ name: 'Veículo', type: 'vehicle', purpose: 'concept' });
    const front = 'a'.repeat(64);
    const side = 'b'.repeat(64);
    linkStudio3DReference(item.id, front, 'front');
    linkStudio3DReference(item.id, side, 'side');
    setStudio3DReferenceView(item.id, side, 'three_quarter');
    setStudio3DReferenceConcerns(item.id, front, ['contains_text', 'promotional_art']);
    moveStudio3DReference(item.id, side, -1);

    expect(listStudio3DItems()[0]).toMatchObject({
      referenceAssetIds: [side, front],
      referenceViews: { [front]: 'front', [side]: 'three_quarter' },
      referenceConcerns: { [front]: ['contains_text', 'promotional_art'] },
    });
    expect(localStorage.getItem(storageKey)).not.toContain('data:image');
  });

  it('persiste a referência principal sem alterar os papéis ou ordenar novamente as vistas', () => {
    const item = createStudio3DItem({ name: 'Veículo com principal', type: 'vehicle', purpose: 'concept' });
    const front = 'a'.repeat(64);
    const side = 'b'.repeat(64);
    linkStudio3DReference(item.id, front, 'front');
    linkStudio3DReference(item.id, side, 'side');

    expect(listStudio3DItems()[0]?.primaryReferenceAssetId).toBe(front);
    expect(() => setStudio3DPrimaryReference(item.id, 'c'.repeat(64))).toThrow(/não está vinculada/);
    setStudio3DPrimaryReference(item.id, side);

    expect(listStudio3DItems()[0]).toMatchObject({
      referenceAssetIds: [front, side],
      primaryReferenceAssetId: side,
      referenceViews: { [front]: 'front', [side]: 'side' },
    });
  });

  it('mantém a revisão por GLB e exige revisão visual/topológica explícita para rig futuro', () => {
    const item = createStudio3DItem({ name: 'Carro', type: 'vehicle', purpose: 'static' });
    const assetId = 'c'.repeat(64);
    linkStudio3DModelFile(item.id, assetId, 'generated');
    expect(listStudio3DItems()[0]?.modelReviews?.[assetId]).toMatchObject({ qualityStatus: 'draft', visualReview: 'not_reviewed' });
    expect(() => setStudio3DModelReview(item.id, assetId, 'ready_for_future_rig', 'geometry_acceptable')).toThrow(/inspeção topológica completa/);
    setStudio3DModelReview(item.id, assetId, 'visually_validated', 'geometry_acceptable');
    expect(() => setStudio3DModelReview(item.id, assetId, 'visually_validated', 'insufficient_detail')).toThrow(/Geometria aceitável/);
    setStudio3DModelReview(item.id, assetId, 'ready_for_future_rig', 'geometry_acceptable', {
      confirmedByUser: true, topologyAnalysis: 'complete', connectedParts: 1, meshesWithNormals: 1, boundaryEdges: 0,
      nonManifoldEdges: 0, degenerateTriangles: 0, visualReview: 'geometry_acceptable',
    });
    expect(listStudio3DItems()[0]?.modelReviews?.[assetId]).toMatchObject({ qualityStatus: 'ready_for_future_rig', visualReview: 'geometry_acceptable' });
  });

  it('salva estados de fidelidade e observações curtas por GLB, preservando registros antigos', () => {
    const item = createStudio3DItem({ name: 'Modelo revisado', type: 'vehicle', purpose: 'static' });
    const assetId = 'c'.repeat(64);
    linkStudio3DModelFile(item.id, assetId, 'generated');
    setStudio3DModelReview(item.id, assetId, 'improved', 'geometry_deformed', undefined, '  Rodas ficaram mais legíveis.  ');
    expect(listStudio3DItems()[0]?.modelReviews?.[assetId]).toMatchObject({
      qualityStatus: 'improved', visualReview: 'geometry_deformed', observations: 'Rodas ficaram mais legíveis.',
    });
    expect(() => setStudio3DModelReview(item.id, assetId, 'promising', 'not_reviewed', undefined, 'x'.repeat(501))).toThrow(/status de qualidade/);
    for (const status of ['failed', 'draft', 'promising', 'approved_for_retopology', 'rejected_for_animation'] as const) {
      setStudio3DModelReview(item.id, assetId, status, 'not_reviewed');
      expect(listStudio3DItems()[0]?.modelReviews?.[assetId]?.qualityStatus).toBe(status);
    }
  });

  it('vincula a geração somente à imagem principal que pertence ao item', () => {
    const item = createStudio3DItem({ name: 'Carro local', type: 'vehicle', purpose: 'static' });
    const reference = 'a'.repeat(64);
    const model = 'b'.repeat(64);
    linkStudio3DReference(item.id, reference, 'three_quarter');
    const prepared = 'd'.repeat(64);
    expect(() => linkStudio3DModelFile(item.id, model, 'generated', {
      primaryReferenceAssetId: 'c'.repeat(64), primaryReferenceSource: 'original', primaryReferenceOriginalAssetId: reference,
    })).toThrow(/não corresponde/);
    linkStudio3DPreparedReference(item.id, {
      assetId: prepared, originalAssetId: reference, sourceWidth: 1774, sourceHeight: 887,
      backgroundRemoved: true, croppedAndCentered: true,
    });
    linkStudio3DModelFile(item.id, model, 'generated', {
      primaryReferenceAssetId: prepared, primaryReferenceSource: 'prepared', primaryReferenceOriginalAssetId: reference,
    });
    expect(listStudio3DItems()[0]?.modelFiles[0]).toMatchObject({
      assetId: model, source: 'generated', primaryReferenceAssetId: prepared,
      primaryReferenceSource: 'prepared', primaryReferenceOriginalAssetId: reference,
    });
  });
});
