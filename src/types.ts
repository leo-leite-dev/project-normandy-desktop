import type { OpenCodePendingForm } from './services/opencode-forms';

export type ConnectionState = 'checking' | 'connected' | 'disconnected' | 'error' | 'web_preview';

export interface OpenCodeHealth {
  healthy: boolean;
  version: string;
  endpoint: string;
  otherInstanceDetected: boolean;
  formsSupported: boolean;
}

export interface StructuredPlanningSettings {
  enabled: boolean;
  activeServerEnabled: boolean | null;
  restartRequired: boolean;
}

export interface OpenCodeSession {
  id: string;
  title: string;
  outcome?: 'succeeded' | 'failed' | 'interrupted';
  /** Official /session/active snapshot. Omitted means the status could not be confirmed. */
  active?: boolean;
  /** Most recent timestamp-ordered SSE state observed by the Desktop. */
  executionStatus?: SessionExecutionStatus;
  executionObservedAt?: number;
  executionEventTimestamp?: number;
  contextKey?: string;
}

export type OpenCodeSessionDisplayState = 'queued' | 'preparing' | 'checking_session' | 'running' | 'waiting_model' | 'running_tool' | 'testing' | 'awaiting_authorization' | 'awaiting_input' | 'processing' | 'cancelling' | 'reconnecting' | 'completed' | 'failed' | 'interrupted' | 'cancelled' | 'idle' | 'unknown';

export type InstructionContextState = 'confirmed' | 'unconfirmed' | 'error' | 'none';

export interface InstructionAgentEvidence {
  sessionId: string;
  agentId: string | null;
  agentMessageId: string | null;
  agentRequestId: string | null;
  lastRequestAt: number | null;
}

export interface InstructionFileEvidence {
  path: string;
  origin: string;
  appliesToSessionDirectory: boolean;
  sizeBytes: number;
  modifiedAt: number | null;
  changedAfterLastRequest: boolean;
}

export interface InstructionContextStatus {
  /** Renderer-local context guard; never supplied as evidence by OpenCode. */
  contextKey?: string;
  state: InstructionContextState;
  personal: boolean;
  selectedDirectory: string;
  workingDirectory: string | null;
  sessionId: string | null;
  agentId: string | null;
  agentSource: string | null;
  agentMessageId: string | null;
  agentRequestId: string | null;
  lastRequestAt: number | null;
  checkedAt: number;
  files: InstructionFileEvidence[];
  confirmationSource: string;
  problems: string[];
}

export interface ChatMessage {
  id: string;
  sessionId?: string;
  role: 'user' | 'assistant';
  text: string;
  time: string;
  timestamp?: number;
  requestId?: string;
  streaming?: boolean;
  final?: boolean;
  attachments?: ChatAttachment[];
  workMode?: ChatWorkMode;
  deliveryState?: 'pending' | 'accepted' | 'completed' | 'failed';
}

export type ChatWorkMode = 'general' | 'visual_analysis' | 'visual';

export type ChatAttachmentRole = 'current' | 'target' | 'reference' | null;
export type ChatAttachmentUsage = 'exact_asset' | 'visual_reference';
export type ChatVisualAssetIntent = 'visual_reference' | 'use_in_project';
export interface ChatAttachment {
  id: string;
  filename: string;
  mime: string;
  size: number;
  dataUrl: string;
  role: ChatAttachmentRole;
  assetId?: string;
  assetProfileId?: 'project' | 'personal';
  assetProjectId?: string;
  assetScope?: string;
  usage?: ChatAttachmentUsage;
  visualAssetIntent?: ChatVisualAssetIntent;
  referenceLabel?: string;
}

export interface ProjectAsset {
  assetId: string;
  profileId: 'project' | 'personal';
  projectId: string;
  filename: string;
  mime: string;
  size: number;
  sha256: string;
  addedAt: number;
  available: boolean;
  fileAvailable: boolean;
  referenceCount: number;
  exports: ProjectAssetExport[];
}

export type Studio3DItemType = 'character' | 'creature' | 'vehicle' | 'object' | 'environment' | 'other';
export type Studio3DPurpose = 'static' | 'rigging' | 'animation' | 'concept';
export type Studio3DPipelineStatus = 'awaiting_reference' | 'ready_to_generate' | 'generating' | 'generated' | 'failed' | 'needs_review';
export type Studio3DReferenceView =
  | 'front' | 'rear' | 'left_side' | 'right_side' | 'top' | 'bottom'
  | 'front_left_diagonal' | 'front_right_diagonal' | 'rear_left_diagonal' | 'rear_right_diagonal'
  | 'free_perspective' | 'component_detail'
  | 'side' | 'three_quarter' | 'other';
export type Studio3DReferencePurpose = 'geometry' | 'appearance' | 'geometry_and_appearance' | 'detail';
export type Studio3DReferenceValidationState = 'unvalidated' | 'valid' | 'invalid' | 'duplicate' | 'incomplete';
export type Studio3DBackendId = 'modelado_triposr' | 'trellis_cpp';
export type Studio3DBackendMode = 'new_model' | 'geometry_only' | 'full';
export type Studio3DMultiviewOperationState = 'prepared' | 'submitted' | 'completed' | 'failed';

export interface Studio3DCameraMetadata {
  projection?: 'orthographic' | 'perspective';
  focalLengthMm?: number;
  sensorWidthMm?: number;
  orthographicScale?: number;
  principalPoint?: [number, number];
  cameraPosition?: [number, number, number];
  cameraOrientationQuaternion?: [number, number, number, number];
  calibrationConfidence?: number;
}

export interface Studio3DReferenceMetadata {
  perspective: Studio3DReferenceView;
  purpose: Studio3DReferencePurpose;
  priority: number;
  selectedForProcessing: boolean;
  validationState: Studio3DReferenceValidationState;
  camera?: Studio3DCameraMetadata;
}

export interface Studio3DBackendCapabilities {
  backend: Studio3DBackendId;
  mode: Studio3DBackendMode;
  inputMode: 'single_image' | 'multi_image';
  supportsMultipleImages: boolean;
  maximumInputImages: number;
  supportsCameraMetadata: boolean;
  preservesExistingGeometry: boolean;
  separatesComponents: boolean;
  supportsPbrTextureOutput: boolean;
  gpuBackend: string;
  gpuTarget: string;
  evidence: 'code_contract' | 'runtime_verified' | 'inference_verified';
  note: string;
}

export interface Studio3DMultiviewInputReference {
  assetId: string;
  perspective: Studio3DReferenceView;
  purpose: Studio3DReferencePurpose;
  priority: number;
  selectedForProcessing: true;
  camera?: Studio3DCameraMetadata;
}

export interface Studio3DMultiviewInputRequest {
  schemaVersion: 'normandy.studio3d.multiview-input.v1';
  operationId: string;
  projectId: string;
  studio3DItemId: string;
  projectAssociation: string | null;
  primaryReferenceAssetId: string;
  generationInputAssetId: string;
  references: Studio3DMultiviewInputReference[];
  backend: Studio3DBackendId;
  mode: Studio3DBackendMode;
  outputPreferences: Studio3DOutputPreferences;
}

export interface Studio3DOutputPreferences {
  format: 'glb';
  includeTextures: boolean;
  includePbr: boolean;
  preserveGeometry: boolean;
}

export interface Studio3DMultiviewPreflightResult {
  operationId: string;
  receivedReferenceAssetIds: string[];
  acceptedReferenceAssetIds: string[];
  engineInputReferenceAssetIds: string[];
  capabilities: Studio3DBackendCapabilities;
}

export interface Studio3DMultiviewReferenceTrace {
  assetId: string;
  perspective: Studio3DReferenceView;
  purpose: Studio3DReferencePurpose;
  priority: number;
  camera?: Studio3DCameraMetadata;
  selectedForProcessing: boolean;
  forwardedToOrchestrator: boolean;
  receivedByNativeBackend: boolean;
  passedToGenerationEngine: boolean;
  consumedByEngine: boolean | null;
  ignoredReason: string | null;
}

export interface Studio3DMultiviewTrace {
  operationId: string;
  createdAt: number;
  state: Studio3DMultiviewOperationState;
  projectId: string;
  projectAssociation: string | null;
  primaryReferenceAssetId: string;
  generationInputAssetId: string;
  backend: Studio3DBackendId;
  mode: Studio3DBackendMode;
  outputPreferences: Studio3DOutputPreferences;
  capabilities: Studio3DBackendCapabilities;
  expectedEngineInputReferenceAssetIds: string[];
  references: Studio3DMultiviewReferenceTrace[];
  errors: string[];
}

export type Studio3DComponentType =
  | 'body' | 'wheel' | 'steering' | 'suspension' | 'aerodynamic' | 'exhaust' | 'mechanical'
  | 'anatomical' | 'creature_part' | 'robotic' | 'structural' | 'object_part' | 'joint' | 'other';

export interface Studio3DRiggingMetadata {
  skeletonId: string | null;
  boneName: string | null;
  parentBoneId: string | null;
  jointType: 'fixed' | 'hinge' | 'ball' | 'slider' | 'custom';
  degreesOfFreedom: number;
  motionLimits: { minimum: number; maximum: number; unit: 'radians' | 'degrees' | 'meters' | 'custom' } | null;
  weightGroupNames: string[];
}

/** Editable component metadata bound to real GLTF nodes; it does not imply game physics or an executable rig. */
export interface Studio3DComponentDefinition {
  id: string;
  name: string;
  componentType: Studio3DComponentType;
  parentComponentId: string | null;
  /** Stable node-path IDs from the exact GLB asset, not Object3D UUIDs. */
  geometryNodeIds: string[];
  materialIds: string[];
  /** Component origin/position in the parent component's local coordinate frame. */
  coordinateSpace: 'parent_local';
  /** Baseline geometry anchor in the source GLB scene's local frame. */
  geometryOrigin: [number, number, number];
  geometryOriginSpace: 'model_local';
  position: [number, number, number];
  orientationQuaternion: [number, number, number, number];
  scale: [number, number, number];
  /** Rotation/scale pivot relative to the component origin. */
  pivotSpace: 'component_local';
  pivot: [number, number, number];
  motionType: 'fixed' | 'rotation' | 'translation' | 'custom';
  movementAxisSpace: 'component_local';
  movementAxis: [number, number, number] | null;
  rigging?: Studio3DRiggingMetadata;
}
export interface Studio3DGeometryNodeBinding {
  id: string;
  /** Asset SHA-256 from which this node inventory was parsed; null means unassociated preview. */
  assetId: string | null;
  name: string;
  parentNodeId: string | null;
  assignable: boolean;
  center: [number, number, number] | null;
  /** Conservative node-local bounds expressed in the source GLB scene coordinate frame. */
  bounds?: { min: [number, number, number]; max: [number, number, number] } | null;
  reason?: string;
}

/** Read-only mechanical contract imported from an external destination profile. Coordinates are GLB-local meters. */
export interface Studio3DMechanicalProfile {
  schemaVersion: 1;
  profileId: string;
  name: string;
  version: string;
  coordinateSystem: {
    frame: 'glb_model_local';
    units: 'm';
    upAxis: 'Y';
    forwardAxis: 'X' | '-X' | 'Z' | '-Z';
  };
  vehicleBounds: {
    min: [number, number, number];
    max: [number, number, number];
    tolerance: [number, number, number];
  };
  requiredClearance: number;
  wheelMounts: Array<{
    id: string;
    name: string;
    wheelCenter: [number, number, number];
    axleAxis: [number, number, number];
    /** Positive travel points toward suspension extension (droop). */
    suspensionAxis: [number, number, number];
    compressionTravel: number;
    extensionTravel: number;
    centerTolerance: number;
    pivotTolerance: number;
    axisToleranceDegrees: number;
  }>;
}

/** Saved association only; the imported external profile remains read-only and is reselected to rerun checks. */
export interface Studio3DMechanicalPreparation {
  profileId: string;
  profileName: string;
  profileVersion: string;
  profileSha256: string;
  wheelMountAssignments: Record<string, string>;
  savedAt: number;
}
export type Studio3DReferenceConcern = 'complex_background' | 'contains_text' | 'promotional_art' | 'highly_stylized' | 'partial_or_complex_object';
export type Studio3DModelQualityStatus =
  | 'failed' | 'draft' | 'improved' | 'promising' | 'approved_for_retopology' | 'rejected_for_animation'
  | 'low_fidelity' | 'needs_better_references' | 'visually_validated' | 'ready_for_future_rig';
export type Studio3DVisualReview = 'not_reviewed' | 'geometry_acceptable' | 'geometry_deformed' | 'insufficient_detail' | 'not_ready_for_rig';

export interface Studio3DModelReview {
  qualityStatus: Studio3DModelQualityStatus;
  visualReview: Studio3DVisualReview;
  reviewedAt: number;
  observations?: string;
}

export interface Studio3DModelFileLink {
  assetId: string;
  source: 'imported' | 'generated' | 'refined';
  /** The one image actually sent to the single-image Modelado inference, when known. */
  primaryReferenceAssetId?: string;
  primaryReferenceSource?: 'original' | 'prepared';
  primaryReferenceOriginalAssetId?: string;
  /** Chain of custody for an explicitly user-approved, geometry-only TRELLIS refinement. */
  geometryRefinement?: Studio3DGeometryRefinementLink;
}

export interface Studio3DGeometryRefinementLink {
  operationId: string;
  sourceOperationId: string;
  parentGlbSha256: string;
  refinedSha256: string;
  approvedAt: number;
  approvalKind: 'visual_for_future_texturing';
  topologyWarnings: string[];
}

export interface Studio3DPreparedReferenceLink {
  assetId: string;
  originalAssetId: string;
  preparedAt: number;
  sourceWidth: number;
  sourceHeight: number;
  backgroundRemoved: boolean;
  croppedAndCentered: boolean;
}

export interface Studio3DVisualHullSettings {
  holdoutAssetId: string | null;
  resolution: 32 | 48 | 64 | 96 | 128;
}

/** Studio index metadata; binary files stay in the existing private personal Assets store. */
export interface Studio3DLibraryItem {
  id: string;
  name: string;
  type: Studio3DItemType;
  purpose: Studio3DPurpose;
  status: Studio3DPipelineStatus;
  referenceAssetIds: string[];
  /** Optional for compatibility with existing library entries; when set it must be linked to this item. */
  primaryReferenceAssetId?: string;
  /** Optional so records from the earlier 3D library version remain valid. */
  referenceViews?: Record<string, Studio3DReferenceView>;
  referenceMetadata?: Record<string, Studio3DReferenceMetadata>;
  referenceConcerns?: Record<string, Studio3DReferenceConcern[]>;
  multiviewTraces?: Studio3DMultiviewTrace[];
  preparedReferences?: Studio3DPreparedReferenceLink[];
  /** Experimental Visual Hull controls belong to this item and survive app restarts. */
  visualHullSettings?: Studio3DVisualHullSettings;
  modelFiles: Studio3DModelFileLink[];
  /** Reviews belong to the exact GLB Asset ID rather than to an item or source image. */
  modelReviews?: Record<string, Studio3DModelReview>;
  /** Editable scene hierarchy belongs to the exact GLB Asset ID; GLB bytes remain unchanged. */
  modelComponents?: Record<string, Studio3DComponentDefinition[]>;
  /** External read-only mechanical profile linkage; never contains or changes physical tuning. */
  modelMechanicalPreparations?: Record<string, Studio3DMechanicalPreparation>;
  projectAssociation: string | null;
  createdAt: number;
  updatedAt: number;
  lastError?: string;
}

/** Reserved view state for future geometry inspection; the current library does not persist it. */
export interface Studio3DModelPreparationMetadata {
  meshCount: number | null;
  topologyStatus: 'not-inspected' | 'valid' | 'issues';
  animationPreparationStatus: 'not-prepared' | 'ready' | 'issues';
}

export interface ProjectAssetExport {
  worktreePath: string;
  baseDirectory: string;
  relativePath: string;
  sha256: string;
  exportedAt: number;
}

export interface ProjectAssetDeletionFile {
  path: string;
  action: 'remove-worktree-copy' | 'edit-css' | 'edit-source' | 'remove-library-original';
  sha256Before: string;
  sha256After: string | null;
  size: number;
  referenceCount: number;
}

export interface ProjectAssetDeletionReference {
  path: string;
  line: number;
  kind: string;
  text: string;
}

export interface ProjectAssetDeletionPlan {
  planToken: string;
  assetId: string;
  filename: string;
  sha256: string;
  worktreePath: string;
  historicalReferenceCount: number;
  files: ProjectAssetDeletionFile[];
  references: ProjectAssetDeletionReference[];
  blockers: string[];
  notes: string[];
  canExecute: boolean;
}

export interface ProjectAssetDeletionResult {
  assetId: string;
  sha256: string;
  removedFiles: string[];
  editedFiles: string[];
  worktreePath: string;
  recoveryCleanupPending: boolean;
}

export interface ProjectAssetFile {
  asset: ProjectAsset;
  dataUrl: string;
}

export interface ProjectAssetImportResult {
  asset: ProjectAsset;
  dataUrl: string | null;
}

export interface ProjectAssetExportResult {
  assetId: string;
  sha256: string;
  path: string;
  relativePath: string;
}

export interface ProjectVisualAssetSelection {
  attachmentId: string;
  assetId: string;
  sha256: string;
  path: string;
  relativePath: string;
}

export interface ProjectWorktreeImage {
  category: ProjectAssetCategoryId;
  path: string;
  relativePath: string;
  filename: string;
  mime: string;
  size: number;
  sha256: string;
}

export interface ProjectWorktreeAssetInventory {
  assets: ProjectWorktreeImage[];
  errors: string[];
}

export type ProjectAssetCategoryId = 'images' | 'audio' | 'video' | 'models' | 'documents' | 'data' | 'other';

export interface ProjectWorktreeImageFile {
  image: ProjectWorktreeImage;
  dataUrl: string;
}

export type ProjectFileEntryKind = 'directory' | 'file' | 'symlink';
export interface ProjectFileEntry {
  name: string;
  relativePath: string;
  kind: ProjectFileEntryKind;
  size: number;
}
export interface ProjectFileListing {
  relativeDirectory: string;
  entries: ProjectFileEntry[];
}

export interface ProjectPreviewImage {
  filename: string;
  relativePath: string;
  mime: 'image/png' | 'image/jpeg' | 'image/webp';
  size: number;
  modifiedAt: number;
}

export interface ProjectPreviewImagesListing {
  directory: string;
  exists: boolean;
  images: ProjectPreviewImage[];
  warnings: string[];
}

export interface ProjectWorktree {
  path: string;
  projectDirectory: string;
  projectDirectoryAvailable: boolean;
  versionControl?: 'git' | 'none';
  branch: string | null;
  head: string;
  current: boolean;
  detached: boolean;
  dirty: boolean;
  changedFiles: number;
  locked: boolean;
  prunable: boolean;
}

export interface ProjectWorktreeSnapshot {
  repositoryRoot: string;
  selectedDirectory: string;
  projectRelativePath: string;
  worktrees: ProjectWorktree[];
}

export type ProjectPackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';

export interface ProjectDevScript {
  name: string;
  packageManager: ProjectPackageManager;
  packageDirectory: string;
}

export interface ProjectDevScriptsSnapshot {
  packageDirectory: string | null;
  packageManager: ProjectPackageManager | null;
  scripts: ProjectDevScript[];
}

export interface ProjectLocalhostCandidate {
  url: string;
  port: number;
  httpStatus: number;
  verifiedForWorktree: boolean;
}

export interface ProjectDevServerInfo {
  state: 'stopped' | 'starting' | 'running' | 'failed' | 'connected' | 'unavailable' | 'unassociated' | 'ambiguous';
  url: string | null;
  worktreePath: string | null;
  scriptName: string | null;
  verifiedForWorktree: boolean;
  httpStatus: number | null;
  error: string | null;
  logs?: string | null;
}

export interface ProjectExecutableInfo {
  state: 'running' | 'stopped' | 'unavailable';
  executablePath: string | null;
  processId: number | null;
  exitCode: number | null;
  error: string | null;
}

export type ProjectRuntimeMode = 'web' | 'exe';
export interface ProjectRuntimePreference {
  mode: ProjectRuntimeMode;
  executablePath: string | null;
}

export interface FinishStageFile {
  path: string;
  status: string;
  includedByDefault: boolean;
  reason: string | null;
}

export interface FinishStagePullRequest {
  number: number;
  url: string;
  headBranch: string;
  baseBranch: string;
  headSha: string;
}

export interface FinishStagePlan {
  planId: string;
  branch: string;
  repository: string;
  pullRequest: FinishStagePullRequest | null;
  proposedMessage: string;
  files: FinishStageFile[];
  blockers: string[];
  authenticationAvailable: boolean;
}

export interface FinishStageProgress {
  runId: string;
  stage: string;
  state: string;
  detail: string;
  completed: number;
  total: number;
}

export interface MirrorPortrait {
  versionId: string;
  source: 'official' | 'snapshot';
  reference: string;
  filename: string;
  mime: string;
  mirrored: boolean;
  origin?: string;
  changedAt?: number;
  changeReason?: string;
  generatorProviderId?: string | null;
  generatorModelId?: string | null;
  generationSessionId?: string | null;
  generationMessageId?: string | null;
  comparisonSessionId?: string | null;
  comparisonMessageId?: string | null;
  restoredFromVersionId?: string | null;
}

export interface MirrorImageGenerator {
  providerId: string;
  modelId: string;
  providerName: string;
  modelName: string;
}

export interface QwenImageModelDiagnostic {
  returned: boolean;
  enabled: boolean | null;
  acceptsText: boolean | null;
  acceptsImage: boolean | null;
  outputsImage: boolean | null;
  costStatus: 'zero' | 'nonzero' | 'unknown';
  selectable: boolean;
  blockers: string[];
}

export interface MirrorImageGeneratorCatalog {
  generators: MirrorImageGenerator[];
  nvidiaConnected: boolean;
  nvidiaImageModelCount: number;
  qwen: QwenImageModelDiagnostic;
}

export interface MirrorAutonomyRun {
  runId: string;
  generator: MirrorImageGenerator;
}

export interface PersonalProviderCatalogState {
  connected: boolean;
  registryModelIds: string[];
  configuredModelIds: string[];
}

export interface MirrorObservation {
  id: string;
  portraitVersionId: string;
  snapshotReference: string;
  description: string;
  impression: string;
  aestheticPreferences: string;
  changesToTry: string;
  reflection: string;
  observedAt: number;
  sessionId: string;
  userMessageId: string;
  assistantMessageId: string;
  aestheticDecision?: 'maintain' | 'experiment' | 'undetermined';
  decisionReason?: string;
}

export interface MirrorMemory {
  schemaVersion: number;
  currentPortrait: MirrorPortrait;
  portraitHistory: MirrorPortrait[];
  autonomyEnabled: boolean;
  localAutonomyEnabled?: boolean;
  localAutonomyIntervalMinutes?: number;
  localAutonomyMaxAttempts?: number;
  autonomyLastAttemptAt?: number | null;
  autonomyGeneratorProviderId?: string | null;
  autonomyGeneratorModelId?: string | null;
  lastObservation: MirrorObservation | null;
  history: MirrorObservation[];
  localEvaluations?: LocalMirrorEvaluation[];
  aestheticPreferences?: MirrorAestheticPreference[];
  aestheticPreferenceEvolutions?: MirrorAestheticPreferenceEvolution[];
}

export interface MirrorPersonalReflection {
  text: string;
  recordedAt: number;
  sessionId: string;
  userMessageId: string;
  assistantMessageId: string;
}

export interface MirrorAestheticPreference {
  id: string;
  characteristic: string;
  preference: string;
  justification: string;
  origin: 'personal_reflection';
  maturity: 'provisional' | 'consolidated';
  recordedAt: number;
  sourceEvaluationId: string;
  sourceSessionId: string;
  sourceUserMessageId: string;
  sourceAssistantMessageId: string;
}

export type MirrorAestheticPreferenceEvolutionAction = 'strengthen' | 'revise' | 'replace' | 'abandon';

export interface MirrorAestheticPreferenceEvolution {
  id: string;
  previousPreferenceId: string;
  previousCharacteristic: string;
  previousPreference: string;
  action: MirrorAestheticPreferenceEvolutionAction;
  newEvaluation: string;
  newCharacteristic: string | null;
  newPreference: string | null;
  newPreferenceId: string | null;
  reason: string;
  evidence: string;
  maturity: 'provisional' | 'consolidated';
  origin: 'personal_reflection';
  recordedAt: number;
  sourceEvaluationId: string;
  sourceSessionId: string;
  sourceUserMessageId: string;
  sourceAssistantMessageId: string;
}

export interface LocalMirrorImageMeasurements {
  widthPixels: number;
  heightPixels: number;
  pixelCount: number;
  fileSizeBytes: number;
}

export interface LocalMirrorVisualQualityAssessment {
  sharpness: 'clear' | 'soft' | 'inconclusive';
  blur: 'not_observed' | 'possible' | 'pronounced' | 'inconclusive';
  lighting: 'balanced' | 'underexposed' | 'overexposed' | 'uneven' | 'inconclusive';
  artifacts: 'not_observed' | 'possible' | 'visible' | 'inconclusive';
  visualNote: string;
}

export type LocalMirrorPhysicalFeature = 'face' | 'eyes' | 'eyebrows' | 'nose' | 'lips' | 'hair' | 'bangs' | 'makeup';
export type LocalMirrorPhysicalFeatureCertainty = 'visible' | 'uncertain' | 'inconclusive' | 'not_visible';

export interface LocalMirrorPhysicalFeatureObservation {
  feature: LocalMirrorPhysicalFeature;
  certainty: LocalMirrorPhysicalFeatureCertainty;
  observation: string;
}

export interface LocalMirrorPhysicalAppearanceAssessment {
  features: LocalMirrorPhysicalFeatureObservation[];
  styleEvidence: string;
}

export interface LocalMirrorTechnicalQuality {
  imageMeasurements: LocalMirrorImageMeasurements;
  qwenAssessment: LocalMirrorVisualQualityAssessment;
}

export interface LocalMirrorAestheticExperiment {
  status: 'generated' | 'failed' | 'compared' | 'applied' | 'reverted';
  aestheticIntent: string;
  candidateVersionId: string | null;
  failureReason: string | null;
  recordedAt: number;
  comparisonEvaluationId?: string | null;
  decision?: 'prefer_candidate' | 'maintain_current' | null;
  justification?: string | null;
  appliedVersionId?: string | null;
  previousPortraitVersionId?: string | null;
  appliedAt?: number | null;
  revertedAt?: number | null;
  restoredPortraitVersionId?: string | null;
}

export type LocalMirrorComparisonQuality = 'candidate_better' | 'current_better' | 'similar' | 'inconclusive';

export interface LocalMirrorEvaluation {
  id: string;
  kind: 'analysis' | 'comparison';
  portraitVersionId: string;
  comparedPortraitVersionId: string | null;
  response: string;
  aestheticIntent?: string | null;
  syntheticValidationIntent?: string | null;
  visualEvidence?: string | null;
  technicalQuality?: LocalMirrorTechnicalQuality | null;
  physicalAppearance?: LocalMirrorPhysicalAppearanceAssessment | null;
  recommendation: 'maintain_current' | 'prefer_candidate' | 'experiment' | 'inconclusive' | 'undetermined';
  identityPreservation?: 'confirmed' | 'not_confirmed' | 'undetermined' | null;
  photorealisticStyle?: 'confirmed' | 'not_confirmed' | 'undetermined' | null;
  visualQuality?: LocalMirrorComparisonQuality | null;
  evaluatedAt: number;
  modelId: string;
  elapsedMs: number;
  vulkanDevice: string;
  gpuLayers: string | null;
  modelMemory: string | null;
  personalityContextUsed: boolean;
  aestheticPreferencesUsed: boolean;
  warnings: string[];
  personalReflection?: MirrorPersonalReflection | null;
  aestheticExperiment?: LocalMirrorAestheticExperiment | null;
}

export interface MirrorReadResult {
  memory: MirrorMemory;
  currentPortraitDataUrl: string;
}

export interface MirrorImagePreview {
  filename: string;
  mime: string;
  size: number;
  dataUrl: string;
}

export interface MirrorImageResult {
  filename: string;
  mime: string;
  dataUrl: string;
}

export interface MirrorGeneratedImage extends MirrorImageResult {
  providerId: string;
  modelId: string;
  sha256: string;
}

export interface LocalMirrorGeneratorStatus {
  configured: boolean;
  executablePath: string | null;
  message: string;
}

export interface LocalMirrorVisionStatus {
  configured: boolean;
  executablePath: string | null;
  message: string;
}

export interface LocalMirrorVisionProgress {
  operationId: string;
  stage: string;
  message: string;
}

export interface LocalMirrorVisionRunResult {
  evaluation: LocalMirrorEvaluation;
  mirror: MirrorReadResult;
}

export interface ProjectVisualAnalysisSource {
  filename: string;
  mime: string;
  size: number;
  sha256: string;
  role: ChatAttachmentRole;
}

export interface ProjectVisualAnalysisDelivery {
  userMessageId: string;
  assistantMessageId: string;
  agentResponseMentionsAnalysis: boolean;
  deliveredAt: number;
}

export interface ReferenceLayoutBounds {
  /** Normalized image coordinate in the inclusive range 0..1. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export type ReferenceComponentRole =
  | 'panel' | 'title' | 'text' | 'label' | 'value' | 'field' | 'portrait' | 'statistic'
  | 'reward' | 'description' | 'action_button' | 'icon' | 'decoration' | 'other';

export interface ReferenceLayoutRegion {
  regionId: string;
  /** Present in schema v2; describes visual function, never source-code identity. */
  componentRole?: ReferenceComponentRole;
  parentRegionId?: string | null;
  targetBounds: ReferenceLayoutBounds;
  correspondence: 'matched' | 'ambiguous' | 'unmatched';
  /** Visual description only; project identifiers require later project inspection. */
  existingComponentVisualDescription: string | null;
  currentBounds: ReferenceLayoutBounds | null;
  evidence: string;
  confidence: 'high' | 'medium' | 'low';
  visualDifferences?: ReferenceVisualDifferences;
  /** Computed from targetBounds/currentBounds by Rust; never trusted from model output. */
  geometryDelta?: NormalizedGeometryDelta | null;
}

export interface ReferenceVisualAspect {
  relation: 'unchanged' | 'different' | 'not_applicable' | 'uncertain';
  evidence: string;
}

export interface ReferenceVisualDifferences {
  typography: ReferenceVisualAspect;
  spacing: ReferenceVisualAspect;
  /** Legacy model annotations; schema v2 does not trust or return these. */
  alignment?: ReferenceVisualAspect | null;
  scale?: ReferenceVisualAspect | null;
}

export interface NormalizedGeometryDelta {
  /** Target center minus current center, normalized to each image's width/height. */
  centerDx: number;
  centerDy: number;
  widthDelta: number;
  heightDelta: number;
  alignmentChange: 'unverified' | 'unchanged' | 'different';
  scaleChange: 'unverified' | 'unchanged' | 'different';
}

export interface UnmatchedCurrentVisualComponent {
  visualDescription: string;
  currentBounds: ReferenceLayoutBounds;
  evidence: string;
  componentRole?: ReferenceComponentRole;
}

export interface ReferenceLayoutMap {
  schemaVersion: 1 | 2;
  coordinateSpace: 'normalized_0_1';
  regions: ReferenceLayoutRegion[];
  unmatchedCurrentComponents: UnmatchedCurrentVisualComponent[];
  observations: AnalysisEvidence[];
  estimates: AnalysisEvidence[];
  uncertainties: AnalysisEvidence[];
  projectIdentityStatus: 'pending_project_inspection';
}

export interface AnalysisEvidence {
  statement: string;
  evidence: string;
}

export interface RejectedReferenceMap {
  analysisId: string;
  projectId: string;
  sessionId: string;
  originalResponse: string;
  candidateJson: string;
  diagnostic: string;
  sourceKind: 'attachments' | 'screenshot';
  sources: ProjectVisualAnalysisSource[];
  modelId: string;
  providerId: string | null;
  modelVariant: string | null;
  analysisSessionId: string | null;
  elapsedMs: number;
  createdAt: number;
}

export interface ProjectVisualAnalysis {
  schemaVersion: number;
  analysisId: string;
  projectId: string;
  sessionId: string;
  requestId: string;
  sourceKind: 'attachments' | 'screenshot';
  sources: ProjectVisualAnalysisSource[];
  response: string;
  referenceLayoutMap?: ReferenceLayoutMap | null;
  modelId: string;
  providerId?: string | null;
  modelVariant?: string | null;
  analysisSessionId?: string | null;
  elapsedMs: number;
  vulkanDevice: string;
  gpuLayers: string | null;
  modelMemory: string | null;
  warnings: string[];
  visionEvidence: string | null;
  createdAt: number;
  promptSha256: string;
  deliveryMessageIds: string[];
  deliveryEvidence: ProjectVisualAnalysisDelivery[];
}

export interface ProjectSourceFile {
  relativePath: string;
  size: number;
  sha256: string;
  lineCount: number;
}

export interface ProjectSourceIndex {
  root: string;
  files: ProjectSourceFile[];
  omittedFiles: number;
}

export type VisualCodeAssociationStatus = 'matched' | 'ambiguous' | 'unmapped' | 'unsupported';
export type RenderedVisualCodeAssociationStatus = 'confirmed' | 'probable' | 'ambiguous' | 'unmapped' | 'unsupported';

export interface VisualCodeCandidateEvidence {
  kind: string;
  name: string;
  relativePath: string;
  line: number;
  endLine: number;
  fileSha256: string;
  selector: string | null;
  styleDeclarations: string[];
  styleSources: Array<{
    relativePath: string;
    line: number;
    endLine: number;
    fileSha256: string;
    selector: string;
    declarations: string[];
  }>;
  bindings: string[];
  evidence: string;
  confidence: 'high' | 'medium' | 'low';
}

export interface RegionCodeAssociation {
  regionId: string;
  status: VisualCodeAssociationStatus;
  candidates: VisualCodeCandidateEvidence[];
  renderedStatus?: RenderedVisualCodeAssociationStatus | null;
  renderedElements?: RenderedCodeElementEvidence[];
}

export interface RenderedCodeElementEvidence {
  elementIndex: number;
  parentIndex: number | null;
  tagName: string;
  id: string | null;
  classes: string[];
  testId: string | null;
  role: string | null;
  bounds: ReferenceLayoutBounds;
  geometryOverlap: number | null;
  computedStyle: {
    display: string;
    position: string;
    flexDirection: string;
    gap: string;
    width: string;
    height: string;
    fontSize: string;
    textAlign: string;
  };
  selector: string;
  relativePath: string;
  line: number;
  endLine: number;
  fileSha256: string;
  evidence: string;
}

export interface RenderedVisualPageEvidence {
  origin: string;
  route: string;
  worktreeId: string;
  verifiedForWorktree: boolean;
  capturedAt: number;
  viewportWidth: number;
  viewportHeight: number;
  blockedExternalRequests: number;
  truncated: boolean;
}

export interface ProjectVisualCodeAssociations {
  schemaVersion: number;
  projectId: string;
  worktreeId: string;
  sessionId: string;
  analysisId: string;
  createdAt: number;
  index: ProjectSourceIndex;
  regions: RegionCodeAssociation[];
  renderedPage?: RenderedVisualPageEvidence | null;
}

export interface LocalMirrorGenerationProgress {
  operationId: string;
  stage: string;
  message: string;
  completed: number | null;
  total: number | null;
}

export interface LocalMirrorGenerationResult {
  operationId: string;
  elapsedMs: number;
  vulkanDevice?: string | null;
  parameterMemory?: string | null;
  generated: MirrorImageResult;
  mirror: MirrorReadResult;
}

export interface MirrorObservationDraft {
  portraitVersionId: string;
  sessionId: string;
  userMessageId: string;
  assistantMessageId: string;
  aestheticDecision: 'maintain' | 'experiment' | 'undetermined';
  decisionReason: string;
  description: string;
  impression: string;
  aestheticPreferences: string;
  changesToTry: string;
  reflection: string;
}

export interface MirrorGeneratedChoiceDraft {
  runId: string;
  portraitVersionId: string;
  generator: MirrorImageGenerator;
  generationSessionId?: string | null;
  generationUserMessageId?: string | null;
  generationAssistantMessageId?: string | null;
  generationSha256: string;
  comparisonSessionId: string;
  comparisonUserMessageId: string;
  comparisonAssistantMessageId: string;
  comparisonText: string;
  decision: 'adopt_generated' | 'keep_current' | 'undetermined';
  decisionReason: string;
}

export type ActivityStatus = 'waiting' | 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted' | 'awaiting_authorization';
export type ActivityKind = 'tool' | 'shell' | 'command' | 'permission' | 'error' | 'operation';
export type TaskProgressStatus = 'pending' | 'executing' | 'completed' | 'failed' | 'interrupted' | 'cancelled' | 'unconfirmed';
export type TaskProgressMode = 'proposal' | 'committed';
export type TaskProgressSource = 'message' | 'generic' | 'todowrite_draft' | 'todowrite' | 'combined';

export interface TaskProgressStep {
  content: string;
  status: TaskProgressStatus;
  subtasks?: TaskProgressSubtask[];
}

export interface TaskProgressSubtask {
  content: string;
  status: TaskProgressStatus;
}

export interface TaskProgressSnapshot {
  steps: TaskProgressStep[];
  since: number;
  /** Stable ID for a multi-turn task; differs from the latest RequestId after continuation. */
  taskId?: string;
  updatedAt: number | null;
  taskProgressUpdatedAt?: number | null;
  terminalUpdatedAt?: number | null;
  source?: TaskProgressSource;
  activeToolSteps?: Record<string, number>;
  terminalOutcome?: 'succeeded' | 'failed' | 'interrupted' | 'cancelled';
  requestId?: string;
  diagnostics?: TaskProgressDiagnostics;
  taskStartedAt?: number;
  taskStartedAtSource?: 'desktop_task_start' | 'opencode_history';
  requestStartedAt?: number;
  requestStartedAtSource?: 'desktop_request_start' | 'opencode_user_message' | 'unknown';
  continuation?: boolean;
  activeStepStartedAt?: Record<string, number>;
  durationSamplesMs?: number[];
  lastActivityAt?: number | null;
}

export interface TaskProgressDiagnostics {
  received: number;
  applied: number;
  discarded: number;
  lastDiscardReason?: 'stale_turn' | 'stale_snapshot' | 'proposal_after_terminal' | 'invalid_snapshot' | 'duplicate';
  lastUpdatedAt?: number;
}

export interface SessionActivity {
  id: string;
  sessionId: string;
  requestId?: string;
  assistantMessageId?: string;
  kind: ActivityKind;
  title: string;
  status: ActivityStatus;
  timestamp: number;
  updatedAt?: number;
  tool?: string;
  filePath?: string;
  command?: string;
  detail?: string;
  permissionId?: string;
  permission?: string;
  patterns?: string[];
  formId?: string;
  form?: OpenCodePendingForm;
}

export type ActivityDismissalKind = 'activity' | 'conclusion';

export interface ActivityDismissal {
  projectId: string;
  sessionId: string;
  recordKind: ActivityDismissalKind;
  recordId: string;
  dismissedAt: number;
}

export type TaskConclusionStatus = 'completed' | 'incomplete' | 'pending' | 'partially_completed' | 'failed' | 'interrupted' | 'paused';

export interface TaskConclusionOperation {
  id: string;
  title: string;
  status: ActivityStatus;
  timestamp: number;
  tool?: string;
  command?: string;
  filePath?: string;
  detail?: string;
}

export interface TaskConclusion {
  id: string;
  /** In-memory isolation scope used when reconciling refreshed project/session history. */
  projectScope?: string;
  sessionId: string;
  requestId: string;
  requestIds: string[];
  timestamp: number;
  status: TaskConclusionStatus;
  outcome: 'succeeded' | 'failed' | 'interrupted' | 'cancelled';
  title: string;
  responseMessageId?: string;
  responseOriginal: string;
  taskProgress?: TaskProgressSnapshot;
  manualCompletions?: ManualTaskCompletion[];
  durationMs?: number;
  executionError?: string;
  operations: TaskConclusionOperation[];
  changes?: TaskFileChange[];
  changesCapture?: TaskChangeCapture;
}

export type TaskChangeCaptureStatus = 'captured' | 'noChanges' | 'unavailable';

export interface TaskChangeCapture {
  status: TaskChangeCaptureStatus;
  reason?: string;
}

export interface ManualTaskCompletion {
  projectId: string;
  sessionId: string;
  requestId: string;
  stepIndex: number;
  stepContent: string;
  completedAt: number;
  observation?: string;
  evidenceUrl?: string;
}

export interface TaskFileChange {
  path: string;
  kind: 'added' | 'modified' | 'removed' | 'renamed';
  previousPath?: string;
  before: string | null;
  after: string | null;
  contentEncoding?: 'base64' | null;
}

export interface TaskChangeRecord {
  projectId: string;
  sessionId: string;
  requestId: string;
  changes: TaskFileChange[];
  captureStatus?: TaskChangeCaptureStatus;
  captureReason?: string;
}

export interface VisualPreviewRecord {
  previewId: string;
  projectId: string;
  directory: string;
  sessionId: string;
  sourceSessionId?: string | null;
  requestId?: string | null;
  assistantMessageId?: string | null;
  contextSessionId: string;
  responseText: string;
  changes: TaskFileChange[];
  changesStatus?: 'captured' | 'noChanges' | 'unavailable';
  changesError?: string | null;
  generatedAt: number;
  screenshotDataUrl: string;
  screenshotKind: 'real' | 'synthetic' | 'unavailable';
  screenshotError?: string | null;
  screenshotRoute?: string | null;
  screenshotRetryAvailable?: boolean;
  screenshotAuthRequired?: boolean;
  captureInProgress?: boolean;
  applied: boolean;
  appliedAt?: number | null;
  /** Renderer-only, task-scoped original references; never persisted in the native preview record. */
  referenceAttachments?: ChatAttachment[];
}

export interface VisualPreviewConversationAttachment {
  id: string;
  filename: string;
  mime: string;
  size: number;
  role: ChatAttachment['role'];
  assetId: string | null;
  usage: ChatAttachment['usage'] | null;
  referenceLabel: string | null;
  dataUrl: string | null;
}

export interface VisualPreviewConversation {
  previewId: string;
  submissionId: string;
  projectId: string;
  sourceSessionId: string | null;
  conversationSessionId: string;
  executionSessionId: string;
  executionDirectory: string;
  assetDirectory: string;
  assetProjectId: string | null;
  requestId: string;
  assistantMessageId: string | null;
  contextSessionId: string;
  requestText: string;
  attachments: VisualPreviewConversationAttachment[];
  acceptedAt: number;
  completedAt: number | null;
  state: 'accepted' | 'processing' | 'completed' | 'failed' | 'interrupted';
  active: boolean | null;
  previewReady: boolean;
  responseText: string | null;
  messages: unknown[];
  activities: OpenCodeRuntimeEvent[];
  error: string | null;
  assetLinkError: string | null;
}

export interface VisualPreviewSessionReference {
  sessionId: string;
  title: string;
}

/** Sanitized event projection produced by the native OpenCode SSE reader. */
export interface OpenCodeRuntimeEvent {
  instance?: 'project' | 'personal';
  sessionId: string;
  /** Canonical project/worktree directory bound to this native event stream. */
  directory?: string;
  eventId: string;
  eventType: string;
  eventTimestamp?: number;
  requestId?: string;
  messageId?: string;
  assistantMessageId?: string;
  textPartId?: string;
  textDelta?: string;
  activityId?: string;
  activityKind?: ActivityKind;
  activityStatus?: ActivityStatus;
  title?: string;
  tool?: string;
  filePath?: string;
  command?: string;
  detail?: string;
  detailDelta?: string;
  permissionId?: string;
  permission?: string;
  patterns?: string[];
  formId?: string;
  form?: OpenCodePendingForm;
  taskProgress?: TaskProgressStep[];
  taskProgressMode?: TaskProgressMode;
  taskProgressRequestId?: string;
  taskProgressTimingSource?: 'opencode_user_message' | 'desktop_request_start';
}

export type SessionExecutionStatus = 'idle' | 'queued' | 'preparing' | 'checking_session' | 'waiting_model' | 'running' | 'running_tool' | 'testing' | 'awaiting_authorization' | 'awaiting_input' | 'processing' | 'cancelling' | 'completed' | 'failed' | 'cancelled' | 'interrupted' | 'reconnecting';
