import { invoke } from '@tauri-apps/api/core';
import { INSTRUCTION_STATUS_TIMEOUT_MS, parseInstructionContextStatus, withInstructionStatusTimeout } from './instruction-context';
import { parsePendingOpenCodeForms, type OpenCodeFormAnswer } from './opencode-forms';
import type { ActivityDismissal, ActivityDismissalKind, ChatAttachment, InstructionAgentEvidence, LocalMirrorGenerationResult, LocalMirrorGeneratorStatus, LocalMirrorVisionRunResult, LocalMirrorVisionStatus, ManualTaskCompletion, MirrorAutonomyRun, MirrorGeneratedChoiceDraft, MirrorGeneratedImage, MirrorImageGeneratorCatalog, MirrorImagePreview, MirrorImageResult, MirrorObservationDraft, MirrorReadResult, OpenCodeHealth, OpenCodeRuntimeEvent, OpenCodeSession, ProjectAsset, ProjectAssetDeletionPlan, ProjectAssetDeletionResult, ProjectAssetExportResult, ProjectAssetFile, ProjectAssetImportResult, ProjectFileListing, ProjectVisualAnalysis, ProjectVisualAssetSelection, ProjectVisualCodeAssociations, ProjectSourceIndex, ProjectWorktreeAssetInventory, ProjectWorktreeImageFile, RejectedReferenceMap, StructuredPlanningSettings, TaskChangeRecord, VisualPreviewConversation, VisualPreviewRecord, VisualPreviewSessionReference } from '../types';

export const ACTIVITY_STREAM_RECONNECT_EVENT = 'normandy:activity-stream-reconnect';

export interface ActivityStreamReconnectRequest {
  sessionId: string;
  complete: (error?: Error) => void;
}

export interface ProjectScreenshot {
  name: string;
  page: string;
  createdAt: string;
  dataUrl: string;
}

export interface WorkspaceSessionSnapshot {
  messages: unknown[];
  activityHistory: OpenCodeRuntimeEvent[];
  pendingForms: ReturnType<typeof parsePendingOpenCodeForms>;
  sessionActive: boolean | null;
}

const workspaceSessionSnapshotsInFlight = new Map<string, Promise<WorkspaceSessionSnapshot>>();

function parseWorkspaceSessionSnapshot(value: unknown, directory: string, sessionId: string): WorkspaceSessionSnapshot {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('O snapshot da sessão do workspace é inválido.');
  }
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record['messages']) || !Array.isArray(record['activityHistory'])
    || !(record['sessionActive'] === null || typeof record['sessionActive'] === 'boolean')
    || !record['activityHistory'].every((event) => typeof event === 'object' && event !== null && !Array.isArray(event)
      && (event as Record<string, unknown>)['sessionId'] === sessionId
      && typeof (event as Record<string, unknown>)['eventId'] === 'string'
      && typeof (event as Record<string, unknown>)['eventType'] === 'string')) {
    throw new Error('O snapshot da sessão do workspace não passou pela validação.');
  }
  return {
    messages: record['messages'],
    activityHistory: record['activityHistory'] as OpenCodeRuntimeEvent[],
    pendingForms: parsePendingOpenCodeForms(record['pendingForms'], sessionId, directory),
    sessionActive: record['sessionActive'],
  };
}

function workspaceSessionSnapshotKey(directory: string, sessionId: string): string {
  const normalizedDirectory = directory.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
  return JSON.stringify([normalizedDirectory, sessionId]);
}

export interface VisualQaWindow { id: string; processId: number; title: string }
export interface VisualQaCapture { title: string; width: number; height: number; capturedAt: number; dataUrl: string }

function parseVisualQaWindow(value: unknown): VisualQaWindow {
  if (!value || typeof value !== 'object') throw new Error('A lista de janelas retornada pelo Windows está inválida.');
  const item = value as Record<string, unknown>;
  if (typeof item['id'] !== 'string' || !/^[0-9a-f]+$/i.test(item['id']) || !Number.isSafeInteger(item['processId']) || typeof item['title'] !== 'string' || !item['title'].trim()) {
    throw new Error('Uma janela retornada pelo Windows está inválida.');
  }
  return { id: item['id'], processId: item['processId'] as number, title: item['title'] };
}

function parseVisualQaCapture(value: unknown): VisualQaCapture {
  if (!value || typeof value !== 'object') throw new Error('A captura retornada pelo Windows está inválida.');
  const item = value as Record<string, unknown>;
  const width = item['width'];
  const height = item['height'];
  const dataUrl = item['dataUrl'];
  if (typeof item['title'] !== 'string' || !item['title'].trim() || typeof width !== 'number' || !Number.isInteger(width) || width <= 0
    || typeof height !== 'number' || !Number.isInteger(height) || height <= 0 || width * height > 3_145_728
    || typeof item['capturedAt'] !== 'number' || !Number.isSafeInteger(item['capturedAt'])
    || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/bmp;base64,Qk') || dataUrl.length > 18_000_000
    || !/^[A-Za-z0-9+/=]+$/.test(dataUrl.slice('data:image/bmp;base64,'.length))) {
    throw new Error('A captura retornada pelo Windows não passou na validação.');
  }
  return { title: item['title'], width, height, capturedAt: item['capturedAt'], dataUrl };
}

export function requestActivityStreamReconnect(sessionId: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined') {
      reject(new Error('A reconexão de eventos só está disponível na janela Normandy Desktop.'));
      return;
    }
    let handled = false;
    const request: ActivityStreamReconnectRequest = {
      sessionId,
      complete: (error) => {
        if (handled) return;
        handled = true;
        if (error) reject(error);
        else resolve();
      },
    };
    const event = new CustomEvent<ActivityStreamReconnectRequest>(ACTIVITY_STREAM_RECONNECT_EVENT, { detail: request, cancelable: true });
    window.dispatchEvent(event);
    if (!event.defaultPrevented) reject(new Error('Não há uma sessão ativa para reconectar.'));
  });
}

export const openCode = {
  async visualQaWindows(): Promise<VisualQaWindow[]> {
    const value: unknown = await invoke('visual_qa_windows');
    if (!Array.isArray(value) || value.length > 2_000) throw new Error('A lista de janelas retornada pelo Windows está inválida.');
    return value.map(parseVisualQaWindow);
  },
  async visualQaAuthorizeWindow(directory: string, sessionId: string | null, window: VisualQaWindow): Promise<VisualQaWindow> {
    return parseVisualQaWindow(await invoke('visual_qa_authorize_window', { directory, sessionId, windowId: window.id, processId: window.processId }));
  },
  async visualQaCapture(directory: string, sessionId: string | null): Promise<VisualQaCapture> {
    return parseVisualQaCapture(await invoke('visual_qa_capture', { directory, sessionId }));
  },
  visualQaRevokeWindow: () => invoke<void>('visual_qa_revoke_window'),
  structuredPlanningSettings: () => invoke<StructuredPlanningSettings>('opencode_structured_planning_get'),
  setStructuredPlanningEnabled: (enabled: boolean) => invoke<StructuredPlanningSettings>('opencode_structured_planning_set', { enabled }),
  readProjectInstructions: (directory: string) => invoke<string | null>('project_instructions_read', { directory }),
  projectInstructionStatus: async (directory: string, sessionId: string | null, agentEvidence?: InstructionAgentEvidence | null) => parseInstructionContextStatus(await withInstructionStatusTimeout(invoke<unknown>('opencode_auto_instruction_status', { directory, sessionId, agentEvidence: agentEvidence ?? null }), INSTRUCTION_STATUS_TIMEOUT_MS)),
  saveProjectInstructions: (directory: string, content: string) => invoke<void>('project_instructions_save', { directory, content }),
  readSelectedInstructionFile: (path: string) => invoke<string>('selected_instruction_file_read', { path }),
  readPersonalInstructions: () => invoke<string | null>('personal_instructions_read'),
  savePersonalInstructions: (content: string) => invoke<void>('personal_instructions_save', { content }),
  health: (startIfMissing: boolean) =>
    invoke<OpenCodeHealth>('opencode_auto_health', { startIfMissing }),
  sessions: (directory: string) =>
    invoke<OpenCodeSession[]>('opencode_auto_sessions', { directory }),
  createSession: (directory: string) =>
    invoke<OpenCodeSession>('opencode_auto_create_session', { directory }),
  renameSession: (directory: string, sessionId: string, title: string) =>
    invoke<OpenCodeSession>('opencode_auto_rename_session', { directory, sessionId, title }),
  deleteSession: (directory: string, sessionId: string) =>
    invoke<boolean>('opencode_auto_delete_session', { directory, sessionId }),
  messages: (directory: string, sessionId: string) =>
    invoke<unknown[]>('opencode_auto_messages', { directory, sessionId }),
  workspaceSessionSnapshot: (directory: string, sessionId: string): Promise<WorkspaceSessionSnapshot> => {
    const key = workspaceSessionSnapshotKey(directory, sessionId);
    const inFlight = workspaceSessionSnapshotsInFlight.get(key);
    if (inFlight) return inFlight;
    const request = invoke<unknown>('opencode_auto_workspace_session_snapshot', { directory, sessionId })
      .then((value) => parseWorkspaceSessionSnapshot(value, directory, sessionId));
    workspaceSessionSnapshotsInFlight.set(key, request);
    const removeInFlight = () => {
      if (workspaceSessionSnapshotsInFlight.get(key) === request) workspaceSessionSnapshotsInFlight.delete(key);
    };
    void request.then(removeInFlight, removeInFlight);
    return request;
  },
  activityHistory: (directory: string, sessionId: string) =>
    invoke<OpenCodeRuntimeEvent[]>('opencode_auto_activity_history', { directory, sessionId }),
  cancelTaskOperation: (operationId: string, instanceId: string, requestId: string | null) =>
    invoke<boolean>('opencode_task_operation_cancel', { operationId, instanceId, requestId }),
  activityDismissals: (directory: string, sessionId: string) => invoke<ActivityDismissal[]>('opencode_auto_activity_dismissals', { directory, sessionId }),
  dismissActivityRecord: (directory: string, sessionId: string, recordKind: ActivityDismissalKind, recordId: string) => invoke<ActivityDismissal>('opencode_auto_activity_dismiss', { directory, sessionId, recordKind, recordId }),
  taskChanges: (directory: string, sessionId: string, requestIds: string[]) =>
    invoke<TaskChangeRecord[]>('opencode_auto_task_changes', { directory, sessionId, requestIds }),
  manualTaskCompletions: (directory: string, sessionId: string, requestId: string) => invoke<ManualTaskCompletion[]>('opencode_auto_manual_task_completions', { directory, sessionId, requestId }),
  saveManualTaskCompletion: (directory: string, sessionId: string, requestId: string, stepIndex: number, stepContent: string, observation?: string, evidenceUrl?: string) => invoke<ManualTaskCompletion>('opencode_auto_manual_task_completion_save', { directory, sessionId, requestId, stepIndex, stepContent, observation: observation ?? null, evidenceUrl: evidenceUrl ?? null }),
  removeManualTaskCompletion: (directory: string, sessionId: string, requestId: string, stepIndex: number, stepContent: string) => invoke<boolean>('opencode_auto_manual_task_completion_remove', { directory, sessionId, requestId, stepIndex, stepContent }),
  watchSession: (directory: string, sessionId: string) =>
    invoke<void>('opencode_auto_watch_session', { directory, sessionId }),
  unwatchSession: (directory: string, sessionId: string) =>
    invoke<void>('opencode_auto_unwatch_session', { directory, sessionId }),
  pendingForms: async (directory: string, sessionId: string) => parsePendingOpenCodeForms(
    await invoke<unknown>('opencode_auto_pending_forms', { directory, sessionId }), sessionId, directory,
  ),
  replyToForm: (directory: string, sessionId: string, formId: string, answer: OpenCodeFormAnswer) =>
    invoke<'answered'>('opencode_auto_form_reply', { directory, sessionId, formId, answer }),
  cancelForm: (directory: string, sessionId: string, formId: string) =>
    invoke<'cancelled'>('opencode_auto_form_cancel', { directory, sessionId, formId }),
  respondToPermission: (directory: string, sessionId: string, permissionId: string, response: 'once' | 'reject') =>
    invoke<boolean>('opencode_auto_permission_response', { directory, sessionId, permissionId, response }),
  abortSession: (directory: string, sessionId: string) =>
    invoke<boolean>('opencode_auto_abort_session', { directory, sessionId }),
  sessionIsActive: (directory: string, sessionId: string) =>
    invoke<boolean>('opencode_auto_session_is_active', { directory, sessionId }),
  providerCatalog: (directory: string | null) => invoke<ProviderCatalogSnapshot>('opencode_auto_provider_catalog', { directory }),
  send: (directory: string, sessionId: string | null, text: string, model?: ModelSelection | null, attachments: ChatAttachment[] = [], visualAnalysisId: string | null = null, assetDirectory = directory, operationId: string | null = null, operationInstanceId: string | null = null, agentOverride: string | null = null) =>
    invoke<unknown>('opencode_auto_send', { directory, assetDirectory, sessionId, text, providerId: model?.providerID ?? null, modelId: model?.modelID ?? null, variant: model?.variant ?? null, attachments, visualAnalysisId, operationId, operationInstanceId, agentOverride }),
  restoreProjectSessionSelection: (directory: string, sessionId: string, model: ModelSelection, agentId: string) =>
    invoke<void>('opencode_auto_session_model_restore', { directory, sessionId, providerId: model.providerID, modelId: model.modelID, variant: model.variant ?? null, agentId }),
  visualPreviewGenerate: (directory: string, contextSessionId: string, text: string, model?: ModelSelection | null, attachments: ChatAttachment[] = [], sourceSessionId: string | null = null, visualAnalysisId: string | null = null, submissionId = `visual-submit-${crypto.randomUUID()}`, assetDirectory = directory, projectAssetFiles: ProjectVisualAssetSelection[] = []) =>
    invoke<VisualPreviewRecord>('visual_preview_generate', { directory, assetDirectory, contextSessionId, sourceSessionId, submissionId, text, providerId: model?.providerID ?? null, modelId: model?.modelID ?? null, variant: model?.variant ?? null, attachments, visualAnalysisId, projectAssetFiles }),
  visualPreviewApply: (directory: string, previewId: string) =>
    invoke<VisualPreviewRecord>('visual_preview_apply', { directory, previewId }),
  visualPreviewRetryScreenshot: (directory: string, previewId: string, route: string, interactiveAuth: boolean) =>
    invoke<VisualPreviewRecord>('visual_preview_retry_screenshot', { directory, previewId, route, interactiveAuth }),
  visualPreviewLoadLatest: (directory: string, contextSessionId: string) =>
    invoke<VisualPreviewRecord | null>('visual_preview_load_latest', { directory, contextSessionId }),
  visualPreviewConversations: (directory: string, sourceSessionId: string | null) =>
    invoke<VisualPreviewConversation[]>('visual_preview_conversations', { directory, sourceSessionId }),
  visualPreviewSessions: (directory: string) =>
    invoke<VisualPreviewSessionReference[]>('visual_preview_sessions', { directory }),
  visualPreviewWatchExecution: (directory: string, previewId: string) =>
    invoke<void>('visual_preview_watch_execution', { directory, previewId }),
  visualPreviewUnwatchExecution: (directory: string, previewId: string) =>
    invoke<void>('visual_preview_unwatch_execution', { directory, previewId }),
  visualPreviewAbortExecution: (directory: string, previewId: string) =>
    invoke<boolean>('visual_preview_abort_execution', { directory, previewId }),
  projectAssets: (directory: string) => invoke<ProjectAsset[]>('project_assets_list', { directory }),
  projectWorktrees: (directory: string) => invoke<unknown>('project_worktrees', { directory }),
  projectFileEntries: (worktreeDirectory: string, relativeDirectory: string) =>
    invoke<ProjectFileListing>('project_file_entries', { worktreeDirectory, relativeDirectory }),
  projectPreviewsUiList: (worktreeDirectory: string) =>
    invoke<unknown>('project_previews_ui_list', { worktreeDirectory }),
  projectPreviewsUiImageRead: (worktreeDirectory: string, relativePath: string, expectedSize: number, expectedModifiedAt: number) =>
    invoke<unknown>('project_previews_ui_image_read', { worktreeDirectory, relativePath, expectedSize, expectedModifiedAt }),
  projectPreviewsUiOpenFolder: (worktreeDirectory: string) =>
    invoke<void>('project_previews_ui_open_folder', { worktreeDirectory }),
  async projectScreenshots(directory: string): Promise<ProjectScreenshot[]> {
    const value: unknown = await invoke('project_screenshots_list', { directory });
    if (!Array.isArray(value) || value.length > 100) throw new Error('A lista de screenshots retornada pelo projeto está inválida.');
    return value.map((entry): ProjectScreenshot => {
      if (!entry || typeof entry !== 'object') throw new Error('Uma comparação retornada pelo projeto está inválida.');
      const item = entry as Record<string, unknown>;
      if (typeof item['name'] !== 'string' || typeof item['page'] !== 'string' || typeof item['createdAt'] !== 'string'
        || typeof item['dataUrl'] !== 'string' || !item['dataUrl'].startsWith('data:image/png;base64,')) {
        throw new Error('Uma comparação retornada pelo projeto está inválida.');
      }
      return { name: item['name'], page: item['page'], createdAt: item['createdAt'], dataUrl: item['dataUrl'] };
    });
  },
  projectScreenshotCapture: (directory: string, url: string, route: string, page: string, date: string, phase: 'antes' | 'depois', interactiveAuth: boolean) =>
    invoke<void>('project_screenshot_capture', { directory, url, route, page, date, phase, interactiveAuth }),
  projectScreenshotCaptureManual: (worktreeDirectory: string, url: string, route: string, viewportOnly: boolean, interactiveAuth: boolean, settleMs: number) =>
    invoke<string>('project_screenshot_capture_manual', { worktreeDirectory, url, route, viewportOnly, interactiveAuth, settleMs }),
  projectScreenshotReadManual: (worktreeDirectory: string, route: string, filename: string) =>
    invoke<string>('project_screenshot_read_manual', { worktreeDirectory, route, filename }),
  projectScreenshotCompare: (directory: string, page: string, date: string) =>
    invoke<void>('project_screenshot_compare', { directory, page, date }),
  projectDevScripts: (directory: string) => invoke<unknown>('project_dev_scripts', { directory }),
  projectLocalhostCandidates: (directory: string, excludeUrl: string | null) => invoke<unknown>('project_localhost_candidates', { directory, excludeUrl }),
  projectDevServerStart: (directory: string, scriptName: string, excludeUrl: string | null) => invoke<unknown>('project_dev_server_start', { directory, scriptName, excludeUrl }),
  projectExecutableStart: (worktreeDirectory: string, executablePath: string) => invoke<unknown>('project_executable_start', { worktreeDirectory, executablePath }),
  projectExecutableStatus: (worktreeDirectory: string) => invoke<unknown>('project_executable_status', { worktreeDirectory }),
  projectExecutableStop: (worktreeDirectory: string) => invoke<unknown>('project_executable_stop', { worktreeDirectory }),
  projectExecutableCandidates: (worktreeDirectory: string) => invoke<unknown>('project_executable_candidates', { worktreeDirectory }),
  projectDevServerStatus: (directory: string, excludeUrl: string | null) =>
    invoke<unknown>('project_dev_server_status', { directory, excludeUrl }),
  projectLocalhostConnect: (directory: string, url: string) => invoke<unknown>('project_localhost_connect', { directory, url }),
  projectLocalhostOpen: (url: string) => invoke<void>('project_localhost_open', { url }),
  projectDevServerStop: (directory: string) => invoke<void>('project_dev_server_stop', { directory }),
  projectFinishStagePlan: (directory: string) => invoke<unknown>('project_finish_stage_plan', { directory }),
  projectFinishStageRun: (planId: string, message: string, selectedFiles: string[], acknowledgeRemoteWorkflows: boolean) =>
    invoke<void>('project_finish_stage_run', { planId, message, selectedFiles, acknowledgeRemoteWorkflows }),
  importProjectAsset: (directory: string, attachment: ChatAttachment) => invoke<ProjectAsset>('project_asset_import', { directory, attachment }),
  readProjectAsset: (directory: string, assetId: string) => invoke<ProjectAssetFile>('project_asset_read', { directory, assetId }),
  exportProjectAssetToWorktree: (assetDirectory: string, worktreeDirectory: string, assetId: string, relativePath: string | null) =>
    invoke<ProjectAssetExportResult>('project_asset_export_to_worktree', { assetDirectory, worktreeDirectory, assetId, relativePath }),
  projectWorktreeImages: (worktreeDirectory: string) => invoke<ProjectWorktreeAssetInventory>('project_worktree_images', { worktreeDirectory }),
  projectWorktreeImageRead: (worktreeDirectory: string, relativePath: string, sha256: string) =>
    invoke<ProjectWorktreeImageFile>('project_worktree_image_read', { worktreeDirectory, relativePath, sha256 }),
  importProjectWorktreeImage: (assetDirectory: string, worktreeDirectory: string, relativePath: string, sha256: string) =>
    invoke<ProjectAssetImportResult>('project_asset_import_from_worktree', { assetDirectory, worktreeDirectory, relativePath, sha256 }),
  removeProjectAsset: (directory: string, assetId: string) => invoke<ProjectAsset>('project_asset_remove', { directory, assetId }),
  projectAssetDeletionPlan: (assetDirectory: string, worktreeDirectory: string, assetId: string) =>
    invoke<ProjectAssetDeletionPlan>('project_asset_deletion_plan', { assetDirectory, worktreeDirectory, assetId }),
  projectAssetDeleteEverywhere: (assetDirectory: string, worktreeDirectory: string, assetId: string, planToken: string) =>
    invoke<ProjectAssetDeletionResult>('project_asset_delete_everywhere', { assetDirectory, worktreeDirectory, assetId, planToken }),
  personalAssets: () => invoke<ProjectAsset[]>('personal_assets_list'),
  importPersonalAsset: (attachment: ChatAttachment) => invoke<ProjectAsset>('personal_asset_import', { attachment }),
  readPersonalAsset: (assetId: string) => invoke<ProjectAssetFile>('personal_asset_read', { assetId }),
  removePersonalAsset: (assetId: string) => invoke<ProjectAsset>('personal_asset_remove', { assetId }),
  runProjectVisualAnalysis: (directory: string, sessionId: string, analysisId: string, sourceKind: 'attachments' | 'screenshot', attachments: ChatAttachment[], model: ModelSelection | null) =>
    invoke<ProjectVisualAnalysis>('project_visual_analysis_run', { directory, sessionId, analysisId, sourceKind, attachments, providerId: model?.providerID ?? null, modelId: model?.modelID ?? null, variant: model?.variant ?? null }),
  deleteUnreferencedPersonalModelAsset: (assetId: string) => invoke<ProjectAsset>('personal_asset_delete_unreferenced_model', { assetId }),
  projectVisualAnalysisStatus: () => invoke<LocalMirrorVisionStatus>('project_visual_analysis_get_status'),
  projectVisualAnalyses: (directory: string, sessionId: string) =>
    invoke<ProjectVisualAnalysis[]>('project_visual_analysis_list', { directory, sessionId }),
  projectVisualAnalysis: (directory: string, sessionId: string, analysisId: string) =>
    invoke<ProjectVisualAnalysis>('project_visual_analysis_get', { directory, sessionId, analysisId }),
  projectSourceIndex: (projectId: string, worktreeId: string, sessionId: string, directory: string) =>
    invoke<ProjectSourceIndex>('project_source_index', { projectId, worktreeId, sessionId, directory }),
  projectVisualCodeAssociations: (projectId: string, worktreeId: string, sessionId: string, analysisId: string, directory: string) =>
    invoke<ProjectVisualCodeAssociations>('project_visual_code_associations', { projectId, worktreeId, sessionId, analysisId, directory }),
  projectVisualCodeAssociationsRendered: (projectId: string, worktreeId: string, sessionId: string, analysisId: string, directory: string, route: string) =>
    invoke<ProjectVisualCodeAssociations>('project_visual_code_associations_rendered', { projectId, worktreeId, sessionId, analysisId, directory, route }),
  projectVisualCodeAssociationHistory: (projectId: string, worktreeId: string, sessionId: string, directory: string) =>
    invoke<ProjectVisualCodeAssociations[]>('project_visual_code_associations_list', { projectId, worktreeId, sessionId, directory }),
  rejectedProjectVisualAnalysis: (directory: string, sessionId: string, analysisId: string) =>
    invoke<RejectedReferenceMap>('project_visual_analysis_rejected_get', { directory, sessionId, analysisId }),
  rejectedProjectVisualAnalyses: (directory: string, sessionId: string) =>
    invoke<RejectedReferenceMap[]>('project_visual_analysis_rejected_list', { directory, sessionId }),
  replayRejectedProjectVisualAnalysis: (directory: string, sessionId: string, analysisId: string, correctedJson: string) =>
    invoke<ProjectVisualAnalysis>('project_visual_analysis_replay_rejected', { directory, sessionId, analysisId, correctedJson }),
  setApiKey: (providerID: string, apiKey: string, directory: string | null) => invoke<void>('opencode_auto_set_api_key', { providerId: providerID, apiKey, directory }),
  activateAccount: (providerID: string, credentialId: string, directory: string | null) => invoke<void>('opencode_auto_activate_account', { providerId: providerID, credentialId, directory }),
  removeAccount: (providerID: string, credentialId: string, directory: string | null) => invoke<boolean>('opencode_auto_remove_account', { providerId: providerID, credentialId, directory }),
  startOpenAIOAuth: (methodId: string, directory: string | null) => invoke<OAuthStart>('opencode_auto_openai_oauth_start', { methodId, directory }),
  completeOpenAIOAuth: (flow: OAuthStart, code?: string, directory?: string | null) => invoke<void>('opencode_auto_openai_oauth_complete', { integrationId: flow.integrationId, attemptId: flow.attemptId, code: code ?? null, directory: directory ?? null }),
  cancelOpenAIOAuth: (flow: OAuthStart, directory?: string | null) => invoke<void>('opencode_auto_openai_oauth_cancel', { integrationId: flow.integrationId, attemptId: flow.attemptId, directory: directory ?? null }),
  startOpenCodeOAuth: (methodId: string, directory: string) => invoke<OAuthStart>('opencode_auto_provider_oauth_start', { providerId: 'opencode', methodId, directory }),
  completeOpenCodeOAuth: (flow: OAuthStart, code: string | undefined, directory: string) => invoke<void>('opencode_auto_provider_oauth_complete', { providerId: 'opencode', integrationId: flow.integrationId, attemptId: flow.attemptId, code: code ?? null, directory }),
  cancelOpenCodeOAuth: (flow: OAuthStart, directory: string) => invoke<void>('opencode_auto_provider_oauth_cancel', { providerId: 'opencode', integrationId: flow.integrationId, attemptId: flow.attemptId, directory }),
  personalHealth: () => invoke<OpenCodeHealth>('opencode_personal_health'),
  personalSessions: () => invoke<OpenCodeSession[]>('opencode_personal_sessions'),
  personalCreateSession: () => invoke<OpenCodeSession>('opencode_personal_create_session'),
  personalRenameSession: (sessionId: string, title: string) => invoke<OpenCodeSession>('opencode_personal_rename_session', { sessionId, title }),
  personalDeleteSession: (sessionId: string) => invoke<boolean>('opencode_personal_delete_session', { sessionId }),
  personalMessages: (sessionId: string) => invoke<unknown[]>('opencode_personal_messages', { sessionId }),
  personalActivityHistory: (sessionId: string) => invoke<OpenCodeRuntimeEvent[]>('opencode_personal_activity_history', { sessionId }),
  personalActivityDismissals: (sessionId: string) => invoke<ActivityDismissal[]>('opencode_personal_activity_dismissals', { sessionId }),
  personalDismissActivityRecord: (sessionId: string, recordKind: ActivityDismissalKind, recordId: string) => invoke<ActivityDismissal>('opencode_personal_activity_dismiss', { sessionId, recordKind, recordId }),
  personalInstructionStatus: async (sessionId: string | null, agentEvidence?: InstructionAgentEvidence | null) => parseInstructionContextStatus(await withInstructionStatusTimeout(invoke<unknown>('opencode_personal_instruction_status', { sessionId, agentEvidence: agentEvidence ?? null }), INSTRUCTION_STATUS_TIMEOUT_MS)),
  personalTaskChanges: (sessionId: string, requestIds: string[]) => invoke<TaskChangeRecord[]>('opencode_personal_task_changes', { sessionId, requestIds }),
  personalManualTaskCompletions: (sessionId: string, requestId: string) => invoke<ManualTaskCompletion[]>('opencode_personal_manual_task_completions', { sessionId, requestId }),
  personalSaveManualTaskCompletion: (sessionId: string, requestId: string, stepIndex: number, stepContent: string, observation?: string, evidenceUrl?: string) => invoke<ManualTaskCompletion>('opencode_personal_manual_task_completion_save', { sessionId, requestId, stepIndex, stepContent, observation: observation ?? null, evidenceUrl: evidenceUrl ?? null }),
  personalRemoveManualTaskCompletion: (sessionId: string, requestId: string, stepIndex: number, stepContent: string) => invoke<boolean>('opencode_personal_manual_task_completion_remove', { sessionId, requestId, stepIndex, stepContent }),
  personalWatchSession: (sessionId: string) => invoke<void>('opencode_personal_watch_session', { sessionId }),
  personalUnwatchSession: (sessionId: string) => invoke<void>('opencode_personal_unwatch_session', { sessionId }),
  personalAbortSession: (sessionId: string) => invoke<boolean>('opencode_personal_abort_session', { sessionId }),
  personalSessionIsActive: (sessionId: string) => invoke<boolean>('opencode_personal_session_is_active', { sessionId }),
  personalSend: (sessionId: string | null, text: string, model?: ModelSelection | null, attachments: ChatAttachment[] = [], operationId: string | null = null, operationInstanceId: string | null = null, includeMirrorContext = true) => invoke<unknown>('opencode_personal_send', { sessionId, text, providerId: model?.providerID ?? null, modelId: model?.modelID ?? null, variant: model?.variant ?? null, attachments, operationId, operationInstanceId, includeMirrorContext }),
  personalProviderCatalog: () => invoke<ProviderCatalogSnapshot>('opencode_personal_provider_catalog'),
  personalSetApiKey: (providerID: string, apiKey: string) => invoke<void>('opencode_personal_set_api_key', { providerId: providerID, apiKey }),
  personalSetNvidiaApiKey: (apiKey: string) => invoke<void>('opencode_personal_set_nvidia_api_key', { apiKey }),
  personalRemoveNvidiaAuth: () => invoke<boolean>('opencode_personal_remove_nvidia_auth'),
  personalActivateAccount: (providerID: string, credentialId: string) => invoke<void>('opencode_personal_activate_account', { providerId: providerID, credentialId }),
  personalRemoveAccount: (providerID: string, credentialId: string) => invoke<boolean>('opencode_personal_remove_account', { providerId: providerID, credentialId }),
  personalStartOpenAIOAuth: (methodId: string) => invoke<OAuthStart>('opencode_personal_openai_oauth_start', { methodId }),
  personalCompleteOpenAIOAuth: (flow: OAuthStart, code?: string) => invoke<void>('opencode_personal_openai_oauth_complete', { integrationId: flow.integrationId, attemptId: flow.attemptId, code: code ?? null }),
  personalCancelOpenAIOAuth: (flow: OAuthStart) => invoke<void>('opencode_personal_openai_oauth_cancel', { integrationId: flow.integrationId, attemptId: flow.attemptId }),
  readPersonalMirror: () => invoke<MirrorReadResult>('personal_mirror_read'),
  previewPersonalMirrorPortrait: (path: string) => invoke<MirrorImagePreview>('personal_mirror_preview_portrait', { path }),
  setPersonalMirrorPortrait: (image: ChatAttachment) => invoke<MirrorReadResult>('personal_mirror_set_portrait', { image }),
  savePersonalMirrorObservation: (draft: MirrorObservationDraft, image: ChatAttachment) => invoke<MirrorReadResult>('personal_mirror_save_observation', { draft, image }),
  savePersonalMirrorReflection: (evaluationId: string, text: string, sessionId: string, userMessageId: string, assistantMessageId: string) => invoke<MirrorReadResult>('personal_mirror_save_local_reflection', { evaluationId, text, sessionId, userMessageId, assistantMessageId }),
  personalMirrorObservationImage: (observationID: string) => invoke<MirrorImageResult>('personal_mirror_observation_image', { observationId: observationID }),
  personalMirrorPortraitVersion: (versionId: string) => invoke<MirrorImageResult>('personal_mirror_portrait_version', { versionId }),
  personalMirrorImageGenerators: () => invoke<MirrorImageGeneratorCatalog>('personal_mirror_image_generators'),
  personalMirrorLocalGeneratorStatus: () => invoke<LocalMirrorGeneratorStatus>('personal_mirror_local_generator_status'),
  setPersonalMirrorLocalGenerator: (executablePath: string) => invoke<LocalMirrorGeneratorStatus>('personal_mirror_set_local_generator', { executablePath }),
  generatePersonalMirrorLocal: (operationId: string, portraitVersionId: string, prompt: string, experiment?: { evaluationId: string; aestheticIntent: string }) => invoke<LocalMirrorGenerationResult>('personal_mirror_generate_local', { operationId, portraitVersionId, prompt, experimentEvaluationId: experiment?.evaluationId ?? null, experimentAestheticIntent: experiment?.aestheticIntent ?? null }),
  recordPersonalMirrorLocalExperimentFailure: (evaluationId: string, aestheticIntent: string, failureReason: string) => invoke<MirrorReadResult>('personal_mirror_record_local_experiment_failure', { evaluationId, aestheticIntent, failureReason }),
  recordPersonalMirrorLocalExperimentComparison: (evaluationId: string, comparisonEvaluationId: string) => invoke<MirrorReadResult>('personal_mirror_record_local_experiment_comparison', { evaluationId, comparisonEvaluationId }),
  personalMirrorLocalVisionStatus: () => invoke<LocalMirrorVisionStatus>('personal_mirror_local_vision_status'),
  setPersonalMirrorLocalVisionModel: (executablePath: string) => invoke<LocalMirrorVisionStatus>('personal_mirror_set_local_vision_model', { executablePath }),
  evaluatePersonalMirrorLocalVision: (operationId: string, kind: 'analysis' | 'comparison', portraitVersionId: string, comparedPortraitVersionId?: string | null, validationIntent?: string | null) => invoke<LocalMirrorVisionRunResult>('personal_mirror_local_vision_evaluate', { operationId, kind, portraitVersionId, comparedPortraitVersionId: comparedPortraitVersionId ?? null, validationIntent: validationIntent ?? null }),
  setPersonalMirrorAutonomy: (enabled: boolean, generator?: ImageGeneratorSelection | null) => invoke<MirrorReadResult>('personal_mirror_set_autonomy', { enabled, generatorProviderId: generator?.providerID ?? null, generatorModelId: generator?.modelID ?? null }),
  setPersonalMirrorLocalAutonomy: (enabled: boolean) => invoke<MirrorReadResult>('personal_mirror_set_local_autonomy', { enabled }),
  setPersonalMirrorLocalAutonomySchedule: (intervalMinutes: number, maxAttempts: number) => invoke<MirrorReadResult>('personal_mirror_set_local_autonomy_schedule', { intervalMinutes, maxAttempts }),
  beginPersonalMirrorAutonomy: (portraitVersionId: string) => invoke<MirrorAutonomyRun>('personal_mirror_begin_autonomy', { portraitVersionId }),
  finishPersonalMirrorAutonomy: (runId: string) => invoke<boolean>('personal_mirror_finish_autonomy', { runId }),
  restorePersonalMirrorPortrait: (versionId: string) => invoke<MirrorReadResult>('personal_mirror_restore_portrait', { versionId }),
  applyPersonalMirrorLocalChoice: (versionId: string, baselineVersionId: string) => invoke<MirrorReadResult>('personal_mirror_apply_local_choice', { versionId, baselineVersionId }),
  generatePersonalMirrorImage: (runId: string, sessionId: string, generator: ImageGeneratorSelection, text: string, attachment: ChatAttachment) => invoke<MirrorGeneratedImage>('opencode_personal_generate_image', { runId, sessionId, providerId: generator.providerID, modelId: generator.modelID, text, attachment }),
  applyPersonalMirrorGeneratedPortrait: (draft: MirrorGeneratedChoiceDraft, generatedImage: ChatAttachment, comparisonCurrentImage: ChatAttachment, comparisonGeneratedImage: ChatAttachment) => invoke<MirrorReadResult>('personal_mirror_apply_generated_portrait', { draft, generatedImage, comparisonCurrentImage, comparisonGeneratedImage }),
};

export interface ModelSelection { providerID: string; modelID: string; variant?: string; }

export function modelSelectionFromHistory(value: unknown): ModelSelection | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const model = value as Record<string, unknown>;
  if (typeof model.providerID !== 'string' || !model.providerID
    || typeof model.modelID !== 'string' || !model.modelID) return null;
  const variant = typeof model.variant === 'string' && model.variant.length > 0 && model.variant !== 'default'
    ? model.variant
    : undefined;
  return { providerID: model.providerID, modelID: model.modelID, ...(variant ? { variant } : {}) };
}

export interface ImageGeneratorSelection { providerID: string; modelID: string; providerName: string; modelName: string; }
export interface ProviderCost { input?: number; output?: number; }
export interface ProviderModel {
  id: string;
  providerID?: string;
  name?: string;
  variants?: Record<string, unknown>;
  capabilities?: { input?: { image?: boolean; text?: boolean; audio?: boolean; video?: boolean; file?: boolean }; output?: { image?: boolean; text?: boolean } };
  modalities?: { input?: string[]; output?: string[] };
  cost?: ProviderCost;
}
export interface Provider { id: string; name?: string; models?: Record<string, ProviderModel>; }
export interface ProviderResponse { all: Provider[]; connected: string[]; }
export interface ProviderConfigResponse { providers: Provider[]; default?: ModelSelection | null; }
export interface ProviderAuthMethod { type: 'api' | 'oauth'; label: string; methodId?: string; integrationId?: string; prompts?: Array<{ type: 'text' | 'select'; key: string; message: string; placeholder?: string; options?: Array<{ label: string; value: string }> }>; }
export interface ProviderAccountStatus { status: 'needs_auth'; message: string; url?: string; }
export interface ProviderAccount { id: string; integrationId: string; label: string; method: 'key' | 'oauth' | 'external'; active: boolean; status?: ProviderAccountStatus; }
export interface OAuthStart { integrationId: string; attemptId: string; methodId: string; callbackMethod: 'auto' | 'code'; instructions: string; directory?: string; }
export interface ProviderCatalogSnapshot { catalog: ProviderResponse; configured: ProviderConfigResponse; authMethods: Record<string, ProviderAuthMethod[]>; accounts: Record<string, ProviderAccount[]>; }

export function personalProvidersWithConfiguredModels(
  catalog: ProviderResponse,
  configured: ProviderConfigResponse,
): Provider[] {
  const connected = new Set(catalog.connected);
  const configuredById = new Map(configured.providers.map((provider) => [provider.id, provider]));
  const relevant = new Set(['openai', 'opencode', 'opencode-go', 'nvidia', ...connected]);
  return catalog.all
    .filter((provider) => relevant.has(provider.id))
    .map((provider) => {
      const configuredModels = configuredById.get(provider.id)?.models ?? {};
      const registryModels = provider.models ?? {};
      const models = connected.has(provider.id)
        ? Object.fromEntries(Object.entries(configuredModels).map(([modelId, configuredModel]) => {
          const registryModel = registryModels[modelId];
          return [modelId, {
            ...registryModel,
            ...configuredModel,
            capabilities: {
              ...registryModel?.capabilities,
              ...configuredModel.capabilities,
              input: { ...registryModel?.capabilities?.input, ...configuredModel.capabilities?.input },
              output: { ...registryModel?.capabilities?.output, ...configuredModel.capabilities?.output },
            },
            modalities: configuredModel.modalities ?? registryModel?.modalities,
            cost: configuredModel.cost ?? registryModel?.cost,
          } satisfies ProviderModel];
        }))
        : {};
      return { ...provider, models };
    });
}

export function zeroCostImageGenerators(
  providers: Provider[],
  connectedProviders: string[],
): ImageGeneratorSelection[] {
  const connected = new Set(connectedProviders);
  return providers.flatMap((provider) => {
    if (provider.id !== 'nvidia' || !connected.has(provider.id)) return [];
    return Object.values(provider.models ?? {})
      .filter((model) => {
        const acceptsText = model.capabilities?.input?.text === true;
        const acceptsImage = model.capabilities?.input?.image === true;
        const outputsImage = model.modalities?.output?.includes('image') === true || model.capabilities?.output?.image === true;
        return acceptsText && acceptsImage && outputsImage && model.cost?.input === 0 && model.cost.output === 0;
      })
      .map((model) => ({
        providerID: provider.id,
        modelID: model.id,
        providerName: provider.name ?? provider.id,
        modelName: model.name ?? model.id,
      }));
  }).sort((left, right) => `${left.providerID}/${left.modelID}`.localeCompare(`${right.providerID}/${right.modelID}`));
}
