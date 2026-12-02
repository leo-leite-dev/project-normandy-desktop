import { ArrowDown, ArrowUp, Box, Camera, FileUp, ImagePlus, LoaderCircle, Maximize2, Sparkles, WandSparkles } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import type {
  ConnectionState, OpenCodeSession, ProjectAsset, Studio3DItemType, Studio3DLibraryItem, Studio3DModelQualityStatus,
  Studio3DPipelineStatus, Studio3DPurpose, Studio3DReferenceConcern, Studio3DReferenceView, Studio3DCameraMetadata,
  Studio3DReferencePurpose, Studio3DReferenceMetadata, Studio3DBackendId, Studio3DBackendMode,
  Studio3DComponentDefinition, Studio3DGeometryNodeBinding,
  Studio3DMechanicalPreparation,
  Studio3DMultiviewTrace,
  Studio3DVisualReview,
} from '../types';
import { prepareProjectAssetFiles, projectAssetCategoryForMime, projectAssetFileAccept } from '../services/asset-files';
import { projectAssets } from '../services/project-assets';
import {
  DEFAULT_STUDIO3D_REFERENCE_METADATA, STUDIO3D_REFERENCE_PERSPECTIVES,
  declaredStudio3DBackendCapabilities, prepareStudio3DMultiviewOperation, studio3dPerspectiveLabel, studio3dReferenceMetadata,
  validateStudio3DReferenceSet,
} from '../services/studio3d-asset-contracts';
import { studio3dGeneration, type Studio3DGenerationCompleted, type Studio3DGenerationFailed, type Studio3DGenerationProgress } from '../services/studio3d-generation';
import { analyzeStudio3DImage, prepareStudio3DImage, type Studio3DImageAssessment, type Studio3DPreparationOptions, type Studio3DPreparedImage } from '../services/studio3d-image-preparation';
import { studio3dTrellis, type Studio3DGenerationMode, type Studio3DTrellisProgress, type Studio3DTrellisStatus } from '../services/studio3d-trellis';
import { runStudio3DVisualHull, type Studio3DVisualHullReport, type Studio3DVisualHullSilhouetteComparison } from '../services/studio3d-visual-hull';
import { studio3dTrellisRefinement, type Studio3DGeometryReviewDecision, type Studio3DRefinementCompleted, type Studio3DRefinementPreview, type Studio3DRefinementProgress, type Studio3DRefinementReviewSummary, type Studio3DRefinementSource, type Studio3DRefinementSourcePreview } from '../services/studio3d-trellis-refinement';
import { Model3DViewer, type Model3DAssetInput, type Model3DInspection, type Model3DRegionSelectionState, type Model3DViewerHandle } from './Model3DViewer';
import { Studio3DComponentEditor } from './Studio3DComponentEditor';
import { Studio3DMechanicalPreparation as Studio3DMechanicalPreparationPanel } from './Studio3DMechanicalPreparation';
import { Studio3DModelRoundTripPanel } from './Studio3DModelRoundTripPanel';
import { Studio3DTrellisSetup } from './Studio3DTrellisSetup';
import { Studio3DMaterialLibrary } from './Studio3DMaterialLibrary';
import { Studio3DLibraryPanel } from './Studio3DLibraryPanel';
import type { Studio3DMaterial } from '../services/studio3d-materials';
import { openCode, type ModelSelection } from '../services/opencode';
import { runPaintPlanExperiment, type PaintPlanExperimentResult } from '../services/paint-plan-experiment';
import { loadAxelRyderV3PaintPlanPreview, type Studio3DPaintPlanStagePreview } from '../services/studio3d-paint-plan-stage';
import { visiblePaintFaceLayers, type Studio3DPaintFaceVisibility } from '../services/studio3d-paint-plan-binding';
import { compressFaceIdRanges, type Studio3DTopologyProposal } from '../services/studio3d-face-topology';
import { exportStudio3DGlbRoundTrip, type Studio3DGlbRoundTripResult } from '../services/studio3d-glb-roundtrip';
import type { RestoredStudio3DGlbMetadata } from '../services/studio3d-glb-roundtrip';
import type { Studio3DMechanicalAnalysis } from '../services/studio3d-mechanical-profile';
import {
  createStudio3DItem,
  isStudio3DItemSelection,
  linkStudio3DPreparedReference,
  linkStudio3DModelFile,
  linkStudio3DRefinedGeometry,
  linkStudio3DReference,
  listStudio3DItems,
  moveStudio3DReference,
  setStudio3DModelReview,
  setStudio3DModelComponents,
  setStudio3DModelMechanicalPreparation,
  linkStudio3DRoundTripModelVersion,
  setStudio3DPrimaryReference,
  setStudio3DReferenceConcerns,
  saveStudio3DMultiviewTrace,
  readStudio3DMultiviewTrace,
  setStudio3DMultiviewTraceState,
  setStudio3DReferenceMetadata,
  setStudio3DVisualHullSettings,
  setStudio3DReferenceValidationStates,
  unlinkStudio3DReference,
  STUDIO_3D_ITEM_SELECT_EVENT,
  subscribeStudio3DLibrary,
  setStudio3DPipelineStatus,
} from '../services/studio3d-library';

const MAX_STUDIO_IMPORT_BYTES = 64 * 1024 * 1024;
const personalScope = { directory: '', personal: true } as const;
const REFINEMENT_OPERATION_STORAGE_KEY = 'normandy:studio3d-trellis-refinement-operation:v1';
type Studio3DToolsTab = 'geometry' | 'refinement' | 'materials' | 'painting' | 'history';

async function deduplicateReferenceFiles(files: readonly File[], alreadyLinked: readonly string[] = []): Promise<{ files: File[]; duplicates: string[] }> {
  const seen = new Set(alreadyLinked.map((assetId) => assetId.toLowerCase()));
  const unique: File[] = [];
  const duplicates: string[] = [];
  for (const file of files) {
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())))
      .map((byte) => byte.toString(16).padStart(2, '0')).join('');
    if (seen.has(digest)) duplicates.push(file.name);
    else { seen.add(digest); unique.push(file); }
  }
  return { files: unique, duplicates };
}
const studio3DToolsTabs: readonly { id: Studio3DToolsTab; label: string }[] = [
  { id: 'geometry', label: 'Geometria' },
  { id: 'refinement', label: 'Refinamento' },
  { id: 'materials', label: 'Materiais' },
  { id: 'painting', label: 'Pintura · futura' },
  { id: 'history', label: 'Histórico' },
];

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
  ...STUDIO3D_REFERENCE_PERSPECTIVES.map((value) => ({ value, label: studio3dPerspectiveLabel(value) })),
  { value: 'other', label: 'Não identificada' },
];
const referencePurposeOptions: readonly { value: Studio3DReferencePurpose; label: string }[] = [
  { value: 'geometry', label: 'Geometria' }, { value: 'appearance', label: 'Aparência' },
  { value: 'geometry_and_appearance', label: 'Geometria e aparência' }, { value: 'detail', label: 'Detalhe de componente' },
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

export function Model3DWorkspace({ projectDirectory, nativeAvailable, personalMode, connection, connectedProviders, selectedModel, selectedModelConfigured, selectedModelSupportsTextInput, selectedModelSupportsTextOutput, selectedVariantConfigured, onConfigureProfile, onDedicatedSessionCreated }: {
  projectDirectory: string;
  nativeAvailable: boolean;
  personalMode?: boolean;
  connection?: ConnectionState;
  connectedProviders?: string[];
  selectedModel?: ModelSelection | null;
  selectedModelConfigured?: boolean;
  selectedModelSupportsTextInput?: boolean;
  selectedModelSupportsTextOutput?: boolean;
  selectedVariantConfigured?: boolean;
  onConfigureProfile?: () => void;
  onDedicatedSessionCreated?: (session: OpenCodeSession, personal: boolean) => void;
}) {
  const activePersonalMode = personalMode ?? false;
  const activeConnection = connection ?? 'disconnected';
  const activeConnectedProviders = connectedProviders ?? [];
  const activeSelectedModel = selectedModel ?? null;
  const activeSelectedModelConfigured = selectedModelConfigured ?? false;
  const activeSelectedProviderConnected = Boolean(activeSelectedModel && activeConnectedProviders.includes(activeSelectedModel.providerID));
  const activeSelectedModelSupportsTextInput = selectedModelSupportsTextInput ?? false;
  const activeSelectedModelSupportsTextOutput = selectedModelSupportsTextOutput ?? false;
  const activeSelectedVariantConfigured = selectedVariantConfigured ?? false;
  const referenceInputRef = useRef<HTMLInputElement>(null);
  const modelInputRef = useRef<HTMLInputElement>(null);
  const additionalReferenceInputRef = useRef<HTMLInputElement>(null);
  const libraryRequestRef = useRef(0);
  const previousSelectedItemIdRef = useRef<string | null>(null);
  const generationOperationRef = useRef<string | null>(null);
  const generationItemRef = useRef<string | null>(null);
  const [items, setItems] = useState<Studio3DLibraryItem[]>([]);
  const [personalAssets, setPersonalAssets] = useState<ProjectAsset[]>([]);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [activeToolsTab, setActiveToolsTab] = useState<Studio3DToolsTab>('geometry');
  const [showCreationForm, setShowCreationForm] = useState(false);
  const [name, setName] = useState('');
  const [itemType, setItemType] = useState<Studio3DItemType>('object');
  const [purpose, setPurpose] = useState<Studio3DPurpose>('static');
  const [referenceFiles, setReferenceFiles] = useState<File[]>([]);
  const [additionalReferenceFiles, setAdditionalReferenceFiles] = useState<File[]>([]);
  const [additionalReferenceView, setAdditionalReferenceView] = useState<Studio3DReferenceView>('free_perspective');
  const [additionalReferencePurpose, setAdditionalReferencePurpose] = useState<Studio3DReferencePurpose>('geometry_and_appearance');
  const [additionalReferencePriority, setAdditionalReferencePriority] = useState(50);
  const [preparationOptions, setPreparationOptions] = useState<Studio3DPreparationOptions>(defaultPreparationOptions);
  const [preparingImage, setPreparingImage] = useState(false);
  const [generationInputSource, setGenerationInputSource] = useState<'original' | 'prepared'>('original');
  const [modelFiles, setModelFiles] = useState<File[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [paintPlanTestBusy, setPaintPlanTestBusy] = useState(false);
  const [paintPlanTestRetryState, setPaintPlanTestRetryState] = useState<'ready' | 'checking' | 'active' | 'unknown'>('ready');
  const [paintPlanTestSessionId, setPaintPlanTestSessionId] = useState<string | null>(null);
  const [paintPlanTestResult, setPaintPlanTestResult] = useState<PaintPlanExperimentResult | null>(null);
  const [paintPlanTestError, setPaintPlanTestError] = useState<string | null>(null);
  const paintPlanTestInFlightRef = useRef(false);
  const paintPlanTestCancelledRef = useRef(false);
  const [paintPlanGeometryPreview, setPaintPlanGeometryPreview] = useState<Studio3DPaintPlanStagePreview | null>(null);
  const [paintPlanGeometryPreviewBusy, setPaintPlanGeometryPreviewBusy] = useState(false);
  const [paintPlanGeometryPreviewError, setPaintPlanGeometryPreviewError] = useState<string | null>(null);
  const paintPlanGeometryPreviewInFlightRef = useRef(false);
  const [paintPlanTopologyProposal, setPaintPlanTopologyProposal] = useState<Studio3DTopologyProposal | null>(null);
  const [paintPlanTopologyError, setPaintPlanTopologyError] = useState<string | null>(null);
  const [showPaintPlanTopologyProposal, setShowPaintPlanTopologyProposal] = useState(true);
  const [showPaintPlanTopologyUncertain, setShowPaintPlanTopologyUncertain] = useState(true);
  const [paintPlanVisibleFaceStates, setPaintPlanVisibleFaceStates] = useState({ candidate: true, protected: true, unknown: true });
  const [paintPlanCandidatesOnly, setPaintPlanCandidatesOnly] = useState(false);
  const paintPlanFaceEvidenceVisibility = useMemo<Studio3DPaintFaceVisibility>(() => visiblePaintFaceLayers({
    ...paintPlanVisibleFaceStates,
    candidatesOnly: paintPlanCandidatesOnly,
  }), [paintPlanCandidatesOnly, paintPlanVisibleFaceStates]);
  const [referencePreview, setReferencePreview] = useState<{ filename: string; dataUrl: string } | null>(null);
  const [preparedPreview, setPreparedPreview] = useState<{ filename: string; dataUrl: string } | null>(null);
  const [selectedModelAssetId, setSelectedModelAssetId] = useState<string | null>(null);
  const [modelPreview, setModelPreview] = useState<{ asset: ProjectAsset; dataUrl: string } | null>(null);
  const [modelInspection, setModelInspection] = useState<Model3DInspection | null>(null);
  const [sceneGeometryNodes, setSceneGeometryNodes] = useState<Studio3DGeometryNodeBinding[]>([]);
  const [componentDrafts, setComponentDrafts] = useState<Studio3DComponentDefinition[]>([]);
  const [componentEditorError, setComponentEditorError] = useState<string | null>(null);
  const [savingComponents, setSavingComponents] = useState(false);
  const [savingMechanicalPreparation, setSavingMechanicalPreparation] = useState(false);
  const [mechanicalPreparationError, setMechanicalPreparationError] = useState<string | null>(null);
  const [mechanicalAnalysis, setMechanicalAnalysis] = useState<Studio3DMechanicalAnalysis | null>(null);
  const [roundTripBusy, setRoundTripBusy] = useState(false);
  const [roundTripError, setRoundTripError] = useState<string | null>(null);
  const [roundTripResult, setRoundTripResult] = useState<Studio3DGlbRoundTripResult | null>(null);
  const [embeddedRoundTripMetadata, setEmbeddedRoundTripMetadata] = useState<{ assetId: string; metadata: RestoredStudio3DGlbMetadata } | null>(null);
  const [materialPreview, setMaterialPreview] = useState<Studio3DMaterial | null>(null);
  const model3DViewerRef = useRef<Model3DViewerHandle>(null);
  const [regionSelectionState, setRegionSelectionState] = useState<Model3DRegionSelectionState>({
    selectionMode: 'navigate', selectedFaceCount: 0, assignedFaceCount: 0, canUndoRegionMaterial: false,
  });
  const [modelLoadError, setModelLoadError] = useState<string | null>(null);
  const [selectedReferenceAssetId, setSelectedReferenceAssetId] = useState<string | null>(null);
  const [generation, setGeneration] = useState<Studio3DGenerationProgress | null>(null);
  const [generating, setGenerating] = useState(false);
  const [engine, setEngine] = useState<'triposr' | 'trellis'>('triposr');
  const [trellisGenerationMode, setTrellisGenerationMode] = useState<Studio3DGenerationMode>('full');
  const [trellisAvailability, setTrellisAvailability] = useState<Studio3DTrellisStatus['status']>('absent');
  const [trellisProgress, setTrellisProgress] = useState<Studio3DTrellisProgress | null>(null);
  const [trellisMessage, setTrellisMessage] = useState<string | null>(null);
  const [multiviewPreflightBusy, setMultiviewPreflightBusy] = useState(false);
  const [multiviewPreflightError, setMultiviewPreflightError] = useState<string | null>(null);
  const [lastMultiviewPreflight, setLastMultiviewPreflight] = useState<Studio3DMultiviewTrace | null>(null);
  const [visualHullBusy, setVisualHullBusy] = useState(false);
  const [visualHullError, setVisualHullError] = useState<string | null>(null);
  const [visualHullReport, setVisualHullReport] = useState<Studio3DVisualHullReport | null>(null);
  const [visualHullComparisons, setVisualHullComparisons] = useState<Studio3DVisualHullSilhouetteComparison[]>([]);
  const [visualHullHoldoutAssetId, setVisualHullHoldoutAssetId] = useState('');
  const [visualHullResolution, setVisualHullResolution] = useState<32 | 48 | 64 | 96 | 128>(64);
  const [visualHullCameraDrafts, setVisualHullCameraDrafts] = useState<Record<string, string>>({});
  const trellisOperationRef = useRef<string | null>(null);
  const [refinementSources, setRefinementSources] = useState<Studio3DRefinementSource[]>([]);
  const [selectedRefinementSourceId, setSelectedRefinementSourceId] = useState<string | null>(null);
  const [refiningGeometry, setRefiningGeometry] = useState(false);
  const [refinementProgress, setRefinementProgress] = useState<Studio3DRefinementProgress | null>(null);
  const [refinementMessage, setRefinementMessage] = useState<string | null>(null);
  const [refinementPreview, setRefinementPreview] = useState<Studio3DRefinementPreview | null>(null);
  const [refinementSourcePreview, setRefinementSourcePreview] = useState<Studio3DRefinementSourcePreview | null>(null);
  const [refinementReviews, setRefinementReviews] = useState<Studio3DRefinementReviewSummary[]>([]);
  const [selectedRefinementReviewId, setSelectedRefinementReviewId] = useState<string | null>(null);
  const [geometryReviewNotes, setGeometryReviewNotes] = useState('');
  const [savingGeometryReview, setSavingGeometryReview] = useState(false);
  const [showRegistrationConfirmation, setShowRegistrationConfirmation] = useState(false);
  const [registeringGeometry, setRegisteringGeometry] = useState(false);
  const refinementOperationRef = useRef<string | null>(null);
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
  const visualHullSettingsItemRef = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedItem) {
      visualHullSettingsItemRef.current = null;
      setVisualHullHoldoutAssetId('');
      setVisualHullResolution(64);
      return;
    }
    if (visualHullSettingsItemRef.current === selectedItem.id) return;
    visualHullSettingsItemRef.current = selectedItem.id;
    setVisualHullHoldoutAssetId(selectedItem.visualHullSettings?.holdoutAssetId ?? '');
    setVisualHullResolution(selectedItem.visualHullSettings?.resolution ?? 64);
  }, [selectedItem?.id]);
  const assetsById = useMemo(() => new Map(personalAssets.map((asset) => [asset.assetId, asset])), [personalAssets]);
  const selectedReferences = useMemo(
    () => selectedItem?.referenceAssetIds.map((assetId) => assetsById.get(assetId)).filter((asset): asset is ProjectAsset => Boolean(asset)) ?? [],
    [assetsById, selectedItem],
  );
  const visualHullEvaluationId = visualHullHoldoutAssetId
    || selectedReferences.find((asset) => asset.mime === 'image/png' && selectedItem
      && studio3dReferenceMetadata(selectedItem, asset.assetId).perspective === 'right_side')?.assetId
    || '';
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
  const selectedModelVersionNumber = selectedModelFile
    ? selectedModels.findIndex(({ modelFile }) => modelFile.assetId === selectedModelFile.modelFile.assetId) + 1
    : null;
  const activeModelPreview = modelPreview?.asset.assetId === selectedModelFile?.modelFile.assetId ? modelPreview : null;
  const displayedModel3D: Model3DAssetInput | null = paintPlanGeometryPreview?.model ?? (activeModelPreview ? {
    filename: activeModelPreview.asset.filename,
    mime: activeModelPreview.asset.mime,
    dataUrl: activeModelPreview.dataUrl,
    assetId: activeModelPreview.asset.assetId,
  } : null);
  useEffect(() => { setMaterialPreview(null); }, [selectedModelFile?.modelFile.assetId]);
  useEffect(() => {
    if (!activeModelPreview) setRegionSelectionState({ selectionMode: 'navigate', selectedFaceCount: 0, assignedFaceCount: 0, canUndoRegionMaterial: false });
  }, [activeModelPreview?.asset.assetId]);
  const comparisonModels = selectedModels.filter(({ modelFile, asset }) => modelFile.assetId !== selectedModelFile?.modelFile.assetId
    && asset?.fileAvailable && ['model/gltf-binary', 'model/gltf+json'].includes(asset.mime));
  const comparisonModel = comparisonModels.find(({ modelFile }) => modelFile.assetId === comparisonModelAssetId) ?? comparisonModels[0] ?? null;
  const selectedModelReview = selectedItem && selectedModelFile
    ? selectedItem.modelReviews?.[selectedModelFile.modelFile.assetId] ?? null
    : null;
  const itemRefinementSources = useMemo(() => selectedItem
    ? refinementSources.filter((source) => selectedItem.referenceAssetIds.includes(source.referenceAssetId))
    : [], [refinementSources, selectedItem]);
  const itemRefinementReviews = useMemo(() => selectedItem
    ? refinementReviews.filter((review) => selectedItem.referenceAssetIds.includes(review.referenceAssetId))
    : [], [refinementReviews, selectedItem]);
  const selectedRefinementReview = itemRefinementReviews.find((review) => review.operationId === selectedRefinementReviewId)
    ?? itemRefinementReviews[0] ?? null;
  const latestGeometryDecision = selectedRefinementReview?.review.history.at(-1)?.decision ?? null;
  const selectedReferenceConcerns = selectedItem && selectedReferenceAssetId
    ? selectedItem.referenceConcerns?.[selectedReferenceAssetId] ?? []
    : [];
  const selectedReferenceMetadata = selectedItem && selectedReferenceAssetId
    ? studio3dReferenceMetadata(selectedItem, selectedReferenceAssetId) : DEFAULT_STUDIO3D_REFERENCE_METADATA;
  const referenceSetValidation = useMemo(() => selectedItem
    ? validateStudio3DReferenceSet(selectedItem, selectedReferences, selectedReferenceAssetId ?? undefined)
    : null, [selectedItem, selectedReferences, selectedReferenceAssetId]);
  const latestMultiviewTrace = selectedItem?.multiviewTraces?.at(-1) ?? null;
  const selectedBackendId: Studio3DBackendId = engine === 'trellis' ? 'trellis_cpp' : 'modelado_triposr';
  const selectedBackendMode: Studio3DBackendMode = engine === 'trellis' ? trellisGenerationMode : 'new_model';
  const automaticReferenceWarnings = [
    ...(referenceImageAssessment?.warnings ?? []),
    selectedItem && (referenceSetValidation?.selectedAssetIds.length ?? 0) === 1 && complexItemTypes.includes(selectedItem.type)
      ? 'Somente uma vista está selecionada para processamento; faces importantes permanecerão sem observação.' : null,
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
      if (trellisOperationRef.current === progress.operationId) {
        setTrellisProgress(progress);
        if (progress.generationMode) setTrellisGenerationMode(progress.generationMode);
      }
    }, (snapshot) => {
      const op = snapshot.result.operationId;
      if (typeof op !== 'string') return;
      if (trellisOperationRef.current !== op) return;
      trellisOperationRef.current = null;
      localStorage.removeItem('normandy:studio3d-trellis-operation:v1');
      setTrellisProgress(null);
      setGenerating(false);
      if (snapshot.status === 'completed') {
        finishMultiviewTrace(null, op, 'completed', undefined);
        const label = typeof snapshot.result.resultLabel === 'string'
          ? snapshot.result.resultLabel
          : snapshot.result.generationMode === 'geometry_only' ? 'Geometria gerada — aguardando revisão' : 'TRELLIS concluiu o GLB';
        setTrellisMessage(`${label}. GLB em staging: ${String(snapshot.result.outputPath ?? 'arquivo preservado')}. Não foi cadastrado na biblioteca.`);
      }
      else if (snapshot.status === 'failed') {
        finishMultiviewTrace(null, op, 'failed', snapshot.result.error);
        setTrellisMessage(snapshot.result.cancelled ? 'Geração TRELLIS cancelada; staging e logs parciais foram preservados.' : `Falha TRELLIS: ${snapshot.result.error}`);
      }
    }).then((disposeListener) => { if (active) dispose = disposeListener; else disposeListener(); });
    const saved = localStorage.getItem('normandy:studio3d-trellis-operation:v1');
    if (saved && /^[a-f0-9-]{36}$/i.test(saved)) {
      setEngine('trellis');
      trellisOperationRef.current = saved;
      void studio3dTrellis.operationStatus(saved).then((snapshot) => {
        if (!active || !snapshot) return;
        if (snapshot.status === 'running') { setTrellisProgress(snapshot.result); setTrellisGenerationMode(snapshot.result.generationMode ?? 'full'); setGenerating(true); }
        else if (snapshot.status === 'completed') { finishMultiviewTrace(null, saved, 'completed'); localStorage.removeItem('normandy:studio3d-trellis-operation:v1'); trellisOperationRef.current = null; const label = typeof snapshot.result.resultLabel === 'string' ? snapshot.result.resultLabel : snapshot.result.generationMode === 'geometry_only' ? 'Geometria gerada — aguardando revisão' : 'TRELLIS concluiu o GLB'; setTrellisMessage(`${label}. GLB em staging: ${String(snapshot.result.outputPath ?? 'arquivo preservado')}. Não foi cadastrado na biblioteca.`); }
        else if (snapshot.status === 'failed') { finishMultiviewTrace(null, saved, 'failed', snapshot.result.error); localStorage.removeItem('normandy:studio3d-trellis-operation:v1'); trellisOperationRef.current = null; setTrellisMessage(snapshot.result.cancelled ? 'Geração TRELLIS cancelada.' : `Falha TRELLIS: ${snapshot.result.error}`); }
      }).catch((reason: unknown) => setTrellisMessage(reason instanceof Error ? reason.message : 'Não foi possível recuperar o estado TRELLIS.'));
    }
    return () => { active = false; dispose?.(); };
  }, [nativeAvailable]);

  useEffect(() => {
    if (!nativeAvailable) return;
    let active = true;
    const refreshSources = () => void studio3dTrellisRefinement.sources()
      .then((sources) => {
        if (!active) return;
        setRefinementSources(sources);
      })
      .catch((reason: unknown) => { if (active) setRefinementMessage(reason instanceof Error ? reason.message : 'Não foi possível localizar fontes TRELLIS elegíveis.'); });
    refreshSources();
    return () => { active = false; };
  }, [nativeAvailable, trellisMessage]);

  useEffect(() => {
    if (!nativeAvailable) return;
    let active = true;
    void studio3dTrellisRefinement.reviews().then((reviews) => {
      if (!active) return;
      setRefinementReviews(reviews);
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : 'Não foi possível carregar o histórico de revisão geométrica.');
    });
    return () => { active = false; };
  }, [nativeAvailable, refinementMessage]);

  useEffect(() => {
    setSelectedRefinementSourceId((current) => current && itemRefinementSources.some((source) => source.sourceOperationId === current)
      ? current : itemRefinementSources[0]?.sourceOperationId ?? null);
  }, [itemRefinementSources]);

  useEffect(() => {
    setSelectedRefinementReviewId((current) => current && itemRefinementReviews.some((review) => review.operationId === current)
      ? current : activeToolsTab === 'refinement' ? itemRefinementReviews[0]?.operationId ?? null : null);
  }, [activeToolsTab, itemRefinementReviews]);

  useEffect(() => {
    const operationId = selectedRefinementReviewId;
    if (!nativeAvailable || !operationId) {
      setRefinementPreview(null);
      setRefinementSourcePreview(null);
      return;
    }
    if (refinementPreview?.operationId === operationId && refinementSourcePreview?.operationId === operationId) return;
    let active = true;
    setRefinementPreview(null);
    setRefinementSourcePreview(null);
    void studio3dTrellisRefinement.readResult(operationId).then((preview) => {
      if (active) setRefinementPreview(preview);
    }).catch((reason: unknown) => {
      if (active) setRefinementMessage(reason instanceof Error ? reason.message : 'Não foi possível carregar a geometria refinada para revisão.');
    });
    void studio3dTrellisRefinement.readSource(operationId).then((source) => {
      if (active) setRefinementSourcePreview(source);
    }).catch((reason: unknown) => {
      if (active) setRefinementMessage(reason instanceof Error ? reason.message : 'A geometria anterior não pôde ser carregada para comparação.');
    });
    return () => { active = false; };
  }, [nativeAvailable, selectedRefinementReviewId]);

  useEffect(() => {
    if (!nativeAvailable) return;
    let active = true;
    let dispose: (() => void) | null = null;
    const complete = async (result: Studio3DRefinementCompleted) => {
      if (refinementOperationRef.current !== result.operationId) return;
      refinementOperationRef.current = null;
      localStorage.removeItem(REFINEMENT_OPERATION_STORAGE_KEY);
      setRefiningGeometry(false);
      setRefinementProgress(null);
      setSelectedRefinementReviewId(result.operationId);
      setRefinementMessage(`${result.resultLabel}. ${result.warnings.join(' ')}`);
    };
    void studio3dTrellisRefinement.listen((progress) => {
      if (refinementOperationRef.current === progress.operationId) setRefinementProgress(progress);
    }, (snapshot) => {
      if (snapshot.status === 'completed') void complete(snapshot.result);
      else if (refinementOperationRef.current === snapshot.result.operationId) {
        refinementOperationRef.current = null;
        localStorage.removeItem(REFINEMENT_OPERATION_STORAGE_KEY);
        setRefiningGeometry(false);
        setRefinementProgress(null);
        setRefinementMessage(snapshot.result.cancelled ? 'Refinamento cancelado; originais e staging foram preservados.' : snapshot.result.error);
      }
    }).then((unlisten) => { if (active) dispose = unlisten; else unlisten(); });
    const saved = localStorage.getItem(REFINEMENT_OPERATION_STORAGE_KEY);
    if (saved && /^[a-f0-9-]{36}$/i.test(saved)) {
      refinementOperationRef.current = saved;
      void studio3dTrellisRefinement.status(saved).then((snapshot) => {
        if (!active || !snapshot) return;
        if (snapshot.status === 'running') { setRefinementProgress(snapshot.result); setRefiningGeometry(true); }
        else if (snapshot.status === 'completed') void complete(snapshot.result);
        else {
          refinementOperationRef.current = null;
          localStorage.removeItem(REFINEMENT_OPERATION_STORAGE_KEY);
          setRefinementMessage(snapshot.result.cancelled ? 'Refinamento cancelado; originais e staging foram preservados.' : snapshot.result.error);
        }
      }).catch((reason: unknown) => { if (active) setRefinementMessage(reason instanceof Error ? reason.message : 'Não foi possível recuperar o refinamento.'); });
    }
    return () => { active = false; dispose?.(); };
  }, [nativeAvailable]);

  const refreshLibrary = useCallback(async () => {
    const request = ++libraryRequestRef.current;
    setLoading(true);
    setError(null);
    try {
      const nextItems = listStudio3DItems();
      const needsPersonalAssets = nextItems.some((item) => item.referenceAssetIds.length > 0 || item.modelFiles.length > 0);
      if (request !== libraryRequestRef.current) return;
      setItems(nextItems);
      setSelectedItemId((current) => current && nextItems.some((item) => item.id === current) ? current : nextItems[0]?.id ?? null);
      const nextAssets = nativeAvailable && needsPersonalAssets ? await projectAssets.list(personalScope) : [];
      if (request !== libraryRequestRef.current) return;
      setPersonalAssets(nextAssets);
    } catch (reason) {
      if (request !== libraryRequestRef.current) return;
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (request === libraryRequestRef.current) setLoading(false);
    }
  }, [nativeAvailable]);

  useEffect(() => {
    const previousItemId = previousSelectedItemIdRef.current;
    previousSelectedItemIdRef.current = selectedItem?.id ?? null;
    if (previousItemId && previousItemId !== selectedItem?.id) setShowCreationForm(false);
    setSelectedModelAssetId((current) => current && selectedItem?.modelFiles.some((modelFile) => modelFile.assetId === current)
      ? current : selectedItem?.modelFiles[0]?.assetId ?? null);
    setModelPreview(null);
    setModelInspection(null);
    setModelLoadError(null);
    setRoundTripError(null);
    setRoundTripResult(null);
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
      finishMultiviewTrace(itemId, event.operationId, 'completed');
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
      finishMultiviewTrace(event.itemId ?? generationItemRef.current, event.operationId, 'failed', event.error);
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
      if (active) setError(reason instanceof Error ? reason.message : 'A análise local da referência não pôde ser concluída.');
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

  useEffect(() => {
    setSceneGeometryNodes([]);
    setComponentEditorError(null);
    setMechanicalAnalysis(null);
    setEmbeddedRoundTripMetadata(null);
    const assetId = selectedModelFile?.modelFile.assetId;
    const saved = assetId ? selectedItem?.modelComponents?.[assetId] ?? [] : [];
    setComponentDrafts(saved.map((component) => ({ ...component,
      geometryNodeIds: [...component.geometryNodeIds], materialIds: [...component.materialIds],
      geometryOrigin: [...component.geometryOrigin], position: [...component.position],
      orientationQuaternion: [...component.orientationQuaternion], scale: [...component.scale], pivot: [...component.pivot],
      movementAxis: component.movementAxis ? [...component.movementAxis] : null,
    })));
  }, [selectedItem?.id, selectedModelFile?.modelFile.assetId]);

  const receiveModelInspection = useCallback((inspection: Model3DInspection) => setModelInspection(inspection), []);
  const receiveModelViewerError = useCallback((message: string | null) => setModelLoadError(message), []);
  const receiveComponentBindingError = useCallback((message: string | null) => setComponentEditorError(message), []);
  const receiveEmbeddedRoundTripMetadata = useCallback((metadata: RestoredStudio3DGlbMetadata | null) => {
    const assetId = selectedModelFile?.modelFile.assetId;
    if (!metadata || !assetId || selectedItem?.modelComponents?.[assetId]?.length) return;
    setEmbeddedRoundTripMetadata({ assetId, metadata });
    setComponentDrafts((current) => current.length === 0 ? metadata.components : current);
  }, [selectedItem, selectedModelFile]);
  const receiveMechanicalAnalysis = useCallback((analysis: Studio3DMechanicalAnalysis | null) => setMechanicalAnalysis(analysis), []);
  const receivePaintPlanPreviewError = useCallback((message: string | null) => setPaintPlanGeometryPreviewError(message), []);
  const ignorePaintPlanPreviewInspection = useCallback((_inspection: Model3DInspection) => undefined, []);
  const receivePaintTopologyProposal = useCallback((proposal: Studio3DTopologyProposal | null) => {
    setPaintPlanTopologyProposal(proposal);
    if (proposal) setPaintPlanTopologyError(null);
  }, []);
  const receivePaintTopologyError = useCallback((message: string | null) => setPaintPlanTopologyError(message), []);
  const receiveRegionSelectionState = useCallback((state: Model3DRegionSelectionState) => {
    setRegionSelectionState(state);
    if (state.selectionMode === 'select') setMaterialPreview(null);
  }, []);
  const trackComparisonInspection = useCallback((_inspection: Model3DInspection) => setComparisonLoadCount((count) => count + 1), []);
  const ignoreComparisonViewerError = useCallback((_message: string | null) => undefined, []);

  const saveComponentDefinitions = useCallback(() => {
    if (!selectedItem || !selectedModelFile) return;
    setSavingComponents(true);
    setComponentEditorError(null);
    try {
      const updated = setStudio3DModelComponents(
        selectedItem.id, selectedModelFile.modelFile.assetId, componentDrafts, sceneGeometryNodes,
      );
      setItems((current) => current.map((item) => item.id === updated.id ? updated : item));
      setComponentDrafts(updated.modelComponents?.[selectedModelFile.modelFile.assetId] ?? []);
      setNotice(`Estrutura de ${componentDrafts.length} componente(s) salva para o GLB ${selectedModelFile.modelFile.assetId.slice(0, 12)}…. Os bytes originais do Asset foram preservados.`);
    } catch (reason) {
      setComponentEditorError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSavingComponents(false);
    }
  }, [componentDrafts, sceneGeometryNodes, selectedItem, selectedModelFile]);

  const saveMechanicalPreparation = useCallback((preparation: Studio3DMechanicalPreparation | null) => {
    if (!selectedItem || !selectedModelFile) return;
    setSavingMechanicalPreparation(true);
    setMechanicalPreparationError(null);
    try {
      const updated = setStudio3DModelMechanicalPreparation(
        selectedItem.id, selectedModelFile.modelFile.assetId, preparation,
      );
      setItems((current) => current.map((item) => item.id === updated.id ? updated : item));
      setNotice(preparation
        ? `Associações mecânicas salvas para ${preparation.profileName} · ${preparation.profileSha256.slice(0, 12)}…. Nenhum parâmetro físico foi alterado.`
        : 'Associação ao perfil mecânico removida. Nenhum parâmetro físico foi alterado.');
    } catch (reason) {
      setMechanicalPreparationError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSavingMechanicalPreparation(false);
    }
  }, [selectedItem, selectedModelFile]);

  const runStudio3DGlbRoundTrip = useCallback(async () => {
    if (!nativeAvailable || !selectedItem || !selectedModelFile || !activeModelPreview) return;
    const sourceAssetId = selectedModelFile.modelFile.assetId;
    const embeddedPreparation = embeddedRoundTripMetadata?.assetId === sourceAssetId
      ? embeddedRoundTripMetadata.metadata.mechanicalPreparation ?? undefined : undefined;
    const preparation = selectedItem.modelMechanicalPreparations?.[sourceAssetId] ?? embeddedPreparation;
    if (selectedItem.type === 'vehicle' && (!preparation || mechanicalAnalysis?.status !== 'compatible')) {
      setRoundTripError('Valide e salve um perfil P1 compatível para este veículo antes do round-trip.');
      return;
    }
    setRoundTripBusy(true);
    setRoundTripError(null);
    setRoundTripResult(null);
    let importedAsset: ProjectAsset | null = null;
    try {
      const roundTrip = await exportStudio3DGlbRoundTrip({
        dataUrl: activeModelPreview.dataUrl,
        sourceAssetId,
        components: componentDrafts,
        mechanicalPreparation: preparation,
      });
      const reportOnly = { ...roundTrip, outputBytes: null };
      setRoundTripResult(reportOnly);
      if (roundTrip.status !== 'preserved' || !roundTrip.outputBytes || !roundTrip.outputAssetId) {
        setRoundTripError('O round-trip detectou perdas, incompatibilidades ou limites não verificados. Nenhuma nova versão foi gravada. Revise os itens do relatório antes de exportar.');
        return;
      }
      const sourceStem = activeModelPreview.asset.filename.replace(/\.glb$/i, '').replace(/[\\/\u0000-\u001f\u007f]/g, '_').slice(0, 140) || 'vehicle';
      const outputFile = new File([roundTrip.outputBytes], `${sourceStem}-roundtrip.glb`, { type: 'model/gltf-binary' });
      const [attachment] = await prepareProjectAssetFiles([outputFile]);
      if (!attachment || attachment.mime !== 'model/gltf-binary') throw new Error('O GLB round-trip não passou na preparação dos Assets pessoais.');
      importedAsset = await projectAssets.add(personalScope, attachment);
      if (importedAsset.assetId !== roundTrip.outputAssetId || importedAsset.sha256 !== roundTrip.outputAssetId) {
        throw new Error('O Asset importado não corresponde ao SHA-256 produzido pelo round-trip.');
      }
      const updated = linkStudio3DRoundTripModelVersion(
        selectedItem.id, sourceAssetId, importedAsset.assetId, roundTrip.components, roundTrip.sceneNodes,
        roundTrip.mechanicalPreparation,
      );
      setItems((current) => current.map((item) => item.id === updated.id ? updated : item));
      setSelectedModelAssetId(importedAsset.assetId);
      setModelPreview(null);
      setModelLoadError(null);
      setNotice(`Round-trip GLB validado e adicionado como nova versão ${importedAsset.filename} · SHA-256 ${importedAsset.assetId.slice(0, 12)}…. O Asset original permanece intacto.`);
      setRoundTripResult(reportOnly);
      void refreshLibrary();
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      setRoundTripError(importedAsset
        ? `O GLB round-trip foi preservado no Asset pessoal ${importedAsset.assetId.slice(0, 12)}…, mas o vínculo ao item falhou: ${message}`
        : message);
    } finally {
      setRoundTripBusy(false);
    }
  }, [activeModelPreview, componentDrafts, embeddedRoundTripMetadata, mechanicalAnalysis, nativeAvailable, refreshLibrary, selectedItem, selectedModelFile]);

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
    if (engine === 'trellis' && trellisAvailability !== 'available') {
      setError('TRELLIS.2 não está disponível. Configure e verifique o runtime antes de gerar. Nenhum preflight de geração foi registrado.');
      return;
    }
    const operationId = crypto.randomUUID();
    try {
      setMultiviewPreflightError(null);
      await prepareMultiviewTrace(operationId, selectedBackendId, selectedBackendMode, inputAssetId);
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      setMultiviewPreflightError(message);
      setError(`A entrada multivista não passou no preflight; nenhuma inferência foi iniciada. ${message}`);
      return;
    }
    if (engine === 'trellis') {
      setGenerating(true); setTrellisMessage(null); trellisOperationRef.current = operationId;
      localStorage.setItem('normandy:studio3d-trellis-operation:v1', operationId);
      try {
        const accepted = await studio3dTrellis.start(operationId, inputAssetId, trellisGenerationMode);
        if (accepted !== operationId) throw new Error('O backend retornou um identificador TRELLIS diferente.');
        setStudio3DMultiviewTraceState(selectedItem.id, operationId, 'submitted');
      } catch (reason) {
        finishMultiviewTrace(selectedItem.id, operationId, 'failed', reason instanceof Error ? reason.message : String(reason));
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
      }, operationId);
      setStudio3DMultiviewTraceState(selectedItem.id, operationId, 'submitted');
    } catch (reason) {
      finishMultiviewTrace(selectedItem.id, operationId, 'failed', reason instanceof Error ? reason.message : String(reason));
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

  async function refineTrellisGeometry() {
    const sourceOperationId = selectedRefinementSourceId;
    if (!nativeAvailable || !sourceOperationId || refiningGeometry) return;
    const operationId = crypto.randomUUID();
    setRefinementMessage(null);
    setRefinementPreview(null);
    setRefinementSourcePreview(null);
    setSelectedRefinementReviewId(null);
    setRefiningGeometry(true);
    refinementOperationRef.current = operationId;
    localStorage.setItem(REFINEMENT_OPERATION_STORAGE_KEY, operationId);
    try {
      const accepted = await studio3dTrellisRefinement.start(operationId, sourceOperationId);
      if (accepted !== operationId) throw new Error('O backend retornou um identificador de refinamento diferente.');
    } catch (reason) {
      refinementOperationRef.current = null;
      localStorage.removeItem(REFINEMENT_OPERATION_STORAGE_KEY);
      setRefiningGeometry(false);
      setRefinementMessage(reason instanceof Error ? reason.message : String(reason));
    }
  }

  async function cancelGeometryRefinement() {
    const operationId = refinementOperationRef.current;
    if (!operationId) return;
    try {
      const accepted = await studio3dTrellisRefinement.cancel(operationId);
      setRefinementMessage(accepted ? 'Cancelamento solicitado; encerrando os processos locais…' : 'A operação já não está ativa.');
    } catch (reason) {
      setRefinementMessage(reason instanceof Error ? reason.message : 'Não foi possível cancelar o refinamento.');
    }
  }

  async function saveGeometryDecision(decision: Studio3DGeometryReviewDecision) {
    const operationId = selectedRefinementReviewId;
    if (!nativeAvailable || !operationId || savingGeometryReview) return;
    if (decision === 'adjustments_requested' && !geometryReviewNotes.trim()) {
      setRefinementMessage('Descreva os ajustes solicitados antes de registrar essa decisão.');
      return;
    }
    setSavingGeometryReview(true);
    setRefinementMessage(null);
    try {
      const review = await studio3dTrellisRefinement.review(operationId, decision, geometryReviewNotes.trim());
      setRefinementReviews((current) => current.map((entry) => entry.operationId === operationId ? { ...entry, review } : entry));
      setShowRegistrationConfirmation(false);
      const label = decision === 'approved_visual_for_texturing' ? 'Aprovação visual para futura texturização registrada; a malha aprovada foi preservada em snapshot imutável.'
        : decision === 'adjustments_requested' ? 'Ajustes solicitados e adicionados ao histórico de revisão.'
          : 'Geometria reprovada e decisão adicionada ao histórico.';
      setRefinementMessage(label);
    } catch (reason) {
      setRefinementMessage(reason instanceof Error ? reason.message : 'Não foi possível salvar a decisão de revisão.');
    } finally {
      setSavingGeometryReview(false);
    }
  }

  async function registerApprovedGeometry() {
    const operationId = selectedRefinementReviewId;
    const selectedReview = refinementReviews.find((entry) => entry.operationId === operationId) ?? null;
    if (!nativeAvailable || !operationId || !selectedItem || !selectedReview || !refinementPreview || registeringGeometry) {
      setRefinementMessage('Selecione o item de destino e uma geometria refinada antes de cadastrar.');
      return;
    }
    if (selectedReview.review.history.at(-1)?.decision !== 'approved_visual_for_texturing'
      || selectedReview.review.approvedSnapshotSha256 !== refinementPreview.sha256) {
      setRefinementMessage('O cadastro exige aprovação visual vigente para exatamente esta versão da malha.');
      return;
    }
    if (refinementPreview.size > 32 * 1024 * 1024) {
      setRefinementMessage('Esta versão excede o limite atual de 32 MiB dos Assets GLB pessoais e não foi cadastrada.');
      return;
    }
    setRegisteringGeometry(true);
    setError(null);
    setRefinementMessage(null);
    try {
      const approved = await studio3dTrellisRefinement.readApproved(operationId);
      if (approved.operationId !== operationId || approved.sourceOperationId !== selectedReview.sourceOperationId
        || approved.sha256 !== selectedReview.review.approvedSnapshotSha256 || approved.sha256 !== refinementPreview.sha256) {
        throw new Error('O snapshot aprovado não corresponde à operação e ao SHA-256 exibidos.');
      }
      const encoded = approved.dataUrl.slice('data:model/gltf-binary;base64,'.length);
      if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
        throw new Error('Os bytes Base64 do snapshot aprovado estão malformados.');
      }
      const binary = atob(encoded);
      if (binary.length !== approved.size) throw new Error('O tamanho do snapshot aprovado não corresponde aos bytes recebidos.');
      const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
      const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
        .map((byte) => byte.toString(16).padStart(2, '0')).join('');
      if (digest !== approved.sha256) throw new Error('O SHA-256 dos bytes não corresponde ao snapshot imutável aprovado.');
      const attachment = {
        id: crypto.randomUUID(), filename: `studio3d-refined-${approved.sourceOperationId}.glb`, mime: approved.mime,
        size: approved.size, dataUrl: approved.dataUrl, role: null, usage: 'exact_asset' as const,
      };
      const existingAsset = personalAssets.find((asset) => asset.assetId === approved.sha256 && asset.fileAvailable);
      const asset = existingAsset ?? await projectAssets.add(personalScope, attachment);
      if (asset.assetId !== approved.sha256 || asset.sha256 !== approved.sha256 || asset.mime !== 'model/gltf-binary') {
        throw new Error('O Asset pessoal retornado não corresponde ao SHA-256 do snapshot aprovado.');
      }
      linkStudio3DRefinedGeometry(selectedItem.id, asset.assetId, {
        operationId,
        sourceOperationId: selectedReview.sourceOperationId,
        parentGlbSha256: selectedReview.sourceGlbSha256,
        refinedSha256: approved.sha256,
        approvedAt: approved.approvedAt,
        approvalKind: 'visual_for_future_texturing',
        topologyWarnings: selectedReview.warnings,
      });
      try {
        const review = await studio3dTrellisRefinement.markRegistered(operationId, asset.assetId, selectedItem.id);
        setRefinementReviews((current) => current.map((entry) => entry.operationId === operationId ? { ...entry, review } : entry));
      } catch (reason) {
        throw new Error(`A versão foi importada nos Assets pessoais e vinculada ao item, mas a confirmação no histórico do refinamento falhou: ${reason instanceof Error ? reason.message : String(reason)}`);
      }
      setSelectedModelAssetId(asset.assetId);
      setShowRegistrationConfirmation(false);
      setRefinementMessage('Versão aprovada visualmente cadastrada nos Assets pessoais e vinculada ao item selecionado. Alertas topológicos preservados; não está pronta para rigging, animação ou jogo.');
      await refreshLibrary();
    } catch (reason) {
      setRefinementMessage(reason instanceof Error ? reason.message : 'Não foi possível cadastrar a geometria aprovada.');
      await refreshLibrary();
    } finally {
      setRegisteringGeometry(false);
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
      const deduplicated = await deduplicateReferenceFiles(additionalReferenceFiles, selectedItem.referenceAssetIds);
      if (deduplicated.duplicates.length > 0) setNotice(`Referências duplicadas detectadas e não adicionadas: ${deduplicated.duplicates.join(', ')}. Os Assets existentes foram preservados.`);
      if (deduplicated.files.length === 0) {
        setAdditionalReferenceFiles([]);
        if (deduplicated.duplicates.length === 0) setError('Nenhuma imagem nova foi selecionada.');
        return;
      }
      const prepared = await prepareProjectAssetFiles(deduplicated.files);
      if (prepared.some((file) => projectAssetCategoryForMime(file.mime, file.filename) !== 'images')) {
        throw new Error('Referências 3D aceitam somente PNG, JPEG ou WebP.');
      }
      const total = [...selectedReferences.map((asset) => asset.size), ...prepared.map((file) => file.size)].reduce((sum, size) => sum + size, 0);
      if (total > MAX_STUDIO_IMPORT_BYTES) throw new Error('As referências deste item excederiam o limite cumulativo de 64 MiB.');
      if (selectedItem.referenceAssetIds.length + prepared.length > 100) throw new Error('O item excederia o limite de 100 imagens de referência.');
      for (const attachment of prepared) {
        const imported = await projectAssets.add(personalScope, attachment);
        linkStudio3DReference(selectedItem.id, imported.assetId, additionalReferenceView);
        setStudio3DReferenceMetadata(selectedItem.id, imported.assetId, {
          perspective: additionalReferenceView,
          purpose: additionalReferencePurpose,
          priority: additionalReferencePriority,
          selectedForProcessing: true,
          validationState: 'unvalidated',
        });
      }
      setAdditionalReferenceFiles([]);
      setAdditionalReferenceFiles([]);
      const duplicateSummary = deduplicated.duplicates.length ? ` Duplicadas ignoradas explicitamente: ${deduplicated.duplicates.join(', ')}.` : '';
      setNotice(`${prepared.length} referência(s) adicionada(s) ao item.${duplicateSummary} Os motores atuais declaram entrada de uma imagem; as outras foram encaminhadas ao preflight, mas não à inferência.`);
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
    updateReferenceMetadata(assetId, { perspective: view });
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

  function updateReferenceMetadata(assetId: string, update: Partial<Studio3DReferenceMetadata>): boolean {
    if (!selectedItem) return false;
    const persistedItem = listStudio3DItems().find((item) => item.id === selectedItem.id) ?? selectedItem;
    const current = studio3dReferenceMetadata(persistedItem, assetId);
    try {
      setStudio3DReferenceMetadata(persistedItem.id, assetId, { ...current, ...update, validationState: 'unvalidated' });
      setMultiviewPreflightError(null);
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      return false;
    }
  }

  function saveVisualHullCamera(assetId: string) {
    if (!selectedItem) return;
    try {
      const draft = visualHullCameraDrafts[assetId]?.trim();
      if (!draft) {
        updateReferenceMetadata(assetId, { camera: undefined });
        return;
      }
      const parsed: unknown = JSON.parse(draft);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Informe um objeto JSON de câmera.');
      if (updateReferenceMetadata(assetId, { camera: parsed as Studio3DCameraMetadata })) {
        setNotice('Calibração de câmera salva nos metadados do item. Confirme posição, quaternion e escala antes da reconstrução.');
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'A configuração da câmera não é JSON válido.');
    }
  }

  async function generateVisualHull() {
    if (!selectedItem || visualHullBusy) return;
    setVisualHullError(null);
    setVisualHullReport(null);
    setVisualHullComparisons([]);
    const availableImages = selectedReferences.filter((asset) => asset.mime === 'image/png' && asset.fileAvailable);
    const holdout = availableImages.find((asset) => asset.assetId === visualHullHoldoutAssetId)
      ?? availableImages.find((asset) => studio3dReferenceMetadata(selectedItem, asset.assetId).perspective === 'right_side')
      ?? null;
    if (!holdout) {
      setVisualHullError('Escolha uma vista PNG para reservar à avaliação independente; ela não será usada na reconstrução.');
      return;
    }
    const targetItemId = selectedItem.id;
    setVisualHullHoldoutAssetId(holdout.assetId);
    setVisualHullBusy(true);
    setGenerating(true);
    setGeneration({ operationId: crypto.randomUUID(), stage: 'visual-hull', message: 'Lendo silhuetas, câmeras e construindo o envelope CPU…', completed: null, total: null });
    try {
      setStudio3DVisualHullSettings(targetItemId, { holdoutAssetId: holdout.assetId, resolution: visualHullResolution });
      const result = await runStudio3DVisualHull({ item: selectedItem, assets: personalAssets, evaluationAssetId: holdout.assetId, resolution: visualHullResolution });
      setStudio3DPipelineStatus(targetItemId, 'generated');
      setVisualHullReport(result.report);
      setVisualHullComparisons(result.silhouetteComparisons);
      const modelFile = await projectAssets.read(personalScope, result.asset.assetId);
      if (modelFile.asset.sha256 !== result.asset.sha256 || modelFile.asset.assetId !== result.asset.assetId) {
        throw new Error('O GLB foi salvo, mas a leitura de prévia não corresponde ao Asset produzido.');
      }
      setModelPreview({ asset: modelFile.asset, dataUrl: modelFile.dataUrl });
      await refreshLibrary();
      setSelectedItemId(targetItemId);
      setSelectedModelAssetId(result.asset.assetId);
      setNotice(`Visual Hull CPU — Experimental · avaliação independente IoU ${result.report.heldOutSilhouetteIou.toFixed(3)} · versão de revisão salva nos Assets pessoais.`);
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      setVisualHullError(message);
      setError(message);
    } finally {
      setVisualHullBusy(false);
      setGenerating(false);
      setGeneration(null);
    }
  }

  function updateVisualHullSettings(holdoutAssetId: string, resolution: 32 | 48 | 64 | 96 | 128) {
    if (!selectedItem) return;
    try {
      setStudio3DVisualHullSettings(selectedItem.id, { holdoutAssetId: holdoutAssetId || null, resolution });
      setVisualHullHoldoutAssetId(holdoutAssetId);
      setVisualHullResolution(resolution);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  async function prepareMultiviewTrace(
    operationId: string,
    backend: Studio3DBackendId,
    mode: Studio3DBackendMode,
    generationInputAssetIdArg?: string,
  ): Promise<Studio3DMultiviewTrace> {
    if (!selectedItem) throw new Error('Selecione um item do Estúdio antes de validar as referências.');
    const itemForRequest = {
      ...selectedItem,
      primaryReferenceAssetId: selectedReferenceAssetId ?? selectedItem.primaryReferenceAssetId,
    };
    const validation = validateStudio3DReferenceSet(itemForRequest, selectedReferences);
    setStudio3DReferenceValidationStates(selectedItem.id, validation.referenceStates);
    const metadataFor = (assetId: string) => studio3dReferenceMetadata(itemForRequest, assetId);
    const fallbackCapabilities = declaredStudio3DBackendCapabilities(backend, mode);
    const storeTrace = (input: {
      state: Studio3DMultiviewTrace['state'];
      receivedIds: readonly string[];
      errors?: string[];
      projectId?: string;
      primaryReferenceAssetId: string;
      generationInputAssetId: string;
      capabilities: Studio3DMultiviewTrace['capabilities'];
      expectedEngineInputAssetIds: readonly string[];
      requestForwarded: boolean;
    }) => {
      const trace: Studio3DMultiviewTrace = {
        operationId, createdAt: Date.now(), state: input.state,
        projectId: input.projectId ?? itemForRequest.projectAssociation ?? itemForRequest.id,
        projectAssociation: itemForRequest.projectAssociation,
        primaryReferenceAssetId: input.primaryReferenceAssetId,
        generationInputAssetId: input.generationInputAssetId,
        backend, mode,
        outputPreferences: {
          format: 'glb',
          includeTextures: mode !== 'geometry_only',
          includePbr: backend === 'trellis_cpp' && mode === 'full',
          preserveGeometry: false,
        },
        capabilities: input.capabilities,
        expectedEngineInputReferenceAssetIds: [...input.expectedEngineInputAssetIds],
        references: itemForRequest.referenceAssetIds.map((assetId) => {
          const metadata = metadataFor(assetId);
          const selected = metadata.selectedForProcessing && validation.selectedAssetIds.includes(assetId);
          const isPrimary = assetId === input.primaryReferenceAssetId;
          const received = input.receivedIds.includes(assetId);
          return {
            assetId, perspective: metadata.perspective, purpose: metadata.purpose, priority: metadata.priority,
            ...(metadata.camera ? { camera: { ...metadata.camera } } : {}),
            selectedForProcessing: metadata.selectedForProcessing,
            forwardedToOrchestrator: input.requestForwarded && selected,
            receivedByNativeBackend: received,
            passedToGenerationEngine: false,
            consumedByEngine: null,
            ignoredReason: !metadata.selectedForProcessing ? 'Desmarcada pelo usuário para esta operação.'
              : !validation.selectedAssetIds.includes(assetId) ? 'Asset indisponível ou inválido; bloqueado antes do backend.'
                : isPrimary ? null : input.requestForwarded
                  ? `O backend declara limite de ${input.capabilities.maximumInputImages} imagem(ns); não foi selecionada pelo caminho de inferência.`
                  : 'A operação foi bloqueada antes do envio ao backend.',
          };
        }),
        errors: input.errors ?? [],
      };
      saveStudio3DMultiviewTrace(selectedItem.id, trace);
      setLastMultiviewPreflight(trace);
      return trace;
    };

    const primaryReferenceAssetId = validation.primaryAssetId ?? itemForRequest.referenceAssetIds[0] ?? '';
    const generationInputAssetId = generationInputAssetIdArg ?? primaryReferenceAssetId;
    if (!validation.valid || !validation.primaryAssetId) {
      storeTrace({
        state: 'failed', receivedIds: [], errors: validation.errors,
        primaryReferenceAssetId, generationInputAssetId, capabilities: fallbackCapabilities, requestForwarded: false,
        expectedEngineInputAssetIds: [],
      });
      throw new Error(validation.errors.join(' ') || 'Nenhuma referência válida foi selecionada.');
    }

    try {
      const { request, preflight } = await prepareStudio3DMultiviewOperation({
      item: itemForRequest,
      assets: selectedReferences,
      operationId,
      backend,
      mode,
      generationInputAssetId,
      });
      return storeTrace({
        state: 'prepared', receivedIds: preflight.receivedReferenceAssetIds,
        primaryReferenceAssetId: request.primaryReferenceAssetId,
        generationInputAssetId: request.generationInputAssetId, capabilities: preflight.capabilities,
        expectedEngineInputAssetIds: preflight.engineInputReferenceAssetIds, requestForwarded: true,
      });
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      storeTrace({
        state: 'failed', receivedIds: [], errors: [message], primaryReferenceAssetId,
        generationInputAssetId, capabilities: fallbackCapabilities, expectedEngineInputAssetIds: [], requestForwarded: true,
      });
      throw reason;
    }
  }

  async function inspectMultiviewCapabilities() {
    if (!selectedItem || multiviewPreflightBusy) return;
    if (selectedReferences.length === 0) {
      setMultiviewPreflightError('Vincule ao menos uma imagem válida a este item antes de consultar o preflight.');
      return;
    }
    setMultiviewPreflightBusy(true);
    setMultiviewPreflightError(null);
    try {
      await prepareMultiviewTrace(crypto.randomUUID(), selectedBackendId, selectedBackendMode,
        generationInputSource === 'prepared' ? selectedPreparedAsset?.assetId ?? undefined : selectedReferenceAssetId ?? undefined);
      setNotice('Contrato recebido pela camada nativa. Confira a capacidade declarada; isso não significa que o motor consumiu todas as imagens.');
    } catch (reason) {
      setMultiviewPreflightError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setMultiviewPreflightBusy(false);
    }
  }

  function finishMultiviewTrace(itemId: string | null, operationId: string, state: 'completed' | 'failed', error?: string) {
    const targetItemId = itemId ?? listStudio3DItems().find((item) => item.multiviewTraces?.some((entry) => entry.operationId === operationId))?.id ?? null;
    if (!targetItemId) return;
    const trace = readStudio3DMultiviewTrace(targetItemId, operationId);
    if (!trace) return;
    const consumed = state === 'completed' ? [trace.primaryReferenceAssetId] : null;
    try { setStudio3DMultiviewTraceState(targetItemId, operationId, state, consumed, error); }
    catch (reason) { setMultiviewPreflightError(reason instanceof Error ? reason.message : String(reason)); }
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
      const referenceDedupe = await deduplicateReferenceFiles(referenceFiles);
      const [preparedReferences, preparedModels] = await Promise.all([
        prepareProjectAssetFiles(referenceDedupe.files),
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
      const duplicateNote = referenceDedupe.duplicates.length
        ? ` Duplicadas removidas da seleção: ${referenceDedupe.duplicates.join(', ')}.` : '';
      setNotice(`Item 3D criado. Os arquivos permanecem no armazenamento pessoal de Assets; a geração ainda não foi executada.${duplicateNote}`);
      await refreshLibrary();
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      setError(item ? `O item foi preservado, mas nem todos os arquivos puderam ser associados: ${message}` : message);
      await refreshLibrary();
    } finally {
      setBusy(false);
    }
  }

  async function runPaintPlanTest() {
    if (paintPlanTestDisabled || paintPlanTestInFlightRef.current || !activeSelectedModel) return;
    paintPlanTestInFlightRef.current = true;
    paintPlanTestCancelledRef.current = false;
    setPaintPlanTestBusy(true);
    setPaintPlanTestError(null);
    setPaintPlanTestResult(null);
    setPaintPlanTestSessionId(null);
    let createdSessionId: string | null = null;
    try {
      const result = await runPaintPlanExperiment(activePersonalMode, projectDirectory, activeSelectedModel, (session) => {
        createdSessionId = session.id;
        setPaintPlanTestSessionId(session.id);
        onDedicatedSessionCreated?.(session, activePersonalMode);
      });
      if (paintPlanTestCancelledRef.current) return;
      setPaintPlanTestResult(result);
      setPaintPlanTestRetryState('ready');
    } catch (reason) {
      if (!paintPlanTestCancelledRef.current) {
        const message = reason instanceof Error ? reason.message : String(reason);
        setPaintPlanTestError(message);
        if (!createdSessionId) {
          setPaintPlanTestRetryState('ready');
        } else {
          setPaintPlanTestRetryState('checking');
          try {
            const stillActive = activePersonalMode
              ? await openCode.personalSessionIsActive(createdSessionId)
              : await openCode.sessionIsActive(projectDirectory, createdSessionId);
            setPaintPlanTestRetryState(stillActive ? 'active' : 'ready');
            if (stillActive) setPaintPlanTestError(`${message} A sessão dedicada ainda está ativa; aguarde ou cancele antes de iniciar outra tentativa.`);
          } catch (statusError) {
            setPaintPlanTestRetryState('unknown');
            setPaintPlanTestError(`${message} Não foi possível confirmar se a sessão dedicada encerrou: ${statusError instanceof Error ? statusError.message : String(statusError)}. Verifique o estado antes de tentar novamente.`);
          }
        }
      }
    } finally {
      paintPlanTestInFlightRef.current = false;
      setPaintPlanTestBusy(false);
    }
  }

  async function cancelPaintPlanTest() {
    const sessionId = paintPlanTestSessionId;
    if ((!paintPlanTestBusy && paintPlanTestRetryState !== 'active') || !sessionId) return;
    paintPlanTestCancelledRef.current = true;
    try {
      const interrupted = activePersonalMode
        ? await openCode.personalAbortSession(sessionId)
        : await openCode.abortSession(projectDirectory, sessionId);
      if (!interrupted) {
        paintPlanTestCancelledRef.current = false;
        setPaintPlanTestError('OpenCode não confirmou o cancelamento. A sessão dedicada foi preservada; não repita o envio.');
        return;
      }
      setPaintPlanTestRetryState('checking');
      const stillActive = activePersonalMode
        ? await openCode.personalSessionIsActive(sessionId)
        : await openCode.sessionIsActive(projectDirectory, sessionId);
      if (stillActive) {
        setPaintPlanTestRetryState('active');
        setPaintPlanTestError('OpenCode ainda informa a sessão dedicada como ativa após o cancelamento. Aguarde ou verifique o estado antes de tentar novamente.');
      } else {
        setPaintPlanTestRetryState('ready');
        setPaintPlanTestError('Interpretação cancelada pelo usuário. A sessão e o histórico parcial foram preservados; uma nova tentativa exige outro clique.');
      }
      setPaintPlanTestBusy(false);
    } catch (reason) {
      paintPlanTestCancelledRef.current = false;
      setPaintPlanTestRetryState('unknown');
      setPaintPlanTestError(`Não foi possível confirmar o cancelamento: ${reason instanceof Error ? reason.message : String(reason)}. Não repita o envio.`);
      setPaintPlanTestBusy(false);
    }
  }

  async function recheckPaintPlanTestSession() {
    const sessionId = paintPlanTestSessionId;
    if (!sessionId || paintPlanTestRetryState === 'checking') return;
    setPaintPlanTestRetryState('checking');
    try {
      const stillActive = activePersonalMode
        ? await openCode.personalSessionIsActive(sessionId)
        : await openCode.sessionIsActive(projectDirectory, sessionId);
      setPaintPlanTestRetryState(stillActive ? 'active' : 'ready');
      if (!stillActive) setPaintPlanTestError((message) => message ? `${message} O OpenCode confirmou que a sessão encerrou; uma nova tentativa manual está disponível.` : null);
    } catch (reason) {
      setPaintPlanTestRetryState('unknown');
      setPaintPlanTestError(`O estado da sessão ainda não pôde ser confirmado: ${reason instanceof Error ? reason.message : String(reason)}.`);
    }
  }

  async function openPaintPlanGeometryPreview() {
    if (!import.meta.env.DEV || paintPlanGeometryPreviewBusy || paintPlanGeometryPreviewInFlightRef.current) return;
    paintPlanGeometryPreviewInFlightRef.current = true;
    setPaintPlanGeometryPreviewBusy(true);
    setPaintPlanGeometryPreviewError(null);
    setPaintPlanTopologyProposal(null);
    setPaintPlanTopologyError(null);
    setShowPaintPlanTopologyProposal(true);
    setShowPaintPlanTopologyUncertain(true);
    try {
      const preview = await loadAxelRyderV3PaintPlanPreview();
      setPaintPlanGeometryPreview(preview);
    } catch (reason) {
      setPaintPlanGeometryPreviewError(reason instanceof Error ? reason.message : String(reason));
      setPaintPlanGeometryPreview(null);
    } finally {
      paintPlanGeometryPreviewInFlightRef.current = false;
      setPaintPlanGeometryPreviewBusy(false);
    }
  }

  function closePaintPlanGeometryPreview() {
    setPaintPlanGeometryPreview(null);
    setPaintPlanGeometryPreviewError(null);
    setPaintPlanTopologyProposal(null);
    setPaintPlanTopologyError(null);
  }

  const paintPlanTestDisabledReasons: string[] = [];
  if (!nativeAvailable) paintPlanTestDisabledReasons.push('Este recurso exige a janela Normandy Desktop (Tauri).');
  if (activeConnection !== 'connected') paintPlanTestDisabledReasons.push(`OpenCode do perfil ativo indisponível (${activeConnection}); abra Configurações para atualizar ou configurar o serviço.`);
  if (!activeSelectedModel) {
    paintPlanTestDisabledReasons.push('Nenhum modelo está selecionado para este perfil. Escolha o modelo em Configurações → Provedores de IA.');
    paintPlanTestDisabledReasons.push(activeConnectedProviders.length === 0
      ? 'Nenhum provedor aparece autenticado/conectado neste perfil. Configure a autenticação pelo fluxo normal em Configurações → Provedores de IA.'
      : `Provedor(es) autenticado(s) neste perfil: ${activeConnectedProviders.join(', ')}. Selecione um de seus modelos em Configurações → Provedores de IA.`);
  }
  else {
    if (!activeSelectedProviderConnected) paintPlanTestDisabledReasons.push(`O provedor “${activeSelectedModel.providerID}” não está autenticado/conectado neste perfil. Configure-o pelo fluxo normal em Configurações → Provedores de IA.`);
    if (!activeSelectedModelConfigured) paintPlanTestDisabledReasons.push(`O modelo “${activeSelectedModel.providerID}/${activeSelectedModel.modelID}” não está configurado no perfil ativo. Escolha um modelo disponível em Configurações → Provedores de IA.`);
    if (activeSelectedModelConfigured && !activeSelectedModelSupportsTextInput) paintPlanTestDisabledReasons.push('O catálogo do OpenCode não confirma entrada de texto para o modelo selecionado. Escolha um modelo compatível em Configurações.');
    if (activeSelectedModelConfigured && !activeSelectedModelSupportsTextOutput) paintPlanTestDisabledReasons.push('O catálogo do OpenCode não confirma saída de texto para o modelo selecionado. Escolha um modelo compatível em Configurações.');
    if (activeSelectedModel.variant && !activeSelectedVariantConfigured) paintPlanTestDisabledReasons.push(`A variante “${activeSelectedModel.variant}” não está disponível para o modelo selecionado. Altere a variante pelo seletor do modelo no Chat.`);
  }
  if (!activePersonalMode && !projectDirectory.trim()) paintPlanTestDisabledReasons.push('Selecione um projeto antes de criar a sessão dedicada.');
  if (paintPlanTestBusy) paintPlanTestDisabledReasons.push('O teste já está em andamento.');
  if (paintPlanTestRetryState === 'checking') paintPlanTestDisabledReasons.push('Verificando o estado da sessão dedicada antes de permitir outra tentativa.');
  if (paintPlanTestRetryState === 'active') paintPlanTestDisabledReasons.push('A sessão da tentativa anterior ainda está ativa; aguarde ou cancele antes de iniciar outra sessão.');
  if (paintPlanTestRetryState === 'unknown') paintPlanTestDisabledReasons.push('O estado da sessão anterior não foi confirmado; verifique a conexão antes de tentar novamente para evitar duplicação.');
  const paintPlanTestDisabled = paintPlanTestDisabledReasons.length > 0;
  const paintPlanTestNeedsConfiguration = activeConnection !== 'connected' || !activeSelectedModel || !activeSelectedProviderConnected
    || !activeSelectedModelConfigured || !activeSelectedModelSupportsTextInput || !activeSelectedModelSupportsTextOutput
    || Boolean(activeSelectedModel?.variant && !activeSelectedVariantConfigured);

  const toolsTabNavigation = <nav className="model3d-workspace__tabs" role="tablist" aria-label="Ferramentas do modelo 3D">
    {studio3DToolsTabs.map((tab) => <button type="button" role="tab" key={tab.id}
      id={`studio3d-tab-${tab.id}`} aria-selected={activeToolsTab === tab.id} aria-controls="studio3d-tools-panel"
      className={activeToolsTab === tab.id ? 'model3d-workspace__tab model3d-workspace__tab--active' : 'model3d-workspace__tab'}
      onClick={() => setActiveToolsTab(tab.id)}>{tab.label}</button>)}
  </nav>;

  return <section className="model3d-workspace" aria-label="Estúdio 3D">
    <header className="model3d-workspace__header">
      <div><span className="model3d-workspace__icon"><Box size={22} /></span><div><h1>Estúdio 3D</h1><p>Gere, refine e organize seus modelos 3D em um só lugar.</p></div></div>
      <div className="model3d-workspace__actions">
        <button type="button" className="secondary-button" disabled title="O histórico de pipeline será habilitado quando houver geração local integrada.">Histórico</button>
        <button type="button" className="secondary-button" disabled={!nativeAvailable || busy} onClick={() => modelInputRef.current?.click()} title="Seleciona arquivos no formulário Novo modelo 3D."><FileUp size={13} /> Importar 3D</button>
        <button type="button" className="secondary-button" disabled title="Configurações de geração 3D ainda indisponíveis">Configurações</button>
      </div>
    </header>
    <section className="model3d-workspace__paint-plan-test" aria-label="Experimento de interpretação de pintura">
      <div>
        <strong>5B.2.1C · Interpretar plano de pintura</strong>
        <small>Teste texto-only em uma nova sessão OpenCode dedicada. Usa o modelo selecionado ({activeSelectedModel ? `${activeSelectedModel.providerID}/${activeSelectedModel.modelID}${activeSelectedModel.variant ? ` · ${activeSelectedModel.variant}` : ''}` : 'nenhum'}); não altera a conversa atual nem executa pintura.</small>
      </div>
      <button type="button" className="secondary-button model3d-workspace__paint-plan-run" disabled={paintPlanTestDisabled || paintPlanTestBusy} onClick={() => void runPaintPlanTest()}>
        {paintPlanTestBusy ? <><LoaderCircle size={13} className="spin" /> Interpretando…</> : 'Criar sessão dedicada e interpretar'}
      </button>
      {nativeAvailable && paintPlanTestNeedsConfiguration && onConfigureProfile && <button type="button" className="secondary-button model3d-workspace__paint-plan-configure" onClick={onConfigureProfile}>Configurar OpenCode / modelo</button>}
      {(paintPlanTestBusy || paintPlanTestRetryState === 'active') && paintPlanTestSessionId && <button type="button" className="cancel-button" onClick={() => void cancelPaintPlanTest()}>Cancelar teste</button>}
      {paintPlanTestRetryState !== 'ready' && paintPlanTestSessionId && <button type="button" className="secondary-button model3d-workspace__paint-plan-configure" disabled={paintPlanTestRetryState === 'checking'} onClick={() => void recheckPaintPlanTestSession()}>{paintPlanTestRetryState === 'checking' ? 'Verificando sessão…' : 'Verificar estado da sessão'}</button>}
      {paintPlanTestDisabledReasons.length > 0 && <ul className="model3d-workspace__paint-plan-reasons" role="status" aria-label="Requisitos do teste de interpretação">{paintPlanTestDisabledReasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>}
      {paintPlanTestSessionId && <small role="status">Sessão dedicada OpenCode: <code>{paintPlanTestSessionId}</code>. Ela permanece separada do chat atual.</small>}
      {paintPlanTestError && <p className="studio3d-library__error" role="alert">{paintPlanTestError}{paintPlanTestSessionId ? ' A sessão dedicada foi preservada para inspeção; o teste não será reenviado automaticamente.' : ''}</p>}
      {paintPlanTestResult && <div className="model3d-workspace__paint-plan-result" role={paintPlanTestResult.validation.valid ? 'status' : 'alert'}>
        <strong>{paintPlanTestResult.validation.valid ? 'Resposta real recebida · JSON válido contra o schema' : 'Resposta real recebida · JSON/schema inválido'}</strong>
        <small>OpenCode · {paintPlanTestResult.providerId}/{paintPlanTestResult.modelId}{paintPlanTestResult.variant ? ` · ${paintPlanTestResult.variant}` : ''} · user {paintPlanTestResult.userMessageId} · assistant {paintPlanTestResult.assistantMessageId}</small>
        {!paintPlanTestResult.validation.valid && <ul>{paintPlanTestResult.validation.errors.map((validationError, index) => <li key={`${index}:${validationError}`}>{validationError}</li>)}</ul>}
        <details><summary>Ver resposta JSON real</summary><pre>{paintPlanTestResult.responseText}</pre></details>
      </div>}
    </section>
    <section className="model3d-workspace__paint-plan-binding" aria-label="Vinculação 5B.2.2A do plano à geometria">
      <div className="model3d-workspace__paint-plan-binding-copy">
        <strong>5B.2.2A · Vincular plano à geometria</strong>
        <small>Associa o componentId “motor” a ENGINE_EXPOSED usando as decisões por face existentes da 5B.1.1 e uma cópia isolada da V3 aprovada (Versão 3 · SHA-256 8847eccb…ae07eb69), sem usar o modelo atual do Estúdio.</small>
        <small>A região do motor no plano está UNCERTAIN. A prévia mostrará candidatos, proteções e UNKNOWN; nenhuma face será confirmada automaticamente.</small>
      </div>
      {!paintPlanGeometryPreview && <button type="button" className="secondary-button model3d-workspace__paint-plan-binding-run" disabled={!import.meta.env.DEV || paintPlanGeometryPreviewBusy} onClick={() => void openPaintPlanGeometryPreview()}>
        {paintPlanGeometryPreviewBusy ? <><LoaderCircle size={13} className="spin" /> Preparando prévia…</> : 'Associar motor à V3 e abrir prévia 3D'}
      </button>}
      {paintPlanGeometryPreview && <button type="button" className="secondary-button model3d-workspace__paint-plan-binding-close" onClick={closePaintPlanGeometryPreview}>Fechar prévia isolada</button>}
      {!import.meta.env.DEV && <small role="status">Esta prova lê somente arquivos locais de staging e está disponível em modo de desenvolvimento.</small>}
      {paintPlanGeometryPreviewError && <p className="studio3d-library__error" role="alert">{paintPlanGeometryPreviewError}</p>}
      {paintPlanGeometryPreview && <div className="model3d-workspace__paint-plan-binding-result" role="status">
        <strong>Vínculo isolado · {paintPlanGeometryPreview.binding.componentId} → {paintPlanGeometryPreview.binding.semanticLocation}</strong>
        <small>Alvo explícito: {paintPlanGeometryPreview.binding.target.itemName} · V{paintPlanGeometryPreview.binding.target.version} · {paintPlanGeometryPreview.binding.target.sha256}</small>
        <small>Estado do plano: {paintPlanGeometryPreview.binding.targetRegionState} · confirmação humana obrigatória · autorização de pintura: {paintPlanGeometryPreview.binding.paintAuthorization}.</small>
        <small>Componentes mantidos sem vínculo nesta primeira prova: {paintPlanGeometryPreview.plan.componentPlans.filter((component) => component.componentId !== paintPlanGeometryPreview.binding.componentId).map((component) => component.componentId).join(', ') || 'nenhum'}.</small>
        <fieldset className="model3d-workspace__paint-plan-visibility" aria-label="Camadas visíveis na prévia do plano">
          <legend>Camadas da prévia 3D</legend>
          <label><input type="checkbox" checked={paintPlanCandidatesOnly || paintPlanVisibleFaceStates.candidate} disabled={paintPlanCandidatesOnly} onChange={(event) => setPaintPlanVisibleFaceStates((current) => ({ ...current, candidate: event.currentTarget.checked }))} />Candidatas ao motor</label>
          <label><input type="checkbox" checked={!paintPlanCandidatesOnly && paintPlanVisibleFaceStates.protected} disabled={paintPlanCandidatesOnly} onChange={(event) => setPaintPlanVisibleFaceStates((current) => ({ ...current, protected: event.currentTarget.checked }))} />Protegidas</label>
          <label><input type="checkbox" checked={!paintPlanCandidatesOnly && paintPlanVisibleFaceStates.unknown} disabled={paintPlanCandidatesOnly} onChange={(event) => setPaintPlanVisibleFaceStates((current) => ({ ...current, unknown: event.currentTarget.checked }))} />UNKNOWN</label>
          <label className="model3d-workspace__paint-plan-candidates-only"><input type="checkbox" checked={paintPlanCandidatesOnly} onChange={(event) => setPaintPlanCandidatesOnly(event.currentTarget.checked)} />Somente candidatas sobre o modelo original</label>
          <small>Controles apenas visuais: não alteram os estados reais das faces, o vínculo nem a autorização. Ao sair do modo “somente candidatas”, as visibilidades anteriores são restauradas.</small>
        </fieldset>
        <div className="model3d-workspace__paint-plan-legend" aria-label="Legenda da prévia semântica">
          <span><i className="model3d-workspace__paint-plan-swatch model3d-workspace__paint-plan-swatch--candidate" />Candidatas ao motor: {paintPlanGeometryPreview.binding.counts.candidate}</span>
          <span><i className="model3d-workspace__paint-plan-swatch model3d-workspace__paint-plan-swatch--protected" />Protegidas: {paintPlanGeometryPreview.binding.counts.protected}</span>
          <span><i className="model3d-workspace__paint-plan-swatch model3d-workspace__paint-plan-swatch--unknown" />UNKNOWN: {paintPlanGeometryPreview.binding.counts.unknown}</span>
        </div>
        <small>Faróis: {paintPlanGeometryPreview.binding.headlightProtection.explicitlyPreservedInPlan ? 'preservação explícita no JSON' : 'diretiva de proteção derivada do pedido'}. {paintPlanGeometryPreview.binding.headlightProtection.candidateFaceIds.length} faces candidatas a proteção permanecem UNKNOWN_PROTECTED; não são uma localização semântica confirmada.</small>
        <small>Plano SHA-256 {paintPlanGeometryPreview.planSha256} · detector CSV SHA-256 {paintPlanGeometryPreview.detectorCsvSha256}.</small>
        <details><summary>Inspecionar intervalos reais de faceId por estado</summary><pre>{JSON.stringify(paintPlanGeometryPreview.binding.faceIdRangesByMesh, null, 2)}</pre></details>
        {!paintPlanTopologyProposal && !paintPlanTopologyError && <small role="status">Analisando continuidade de faces, adjacência por arestas e fronteiras de superfície…</small>}
        {paintPlanTopologyError && <p className="studio3d-library__error" role="alert">A proposta topológica não foi criada: {paintPlanTopologyError}. A classificação base 5B.1.1 permanece intacta.</p>}
        {paintPlanTopologyProposal && <div className="model3d-workspace__topology-comparison" aria-label="Comparação da seleção base e proposta topológica">
          <div className="model3d-workspace__topology-comparison-actions" role="group" aria-label="Camada comparativa de seleção de faces">
            <button type="button" className="secondary-button" aria-pressed={!showPaintPlanTopologyProposal} onClick={() => setShowPaintPlanTopologyProposal(false)}>Base 5B.2.2A</button>
            <button type="button" className="secondary-button" aria-pressed={showPaintPlanTopologyProposal} onClick={() => setShowPaintPlanTopologyProposal(true)}>Base + proposta topológica</button>
            <label><input type="checkbox" checked={showPaintPlanTopologyUncertain} disabled={!showPaintPlanTopologyProposal} onChange={(event) => setShowPaintPlanTopologyUncertain(event.currentTarget.checked)} />Mostrar fronteiras incertas</label>
          </div>
          <div className="model3d-workspace__paint-plan-legend" aria-label="Legenda da proposta topológica">
            <span><i className="model3d-workspace__paint-plan-swatch model3d-workspace__paint-plan-swatch--multiview" />Recuperadas por evidência multivista</span>
            <span><i className="model3d-workspace__paint-plan-swatch model3d-workspace__paint-plan-swatch--topology" />Conectadas com suporte</span>
            <span><i className="model3d-workspace__paint-plan-swatch model3d-workspace__paint-plan-swatch--low-support" />Topológicas com suporte baixo</span>
            <span><i className="model3d-workspace__paint-plan-swatch model3d-workspace__paint-plan-swatch--uncertain" />Fronteira/face incerta</span>
          </div>
          <small>Base preservada: {paintPlanTopologyProposal.baselineCandidateFaceIdsByMesh.reduce((sum, faces) => sum + faces.length, 0)} candidatas 5B.1.1 · evidência multivista adicional: {paintPlanTopologyProposal.multiviewRecoveredFaceIdsByMesh.reduce((sum, faces) => sum + faces.length, 0)} · expansão topológica proposta: {paintPlanTopologyProposal.topologyAddedFaceIdsByMesh.reduce((sum, faces) => sum + faces.length, 0)} · entre elas, suporte baixo/limítrofe: {paintPlanTopologyProposal.lowSupportTopologyFaceIdsByMesh.reduce((sum, faces) => sum + faces.length, 0)} · regiões incertas: {paintPlanTopologyProposal.uncertainFaceIdsByMesh.reduce((sum, faces) => sum + faces.length, 0)}.</small>
          <small>Limiar de fronteira normal derivado das arestas internas das faces motor-seed: {paintPlanTopologyProposal.normalBoundaryThresholdDegrees === null ? 'indisponível; nenhuma expansão topológica automática' : `${paintPlanTopologyProposal.normalBoundaryThresholdDegrees.toFixed(1)}°`} · suporte relativo de votos do motor: {paintPlanTopologyProposal.engineVoteShareThreshold === null ? 'indisponível' : paintPlanTopologyProposal.engineVoteShareThreshold.toFixed(3)}. Estes valores não são probabilidades calibradas.</small>
          <small>A proposta usa arestas compartilhadas, continuidade de normais, limites de material, votos de motor e evidência multivista. Faces conhecidas não motoras, protegidas, ambíguas, não observadas ou atrás de fronteiras não são promovidas. Nenhuma face é confirmada automaticamente.</small>
          <details><summary>Regiões topologicamente conectadas ({paintPlanTopologyProposal.regionSummaries.length}) e faces incertas</summary>
            <ul>{paintPlanTopologyProposal.regionSummaries.map((region) => <li key={region.regionId}>{region.regionId}: {region.seedFaceCount} seed(s) 5B.1.1, {region.recoveredFaceCount} recuperada(s) multivista, {region.topologyAddedFaceCount} face(s) propostas por topologia, {region.uncertainBoundaryFaceCount} face(s) incertas na fronteira.</li>)}</ul>
            <details><summary>Intervalos faceId (início inclusivo, fim exclusivo)</summary><pre>{JSON.stringify({
              multiviewRecovered: paintPlanTopologyProposal.multiviewRecoveredFaceIdsByMesh.map((faceIds, meshIndex) => ({ meshIndex, ranges: compressFaceIdRanges(faceIds) })),
              topologyAdded: paintPlanTopologyProposal.topologyAddedFaceIdsByMesh.map((faceIds, meshIndex) => ({ meshIndex, ranges: compressFaceIdRanges(faceIds) })),
              uncertain: paintPlanTopologyProposal.uncertainFaceIdsByMesh.map((faceIds, meshIndex) => ({ meshIndex, ranges: compressFaceIdRanges(faceIds) })),
            }, null, 2)}</pre></details>
          </details>
        </div>}
      </div>}
    </section>
    {loading && <p className="studio3d-library__empty" role="status"><LoaderCircle size={13} className="spin" /> Consultando itens do Estúdio e Assets pessoais…</p>}

    <div className="model3d-workspace__body" data-active-tools-tab={activeToolsTab}>
      <div className="model3d-workspace__tool-column">
      {toolsTabNavigation}
      {activeToolsTab === 'geometry' && <section className="model3d-workspace__tools-panel model3d-workspace__tools-panel--geometry" id="studio3d-tools-panel" role="tabpanel" aria-labelledby="studio3d-tab-geometry">
      {selectedItem && !showCreationForm && <div className="model3d-workspace__geometry-summary">
        <div><span className="model3d-workspace__eyebrow">GEOMETRIA SELECIONADA</span><strong>{itemTypeOptions.find((option) => option.value === selectedItem.type)?.label ?? 'Outro'} · {purposeOptions.find((option) => option.value === selectedItem.purpose)?.label ?? 'Estático'}</strong><small>{statusLabels[selectedItem.status]}</small></div>
        <p>{activeModelPreview ? `Versão ${selectedModelVersionNumber} · ${activeModelPreview.asset.filename}` : selectedModelFile?.asset?.filename ?? 'Nenhum GLB selecionado'} · {selectedModels.length} versão(ões) no histórico.</p>
        {selectedOriginalReference && <small>Principal da geração · {selectedOriginalReference.filename} · {studio3dPerspectiveLabel(selectedReferenceMetadata.perspective)} · {referencePurposeOptions.find((option) => option.value === selectedReferenceMetadata.purpose)?.label ?? 'Geometria e aparência'}</small>}
        {selectedReferences.some((asset) => asset.mime.startsWith('image/')) && <label className="model3d-workspace__compact-field"><span>Imagem principal</span><select value={selectedOriginalReference?.assetId ?? ''} onChange={(event) => selectPrimaryReference(event.currentTarget.value)} aria-label="Imagem de referência principal">
          {selectedReferences.filter((asset) => asset.mime.startsWith('image/')).map((asset) => <option key={asset.assetId} value={asset.assetId}>{asset.filename}</option>)}
        </select></label>}
        <div className="model3d-workspace__geometry-actions">
          <button type="button" className="secondary-button" disabled={multiviewPreflightBusy || generating || !nativeAvailable || selectedReferences.length === 0} onClick={() => void inspectMultiviewCapabilities()}>{multiviewPreflightBusy ? 'Validando referências…' : 'Validar entrada / consultar backend'}</button>
          <button type="button" aria-label="Gerar modelo 3D" className="secondary-button" disabled={generating || preparingImage || (engine === 'trellis' && trellisAvailability !== 'available')} onClick={() => void generateModel()}>{generating ? 'Gerando…' : `Gerar ${engine === 'trellis' ? 'TRELLIS.2' : 'TripoSR'}`}</button>
          <button type="button" className="secondary-button" onClick={() => setShowCreationForm(true)}>Gerenciar referências / novo modelo</button>
        </div>
        <section className="model3d-workspace__visual-hull" aria-label="Visual Hull CPU experimental">
          <strong>Visual Hull CPU — Experimental</strong>
          <small>Constrói um envelope a partir de máscaras multivista. A vista de avaliação escolhida fica fora da reconstrução. O resultado não é geometria pronta para jogos.</small>
          <div className="model3d-workspace__field-row">
            <label className="model3d-workspace__field"><strong>Reservar perspectiva para avaliação</strong><select value={visualHullEvaluationId} onChange={(event) => updateVisualHullSettings(event.currentTarget.value, visualHullResolution)} aria-label="Vista de avaliação independente do Visual Hull">
              <option value="">Selecione uma vista PNG</option>
              {selectedReferences.filter((asset) => asset.mime === 'image/png').map((asset) => <option key={asset.assetId} value={asset.assetId}>{studio3dPerspectiveLabel(selectedItem.referenceMetadata?.[asset.assetId]?.perspective ?? 'other')} · {asset.filename}</option>)}
            </select></label>
            <label className="model3d-workspace__field"><strong>Resolução volumétrica</strong><select value={visualHullResolution} onChange={(event) => updateVisualHullSettings(visualHullHoldoutAssetId || visualHullEvaluationId, Number(event.currentTarget.value) as typeof visualHullResolution)} aria-label="Resolução volumétrica Visual Hull">
              {[32, 48, 64, 96, 128].map((resolution) => <option value={resolution} key={resolution}>{resolution} voxels no comprimento</option>)}
            </select></label>
          </div>
          <button type="button" className="secondary-button" disabled={!nativeAvailable || visualHullBusy || generating || !visualHullEvaluationId || selectedReferences.filter((asset) => asset.mime === 'image/png' && asset.assetId !== visualHullEvaluationId && studio3dReferenceMetadata(selectedItem, asset.assetId).selectedForProcessing).length < 3} onClick={() => void generateVisualHull()}>
            {visualHullBusy ? 'Reconstruindo e avaliando…' : 'Reconstruir + avaliar vista reservada'}
          </button>
          <small>Máscaras PNG com alpha preservam componentes separados e não sofrem fechamento automático; sem alpha, a máscara é estimada pelo fundo e grandes perdas de componentes bloqueiam a operação. Para corrigir, forneça PNG com alpha editado. Vistas cortadas são sinalizadas; diagonais e perspectivas livres exigem calibração manual.</small>
          {visualHullError && <p className="studio3d-library__error" role="alert">{visualHullError}</p>}
          {visualHullReport && <details open>
            <summary>Resultado experimental · holdout IoU {visualHullReport.heldOutSilhouetteIou.toFixed(3)}</summary>
            {visualHullReport.heldOutSilhouetteIou < 0.55 && <p className="studio3d-library__error" role="status">A vista reservada divergiu. Não use esta malha como reconstrução confiável; revise máscaras e calibração.</p>}
            <small>{visualHullReport.trainingAssetIds.length} vistas de treino · excluída da construção: {assetsById.get(visualHullReport.heldOutAssetId)?.filename ?? visualHullReport.heldOutAssetId.slice(0, 12)} · IoU em grade {visualHullReport.evaluationRasterSize.join('×')} · dimensões estimadas X/Y/Z {visualHullReport.worldExtentsXyz.map((extent) => extent.toFixed(2)).join(' / ')} ({visualHullReport.dimensionViewsUsed} vistas) · câmeras estimadas {visualHullReport.estimatedCameras} · {visualHullReport.resolutionXyz.join('×')} voxels · {visualHullReport.elapsedMs} ms · {visualHullReport.vertices.toLocaleString()} vértices · {visualHullReport.triangles.toLocaleString()} triângulos · {visualHullReport.connectedComponents} componentes · fronteira {visualHullReport.boundaryEdges}, não-manifold {visualHullReport.nonManifoldEdges}.</small>
            <small>IoU de treino (não independente): {visualHullReport.trainingSilhouetteIouByAsset.map(([assetId, iou]) => `${assetsById.get(assetId)?.filename ?? assetId.slice(0, 8)} ${iou.toFixed(3)}`).join(' · ')}</small>
            {visualHullComparisons.map((comparison) => <figure className="model3d-workspace__visual-hull-comparison" key={comparison.assetId}>
              <figcaption>{comparison.independentHoldout ? 'Vista reservada — avaliação independente' : 'Vista usada — comparação de treino'} · IoU {comparison.silhouetteIou.toFixed(3)} · {assetsById.get(comparison.assetId)?.filename ?? comparison.assetId.slice(0, 12)}</figcaption>
              <div><img src={comparison.referencePngDataUrl} alt={`Silhueta de referência ${assetsById.get(comparison.assetId)?.filename ?? comparison.assetId.slice(0, 8)}`} /><img src={comparison.reconstructionPngDataUrl} alt={`Silhueta projetada da malha ${assetsById.get(comparison.assetId)?.filename ?? comparison.assetId.slice(0, 8)}`} /></div>
              <small>Esquerda: máscara de referência · direita: projeção do volume. IoU de treino não é validação independente.</small>
            </figure>)}
            <ul>{visualHullReport.maskReports.map((mask) => <li key={mask.assetId}>{assetsById.get(mask.assetId)?.filename ?? mask.assetId.slice(0, 12)} · máscara {mask.source} · {mask.width}×{mask.height} · {Math.round(mask.foregroundFraction * 100)}% foreground · {mask.connectedForegroundComponents} componentes{mask.discardedForegroundFraction > 0 ? ` · ${Math.round(mask.discardedForegroundFraction * 100)}% descartado` : ''}{mask.warning ? ' · revisar recorte nas bordas' : ''}</li>)}</ul>
            <small>{visualHullReport.baselinePhase2A.warning}</small>
            <ul>{visualHullReport.limitations.map((limitation) => <li key={limitation}>{limitation}</li>)}</ul>
          </details>}
        </section>
        {error && <p className="studio3d-library__error" role="alert">{error}</p>}
        {notice && <p className="studio3d-library__notice" role="status">{notice}</p>}
        {!generating && trellisMessage && engine === 'trellis' && <p className="studio3d-library__notice" role="status">{trellisMessage}</p>}
        {generating && <div className="model3d-workspace__generation" role="status" aria-live="polite">
          {engine === 'trellis' ? <>
            <strong><LoaderCircle size={13} className="spin" /> {trellisProgress?.message ?? trellisMessage ?? 'Preparando TRELLIS.2…'}</strong>
            {trellisProgress?.completed !== null && trellisProgress?.total ? <progress max={trellisProgress.total} value={trellisProgress.completed} aria-label="Progresso TRELLIS.2" /> : <progress aria-label="Geração TRELLIS.2 em andamento" />}
            <button type="button" className="secondary-button" onClick={() => void cancelGeneration()}>Cancelar TRELLIS.2</button>
          </> : <>
            <strong><LoaderCircle size={13} className="spin" /> {generation?.message ?? 'Preparando a geração local…'}</strong>
            {generation?.completed !== null && generation?.total ? <progress max={generation.total} value={generation.completed} aria-label="Progresso da geração local" /> : <progress aria-label="Geração local em andamento" />}
            <button type="button" className="secondary-button" onClick={() => void cancelGeneration()} disabled={generation?.stage === 'cancelling'}>Cancelar geração</button>
          </>}
          <small>{engine === 'trellis' ? 'TRELLIS.2 local · GLB permanece em staging para revisão.' : 'TripoSR local · DirectML obrigatório · nenhuma imagem enviada a serviço externo.'}</small>
        </div>}
      </div>}
      {(!selectedItem || showCreationForm) && <form className="model3d-workspace__form" aria-label="Geometria e geração do modelo 3D" onSubmit={(event) => void createItem(event)}>
        <div className="model3d-workspace__section-title"><WandSparkles size={14} /><strong>Novo modelo 3D</strong><small>Estruture um item e suas entradas</small></div>
        {selectedItem && <button type="button" className="secondary-button model3d-workspace__cancel-create" onClick={() => setShowCreationForm(false)}>Cancelar edição</button>}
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
            <label className="model3d-workspace__field"><strong>Finalidade do lote</strong><select value={additionalReferencePurpose} onChange={(event) => setAdditionalReferencePurpose(event.currentTarget.value as Studio3DReferencePurpose)} aria-label="Finalidade das imagens adicionadas">
              {referencePurposeOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select></label>
          </div>
          <label className="model3d-workspace__compact-field"><span>Prioridade inicial · {additionalReferencePriority}</span><input type="range" min="0" max="100" value={additionalReferencePriority} onChange={(event) => setAdditionalReferencePriority(Number(event.currentTarget.value))} aria-label="Prioridade inicial das imagens adicionadas" /></label>
          {additionalReferenceFiles.map((file, index) => <small className="model3d-workspace__file" key={`${file.name}:${index}`}>{file.name} · {Math.ceil(file.size / 1024)} KiB</small>)}
          <button type="button" className="secondary-button" disabled={savingReferences || additionalReferenceFiles.length === 0} onClick={() => void saveAdditionalReferences()}>{savingReferences ? 'Salvando vistas…' : `Adicionar ${additionalReferenceFiles.length || ''} vista(s)`}</button>
        </div>}
        {selectedReferences.length > 0 && <>
          <label className="model3d-workspace__field"><strong>Imagem principal</strong><select value={selectedReferenceAssetId ?? ''} onChange={(event) => selectPrimaryReference(event.currentTarget.value)} aria-label="Imagem de referência principal">
            {selectedReferences.filter((asset) => asset.mime.startsWith('image/')).map((asset, index) => <option key={asset.assetId} value={asset.assetId}>Original {index + 1} · {asset.filename}</option>)}
          </select></label>
          {selectedOriginalReference && <small className="model3d-workspace__primary-reference">Principal da geração · {selectedOriginalReference.filename}</small>}
          <details className="model3d-workspace__reference-management" open>
            <summary>Referências desta operação · {referenceSetValidation?.selectedAssetIds.length ?? 0} selecionada(s) de {selectedReferences.length}</summary>
            <small>As miniaturas usam o controle “Imagem principal” para evitar decodificar todos os arquivos simultaneamente. Cada backend recebe o contrato completo; o preflight declara separadamente o que o motor realmente aceita.</small>
            {selectedReferences.map((asset, index) => {
              const metadata = studio3dReferenceMetadata(selectedItem!, asset.assetId);
              const validationState = referenceSetValidation?.referenceStates[asset.assetId] ?? metadata.validationState;
              return <article className="model3d-workspace__reference-entry" key={asset.assetId}>
                <label className="model3d-workspace__reference-select">
                  <input type="checkbox" checked={metadata.selectedForProcessing} onChange={(event) => updateReferenceMetadata(asset.assetId, { selectedForProcessing: event.currentTarget.checked })} aria-label={`Incluir ${asset.filename} na operação`} />
                  <strong>{index + 1}. {asset.filename}</strong>
                  <small>{asset.mime} · {Math.ceil(asset.size / 1024)} KiB · {validationState}</small>
                </label>
                <button type="button" className="secondary-button" aria-pressed={selectedReferenceAssetId === asset.assetId} onClick={() => selectPrimaryReference(asset.assetId)}>{selectedReferenceAssetId === asset.assetId ? 'Principal / visualizar' : 'Usar como principal / visualizar'}</button>
                <label className="model3d-workspace__compact-field"><span>Perspectiva</span><select value={metadata.perspective} aria-label={`Perspectiva de ${asset.filename}`} onChange={(event) => updateReferenceMetadata(asset.assetId, { perspective: event.currentTarget.value as Studio3DReferenceView })}>
                  {referenceViewOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select></label>
                <label className="model3d-workspace__compact-field"><span>Finalidade</span><select value={metadata.purpose} aria-label={`Finalidade de ${asset.filename}`} onChange={(event) => updateReferenceMetadata(asset.assetId, { purpose: event.currentTarget.value as Studio3DReferencePurpose })}>
                  {referencePurposeOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select></label>
                <label className="model3d-workspace__compact-field"><span>Prioridade · {metadata.priority}</span><input type="range" min="0" max="100" value={metadata.priority} onChange={(event) => updateReferenceMetadata(asset.assetId, { priority: Number(event.currentTarget.value) })} aria-label={`Prioridade de ${asset.filename}`} /></label>
                <details className="model3d-workspace__camera-calibration">
                  <summary>Calibração Visual Hull {metadata.camera ? '· manual salva' : '· câmera estimada'}</summary>
                  <small>Sem JSON manual, usa orientação canônica estimada pela vista e confiança 0,25. Para calibração, informe pose em coordenadas normalizadas do objeto e quaternion [x,y,z,w].</small>
                  <textarea aria-label={`Calibração de câmera para ${asset.filename}`} rows={5} spellCheck={false}
                    placeholder={'{"projection":"orthographic","cameraPosition":[0,-4,0],"cameraOrientationQuaternion":[0.7071068,0,0,0.7071068],"orthographicScale":1.12,"principalPoint":[0.5,0.5],"calibrationConfidence":0.8}'}
                    value={visualHullCameraDrafts[asset.assetId] ?? (metadata.camera ? JSON.stringify(metadata.camera, null, 2) : '')}
                    onChange={(event) => {
                      const cameraDraft = event.currentTarget.value;
                      setVisualHullCameraDrafts((current) => ({ ...current, [asset.assetId]: cameraDraft }));
                    }} />
                  <button type="button" className="secondary-button" onClick={() => saveVisualHullCamera(asset.assetId)}>Salvar calibração manual</button>
                  {metadata.camera && <button type="button" className="secondary-button" onClick={() => { setVisualHullCameraDrafts((current) => ({ ...current, [asset.assetId]: '' })); updateReferenceMetadata(asset.assetId, { camera: undefined }); }}>Voltar à câmera estimada</button>}
                </details>
                <button type="button" className="secondary-button" onClick={() => {
                  try { unlinkStudio3DReference(selectedItem!.id, asset.assetId); if (selectedReferenceAssetId === asset.assetId) setSelectedReferenceAssetId(null); setNotice(`${asset.filename} foi desvinculada do item. O Asset pessoal e o histórico da operação foram preservados.`); }
                  catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
                }}>Desvincular referência</button>
              </article>;
            })}
          </details>
          {referenceSetValidation?.warnings.map((warning) => <small role="status" key={warning}>{warning}</small>)}
          {referenceSetValidation?.errors.map((validationError) => <small className="studio3d-library__error" role="alert" key={validationError}>{validationError}</small>)}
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
          {engine === 'trellis' && <fieldset className="model3d-workspace__input-choice" aria-label="Modo de geração TRELLIS.2">
            <legend>Saída TRELLIS.2</legend>
            <label><input type="radio" name="studio3d-trellis-mode" value="full" checked={trellisGenerationMode === 'full'} disabled={generating} onChange={() => setTrellisGenerationMode('full')} />Completo · geometria e texturização</label>
            <label><input type="radio" name="studio3d-trellis-mode" value="geometry_only" checked={trellisGenerationMode === 'geometry_only'} disabled={generating} onChange={() => setTrellisGenerationMode('geometry_only')} />Somente geometria · sem UVs/texturas</label>
            <small>O modo geométrico passa --no-texture ao TRELLIS e mantém o GLB local em staging para revisão. O modo completo continua sendo o padrão.</small>
          </fieldset>}
          <div className="model3d-workspace__image-comparison" role="group" aria-label="Comparação visual da imagem original e preparada">
            <figure><figcaption>ORIGINAL · preservada</figcaption>{referencePreview ? <img src={referencePreview.dataUrl} alt={`Imagem original ${referencePreview.filename}`} /> : <span>Aguardando leitura verificada</span>}</figure>
            <figure><figcaption>PREPARADA · candidata</figcaption>{preparedPreview ? <img src={preparedPreview.dataUrl} alt={`Imagem preparada ${preparedPreview.filename}`} /> : <span>Ainda não há versão preparada</span>}</figure>
          </div>
          {selectedPreparedReference && <small>Preparada de {assetsById.get(selectedPreparedReference.originalAssetId)?.filename ?? 'imagem original'} · saída {selectedPreparedReference.backgroundRemoved ? 'fundo transparente' : 'fundo preservado'} · original preservada.</small>}
        </>}
          <aside className="model3d-workspace__guidance" aria-label="Orientação de qualidade das referências">
          <strong>Antes de gerar</strong>
          <small>Prefira um objeto isolado, fundo limpo e objeto inteiro. Adicione frente, traseira, lateral e 3/4 quando disponíveis; evite texto, arte promocional e efeitos fortes.</small>
          <small>Imagens selecionadas são encaminhadas ao preflight nativo. Os contratos atuais de Modelado/TripoSR e trellis.cpp declaram uma imagem de inferência; as outras ficam rastreadas como recebidas pela orquestração, mas não consumidas pelo motor.</small>
          {automaticReferenceWarnings.length > 0 && <ul role="alert">{automaticReferenceWarnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
        </aside>
        {selectedItem && <div className="model3d-workspace__multiview-preflight">
          <button type="button" className="secondary-button" disabled={multiviewPreflightBusy || generating || !nativeAvailable || selectedReferences.length === 0} onClick={() => void inspectMultiviewCapabilities()}>{multiviewPreflightBusy ? 'Validando…' : 'Enviar conjunto ao preflight / consultar capacidade'}</button>
          <small>O preflight valida Asset IDs, imagens, escopo e metadados no Rust. Não executa inferência.</small>
          {multiviewPreflightError && <p className="studio3d-library__error" role="alert">{multiviewPreflightError}</p>}
          {lastMultiviewPreflight && <div role="status">
            <strong>{lastMultiviewPreflight.backend} · {lastMultiviewPreflight.capabilities.inputMode === 'multi_image' ? 'multivista declarada' : 'somente uma imagem no motor'}</strong>
            <small>{lastMultiviewPreflight.references.filter((reference) => reference.forwardedToOrchestrator).length} referência(s) recebida(s) pela orquestração · capacidade declara {lastMultiviewPreflight.expectedEngineInputReferenceAssetIds.length} entrada(s) para o caminho de inferência · efetivamente passada(s): {lastMultiviewPreflight.references.filter((reference) => reference.passedToGenerationEngine).length} · {lastMultiviewPreflight.capabilities.evidence}: {lastMultiviewPreflight.capabilities.note}</small>
          </div>}
          {latestMultiviewTrace && <details><summary>Rastreabilidade mais recente · {latestMultiviewTrace.state}</summary>
            <small>Operação {latestMultiviewTrace.operationId} · backend {latestMultiviewTrace.backend} · evidência {latestMultiviewTrace.capabilities.evidence}</small>
            {latestMultiviewTrace.references.map((reference) => <small key={reference.assetId}>{assetsById.get(reference.assetId)?.filename ?? reference.assetId.slice(0, 12)} · {studio3dPerspectiveLabel(reference.perspective)} · metadados de câmera: {reference.camera ? 'incluídos' : 'não disponíveis'} · enviado à orquestração: {reference.forwardedToOrchestrator ? 'sim' : 'não'} · recebido pelo backend: {reference.receivedByNativeBackend ? 'sim' : 'não'} · passado ao motor: {reference.passedToGenerationEngine ? 'sim' : 'não'} · consumo confirmado: {reference.consumedByEngine === null ? 'desconhecido' : reference.consumedByEngine ? 'sim' : 'não'}{reference.ignoredReason ? ` · ${reference.ignoredReason}` : ''}</small>)}
            {latestMultiviewTrace.errors.map((traceError, index) => <small role="alert" key={`${index}:${traceError}`}>{traceError}</small>)}
          </details>}
        </div>}
        <button type="submit" className="model3d-workspace__generate" disabled={busy || generating || !name.trim()}>{busy ? <LoaderCircle size={15} className="spin" /> : <Sparkles size={15} />}{busy ? 'Salvando item…' : 'Criar item 3D'}</button>
        {engine === 'trellis' && trellisAvailability !== 'available' && <p className="studio3d-library__error" role="status">TRELLIS.2 indisponível para geração. Consulte a verificação do motor acima.</p>}
        {generating && <div className="model3d-workspace__generation" role="status" aria-live="polite">
          {engine === 'trellis' ? <>
            <strong><LoaderCircle size={13} className="spin" /> {trellisProgress?.message ?? trellisMessage ?? 'Preparando TRELLIS.2…'}</strong>
            {trellisProgress?.completed !== null && trellisProgress?.total ? <progress max={trellisProgress.total} value={trellisProgress.completed} aria-label="Progresso TRELLIS.2" /> : <progress aria-label="Geração TRELLIS.2 em andamento" />}
            <small>Modo: {trellisGenerationMode === 'geometry_only' ? 'Somente geometria' : 'Completo'} · logs: {trellisProgress?.logsDirectory || 'aguardando início'} · a interface permanece disponível</small>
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
        {selectedItem && <button type="button" aria-label="Gerar modelo 3D" className="model3d-workspace__advanced" disabled={generating || preparingImage || (engine === 'trellis' && trellisAvailability !== 'available')} onClick={() => void generateModel()} title={!nativeAvailable ? 'A geração local exige a janela Tauri Desktop.' : engine === 'trellis' ? 'Gera localmente com TRELLIS.2; o GLB validado permanece em staging para revisão.' : 'Gera localmente com Modelado/TripoSR via DirectML; a entrada original ou preparada é enviada explicitamente.'}>
          {generating ? <LoaderCircle size={13} className="spin" /> : <Sparkles size={13} />}{generating ? 'Gerando modelo 3D…' : `Gerar modelo 3D · ${engine === 'trellis' ? 'TRELLIS.2' : 'TripoSR'}`}
        </button>}
      </form>}
      {activeModelPreview && selectedItem && selectedModelFile && activeToolsTab === 'geometry' && !paintPlanGeometryPreview && <Studio3DComponentEditor
        assetId={selectedModelFile.modelFile.assetId}
        nodes={sceneGeometryNodes}
        components={componentDrafts}
        savedComponents={selectedItem.modelComponents?.[selectedModelFile.modelFile.assetId] ?? []}
        onChange={setComponentDrafts}
        onSave={saveComponentDefinitions}
        saving={savingComponents}
        error={componentEditorError}
      />}
      {activeModelPreview && selectedItem?.type === 'vehicle' && selectedModelFile && activeToolsTab === 'geometry' && !paintPlanGeometryPreview && <Studio3DMechanicalPreparationPanel
        key={selectedModelFile.modelFile.assetId}
        assetId={selectedModelFile.modelFile.assetId}
        components={componentDrafts}
        nodes={sceneGeometryNodes}
        savedPreparation={selectedItem.modelMechanicalPreparations?.[selectedModelFile.modelFile.assetId]
          ?? (embeddedRoundTripMetadata?.assetId === selectedModelFile.modelFile.assetId
            ? embeddedRoundTripMetadata.metadata.mechanicalPreparation ?? undefined : undefined)}
        onSave={saveMechanicalPreparation}
        onAnalysisChange={receiveMechanicalAnalysis}
        saving={savingMechanicalPreparation}
        error={mechanicalPreparationError}
      />}
      {activeModelPreview && selectedItem && selectedModelFile && componentDrafts.length > 0
        && activeToolsTab === 'geometry' && !paintPlanGeometryPreview && <Studio3DModelRoundTripPanel
          filename={activeModelPreview.asset.filename}
          mime={activeModelPreview.asset.mime}
          componentCount={componentDrafts.length}
          requiresP1Validation={selectedItem.type === 'vehicle'}
          p1Saved={Boolean(selectedItem.modelMechanicalPreparations?.[selectedModelFile.modelFile.assetId]
            ?? (embeddedRoundTripMetadata?.assetId === selectedModelFile.modelFile.assetId
              ? embeddedRoundTripMetadata.metadata.mechanicalPreparation : undefined))}
          p1Compatible={mechanicalAnalysis?.status === 'compatible'}
          busy={roundTripBusy}
          result={roundTripResult}
          error={roundTripError}
          onExport={() => void runStudio3DGlbRoundTrip()}
        />}
      </section>}
      </div>

      <section className="model3d-workspace__preview" aria-label="Prévia e arquivos do item 3D">
        <header><strong><Box size={15} /> <span>{paintPlanGeometryPreview ? '5B.2.2A · V3 isolada' : selectedItem?.name ?? 'Pré-visualização 3D'}{paintPlanGeometryPreview
          ? <small>Carro Axel Ryder · V3 · SHA-256 {paintPlanGeometryPreview.targetV3Sha256}</small>
          : selectedModelFile && <small>Versão {selectedModelVersionNumber} · {activeModelPreview?.asset.filename ?? selectedModelFile.asset?.filename ?? 'GLB indisponível'}</small>}</span></strong><span role="status">{paintPlanGeometryPreview ? 'PRÉVIA READ-ONLY · CONFIRMAÇÃO PENDENTE' : selectedItem ? statusLabels[selectedItem.status] : 'Sem item selecionado'}</span></header>
        <div className="model3d-workspace__viewport" role="region" aria-label="Visualizador 3D do item selecionado">
          <div className="model3d-workspace__grid" />
          {displayedModel3D
              ? <Model3DViewer ref={model3DViewerRef} key={paintPlanGeometryPreview ? `paint-plan-v3:${paintPlanGeometryPreview.targetV3Sha256}` : `${selectedItem?.id ?? 'sem-item'}:${displayedModel3D.assetId ?? displayedModel3D.filename}`} model={displayedModel3D} componentDefinitions={paintPlanGeometryPreview ? [] : componentDrafts} onSceneNodes={paintPlanGeometryPreview ? undefined : setSceneGeometryNodes} onComponentBindingError={paintPlanGeometryPreview ? undefined : receiveComponentBindingError} onEmbeddedRoundTripMetadata={paintPlanGeometryPreview ? undefined : receiveEmbeddedRoundTripMetadata} materialPreview={paintPlanGeometryPreview ? null : materialPreview} faceEvidenceOverlay={paintPlanGeometryPreview?.binding ?? null} faceEvidenceVisibility={paintPlanGeometryPreview ? paintPlanFaceEvidenceVisibility : undefined} faceTopologyEvidence={paintPlanGeometryPreview?.topologyEvidence ?? null} faceTopologyProposalVisible={showPaintPlanTopologyProposal} faceTopologyUncertainVisible={showPaintPlanTopologyProposal && showPaintPlanTopologyUncertain} onFaceTopologyProposal={receivePaintTopologyProposal} onFaceTopologyError={receivePaintTopologyError} faceSelectionEnabled={!paintPlanGeometryPreview && activeToolsTab === 'materials'} onFaceSelectionState={receiveRegionSelectionState} onInspection={paintPlanGeometryPreview ? ignorePaintPlanPreviewInspection : receiveModelInspection} onError={paintPlanGeometryPreview ? receivePaintPlanPreviewError : receiveModelViewerError} onFaceEvidenceError={paintPlanGeometryPreview ? receivePaintPlanPreviewError : undefined} />
             : modelLoadError
               ? <div className="model3d-workspace__placeholder"><Box size={54} strokeWidth={1.2} /><strong>GLB indisponível</strong><small>{modelLoadError}</small></div>
               : !selectedModelFile && referencePreview
               ? <div className="model3d-workspace__reference-preview"><img src={referencePreview.dataUrl} alt={`Referência ${referencePreview.filename}`} /><small>Referência: {referencePreview.filename}</small></div>
               : <div className="model3d-workspace__placeholder"><Box size={54} strokeWidth={1.2} /><strong>{modelLoadError ? 'Modelo indisponível' : selectedModels.length > 0 ? 'Arquivo GLB/GLTF selecionado' : selectedItem ? 'Aguardando arquivo 3D' : 'Nenhum item selecionado'}</strong><small>{modelLoadError ?? (selectedModels.length > 0 ? 'Selecione uma versão em Arquivos do modelo para abrir no visualizador.' : 'Selecione uma imagem de referência e gere um modelo 3D local.')}</small></div>}
          {!displayedModel3D && <div className="model3d-workspace__viewport-tools"><button type="button" disabled aria-label="Tela cheia indisponível"><Maximize2 size={13} /></button><button type="button" disabled aria-label="Captura indisponível"><Camera size={13} /></button></div>}
        </div>
        {paintPlanGeometryPreviewError && <p className="model3d-workspace__load-error" role="alert">{paintPlanGeometryPreviewError}</p>}
        {modelLoadError && <p className="model3d-workspace__load-error" role="alert">{modelLoadError}</p>}
      </section>
      <Studio3DLibraryPanel activeProjectDirectory={projectDirectory} nativeAvailable={nativeAvailable}
        selectedItemId={selectedItem?.id ?? null} selectedModelAssetId={selectedModelFile?.modelFile.assetId ?? null}
        onSelectItem={(itemId) => setSelectedItemId(itemId)}
        onSelectModel={(itemId, assetId) => {
          setSelectedItemId(itemId);
          setSelectedModelAssetId(assetId);
          setModelLoadError(null);
          setSelectedRefinementReviewId(null);
          setRefinementPreview(null);
          setRefinementSourcePreview(null);
        }} onNewModel={() => { setShowCreationForm(true); setActiveToolsTab('geometry'); }} />
      {activeToolsTab !== 'geometry' && <section className="model3d-workspace__tools-panel" id="studio3d-tools-panel" role="tabpanel" aria-labelledby={`studio3d-tab-${activeToolsTab}`}>
        {activeToolsTab === 'materials' && paintPlanGeometryPreview && <div className="model3d-workspace__future-tool"><strong>Prévia semântica somente leitura</strong><p>A vinculação 5B.2.2A apenas destaca candidatos, regiões protegidas e UNKNOWN. Aplicação de materiais, pintura, bake e exportação não estão disponíveis nesta prévia.</p></div>}
        {activeToolsTab === 'materials' && !paintPlanGeometryPreview && (activeModelPreview
          ? <Studio3DMaterialLibrary onApply={setMaterialPreview} regionSelection={regionSelectionState}
            onApplyToSelection={(material) => {
              if (regionSelectionState.selectedFaceCount === 0) return 0;
              setMaterialPreview(null);
              return model3DViewerRef.current?.applyMaterialToSelectedFaces(material) ?? 0;
            }}
            onUndoRegionMaterial={() => model3DViewerRef.current?.undoRegionMaterial() ?? false}
            onRestoreRegionMaterials={() => model3DViewerRef.current?.restoreRegionMaterials() ?? 0} />
          : <p className="studio3d-workspace__tab-empty" role="status">Selecione uma versão GLB/GTLF disponível do item para abrir e aplicar materiais PBR.</p>)}
        {activeToolsTab === 'painting' && <div className="studio3d-workspace__future-tool"><strong>Pintura · etapa futura</strong><p>Pincéis, máscaras por região, adesivos e texturas de imagem ainda não estão disponíveis.</p></div>}
        {activeToolsTab === 'refinement' && nativeAvailable && <Studio3DTrellisSetup nativeAvailable={nativeAvailable} onStatus={(status) => setTrellisAvailability(status.status)} />}
        {(activeToolsTab === 'refinement' || activeToolsTab === 'history') && <div className="model3d-workspace__context">
          {selectedItem && activeToolsTab === 'history' && <div className="model3d-workspace__model-files" role="group" aria-label="Versões de modelo 3D">
              {selectedModels.map(({ modelFile, asset }, index) => <button type="button" key={modelFile.assetId}
                className={selectedModelFile?.modelFile.assetId === modelFile.assetId ? 'model3d-workspace__model-file model3d-workspace__model-file--active' : 'model3d-workspace__model-file'}
                disabled={!asset?.fileAvailable}
                aria-pressed={selectedModelFile?.modelFile.assetId === modelFile.assetId}
                onClick={() => {
                  setSelectedModelAssetId(modelFile.assetId);
                  setModelLoadError(null);
                  setSelectedRefinementReviewId(null);
                  setRefinementPreview(null);
                  setRefinementSourcePreview(null);
                }}>
                <span>Versão {index + 1} · {asset?.filename ?? 'Arquivo pessoal indisponível'}</span>
                <small>{asset?.mime ?? 'GLB/GLTF'} · {modelFile.source === 'refined' ? 'refinada · aprovação visual' : modelFile.source === 'generated' ? 'gerado' : 'importado'} · revisão: {qualityStatusLabels[selectedItem.modelReviews?.[modelFile.assetId]?.qualityStatus ?? 'draft']}{modelFile.geometryRefinement ? ` · origem ${modelFile.geometryRefinement.sourceOperationId} · pai SHA-256 ${modelFile.geometryRefinement.parentGlbSha256.slice(0, 12)}…` : ''}{modelFile.primaryReferenceAssetId ? ` · entrada ${modelFile.primaryReferenceSource === 'prepared' ? 'preparada' : 'original'}: ${assetsById.get(modelFile.primaryReferenceAssetId)?.filename ?? modelFile.primaryReferenceAssetId.slice(0, 12)}` : ''} · SHA-256 {modelFile.assetId.slice(0, 12)}…</small>
                {modelFile.geometryRefinement?.topologyWarnings.map((warning) => <small className="model3d-workspace__model-note" key={warning}>{warning}</small>)}
                {selectedItem.modelReviews?.[modelFile.assetId]?.observations && <small className="model3d-workspace__model-note">Obs.: {selectedItem.modelReviews[modelFile.assetId]?.observations}</small>}
              </button>)}
              {selectedModels.length === 0 && <small>Nenhuma versão vinculada a este item.</small>}
            </div>}
          {selectedItem && activeToolsTab === 'refinement' && <div className="model3d-workspace__item-summary">
            <strong>{selectedItem.name}</strong><small>{selectedModels.length} versão(ões) vinculada(s) · refinamentos e decisões existentes abaixo</small>
          </div>}
          {selectedItem && selectedReferences.length > 0 && activeToolsTab === 'history' && <div className="model3d-workspace__reference-list" role="list" aria-label="Vistas de referência organizadas">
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
          {selectedItem && activeToolsTab === 'history' && selectedReferenceConcerns.length > 0 && <div className="model3d-workspace__reference-warnings" role="status">
              {selectedReferenceConcerns.map((concern) => <small key={concern}>Autoavaliação: {referenceConcernOptions.find((option) => option.value === concern)?.label ?? concern}.</small>)}
            </div>}
          {selectedItem && activeToolsTab === 'refinement' && <section className="model3d-workspace__review" aria-label="Refinamento geométrico TRELLIS">
              <strong>Refinar geometria TRELLIS.2</strong>
              {itemRefinementSources.length > 0 ? <label className="model3d-workspace__compact-field"><span>Geração de origem (PLY/GLB preservados)</span><select aria-label="Geração TRELLIS para refinamento" value={selectedRefinementSourceId ?? ''} disabled={refiningGeometry} onChange={(event) => setSelectedRefinementSourceId(event.currentTarget.value)}>
                {itemRefinementSources.map((source) => <option key={source.sourceOperationId} value={source.sourceOperationId}>{source.referenceFilename} · {source.sourceTriangles.toLocaleString('pt-BR')} triângulos · {new Date(source.completedAt * 1_000).toLocaleString('pt-BR')}</option>)}
              </select></label> : <small role="status">Nenhuma geração TRELLIS com PLY e GLB preservados está elegível para refinamento.</small>}
              <small>Executa post-replay CPU e exportação Blender sobre cópias isoladas. Sem inferência, bake, textura ou cadastro automático em Assets.</small>
              <button type="button" className="secondary-button" disabled={refiningGeometry || generating || !nativeAvailable || !selectedRefinementSourceId} onClick={() => void refineTrellisGeometry()}>
                {refiningGeometry ? <LoaderCircle size={12} className="spin" /> : <WandSparkles size={12} />}{refiningGeometry ? 'Refinando geometria…' : 'Refinar geometria'}
              </button>
              {refiningGeometry && <>
                <small role="status" aria-live="polite">{refinementProgress?.message ?? 'Preparando refinamento local…'} · etapa {refinementProgress?.stage ?? 'queued'} · logs: {refinementProgress?.logsDirectory ?? 'aguardando início'}</small>
                {refinementProgress?.completed !== null && refinementProgress?.total ? <progress max={refinementProgress.total} value={refinementProgress.completed} aria-label="Progresso do refinamento geométrico" /> : <progress aria-label="Refinamento geométrico em andamento" />}
                <button type="button" className="secondary-button" onClick={() => void cancelGeometryRefinement()}>Cancelar refinamento</button>
              </>}
              {refinementMessage && <small role="status">{refinementMessage}</small>}
              {refinementPreview && <>
                <small><strong>{refinementPreview.resultLabel}</strong> · {refinementPreview.metrics.vertices.toLocaleString('pt-BR')} vértices · {refinementPreview.metrics.triangles.toLocaleString('pt-BR')} triângulos · {Math.ceil(refinementPreview.size / 1024)} KiB</small>
                <small>IoU silhueta: frente {refinementPreview.metrics.silhouetteIou.front.intersectionOverUnion.toFixed(3)} · lateral {refinementPreview.metrics.silhouetteIou.side.intersectionOverUnion.toFixed(3)} · topo {refinementPreview.metrics.silhouetteIou.top.intersectionOverUnion.toFixed(3)} · perspectiva {refinementPreview.metrics.silhouetteIou.perspective.intersectionOverUnion.toFixed(3)}.</small>
                {refinementPreview.warnings.map((warning) => <small key={warning}>{warning}</small>)}
                <small>Prévia temporária em staging; nenhum Asset ou arquivo original foi alterado.</small>
              </>}
            </section>}
          {selectedItem && activeToolsTab === 'refinement' && <section className="model3d-workspace__review" aria-label="Revisão e aprovação da geometria refinada">
              <strong>4E.2B · Revisão da geometria</strong>
              {itemRefinementReviews.length > 0 ? <label className="model3d-workspace__compact-field"><span>Resultado refinado para revisar</span><select aria-label="Resultado refinado para revisão" value={selectedRefinementReview?.operationId ?? ''} onChange={(event) => { setSelectedRefinementReviewId(event.currentTarget.value); setGeometryReviewNotes(''); setShowRegistrationConfirmation(false); }}>
                {itemRefinementReviews.map((review) => <option value={review.operationId} key={review.operationId}>{review.referenceFilename} · {review.metrics.triangles.toLocaleString('pt-BR')} triângulos · {review.review.history.at(-1)?.decision ?? 'aguardando revisão'}</option>)}
              </select></label> : <small role="status">Nenhum refinamento concluído está disponível para revisão neste perfil.</small>}
              {selectedRefinementReview && refinementPreview && <>
                <small><strong>{selectedRefinementReview.referenceFilename}</strong> · resultado {selectedRefinementReview.operationId} · origem {selectedRefinementReview.sourceOperationId}</small>
                <small>{refinementPreview.metrics.vertices.toLocaleString('pt-BR')} vértices · {refinementPreview.metrics.triangles.toLocaleString('pt-BR')} triângulos · {Math.ceil(refinementPreview.size / 1024).toLocaleString('pt-BR')} KiB · SHA-256 {refinementPreview.sha256}</small>
                <small>Geometria anterior: {selectedRefinementReview.metrics.sourceVertices.toLocaleString('pt-BR')} vértices · {selectedRefinementReview.metrics.sourceTriangles.toLocaleString('pt-BR')} triângulos · SHA-256 {selectedRefinementReview.sourceGlbSha256}</small>
                <small>IoU de silhueta — frente {refinementPreview.metrics.silhouetteIou.front.intersectionOverUnion.toFixed(3)} · lateral {refinementPreview.metrics.silhouetteIou.side.intersectionOverUnion.toFixed(3)} · topo {refinementPreview.metrics.silhouetteIou.top.intersectionOverUnion.toFixed(3)} · perspectiva {refinementPreview.metrics.silhouetteIou.perspective.intersectionOverUnion.toFixed(3)}. Diferença OBJ→GLB: {refinementPreview.metrics.blenderExportTriangleDifference} triângulos.</small>
                <small>Topologia ({refinementPreview.metrics.topologyAnalysis === 'complete' ? 'análise completa' : 'análise limitada'}): {refinementPreview.metrics.connectedParts ?? '—'} partes conectadas · {refinementPreview.metrics.boundaryEdges ?? '—'} arestas abertas · {refinementPreview.metrics.nonManifoldEdges ?? '—'} arestas não-manifold · {refinementPreview.metrics.degenerateTriangles ?? '—'} triângulos degenerados.</small>
                {refinementPreview.warnings.length > 0 && <div className="model3d-workspace__reference-warnings" role="alert">{refinementPreview.warnings.map((warning) => <small key={warning}>{warning}</small>)}</div>}
                <small>Decisão: {latestGeometryDecision === 'approved_visual_for_texturing' ? 'Aprovada visualmente para futura texturização' : latestGeometryDecision === 'adjustments_requested' ? 'Ajustes solicitados' : latestGeometryDecision === 'rejected' ? 'Reprovada' : 'Aguardando revisão'}.</small>
                <div className="model3d-workspace__comparison-viewers" role="group" aria-label="Comparação da geometria anterior com a refinada">
                  <figure><figcaption>GEOMETRIA ANTERIOR · {selectedRefinementReview.metrics.sourceTriangles.toLocaleString('pt-BR')} triângulos</figcaption><div className="model3d-workspace__comparison-viewport">
                    {refinementSourcePreview ? <Model3DViewer key={`review-source:${refinementSourcePreview.operationId}`} model={{ filename: refinementSourcePreview.filename, mime: refinementSourcePreview.mime, dataUrl: refinementSourcePreview.dataUrl }} onInspection={trackComparisonInspection} onError={ignoreComparisonViewerError} /> : <small role="status">Carregando a geometria original preservada…</small>}
                  </div></figure>
                  <figure><figcaption>REFINADA · {refinementPreview.metrics.triangles.toLocaleString('pt-BR')} triângulos</figcaption><div className="model3d-workspace__comparison-viewport">
                    <Model3DViewer key={`review-refined:${refinementPreview.operationId}`} model={{ filename: refinementPreview.filename, mime: refinementPreview.mime, dataUrl: refinementPreview.dataUrl }} onInspection={trackComparisonInspection} onError={ignoreComparisonViewerError} />
                  </div></figure>
                </div>
                <label className="model3d-workspace__compact-field"><span>Observações da revisão (até 2.000 caracteres)</span><textarea aria-label="Observações da revisão geométrica" maxLength={2_000} value={geometryReviewNotes} onChange={(event) => setGeometryReviewNotes(event.currentTarget.value)} placeholder="Descreva ajustes de forma/silhueta ou o motivo da decisão…" /></label>
                <div className="model3d-workspace__reference-order" role="group" aria-label="Decisão de revisão geométrica">
                  <button type="button" className="secondary-button" disabled={savingGeometryReview || refiningGeometry} onClick={() => void saveGeometryDecision('approved_visual_for_texturing')}>Aprovar visualmente</button>
                  <button type="button" className="secondary-button" disabled={savingGeometryReview || refiningGeometry || !geometryReviewNotes.trim()} onClick={() => void saveGeometryDecision('adjustments_requested')}>Solicitar ajustes</button>
                  <button type="button" className="secondary-button" disabled={savingGeometryReview || refiningGeometry} onClick={() => void saveGeometryDecision('rejected')}>Reprovar</button>
                </div>
                {savingGeometryReview && <small role="status">Salvando decisão e histórico…</small>}
                {selectedRefinementReview.review.history.length > 0 && <div role="region" aria-label="Histórico de decisões de revisão geométrica">
                  <strong>Histórico da geometria</strong>
                  <ol>{selectedRefinementReview.review.history.map((entry, index) => <li key={`${entry.reviewedAt}:${index}`}>
                    <small>{new Date(entry.reviewedAt).toLocaleString('pt-BR')} · {entry.decision === 'approved_visual_for_texturing' ? 'Aprovação visual para futura texturização' : entry.decision === 'adjustments_requested' ? 'Ajustes solicitados' : 'Reprovada'} · SHA-256 {entry.geometrySha256.slice(0, 12)}…</small>
                    {entry.notes && <small>{entry.notes}</small>}
                  </li>)}</ol>
                </div>}
                {selectedRefinementReview.review.approvedSnapshotSha256 && <small>Snapshot imutável aprovado: {selectedRefinementReview.review.approvedSnapshotSha256}. Aprovação visual apenas; não declara prontidão para rigging, animação ou jogo.</small>}
                {selectedRefinementReview.review.registeredAssetId
                  ? <small role="status">Cadastrada em {selectedRefinementReview.review.registeredAt ? new Date(selectedRefinementReview.review.registeredAt).toLocaleString('pt-BR') : 'data não disponível'} no item {selectedRefinementReview.review.registeredItemId} · Asset {selectedRefinementReview.review.registeredAssetId}. Alertas topológicos permanecem associados.</small>
                  : latestGeometryDecision === 'approved_visual_for_texturing' && <>
                    {!showRegistrationConfirmation
                      ? <button type="button" className="secondary-button" disabled={!nativeAvailable || registeringGeometry} onClick={() => setShowRegistrationConfirmation(true)}>Preparar cadastro definitivo na biblioteca…</button>
                      : <section className="model3d-workspace__registration-confirmation" aria-label="Confirmação explícita do cadastro na biblioteca">
                        <strong>Confirme o cadastro definitivo</strong>
                        <small>O snapshot aprovado será importado nos Assets pessoais e vinculado a “{selectedItem.name}”. Nenhum arquivo será exportado para projeto ou worktree. Aprovação visual não equivale a prontidão para rigging, animação ou jogo.</small>
                        <small>SHA-256 a cadastrar: {selectedRefinementReview.review.approvedSnapshotSha256}</small>
                        <button type="button" className="secondary-button" disabled={registeringGeometry} onClick={() => void registerApprovedGeometry()}>{registeringGeometry ? 'Cadastrando snapshot…' : 'Confirmar cadastro definitivo'}</button>
                        <button type="button" className="secondary-button" disabled={registeringGeometry} onClick={() => setShowRegistrationConfirmation(false)}>Cancelar cadastro</button>
                      </section>}
                  </>}
                {refinementMessage && <small role="status">{refinementMessage}</small>}
              </>}
            </section>}
          {activeToolsTab === 'history' && comparisonModels.length > 0 && <section className="model3d-workspace__version-comparison" aria-label="Comparação visual entre versões registradas">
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
          {activeToolsTab === 'history' && (modelInspection ? <div className="model3d-workspace__inspection" role="region" aria-label="Inspeção da malha">
              <strong>Inspeção do arquivo selecionado</strong>
              <small>{modelInspection.vertices.toLocaleString('pt-BR')} vértices · {modelInspection.triangles.toLocaleString('pt-BR')} triângulos · {modelInspection.meshCount} malha(s) · {modelInspection.materialCount} material(is)</small>
              <small>{modelInspection.meshesWithUv} malha(s) com UV · {modelInspection.meshesWithoutUv} sem UV · {modelInspection.bones} osso(s) · {modelInspection.animations} animação(ões)</small>
              <small>{modelInspection.meshesWithNormals} malha(s) com normais · {modelInspection.meshesWithVertexColors} com cores por vértice · {modelInspection.textureCount} referência(s) de textura</small>
              <small>{modelInspection.topologyAnalysis === 'complete'
                ? `${modelInspection.connectedParts} parte(s) conectada(s) por índices · ${modelInspection.boundaryEdges} arestas abertas · ${modelInspection.nonManifoldEdges} arestas compartilhadas por mais de 2 faces · ${modelInspection.degenerateTriangles} triângulos com índices repetidos`
                : 'Análise topológica limitada a malhas de até 250.000 faces; conectividade/arestas não calculadas neste arquivo.'}</small>
              <small>{modelInspection.skinnedMeshes > 0 && modelInspection.bones > 0 ? 'Tem estrutura de skinning; a prontidão para rigging ainda exige revisão manual.' : 'Sem esqueleto/skin detectado; não está pronto para animação.'} Topologia não validada para deformação.</small>
              <small>Dimensões locais: {modelInspection.bounds.map((axis) => axis.toFixed(3)).join(' × ')}</small>
            </div> : selectedModels.length > 0 && <small>{modelLoadError ?? 'Selecione uma versão GLB/GLTF acima para visualizar e inspecionar a malha.'}</small>)}
          {activeToolsTab === 'history' && selectedModelFile && modelInspection && <form className="model3d-workspace__review" aria-label="Revisão manual do modelo" onSubmit={(event) => { event.preventDefault(); saveModelReview(); }}>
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
        </div>}
        </section>}
    </div>
  </section>;
}
