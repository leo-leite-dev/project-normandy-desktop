// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  associateStudio3DItemWithProject, createStudio3DItem, deleteStudio3DItem, disassociateStudio3DItemFromProject,
  linkStudio3DModelFile, linkStudio3DReference, setStudio3DModelComponents,
  setStudio3DModelMechanicalPreparation, linkStudio3DRoundTripModelVersion,
  linkStudio3DRefinedGeometry,
  linkStudio3DPreparedReference, listStudio3DItems, moveStudio3DReference, setStudio3DModelReview, setStudio3DPipelineStatus,
  setStudio3DPrimaryReference, setStudio3DReferenceConcerns, setStudio3DReferenceMetadata,
  setStudio3DReferenceView, saveStudio3DMultiviewTrace, setStudio3DMultiviewTraceState, setStudio3DVisualHullSettings, unlinkStudio3DReference,
} from './studio3d-library';
import type { Studio3DComponentDefinition, Studio3DGeometryNodeBinding } from '../types';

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

  it('persiste componentes vinculados a nós reais por Asset ID e preserva GLB e registros legados', () => {
    const item = createStudio3DItem({ name: 'Carro com rodas editáveis', type: 'vehicle', purpose: 'rigging' });
    const assetId = 'b'.repeat(64);
    linkStudio3DModelFile(item.id, assetId, 'imported');
    const nodes: Studio3DGeometryNodeBinding[] = [
      { id: 'node:root/0', assetId, name: 'body.main', parentNodeId: 'node:root', assignable: true, center: [0, 0, 0] },
      ...['wheel.front_left', 'wheel.front_right', 'wheel.rear_left', 'wheel.rear_right'].map((name, index) => ({
        id: `node:root/${index + 1}`, assetId, name, parentNodeId: 'node:root', assignable: true,
        center: [index, 0, 1] as [number, number, number],
      })),
      { id: 'node:root', assetId, name: 'Scene', parentNodeId: null, assignable: false, center: null },
    ];
    const makeComponent = (id: string, nodeId: string, parentComponentId: string | null, position: [number, number, number]): Studio3DComponentDefinition => ({
      id, name: id, componentType: id === 'body.main' ? 'body' : 'wheel', parentComponentId,
      geometryNodeIds: [nodeId], materialIds: [], coordinateSpace: 'parent_local',
      geometryOrigin: [...position], geometryOriginSpace: 'model_local', position: [...position], orientationQuaternion: [0, 0, 0, 1],
      scale: [1, 1, 1], pivotSpace: 'component_local', pivot: [0, 0, 0],
      motionType: 'fixed', movementAxisSpace: 'component_local', movementAxis: null,
    });
    const body = makeComponent('body.main', 'node:root/0', null, [0, 0, 0]);
    const components = [body, ...nodes.slice(1, 5).map((node) => makeComponent(node.name, node.id, body.id, [...node.center!] as [number, number, number]))];

    setStudio3DModelComponents(item.id, assetId, components, nodes);
    expect(listStudio3DItems()[0]?.modelComponents?.[assetId]).toEqual(components);
    expect(localStorage.getItem(storageKey)).not.toContain('data:model/gltf-binary');
    expect(() => setStudio3DModelComponents(item.id, assetId, components, nodes.map((node) => ({ ...node, assetId: 'c'.repeat(64) })))).toThrow(/nós de geometria reais/);
    expect(() => setStudio3DModelComponents(item.id, assetId, [
      components[0]!, { ...components[1]!, geometryNodeIds: ['node:missing'] }, ...components.slice(2),
    ], nodes)).toThrow(/nós de geometria reais/);
    expect(listStudio3DItems()[0]?.modelComponents?.[assetId]).toEqual(components);
  });

  it('persiste somente a associação ao perfil mecânico para todas as rodas do GLB exato', () => {
    const item = createStudio3DItem({ name: 'Carro com perfil mecânico', type: 'vehicle', purpose: 'animation' });
    const assetId = 'e'.repeat(64);
    linkStudio3DModelFile(item.id, assetId, 'imported');
    const nodes: Studio3DGeometryNodeBinding[] = [
      { id: 'node:root', assetId, name: 'Scene', parentNodeId: null, assignable: false, center: null },
      { id: 'node:root/0', assetId, name: 'body', parentNodeId: 'node:root', assignable: true, center: [0, 0, 0] },
      { id: 'node:root/1', assetId, name: 'wheel', parentNodeId: 'node:root', assignable: true, center: [1, 0, 0] },
    ];
    const definitions: Studio3DComponentDefinition[] = [
      { id: 'body.main', name: 'Carroceria', componentType: 'body', parentComponentId: null, geometryNodeIds: ['node:root/0'], materialIds: [], coordinateSpace: 'parent_local', geometryOrigin: [0, 0, 0], geometryOriginSpace: 'model_local', position: [0, 0, 0], orientationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1], pivotSpace: 'component_local', pivot: [0, 0, 0], motionType: 'fixed', movementAxisSpace: 'component_local', movementAxis: null },
      { id: 'wheel.front_left', name: 'Roda', componentType: 'wheel', parentComponentId: 'body.main', geometryNodeIds: ['node:root/1'], materialIds: [], coordinateSpace: 'parent_local', geometryOrigin: [1, 0, 0], geometryOriginSpace: 'model_local', position: [1, 0, 0], orientationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1], pivotSpace: 'component_local', pivot: [0, 0, 0], motionType: 'rotation', movementAxisSpace: 'component_local', movementAxis: [0, 0, 1] },
    ];
    setStudio3DModelComponents(item.id, assetId, definitions, nodes);
    const preparation = {
      profileId: 'vehicle.test', profileName: 'Veículo de teste', profileVersion: '1.0', profileSha256: 'f'.repeat(64),
      wheelMountAssignments: { 'wheel.front_left': 'mount.front_left' }, savedAt: Date.now(),
    };

    const updated = setStudio3DModelMechanicalPreparation(item.id, assetId, preparation);
    expect(updated.modelMechanicalPreparations?.[assetId]).toEqual(preparation);
    expect(localStorage.getItem(storageKey)).not.toContain('wheelCenter');
    expect(() => setStudio3DModelMechanicalPreparation(item.id, assetId, {
      ...preparation, wheelMountAssignments: { 'wheel.missing': 'mount.front_left' },
    })).toThrow(/exatamente todas as rodas/);
    expect(listStudio3DItems()[0]?.modelMechanicalPreparations?.[assetId]).toEqual(preparation);
  });

  it('vincula um GLB round-trip como nova versão com componentes/P1 sem substituir a origem', () => {
    const item = createStudio3DItem({ name: 'Round-trip veicular', type: 'vehicle', purpose: 'animation' });
    const sourceAssetId = '1'.repeat(64);
    const outputAssetId = '2'.repeat(64);
    linkStudio3DModelFile(item.id, sourceAssetId, 'imported');
    const sourceNodes: Studio3DGeometryNodeBinding[] = [
      { id: 'node:root', assetId: sourceAssetId, name: 'Scene', parentNodeId: null, assignable: false, center: null },
      { id: 'node:root/0', assetId: sourceAssetId, name: 'body', parentNodeId: 'node:root', assignable: true, center: [0, 0, 0] },
      { id: 'node:root/1', assetId: sourceAssetId, name: 'wheel', parentNodeId: 'node:root', assignable: true, center: [1, 0, 0] },
    ];
    const definitions: Studio3DComponentDefinition[] = [
      { id: 'body.main', name: 'Carroceria', componentType: 'body', parentComponentId: null, geometryNodeIds: ['node:root/0'], materialIds: [], coordinateSpace: 'parent_local', geometryOrigin: [0, 0, 0], geometryOriginSpace: 'model_local', position: [0, 0, 0], orientationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1], pivotSpace: 'component_local', pivot: [0, 0, 0], motionType: 'fixed', movementAxisSpace: 'component_local', movementAxis: null },
      { id: 'wheel.front_left', name: 'Roda dianteira esquerda', componentType: 'wheel', parentComponentId: 'body.main', geometryNodeIds: ['node:root/1'], materialIds: ['rubber'], coordinateSpace: 'parent_local', geometryOrigin: [1, 0, 0], geometryOriginSpace: 'model_local', position: [1, 0, 0], orientationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1], pivotSpace: 'component_local', pivot: [0, 0, 0], motionType: 'rotation', movementAxisSpace: 'component_local', movementAxis: [0, 0, 1] },
    ];
    setStudio3DModelComponents(item.id, sourceAssetId, definitions, sourceNodes);
    const preparation = {
      profileId: 'vehicle.roundtrip', profileName: 'Round-trip profile', profileVersion: '1.0', profileSha256: 'f'.repeat(64),
      wheelMountAssignments: { 'wheel.front_left': 'mount.front.left' }, savedAt: Date.now(),
    };
    setStudio3DModelMechanicalPreparation(item.id, sourceAssetId, preparation);
    const outputNodes = sourceNodes.map((node) => ({ ...node, assetId: outputAssetId }));

    const updated = linkStudio3DRoundTripModelVersion(item.id, sourceAssetId, outputAssetId, definitions, outputNodes, preparation);

    expect(updated.modelFiles.map((file) => file.assetId)).toEqual([sourceAssetId, outputAssetId]);
    expect(updated.modelComponents?.[sourceAssetId]).toEqual(definitions);
    expect(updated.modelComponents?.[outputAssetId]).toEqual(definitions);
    expect(updated.modelMechanicalPreparations?.[outputAssetId]).toEqual(preparation);
    expect(() => linkStudio3DRoundTripModelVersion(item.id, sourceAssetId, '3'.repeat(64), definitions, sourceNodes, preparation)).toThrow(/round-trip GLB/);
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

  it('persiste perspectiva, finalidade, prioridade, seleção e validade sem alterar os registros legados', () => {
    const item = createStudio3DItem({ name: 'Riffshot', type: 'vehicle', purpose: 'animation' });
    const reference = 'f'.repeat(64);
    linkStudio3DReference(item.id, reference, 'front');
    setStudio3DReferenceMetadata(item.id, reference, {
      perspective: 'front_left_diagonal', purpose: 'appearance', priority: 87,
      selectedForProcessing: false, validationState: 'valid',
      camera: { focalLengthMm: 50, cameraPosition: [1, 2, 3], calibrationConfidence: 0.8 },
    });
    expect(listStudio3DItems()[0]?.referenceMetadata?.[reference]).toEqual({
      perspective: 'front_left_diagonal', purpose: 'appearance', priority: 87,
      selectedForProcessing: false, validationState: 'valid',
      camera: { focalLengthMm: 50, cameraPosition: [1, 2, 3], calibrationConfidence: 0.8 },
    });
  });

  it('persiste resolução e holdout do Visual Hull por item e limpa a vista se ela for desvinculada', () => {
    const item = createStudio3DItem({ name: 'Visual Hull persistente', type: 'vehicle', purpose: 'concept' });
    const front = 'a'.repeat(64);
    const right = 'b'.repeat(64);
    linkStudio3DReference(item.id, front, 'front');
    linkStudio3DReference(item.id, right, 'right_side');

    setStudio3DVisualHullSettings(item.id, { holdoutAssetId: right, resolution: 96 });
    expect(listStudio3DItems()[0]?.visualHullSettings).toEqual({ holdoutAssetId: right, resolution: 96 });
    expect(() => setStudio3DVisualHullSettings(item.id, { holdoutAssetId: 'c'.repeat(64), resolution: 32 })).toThrow(/não está vinculada/);

    unlinkStudio3DReference(item.id, right);
    expect(listStudio3DItems()[0]?.visualHullSettings).toEqual({ holdoutAssetId: null, resolution: 96 });
  });

  it('persiste rastreabilidade de referências encaminhadas e do limite real do motor', () => {
    const item = createStudio3DItem({ name: 'Riffshot com rastreabilidade', type: 'vehicle', purpose: 'animation' });
    const front = 'a'.repeat(64);
    const rear = 'b'.repeat(64);
    linkStudio3DReference(item.id, front, 'front');
    linkStudio3DReference(item.id, rear, 'rear');
    const operationId = '12345678-1234-abcd-1234-1234567890ab';
    saveStudio3DMultiviewTrace(item.id, {
      operationId, createdAt: Date.now(), state: 'prepared', projectId: item.id, projectAssociation: null,
      primaryReferenceAssetId: front, generationInputAssetId: front, backend: 'modelado_triposr', mode: 'new_model',
      capabilities: {
        backend: 'modelado_triposr', mode: 'new_model', inputMode: 'single_image', supportsMultipleImages: false,
        maximumInputImages: 1, supportsCameraMetadata: false, preservesExistingGeometry: false,
        separatesComponents: false, supportsPbrTextureOutput: false, gpuBackend: 'DirectML',
        gpuTarget: 'Modelado runtime', evidence: 'code_contract', note: 'Recebe um caminho de imagem.',
      },
      outputPreferences: { format: 'glb', includeTextures: true, includePbr: false, preserveGeometry: false },
      expectedEngineInputReferenceAssetIds: [front],
      references: [front, rear].map((assetId, index) => ({
        assetId, perspective: index === 0 ? 'front' : 'rear', purpose: 'geometry_and_appearance', priority: 100 - index,
        selectedForProcessing: true, forwardedToOrchestrator: true, receivedByNativeBackend: true, passedToGenerationEngine: false,
        consumedByEngine: null, ignoredReason: index === 0 ? null : 'Limite de uma imagem.',
      })),
      errors: [],
    });
    expect(listStudio3DItems()[0]?.multiviewTraces?.[0]?.references[0]?.passedToGenerationEngine).toBe(false);
    setStudio3DMultiviewTraceState(item.id, operationId, 'submitted');
    const submittedTrace = listStudio3DItems()[0]?.multiviewTraces?.[0];
    expect(submittedTrace?.state).toBe('submitted');
    expect(submittedTrace?.references[0]).toMatchObject({ assetId: front, passedToGenerationEngine: true, consumedByEngine: null });
    setStudio3DMultiviewTraceState(item.id, operationId, 'completed', [front]);
    expect(listStudio3DItems()[0]?.multiviewTraces?.[0]).toMatchObject({
      state: 'completed',
      references: [
        { assetId: front, forwardedToOrchestrator: true, passedToGenerationEngine: true, consumedByEngine: true },
        { assetId: rear, forwardedToOrchestrator: true, passedToGenerationEngine: false, consumedByEngine: false, ignoredReason: 'Limite de uma imagem.' },
      ],
    });
  });

  it('desvincula uma referência sem apagar o Asset e protege referências usadas pela proveniência de GLB', () => {
    const item = createStudio3DItem({ name: 'Referências editáveis', type: 'vehicle', purpose: 'animation' });
    const front = 'a'.repeat(64);
    const side = 'b'.repeat(64);
    linkStudio3DReference(item.id, front, 'front');
    linkStudio3DReference(item.id, side, 'left_side');
    unlinkStudio3DReference(item.id, front);
    expect(listStudio3DItems()[0]).toMatchObject({
      referenceAssetIds: [side], primaryReferenceAssetId: side,
      referenceViews: { [side]: 'left_side' },
    });
    expect(() => unlinkStudio3DReference(item.id, side)).not.toThrow();
    linkStudio3DReference(item.id, front, 'front');
    linkStudio3DModelFile(item.id, 'c'.repeat(64), 'generated', {
      primaryReferenceAssetId: front, primaryReferenceSource: 'original', primaryReferenceOriginalAssetId: front,
    });
    expect(() => unlinkStudio3DReference(item.id, front)).toThrow(/preservar o histórico/);
    expect(listStudio3DItems()[0]?.referenceAssetIds).toContain(front);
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

  it('vincula uma geometria aprovada visualmente ao GLB pai, preservando SHA e alertas topológicos', () => {
    const item = createStudio3DItem({ name: 'Versão refinada', type: 'vehicle', purpose: 'static' });
    const assetId = 'd'.repeat(64);
    const provenance = {
      operationId: '3610f31c-e589-4f72-a6eb-676c3756bea7',
      sourceOperationId: 'c43c7b8c-9251-42f4-b234-d45a28c25c99',
      parentGlbSha256: 'a'.repeat(64),
      refinedSha256: assetId,
      approvedAt: Date.now(),
      approvalKind: 'visual_for_future_texturing' as const,
      topologyWarnings: ['222 arestas abertas', '520 arestas não-manifold'],
    };
    linkStudio3DRefinedGeometry(item.id, assetId, provenance);

    expect(listStudio3DItems()[0]).toMatchObject({
      status: 'needs_review',
      modelFiles: [{ assetId, source: 'refined', geometryRefinement: provenance }],
    });
    expect(() => linkStudio3DRefinedGeometry(item.id, assetId, { ...provenance, refinedSha256: 'e'.repeat(64) }))
      .toThrow(/proveniência/);
    expect(localStorage.getItem(storageKey)).not.toContain('data:model/gltf-binary');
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

  it('exclui somente o registro e planeja GLBs exclusivos sem atingir modelos compartilhados ou referências', () => {
    const removed = createStudio3DItem({ name: 'Remover com segurança', type: 'object', purpose: 'static' });
    const retained = createStudio3DItem({ name: 'Modelo que permanece', type: 'object', purpose: 'static' });
    const exclusiveModel = 'a'.repeat(64);
    const sharedModel = 'b'.repeat(64);
    const originalReference = 'c'.repeat(64);
    const sharedReference = 'd'.repeat(64);
    linkStudio3DReference(removed.id, originalReference);
    linkStudio3DModelFile(removed.id, exclusiveModel, 'imported');
    linkStudio3DModelFile(removed.id, sharedModel, 'generated');
    linkStudio3DReference(retained.id, sharedReference);
    linkStudio3DReference(retained.id, sharedModel);
    linkStudio3DModelFile(retained.id, sharedModel, 'generated');

    const plan = deleteStudio3DItem(removed.id);

    expect(plan.item.id).toBe(removed.id);
    expect(plan.exclusiveModelAssetIds).toEqual([exclusiveModel]);
    expect(plan.preservedModelAssetIds).toEqual([sharedModel]);
    expect(listStudio3DItems().map((item) => item.id)).toEqual([retained.id]);
    expect(listStudio3DItems()[0]?.referenceAssetIds).toEqual([sharedReference, sharedModel]);
    expect(listStudio3DItems()[0]?.modelFiles).toHaveLength(1);
    expect(plan.item.referenceAssetIds).toEqual([originalReference]);
  });

  it('remove somente a associação com projeto sem tocar versões ou referências', () => {
    const item = createStudio3DItem({ name: 'Desvincular projeto', type: 'vehicle', purpose: 'static' });
    const reference = 'e'.repeat(64);
    const model = 'f'.repeat(64);
    linkStudio3DReference(item.id, reference);
    linkStudio3DModelFile(item.id, model, 'generated');
    associateStudio3DItemWithProject(item.id, 'C:/Projects/keep');

    disassociateStudio3DItemFromProject(item.id);

    expect(listStudio3DItems()[0]).toMatchObject({
      projectAssociation: null,
      referenceAssetIds: [reference],
      modelFiles: [{ assetId: model, source: 'generated' }],
    });
  });
});
