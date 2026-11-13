import { ArrowDown, ArrowUp, Box, Camera, FileUp, ImagePlus, LoaderCircle, Maximize2, Sparkles, WandSparkles } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import type {
  ProjectAsset, Studio3DItemType, Studio3DLibraryItem, Studio3DModelQualityStatus,
  Studio3DPipelineStatus, Studio3DPurpose, Studio3DReferenceConcern, Studio3DReferenceView,
  Studio3DVisualReview,
} from '../types';
import { prepareProjectAssetFiles, projectAssetCategoryForMime, projectAssetFileAccept } from '../services/asset-files';
import { projectAssets } from '../services/project-assets';
import { studio3dGeneration, type Studio3DGenerationCompleted, type Studio3DGenerationFailed, type Studio3DGenerationProgress } from '../services/studio3d-generation';
import { analyzeStudio3DImage, prepareStudio3DImage, type Studio3DImageAssessment, type Studio3DPreparationOptions, type Studio3DPreparedImage } from '../services/studio3d-image-preparation';
import { studio3dTrellis, type Studio3DTrellisProgress, type Studio3DTrellisStatus } from '../services/studio3d-trellis';
import { Model3DViewer, type Model3DInspection } from './Model3DViewer';
import { Studio3DTrellisSetup } from './Studio3DTrellisSetup';
import {
  createStudio3DItem,
  isStudio3DItemSelection,
  linkStudio3DPreparedReference,
  linkStudio3DModelFile,
  linkStudio3DReference,
  listStudio3DItems,
  moveStudio3DReference,
  setStudio3DModelReview,
  setStudio3DPrimaryReference,
  setStudio3DReferenceConcerns,
  setStudio3DReferenceView,
  STUDIO_3D_ITEM_SELECT_EVENT,
  subscribeStudio3DLibrary,
  setStudio3DPipelineStatus,
} from '../services/studio3d-library';

const MAX_STUDIO_IMPORT_BYTES = 64 * 1024 * 1024;
const personalScope = { directory: '', personal: true } as const;

const itemTypeOptions: readonly { value: Studio3DItemType; label: string }[] = [
  { value: 'character', label: 'Personagem' },
  { value: 'creature', label: 'Criatura' },
  { value: 'vehicle', label: 'Veículo' },
  { value: 'object', label: 'Objeto' },
  { value: 'environment', label: 'Cenário' },
  { value: 'other', label: 'Outro' },
];

const purposeOptions: readonly { value: Studio3DPurpose; label: string }[] = [
  { value: 'static', label: 'Estático' },
  { value: 'rigging', label: 'Objetivo futuro: rigging' },
  { value: 'animation', label: 'Objetivo futuro: animação' },
  { value: 'concept', label: 'Referência / conceito' },
];

const statusLabels: Record<Studio3DPipelineStatus, string> = {
  awaiting_reference: 'Aguardando referência',
  ready_to_generate: 'Pronto para gerar',
  generating: 'Gerando',
  generated: 'Gerado',
  failed: 'Falhou',
  needs_review: 'Requer revisão',
};

const referenceViewOptions: readonly { value: Studio3DReferenceView; label: string }[] = [
  { value: 'front', label: 'Frente' }, { value: 'rear', label: 'Traseira' }, { value: 'side', label: 'Lateral' },
  { value: 'three_quarter', label: '3/4' }, { value: 'other', label: 'Complementar' },
];
const referenceConcernOptions: readonly { value: Studio3DReferenceConcern; label: string }[] = [
  { value: 'complex_background', label: 'Fundo complexo' }, { value: 'contains_text', label: 'Contém texto' },
  { value: 'promotional_art', label: 'Arte promocional' }, { value: 'highly_stylized', label: 'Muito estilizada/efeitos fortes' },
  { value: 'partial_or_complex_object', label: 'Objeto complexo ou parcial' },
];
const qualityStatusOptions: readonly { value: Studio3DModelQualityStatus; label: string }[] = [
  { value: 'failed', label: 'Falhou' }, { value: 'draft', label: 'Rascunho' },
  { value: 'improved', label: 'Melhorou' }, { value: 'promising', label: 'Promissor' },
  { value: 'approved_for_retopology', label: 'Aprovado para retopo' },
  { value: 'rejected_for_animation', label: 'Reprovado para animação' },
];
const qualityStatusLabels: Record<Studio3DModelQualityStatus, string> = {
  failed: 'Falhou', draft: 'Rascunho', improved: 'Melhorou', promising: 'Promissor',
  approved_for_retopology: 'Aprovado para retopo', rejected_for_animation: 'Reprovado para animação',
  low_fidelity: 'Baixa fidelidade (registro anterior)',
  needs_better_references: 'Requer melhores referências (registro anterior)',
  visually_validated: 'Validado visualmente (registro anterior)',
  ready_for_future_rig: 'Pronto para rig futuro (registro anterior)',
};
const legacyQualityStatusOptions: readonly { value: Studio3DModelQualityStatus; label: string }[] = [
  { value: 'low_fidelity', label: qualityStatusLabels.low_fidelity },
  { value: 'needs_better_references', label: qualityStatusLabels.needs_better_references },
  { value: 'visually_validated', label: qualityStatusLabels.visually_validated },
  { value: 'ready_for_future_rig', label: qualityStatusLabels.ready_for_future_rig },
];
const visualReviewOptions: readonly { value: Studio3DVisualReview; label: string }[] = [
  { value: 'not_reviewed', label: 'Ainda não revisado' }, { value: 'geometry_acceptable', label: 'Geometria aceitável' },
  { value: 'geometry_deformed', label: 'Geometria deformada' }, { value: 'insufficient_detail', label: 'Detalhes insuficientes' },
  { value: 'not_ready_for_rig', label: 'Não pronto para rig' },
];

const complexItemTypes: readonly Studio3DItemType[] = ['character', 'creature', 'vehicle', 'environment'];
const defaultPreparationOptions: Studio3DPreparationOptions = { cropToObject: true, removeBackground: true };

function itemTypeLabel(type: Studio3DItemType): string {
  return itemTypeOptions.find((option) => option.value === type)?.label ?? 'Outro';
}

function purposeLabel(purpose: Studio3DPurpose): string {
  return purposeOptions.find((option) => option.value === purpose)?.label ?? 'Referência / conceito';
}

function dateLabel(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString('pt-BR');
}

export function Model3DWorkspace({ projectDirectory, nativeAvailable }: { projectDirectory: string; nativeAvailable: boolean }) {
  const referenceInputRef = useRef<HTMLInputElement>(null);
  const modelInputRef = useRef<HTMLInputElement>(null);
  const additionalReferenceInputRef = useRef<HTMLInputElement>(null);
  const libraryRequestRef = useRef(0);
  const generationOperationRef = useRef<string | null>(null);
  const generationItemRef = useRef<string | null>(null);
  const [items, setItems] = useState<Studio3DLibraryItem[]>([]);
  const [personalAssets, setPersonalAssets] = useState<ProjectAsset[]>([]);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [itemType, setItemType] = useState<Studio3DItemType>('object');
  const [purpose, setPurpose] = useState<Studio3DPurpose>('static');
  const [referenceFiles, setReferenceFiles] = useState<File[]>([]);
  const [additionalReferenceFiles, setAdditionalReferenceFiles] = useState<File[]>([]);
  const [additionalReferenceView, setAdditionalReferenceView] = useState<Studio3DReferenceView>('other');
  const [preparationOptions, setPreparationOptions] = useState<Studio3DPreparationOptions>(defaultPreparationOptions);
  const [preparingImage, setPreparingImage] = useState(false);
  const [generationInputSource, setGenerationInputSource] = useState<'original' | 'prepared'>('original');
  const [modelFiles, setModelFiles] = useState<File[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [referencePreview, setReferencePreview] = useState<{ filename: string; dataUrl: string } | null>(null);
  const [preparedPreview, setPreparedPreview] = useState<{ filename: string; dataUrl: string } | null>(null);
  const [selectedModelAssetId, setSelectedModelAssetId] = useState<string | null>(null);
  const [modelPreview, setModelPreview] = useState<{ asset: ProjectAsset; dataUrl: string } | null>(null);
  const [modelInspection, setModelInspection] = useState<Model3DInspection | null>(null);
  const [modelLoadError, setModelLoadError] = useState<string | null>(null);
  const [selectedReferenceAssetId, setSelectedReferenceAssetId] = useState<string | null>(null);
  const [generation, setGeneration] = useState<Studio3DGenerationProgress | null>(null);
  const [generating, setGenerating] = useState(false);
  const [engine, setEngine] = useState<'triposr' | 'trellis'>('triposr');
  const [trellisAvailability, setTrellisAvailability] = useState<Studio3DTrellisStatus['status']>('absent');
  const [trellisProgress, setTrellisProgress] = useState<Studio3DTrellisProgress | null>(null);
  const [trellisMessage, setTrellisMessage] = useState<string | null>(null);
  const trellisOperationRef = useRef<string | null>(null);
  const [savingReferences, setSavingReferences] = useState(false);
  const [referenceImageAssessment, setReferenceImageAssessment] = useState<Studio3DImageAssessment | null>(null);
  const [reviewQuality, setReviewQuality] = useState<Studio3DModelQualityStatus>('draft');
  const [reviewVerdict, setReviewVerdict] = useState<Studio3DVisualReview>('not_reviewed');
  const [reviewObservations, setReviewObservations] = useState('');
  const [confirmFutureRig, setConfirmFutureRig] = useState(false);
  const [compareVersionsOpen, setCompareVersionsOpen] = useState(false);
  const [comparisonModelAssetId, setComparisonModelAssetId] = useState<string | null>(null);
  const [comparisonModelPreview, setComparisonModelPreview] = useState<{ asset: ProjectAsset; dataUrl: string } | null>(null);
  const [comparisonLoadError, setComparisonLoadError] = useState<string | null>(null);
  const [, setComparisonLoadCount] = useState(0);
  const selectedItem = items.find((item) => item.id === selectedItemId) ?? null;
  const assetsById = useMemo(() => new Map(personalAssets.map((asset) => [asset.assetId, asset])), [personalAssets]);
  const selectedReferences = useMemo(
    () => selectedItem?.referenceAssetIds.map((assetId) => assetsById.get(assetId)).filter((asset): asset is ProjectAsset => Boolean(asset)) ?? [],
    [assetsById, selectedItem],
  );
  const selectedOriginalReference = selectedReferences.find((asset) => asset.assetId === selectedReferenceAssetId && asset.mime.startsWith('image/'))
    ?? selectedReferences.find((asset) => asset.mime.startsWith('image/')) ?? null;
  const preparedReferenceLinks = useMemo(
    () => selectedItem?.preparedReferences?.filter((prepared) => prepared.originalAssetId === selectedOriginalReference?.assetId)
      .sort((left, right) => right.preparedAt - left.preparedAt) ?? [],
    [selectedItem, selectedOriginalReference?.assetId],
  );
  const selectedPreparedReference = preparedReferenceLinks[0] ?? null;
  const selectedPreparedAsset = selectedPreparedReference ? assetsById.get(selectedPreparedReference.assetId) ?? null : null;
  const selectedModels = useMemo(
    () => selectedItem?.modelFiles.map((modelFile) => ({ modelFile, asset: assetsById.get(modelFile.assetId) })) ?? [],
    [assetsById, selectedItem],
  );
  const selectedModelFile = selectedModels.find(({ modelFile }) => modelFile.assetId === selectedModelAssetId) ?? selectedModels[0] ?? null;
  const comparisonModels = selectedModels.filter(({ modelFile, asset }) => modelFile.assetId !== selectedModelFile?.modelFile.assetId
    && asset?.fileAvailable && ['model/gltf-binary', 'model/gltf+json'].includes(asset.mime));
  const comparisonModel = comparisonModels.find(({ modelFile }) => modelFile.assetId === comparisonModelAssetId) ?? comparisonModels[0] ?? null;
  const selectedModelReview = selectedItem && selectedModelFile
    ? selectedItem.modelReviews?.[selectedModelFile.modelFile.assetId] ?? null
    : null;
  const selectedReferenceConcerns = selectedItem && selectedReferenceAssetId
    ? selectedItem.referenceConcerns?.[selectedReferenceAssetId] ?? []
    : [];
  const automaticReferenceWarnings = [
    ...(referenceImageAssessment?.warnings ?? []),
    selectedItem && selectedReferences.length === 1 && complexItemTypes.includes(selectedItem.type)
      ? 'Uma vista única de personagem, criatura, veículo ou cenário deixa lados importantes sem observação.' : null,
  ].filter((warning): warning is string => Boolean(warning));
  const canConsiderFutureRig = Boolean(modelInspection && modelInspection.topologyAnalysis === 'complete'
    && modelInspection.connectedParts !== null && modelInspection.connectedParts > 0 && modelInspection.meshesWithNormals > 0
    && modelInspection.boundaryEdges === 0 && modelInspection.nonManifoldEdges === 0
    && modelInspection.degenerateTriangles === 0 && reviewVerdict === 'geometry_acceptable');

  useEffect(() => {
    if (!nativeAvailable) return;
    let active = true;
    void studio3dTrellis.status().then((status) => { if (active) setTrellisAvailability(status.status); }).catch(() => { if (active) setTrellisAvailability('invalid'); });
    let dispose: (() => void) | null = null;
    void studio3dTrellis.listen((progress) => {
      if (trellisOperationRef.current === progress.operationId) setTrellisProgress(progress);
    }, (snapshot) => {
      const op = snapshot.result.operationId;
      if (trellisOperationRef.current !== op) return;
      trellisOperationRef.current = null;
      localStorage.removeItem('normandy:studio3d-trellis-operation:v1');
      setTrellisProgress(null);
      setGenerating(false);
      if (snapshot.status === 'completed') setTrellisMessage(`TRELLIS concluiu o GLB em staging: ${String(snapshot.result.outputPath ?? 'arquivo preservado')}. Não foi cadastrado na biblioteca.`);
      else if (snapshot.status === 'failed') setTrellisMessage(snapshot.result.cancelled ? 'Geração TRELLIS cancelada; staging e logs parciais foram preservados.' : `Falha TRELLIS: ${snapshot.result.error}`);
    }).then((disposeListener) => { if (active) dispose = disposeListener; else disposeListener(); });
    const saved = localStorage.getItem('normandy:studio3d-trellis-operation:v1');
    if (saved && /^[a-f0-9-]{36}$/i.test(saved)) {
      setEngine('trellis');
      trellisOperationRef.current = saved;
      void studio3dTrellis.operationStatus(saved).then((snapshot) => {
        if (!active || !snapshot) return;
        if (snapshot.status === 'running') { setTrellisProgress(snapshot.result); setGenerating(true); }
        else if (snapshot.status === 'completed') { localStorage.removeItem('normandy:studio3d-trellis-operation:v1'); trellisOperationRef.current = null; setTrellisMessage(`TRELLIS concluiu o GLB em staging: ${String(snapshot.result.outputPath ?? 'arquivo preservado')}. Não foi cadastrado na biblioteca.`); }
        else if (snapshot.status === 'failed') { localStorage.removeItem('normandy:studio3d-trellis-operation:v1'); trellisOperationRef.current = null; setTrellisMessage(snapshot.result.cancelled ? 'Geração TRELLIS cancelada.' : `Falha TRELLIS: ${snapshot.result.error}`); }
      }).catch((reason: unknown) => setTrellisMessage(reason instanceof Error ? reason.message : 'Não foi possível recuperar o estado TRELLIS.'));
    }
    return () => { active = false; dispose?.(); };
  }, [nativeAvailable]);

  const refreshLibrary = useCallback(async () => {
    const request = ++libraryRequestRef.current;
    setLoading(true);
    setError(null);
    try {
      const nextItems = listStudio3DItems();
      const nextAssets = nativeAvailable ? await projectAssets.list(personalScope) : [];
      if (request !== libraryRequestRef.current) return;
      setItems(nextItems);
      setPersonalAssets(nextAssets);
      setSelectedItemId((current) => current && nextItems.some((item) => item.id === current) ? current : nextItems[0]?.id ?? null);
    } catch (reason) {
      if (request !== libraryRequestRef.current) return;
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (request === libraryRequestRef.current) setLoading(false);
    }
  }, [nativeAvailable]);

  useEffect(() => {
    setSelectedModelAssetId(selectedItem?.modelFiles[0]?.assetId ?? null);
    setModelPreview(null);
    setModelInspection(null);
    setModelLoadError(null);
  }, [selectedItem?.id]);

  useEffect(() => {
    const preferred = selectedItem?.primaryReferenceAssetId;
    setSelectedReferenceAssetId(preferred && selectedItem?.referenceAssetIds.includes(preferred)
      ? preferred : selectedItem?.referenceAssetIds[0] ?? null);
  }, [selectedItem?.id, selectedItem?.primaryReferenceAssetId, selectedItem?.referenceAssetIds[0]]);

  useEffect(() => {
    setGenerationInputSource('original');
  }, [selectedReferenceAssetId]);

  useEffect(() => {
    if (!nativeAvailable) return;
    let active = true;
    let unlisten: (() => void) | null = null;
    const onProgress = (event: Studio3DGenerationProgress) => {
      if (generationOperationRef.current === event.operationId) setGeneration(event);
    };
    const onCompleted = (event: Studio3DGenerationCompleted) => {
      if (generationOperationRef.current !== event.operationId) return;
      const itemId = event.itemId ?? generationItemRef.current;
      generationOperationRef.current = null;
      generationItemRef.current = null;
      setGeneration(null);
      setGenerating(false);
      if (!itemId) {
        setError('O modelo foi armazenado nos Assets pessoais, mas o item de destino deixou de estar selecionado.');
        void refreshLibrary();
        return;
      }
      try {
        if (event.associationError) throw new Error(event.associationError);
        setSelectedItemId(itemId);
        setSelectedModelAssetId(event.asset.assetId);
        setNotice(`Modelo gerado localmente com ${event.provider}: ${event.vertices.toLocaleString('pt-BR')} vértices e ${event.triangles.toLocaleString('pt-BR')} triângulos. Entrada ${event.referenceSource === 'prepared' ? 'preparada' : 'original'} registrada por Asset ID. Prontidão para rigging/animação não foi validada.`);
        setError(null);
        void refreshLibrary();
      } catch (reason) {
        setError(`O GLB foi preservado em Meus modelos/Assets pessoais, mas o vínculo ao item falhou: ${reason instanceof Error ? reason.message : String(reason)}`);
        void refreshLibrary();
      }
    };
    const onFailed = (event: Studio3DGenerationFailed) => {
      if (generationOperationRef.current !== event.operationId) return;
      generationOperationRef.current = null;
      generationItemRef.current = null;
      setGeneration(null);
      setGenerating(false);
      void refreshLibrary().then(() => {
        if (event.cancelled) setNotice('Geração cancelada. Nenhum GLB parcial foi registrado.');
        else setError(event.error);
      });
    };
    void studio3dGeneration.listen(onProgress, onCompleted, onFailed).then((dispose) => {
      if (active) {
        unlisten = dispose;
      } else dispose();
    }).catch((reason: unknown) => {
      if (active) setError(`Não foi possível acompanhar o andamento da geração: ${reason instanceof Error ? reason.message : String(reason)}`);
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [nativeAvailable, refreshLibrary]);

  useEffect(() => {
    void refreshLibrary();
    const unsubscribeLibrary = subscribeStudio3DLibrary(() => void refreshLibrary());
    const unsubscribeAssets = projectAssets.subscribe(personalScope, () => void refreshLibrary());
    const selectItem = (event: Event) => {
      if (isStudio3DItemSelection(event)) setSelectedItemId(event.detail);
    };
    window.addEventListener(STUDIO_3D_ITEM_SELECT_EVENT, selectItem);
    return () => {
      unsubscribeLibrary();
      unsubscribeAssets();
      window.removeEventListener(STUDIO_3D_ITEM_SELECT_EVENT, selectItem);
    };
  }, [refreshLibrary]);

  useEffect(() => {
    const reference = selectedReferences.find((asset) => asset.assetId === selectedReferenceAssetId && asset.mime.startsWith('image/'))
      ?? selectedReferences.find((asset) => asset.mime.startsWith('image/'));
    if (!nativeAvailable || !reference) {
      setReferencePreview(null);
      return;
    }
    let active = true;
    void projectAssets.read(personalScope, reference.assetId).then((file) => {
      if (active) setReferencePreview({ filename: file.asset.filename, dataUrl: file.dataUrl });
    }).catch(() => {
      if (active) setReferencePreview(null);
    });
    return () => { active = false; };
  }, [nativeAvailable, selectedReferences, selectedReferenceAssetId]);

  useEffect(() => {
    let active = true;
    setReferenceImageAssessment(null);
    if (!referencePreview) return () => { active = false; };
    void analyzeStudio3DImage(referencePreview.dataUrl).then((assessment) => {
      if (active) setReferenceImageAssessment(assessment);
    }).catch((reason: unknown) => {
      if (active) setModelLoadError(reason instanceof Error ? reason.message : 'A análise local da referência não pôde ser concluída.');
    });
    return () => { active = false; };
  }, [referencePreview]);

  useEffect(() => {
    setPreparedPreview(null);
    const assetId = selectedPreparedReference?.assetId;
    if (!nativeAvailable || !selectedPreparedAsset?.fileAvailable || !assetId) return;
    let active = true;
    void projectAssets.read(personalScope, assetId).then((file) => {
      if (!active) return;
      if (file.asset.assetId !== assetId || file.asset.sha256 !== assetId
        || !file.dataUrl.startsWith(`data:${file.asset.mime};base64,`)) throw new Error('A imagem preparada não corresponde ao Asset pessoal verificado.');
      setPreparedPreview({ filename: file.asset.filename, dataUrl: file.dataUrl });
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : 'Não foi possível reler a imagem preparada.');
    });
    return () => { active = false; };
  }, [nativeAvailable, selectedPreparedAsset?.fileAvailable, selectedPreparedReference?.assetId]);

  useEffect(() => {
    setPreparedPreview(null);
    const assetId = selectedPreparedReference?.assetId;
    if (!nativeAvailable || !selectedPreparedAsset?.fileAvailable || !assetId) return;
    let active = true;
    void projectAssets.read(personalScope, assetId).then((file) => {
      if (!active) return;
      if (file.asset.assetId !== assetId || file.asset.sha256 !== assetId
        || !file.dataUrl.startsWith(`data:${file.asset.mime};base64,`)) throw new Error('A versão preparada não corresponde ao Asset pessoal verificado.');
      setPreparedPreview({ filename: file.asset.filename, dataUrl: file.dataUrl });
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : 'Não foi possível reler a imagem preparada.');
    });
    return () => { active = false; };
  }, [nativeAvailable, selectedPreparedAsset?.fileAvailable, selectedPreparedReference?.assetId]);

  useEffect(() => {
    setModelInspection(null);
    setModelLoadError(null);
    if (!nativeAvailable || !selectedModelFile?.asset?.fileAvailable) {
      setModelPreview(null);
      return;
    }
    let active = true;
    const assetId = selectedModelFile.modelFile.assetId;
    void projectAssets.read(personalScope, assetId).then((file) => {
      if (!active) return;
      if (file.asset.assetId !== assetId || file.asset.sha256 !== assetId
        || !file.dataUrl.startsWith(`data:${file.asset.mime};base64,`)) {
        throw new Error('Os bytes do modelo não correspondem ao Asset ID/SHA-256 registrado.');
      }
      setModelPreview({ asset: file.asset, dataUrl: file.dataUrl });
    }).catch((reason: unknown) => {
      if (!active) return;
      setModelPreview(null);
      setModelLoadError(reason instanceof Error ? reason.message : 'Não foi possível ler o modelo original da biblioteca pessoal.');
    });
    return () => { active = false; };
  }, [nativeAvailable, selectedItem?.id, selectedModelFile?.asset?.fileAvailable, selectedModelFile?.modelFile.assetId]);

  useEffect(() => {
    setReviewQuality(selectedModelReview?.qualityStatus ?? 'draft');
    setReviewVerdict(selectedModelReview?.visualReview ?? 'not_reviewed');
    setReviewObservations(selectedModelReview?.observations ?? '');
    setConfirmFutureRig(false);
  }, [selectedItem?.id, selectedModelFile?.modelFile.assetId, selectedModelReview?.qualityStatus, selectedModelReview?.visualReview, selectedModelReview?.observations]);

  const receiveModelInspection = useCallback((inspection: Model3DInspection) => setModelInspection(inspection), []);
  const receiveModelViewerError = useCallback((message: string | null) => setModelLoadError(message), []);
  const trackComparisonInspection = useCallback((_inspection: Model3DInspection) => setComparisonLoadCount((count) => count + 1), []);
  const ignoreComparisonViewerError = useCallback((_message: string | null) => undefined, []);

  useEffect(() => {
    setComparisonModelAssetId((current) => comparisonModels.some(({ modelFile }) => modelFile.assetId === current)
      ? current : comparisonModels[0]?.modelFile.assetId ?? null);
  }, [selectedItem?.id, selectedModelFile?.modelFile.assetId, comparisonModels]);

  useEffect(() => {
    setComparisonModelPreview(null);
    setComparisonLoadError(null);
    const asset = comparisonModel?.asset;
    if (!compareVersionsOpen || !nativeAvailable || !asset?.fileAvailable
      || !['model/gltf-binary', 'model/gltf+json'].includes(asset.mime)) return;
    let active = true;
    void projectAssets.read(personalScope, asset.assetId).then((file) => {
      if (!active) return;
      if (file.asset.assetId !== asset.assetId || file.asset.sha256 !== asset.assetId
        || !file.dataUrl.startsWith(`data:${file.asset.mime};base64,`)) {
        throw new Error('A versão de comparação não corresponde ao Asset ID/SHA-256 registrado.');
      }
      setComparisonModelPreview({ asset: file.asset, dataUrl: file.dataUrl });
    }).catch((reason: unknown) => {
      if (active) setComparisonLoadError(reason instanceof Error ? reason.message : 'Não foi possível carregar a versão de comparação.');
    });
    return () => { active = false; };
  }, [compareVersionsOpen, nativeAvailable, comparisonModel?.asset?.assetId, comparisonModel?.asset?.fileAvailable, comparisonModel?.asset?.mime]);

  async function generateModel() {
    setError(null);
    setNotice(null);
    const originalReference = selectedOriginalReference;
    if (!nativeAvailable) {
      setError('A geração local exige a janela Tauri Desktop. Nenhuma inferência foi iniciada.');
      return;
    }
    if (!selectedItem || !originalReference) {
      setError('Selecione um item do Estúdio e uma imagem de referência pessoal antes de gerar.');
      return;
    }
    if (generationInputSource === 'prepared' && (!selectedPreparedReference || !selectedPreparedAsset?.fileAvailable)) {
      setError('Prepare uma versão da imagem principal antes de escolhê-la como entrada. Nenhuma inferência foi iniciada.');
      return;
    }
    const inputAssetId = generationInputSource === 'prepared' ? selectedPreparedReference?.assetId : originalReference.assetId;
    if (!inputAssetId) {
      setError('A entrada de geração selecionada não está disponível nos Assets pessoais.');
      return;
    }
    if (engine === 'trellis') {
      if (trellisAvailability !== 'available') { setError('TRELLIS.2 não está disponível. Configure e verifique o runtime antes de gerar.'); return; }
      const operationId = crypto.randomUUID();
      setGenerating(true); setTrellisMessage(null); trellisOperationRef.current = operationId;
      localStorage.setItem('normandy:studio3d-trellis-operation:v1', operationId);
      try {
        const accepted = await studio3dTrellis.start(operationId, inputAssetId);
        if (accepted !== operationId) throw new Error('O backend retornou um identificador TRELLIS diferente.');
      } catch (reason) {
        trellisOperationRef.current = null; localStorage.removeItem('normandy:studio3d-trellis-operation:v1'); setGenerating(false);
        setError(reason instanceof Error ? reason.message : String(reason));
      }
      return;
    }
    setGenerating(true);
    generationItemRef.current = selectedItem.id;
    try {
      setStudio3DPipelineStatus(selectedItem.id, 'generating');
      await studio3dGeneration.start(selectedItem.id, inputAssetId, {
        referenceSource: generationInputSource,
        originalReferenceAssetId: originalReference.assetId,
      }, (operationId) => {
        generationOperationRef.current = operationId;
        setGeneration({ operationId, stage: 'starting', message: 'Aguardando o processo local Modelado/DirectML…', completed: null, total: null });
      });
    } catch (reason) {
      generationItemRef.current = null;
      setGenerating(false);
      const message = reason instanceof Error ? reason.message : String(reason);
      try { setStudio3DPipelineStatus(selectedItem.id, 'failed', message); } catch { /* Preserve the original native error. */ }
      void refreshLibrary().then(() => setError(message));
    }
  }

  async function cancelGeneration() {
    if (engine === 'trellis') {
      const operationId = trellisOperationRef.current;
      if (!operationId) return;
      try { await studio3dTrellis.cancel(operationId); setTrellisMessage('Cancelamento solicitado ao processo TRELLIS…'); }
      catch (reason) { setError(`Não foi possível cancelar TRELLIS: ${reason instanceof Error ? reason.message : String(reason)}`); }
      return;
    }
    const operationId = generationOperationRef.current;
    if (!operationId) return;
    try {
      await studio3dGeneration.cancel(operationId);
      setGeneration((current) => current ? { ...current, stage: 'cancelling', message: 'Cancelamento solicitado; encerrando o processo local…' } : current);
    } catch (reason) {
      setError(`Não foi possível cancelar a geração: ${reason instanceof Error ? reason.message : String(reason)}`);
    }
  }

  function changeFiles(event: ChangeEvent<HTMLInputElement>, kind: 'references' | 'models' | 'additional-references') {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    if (kind === 'references') setReferenceFiles((current) => [...current, ...files]);
    else if (kind === 'models') setModelFiles((current) => [...current, ...files]);
    else setAdditionalReferenceFiles((current) => [...current, ...files]);
    setError(null);
  }

  async function saveAdditionalReferences() {
    setError(null);
    setNotice(null);
    if (!nativeAvailable || !selectedItem || additionalReferenceFiles.length === 0) {
      setError('Selecione um item existente e uma ou mais imagens para adicionar vistas.');
      return;
    }
    setSavingReferences(true);
    try {
      const prepared = await prepareProjectAssetFiles(additionalReferenceFiles);
      if (prepared.some((file) => projectAssetCategoryForMime(file.mime, file.filename) !== 'images')) {
        throw new Error('Referências 3D aceitam somente PNG, JPEG ou WebP.');
      }
      const total = [...selectedReferences.map((asset) => asset.size), ...prepared.map((file) => file.size)].reduce((sum, size) => sum + size, 0);
      if (total > MAX_STUDIO_IMPORT_BYTES) throw new Error('As referências deste item excederiam o limite cumulativo de 64 MiB.');
      if (selectedItem.referenceAssetIds.length + prepared.length > 100) throw new Error('O item excederia o limite de 100 imagens de referência.');
      for (const attachment of prepared) {
        const imported = await projectAssets.add(personalScope, attachment);
        linkStudio3DReference(selectedItem.id, imported.assetId, additionalReferenceView);
      }
      setAdditionalReferenceFiles([]);
      setNotice(`${prepared.length} referência(s) adicionada(s) ao item. O Modelado 0.2.0 ainda recebe uma única imagem principal por geração; as demais ficam organizadas para contexto e revisão.`);
      await refreshLibrary();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      await refreshLibrary();
    } finally {
      setSavingReferences(false);
    }
  }

  async function createPreparedReference() {
    setError(null);
    setNotice(null);
    if (!nativeAvailable || !selectedItem || !selectedOriginalReference || !referencePreview) {
      setError('Selecione um item e aguarde a leitura verificada da imagem original antes de preparar.');
      return;
    }
    setPreparingImage(true);
    try {
      const result: Studio3DPreparedImage = await prepareStudio3DImage(
        referencePreview.dataUrl,
        selectedOriginalReference.filename,
        preparationOptions,
      );
      const [attachment] = await prepareProjectAssetFiles([result.file]);
      if (!attachment) throw new Error('A imagem preparada não produziu um arquivo PNG.');
      const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await result.file.arrayBuffer())))
        .map((byte) => byte.toString(16).padStart(2, '0')).join('');
      if (digest === selectedOriginalReference.assetId) {
        throw new Error('A preparação não alterou os bytes; a imagem original foi preservada e nenhum duplicado foi criado.');
      }
      const existingAssets = await projectAssets.list(personalScope);
      const duplicate = existingAssets.find((asset) => asset.assetId === digest && asset.fileAvailable && asset.mime === 'image/png');
      const preparedAsset = duplicate ?? await projectAssets.add(personalScope, attachment);
      if (preparedAsset.assetId !== digest) throw new Error('O Asset preparado não corresponde aos bytes produzidos no canvas local.');
      linkStudio3DPreparedReference(selectedItem.id, {
        assetId: preparedAsset.assetId,
        originalAssetId: selectedOriginalReference.assetId,
        sourceWidth: result.assessment.width,
        sourceHeight: result.assessment.height,
        backgroundRemoved: result.backgroundRemoved,
        croppedAndCentered: result.croppedAndCentered,
      });
      setNotice(`Versão preparada salva como Asset pessoal independente (${result.width}×${result.height}). A imagem original não foi alterada.${result.backgroundRemoved ? ' Fundo transparente aplicado/retido.' : ' Fundo não removido; recorte e centralização foram aplicados quando detectáveis.'}`);
      await refreshLibrary();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      await refreshLibrary();
    } finally {
      setPreparingImage(false);
    }
  }

  function changeReferenceView(assetId: string, view: Studio3DReferenceView) {
    if (!selectedItem) return;
    try { setStudio3DReferenceView(selectedItem.id, assetId, view); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  }

  function selectPrimaryReference(assetId: string) {
    if (!selectedItem) return;
    try {
      setStudio3DPrimaryReference(selectedItem.id, assetId);
      setSelectedReferenceAssetId(assetId);
      setError(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  function toggleReferenceConcern(assetId: string, concern: Studio3DReferenceConcern, enabled: boolean) {
    if (!selectedItem) return;
    const current = selectedItem.referenceConcerns?.[assetId] ?? [];
    const concerns = enabled ? [...new Set([...current, concern])] : current.filter((entry) => entry !== concern);
    try { setStudio3DReferenceConcerns(selectedItem.id, assetId, concerns); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  }

  function saveModelReview() {
    if (!selectedItem || !selectedModelFile) {
      setError('Selecione um GLB/GLTF do item antes de salvar a revisão.');
      return;
    }
    try {
      const evidence = reviewQuality === 'ready_for_future_rig' && modelInspection ? {
        confirmedByUser: confirmFutureRig,
        topologyAnalysis: modelInspection.topologyAnalysis,
        meshesWithNormals: modelInspection.meshesWithNormals,
        connectedParts: modelInspection.connectedParts,
        boundaryEdges: modelInspection.boundaryEdges,
        nonManifoldEdges: modelInspection.nonManifoldEdges,
        degenerateTriangles: modelInspection.degenerateTriangles,
        visualReview: reviewVerdict,
      } : undefined;
      setStudio3DModelReview(selectedItem.id, selectedModelFile.modelFile.assetId, reviewQuality, reviewVerdict, evidence, reviewObservations);
      setNotice('Revisão manual salva para esta versão do modelo. Ela não representa validação de animação.');
      setError(null);
      void refreshLibrary();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  async function createItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    if (!name.trim() || name.trim().length > 120) {
      setError('Informe um nome de até 120 caracteres para o novo modelo 3D.');
      return;
    }
    if (!nativeAvailable && (referenceFiles.length > 0 || modelFiles.length > 0)) {
      setError('Importar arquivos do Estúdio 3D requer a janela Tauri Desktop. Nenhum arquivo foi consumido.');
      return;
    }

    setBusy(true);
    let item: Studio3DLibraryItem | null = null;
    try {
      const [preparedReferences, preparedModels] = await Promise.all([
        prepareProjectAssetFiles(referenceFiles),
        prepareProjectAssetFiles(modelFiles),
      ]);
      if (preparedReferences.some((file) => projectAssetCategoryForMime(file.mime, file.filename) !== 'images')) {
        throw new Error('Referências 3D aceitam somente imagens PNG, JPEG ou WebP.');
      }
      if (preparedModels.some((file) => projectAssetCategoryForMime(file.mime, file.filename) !== 'models')) {
        throw new Error('Meus modelos aceita somente arquivos GLB ou GLTF.');
      }
      const totalBytes = [...preparedReferences, ...preparedModels].reduce((sum, file) => sum + file.size, 0);
      if (totalBytes > MAX_STUDIO_IMPORT_BYTES) throw new Error('A seleção excede o limite temporário de 64 MiB por item.');

      item = createStudio3DItem({ name: name.trim(), type: itemType, purpose });
      setSelectedItemId(item.id);
      setName('');
      setReferenceFiles([]);
      setModelFiles([]);

      for (const attachment of preparedReferences) {
        const imported = await projectAssets.add(personalScope, attachment);
        linkStudio3DReference(item.id, imported.assetId);
      }
      for (const attachment of preparedModels) {
        const imported = await projectAssets.add(personalScope, attachment);
        linkStudio3DModelFile(item.id, imported.assetId, 'imported');
      }
      setNotice('Item 3D criado. Os arquivos permanecem no armazenamento pessoal de Assets; a geração ainda não foi executada.');
      await refreshLibrary();
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      setError(item ? `O item foi preservado, mas nem todos os arquivos puderam ser associados: ${message}` : message);
      await refreshLibrary();
    } finally {
      setBusy(false);
    }
  }

  return <section className="model3d-workspace" aria-label="Estúdio 3D">
    <header className="model3d-workspace__header">
      <div><span className="model3d-workspace__icon"><Box size={22} /></span><div><h1>Modelos 3D</h1><p>Gere modelos localmente a partir de imagens e organize suas versões sem depender de um projeto.</p></div></div>
      <div className="model3d-workspace__actions">
        <button type="button" className="secondary-button" disabled title="O histórico de pipeline será habilitado quando houver geração local integrada.">Histórico</button>
        <button type="button" className="secondary-button" disabled={!nativeAvailable || busy} onClick={() => modelInputRef.current?.click()} title="Seleciona arquivos no formulário Novo modelo 3D."><FileUp size={13} /> Importar 3D</button>
        <button type="button" className="secondary-button" disabled title="Configurações de geração 3D ainda indisponíveis">Configurações</button>
      </div>
    </header>
    {nativeAvailable && <Studio3DTrellisSetup nativeAvailable={nativeAvailable} onStatus={(status) => setTrellisAvailability(status.status)} />}
    {loading && <p className="studio3d-library__empty" role="status"><LoaderCircle size={13} className="spin" /> Consultando itens do Estúdio e Assets pessoais…</p>}

    <nav className="model3d-workspace__tabs" aria-label="Área de Modelos 3D">
      <button type="button" className="model3d-workspace__tab model3d-workspace__tab--active" aria-current="page"><Sparkles size={14} /> Novo modelo 3D</button>
      <span>Geração local · rigging/animação exigem validação</span>
    </nav>

    <div className="model3d-workspace__body">
      <form className="model3d-workspace__form" aria-label="Novo modelo 3D" onSubmit={(event) => void createItem(event)}>
        <div className="model3d-workspace__section-title"><WandSparkles size={14} /><strong>Novo modelo 3D</strong><small>Estruture um item e suas entradas</small></div>
        <p className="model3d-workspace__project-scope"><strong>Projeto de destino:</strong> {projectDirectory || 'nenhum — criação e biblioteca continuam disponíveis sem projeto'}</p>
        <label className="model3d-workspace__field"><strong>Nome do item</strong><input value={name} onChange={(event) => setName(event.currentTarget.value)} maxLength={120} placeholder="Ex.: Carro de corrida" aria-label="Nome do item 3D" /></label>
        <div className="model3d-workspace__field-row">
          <label className="model3d-workspace__field"><strong>Tipo do modelo</strong><select value={itemType} onChange={(event) => setItemType(event.currentTarget.value as Studio3DItemType)} aria-label="Tipo do modelo 3D">
            {itemTypeOptions.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}
          </select></label>
          <label className="model3d-workspace__field"><strong>Finalidade futura</strong><select value={purpose} onChange={(event) => setPurpose(event.currentTarget.value as Studio3DPurpose)} aria-label="Finalidade futura do modelo 3D">
            {purposeOptions.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}
          </select></label>
        </div>
        <div className="model3d-workspace__references"><strong><ImagePlus size={14} /> Referências de imagem</strong>
          <input ref={referenceInputRef} className="attachment-file-input" type="file" accept={projectAssetFileAccept(['images'])} multiple aria-label="Selecionar imagens de referência 3D" onChange={(event) => changeFiles(event, 'references')} />
          <button type="button" className="model3d-workspace__reference-add" disabled={busy || !nativeAvailable} onClick={() => referenceInputRef.current?.click()}><ImagePlus size={17} /><span>Adicionar imagens</span></button>
          <small>PNG, JPEG ou WebP · até 5 MiB por imagem. Os bytes ficam nos Assets pessoais; o item guarda apenas os Asset IDs.</small>
          {referenceFiles.map((file, index) => <small className="model3d-workspace__file" key={`${file.name}:${index}`}>{file.name} · {Math.ceil(file.size / 1024)} KiB</small>)}
        </div>
        <div className="model3d-workspace__references"><strong><FileUp size={14} /> Modelo existente (opcional)</strong>
          <input ref={modelInputRef} className="attachment-file-input" type="file" accept={projectAssetFileAccept(['models'])} multiple aria-label="Selecionar arquivos de modelo GLB ou GLTF" onChange={(event) => changeFiles(event, 'models')} />
          <button type="button" className="model3d-workspace__reference-add" disabled={busy || !nativeAvailable} onClick={() => modelInputRef.current?.click()}><FileUp size={17} /><span>Importar versão GLB/GLTF</span></button>
          <small>Arquivos importados são versões vinculadas ao item. Nenhuma worktree é reorganizada.</small>
          {modelFiles.map((file, index) => <small className="model3d-workspace__file" key={`${file.name}:${index}`}>{file.name} · {Math.ceil(file.size / 1024)} KiB</small>)}
        </div>
        {selectedItem && <div className="model3d-workspace__references model3d-workspace__add-views">
          <strong><ImagePlus size={14} /> Adicionar vistas ao item selecionado</strong>
          <input ref={additionalReferenceInputRef} className="attachment-file-input" type="file" accept={projectAssetFileAccept(['images'])} multiple aria-label="Selecionar vistas complementares" onChange={(event) => changeFiles(event, 'additional-references')} />
          <div className="model3d-workspace__field-row">
            <button type="button" className="model3d-workspace__reference-add" disabled={savingReferences || !nativeAvailable} onClick={() => additionalReferenceInputRef.current?.click()}><ImagePlus size={15} /> Selecionar imagens</button>
            <label className="model3d-workspace__field"><strong>Vista padrão deste lote</strong><select value={additionalReferenceView} onChange={(event) => setAdditionalReferenceView(event.currentTarget.value as Studio3DReferenceView)} aria-label="Vista das imagens adicionadas">
              {referenceViewOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select></label>
          </div>
          {additionalReferenceFiles.map((file, index) => <small className="model3d-workspace__file" key={`${file.name}:${index}`}>{file.name} · {Math.ceil(file.size / 1024)} KiB</small>)}
          <button type="button" className="secondary-button" disabled={savingReferences || additionalReferenceFiles.length === 0} onClick={() => void saveAdditionalReferences()}>{savingReferences ? 'Salvando vistas…' : `Adicionar ${additionalReferenceFiles.length || ''} vista(s)`}</button>
        </div>}
        {selectedReferences.length > 0 && <>
          <label className="model3d-workspace__field"><strong>Imagem principal</strong><select value={selectedReferenceAssetId ?? ''} onChange={(event) => selectPrimaryReference(event.currentTarget.value)} aria-label="Imagem de referência principal">
            {selectedReferences.filter((asset) => asset.mime.startsWith('image/')).map((asset, index) => <option key={asset.assetId} value={asset.assetId}>Original {index + 1} · {asset.filename}</option>)}
          </select></label>
          <fieldset className="model3d-workspace__input-choice" aria-label="Entrada usada na geração">
            <legend>Entrada explícita da geração</legend>
            <label><input type="radio" name="studio3d-generation-input" checked={generationInputSource === 'original'} onChange={() => setGenerationInputSource('original')} />Original · {selectedOriginalReference?.filename}</label>
            <label><input type="radio" name="studio3d-generation-input" checked={generationInputSource === 'prepared'} disabled={!selectedPreparedAsset?.fileAvailable} onChange={() => setGenerationInputSource('prepared')} />Preparada · {selectedPreparedAsset?.filename ?? 'ainda não criada'}</label>
          </fieldset>
          <div className="model3d-workspace__preparation" aria-label="Preparação opcional da imagem principal">
            <strong>Preparação opcional, sem alterar a original</strong>
            <label><input type="checkbox" checked={preparationOptions.cropToObject} onChange={(event) => setPreparationOptions((current) => ({ ...current, cropToObject: event.currentTarget.checked }))} />Recortar, centralizar e ampliar a área útil</label>
            <label><input type="checkbox" checked={preparationOptions.removeBackground} onChange={(event) => setPreparationOptions((current) => ({ ...current, removeBackground: event.currentTarget.checked }))} />Remover fundo apenas com máscara local plausível</label>
            {referenceImageAssessment && <small>{referenceImageAssessment.width}×{referenceImageAssessment.height} · fundo: {referenceImageAssessment.backgroundComplexity === 'transparent' ? 'já transparente' : referenceImageAssessment.backgroundComplexity === 'simple-border' ? 'borda uniforme; remoção heurística disponível' : 'fundo complexo; não remover automaticamente'}</small>}
            <button type="button" className="secondary-button" disabled={preparingImage || generating || !selectedOriginalReference || !referencePreview} onClick={() => void createPreparedReference()}>
              {preparingImage ? <LoaderCircle size={12} className="spin" /> : <ImagePlus size={12} />}{preparingImage ? 'Preparando imagem…' : selectedPreparedReference ? 'Criar nova versão preparada' : 'Criar versão preparada'}
            </button>
            <small>Preparação heurística local; confira o antes/depois. Arte/texto não são removidos por OCR.</small>
          </div>
          <fieldset className="model3d-workspace__input-choice" aria-label="Motor de geração">
            <legend>Motor de geração</legend>
            <label><input type="radio" name="studio3d-engine" checked={engine === 'triposr'} disabled={generating} onChange={() => setEngine('triposr')} />TripoSR · rápido · DirectML</label>
            <label><input type="radio" name="studio3d-engine" checked={engine === 'trellis'} disabled={generating || trellisAvailability !== 'available'} onChange={() => setEngine('trellis')} />TRELLIS.2 · {trellisAvailability === 'available' ? 'disponível' : 'indisponível'}</label>
            {engine === 'trellis' && <small>TRELLIS.2 pode levar significativamente mais tempo e exige a GPU validada. O GLB permanece em staging até revisão.</small>}
          </fieldset>
          <div className="model3d-workspace__image-comparison" role="group" aria-label="Comparação visual da imagem original e preparada">
            <figure><figcaption>ORIGINAL · preservada</figcaption>{referencePreview ? <img src={referencePreview.dataUrl} alt={`Imagem original ${referencePreview.filename}`} /> : <span>Aguardando leitura verificada</span>}</figure>
            <figure><figcaption>PREPARADA · candidata</figcaption>{preparedPreview ? <img src={preparedPreview.dataUrl} alt={`Imagem preparada ${preparedPreview.filename}`} /> : <span>Ainda não há versão preparada</span>}</figure>
          </div>
          {selectedPreparedReference && <small>Preparada de {assetsById.get(selectedPreparedReference.originalAssetId)?.filename ?? 'imagem original'} · saída {selectedPreparedReference.backgroundRemoved ? 'fundo transparente' : 'fundo preservado'} · original preservada.</small>}
        </>}
        <aside className="model3d-workspace__guidance" aria-label="Orientação de qualidade das referências">
          <strong>Antes de gerar</strong>
          <small>Prefira um objeto isolado, fundo limpo e objeto inteiro. Adicione frente, traseira, lateral e 3/4 quando disponíveis; evite texto, arte promocional e efeitos fortes.</small>
          <small>As imagens complementares são armazenadas e organizadas. Cada motor usa somente a imagem principal selecionada nesta geração.</small>
          {automaticReferenceWarnings.length > 0 && <ul role="alert">{automaticReferenceWarnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
        </aside>
        <button type="submit" className="model3d-workspace__generate" disabled={busy || generating || !name.trim()}>{busy ? <LoaderCircle size={15} className="spin" /> : <Sparkles size={15} />}{busy ? 'Salvando item…' : 'Criar item 3D'}</button>
        {engine === 'trellis' && trellisAvailability !== 'available' && <p className="studio3d-library__error" role="status">TRELLIS.2 indisponível para geração. Consulte a verificação do motor acima.</p>}
        {generating && <div className="model3d-workspace__generation" role="status" aria-live="polite">
          {engine === 'trellis' ? <>
            <strong><LoaderCircle size={13} className="spin" /> {trellisProgress?.message ?? trellisMessage ?? 'Preparando TRELLIS.2…'}</strong>
            {trellisProgress?.completed !== null && trellisProgress?.total ? <progress max={trellisProgress.total} value={trellisProgress.completed} aria-label="Progresso TRELLIS.2" /> : <progress aria-label="Geração TRELLIS.2 em andamento" />}
            <small>Logs: {trellisProgress?.logsDirectory || 'aguardando início'} · a interface permanece disponível</small>
            <button type="button" className="secondary-button" onClick={() => void cancelGeneration()}>Cancelar TRELLIS.2</button>
          </> : <>
          <strong><LoaderCircle size={13} className="spin" /> {generation?.message ?? 'Preparando a geração local…'}</strong>
          {generation?.completed !== null && generation?.total ? <progress max={generation.total} value={generation.completed} aria-label="Progresso da geração local" /> : <progress aria-label="Geração local em andamento" />}
          <small>TripoSR local · DirectML obrigatório · nenhuma imagem enviada a serviço externo</small>
          <button type="button" className="secondary-button" onClick={() => void cancelGeneration()} disabled={generation?.stage === 'cancelling'}>Cancelar geração</button>
          </>}
        </div>}
        {!generating && trellisMessage && engine === 'trellis' && <p className="studio3d-library__notice" role="status">{trellisMessage}</p>}
        {error && <p className="studio3d-library__error" role="alert">{error}</p>}
        {notice && <p className="studio3d-library__notice" role="status">{notice}</p>}
      </form>

      <section className="model3d-workspace__preview" aria-label="Prévia e arquivos do item 3D">
        <header><strong><Box size={15} /> {selectedItem ? selectedItem.name : 'Pré-visualização 3D'}</strong><span role="status">{selectedItem ? statusLabels[selectedItem.status] : 'Sem item selecionado'}</span></header>
        <div className="model3d-workspace__viewport" role="region" aria-label="Visualizador 3D do item selecionado">
          <div className="model3d-workspace__grid" />
          {modelPreview
            ? <Model3DViewer key={modelPreview.asset.assetId} model={{ filename: modelPreview.asset.filename, mime: modelPreview.asset.mime, dataUrl: modelPreview.dataUrl }} onInspection={receiveModelInspection} onError={receiveModelViewerError} />
            : referencePreview
              ? <div className="model3d-workspace__reference-preview"><img src={referencePreview.dataUrl} alt={`Referência ${referencePreview.filename}`} /><small>Referência: {referencePreview.filename}</small></div>
              : <div className="model3d-workspace__placeholder"><Box size={54} strokeWidth={1.2} /><strong>{modelLoadError ? 'Modelo indisponível' : selectedModels.length > 0 ? 'Arquivo GLB/GLTF selecionado' : selectedItem ? 'Aguardando arquivo 3D' : 'Nenhum item selecionado'}</strong><small>{modelLoadError ?? (selectedModels.length > 0 ? 'Selecione uma versão em Arquivos do modelo para abrir no visualizador.' : 'Selecione uma imagem de referência e gere um modelo 3D local.')}</small></div>}
          {!modelPreview && <div className="model3d-workspace__viewport-tools"><button type="button" disabled aria-label="Tela cheia indisponível"><Maximize2 size={13} /></button><button type="button" disabled aria-label="Captura indisponível"><Camera size={13} /></button></div>}
        </div>
        <div className="model3d-workspace__context">
          <strong>Projeto de destino</strong><code title={projectDirectory}>{projectDirectory || 'Nenhum projeto ativo — criação e biblioteca continuam disponíveis'}</code>
          <strong>{selectedItem ? 'Detalhes e preparação' : 'Projeto ativo'}</strong>
          {selectedItem ? <>
            <small>{itemTypeLabel(selectedItem.type)} · {purposeLabel(selectedItem.purpose)} · Criado em {dateLabel(selectedItem.createdAt)}</small>
            <small>Pipeline: {statusLabels[selectedItem.status]}</small>
            <small>Referências: {selectedReferences.length} · Versões de modelo: {selectedModels.length}</small>
            {selectedReferences.length > 0 && <div className="model3d-workspace__reference-list" role="list" aria-label="Vistas de referência organizadas">
              {selectedReferences.map((asset, index) => {
                const assetConcerns = selectedItem.referenceConcerns?.[asset.assetId] ?? [];
                return <article className="model3d-workspace__reference-entry" role="listitem" key={asset.assetId}>
                  <button type="button" className="model3d-workspace__reference-select" aria-pressed={selectedReferenceAssetId === asset.assetId} onClick={() => selectPrimaryReference(asset.assetId)}>
                    <strong>{index + 1}. {asset.filename}</strong><small>{referenceViewOptions.find((view) => view.value === (selectedItem.referenceViews?.[asset.assetId] ?? 'other'))?.label ?? 'Complementar'} · {Math.ceil(asset.size / 1024)} KiB</small>
                    {selectedReferenceAssetId === asset.assetId && <span className="model3d-workspace__primary-reference">Principal da geração</span>}
                  </button>
                  <label className="model3d-workspace__compact-field"><span>Vista</span><select value={selectedItem.referenceViews?.[asset.assetId] ?? 'other'} aria-label={`Vista de ${asset.filename}`} onChange={(event) => changeReferenceView(asset.assetId, event.currentTarget.value as Studio3DReferenceView)}>
                    {referenceViewOptions.map((view) => <option key={view.value} value={view.value}>{view.label}</option>)}
                  </select></label>
                  <div className="model3d-workspace__reference-order">
                    <button type="button" className="icon-button" aria-label={`Mover ${asset.filename} para cima`} disabled={index === 0} onClick={() => { try { moveStudio3DReference(selectedItem.id, asset.assetId, -1); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); } }}><ArrowUp size={11} /></button>
                    <button type="button" className="icon-button" aria-label={`Mover ${asset.filename} para baixo`} disabled={index === selectedReferences.length - 1} onClick={() => { try { moveStudio3DReference(selectedItem.id, asset.assetId, 1); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); } }}><ArrowDown size={11} /></button>
                  </div>
                  <details className="model3d-workspace__concerns"><summary>Alertas da referência{assetConcerns.length > 0 ? ` · ${assetConcerns.length}` : ''}</summary>
                    <small>Autoavaliação manual; texto e estilo promocional não são detectados semanticamente pelo aplicativo.</small>
                    <div>{referenceConcernOptions.map((concern) => <label key={concern.value}><input type="checkbox" checked={assetConcerns.includes(concern.value)} onChange={(event) => toggleReferenceConcern(asset.assetId, concern.value, event.currentTarget.checked)} />{concern.label}</label>)}</div>
                  </details>
                </article>;
              })}
            </div>}
            {(automaticReferenceWarnings.length > 0 || selectedReferenceConcerns.length > 0) && <div className="model3d-workspace__reference-warnings" role="alert">
              {automaticReferenceWarnings.map((warning) => <small key={warning}>{warning}</small>)}
              {selectedReferenceConcerns.map((concern) => <small key={concern}>Autoavaliação: {referenceConcernOptions.find((option) => option.value === concern)?.label ?? concern}.</small>)}
            </div>}
            {selectedModels.length > 0 && <div className="model3d-workspace__model-files" role="group" aria-label="Versões de modelo 3D">
              {selectedModels.map(({ modelFile, asset }, index) => <button type="button" key={modelFile.assetId}
                className={selectedModelFile?.modelFile.assetId === modelFile.assetId ? 'model3d-workspace__model-file model3d-workspace__model-file--active' : 'model3d-workspace__model-file'}
                disabled={!asset?.fileAvailable}
                aria-pressed={selectedModelFile?.modelFile.assetId === modelFile.assetId}
                onClick={() => { setSelectedModelAssetId(modelFile.assetId); setModelLoadError(null); }}>
                <span>Versão {index + 1} · {asset?.filename ?? 'Arquivo pessoal indisponível'}</span>
                <small>{asset?.mime ?? 'GLB/GLTF'} · {modelFile.source === 'generated' ? 'gerado' : 'importado'} · revisão: {qualityStatusLabels[selectedItem.modelReviews?.[modelFile.assetId]?.qualityStatus ?? 'draft']}{modelFile.primaryReferenceAssetId ? ` · entrada ${modelFile.primaryReferenceSource === 'prepared' ? 'preparada' : 'original'}: ${assetsById.get(modelFile.primaryReferenceAssetId)?.filename ?? modelFile.primaryReferenceAssetId.slice(0, 12)}` : ''} · SHA-256 {modelFile.assetId.slice(0, 12)}…</small>
                {selectedItem.modelReviews?.[modelFile.assetId]?.observations && <small className="model3d-workspace__model-note">Obs.: {selectedItem.modelReviews[modelFile.assetId]?.observations}</small>}
              </button>)}
            </div>}
            {comparisonModels.length > 0 && <section className="model3d-workspace__version-comparison" aria-label="Comparação visual entre versões registradas">
              <header><strong>Comparação visual de versões</strong><button type="button" className="secondary-button" aria-expanded={compareVersionsOpen} onClick={() => setCompareVersionsOpen((open) => !open)}>
                {compareVersionsOpen ? 'Fechar comparação' : 'Comparar versões'}
              </button></header>
              {compareVersionsOpen && <>
                {comparisonModel && <label className="model3d-workspace__compact-field"><span>Comparar com</span><select aria-label="Versão para comparação" value={comparisonModel.modelFile.assetId} onChange={(event) => setComparisonModelAssetId(event.currentTarget.value)}>
                  {comparisonModels.map(({ modelFile, asset }) => <option key={modelFile.assetId} value={modelFile.assetId}>{asset?.filename ?? modelFile.assetId.slice(0, 12)}</option>)}
                </select></label>}
                {modelPreview && comparisonModelPreview ? <div className="model3d-workspace__comparison-viewers">
                  <figure><figcaption>SELECIONADA · {modelPreview.asset.filename}</figcaption><div className="model3d-workspace__comparison-viewport">
                    <Model3DViewer key={`compare-current:${modelPreview.asset.assetId}`} model={{ filename: modelPreview.asset.filename, mime: modelPreview.asset.mime, dataUrl: modelPreview.dataUrl }} onInspection={trackComparisonInspection} onError={ignoreComparisonViewerError} />
                  </div></figure>
                  <figure><figcaption>COMPARAÇÃO · {comparisonModelPreview.asset.filename}</figcaption><div className="model3d-workspace__comparison-viewport">
                    <Model3DViewer key={`compare-other:${comparisonModelPreview.asset.assetId}`} model={{ filename: comparisonModelPreview.asset.filename, mime: comparisonModelPreview.asset.mime, dataUrl: comparisonModelPreview.dataUrl }} onInspection={trackComparisonInspection} onError={ignoreComparisonViewerError} />
                  </div></figure>
                </div> : <small role={comparisonLoadError ? 'alert' : 'status'}>{comparisonLoadError ?? 'Carregando os Assets verificados para comparação…'}</small>}
              </>}
            </section>}
            {modelInspection ? <div className="model3d-workspace__inspection" role="region" aria-label="Inspeção da malha">
              <strong>Inspeção do arquivo selecionado</strong>
              <small>{modelInspection.vertices.toLocaleString('pt-BR')} vértices · {modelInspection.triangles.toLocaleString('pt-BR')} triângulos · {modelInspection.meshCount} malha(s) · {modelInspection.materialCount} material(is)</small>
              <small>{modelInspection.meshesWithUv} malha(s) com UV · {modelInspection.meshesWithoutUv} sem UV · {modelInspection.bones} osso(s) · {modelInspection.animations} animação(ões)</small>
              <small>{modelInspection.meshesWithNormals} malha(s) com normais · {modelInspection.meshesWithVertexColors} com cores por vértice · {modelInspection.textureCount} referência(s) de textura</small>
              <small>{modelInspection.topologyAnalysis === 'complete'
                ? `${modelInspection.connectedParts} parte(s) conectada(s) por índices · ${modelInspection.boundaryEdges} arestas abertas · ${modelInspection.nonManifoldEdges} arestas compartilhadas por mais de 2 faces · ${modelInspection.degenerateTriangles} triângulos com índices repetidos`
                : 'Análise topológica limitada a malhas de até 250.000 faces; conectividade/arestas não calculadas neste arquivo.'}</small>
              <small>{modelInspection.skinnedMeshes > 0 && modelInspection.bones > 0 ? 'Tem estrutura de skinning; a prontidão para rigging ainda exige revisão manual.' : 'Sem esqueleto/skin detectado; não está pronto para animação.'} Topologia não validada para deformação.</small>
              <small>Dimensões locais: {modelInspection.bounds.map((axis) => axis.toFixed(3)).join(' × ')}</small>
            </div> : selectedModels.length > 0 && <small>{modelLoadError ?? 'Selecione uma versão GLB/GLTF acima para visualizar e inspecionar a malha.'}</small>}
            {selectedModelFile && modelInspection && <form className="model3d-workspace__review" aria-label="Revisão manual do modelo" onSubmit={(event) => { event.preventDefault(); saveModelReview(); }}>
              <strong>Revisão manual desta versão</strong>
              <label className="model3d-workspace__compact-field"><span>Status de qualidade</span><select value={reviewQuality} onChange={(event) => setReviewQuality(event.currentTarget.value as Studio3DModelQualityStatus)} aria-label="Status de qualidade">
                {qualityStatusOptions.map((option) => <option key={option.value} value={option.value} disabled={option.value === 'ready_for_future_rig' && !canConsiderFutureRig}>{option.label}</option>)}
                <optgroup label="Status anteriores preservados">{legacyQualityStatusOptions.map((option) => <option key={option.value} value={option.value} disabled={option.value === 'ready_for_future_rig' && !canConsiderFutureRig}>{option.label}</option>)}</optgroup>
              </select></label>
              <label className="model3d-workspace__compact-field"><span>Parecer visual/manual</span><select value={reviewVerdict} onChange={(event) => setReviewVerdict(event.currentTarget.value as Studio3DVisualReview)} aria-label="Parecer visual manual">
                {visualReviewOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select></label>
              <label className="model3d-workspace__compact-field"><span>Observações (até 500 caracteres)</span><textarea aria-label="Observações da revisão" maxLength={500} value={reviewObservations} onChange={(event) => setReviewObservations(event.currentTarget.value)} placeholder="Fidelidade da silhueta, proporções, detalhes ou deformações…" /></label>
              {reviewQuality === 'ready_for_future_rig' && <label className="model3d-workspace__review-confirm"><input type="checkbox" checked={confirmFutureRig} onChange={(event) => setConfirmFutureRig(event.currentTarget.checked)} />Confirmo manualmente que a inspeção topológica e visual desta versão foi revisada para futura preparação de rig.</label>}
              <small>Salvar é uma decisão manual. “Pronto para rig futuro” não significa rigging feito nem modelo pronto para animação.</small>
              <button type="submit" className="secondary-button">Salvar avaliação</button>
              {selectedModelReview && <small>Avaliação salva em {new Date(selectedModelReview.reviewedAt).toLocaleString('pt-BR')} para esta versão.</small>}
            </form>}
            <small>Preview/arquivo usam o Asset pessoal verificado. Arquivos de Projeto permanecem separados.</small>
          </> : <small>O Estúdio é independente do projeto. O vínculo ao projeto só registra o destino; não copia arquivos nesta etapa.</small>}
          <button type="button" aria-label="Gerar modelo 3D" className="model3d-workspace__advanced" disabled={generating || preparingImage || (engine === 'trellis' && trellisAvailability !== 'available')} onClick={() => void generateModel()} title={!nativeAvailable ? 'A geração local exige a janela Tauri Desktop.' : engine === 'trellis' ? 'Gera localmente com TRELLIS.2; o GLB validado permanece em staging para revisão.' : 'Gera localmente com Modelado/TripoSR via DirectML; a entrada original ou preparada é enviada explicitamente.'}>
            {generating ? <LoaderCircle size={13} className="spin" /> : <Sparkles size={13} />}{generating ? 'Gerando modelo 3D…' : `Gerar modelo 3D · ${engine === 'trellis' ? 'TRELLIS.2' : 'TripoSR'}`}
          </button>
        </div>
      </section>
    </div>
  </section>;
}
