export type ConnectionState = 'checking' | 'connected' | 'disconnected' | 'error' | 'web_preview';

export interface OpenCodeHealth {
  healthy: boolean;
  version: string;
  endpoint: string;
  otherInstanceDetected: boolean;
}

export interface OpenCodeSession {
  id: string;
  title: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  time: string;
  streaming?: boolean;
  final?: boolean;
  attachments?: ChatAttachment[];
}

export type ChatAttachmentRole = 'current' | 'target' | null;
export interface ChatAttachment {
  id: string;
  filename: string;
  mime: string;
  size: number;
  dataUrl: string;
  role: ChatAttachmentRole;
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
  autonomyLastAttemptAt?: number | null;
  autonomyGeneratorProviderId?: string | null;
  autonomyGeneratorModelId?: string | null;
  lastObservation: MirrorObservation | null;
  history: MirrorObservation[];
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
  generationSessionId: string;
  generationUserMessageId: string;
  generationAssistantMessageId: string;
  comparisonSessionId: string;
  comparisonUserMessageId: string;
  comparisonAssistantMessageId: string;
  comparisonText: string;
  decision: 'adopt_generated' | 'keep_current' | 'undetermined';
  decisionReason: string;
}

export type ActivityStatus = 'waiting' | 'running' | 'completed' | 'failed' | 'cancelled' | 'awaiting_authorization';
export type ActivityKind = 'tool' | 'shell' | 'command' | 'permission' | 'error' | 'operation';

export interface SessionActivity {
  id: string;
  sessionId: string;
  kind: ActivityKind;
  title: string;
  status: ActivityStatus;
  timestamp: number;
  tool?: string;
  filePath?: string;
  command?: string;
  detail?: string;
  permissionId?: string;
  permission?: string;
  patterns?: string[];
}

/** Sanitized event projection produced by the native OpenCode SSE reader. */
export interface OpenCodeRuntimeEvent {
  instance?: 'project' | 'personal';
  sessionId: string;
  eventId: string;
  eventType: string;
  eventTimestamp?: number;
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
  permissionId?: string;
  permission?: string;
  patterns?: string[];
}

export type SessionExecutionStatus = 'idle' | 'preparing' | 'waiting_model' | 'running_tool' | 'testing' | 'awaiting_authorization' | 'processing' | 'cancelling' | 'completed' | 'failed' | 'cancelled' | 'reconnecting';
