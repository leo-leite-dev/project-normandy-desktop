import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import { Settings2, ShieldCheck, Sparkles } from 'lucide-react';
import { AssistantPanel } from './components/AssistantPanel';
import { ActivityPanel, ActivityTaskLabelContext } from './components/ActivityPanel';
import { ChatPanel } from './components/ChatPanel';
import { ConnectionBadge } from './components/ConnectionBadge';
import { MobileBridgeControl } from './components/MobileBridgeControl';
import { AIOrchestratorControl } from './components/AIOrchestratorControl';
import { InstructionsDialog } from './components/InstructionsDialog';
import { TaskProgressPanel } from './components/TaskProgressPanel';
import { SessionStatusPanel } from './components/SessionStatusPanel';
import { VisualPreviewPanel } from './components/VisualPreviewPanel';
import { MainNavigation, type WorkspaceSection } from './components/MainNavigation';
import { readStartupView, writeStartupView } from './services/startup-view';
import { ExecutionPresentationContext, TaskOperationNavigationContext, WorkspaceSectionContext } from './components/WorkspaceSectionContext';
import { ACTIVITY_STREAM_RECONNECT_EVENT, modelSelectionFromHistory, openCode, personalProvidersWithConfiguredModels, type ActivityStreamReconnectRequest, type ProviderCatalogSnapshot } from './services/opencode';
import type { ActivityDismissal, ChatAttachment, ChatMessage, ChatWorkMode, ConnectionState, InstructionContextStatus, LocalMirrorGeneratorStatus, LocalMirrorVisionRunResult, LocalMirrorVisionStatus, ManualTaskCompletion, MirrorImageGeneratorCatalog, OpenCodeHealth, OpenCodeRuntimeEvent, OpenCodeSession, OpenCodeSessionDisplayState, PersonalProviderCatalogState, ProjectPreviewImage, ProjectVisualAnalysis, ProjectVisualAssetSelection, SessionActivity, SessionExecutionStatus, StructuredPlanningSettings, TaskChangeRecord, TaskConclusion, TaskProgressSnapshot, VisualPreviewConversation, VisualPreviewRecord } from './types';
import type { ImageGeneratorSelection, ModelSelection, Provider, ProviderAccount, ProviderAuthMethod } from './services/opencode';
import { CONTINUATION_PROMPT, executionStatusFromRuntimeEvent, executionStatusLabel, mergeSessionActivity, reconcileQuestionActivity, unsupportedQuestionExpired } from './services/opencode-events';
import { acceptTaskProgressRequest, continueTaskProgressForSession, latestAssistantMessage, latestUserMessage, mergeTaskProgressBySession, preferNewerTaskProgress, replayTaskProgressForRequest, resetTaskProgressForSession, settleTaskProgress, taskProgressContinuationFromHistory, taskProgressFromEvents, taskProgressOutcomeFromHistory, taskProgressTaskStartFromHistory, taskProgressTerminalTimestampFromHistory } from './services/task-progress';
import { isProgrammingConclusion, preserveCapturedTaskChanges, taskChangeRequestIdsFromHistory, taskChangeRequiresVisualCapture, taskConclusionStatus, taskConclusionsFromHistory } from './services/task-conclusions';
import { attachScreenshotToAssistantResponse, automaticScreenshotRequestKey, captureAutomaticVisualScreenshot } from './services/automatic-visual-screenshot';
import { listenForProjectScreenshotAnalysis } from './services/project-screenshot-analysis';
import { instructionAgentEvidenceFromHistory } from './services/instruction-context';
import { isSessionExecutionMutationLocked, openCodeSessionDisplayState, reconcileSessionsFromServer, updateSessionActiveFromQuery, updateSessionExecutionFromEvent } from './services/session-status';
import { appendAssistantDelta, associateLatestUserMessageWithRequest, assistantResponseFromHistory, chatMessagesFromHistory, createSingleFlightGate, dedupeRuntimeEvents, finalizeAssistantMessage, preservePartialAssistantMessages, reconcileConversationHistory } from './services/conversation';
import { MAX_ATTACHMENT_COUNT, MAX_ATTACHMENT_TOTAL_BYTES, modelSupportsAttachments, modelSupportsTextOutput, restoreHistoricalAttachments } from './services/attachments';
import { automaticReflectionBillingSource, extractMirrorAutonomyDecision, extractMirrorObservation, mirrorComparisonPrompt, mirrorDecisionReason, mirrorGenerationPrompt, mirrorImageAttachment, mirrorImageDataUrl, mirrorObservationPrompt, personalMirrorReflectionPrompt } from './services/personal-mirror';
import { runLocalMirrorAutonomy, type LocalMirrorOutcome } from './services/local-mirror-autonomy';
import { DEFAULT_LOCAL_MIRROR_AUTONOMY_INTERVAL_MINUTES, DEFAULT_LOCAL_MIRROR_AUTONOMY_MAX_ATTEMPTS, startLocalMirrorAutonomyScheduler } from './services/local-mirror-autonomy-scheduler';
import type { MirrorImagePreview, MirrorReadResult } from './types';
import { isApprovalBypassRequest, isCurrentVisualPreviewContext, requiresVisualPreview, requestTextForWorkMode, upsertVisualPreviewActivity, visualDevelopmentContext, visualLoopbackOriginFromPrompt, visualScreenshotDate, visualScreenshotPage, visualTargetRouteError, visualPreviewActivity, visualPreviewAssistantReply, visualTaskAttachments, VISUAL_PREVIEW_SCREENSHOT_RETRY_EVENT, type VisualPreviewScreenshotRetryRequest } from './services/visual-preview';
import { projectAssets, resolveOutgoingAssets } from './services/project-assets';
import { selectVisualAssetsForExport, visualAssetProjectInstruction } from './services/visual-asset-intent';
import { PROJECT_WORKTREE_SELECT_EVENT, PROJECT_WORKTREE_SELECT_RESULT_EVENT, clearProjectLocalhostDraft, confirmWorktreeSwitch, normalizedDirectory, projectAssetDirectoryFor, projectEnvironment, projectFinishStageIsRunning, projectLocalhostUrlFor, publishProjectWorktreeSwitchLock, publishProjectWorktreeSwitchOperationLock, rememberProjectAssetDirectory, rememberProjectLocalhostSelection } from './services/project-environment';
import { VISUAL_PREVIEW_ANALYSIS_EVENT } from './services/project-visual-analysis';
import type { VisualPreviewAnalysisRequest } from './services/project-visual-analysis';
import { sessionActivityKey } from './services/activity-session';
import type { OpenCodeFormAnswer, OpenCodePendingForm } from './services/opencode-forms';
import { visualPreviewMessagesFromHistory } from './services/visual-preview-conversation';
import { projectRegistry, projectWorkspaceContextForDirectory, workspaceWorktreeDisplayName, type ProjectExecutionContext, type ProjectRecord, type ProjectRegistrySnapshot, type ProjectWindowContext } from './services/project-registry';
import { emptyWorkspaceSessionState, workspaceContextKey, workspaceSessionKey, workspaceStateStore, type OperationReference, type SendCellTarget, type WorkspaceContext } from './services/workspace-state';
import { createSingleFlightRequest, startHealthPolling } from './services/connection-health';
import { taskCoordinator } from './services/task-coordinator';
import { projectDefaultModel, resolveProjectModelPreference, sameModelSelection } from './services/model-preferences';
import { normandyQaBridge } from './services/normandy-qa-bridge';
import { requireOpenRpScreenshotResponse, sendCapturedOpenRpScreenshot } from './services/openrp-qa-screenshot';
import { readTaskContinuationAuthorization, reserveAutomaticContinuation, setTaskContinuationAuthorization, TASK_CONTINUATION_AUTHORIZATION_EVENT, taskNeedsContinuation, type TaskContinuationAuthorizationRequest, type TaskContinuationScope } from './services/task-continuation';
import { workspaceSlotsStore } from './services/workspace-slots';
import { MOBILE_BRIDGE_SESSION_DELETED_EVENT, mobileBridge, mobileModelSelectionFromTarget, mobileOpenCodeOutcome, mobileOpenCodeOutcomeFromHistory, mobileOutcomeAfterSendError, mobileRequestErrorCode, parseMobileBridgeSessionDeletedEvent, type MobileBridgeCatalogTargetInput, type MobileBridgeContextInput, type MobileBridgeContextSnapshot, type MobileBridgeSendOutcome } from './services/mobile-bridge';
import { buildMobileCatalogModelOptions, buildMobileCatalogTargets, diagnoseMobileModelCatalog, type MobileModelCatalogDiagnostic } from './services/mobile-catalog';

const MirrorDialog = lazy(() => import('./components/MirrorDialog').then((module) => ({ default: module.MirrorDialog })));
const ProjectPanel = lazy(() => import('./components/ProjectPanel').then((module) => ({ default: module.ProjectPanel })));
const SettingsDialogContent = lazy(() => import('./components/SettingsDialog').then((module) => ({ default: module.SettingsDialog })));
const VisualQaPanel = lazy(() => import('./components/VisualQaPanel').then((module) => ({ default: module.VisualQaPanel })));
const WorkspaceGrid = lazy(() => import('./components/WorkspaceGrid').then((module) => ({ default: module.WorkspaceGrid })));

function SettingsDialog(props: ComponentProps<typeof SettingsDialogContent>) {
  return <Suspense fallback={<div role="status">Carregando Configurações…</div>}><SettingsDialogContent {...props} /></Suspense>;
}

function executionStatusForOperation(operation: OperationReference): SessionExecutionStatus {
  switch (operation.status) {
    case 'preparing': return 'preparing';
    case 'running': return 'running';
    case 'unconfirmed': return 'reconnecting';
    case 'cancelling': return 'cancelling';
    case 'completed': return 'completed';
    case 'failed': return 'failed';
    case 'interrupted': return 'interrupted';
    case 'cancelled': return 'cancelled';
  }
}

function mobileModelCatalogDiagnosticMessage(diagnostics: MobileModelCatalogDiagnostic[]): string {
  if (diagnostics.length === 0) {
    return 'OpenCode QA: a worktree Normandy-Mobile-Android não foi encontrada no catálogo de projetos publicado.';
  }
  if (diagnostics.length > 1) {
    return 'OpenCode QA: há mais de uma worktree Normandy-Mobile-Android; o destino de modelos está ambíguo.';
  }
  const diagnostic = diagnostics[0];
  if (!diagnostic) return 'OpenCode QA: o diagnóstico do catálogo não está disponível.';
  switch (diagnostic.state) {
    case 'provider_query_failed':
      return 'OpenCode QA: a consulta autenticada do catálogo falhou para Normandy-Mobile-Android; a falha foi preservada como diagnóstico, não como lista vazia.';
    case 'no_connected_provider':
      return 'OpenCode QA: a consulta foi concluída, mas nenhum provider está conectado nesta worktree.';
    case 'no_connected_text_model':
      return `OpenCode QA: ${diagnostic.connectedProviderCount} provider(s) conectado(s), mas nenhum modelo de chat com texto foi publicado nesta worktree.`;
    case 'models_available':
      return diagnostic.gpt6LunaMediumAvailable
        ? `OpenCode QA: ${diagnostic.connectedTextModelCount} modelo(s) de texto conectado(s); GPT-6 Luna/Medium está disponível.`
        : `OpenCode QA: ${diagnostic.connectedTextModelCount} modelo(s) de texto conectado(s); GPT-6 Luna/Medium não consta no catálogo.`;
  }
}

const sampleReportMessage: ChatMessage = {
  id: 'visual-test-only-ai-response',
  role: 'assistant',
  text: 'MENSAGEM FICTÍCIA DE TESTE VISUAL. Não é uma resposta real de IA nem pertence a uma sessão OpenCode.',
  time: 'teste',
};

const questionFormPreviewSession = 'ses_question_form_preview';
const questionFormPreviewMessage: ChatMessage = {
  id: 'user_question_form_preview',
  sessionId: questionFormPreviewSession,
  role: 'user',
  text: 'Revise o painel de atendimento e prepare uma proposta de melhorias.',
  time: 'prévia',
  timestamp: Date.now(),
  final: true,
};
const questionFormPreview: OpenCodePendingForm = {
  id: 'frm_question_form_preview',
  sessionID: questionFormPreviewSession,
  title: 'Configuração do painel de atendimento',
  state: 'pending',
  fields: [
    {
      key: 'layout', type: 'string', title: 'Qual layout deve ser usado?', required: true, custom: true,
      options: [
        { value: 'compact', label: 'Compacta', description: 'Mais informações visíveis ao mesmo tempo' },
        { value: 'spacious', label: 'Ampla', description: 'Mais espaço entre os controles' },
      ],
    },
    {
      key: 'sections', type: 'multiselect', title: 'Quais seções entram no resumo?', required: true, minItems: 1, custom: true,
      options: [
        { value: 'queues', label: 'Filas', description: 'Chamados aguardando atendimento' },
        { value: 'metrics', label: 'Indicadores', description: 'Volume e tempo de resposta' },
      ],
    },
  ],
};
const questionFormPreviewActivity: SessionActivity = {
  id: `form:${questionFormPreview.id}`,
  sessionId: questionFormPreviewSession,
  kind: 'tool',
  title: questionFormPreview.title,
  status: 'waiting',
  timestamp: Date.now(),
  updatedAt: Date.now(),
  tool: 'question',
  formId: questionFormPreview.id,
  form: questionFormPreview,
};

const worktreeBlockingStatuses: readonly SessionExecutionStatus[] = ['preparing', 'checking_session', 'waiting_model', 'running', 'running_tool', 'testing', 'awaiting_authorization', 'awaiting_input', 'processing', 'cancelling', 'reconnecting'];

const openAIIdentityPreviewProviders: Provider[] = [
  { id: 'openai', name: 'OpenAI', models: {} },
  { id: 'opencode-go', name: 'OpenCode Go', models: {} },
];

type ActivityPreviewMode = 'running' | 'failed' | 'completed';
interface VisualExecutionAlias {
  executionSessionId: string;
  conversationSessionId: string;
  sourceSessionId: string | null;
  sourceDirectory: string;
  executionDirectory: string;
  previewId: string;
  submissionId: string;
  requestId: string;
}

function visualExecutionAliasKey(sessionId: string, sourceDirectory: string, executionDirectory: string): string {
  return JSON.stringify([normalizedDirectory(sourceDirectory), normalizedDirectory(executionDirectory), sessionId]);
}

function findVisualExecutionAlias(
  aliases: ReadonlyMap<string, VisualExecutionAlias>,
  sessionId: string,
  directory?: string,
): VisualExecutionAlias | null {
  const matches = [...aliases.values()].filter((alias) => alias.executionSessionId === sessionId
    && (!directory || normalizedDirectory(alias.sourceDirectory) === normalizedDirectory(directory)
      || normalizedDirectory(alias.executionDirectory) === normalizedDirectory(directory)));
  return matches.length === 1 ? matches[0] ?? null : null;
}
const activityPreviewSession = 'ses_visual_preview';
const activityPreviewOperations: OperationReference[] = [
  {
    operationId: 'preview-operation-a', instanceId: 'preview-instance', kind: 'chat', requestId: 'preview-request-a',
    projectId: null, worktreeId: null, sessionId: activityPreviewSession, instance: 'project', directory: 'C:\\Projetos\\exemplo-visual',
    providerId: null, modelId: null, variant: null, agentId: null, status: 'running', monitoringReady: true,
    progress: null, lastEventTimestamp: null, startedAt: 1, finishedAt: null, error: null, result: null,
  },
  {
    operationId: 'preview-operation-b', instanceId: 'preview-instance', kind: 'chat', requestId: 'preview-request-b',
    projectId: null, worktreeId: null, sessionId: 'ses_visual_preview_b', instance: 'project', directory: 'C:\\Projetos\\api-exemplo',
    providerId: null, modelId: null, variant: null, agentId: null, status: 'preparing', monitoringReady: true,
    progress: null, lastEventTimestamp: null, startedAt: 2, finishedAt: null, error: null, result: null,
  },
];
function instructionContextKey(personal: boolean, project: string, sessionId: string | null): string {
  const normalize = (path: string) => path.replaceAll('/', '\\').replace(/\\+$/, '').toLocaleLowerCase();
  return `${personal ? 'personal' : normalize(project)}:${sessionId ?? 'no-session'}`;
}

function visualAnalysisDisplayText(text: string, analysis?: ProjectVisualAnalysis | null): string {
  if (!analysis) return text;
  return `${text}\n\n[ANÁLISE VISUAL LOCAL QWEN · ${analysis.analysisId}]\n${analysis.response}`.trim();
}

function instructionStatusMatchesContext(status: InstructionContextStatus | null, personal: boolean, project: string, sessionId: string | null): InstructionContextStatus | null {
  if (!status || status.personal !== personal) return null;
  if (status.contextKey) return status.contextKey === instructionContextKey(personal, project, sessionId) ? status : null;
  if (status.sessionId !== sessionId) return null;
  if (personal) return status;
  const normalize = (path: string) => path.replaceAll('/', '\\').replace(/\\+$/, '').toLocaleLowerCase();
  return normalize(status.selectedDirectory) === normalize(project) ? status : null;
}

function visualPreviewContextStorageKey(directory: string, sessionId: string | null): string {
  const normalized = directory.replaceAll('/', '\\').replace(/\\+$/, '').toLocaleLowerCase();
  return `normandy:visual-preview-context:${normalized}:${sessionId ?? 'no-session'}`;
}

function readVisualPreviewContext(directory: string, sessionId: string | null): string | null {
  if (!directory) return null;
  try {
    const value = localStorage.getItem(visualPreviewContextStorageKey(directory, sessionId));
    return value && /^[a-zA-Z0-9_-]{1,160}$/.test(value) ? value : null;
  } catch { return null; }
}

function makeActivityPreview(mode: ActivityPreviewMode): SessionActivity[] {
  const timestamp = Date.now();
  return [
    { id: 'tool:preview-read', sessionId: activityPreviewSession, kind: 'tool', title: 'Lendo arquivo', status: 'completed', timestamp: timestamp - 18_000, tool: 'read', filePath: 'src/App.tsx', detail: 'Operação concluída.' },
    { id: 'shell:preview-check', sessionId: activityPreviewSession, kind: 'shell', title: mode === 'failed' ? 'Verificação de tipos' : 'Executando testes', status: mode === 'running' ? 'running' : mode === 'failed' ? 'failed' : 'completed', timestamp: timestamp - 6_000, tool: 'bash', command: mode === 'failed' ? 'npm run typecheck' : 'npm test', detail: mode === 'failed' ? 'PRÉVIA: falha sintética para revisão visual.' : mode === 'completed' ? 'PRÉVIA: 16 testes aprovados.' : undefined },
  ];
}

function makeActivityPreviewMessages(mode: ActivityPreviewMode): ChatMessage[] {
  const prompt: ChatMessage = { id: 'msg_visual_user', role: 'user', text: 'PRÉVIA VISUAL: revisar o aplicativo e executar as verificações.', time: '09:40', final: true };
  const answer = mode === 'completed'
    ? '# Relatório de prévia\n\n- Arquivos revisados\n- Vitest aprovado (exemplo)\n\n```text\nPRÉVIA — resultado fictício\n```'
    : mode === 'failed'
      ? 'PRÉVIA VISUAL: a verificação falhou (exemplo).'
      : 'PRÉVIA VISUAL: Normandy está executando testes…';
  return [prompt, { id: 'msg_visual_assistant', role: 'assistant', text: answer, time: '09:41', final: mode !== 'running', streaming: mode === 'running' }];
}

function friendlyError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function localAutonomyOutcomeMessage(outcome: LocalMirrorOutcome): string {
  switch (outcome) {
    case 'maintained': return 'Qwen3-VL decidiu manter o retrato atual; nenhuma proposta foi gerada.';
    case 'undetermined': return 'Qwen3-VL não apresentou uma decisão estética explícita; o retrato atual foi preservado.';
    case 'no_concrete_intent': return 'Qwen3-VL não registrou uma intenção estética concreta para orientar uma proposta; nenhuma imagem será gerada e o retrato atual foi preservado.';
    case 'candidate_applied': return 'Qwen confirmou a proposta e a autonomia a aplicou ao retrato atual. A versão anterior está preservada no histórico e pode ser restaurada.';
    case 'current_maintained': return 'Qwen comparou âncora, retrato atual e proposta; a decisão registrada foi manter o retrato atual. A proposta não foi aplicada.';
    case 'generation_failed': return 'A geração local do experimento falhou; a falha foi registrada e o retrato oficial foi preservado.';
    case 'reflection_only_completed': return 'Validação concluída: análise Qwen e reflexão pessoal registradas; FLUX, comparação e aplicação não foram executados.';
    case 'reflection_only_pending': return 'A avaliação Qwen foi registrada, mas a reflexão pessoal não foi concluída; FLUX, comparação e aplicação não foram executados.';
  }
}

async function captureProjectScreenshot(
  directory: string,
  url: string,
  route: string,
  page: string,
  date: string,
  phase: 'antes' | 'depois',
  interactiveAuthAuthorized = false,
): Promise<boolean> {
  try {
    await projectEnvironment.captureScreenshot(directory, url, route, page, date, phase);
    return interactiveAuthAuthorized;
  } catch (reason) {
    if (!friendlyError(reason).startsWith('AUTH_REQUIRED:')) throw reason;
    const accepted = interactiveAuthAuthorized || window.confirm(
      `A rota ${route} exige autenticação. Deseja abrir um navegador visível para entrar no site e capturar esta página? A Normandy não lê, registra nem salva suas credenciais.`,
    );
    if (!accepted) throw reason;
    await projectEnvironment.captureScreenshot(directory, url, route, page, date, phase, true);
    return true;
  }
}

function upsertChatMessage(current: ChatMessage[], incoming: ChatMessage): ChatMessage[] {
  const index = current.findIndex((message) => message.id === incoming.id);
  if (index < 0) return [...current, incoming];
  const updated = [...current];
  const existing = updated[index]!;
  updated[index] = {
    ...existing,
    ...incoming,
    attachments: incoming.attachments?.length ? incoming.attachments : existing.attachments,
  };
  return updated;
}

interface CompletedConversationResponse {
  sessionId: string;
  userMessageId?: string;
  assistantMessageId?: string;
  text: string;
  attachments: ChatAttachment[];
}

interface MobileSendTarget {
  instance: 'project' | 'personal';
  projectId: string | null;
  worktreeId: string | null;
  directory: string;
  sessionId: string;
  modelProviderId: string;
  modelId: string;
  modelVariant: string | null;
  deviceSelection?: boolean;
}

function mobileTargetMatches(expected: MobileSendTarget, current: MobileSendTarget | null): boolean {
  return Boolean(current
    && current.instance === expected.instance
    && current.projectId === expected.projectId
    && current.worktreeId === expected.worktreeId
    && normalizedDirectory(current.directory) === normalizedDirectory(expected.directory)
    && current.sessionId === expected.sessionId
    && current.modelProviderId === expected.modelProviderId
    && current.modelId === expected.modelId
    && current.modelVariant === expected.modelVariant);
}

function mobileSnapshotMatchesTarget(snapshot: MobileBridgeContextSnapshot, target: MobileSendTarget): boolean {
  return snapshot.instance === target.instance
    && snapshot.projectId === target.projectId
    && snapshot.worktreeId === target.worktreeId
    && snapshot.sessionId === target.sessionId
    && snapshot.modelProviderId === target.modelProviderId
    && snapshot.modelId === target.modelId
    && snapshot.modelVariant === target.modelVariant;
}

function mobileCatalogTargetKey(projectId: string, worktreeId: string, sessionId: string): string {
  return JSON.stringify([projectId, worktreeId, sessionId]);
}

function App() {
  const [startupView] = useState(() => readStartupView());
  const nativeTestProject = import.meta.env.DEV
    ? new URLSearchParams(window.location.search).get('native-test-project')?.trim()
    : undefined;
  const nativeTestWorktreeSync = import.meta.env.DEV
    && new URLSearchParams(window.location.search).get('native-test-worktree-sync') === '1';
  const isReportVisualPreview = import.meta.env.DEV && new URLSearchParams(window.location.search).get('visual-test') === 'ai-report';
  const isReportDialogPreview = isReportVisualPreview && new URLSearchParams(window.location.search).get('report-dialog') === '1';
  const isOpenAIIdentityVisualPreview = import.meta.env.DEV && new URLSearchParams(window.location.search).get('visual-test') === 'openai-identity';
  const activityPreviewRequested = import.meta.env.DEV && new URLSearchParams(window.location.search).get('visual-test') === 'activity-monitor';
  const taskContinuationPreviewRequested = import.meta.env.DEV && new URLSearchParams(window.location.search).get('visual-test') === 'task-continuation';
  const sessionMenuPreview = import.meta.env.DEV && new URLSearchParams(window.location.search).get('visual-test') === 'session-menu';
  const instructionsPreview = import.meta.env.DEV && new URLSearchParams(window.location.search).get('visual-test') === 'project-instructions';
  const personalityPreview = import.meta.env.DEV && new URLSearchParams(window.location.search).get('visual-test') === 'personal-personality';
  const questionFormPreviewRequested = import.meta.env.DEV && new URLSearchParams(window.location.search).get('visual-test') === 'question-form';
  const projectTabsPreviewRequested = import.meta.env.DEV && new URLSearchParams(window.location.search).get('visual-test') === 'project-tabs';
  const activityPreviewMode: ActivityPreviewMode = (activityPreviewRequested || taskContinuationPreviewRequested) && ['running', 'failed', 'completed'].includes(new URLSearchParams(window.location.search).get('activity-state') ?? '')
    ? new URLSearchParams(window.location.search).get('activity-state') as ActivityPreviewMode
    : taskContinuationPreviewRequested ? 'completed' : 'running';
  const isActivityVisualPreview = activityPreviewRequested || taskContinuationPreviewRequested;
  const webPreviewRequested = !isTauri() || isActivityVisualPreview || sessionMenuPreview || instructionsPreview || personalityPreview || questionFormPreviewRequested || projectTabsPreviewRequested;
  const [connection, setConnection] = useState<ConnectionState>(() => webPreviewRequested ? 'web_preview' : 'checking');
  const [personalConnection, setPersonalConnection] = useState<ConnectionState>(() => webPreviewRequested || isReportVisualPreview || isOpenAIIdentityVisualPreview ? 'web_preview' : 'checking');
  const [personalVersion, setPersonalVersion] = useState<string | null>(null);
  const [personalEndpoint, setPersonalEndpoint] = useState<string | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  const [questionFormsSupported, setQuestionFormsSupported] = useState(questionFormPreviewRequested);
  const [projectRoot, setProjectRoot] = useState(() => nativeTestProject || (isActivityVisualPreview || sessionMenuPreview || instructionsPreview || questionFormPreviewRequested || projectTabsPreviewRequested ? 'C:\\Projetos\\exemplo-visual' : ''));
  const [selectedWorktreeDirectory, setSelectedWorktreeDirectory] = useState<string | null>(null);
  const [projectRegistrySnapshot, setProjectRegistrySnapshot] = useState<ProjectRegistrySnapshot | null>(() => projectTabsPreviewRequested ? (() => {
    const projects = [
      { id: 'preview-project-a', name: 'painel-atendimento', directory: 'C:\\Projetos\\painel-atendimento', selectedWorktreeId: 'preview-worktree-a', alternateDirectories: [], worktrees: [{ id: 'preview-worktree-a', directory: 'C:\\Projetos\\painel-atendimento', gitCommonDirectory: null, selectedSessionId: null }], metadata: {}, createdAt: 1, updatedAt: 1 },
      { id: 'preview-project-b', name: 'api-pedidos', directory: 'C:\\Projetos\\api-pedidos', selectedWorktreeId: 'preview-worktree-b', alternateDirectories: [], worktrees: [{ id: 'preview-worktree-b', directory: 'C:\\Projetos\\api-pedidos', gitCommonDirectory: null, selectedSessionId: null }], metadata: {}, createdAt: 2, updatedAt: 2 },
      { id: 'preview-project-c', name: 'site-institucional', directory: 'C:\\Projetos\\site-institucional', selectedWorktreeId: 'preview-worktree-c', alternateDirectories: [], worktrees: [{ id: 'preview-worktree-c', directory: 'C:\\Projetos\\site-institucional', gitCommonDirectory: null, selectedSessionId: null }], metadata: {}, createdAt: 3, updatedAt: 3 },
    ];
    return {
      schemaVersion: 1,
      projects,
      openProjectIds: projects.map((item) => item.id),
      openProjectTabs: projects.map((item) => ({ projectId: item.id, worktreeId: item.selectedWorktreeId })),
      selectedProjectId: projects[0]?.id ?? null,
      selectedWorktreeId: projects[0]?.selectedWorktreeId ?? null,
      availability: projects.map((item) => ({ projectId: item.id, available: true, moved: false, directory: item.directory })),
    };
  })() : null);
  const [projectRegistryBusy, setProjectRegistryBusy] = useState(false);
  const [projectRegistryError, setProjectRegistryError] = useState<string | null>(null);
  const [activeSection, setActiveSection] = useState<WorkspaceSection>(() => startupView?.section ?? 'chat');
  const project = selectedWorktreeDirectory ?? projectRoot;
  const [personalMode, setPersonalMode] = useState(() => nativeTestProject ? false : startupView?.profile === 'personal'
    || (!startupView && !(isActivityVisualPreview || sessionMenuPreview || instructionsPreview || questionFormPreviewRequested || projectTabsPreviewRequested || isOpenAIIdentityVisualPreview)));
  const [startupReady, setStartupReady] = useState(() => !isTauri() || Boolean(nativeTestProject));
  const workspaceContext: WorkspaceContext = useMemo(() => {
    const selectedProjectId = projectRegistrySnapshot?.selectedProjectId ?? null;
    const selectedProjectRecord = selectedProjectId
      ? projectRegistrySnapshot?.projects.find((item) => item.id === selectedProjectId)
      : undefined;
    return {
      instance: personalMode ? 'personal' : 'project',
      projectId: personalMode ? null : selectedProjectId,
      worktreeId: personalMode ? null : selectedProjectRecord?.selectedWorktreeId ?? null,
      directory: personalMode ? '' : project,
    };
  }, [personalMode, project, projectRegistrySnapshot]);
  const workspaceKey = workspaceContextKey(workspaceContext);
  const [hydratedWorkspaceKey, setHydratedWorkspaceKey] = useState<string | null>(workspaceKey);
  const [workspaceRevision, setWorkspaceRevision] = useState(0);
  useEffect(() => workspaceStateStore.subscribeContext(workspaceContext, () => setWorkspaceRevision((revision) => revision + 1)), [workspaceContext, workspaceKey]);
  const workspaceState = useMemo(() => workspaceStateStore.getSummary(workspaceContext), [workspaceContext, workspaceRevision]);
  const [sessions, setSessions] = useState<OpenCodeSession[]>(() => sessionMenuPreview ? [{ id: 'ses_visual_preview', title: 'Sessão de prévia do menu' }] : []);
  const [personalSessions, setPersonalSessions] = useState<OpenCodeSession[]>([]);
  const [sessionStatusRefreshNonce, setSessionStatusRefreshNonce] = useState(0);
  const [sessionId, setSessionId] = useState<string | null>(() => isActivityVisualPreview ? activityPreviewSession : questionFormPreviewRequested ? questionFormPreviewSession : null);
  const workspaceSessionState = useMemo(() => workspaceStateStore.getForSession(workspaceContext, sessionId)
    .sessionStates[sessionId ?? '__draft__'] ?? emptyWorkspaceSessionState(), [workspaceContext, sessionId, workspaceRevision]);
  const [activityPreviewSelectedOperationId, setActivityPreviewSelectedOperationId] = useState(activityPreviewOperations[0]?.operationId ?? null);
  const [pendingOperationNavigationId, setPendingOperationNavigationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>(() => isActivityVisualPreview ? makeActivityPreviewMessages(activityPreviewMode) : questionFormPreviewRequested ? [questionFormPreviewMessage] : isReportVisualPreview ? [sampleReportMessage] : []);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const [sending, setSending] = useState(() => (isActivityVisualPreview && activityPreviewMode === 'running') || questionFormPreviewRequested);
  const [canAbortSession, setCanAbortSession] = useState(questionFormPreviewRequested);
  const [error, setError] = useState<string | null>(() => isActivityVisualPreview && activityPreviewMode === 'failed' ? 'PRÉVIA VISUAL — erro sintético de teste.' : null);
  const [serverEndpoint, setServerEndpoint] = useState<string | null>(null);
  const [otherOpenCodeInstance, setOtherOpenCodeInstance] = useState(false);
  const [structuredPlanning, setStructuredPlanning] = useState<StructuredPlanningSettings>({ enabled: false, activeServerEnabled: null, restartRequired: false });
  const [settingsOpen, setSettingsOpen] = useState(isOpenAIIdentityVisualPreview);
  const [projectInstructionsOpen, setProjectInstructionsOpen] = useState(false);
  const [instructionContextStatus, setInstructionContextStatus] = useState<InstructionContextStatus | null>(null);
  const [personalityOpen, setPersonalityOpen] = useState(personalityPreview);
  const [mirrorOpen, setMirrorOpen] = useState(false);
  const [mirrorLoading, setMirrorLoading] = useState(false);
  const [mirrorLoadError, setMirrorLoadError] = useState<string | null>(null);
  const [mirrorAutomationNotice, setMirrorAutomationNotice] = useState<string | null>(null);
  const [mirrorState, setMirrorState] = useState<MirrorReadResult | null>(null);
  const [mirrorPortraitDataUrl, setMirrorPortraitDataUrl] = useState<string | null>(null);
  const [localMirrorGeneratorStatus, setLocalMirrorGeneratorStatus] = useState<LocalMirrorGeneratorStatus>({ configured: false, executablePath: null, message: 'Selecione o executável local FLUX.2 Klein.' });
  const [localMirrorVisionStatus, setLocalMirrorVisionStatus] = useState<LocalMirrorVisionStatus>({ configured: false, executablePath: null, message: 'Selecione llama-mtmd-cli.exe do ambiente Qwen3-VL local.' });
  const [providers, setProviders] = useState<Provider[]>(() => isOpenAIIdentityVisualPreview ? openAIIdentityPreviewProviders : []);
  const [personalProviders, setPersonalProviders] = useState<Provider[]>([]);
  const [personalConnectedProviders, setPersonalConnectedProviders] = useState<string[]>([]);
  const [personalProviderAuthMethods, setPersonalProviderAuthMethods] = useState<Record<string, ProviderAuthMethod[]>>({});
  const [personalProviderAccounts, setPersonalProviderAccounts] = useState<Record<string, ProviderAccount[]>>({});
  const [personalImageGenerators, setPersonalImageGenerators] = useState<ImageGeneratorSelection[]>([]);
  const [personalImageGeneratorCatalog, setPersonalImageGeneratorCatalog] = useState<MirrorImageGeneratorCatalog | null>(null);
  const [personalImageGeneratorCatalogError, setPersonalImageGeneratorCatalogError] = useState<string | null>(null);
  const [personalNvidiaCatalog, setPersonalNvidiaCatalog] = useState<PersonalProviderCatalogState>({ connected: false, registryModelIds: [], configuredModelIds: [] });
  const [connectedProviders, setConnectedProviders] = useState<string[]>(() => isOpenAIIdentityVisualPreview ? ['openai', 'opencode-go'] : []);
  const [providerAuthMethods, setProviderAuthMethods] = useState<Record<string, ProviderAuthMethod[]>>((): Record<string, ProviderAuthMethod[]> => isOpenAIIdentityVisualPreview
    ? { openai: [{ type: 'oauth', label: 'ChatGPT Pro/Plus (browser)' }] as ProviderAuthMethod[] }
    : {});
  const [providerAccounts, setProviderAccounts] = useState<Record<string, ProviderAccount[]>>({});
  const [defaultModel, setDefaultModelState] = useState<ModelSelection | null>(() => projectDefaultModel(null));
  const [personalDefaultModel, setPersonalDefaultModel] = useState<ModelSelection | null>(null);
  const [selectedModels, setSelectedModels] = useState<Record<string, ModelSelection>>({});
  const [personalSelectedModels, setPersonalSelectedModels] = useState<Record<string, ModelSelection>>({});
  const [workspaceDefaultModels, setWorkspaceDefaultModels] = useState<Record<string, ModelSelection | null>>({});
  const setDefaultModel = useCallback((model: ModelSelection | null) => {
    setDefaultModelState((current) => sameModelSelection(current, model) ? current : model);
    setWorkspaceDefaultModels((current) => Object.prototype.hasOwnProperty.call(current, workspaceKey)
      && sameModelSelection(current[workspaceKey], model)
      ? current
      : { ...current, [workspaceKey]: model });
    if (!sameModelSelection(workspaceStateStore.get(workspaceContext).defaultModel, model)) {
      workspaceStateStore.patchWorkspace(workspaceContext, { defaultModel: model });
    }
  }, [workspaceContext, workspaceKey]);
  const [activitiesBySession, setActivitiesBySession] = useState<Record<string, SessionActivity[]>>((): Record<string, SessionActivity[]> => isActivityVisualPreview ? { [sessionActivityKey('project', activityPreviewSession, project)]: makeActivityPreview(activityPreviewMode) } : questionFormPreviewRequested ? { [sessionActivityKey('project', questionFormPreviewSession, project)]: [questionFormPreviewActivity] } : {});
  const activitiesBySessionRef = useRef(activitiesBySession);
  activitiesBySessionRef.current = activitiesBySession;
  const [activityDismissalsBySession, setActivityDismissalsBySession] = useState<Record<string, ActivityDismissal[]>>({});
  const [conclusionsBySession, setConclusionsBySession] = useState<Record<string, TaskConclusion[]>>({});
  const [taskProgressBySession, setTaskProgressBySession] = useState<Record<string, TaskProgressSnapshot>>(() => taskContinuationPreviewRequested ? {
    [sessionActivityKey('project', activityPreviewSession, project)]: {
      taskId: 'user_task_preview', requestId: 'user_turn_preview', since: Date.now() - 120_000, updatedAt: Date.now(),
      source: 'todowrite', terminalOutcome: 'succeeded',
      steps: [
        { content: 'Inspecionar o projeto', status: 'completed' },
        { content: 'Implementar a alteração', status: 'completed' },
        { content: 'Executar verificações pendentes', status: 'pending' },
        { content: 'Revisar o resultado e relatar', status: 'pending' },
      ],
    },
  } : {});
  const [executionStatus, setExecutionStatus] = useState<SessionExecutionStatus>(() => isActivityVisualPreview ? activityPreviewMode === 'running' ? 'testing' : activityPreviewMode : questionFormPreviewRequested ? 'awaiting_input' : 'idle');
  const [executionError, setExecutionError] = useState<string | null>(null);
  const [visualPreviewState, setVisualPreview] = useState<VisualPreviewRecord | null>(null);
  const [visualPreviewHistory, setVisualPreviewHistory] = useState<VisualPreviewRecord[]>([]);
  const [visualPreviewClosed, setVisualPreviewClosed] = useState(false);
  const [visualPreviewBusy, setVisualPreviewBusy] = useState(false);
  const [visualPreviewDraft, setVisualPreviewDraft] = useState<string | null>(null);
  const [preparedProjectVisualAnalysis, setPreparedProjectVisualAnalysis] = useState<{ analysis: ProjectVisualAnalysis; attachments: ChatAttachment[] } | null>(null);
  const workMode = workspaceState.workMode;
  const setWorkMode = useCallback((mode: ChatWorkMode) => {
    workspaceStateStore.patchWorkspace(workspaceContext, { workMode: mode });
  }, [workspaceContext]);
  const [visualTaskReferences, setVisualTaskReferences] = useState<{ directory: string; sourceSessionId: string | null; contextSessionId: string; attachments: ChatAttachment[] } | null>(null);
  const worktreeSwitchLocked = sending || visualPreviewBusy || worktreeBlockingStatuses.includes(executionStatus)
    || Boolean(sessionId && isSessionRunning(sessionId))
    || Boolean(visualPreviewState && !visualPreviewState.applied);
  const currentVisualPreviewContext = !personalMode && project ? readVisualPreviewContext(project, sessionId) : null;
  const eligibleVisualPreview = workMode === 'visual' && visualPreviewState && !visualPreviewClosed && !visualPreviewState.applied
    && isCurrentVisualPreviewContext(currentVisualPreviewContext, visualPreviewState.contextSessionId)
    ? visualPreviewState
    : null;
  const recoveredVisualReferences = eligibleVisualPreview
    ? [...messages].reverse().find((message) => message.role === 'user'
        && (message.timestamp ?? 0) <= eligibleVisualPreview.generatedAt
        && message.attachments?.some((attachment) => attachment.mime.startsWith('image/')
          && (attachment.usage === 'visual_reference' || attachment.role !== null)))?.attachments?.filter((attachment) => attachment.mime.startsWith('image/')
        && (attachment.usage === 'visual_reference' || attachment.role !== null)) ?? []
    : [];
  const visualPreview = eligibleVisualPreview
    ? {
        ...eligibleVisualPreview,
        referenceAttachments: eligibleVisualPreview.referenceAttachments
          ?? (visualTaskReferences?.directory === project && visualTaskReferences.contextSessionId === eligibleVisualPreview.contextSessionId
            ? visualTaskReferences.attachments
            : recoveredVisualReferences),
      }
    : null;
  const visualAnalysisScopeRef = useRef({ project, sessionId, personalMode });
  visualAnalysisScopeRef.current = { project, sessionId, personalMode };
  const visibleVisualPreviewRef = useRef(visualPreview);
  visibleVisualPreviewRef.current = visualPreview;
  useEffect(() => { setPreparedProjectVisualAnalysis(null); }, [personalMode, project, sessionId]);
  const [lastEventBySession, setLastEventBySession] = useState<Record<string, { eventType: string; timestamp: number }>>({});
  const [streamConnectionBySession, setStreamConnectionBySession] = useState<Record<string, 'connected' | 'reconnecting'>>({});
  const [permissionBusyId, setPermissionBusyId] = useState<string | null>(null);
  const activeSessionRef = useRef<string | null>(null);
  const taskContinuationAuthorizationHandlerRef = useRef<((event: Event) => void) | null>(null);
  const restoredProjectSessionsRef = useRef(new Set<string>());
  const reconciledUnconfirmedOperationsRef = useRef(new Set<string>());
  const activeInstanceRef = useRef<'project' | 'personal'>('personal');
  const projectRef = useRef(project);
  const projectRegistrySnapshotRef = useRef(projectRegistrySnapshot);
  projectRegistrySnapshotRef.current = projectRegistrySnapshot;
  const worktreeSwitchRevisionRef = useRef(0);
  const operationNavigationInFlightRef = useRef<string | null>(null);
  const cancelRequestedSessionsRef = useRef<Set<string>>(new Set());
  const cancelledSessionsRef = useRef<Set<string>>(new Set());
  const failedSessionsRef = useRef<Set<string>>(new Set());
  const interruptedSessionsRef = useRef<Set<string>>(new Set());
  const taskProgressRequestLifecycleRef = useRef(new Map<string, { requestId?: string; startedAt: number }>());
  const automaticScreenshotRequestsRef = useRef(new Set<string>());
  const reconnectHistoryRevisionRef = useRef(new Map<string, number>());
  const taskConclusionRefreshRevisionRef = useRef(new Map<string, number>());
  const sessionFailureMessagesRef = useRef<Map<string, string>>(new Map());
  const inFlightSessionsRef = useRef<Set<string>>(new Set());
  const pendingAutomaticContinuationKeysRef = useRef(new Set<string>());
  const sendGatesRef = useRef(new Map<string, ReturnType<typeof createSingleFlightGate>>());
  const activeOperationReleasesRef = useRef(new Map<string, () => void>());
  useEffect(() => {
    if (activeSection !== 'chat' || personalMode || hydratedWorkspaceKey !== workspaceKey
      || connection !== 'connected' || !workspaceContextMatchesVisibleSelection(workspaceContext)
      || workspaceState.selectedSessionId === sessionId) return;
    const selectedSessionId = workspaceState.selectedSessionId;
    if (selectedSessionId) {
      void loadSession(selectedSessionId);
      return;
    }
    activeSessionRef.current = null;
    setSessionId(null);
    setMessages([]);
    setSending(false);
    setCanAbortSession(false);
    setExecutionStatus('idle');
    setExecutionError(null);
    setError(null);
  }, [activeSection, personalMode, connection, hydratedWorkspaceKey, workspaceKey, workspaceContext, workspaceState.selectedSessionId, sessionId]);
  const operationHistoryChecksInFlightRef = useRef(new Set<string>());
  const pendingChatSubmissionRef = useRef(new Map<string, { sessionId: string; acknowledge: () => void }>());
  const pendingVisualSubmissionRef = useRef(new Map<string, { submissionId: string; operationId: string; previewId?: string; executionSessionId?: string; sourceSessionId: string | null; conversationSessionId: string | null; sourceDirectory: string; contextSessionId: string; userMessageId: string; targeted: boolean; slotIndex: number | null; accepted: boolean; acknowledge: () => void; complete: () => void }>());
  const visualExecutionAliasesRef = useRef(new Map<string, VisualExecutionAlias>());
  const abortRequestsRef = useRef<Map<string, Promise<boolean>>>(new Map());
  const unsupportedQuestionObservedAtRef = useRef(new Map<string, number>());
  const rememberRuntimeEventRef = useRef(dedupeRuntimeEvents());
  const questionFormsSupportedRef = useRef(false);
  questionFormsSupportedRef.current = questionFormsSupported;
  const questionFormRequestsRef = useRef(new Set<string>());
  const resolvedQuestionFormsBySessionRef = useRef(new Set<string>());
  const instructionStatusRequestRef = useRef(0);
  const textStreamSourceByMessageRef = useRef<Map<string, string>>(new Map());
  const eventListenerReadyRef = useRef<Promise<void>>(Promise.resolve());
  const explicitWorkspaceModel = Object.prototype.hasOwnProperty.call(workspaceDefaultModels, workspaceKey)
    ? workspaceDefaultModels[workspaceKey]
    : workspaceState.defaultModel;
  const contextualDefaultModel = useMemo(
    () => projectDefaultModel(explicitWorkspaceModel),
    [explicitWorkspaceModel],
  );
  const selectedModel = personalMode
    ? sessionId ? personalSelectedModels[sessionId] ?? personalDefaultModel : personalDefaultModel
    : sessionId ? selectedModels[workspaceSessionKey(workspaceContext, sessionId)] ?? workspaceSessionState.selectedModel ?? contextualDefaultModel : contextualDefaultModel;
  const mobileBridgeContextRef = useRef<MobileBridgeContextInput | null>(null);
  const mobileSendTargetRef = useRef<MobileSendTarget | null>(null);
  const mobileCatalogTargetsRef = useRef(new Map<string, MobileBridgeCatalogTargetInput>());
  const [mobileModelCatalogDiagnostic, setMobileModelCatalogDiagnostic] = useState<string | null>(null);
  const [workspaceSlotsRevision, setWorkspaceSlotsRevision] = useState(0);
  const mobileCatalogPublishRevisionRef = useRef(0);
  const mobileCatalogPublishQueueRef = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => workspaceSlotsStore.subscribe(() => setWorkspaceSlotsRevision((revision) => revision + 1)), []);
  const mobileSendTargetForSnapshot = async (snapshot: MobileBridgeContextSnapshot): Promise<{ mobileTarget: MobileSendTarget; sendTarget: SendCellTarget } | null> => {
    if (snapshot.instance !== 'project' || !snapshot.canSubmit || !snapshot.projectId || !snapshot.worktreeId || !snapshot.sessionId) return null;
    const projectRecord = projectRegistrySnapshotRef.current?.projects.find((item) => item.id === snapshot.projectId);
    const worktree = projectRecord?.worktrees.find((item) => item.id === snapshot.worktreeId);
    const model = mobileModelSelectionFromTarget(snapshot);
    const published = mobileCatalogTargetsRef.current.get(mobileCatalogTargetKey(snapshot.projectId, snapshot.worktreeId, snapshot.sessionId));
    if (!worktree || !model || (published
      && normalizedDirectory(worktree.directory) !== normalizedDirectory(published.directory))) return null;
    if (!published) {
      const realSession = await openCode.sessions(worktree.directory)
        .then((items) => items.some((item) => item.id === snapshot.sessionId))
        .catch(() => false);
      if (!realSession) return null;
    }
    const providers = await openCode.providerCatalog(worktree.directory).catch(() => null);
    const provider = providers?.catalog.all.find((item) => item.id === model.providerID);
    const details = provider?.models?.[model.modelID];
    const modelReady = Boolean(providers
      && providers.catalog.connected.includes(model.providerID)
      && details?.capabilities?.input?.text === true
      && details.capabilities.output?.text !== false
      && (!model.variant || model.variant === 'default' || Object.prototype.hasOwnProperty.call(details.variants ?? {}, model.variant)));
    if (!modelReady || !details) return null;
    const modelLabel = `${provider?.name ?? model.providerID}/${details.name ?? model.modelID}${model.variant && model.variant !== 'default' ? ` · ${model.variant}` : ''}`;
    const authorizedTarget: MobileBridgeCatalogTargetInput = {
      instance: 'project',
      projectId: snapshot.projectId,
      worktreeId: snapshot.worktreeId,
      sessionId: snapshot.sessionId,
      projectLabel: snapshot.projectLabel,
      worktreeLabel: snapshot.worktreeLabel ?? worktree.directory.split(/[\\/]/).filter(Boolean).at(-1) ?? 'Worktree',
      sessionTitle: snapshot.sessionTitle ?? snapshot.sessionId,
      modelProviderId: model.providerID,
      modelId: model.modelID,
      modelVariant: model.variant ?? null,
      modelLabel,
      directory: worktree.directory,
      providerReady: true,
    };
    mobileCatalogTargetsRef.current.set(mobileCatalogTargetKey(snapshot.projectId, snapshot.worktreeId, snapshot.sessionId), authorizedTarget);
    const context: WorkspaceContext = {
      instance: 'project', projectId: snapshot.projectId, worktreeId: snapshot.worktreeId, directory: worktree.directory,
    };
    return {
      mobileTarget: {
        instance: 'project', projectId: snapshot.projectId, worktreeId: snapshot.worktreeId,
        directory: worktree.directory, sessionId: snapshot.sessionId,
        modelProviderId: model.providerID, modelId: model.modelID, modelVariant: model.variant ?? null,
        deviceSelection: true,
      },
      sendTarget: {
        slotIndex: workspaceSlotsStore.findSlotIndex(snapshot.projectId, snapshot.worktreeId) ?? -1,
        context, sessionId: snapshot.sessionId, directory: worktree.directory, personal: false, model,
      },
    };
  };
  const mobileTargetStillCurrent = (target: MobileSendTarget) => {
    if (target.deviceSelection) {
      const published = target.projectId && target.worktreeId
        ? mobileCatalogTargetsRef.current.get(mobileCatalogTargetKey(target.projectId, target.worktreeId, target.sessionId))
        : undefined;
      return Boolean(published?.providerReady
        && normalizedDirectory(published.directory) === normalizedDirectory(target.directory)
        && published.modelProviderId === target.modelProviderId
        && published.modelId === target.modelId
        && (published.modelVariant ?? null) === (target.modelVariant ?? null));
    }
    const current = mobileSendTargetRef.current;
    const context = mobileBridgeContextRef.current;
    return mobileTargetMatches(target, current)
      && activeSessionRef.current === target.sessionId
      && context?.connected === true
      && context.targetReady
      && context.providerReady;
  };
  const mirrorStateRef = useRef(mirrorState);
  mirrorStateRef.current = mirrorState;
  const personalModeRef = useRef(personalMode);
  personalModeRef.current = personalMode;
  const sendingRef = useRef(sending);
  sendingRef.current = sending;
  const localMirrorCommandInFlightRef = useRef(false);
  const localAutonomyCycleInFlightRef = useRef(false);
  const reflectionOnlyValidationUsedRef = useRef(false);
  const localAutonomySessionAttemptsRef = useRef(0);
  const localAutonomyLimitNoticeRef = useRef<number | null>(null);
  const localAutonomyCycleRef = useRef<((portraitVersionId: string) => Promise<LocalMirrorOutcome>) | null>(null);
  const lastWorkspaceKeyRef = useRef(workspaceKey);

  function workspaceContextMatchesVisibleSelection(context: WorkspaceContext): boolean {
    if (context.instance === 'personal') return personalMode;
    if (personalMode) return false;
    const selectedProjectId = projectRegistrySnapshot?.selectedProjectId ?? null;
    const selectedProject = selectedProjectId
      ? projectRegistrySnapshot?.projects.find((item) => item.id === selectedProjectId)
      : undefined;
    return context.projectId === selectedProjectId
      && context.worktreeId === (selectedProject?.selectedWorktreeId ?? null)
      && normalizedDirectory(context.directory) === normalizedDirectory(project);
  }

  function persistVisibleWorkspaceState(): void {
    if (activeSection === 'chat' && !personalMode) return;
    if (hydratedWorkspaceKey !== workspaceKey || !workspaceContextMatchesVisibleSelection(workspaceContext)) return;
    workspaceStateStore.patchWorkspace(workspaceContext, {
      sessions: personalMode ? personalSessions : sessions,
      selectedSessionId: sessionId,
      defaultModel: personalMode ? personalDefaultModel : contextualDefaultModel,
    });
    const stateSessionId = sessionId ?? '__draft__';
    const activityKey = sessionId ? sessionActivityKey(personalMode ? 'personal' : 'project', sessionId, project) : '';
    workspaceStateStore.patchSession(workspaceContext, stateSessionId, {
      messages: sessionId ? messages : [],
      selectedModel,
      executionStatus,
      executionError,
      error,
      sending,
      canCancel: canAbortSession,
      cancelRequested: sessionId ? cancelRequestedSessionsRef.current.has(workspaceSessionKey(workspaceContext, sessionId)) : false,
      activities: activityKey ? activitiesBySession[activityKey] ?? [] : [],
      taskProgress: activityKey ? taskProgressBySession[activityKey] ?? null : null,
    });
  }

  function workspaceContextForDirectory(directory: string, instance: 'project' | 'personal' = 'project'): WorkspaceContext {
    if (instance === 'personal') return { instance, projectId: null, worktreeId: null, directory: '' };
    return projectWorkspaceContextForDirectory(projectRegistrySnapshotRef.current, directory);
  }

  function workspaceSlotKeepsSession(context: WorkspaceContext, targetSessionId: string): boolean {
    const assignedToCard = workspaceSlotsStore.get().slots.some((slot) => {
      if (!slot || slot.sessionId !== targetSessionId || slot.projectId !== context.projectId || slot.worktreeId !== context.worktreeId) return false;
      const projectRecord = projectRegistrySnapshotRef.current?.projects.find((item) => item.id === slot.projectId);
      const worktree = projectRecord?.worktrees.find((item) => item.id === slot.worktreeId);
      return Boolean(worktree && normalizedDirectory(worktree.directory) === normalizedDirectory(context.directory));
    });
    return assignedToCard || Boolean(taskCoordinator.getOperationForSession(context, targetSessionId));
  }

  useLayoutEffect(() => {
    if (lastWorkspaceKeyRef.current === workspaceKey) return;
    lastWorkspaceKeyRef.current = workspaceKey;
    setHydratedWorkspaceKey(null);
    const restored = workspaceStateStore.get(workspaceContext);
    const restoredSessionId = restored.selectedSessionId;
    const restoredSession = restoredSessionId
      ? restored.sessionStates[restoredSessionId]
      : restored.sessionStates['__draft__'];
    setSessions(restored.sessions);
    setSessionId(restoredSessionId);
    setMessages(restoredSession?.messages ?? []);
    const restoredDefaultModel = projectDefaultModel(restored.defaultModel);
    setDefaultModel(restoredDefaultModel);
    setWorkspaceDefaultModels((current) => ({ ...current, [workspaceKey]: restoredDefaultModel }));
    setExecutionStatus(restoredSession?.executionStatus ?? 'idle');
    setExecutionError(restoredSession?.executionError ?? null);
    setError(restoredSession?.error ?? null);
    setSending(false);
    setCanAbortSession(restoredSession?.canCancel ?? false);
    if (restoredSessionId) {
      const activityKey = sessionActivityKey(personalMode ? 'personal' : 'project', restoredSessionId, project);
      setActivitiesBySession((current) => ({ ...current, [activityKey]: restoredSession?.activities ?? [] }));
      setTaskProgressBySession((current) => ({ ...current, [activityKey]: restoredSession?.taskProgress ?? { steps: [], since: 0, updatedAt: null } }));
      setStreamConnectionBySession((current) => ({
        ...current,
        [activityKey]: taskCoordinator.getOperationForSession(workspaceContext, restoredSessionId)?.monitoringReady ? 'connected' : 'reconnecting',
      }));
    }
    activeSessionRef.current = restoredSessionId;
    activeInstanceRef.current = personalMode ? 'personal' : 'project';
  }, [personalMode, workspaceContext, workspaceKey, project]);

  useLayoutEffect(() => {
    if (hydratedWorkspaceKey === null && lastWorkspaceKeyRef.current === workspaceKey) {
      setHydratedWorkspaceKey(workspaceKey);
    }
  }, [hydratedWorkspaceKey, workspaceKey]);

  useEffect(() => {
    if (!startupReady || hydratedWorkspaceKey !== workspaceKey || !workspaceContextMatchesVisibleSelection(workspaceContext)) return;
    persistVisibleWorkspaceState();
  }, [workspaceKey, personalMode, sessions, personalSessions, sessionId, messages, selectedModel, contextualDefaultModel,
    executionStatus, executionError, error, sending, canAbortSession, activitiesBySession, taskProgressBySession, project, hydratedWorkspaceKey, startupReady]);

  useEffect(() => { activeSessionRef.current = sessionId; activeInstanceRef.current = personalMode ? 'personal' : 'project'; }, [sessionId, personalMode]);
  useEffect(() => { projectRef.current = project; }, [project]);
  useEffect(() => { worktreeSwitchRevisionRef.current += 1; }, [projectRoot, personalMode]);
  useEffect(() => { setVisualTaskReferences(null); }, [project, sessionId, personalMode]);
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    setProjectRegistryBusy(true);
    void projectRegistry.get().then(async (snapshot) => {
      if (!active) return;
      setProjectRegistrySnapshot(snapshot);
      if (nativeTestProject) return;
      let currentSnapshot = snapshot;
      if (snapshot.selectedProjectId) {
        try {
          currentSnapshot = await projectRegistry.syncWorktrees(snapshot.selectedProjectId);
          if (!active) return;
          setProjectRegistrySnapshot(currentSnapshot);
        } catch (reason) {
          if (active) setProjectRegistryError(`As worktrees Git do projeto não puderam ser atualizadas: ${friendlyError(reason)}`);
        }
      }
      const selectedId = currentSnapshot.selectedProjectId;
      const record = currentSnapshot.projects.find((item) => item.id === selectedId);
      const availability = currentSnapshot.availability.find((item) => item.projectId === selectedId);
      setPersonalMode(startupView ? startupView.profile === 'personal' : !(record && availability?.available));
      if (!record || !availability?.available) return;
      const worktree = record.worktrees.find((item) => item.id === record.selectedWorktreeId);
      const directory = worktree?.directory ?? availability.directory;
      setProjectRoot(directory);
      setSelectedWorktreeDirectory(null);
    }).catch((reason: unknown) => {
      if (active) setProjectRegistryError(`O catálogo de projetos não pôde ser carregado: ${friendlyError(reason)}`);
    }).finally(() => {
      if (!active) return;
      setProjectRegistryBusy(false);
      setStartupReady(true);
    });
    return () => { active = false; };
  }, [nativeTestProject, startupView]);
  useEffect(() => {
    if (!startupReady || nativeTestProject || webPreviewRequested || isReportVisualPreview || isOpenAIIdentityVisualPreview) return;
    writeStartupView({ profile: personalMode ? 'personal' : 'project', section: activeSection });
  }, [startupReady, nativeTestProject, webPreviewRequested, isReportVisualPreview, isOpenAIIdentityVisualPreview, personalMode, activeSection]);
  useEffect(() => {
    const projectId = projectRegistrySnapshot?.selectedProjectId;
    if (!isTauri() || (nativeTestProject && !nativeTestWorktreeSync) || !projectId
      || !['chat', 'project', 'sessions', 'assets'].includes(activeSection)) return;
    let active = true;
    let inFlight = false;
    const refreshAvailability = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const snapshot = await projectRegistry.syncWorktrees(projectId);
        if (active) setProjectRegistrySnapshot(snapshot);
      } catch (reason) {
        if (active) setProjectRegistryError(`A disponibilidade das worktrees não pôde ser atualizada: ${friendlyError(reason)}`);
      } finally { inFlight = false; }
    };
    void refreshAvailability();
    const timer = window.setInterval(() => { void refreshAvailability(); }, 10_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [activeSection, nativeTestProject, nativeTestWorktreeSync, projectRegistrySnapshot?.selectedProjectId]);
  useEffect(() => { publishProjectWorktreeSwitchLock(worktreeSwitchLocked); }, [worktreeSwitchLocked]);
  useEffect(() => {
    function handleWorktreeSelection(event: Event) {
      const detail = (event as CustomEvent<{ requestId?: unknown; projectDirectory?: unknown }>).detail;
      if (typeof detail?.requestId !== 'string' || typeof detail.projectDirectory !== 'string') return;
      void selectProjectWorktreeDirectory(detail.projectDirectory).then(() => {
        window.dispatchEvent(new CustomEvent(PROJECT_WORKTREE_SELECT_RESULT_EVENT, { detail: { requestId: detail.requestId } }));
      }).catch((reason: unknown) => {
        const message = friendlyError(reason);
        setError(message);
        window.dispatchEvent(new CustomEvent(PROJECT_WORKTREE_SELECT_RESULT_EVENT, { detail: { requestId: detail.requestId, error: message } }));
      });
    }
    window.addEventListener(PROJECT_WORKTREE_SELECT_EVENT, handleWorktreeSelection);
    return () => window.removeEventListener(PROJECT_WORKTREE_SELECT_EVENT, handleWorktreeSelection);
  }, [project, sessionId, personalMode, worktreeSwitchLocked]);

  useEffect(() => {
    if (!isTauri() || personalMode || !project) {
      setVisualPreview(null);
      setVisualPreviewHistory([]);
      setVisualPreviewClosed(false);
      return;
    }
    const contextSessionId = readVisualPreviewContext(project, sessionId);
    setVisualPreview(null);
    setVisualPreviewHistory([]);
    if (!contextSessionId) {
      setVisualPreview(null);
      setVisualPreviewHistory([]);
      setVisualPreviewClosed(false);
      return;
    }
    let active = true;
    void openCode.visualPreviewLoadLatest(project, contextSessionId).then((record) => {
      if (!active || !record || !isCurrentVisualPreviewContext(readVisualPreviewContext(project, sessionId), contextSessionId)) return;
      setVisualPreview(record);
      setVisualPreviewHistory((current) => current.some((item) => item.previewId === record.previewId) ? current : [...current, record]);
      setVisualPreviewClosed(false);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [project, personalMode, sessionId]);

  useLayoutEffect(() => {
    if (!visualPreviewClosed || !visualPreviewState) return;
    if (project) removeStoredVisualPreviewContext(project, sessionId);
    setVisualPreview(null);
    setVisualPreviewDraft(null);
  }, [visualPreviewClosed, visualPreviewState, project, sessionId]);

  useEffect(() => {
    setConclusionsBySession((current) => {
      let changed = false;
      const next: Record<string, TaskConclusion[]> = { ...current };
      for (const [key, conclusions] of Object.entries(current)) {
        const liveProgress = taskProgressBySession[key];
        if (!liveProgress?.requestId) continue;
        const updated = conclusions.map((conclusion) => {
          if (conclusion.requestId !== liveProgress.requestId) return conclusion;
          const progress = preferNewerTaskProgress(liveProgress, conclusion.taskProgress);
          if (progress === conclusion.taskProgress) return conclusion;
          changed = true;
          return {
            ...conclusion,
            taskProgress: progress,
            status: taskConclusionStatus(conclusion.outcome, progress, conclusion.manualCompletions, conclusion.operations.some((operation) => operation.status === 'completed')),
          };
        });
        if (updated.some((conclusion, index) => conclusion !== conclusions[index])) next[key] = updated;
      }
      return changed ? next : current;
    });
  }, [taskProgressBySession, conclusionsBySession]);

  useEffect(() => {
    void refreshInstructionContext(sessionId, personalMode, project);
  }, [project, personalMode, sessionId, connection, personalConnection]);

  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    void openCode.structuredPlanningSettings().then((settings) => {
      if (active) setStructuredPlanning(settings);
    }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!isTauri() || !sessionId || (!personalMode && !project)) return;
    const targetSessionId = sessionId;
    const targetPersonal = personalMode;
    const targetDirectory = project;
    const key = sessionActivityKey(targetPersonal ? 'personal' : 'project', targetSessionId, targetDirectory);
    const scopedSessionKey = workspaceSessionKey(workspaceContextForDirectory(targetDirectory, targetPersonal ? 'personal' : 'project'), targetSessionId);
    let active = true;
    let checking = false;
    const reconcileQuestionStatus = async () => {
      const formsProtocol = !targetPersonal && questionFormsSupportedRef.current;
      if (!active || checking || (formsProtocol && resolvedQuestionFormsBySessionRef.current.has(key))) return;
      const questions = (activitiesBySessionRef.current[key] ?? []).filter((item) => item.tool === 'question' && !item.formId && ['running', 'waiting'].includes(item.status));
      if (questions.length === 0) return;
      checking = true;
      try {
        const sessionActive = targetPersonal
          ? await openCode.personalSessionIsActive(targetSessionId)
          : await openCode.sessionIsActive(targetDirectory, targetSessionId);
        if (!active || activeSessionRef.current !== targetSessionId
          || activeInstanceRef.current !== (targetPersonal ? 'personal' : 'project')
          || (!targetPersonal && projectRef.current !== targetDirectory)) return;
        if (sessionActive) {
          const observedAt = Date.now();
          if (formsProtocol) {
            const pendingForms = await openCode.pendingForms(targetDirectory, targetSessionId);
            if (!active || activeSessionRef.current !== targetSessionId
              || activeInstanceRef.current !== 'project'
              || normalizedDirectory(projectRef.current) !== normalizedDirectory(targetDirectory)) return;
            if (pendingForms.length > 0) {
              for (const form of pendingForms) {
                const recoveredForm = { ...form, conversationSessionID: targetSessionId, conversationDirectory: targetDirectory };
                setActivitiesBySession((current) => ({
                  ...current,
                  [key]: mergeSessionActivity(current[key] ?? [], {
                    instance: 'project', sessionId: targetSessionId, directory: targetDirectory,
                    eventId: `form-watchdog-recovered:${form.id}`, eventType: 'session.form.created',
                    activityId: `form:${form.id}`, activityKind: 'tool', activityStatus: 'waiting',
                    title: form.title, tool: 'question', formId: form.id, form: recoveredForm,
                  }, targetSessionId),
                }));
              }
              return;
            }
          }
          const overdue = questions.find((question) => unsupportedQuestionExpired(unsupportedQuestionObservedAtRef.current.get(`${key}:${question.id}`) ?? observedAt, observedAt));
          for (const question of questions) {
            const questionKey = `${key}:${question.id}`;
            if (!unsupportedQuestionObservedAtRef.current.has(questionKey)) unsupportedQuestionObservedAtRef.current.set(questionKey, observedAt);
          }
          if (overdue) {
            cancelRequestedSessionsRef.current.add(scopedSessionKey);
            const cancelled = targetPersonal
              ? await openCode.personalAbortSession(targetSessionId)
              : await openCode.abortSession(targetDirectory, targetSessionId);
            if (!active || activeSessionRef.current !== targetSessionId) return;
            if (!cancelled) throw new Error('O OpenCode não confirmou o cancelamento automático da pergunta incompatível.');
            cancelledSessionsRef.current.add(scopedSessionKey);
            setActivitiesBySession((current) => ({
              ...current,
              [key]: (current[key] ?? []).map((item) => questions.some((question) => question.id === item.id)
                ? { ...item, status: 'interrupted', title: 'Pergunta incompatível · execução cancelada', updatedAt: observedAt }
                : item),
            }));
            setCanAbortSession(false);
            setExecutionStatus('cancelled');
            setExecutionError(formsProtocol
              ? 'O OpenCode declarou suporte a Forms, mas não há formulário pendente associado à chamada question. A execução foi interrompida após 2 minutos para evitar uma sessão presa; o histórico foi preservado.'
              : 'A versão do OpenCode não oferece resposta oficial à ferramenta question. A execução foi cancelada após 2 minutos para não deixar a sessão presa; o histórico foi preservado. Envie sua resposta como uma nova mensagem nesta mesma sessão para continuar.');
            return;
          }
          setActivitiesBySession((current) => ({
            ...current,
            [key]: (current[key] ?? []).map((item) => questions.some((question) => question.id === item.id)
              ? reconcileQuestionActivity(item, true, observedAt)
              : item),
          }));
          setCanAbortSession(true);
          setExecutionStatus((current) => current === 'awaiting_authorization' ? current : 'running_tool');
          return;
        }

        for (const question of questions) unsupportedQuestionObservedAtRef.current.delete(`${key}:${question.id}`);

        const history = targetPersonal
          ? await openCode.personalActivityHistory(targetSessionId)
          : await openCode.activityHistory(targetDirectory, targetSessionId);
        if (!active || activeSessionRef.current !== targetSessionId) return;
        const updates = history.filter((event) => event.activityKind === 'tool'
          && event.tool === 'question'
          && questions.some((question) => question.id === event.activityId));
        const observedAt = Date.now();
        setActivitiesBySession((current) => {
          let next = current[key] ?? [];
          for (const event of updates) next = mergeSessionActivity(next, event, targetSessionId);
          next = next.map((item) => questions.some((question) => question.id === item.id)
            ? reconcileQuestionActivity(item, false, observedAt)
            : item);
          return { ...current, [key]: next };
        });
        setCanAbortSession(false);
        setExecutionStatus('interrupted');
        setExecutionError('O OpenCode confirma que a sessão está inativa, mas não publicou um resultado de resposta para a ferramenta question. A pergunta não foi respondida nem a tarefa reenviada.');
      } catch (reason) {
        if (active && activeSessionRef.current === targetSessionId) {
          setExecutionError(formsProtocol
            ? `O estado do formulário pendente não pôde ser reconciliado com a sessão ativa. ${friendlyError(reason)}`
            : `A ferramenta question continua sem protocolo de resposta documentado e o estado ativo da sessão não pôde ser confirmado. ${friendlyError(reason)}`);
        }
      } finally {
        checking = false;
      }
    };
    void reconcileQuestionStatus();
    const timer = window.setInterval(() => { void reconcileQuestionStatus(); }, 8_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [project, personalMode, sessionId]);

  taskContinuationAuthorizationHandlerRef.current = (event: Event) => {
    const detail = (event as CustomEvent<TaskContinuationAuthorizationRequest>).detail;
    if (!detail || detail.sessionId !== activeSessionRef.current || !detail.taskId) return;
    const personal = activeInstanceRef.current === 'personal';
    const directory = personal ? '' : projectRef.current ?? '';
    if (!personal && !directory) return;
    const scope = continuationScopeFor(detail.sessionId, personal, directory, detail.taskId);
    const authorization = setTaskContinuationAuthorization(scope, detail.enabled);
    if (detail.enabled && !authorization) return;
    if (detail.enabled) {
      void refreshTaskConclusions(detail.sessionId, personal, directory)
        .then(({ messages, activityHistory }) => {
          considerAutomaticContinuation(detail.sessionId, personal, directory, messages, activityHistory);
        })
        .catch(() => {
          if (activeSessionRef.current === detail.sessionId) {
            setExecutionError('Não foi possível verificar o checkpoint no histórico OpenCode. A autorização foi mantida, sem novo envio.');
          }
        });
    }
  };

  useEffect(() => {
    const handleTaskContinuationAuthorization = (event: Event) => taskContinuationAuthorizationHandlerRef.current?.(event);
    window.addEventListener(TASK_CONTINUATION_AUTHORIZATION_EVENT, handleTaskContinuationAuthorization);
    return () => window.removeEventListener(TASK_CONTINUATION_AUTHORIZATION_EVENT, handleTaskContinuationAuthorization);
  }, []);

  useEffect(() => {
    if (isActivityVisualPreview || sessionMenuPreview || instructionsPreview || personalityPreview) return;
    if (!isTauri()) return;
    let cancelled = false;
    const listener = listen<OpenCodeRuntimeEvent>('opencode-runtime-event', ({ payload: incomingPayload }) => {
      const incomingInstance = incomingPayload.instance ?? 'project';
      const visualAlias = findVisualExecutionAlias(visualExecutionAliasesRef.current, incomingPayload.sessionId, incomingPayload.directory);
      const eventDirectoryForState = visualAlias?.sourceDirectory ?? incomingPayload.directory ?? (incomingInstance === 'project' ? projectRef.current : '');
      const eventWorkspace = workspaceContextForDirectory(eventDirectoryForState, incomingInstance);
      const recordedCoordinatedEvent = incomingInstance === 'personal' || eventWorkspace.projectId
        ? taskCoordinator.recordRuntimeEvent(eventWorkspace, { ...incomingPayload, ...(visualAlias ? { directory: visualAlias.sourceDirectory } : {}) })
        : null;
      const latestSessionOperation = taskCoordinator.getLatestOperationForSession(eventWorkspace, incomingPayload.sessionId);
      const requestMatchedOperation = incomingPayload.requestId
        ? taskCoordinator.getOperationForSession(eventWorkspace, incomingPayload.sessionId, incomingPayload.requestId)
        : null;
      const coordinatedEvent = recordedCoordinatedEvent ?? requestMatchedOperation
        ?? (incomingPayload.requestId ? null : latestSessionOperation);
      const operationEventIsSuperseded = Boolean(coordinatedEvent && latestSessionOperation
        && coordinatedEvent.operationId !== latestSessionOperation.operationId);
      const eventRequestId = incomingPayload.taskProgressRequestId ?? incomingPayload.requestId;
      const requestScopedEvent = incomingPayload.eventType.startsWith('session.next.')
        || incomingPayload.eventType === 'session.idle'
        || incomingPayload.eventType === 'session.error'
        || (incomingPayload.eventType === 'session.status' && incomingPayload.activityStatus === 'completed')
        || Boolean(incomingPayload.textDelta || incomingPayload.activityId || incomingPayload.taskProgress);
      const eventRequestMismatchesLatest = Boolean(latestSessionOperation && requestScopedEvent
        && (!eventRequestId || latestSessionOperation.requestId !== eventRequestId));
      const operationTerminalStatuses: OperationReference['status'][] = ['completed', 'failed', 'interrupted', 'cancelled'];
      if (coordinatedEvent && (operationTerminalStatuses.includes(coordinatedEvent.status) || coordinatedEvent.status === 'unconfirmed')) {
        presentCoordinatedOperation(eventWorkspace, coordinatedEvent);
        if (coordinatedEvent.kind === 'chat'
          && ['completed', 'failed', 'interrupted', 'unconfirmed'].includes(coordinatedEvent.status)) {
          void reconcileActiveChatOperationFromOpenCode(coordinatedEvent);
        }
      }
      if (coordinatedEvent && operationTerminalStatuses.includes(coordinatedEvent.status)
        && !taskCoordinator.isActiveFor(eventWorkspace) && incomingPayload.directory) {
        const currentlyVisible = workspaceContextKey(workspaceContextForDirectory(projectRef.current, activeInstanceRef.current)) === workspaceContextKey(eventWorkspace)
          && activeSessionRef.current === incomingPayload.sessionId;
        if (!currentlyVisible && !workspaceSlotKeepsSession(eventWorkspace, incomingPayload.sessionId)) {
          if (incomingInstance === 'personal') void openCode.personalUnwatchSession(incomingPayload.sessionId).catch(() => undefined);
          else void openCode.unwatchSession(eventWorkspace.directory, incomingPayload.sessionId).catch(() => undefined);
        }
      }
      if (!visualAlias && (incomingPayload.instance ?? 'project') !== activeInstanceRef.current) return;
      const eventForm = incomingPayload.form ? {
        ...incomingPayload.form,
        directory: incomingPayload.directory ?? projectRef.current,
        conversationSessionID: visualAlias?.conversationSessionId ?? incomingPayload.sessionId,
        conversationDirectory: visualAlias?.sourceDirectory ?? incomingPayload.directory ?? projectRef.current,
      } : undefined;
      const payload: OpenCodeRuntimeEvent = visualAlias
        ? { ...incomingPayload, sessionId: visualAlias.conversationSessionId, directory: visualAlias.sourceDirectory, ...(eventForm ? { form: eventForm } : {}) }
        : eventForm ? { ...incomingPayload, form: eventForm } : incomingPayload;
      const eventKey = `${payload.instance ?? 'project'}:${normalizedDirectory(payload.directory ?? eventDirectoryForState)}:${payload.sessionId}:${payload.eventId}`;
      if (!rememberRuntimeEventRef.current(eventKey)) return;
      const eventInstance = payload.instance ?? 'project';
      const eventDirectory = payload.directory ?? (eventInstance === 'project' ? projectRef.current : '');
      const activityKey = sessionActivityKey(eventInstance, payload.sessionId, eventDirectory);
      const eventSessionKey = workspaceSessionKey(eventWorkspace, payload.sessionId);
      if (payload.eventType === 'session.form.created') {
        resolvedQuestionFormsBySessionRef.current.delete(activityKey);
      } else if (payload.eventType === 'session.form.replied' || payload.eventType === 'session.form.cancelled') {
        resolvedQuestionFormsBySessionRef.current.add(activityKey);
      }
      const eventMatchesActiveDirectory = eventInstance !== 'project'
        || !payload.directory
        || sessionActivityKey('project', payload.sessionId, payload.directory) === sessionActivityKey('project', activeSessionRef.current ?? '', projectRef.current);
      if (payload.eventType === 'session.idle'
        && payload.sessionId === activeSessionRef.current && eventMatchesActiveDirectory
        && (cancelRequestedSessionsRef.current.has(eventSessionKey) || cancelledSessionsRef.current.has(eventSessionKey) || failedSessionsRef.current.has(eventSessionKey))) return;
      if (payload.eventType === 'session.next.text.started' && payload.sessionId === activeSessionRef.current && eventMatchesActiveDirectory) {
        failedSessionsRef.current.delete(eventSessionKey);
        interruptedSessionsRef.current.delete(eventSessionKey);
        sessionFailureMessagesRef.current.delete(eventSessionKey);
        if (payload.sessionId === activeSessionRef.current) setExecutionError(null);
      }
      const requestLifecycle = visualAlias ? undefined : taskProgressRequestLifecycleRef.current.get(activityKey);
      const eventIsBeforeCurrentRequest = requestLifecycle !== undefined
        && payload.eventTimestamp !== undefined
        && payload.eventTimestamp < requestLifecycle.startedAt;
      const eventBelongsToOlderRequest = Boolean(requestLifecycle?.requestId
        && ((payload.taskProgressRequestId && payload.taskProgressRequestId !== requestLifecycle.requestId)
          || (payload.requestId && payload.requestId !== requestLifecycle.requestId)));
      const terminalRuntimeEvent = payload.eventType === 'session.idle'
        || payload.eventType === 'session.error'
        || (payload.eventType === 'session.status' && payload.activityStatus === 'completed');
      const uncorrelatedTerminalEvent = Boolean(requestLifecycle?.requestId
        && terminalRuntimeEvent
        && payload.taskProgressRequestId !== requestLifecycle.requestId
        && payload.requestId !== requestLifecycle.requestId
        && payload.eventTimestamp === undefined);
      const terminalAfterConfirmedOperation = Boolean(terminalRuntimeEvent && (
        operationEventIsSuperseded
        || eventRequestMismatchesLatest
        || (latestSessionOperation && operationTerminalStatuses.includes(latestSessionOperation.status)
          && (!payload.requestId || latestSessionOperation?.requestId === payload.requestId))
      ));
      const terminalPresentationBlocked = Boolean(terminalRuntimeEvent && latestSessionOperation && (
        terminalAfterConfirmedOperation
        || latestSessionOperation.status === 'unconfirmed'
        || !payload.requestId
        || latestSessionOperation.requestId !== payload.requestId
      ));
      const suppressCoordinatedTerminalTransition = terminalPresentationBlocked && !visualAlias;
      const staleRequestEvent = eventIsBeforeCurrentRequest || eventBelongsToOlderRequest
        || uncorrelatedTerminalEvent || terminalAfterConfirmedOperation
        || eventRequestMismatchesLatest || operationEventIsSuperseded;
      setLastEventBySession((current) => ({
        ...current,
        [activityKey]: { eventType: payload.eventType, timestamp: payload.eventTimestamp ?? Date.now() },
      }));
      if (payload.eventType === 'transport.connected' || payload.eventType === 'transport.reconnecting') {
        const streamState = payload.eventType === 'transport.connected' ? 'connected' : 'reconnecting';
        setStreamConnectionBySession((current) => ({ ...current, [activityKey]: streamState }));
      }
      const status = executionStatusFromRuntimeEvent(payload);
      if (status && payload.sessionId === activeSessionRef.current && eventMatchesActiveDirectory
        && !staleRequestEvent && !suppressCoordinatedTerminalTransition) setExecutionStatus(status);
      const eventStatus = status ?? (payload.eventType === 'session.idle' ? 'completed' : null);
      if (eventStatus && eventMatchesActiveDirectory && !staleRequestEvent && !suppressCoordinatedTerminalTransition) {
        const observedAt = Date.now();
        if (eventInstance === 'personal') {
          setPersonalSessions((current) => updateSessionExecutionFromEvent(current, payload, eventStatus, observedAt, instructionContextKey(true, '', null)));
        } else {
          setSessions((current) => updateSessionExecutionFromEvent(current, payload, eventStatus, observedAt, instructionContextKey(false, eventDirectory, null)));
        }
      }
      if (payload.eventType === 'transport.connected') {
        setSessionStatusRefreshNonce((current) => current + 1);
        if (payload.sessionId === activeSessionRef.current && eventMatchesActiveDirectory) {
          if (visualAlias) void reconcileVisualPreviewConversation(visualAlias);
          else {
            const personal = (payload.instance ?? 'project') === 'personal';
            void reconcileSessionAfterReconnect(payload.sessionId, personal, eventDirectory);
            if (!personal && !visualAlias) void reconcilePendingQuestionForms(payload.sessionId, eventDirectory).catch(() => undefined);
          }
        }
      }
      if (payload.eventType === 'session.status' && payload.activityStatus === 'completed' && payload.sessionId === activeSessionRef.current && eventMatchesActiveDirectory && !staleRequestEvent) {
        if (visualAlias) {
          setCanAbortSession(false);
          setExecutionStatus('processing');
          setSending(false);
          updateVisualPreviewActivity(payload.sessionId, visualAlias.submissionId, 'running', 'Mudar visual · preparando a prévia', 'O agente concluiu a execução; a Normandy está persistindo alterações e capturando o staging.', visualAlias.sourceDirectory);
        } else {
          if (!suppressCoordinatedTerminalTransition) {
            setCanAbortSession(false);
            setExecutionStatus('completed');
          }
          const terminalInstance = activeInstanceRef.current === 'personal';
          const lifecycleStartedAt = requestLifecycle?.startedAt;
          const automaticScreenshotRequestId = !terminalInstance && !suppressCoordinatedTerminalTransition
            ? requestLifecycle?.requestId ?? payload.taskProgressRequestId ?? payload.requestId
            : undefined;
          void refreshTaskConclusions(payload.sessionId, terminalInstance, eventDirectory, automaticScreenshotRequestId).then(({ messages, activityHistory }) => {
            if (taskProgressRequestLifecycleRef.current.get(activityKey)?.startedAt !== lifecycleStartedAt) return;
            reconcileTaskProgressFromHistory(payload.sessionId, terminalInstance, messages, activityHistory, eventDirectory);
            if (coordinatedEvent?.requestId) {
              reconcileCoordinatedOperationFromHistory(eventWorkspace, payload.sessionId, coordinatedEvent.requestId, messages);
            }
          }).catch(() => undefined);
        }
      }
      if (payload.activityId && !staleRequestEvent) {
        setActivitiesBySession((current) => ({
          ...current,
          [activityKey]: mergeSessionActivity(current[activityKey] ?? [], payload, payload.sessionId),
        }));
      }
      const acceptedProgressRequestId = payload.taskProgressRequestId;
      const acceptedProgressAt = payload.eventTimestamp;
      if (payload.eventType === 'session.request.accepted' && acceptedProgressRequestId && acceptedProgressAt !== undefined) {
        const currentLifecycle = taskProgressRequestLifecycleRef.current.get(activityKey);
        if (!currentLifecycle || acceptedProgressAt >= currentLifecycle.startedAt) {
          taskProgressRequestLifecycleRef.current.set(activityKey, { requestId: acceptedProgressRequestId, startedAt: acceptedProgressAt });
          setTaskProgressBySession((current) => acceptTaskProgressRequest(
          current,
          activityKey,
          acceptedProgressRequestId,
          acceptedProgressAt,
          payload.taskProgressTimingSource ?? 'desktop_request_start',
          ));
        }
        const pendingSubmissionKey = workspaceSessionKey(eventWorkspace, payload.sessionId);
        const pendingSubmission = pendingChatSubmissionRef.current.get(pendingSubmissionKey);
        if (pendingSubmission) {
          pendingChatSubmissionRef.current.delete(pendingSubmissionKey);
          pendingSubmission.acknowledge();
        }
        const storedSessionMessages = workspaceStateStore.getSessionMessages(eventWorkspace, payload.sessionId);
        if (storedSessionMessages.length > 0) {
          workspaceStateStore.patchSession(eventWorkspace, payload.sessionId, {
            messages: associateLatestUserMessageWithRequest(storedSessionMessages, acceptedProgressRequestId, acceptedProgressAt),
          });
        }
        if (payload.sessionId === activeSessionRef.current && eventMatchesActiveDirectory) {
          setMessages((current) => associateLatestUserMessageWithRequest(current, acceptedProgressRequestId, acceptedProgressAt));
        }
      }
      if (!uncorrelatedTerminalEvent && !staleRequestEvent && !suppressCoordinatedTerminalTransition) {
        setTaskProgressBySession((current) => mergeTaskProgressBySession(current, activityKey, payload, payload.sessionId));
      }
      if (payload.textDelta && payload.assistantMessageId && payload.sessionId === activeSessionRef.current && eventMatchesActiveDirectory && !staleRequestEvent) {
        const messageKey = `${workspaceContextKey(eventWorkspace)}:${payload.sessionId}:${payload.assistantMessageId}`;
          const source = textStreamSourceByMessageRef.current.get(messageKey);
          if (source && source !== payload.eventType) return;
          textStreamSourceByMessageRef.current.set(messageKey, payload.eventType);
          const time = new Date(payload.eventTimestamp ?? Date.now()).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
          setMessages((current) => appendAssistantDelta(current, payload, time, activeSessionRef.current ?? undefined));
      }
      if (payload.eventType === 'session.idle' && payload.sessionId === activeSessionRef.current && eventMatchesActiveDirectory && !staleRequestEvent) {
        if (!suppressCoordinatedTerminalTransition) setCanAbortSession(false);
        setMessages((current) => current.map((message) => message.role === 'assistant' && message.streaming ? { ...message, streaming: false, final: true } : message));
        setSessionStatusRefreshNonce((current) => current + 1);
        if (visualAlias) {
          setExecutionStatus('processing');
          setSending(false);
          setMessages((current) => current.map((message) => message.role === 'user' && message.requestId === visualAlias.requestId
            ? { ...message, deliveryState: 'completed' }
            : message));
          updateVisualPreviewActivity(payload.sessionId, visualAlias.submissionId, 'running', 'Mudar visual · preparando a prévia', 'O agente encerrou a execução; aguardando a captura real do staging.', visualAlias.sourceDirectory);
          void reconcileVisualPreviewConversation(visualAlias);
        } else {
          const terminalInstance = activeInstanceRef.current === 'personal';
          const lifecycleStartedAt = requestLifecycle?.startedAt;
          const automaticScreenshotRequestId = !terminalInstance && !suppressCoordinatedTerminalTransition
            ? requestLifecycle?.requestId ?? payload.taskProgressRequestId ?? payload.requestId
            : undefined;
          void refreshTaskConclusions(payload.sessionId, terminalInstance, eventDirectory, automaticScreenshotRequestId)
            .then(({ messages, activityHistory }) => {
              if (taskProgressRequestLifecycleRef.current.get(activityKey)?.startedAt !== lifecycleStartedAt) return;
              reconcileTaskProgressFromHistory(payload.sessionId, terminalInstance, messages, activityHistory, eventDirectory);
              considerAutomaticContinuation(payload.sessionId, terminalInstance, eventDirectory, messages, activityHistory);
              if (coordinatedEvent?.requestId) {
                reconcileCoordinatedOperationFromHistory(eventWorkspace, payload.sessionId, coordinatedEvent.requestId, messages);
              }
            })
            .catch(() => undefined);
        }
        for (const key of textStreamSourceByMessageRef.current.keys()) {
          if (key.startsWith(`${workspaceContextKey(eventWorkspace)}:${payload.sessionId}:`)) textStreamSourceByMessageRef.current.delete(key);
        }
      }
      if (payload.eventType === 'session.error' && payload.sessionId === activeSessionRef.current && eventMatchesActiveDirectory && !staleRequestEvent) {
        if (!suppressCoordinatedTerminalTransition) setCanAbortSession(false);
        setSessionStatusRefreshNonce((current) => current + 1);
        if (visualAlias) {
          setVisualPreviewBusy(true);
          setSending(false);
          const cancelled = payload.activityStatus === 'cancelled';
          setExecutionStatus(cancelled ? 'cancelled' : payload.activityStatus === 'interrupted' ? 'interrupted' : 'failed');
          setExecutionError(cancelled ? null : payload.detail ?? 'A execução visual aceita falhou no OpenCode. O pedido não foi reenviado.');
          setMessages((current) => current.map((message) => message.role === 'user' && message.requestId === visualAlias.requestId
            ? { ...message, deliveryState: cancelled ? 'accepted' : 'failed' }
            : message));
          if (!cancelled) updateVisualPreviewActivity(payload.sessionId, visualAlias.submissionId, 'failed', 'Mudar visual · execução falhou', payload.detail ?? 'O OpenCode encerrou a tarefa sem resposta final.', visualAlias.sourceDirectory);
          void openCode.visualPreviewUnwatchExecution(visualAlias.sourceDirectory, visualAlias.previewId).catch(() => undefined);
        } else {
          const terminalInstance = activeInstanceRef.current === 'personal';
          const lifecycleStartedAt = requestLifecycle?.startedAt;
          const automaticScreenshotRequestId = !terminalInstance && !suppressCoordinatedTerminalTransition
            ? requestLifecycle?.requestId ?? payload.taskProgressRequestId ?? payload.requestId
            : undefined;
          void refreshTaskConclusions(payload.sessionId, terminalInstance, eventDirectory, automaticScreenshotRequestId)
            .then(({ messages, activityHistory }) => {
              if (taskProgressRequestLifecycleRef.current.get(activityKey)?.startedAt !== lifecycleStartedAt) return;
              reconcileTaskProgressFromHistory(payload.sessionId, terminalInstance, messages, activityHistory, eventDirectory);
              considerAutomaticContinuation(payload.sessionId, terminalInstance, eventDirectory, messages, activityHistory);
              if (coordinatedEvent?.requestId) {
                reconcileCoordinatedOperationFromHistory(eventWorkspace, payload.sessionId, coordinatedEvent.requestId, messages);
              }
            })
            .catch(() => undefined);
        }
        if (visualAlias) {
          setMessages((current) => preservePartialAssistantMessages(current.map((message) => message.role === 'user' && message.requestId === visualAlias.requestId
            ? { ...message, deliveryState: payload.activityStatus === 'cancelled' ? 'accepted' : 'failed' }
            : message)));
        } else if (suppressCoordinatedTerminalTransition) {
          setMessages(preservePartialAssistantMessages);
        } else if (payload.activityStatus === 'cancelled') {
          setCanAbortSession(false);
          cancelledSessionsRef.current.add(eventSessionKey);
          setExecutionStatus('cancelled');
          setError(null);
          setExecutionError(null);
          setMessages(preservePartialAssistantMessages);
        } else {
          failedSessionsRef.current.add(eventSessionKey);
          if (payload.activityStatus === 'interrupted') interruptedSessionsRef.current.add(eventSessionKey);
          sessionFailureMessagesRef.current.set(eventSessionKey, payload.detail ?? 'O OpenCode informou uma falha nesta sessão.');
          setExecutionStatus(payload.activityStatus === 'interrupted' ? 'interrupted' : 'failed');
          setExecutionError(sessionFailureMessagesRef.current.get(eventSessionKey) ?? 'O OpenCode informou uma falha nesta sessão.');
          setError(null);
          setMessages(preservePartialAssistantMessages);
        }
      }
    });
    const taskOperationListener = listen<OperationReference>('normandy:task-operation-updated', ({ payload }) => {
      if (!payload || typeof payload.operationId !== 'string' || typeof payload.directory !== 'string') return;
      if (!taskCoordinator.mirrorNativeOperation(payload)) return;
      const context = workspaceContextForDirectory(payload.directory, payload.instance);
      const operation = workspaceStateStore.get(context).operations.find((item) => item.operationId === payload.operationId);
      if (operation) presentCoordinatedOperation(context, operation);
    });
    void taskCoordinator.refreshNativeSnapshot().catch((reason: unknown) => {
      if (!cancelled) setExecutionError(`Não foi possível sincronizar o coordenador nativo: ${friendlyError(reason)}`);
    });
    const previewAcceptedListener = listen<{ submissionId: string; previewId: string; sessionId: string; executionDirectory: string; userMessageId: string }>('visual-preview-prompt-accepted', ({ payload }) => {
      if (!payload || typeof payload.submissionId !== 'string' || typeof payload.previewId !== 'string'
        || typeof payload.sessionId !== 'string' || typeof payload.executionDirectory !== 'string'
        || typeof payload.userMessageId !== 'string') return;
      const pending = pendingVisualSubmissionRef.current.get(payload.submissionId);
      if (!pending || pending.accepted) return;
      pending.accepted = true;
      pending.previewId = payload.previewId;
      pending.executionSessionId = payload.sessionId;
      const conversationSessionId = pending.sourceSessionId ?? payload.sessionId;
      pending.conversationSessionId = conversationSessionId;
      const originContext = workspaceContextForDirectory(pending.sourceDirectory);
      const mirrorVisible = !pending.targeted && activeInstanceRef.current === 'project'
        && normalizedDirectory(projectRef.current) === normalizedDirectory(pending.sourceDirectory)
        && (pending.sourceSessionId === null ? activeSessionRef.current === null : activeSessionRef.current === pending.sourceSessionId);
      void taskCoordinator.attachSession(originContext, pending.operationId, conversationSessionId);
      void taskCoordinator.associateRequest(originContext, pending.operationId, payload.userMessageId);
      taskCoordinator.markMonitoringReady(originContext, pending.operationId);
      const originWorkspace = workspaceStateStore.get(originContext);
      workspaceStateStore.patchSession(originContext, conversationSessionId, {
        messages: originWorkspace.sessionStates[conversationSessionId]?.messages.map((message) => message.id === pending.userMessageId
          ? { ...message, id: payload.userMessageId, requestId: payload.userMessageId, sessionId: conversationSessionId, deliveryState: 'accepted' }
          : message) ?? [],
        sending: true,
        canCancel: true,
        executionStatus: 'running',
      });
      workspaceStateStore.patchWorkspace(originContext, {
        selectedSessionId: conversationSessionId,
        sessions: originWorkspace.sessions.some((session) => session.id === conversationSessionId)
          ? originWorkspace.sessions
          : [{ id: conversationSessionId, title: 'Tarefa Mudar visual' }, ...originWorkspace.sessions],
      });
      if (pending.targeted && pending.slotIndex !== null && originContext.projectId && originContext.worktreeId) {
        workspaceSlotsStore.setSessionForWorkspace(pending.slotIndex, originContext.projectId, originContext.worktreeId, conversationSessionId);
      }
      visualExecutionAliasesRef.current.set(visualExecutionAliasKey(payload.sessionId, pending.sourceDirectory, payload.executionDirectory), {
        executionSessionId: payload.sessionId,
        conversationSessionId,
        sourceSessionId: pending.sourceSessionId,
        sourceDirectory: pending.sourceDirectory,
        executionDirectory: payload.executionDirectory,
        previewId: payload.previewId,
        submissionId: payload.submissionId,
        requestId: payload.userMessageId,
      });
      if (mirrorVisible && !pending.sourceSessionId) {
        const storedContext = readVisualPreviewContext(pending.sourceDirectory, null);
        if (storedContext) {
          removeStoredVisualPreviewContext(pending.sourceDirectory, null);
          try { localStorage.setItem(visualPreviewContextStorageKey(pending.sourceDirectory, conversationSessionId), storedContext); } catch { /* o recibo continua sendo recuperável pelo projeto */ }
        }
        activeSessionRef.current = conversationSessionId;
        activeInstanceRef.current = 'project';
        setSessionId(conversationSessionId);
        const taskTitle = messagesRef.current.find((message) => message.id === pending.userMessageId)?.text.split(/\r?\n/, 1)[0]?.trim();
        setSessions((current) => current.some((session) => session.id === conversationSessionId) ? current : [
          { id: conversationSessionId, title: (taskTitle || 'Tarefa Mudar visual').slice(0, 72), active: true },
          ...current,
        ]);
      }
      const key = sessionActivityKey('project', conversationSessionId, pending.sourceDirectory);
      const activity = visualPreviewActivity(conversationSessionId, pending.submissionId, 'running', 'Mudar visual · OpenCode aceitou o pedido', 'Implementação isolada em andamento; mensagem e referências foram persistidas.');
      if (mirrorVisible) {
        setExecutionStatus('running');
        setVisualPreviewBusy(true);
        setCanAbortSession(true);
        setActivitiesBySession((current) => ({ ...current, [key]: upsertVisualPreviewActivity(current[key] ?? [], activity) }));
        setMessages((current) => current.map((message) => message.id === pending.userMessageId
          ? { ...message, id: payload.userMessageId, requestId: payload.userMessageId, sessionId: conversationSessionId, deliveryState: 'accepted' }
          : message));
      }
      pending.userMessageId = payload.userMessageId;
      pending.acknowledge();
    });
    const previewExecutionListener = listen<{
      previewId: string;
      directory: string;
      sourceSessionId: string | null;
      conversationSessionId: string;
      executionSessionId: string;
      requestId: string;
      state: 'accepted' | 'completed' | 'failed';
      error: string | null;
      assetLinkError: string | null;
      record: VisualPreviewRecord | null;
    }>('visual-preview-execution-updated', ({ payload }) => {
      if (!payload || typeof payload.conversationSessionId !== 'string' || typeof payload.directory !== 'string') return;
      const pending = [...pendingVisualSubmissionRef.current.values()].find((item) => item.previewId === payload.previewId
        && item.conversationSessionId === payload.conversationSessionId && normalizedDirectory(item.sourceDirectory) === normalizedDirectory(payload.directory));
      const conversationSessionId = payload.conversationSessionId;
      const sourceDirectory = payload.directory;
      const originContext = workspaceContextForDirectory(sourceDirectory);
      const originSession = workspaceStateStore.get(originContext).sessionStates[conversationSessionId] ?? emptyWorkspaceSessionState();
      if (payload.state === 'accepted') {
        workspaceStateStore.patchSession(originContext, conversationSessionId, {
          sending: true, canCancel: true, executionStatus: 'reconnecting',
          executionError: payload.error ? `O pedido visual foi aceito e não foi repetido. ${payload.error}` : null,
        });
        if (workspaceContextKey(workspaceContextForDirectory(projectRef.current)) === workspaceContextKey(originContext)) {
          setVisualPreviewBusy(true);
          setExecutionStatus('reconnecting');
          if (payload.error) setExecutionError(`O pedido visual foi aceito e não foi repetido. ${payload.error}`);
        }
        return;
      }
      if (pending?.previewId === payload.previewId && pending.conversationSessionId === conversationSessionId) {
        pending.complete();
        if (pending) pendingVisualSubmissionRef.current.delete(pending.submissionId);
      }
      const belongsToVisibleContext = activeInstanceRef.current === 'project'
        && activeSessionRef.current === conversationSessionId
        && workspaceContextKey(workspaceContextForDirectory(projectRef.current)) === workspaceContextKey(originContext);
      const completedAlias = findVisualExecutionAlias(visualExecutionAliasesRef.current, payload.executionSessionId, payload.directory);
      if (completedAlias) visualExecutionAliasesRef.current.delete(visualExecutionAliasKey(completedAlias.executionSessionId, completedAlias.sourceDirectory, completedAlias.executionDirectory));
      if (payload.state === 'failed' || !payload.record) {
        const error = payload.error ?? 'O pedido foi aceito, mas o OpenCode não confirmou uma resposta final. O pedido não foi reenviado.';
        workspaceStateStore.patchSession(originContext, conversationSessionId, { sending: false, canCancel: false, executionStatus: 'failed', executionError: error });
        taskCoordinator.finishForRequest(originContext, payload.requestId, 'failed', error);
        void openCode.visualPreviewUnwatchExecution(sourceDirectory, payload.previewId).catch(() => undefined);
        if (!belongsToVisibleContext) return;
        setVisualPreviewBusy(false);
        setSending(false);
        setCanAbortSession(false);
        setExecutionStatus('failed');
        setExecutionError(error);
        if (pending?.conversationSessionId === conversationSessionId) {
          updateVisualPreviewActivity(conversationSessionId, pending.submissionId, 'failed', 'Mudar visual · execução falhou', error, sourceDirectory);
        }
        setMessages((current) => current.map((message) => message.role === 'user' && message.requestId === payload.requestId
          ? { ...message, deliveryState: 'failed' }
          : message));
        return;
      }
      const record = payload.record;
      const reply = visualPreviewAssistantReply(record, conversationSessionId, new Date(record.generatedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }), record.generatedAt);
      const userMessage = [...originSession.messages].reverse().find((message) => message.role === 'user' && (message.requestId === payload.requestId || message.id === payload.requestId));
      const storedReplies = reply ? upsertChatMessage(originSession.messages, reply) : originSession.messages;
      const completedMessages = storedReplies.map((message) => message.role === 'user' && message.requestId === payload.requestId
        ? { ...message, deliveryState: 'completed' as const }
        : message);
      const activity = visualPreviewActivity(conversationSessionId, payload.requestId, record.screenshotKind === 'real' && !record.screenshotError ? 'completed' : 'failed', 'Mudar visual · execução concluída', record.screenshotError ?? record.changesError ?? 'A resposta foi associada ao workspace de origem.');
      workspaceStateStore.patchSession(originContext, conversationSessionId, {
        messages: completedMessages,
        sending: false,
        canCancel: false,
        executionStatus: 'completed',
        executionError: payload.error ?? payload.assetLinkError ?? null,
        activities: upsertVisualPreviewActivity(originSession.activities, activity),
        visualPreviews: [...originSession.visualPreviews.filter((preview) => preview.previewId !== record.previewId), record],
      });
      taskCoordinator.finishForRequest(originContext, payload.requestId, 'completed', payload.error ?? payload.assetLinkError ?? null, record.assistantMessageId ?? null);
      void openCode.visualPreviewUnwatchExecution(sourceDirectory, payload.previewId).catch(() => undefined);
      if (!belongsToVisibleContext) return;
      setVisualPreviewBusy(false);
      setSending(false);
      setCanAbortSession(false);
      if (reply) setMessages((current) => upsertChatMessage(current, reply));
      setMessages((current) => current.map((message) => message.role === 'user' && message.requestId === record.requestId
        ? { ...message, deliveryState: 'completed' }
        : message));
      const references = userMessage?.attachments?.filter((attachment) => attachment.mime.startsWith('image/')
        && (attachment.usage === 'visual_reference' || attachment.role !== null)) ?? [];
      const recordWithReferences = { ...record, referenceAttachments: references };
      const noVerifiedChanges = record.changesStatus === 'noChanges'
        || (record.changesStatus !== 'unavailable' && record.changes.length === 0);
      if (noVerifiedChanges) {
        setVisualPreview(null);
        setVisualPreviewHistory([]);
        setVisualPreviewClosed(true);
        removeStoredVisualPreviewContext(sourceDirectory, conversationSessionId);
        setVisualTaskReferences(null);
        setError(reply ? 'Resposta exibida no chat. Nenhuma alteração verificável foi produzida, então não há prévia para aprovar.' : 'O OpenCode concluiu o pedido sem resposta textual nem alterações verificáveis.');
      } else {
        setVisualPreview(recordWithReferences);
        setVisualPreviewHistory((current) => [...current.filter((item) => item.previewId !== record.previewId), recordWithReferences]);
        setVisualPreviewClosed(false);
        setVisualTaskReferences({ directory: sourceDirectory, sourceSessionId: conversationSessionId, contextSessionId: record.contextSessionId, attachments: references });
        if (record.screenshotError || record.changesError) setError(`O agente respondeu; a prévia exige revisão: ${record.screenshotError ?? record.changesError}`);
      }
      if (pending?.conversationSessionId === conversationSessionId) {
        updateVisualPreviewActivity(conversationSessionId, pending.submissionId,
          record.screenshotKind === 'real' && !record.screenshotError && record.changesStatus !== 'unavailable' ? 'completed' : 'failed',
          record.screenshotKind === 'real' ? 'Mudar visual · prévia pronta' : 'Mudar visual · captura falhou',
          record.screenshotError ?? record.changesError ?? 'Resposta do agente persistida; screenshot real disponível para revisão.', sourceDirectory);
      }
      setExecutionStatus('completed');
      setExecutionError(payload.error ?? payload.assetLinkError ?? null);
    });
    const reconnectEventHandler = (event: Event) => {
      const request = (event as CustomEvent<ActivityStreamReconnectRequest>).detail;
      if (!request || request.sessionId !== activeSessionRef.current) return;
      event.preventDefault();
      const personal = activeInstanceRef.current === 'personal';
      void reconnectActivityStream(request.sessionId, personal, projectRef.current).then(
        () => request.complete(),
        (reason: unknown) => request.complete(new Error(friendlyError(reason))),
      );
    };
    window.addEventListener(ACTIVITY_STREAM_RECONNECT_EVENT, reconnectEventHandler);
    eventListenerReadyRef.current = Promise.all([listener, taskOperationListener, previewAcceptedListener, previewExecutionListener]).then(([unlistenRuntime, unlistenTaskOperation, unlistenPreview, unlistenExecution]) => {
      if (cancelled) { unlistenRuntime(); unlistenTaskOperation(); unlistenPreview(); unlistenExecution(); }
    }).catch((reason: unknown) => {
      if (!cancelled) setExecutionError(friendlyError(reason));
    });
    return () => {
      cancelled = true;
      window.removeEventListener(ACTIVITY_STREAM_RECONNECT_EVENT, reconnectEventHandler);
      void listener.then((unlisten) => unlisten());
      void taskOperationListener.then((unlisten) => unlisten());
      void previewAcceptedListener.then((unlisten) => unlisten());
      void previewExecutionListener.then((unlisten) => unlisten());
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listen<unknown>(MOBILE_BRIDGE_SESSION_DELETED_EVENT, (event) => {
      let deleted: ReturnType<typeof parseMobileBridgeSessionDeletedEvent>;
      try {
        deleted = parseMobileBridgeSessionDeletedEvent(event.payload);
      } catch {
        return;
      }
      const projectRecord = projectRegistrySnapshotRef.current?.projects.find((project) => project.id === deleted.projectId);
      const worktree = projectRecord?.worktrees.find((item) => item.id === deleted.worktreeId);
      if (!worktree) return;
      const context: WorkspaceContext = {
        instance: 'project', projectId: deleted.projectId, worktreeId: deleted.worktreeId, directory: worktree.directory,
      };
      const workspace = workspaceStateStore.get(context);
      if (!workspace.sessions.some((session) => session.id === deleted.sessionId)) return;
      workspaceStateStore.patchWorkspace(context, {
        sessions: workspace.sessions.filter((session) => session.id !== deleted.sessionId),
        ...(workspace.selectedSessionId === deleted.sessionId ? { selectedSessionId: null } : {}),
      });
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    }).catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const refreshProviders = useCallback(async (directory: string | null = project): Promise<string[]> => {
    if (!isTauri()) return [];
    try {
      const snapshot = await openCode.providerCatalog(directory);
      const targetContext = directory ? workspaceContextForDirectory(directory) : null;
      if (targetContext) {
        const key = workspaceContextKey(targetContext);
        const workspaceState = workspaceStateStore.get(targetContext);
        const preference = Object.prototype.hasOwnProperty.call(workspaceDefaultModels, key)
          ? workspaceDefaultModels[key]
          : workspaceState.defaultModel;
        const configuredModel = resolveProjectModelPreference(preference, snapshot.configured.default, snapshot.configured.providers);
        if (!sameModelSelection(workspaceState.defaultModel, configuredModel)) {
          workspaceStateStore.patchWorkspace(targetContext, { defaultModel: configuredModel });
        }
        setWorkspaceDefaultModels((current) => sameModelSelection(current[key], configuredModel)
          ? current
          : { ...current, [key]: configuredModel });
      }
      if (directory && normalizedDirectory(projectRef.current) !== normalizedDirectory(directory)) return snapshot.catalog.connected;
      setConnectedProviders(snapshot.catalog.connected);
      setProviderAuthMethods(snapshot.authMethods);
      setProviderAccounts(snapshot.accounts);
      setProviders(snapshot.catalog.all);
      const contextModel = targetContext ? workspaceStateStore.get(targetContext).defaultModel : null;
      setDefaultModel(projectDefaultModel(contextModel));
      return snapshot.catalog.connected;
    } catch (reason) { setError(friendlyError(reason)); throw reason; }
  }, [project, projectRegistrySnapshot, workspaceContext, workspaceDefaultModels]);
  const refreshProvidersRef = useRef(refreshProviders);
  refreshProvidersRef.current = refreshProviders;
  const projectHealthCheckRef = useRef(createSingleFlightRequest<void>());

  const refreshPersonalImageGeneratorCatalog = useCallback(async () => {
    setPersonalImageGeneratorCatalog(null);
    setPersonalImageGeneratorCatalogError(null);
    setPersonalImageGenerators([]);
    try {
      const catalog = await openCode.personalMirrorImageGenerators();
      setPersonalImageGeneratorCatalog(catalog);
      setPersonalImageGenerators(catalog.generators.map((generator) => ({
        providerID: generator.providerId,
        modelID: generator.modelId,
        providerName: generator.providerName,
        modelName: generator.modelName,
      })));
    } catch {
      setPersonalImageGeneratorCatalogError('Não foi possível consultar o catálogo de imagens da instância pessoal autenticada. Nenhum gerador foi autorizado.');
    }
  }, []);

  const refreshPersonalProviders = useCallback(async (): Promise<string[]> => {
    if (!isTauri()) return [];
    const activePersonalSession = activeInstanceRef.current === 'personal' ? activeSessionRef.current : null;
    if (activePersonalSession && inFlightSessionsRef.current.has(workspaceSessionKey(workspaceContextForDirectory('', 'personal'), activePersonalSession))) {
      throw new Error('Aguarde o envio pessoal terminar antes de atualizar a configuração de provedores.');
    }
    const snapshot = await openCode.personalProviderCatalog();
    const catalog = snapshot.catalog;
    setPersonalConnectedProviders(catalog.connected);
    setPersonalProviderAuthMethods(snapshot.authMethods);
    setPersonalProviderAccounts(snapshot.accounts);
    const personalCatalog = personalProvidersWithConfiguredModels(catalog, snapshot.configured);
    setPersonalProviders(personalCatalog);
    setPersonalDefaultModel((current) => current ?? snapshot.configured.default ?? null);
    await refreshPersonalImageGeneratorCatalog();
    const nvidiaRegistry = catalog.all.find((provider) => provider.id === 'nvidia');
    const nvidiaConfigured = snapshot.configured.providers.find((provider) => provider.id === 'nvidia');
    setPersonalNvidiaCatalog({
      connected: catalog.connected.includes('nvidia'),
      registryModelIds: Object.keys(nvidiaRegistry?.models ?? {}),
      configuredModelIds: Object.keys(nvidiaConfigured?.models ?? {}),
    });
    if (activePersonalSession) await openCode.personalWatchSession(activePersonalSession).catch(() => undefined);
    return catalog.connected;
  }, [refreshPersonalImageGeneratorCatalog]);

  const personalHealthCheckRef = useRef(createSingleFlightRequest<boolean>());
  const checkPersonalConnection = useCallback(() => personalHealthCheckRef.current.run(async () => {
    if (!isTauri()) { setPersonalConnection('web_preview'); return false; }
    setPersonalConnection((current) => current === 'connected' ? current : 'checking');
    let health: OpenCodeHealth;
    try {
      health = await openCode.personalHealth();
    } catch (reason) {
      setPersonalConnection('disconnected');
      setError(friendlyError(reason));
      return false;
    }
    setPersonalVersion((current) => current === health.version ? current : health.version);
    setPersonalEndpoint((current) => current === health.endpoint ? current : health.endpoint);
    setPersonalConnection((current) => current === (health.healthy ? 'connected' : 'error') ? current : health.healthy ? 'connected' : 'error');
    if (!health.healthy) return false;
    try { await refreshPersonalProviders(); }
    catch (reason) { setError(`OpenCode pessoal está conectado, mas o catálogo de provedores falhou: ${friendlyError(reason)}`); }
    return true;
  }), [refreshPersonalProviders]);

  const refreshPersonalSessions = useCallback(async () => {
    if (!isTauri()) return;
    const requestStartedAt = Date.now();
    try {
      const fetched = await openCode.personalSessions();
      const personalContext: WorkspaceContext = { instance: 'personal', projectId: null, worktreeId: null, directory: '' };
      const existing = workspaceStateStore.get(personalContext);
      workspaceStateStore.patchWorkspace(personalContext, {
        sessions: reconcileSessionsFromServer(fetched, existing.sessions, requestStartedAt, instructionContextKey(true, '', null)),
      });
      if (activeInstanceRef.current !== 'personal') return;
      setPersonalSessions((current) => reconcileSessionsFromServer(fetched, current, requestStartedAt, instructionContextKey(true, '', null)));
    }
    catch (reason) {
      const personalContext: WorkspaceContext = { instance: 'personal', projectId: null, worktreeId: null, directory: '' };
      const existing = workspaceStateStore.get(personalContext);
      workspaceStateStore.patchWorkspace(personalContext, {
        sessions: existing.sessions.map((session) => {
          const { active: _active, executionStatus: _status, executionObservedAt: _observed, executionEventTimestamp: _eventTimestamp, ...preserved } = session;
          return preserved;
        }),
      });
      if (activeInstanceRef.current !== 'personal') return;
      setPersonalSessions((current) => current.map((session) => {
        const { active: _active, executionStatus: _status, executionObservedAt: _observed, executionEventTimestamp: _eventTimestamp, ...preserved } = session;
        return preserved;
      }));
      setError(friendlyError(reason));
    }
  }, []);

  const refreshMirrorState = useCallback(async (): Promise<MirrorReadResult> => {
    const result = await openCode.readPersonalMirror();
    const portrait = result.memory.currentPortrait.mirrored
      ? result.currentPortraitDataUrl
      : await mirrorImageDataUrl(result.currentPortraitDataUrl);
    setMirrorState(result);
    setMirrorPortraitDataUrl(portrait);
    return result;
  }, []);

  const refreshLocalMirrorGeneratorStatus = useCallback(async (): Promise<LocalMirrorGeneratorStatus> => {
    const status = await openCode.personalMirrorLocalGeneratorStatus();
    setLocalMirrorGeneratorStatus(status);
    return status;
  }, []);

  const configureLocalMirrorGenerator = useCallback(async (executablePath: string): Promise<LocalMirrorGeneratorStatus> => {
    const status = await openCode.setPersonalMirrorLocalGenerator(executablePath);
    setLocalMirrorGeneratorStatus(status);
    return status;
  }, []);

  const refreshLocalMirrorVisionStatus = useCallback(async (): Promise<LocalMirrorVisionStatus> => {
    const status = await openCode.personalMirrorLocalVisionStatus();
    setLocalMirrorVisionStatus(status);
    return status;
  }, []);

  const configureLocalMirrorVision = useCallback(async (executablePath: string): Promise<LocalMirrorVisionStatus> => {
    const status = await openCode.setPersonalMirrorLocalVisionModel(executablePath);
    setLocalMirrorVisionStatus(status);
    return status;
  }, []);

  const evaluateLocalMirror = useCallback(async (
    kind: 'analysis' | 'comparison',
    comparedPortraitVersionId?: string,
  ): Promise<LocalMirrorVisionRunResult> => {
    if (!personalMode || !mirrorState) throw new Error('A avaliação Qwen3-VL está disponível somente no Espelho da Conversa livre.');
    if (sending) throw new Error('Aguarde a conversa pessoal terminar antes de avaliar imagens localmente.');
    if (localMirrorCommandInFlightRef.current) throw new Error('Outra operação visual local já está em andamento.');
    const operationId = `vision-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`}`;
    localMirrorCommandInFlightRef.current = true;
    try {
      const result = await openCode.evaluatePersonalMirrorLocalVision(
        operationId,
        kind,
        mirrorState.memory.currentPortrait.versionId,
        comparedPortraitVersionId ?? null,
      );
      setMirrorState(result.mirror);
      mirrorStateRef.current = result.mirror;
      return result;
    } finally {
      localMirrorCommandInFlightRef.current = false;
    }
  }, [mirrorState, personalMode, sending]);

  const generateLocalMirrorPreview = useCallback(async (operationId: string, prompt: string, experiment?: { evaluationId: string; aestheticIntent: string }): Promise<import('./types').LocalMirrorGenerationResult> => {
    if (!personalMode || !mirrorState) throw new Error('A geração local está disponível somente no Espelho da Conversa livre.');
    if (sending) throw new Error('Aguarde a conversa atual terminar antes de gerar uma prévia local.');
    if (localMirrorCommandInFlightRef.current) throw new Error('Outra operação visual local já está em andamento.');
    localMirrorCommandInFlightRef.current = true;
    try {
      const result = await openCode.generatePersonalMirrorLocal(operationId, mirrorState.memory.currentPortrait.versionId, prompt, experiment);
      setMirrorState(result.mirror);
      mirrorStateRef.current = result.mirror;
      return result;
    } finally {
      localMirrorCommandInFlightRef.current = false;
    }
  }, [mirrorState, personalMode, sending]);

  const loadMirrorPortraitVersion = useCallback(async (versionId: string) => {
    const result = await openCode.personalMirrorPortraitVersion(versionId);
    const version = [mirrorState?.memory.currentPortrait, ...(mirrorState?.memory.portraitHistory ?? [])]
      .find((portrait) => portrait?.versionId === versionId);
    return version && !version.mirrored
      ? { ...result, dataUrl: await mirrorImageDataUrl(result.dataUrl) }
      : result;
  }, [mirrorState]);

  async function createPersonalMirrorReflection(evaluationId: string, automatic = false): Promise<void> {
    if (!isTauri() || !personalModeRef.current) {
      throw new Error('A reflexão pessoal do Espelho só pode ser formulada na Conversa livre nativa.');
    }
    if (sendingRef.current) throw new Error('Aguarde a conversa pessoal atual terminar antes de formular uma reflexão.');
    const memory = mirrorStateRef.current?.memory;
    const latestEvaluation = memory?.localEvaluations?.at(-1);
    if (!latestEvaluation || latestEvaluation.id !== evaluationId) {
      throw new Error('A reflexão só pode ser vinculada à avaliação local mais recente do Espelho. Atualize o Espelho e tente novamente.');
    }
    if (latestEvaluation.personalReflection) {
      throw new Error('Esta avaliação já possui uma reflexão pessoal registrada.');
    }
    if (!selectedModel
      || !personalConnectedProviders.includes(selectedModel.providerID)
      || !modelSupportsTextOutput(selectedModel.providerID, selectedModel.modelID, personalProviders)) {
      throw new Error('Selecione e conecte o modelo pessoal de texto pretendido para formular a reflexão. Nenhum fallback será escolhido automaticamente.');
    }
    if (automatic) {
      const model = personalProviders.find((provider) => provider.id === selectedModel.providerID)?.models?.[selectedModel.modelID];
      const billingSource = automaticReflectionBillingSource(
        selectedModel.providerID,
        model?.cost,
        personalProviderAccounts[selectedModel.providerID],
      );
      if (!billingSource) {
        throw new Error('A reflexão automática foi adiada: use um modelo não-OpenAI com custo 0/0 confirmado ou uma conta OpenAI/ChatGPT ativa por OAuth de assinatura. Chaves OpenAI API nunca são usadas para reflexões automáticas. A avaliação Qwen foi preservada para reflexão posterior.');
      }
    }

    let reflectionSaved = false;
    const sent = await sendMessage(personalMirrorReflectionPrompt(), [], async (response) => {
      if (!response.userMessageId || !response.assistantMessageId) {
        throw new Error('A resposta não retornou os IDs reais das mensagens; a reflexão não foi registrada.');
      }
      const saved = await openCode.savePersonalMirrorReflection(
        evaluationId,
        response.text,
        response.sessionId,
        response.userMessageId,
        response.assistantMessageId,
      );
      setMirrorState(saved);
      mirrorStateRef.current = saved;
      reflectionSaved = true;
    });
    if (!sent || !reflectionSaved) {
      throw new Error('A conversa não produziu uma resposta completa; nenhuma reflexão pessoal foi salva.');
    }
  }

  async function openPersonalMirror() {
    if (!personalMode) { setError('O Espelho está disponível somente na Conversa livre.'); return; }
    if (sending) { setError('Aguarde a execução atual terminar antes de abrir o Espelho.'); return; }
    setMirrorOpen(true); setMirrorLoading(true); setMirrorLoadError(null);
    try {
      await Promise.all([refreshMirrorState(), refreshPersonalImageGeneratorCatalog(), refreshLocalMirrorGeneratorStatus(), refreshLocalMirrorVisionStatus()]);
    }
    catch (reason) { setMirrorLoadError(friendlyError(reason)); }
    finally { setMirrorLoading(false); }
  }

  async function saveMirrorPortrait(portrait: MirrorImagePreview) {
    const image = await mirrorImageAttachment(portrait.dataUrl, portrait.filename);
    const result = await openCode.setPersonalMirrorPortrait(image);
    setMirrorState(result);
    setMirrorPortraitDataUrl(result.currentPortraitDataUrl);
  }

  async function setMirrorAutonomy(enabled: boolean, generator?: { providerId: string; modelId: string } | null) {
    if (__NORMANDY_DESKTOP2__) throw new Error('A Autonomia estética automática não está habilitada no Normandy Desktop 2.');
    const selectedGenerator = generator
      ? personalImageGenerators.find((item) => item.providerID === generator.providerId && item.modelID === generator.modelId)
      : null;
    if (enabled && !selectedGenerator) throw new Error('O gerador selecionado não está no catálogo pessoal verificado. Atualize o catálogo e tente novamente.');
    const result = await openCode.setPersonalMirrorAutonomy(enabled, selectedGenerator);
    setMirrorState(result);
    setMirrorPortraitDataUrl(result.memory.currentPortrait.mirrored
      ? result.currentPortraitDataUrl
      : await mirrorImageDataUrl(result.currentPortraitDataUrl));
  }

  async function setLocalMirrorAutonomy(enabled: boolean) {
    if (__NORMANDY_DESKTOP2__) throw new Error('A Autonomia estética automática não está habilitada no Normandy Desktop 2.');
    if (!personalMode) throw new Error('A autonomia local só está disponível no perfil pessoal.');
    const result = await openCode.setPersonalMirrorLocalAutonomy(enabled);
    setMirrorState(result);
    setMirrorPortraitDataUrl(result.memory.currentPortrait.mirrored ? result.currentPortraitDataUrl : await mirrorImageDataUrl(result.currentPortraitDataUrl));
  }

  async function setLocalMirrorAutonomySchedule(intervalMinutes: number, maxAttempts: number) {
    if (__NORMANDY_DESKTOP2__) throw new Error('A agenda da autonomia local não está habilitada no Normandy Desktop 2.');
    if (!personalMode) throw new Error('A iniciativa espontânea só está disponível na Conversa livre.');
    const result = await openCode.setPersonalMirrorLocalAutonomySchedule(intervalMinutes, maxAttempts);
    setMirrorState(result);
  }

  async function restoreMirrorPortrait(versionId: string) {
    const result = await openCode.restorePersonalMirrorPortrait(versionId);
    setMirrorState(result);
    const portrait = result.memory.currentPortrait.mirrored
      ? result.currentPortraitDataUrl
      : await mirrorImageDataUrl(result.currentPortraitDataUrl);
    setMirrorPortraitDataUrl(portrait);
  }

  const runLocalMirrorAutonomyCycle = useCallback(async (portraitVersionId: string, reflectionOnly = false): Promise<LocalMirrorOutcome> => {
    if (localAutonomyCycleInFlightRef.current) throw new Error('Já há uma reflexão espontânea local em andamento.');
    if (sendingRef.current) throw new Error('Aguarde a conversa pessoal atual terminar antes da reflexão espontânea.');
    const currentMemory = mirrorStateRef.current?.memory;
    if (!personalModeRef.current || !currentMemory || (!reflectionOnly && !currentMemory.localAutonomyEnabled)) {
      throw new Error('A autonomia local foi desativada ou a Normandy saiu da Conversa livre; nenhuma nova proposta será iniciada.');
    }
    if (currentMemory.currentPortrait.versionId !== portraitVersionId) {
      throw new Error('O retrato mudou antes da reflexão local; nenhuma geração será iniciada.');
    }
    if (!localMirrorVisionStatus.configured || (!reflectionOnly && !localMirrorGeneratorStatus.configured)) {
      throw new Error(reflectionOnly
        ? 'A validação de reflexão isolada requer Qwen3-VL 2B local configurado.'
        : 'A autonomia local requer Qwen3-VL 2B e FLUX.2 Klein 4B configurados.');
    }

    localAutonomyCycleInFlightRef.current = true;
    let spontaneousAnalysisId: string | null = null;
    try {
      const outcome = await runLocalMirrorAutonomy({
        reflectionOnly,
        evaluate: async (kind, candidateId) => {
          if (!personalModeRef.current || (!reflectionOnly && !mirrorStateRef.current?.memory.localAutonomyEnabled)) {
            throw new Error('A autonomia local foi desativada; o retrato atual será preservado.');
          }
          setMirrorAutomationNotice(kind === 'analysis'
            ? 'Reflexão espontânea: Qwen3-VL está analisando o retrato atual e a memória estética localmente…'
            : 'Experimento estético: Qwen3-VL está comparando a âncora facial, o retrato atual e a proposta FLUX…');
          return evaluateLocalMirror(kind, candidateId);
        },
        reflect: async (analysis) => {
          spontaneousAnalysisId = analysis.evaluation.id;
          setMirrorAutomationNotice('Reflexão espontânea: a avaliação Qwen foi registrada; formulando reflexão pessoal…');
          await createPersonalMirrorReflection(analysis.evaluation.id, true);
        },
        generate: async (prompt, evaluationId, aestheticIntent) => {
          if (reflectionOnly) throw new Error('A validação de reflexão isolada bloqueia FLUX.');
          if (!personalModeRef.current || !mirrorStateRef.current?.memory.localAutonomyEnabled) {
            throw new Error('A autonomia local foi desativada antes da geração; nenhuma proposta foi criada.');
          }
          setMirrorAutomationNotice('Qwen3-VL decidiu experimentar com uma intenção fundamentada. Iniciando uma geração local FLUX.2 Klein 4B; o resultado ficará como proposta…');
          const operationId = `local-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`}`;
          return generateLocalMirrorPreview(operationId, prompt, { evaluationId, aestheticIntent });
        },
        recordGenerationFailure: async (evaluationId, aestheticIntent, failureReason) => {
          const failed = await openCode.recordPersonalMirrorLocalExperimentFailure(evaluationId, aestheticIntent, failureReason);
          setMirrorState(failed);
          mirrorStateRef.current = failed;
        },
        recordComparison: async (evaluationId, comparisonEvaluationId) => {
          const compared = await openCode.recordPersonalMirrorLocalExperimentComparison(evaluationId, comparisonEvaluationId);
          setMirrorState(compared);
          mirrorStateRef.current = compared;
          return compared.memory;
        },
        apply: async (candidateVersionId, baselineVersionId) => {
          if (reflectionOnly) throw new Error('A validação de reflexão isolada bloqueia aplicação de retrato.');
          if (!personalModeRef.current || !mirrorStateRef.current?.memory.localAutonomyEnabled) {
            throw new Error('A autonomia local foi desativada antes da aplicação; o retrato atual foi preservado.');
          }
          const applied = await openCode.applyPersonalMirrorLocalChoice(candidateVersionId, baselineVersionId);
          const portrait = applied.memory.currentPortrait.mirrored
            ? applied.currentPortraitDataUrl
            : await mirrorImageDataUrl(applied.currentPortraitDataUrl);
          setMirrorState(applied);
          mirrorStateRef.current = applied;
          setMirrorPortraitDataUrl(portrait);
          return applied.memory;
        },
        generationPrompt: (analysis) => mirrorGenerationPrompt(analysis),
      });
      const reflectionPending = spontaneousAnalysisId
        && !mirrorStateRef.current?.memory.localEvaluations?.find((evaluation) => evaluation.id === spontaneousAnalysisId)?.personalReflection;
      setMirrorAutomationNotice(`${localAutonomyOutcomeMessage(outcome)}${reflectionPending ? ' A avaliação Qwen foi preservada; a reflexão pessoal pode ser formulada depois no Espelho Vivo.' : ''}`);
      return outcome;
    } finally {
      localAutonomyCycleInFlightRef.current = false;
    }
  }, [createPersonalMirrorReflection, evaluateLocalMirror, generateLocalMirrorPreview, localMirrorGeneratorStatus.configured, localMirrorVisionStatus.configured]);
  localAutonomyCycleRef.current = runLocalMirrorAutonomyCycle;

  const runSpontaneousReflectionValidation = useCallback(async (): Promise<void> => {
    if (!isTauri() || !import.meta.env.DEV || !personalModeRef.current) {
      throw new Error('A validação isolada só está disponível na Conversa livre da janela Tauri DEV.');
    }
    if (sendingRef.current) throw new Error('Aguarde a conversa pessoal atual terminar antes da validação.');
    if (reflectionOnlyValidationUsedRef.current) {
      throw new Error('A validação de reflexão espontânea já foi tentada nesta sessão; nenhuma inferência adicional será iniciada.');
    }
    const selectedPersonalModel = selectedModel;
    if (!selectedPersonalModel || selectedPersonalModel.providerID !== 'openai'
      || !personalConnectedProviders.includes('openai')
      || !modelSupportsTextOutput(selectedPersonalModel.providerID, selectedPersonalModel.modelID, personalProviders)) {
      throw new Error('Validação bloqueada antes do Qwen: selecione um modelo pessoal OpenAI de texto conectado.');
    }
    const selectedModelInfo = personalProviders.find((provider) => provider.id === 'openai')?.models?.[selectedPersonalModel.modelID];
    const selectedModelLabel = `${selectedModelInfo?.name ?? ''} ${selectedPersonalModel.modelID}`;
    if (!/gpt[\s._/-]*6[\s._/-]*luna/i.test(selectedModelLabel)) {
      throw new Error('Validação bloqueada antes do Qwen: o modelo OpenAI selecionado não foi confirmado como GPT-6 Luna.');
    }
    if (automaticReflectionBillingSource(
      selectedPersonalModel.providerID,
      selectedModelInfo?.cost,
      personalProviderAccounts.openai,
    ) !== 'openai-chatgpt-subscription-oauth') {
      throw new Error('Validação bloqueada antes do Qwen: a conta OpenAI ativa não está confirmada como OAuth do ChatGPT. Nenhuma solicitação foi enviada a uma API key.');
    }
    const currentMemory = mirrorStateRef.current?.memory;
    const portraitVersionId = currentMemory?.currentPortrait.versionId;
    if (!portraitVersionId) throw new Error('O retrato atual do Espelho não está disponível.');
    const previousEvaluationIds = new Set((currentMemory.localEvaluations ?? []).map((evaluation) => evaluation.id));
    reflectionOnlyValidationUsedRef.current = true;
    setError(null);
    setMirrorAutomationNotice('Validação isolada: iniciando Qwen e reflexão pessoal; FLUX, comparação e aplicação de imagens estão bloqueados.');
    const outcome = await runLocalMirrorAutonomyCycle(portraitVersionId, true);

    setMirrorOpen(false);
    await new Promise<void>((resolve) => window.setTimeout(resolve, 50));
    setMirrorOpen(true);
    const recovered = await refreshMirrorState();
    const newEvaluations = (recovered.memory.localEvaluations ?? []).filter((evaluation) => !previousEvaluationIds.has(evaluation.id));
    if (newEvaluations.length !== 1) {
      throw new Error(`A validação não recuperou exatamente uma nova avaliação Qwen após reabrir o Espelho (resultado: ${outcome}).`);
    }
    if (!newEvaluations[0]?.personalReflection) {
      throw new Error(`O Qwen foi registrado, mas a reflexão pessoal não foi recuperada após reabrir o Espelho (resultado: ${outcome}).`);
    }
    if (recovered.memory.currentPortrait.versionId !== portraitVersionId) {
      throw new Error('O retrato atual mudou durante a validação; revise o histórico do Espelho.');
    }
    setMirrorAutomationNotice('Validação real concluída: uma análise Qwen e uma reflexão Luna foram recuperadas após reabrir o Espelho. Nenhuma geração, comparação ou aplicação de imagem foi executada.');
  }, [automaticReflectionBillingSource, personalConnectedProviders, personalProviders, personalProviderAccounts, refreshMirrorState, runLocalMirrorAutonomyCycle, selectedModel]);

  useEffect(() => {
    if (!isTauri() || !import.meta.env.DEV) return;
    const handleReflectionValidationShortcut = (event: KeyboardEvent) => {
      if (!event.ctrlKey || !event.altKey || !event.shiftKey || event.code !== 'KeyR') return;
      event.preventDefault();
      void runSpontaneousReflectionValidation().catch((reason: unknown) => {
        setError(friendlyError(reason));
        setMirrorAutomationNotice(friendlyError(reason));
      });
    };
    window.addEventListener('keydown', handleReflectionValidationShortcut);
    return () => window.removeEventListener('keydown', handleReflectionValidationShortcut);
  }, [runSpontaneousReflectionValidation]);

  async function reflectInMirror(portraitDataUrl: string, portraitVersionId: string) {
    setMirrorAutomationNotice(null);
    if (!__NORMANDY_DESKTOP2__ && mirrorState?.memory.localAutonomyEnabled) {
      await runLocalMirrorAutonomyCycle(portraitVersionId);
      return;
    }
    if (!selectedModel || !modelSupportsAttachments(selectedModel.providerID, selectedModel.modelID, personalProviders, true) || !modelSupportsTextOutput(selectedModel.providerID, selectedModel.modelID, personalProviders)) {
      throw new Error('O modelo pessoal selecionado precisa confirmar entrada de imagem e saída de texto. Nenhuma análise visual foi enviada.');
    }
    const portrait = await mirrorImageAttachment(portraitDataUrl, 'retrato-espelho.png');
    let persistenceError: string | null = null;
    let responseCompleted = false;
    const sent = await sendMessage(mirrorObservationPrompt(), [portrait], async (response) => {
      responseCompleted = true;
      if (!response.userMessageId || !response.assistantMessageId) {
        persistenceError = 'A resposta real chegou, mas o OpenCode não retornou os IDs das mensagens; a reflexão não foi registrada.';
        return;
      }
      const fields = extractMirrorObservation(response.text);
      let saved: MirrorReadResult;
      try {
        saved = await openCode.savePersonalMirrorObservation({
          portraitVersionId,
          sessionId: response.sessionId,
          userMessageId: response.userMessageId,
          assistantMessageId: response.assistantMessageId,
          ...fields,
        }, portrait);
        setMirrorState(saved);
        const mirrored = saved.memory.currentPortrait.mirrored
          ? saved.currentPortraitDataUrl
          : await mirrorImageDataUrl(saved.currentPortraitDataUrl);
        setMirrorPortraitDataUrl(mirrored);
      } catch (reason) {
        persistenceError = friendlyError(reason);
        return;
      }
      try {
        if (!__NORMANDY_DESKTOP2__ && saved.memory.autonomyEnabled && fields.aestheticDecision === 'experiment') {
          if (personalImageGenerators.length === 0) {
            setMirrorAutomationNotice('A Normandy preferiu experimentar uma mudança, mas não há gerador visual de custo zero conectado e configurado no perfil pessoal. Nenhuma imagem foi gerada ou alterada.');
          } else if (!fields.changesToTry.trim()) {
            setMirrorAutomationNotice('A Normandy decidiu experimentar, mas não identificou uma mudança concreta na reflexão. Nenhum prompt de geração foi executado.');
          } else if (!selectedModel || !modelSupportsAttachments(selectedModel.providerID, selectedModel.modelID, personalProviders, true) || !modelSupportsTextOutput(selectedModel.providerID, selectedModel.modelID, personalProviders)) {
            setMirrorAutomationNotice('A Normandy preferiu experimentar uma mudança, mas o modelo comparador não confirma entrada de imagem e saída de texto. Nenhuma imagem foi gerada ou alterada.');
          } else {
            const run = await openCode.beginPersonalMirrorAutonomy(portraitVersionId);
            const generator = personalImageGenerators.find((item) => item.providerID === run.generator.providerId && item.modelID === run.generator.modelId);
            if (!generator) {
              await openCode.finishPersonalMirrorAutonomy(run.runId).catch(() => false);
              throw new Error('O catálogo do gerador mudou; nenhuma imagem foi gerada. Atualize os provedores pessoais.');
            }
            setMirrorAutomationNotice(`Experiência estética iniciada pelo modelo visual NVIDIA de custo zero no catálogo: ${generator.providerID}/${generator.modelID}. No final, o modelo comparador decidirá entre adotar e manter o retrato atual.`);
            await runAestheticExperiment(run.runId, portraitVersionId, portraitDataUrl, fields.changesToTry, generator);
          }
        } else if (fields.aestheticDecision === 'maintain') {
          setMirrorAutomationNotice('A Normandy decidiu manter o visual atual; nenhuma geração foi feita.');
        } else if (!__NORMANDY_DESKTOP2__ && saved.memory.autonomyEnabled && fields.aestheticDecision === 'undetermined') {
            setMirrorAutomationNotice('A resposta não trouxe uma decisão estética reconhecível. Nenhuma geração foi feita.');
        }
      } catch (reason) {
        setMirrorAutomationNotice(`A reflexão foi registrada, mas a experiência estética não pôde ser concluída: ${friendlyError(reason)}`);
      }
    });
    if (!sent) throw new Error(persistenceError ?? 'A observação não foi concluída; nenhuma reflexão foi registrada.');
    if (!responseCompleted) throw new Error('A observação foi cancelada; nenhuma reflexão foi registrada.');
    if (persistenceError) throw new Error(`A resposta foi recebida, mas não foi possível registrar a reflexão: ${persistenceError}`);
  }

  async function runAestheticExperiment(
    runId: string,
    portraitVersionId: string,
    portraitDataUrl: string,
    changesToTry: string,
    generator: ImageGeneratorSelection,
  ) {
    try {
      if (!selectedModel || !modelSupportsAttachments(selectedModel.providerID, selectedModel.modelID, personalProviders, true) || !modelSupportsTextOutput(selectedModel.providerID, selectedModel.modelID, personalProviders)) {
        setMirrorAutomationNotice('A autonomia estética ficou pendente: selecione um comparador que aceite imagens e produza texto; nenhum gerador foi chamado.');
        return;
      }
      const generationInput = await mirrorImageAttachment(portraitDataUrl, 'atual-espelho.png', 'current');
      const generated = await openCode.generatePersonalMirrorImage(
        runId,
        activeSessionRef.current ?? '',
        generator,
        mirrorGenerationPrompt(changesToTry),
        generationInput,
      );
      if (generated.providerId !== generator.providerID || generated.modelId !== generator.modelID || !generated.sha256) {
        throw new Error('A resposta do gerador não corresponde ao modelo explicitamente autorizado. O retrato atual foi preservado.');
      }
      const generatedOutput = await mirrorImageAttachment(generated.dataUrl, generated.filename);
      const generatedMirrorDataUrl = await mirrorImageDataUrl(generatedOutput.dataUrl);
      const comparisonCurrent = await mirrorImageAttachment(portraitDataUrl, 'atual-espelho.png', 'current');
      const comparisonGenerated = await mirrorImageAttachment(generatedMirrorDataUrl, 'objetivo-espelho.png', 'target');
      let comparisonResult: CompletedConversationResponse | null = null;
      const comparisonSent = await sendMessage(mirrorComparisonPrompt(), [comparisonCurrent, comparisonGenerated], async (result) => {
        comparisonResult = result;
      });
      if (!comparisonSent || !comparisonResult) {
        setMirrorAutomationNotice('A comparação foi cancelada ou falhou; o retrato atual foi preservado.');
        return;
      }
      const compared = comparisonResult as CompletedConversationResponse;
      if (!compared.userMessageId || !compared.assistantMessageId) {
        throw new Error('A comparação não retornou identificadores reais; o retrato atual foi preservado.');
      }
      const decision = extractMirrorAutonomyDecision(compared.text);
      if (decision === 'undetermined') {
        setMirrorAutomationNotice('A resposta comparativa não contém uma decisão explícita válida. O retrato atual foi preservado.');
        return;
      }
      const result = await openCode.applyPersonalMirrorGeneratedPortrait({
        runId,
        portraitVersionId,
        generator: {
          providerId: generator.providerID,
          modelId: generator.modelID,
          providerName: generator.providerName,
          modelName: generator.modelName,
        },
        generationSha256: generated.sha256,
        comparisonSessionId: compared.sessionId,
        comparisonUserMessageId: compared.userMessageId,
        comparisonAssistantMessageId: compared.assistantMessageId,
        comparisonText: compared.text,
        decision,
        decisionReason: mirrorDecisionReason(compared.text),
      }, generatedOutput, comparisonCurrent, comparisonGenerated);
      setMirrorState(result);
      setMirrorPortraitDataUrl(result.currentPortraitDataUrl);
      setMirrorAutomationNotice(decision === 'adopt_generated'
        ? `A Normandy escolheu e aplicou a versão ${result.memory.currentPortrait.versionId}. A justificativa real está na resposta de comparação da conversa.`
        : 'A Normandy comparou as duas imagens, preferiu manter o retrato atual e arquivou a proposta não escolhida. A justificativa real está na conversa.');
    } finally {
      await openCode.finishPersonalMirrorAutonomy(runId).catch(() => false);
      try { await refreshMirrorState(); }
      catch (reason) { setMirrorAutomationNotice(`Não foi possível atualizar o estado do Espelho: ${friendlyError(reason)}`); }
    }
  }

  const checkConnection = useCallback((showChecking = true, startIfMissing = true): Promise<void> => (
    projectHealthCheckRef.current.run(async () => {
      if (!isTauri()) {
        setVersion(null);
        setQuestionFormsSupported(questionFormPreviewRequested);
        setServerEndpoint(null);
        setOtherOpenCodeInstance(false);
        setConnection((current) => current === 'web_preview' ? current : 'web_preview');
        setError(questionFormPreviewRequested ? null : 'Prévia web: integração OpenCode e recursos nativos ficam disponíveis na janela Normandy Desktop.');
        return;
      }
      if (showChecking) setConnection((current) => current === 'connected' ? 'connected' : 'checking');
      setError(null);
      try {
        // Load and apply the saved preference before health can start the managed server.
        const planningPreference = await openCode.structuredPlanningSettings();
        setStructuredPlanning(planningPreference);
      } catch (reason) {
        setConnection((current) => current === 'error' ? current : 'error');
        setError(`Não foi possível carregar a configuração local antes de verificar o OpenCode: ${friendlyError(reason)}`);
        return;
      }
      let health: OpenCodeHealth;
      try {
        health = await openCode.health(startIfMissing);
      } catch (reason) {
        setServerEndpoint(null);
        setOtherOpenCodeInstance(false);
        setConnection((current) => current === 'disconnected' ? current : 'disconnected');
        setError(friendlyError(reason));
        return;
      }
      setVersion((current) => current === health.version ? current : health.version);
      setQuestionFormsSupported((current) => current === health.formsSupported ? current : health.formsSupported);
      setServerEndpoint((current) => current === health.endpoint ? current : health.endpoint);
      setOtherOpenCodeInstance((current) => current === health.otherInstanceDetected ? current : health.otherInstanceDetected);
      setConnection((current) => current === (health.healthy ? 'connected' : 'error') ? current : health.healthy ? 'connected' : 'error');
      if (!health.healthy) {
        setError('O servidor OpenCode respondeu, mas reportou estado não saudável.');
        return;
      }
      try {
        setStructuredPlanning(await openCode.structuredPlanningSettings());
      } catch (reason) {
        setError(`OpenCode está conectado, mas as preferências locais não puderam ser atualizadas: ${friendlyError(reason)}`);
      }
      try {
        await refreshProvidersRef.current();
      } catch (reason) {
        // The health endpoint already confirmed API availability; a provider-catalog failure
        // is reported separately and must not make the connection badge flap to disconnected.
        setError(`OpenCode está conectado, mas o catálogo de provedores falhou: ${friendlyError(reason)}`);
      }
    })
  ), []);

  const setStructuredPlanningPreference = useCallback(async (enabled: boolean) => {
    const settings = await openCode.setStructuredPlanningEnabled(enabled);
    setStructuredPlanning(settings);
    return settings;
  }, []);

  const refreshSessions = useCallback(async (directory: string) => {
    if (!isTauri()) {
      setError('A consulta de sessões requer a janela nativa Normandy Desktop.');
      return;
    }
    const requestStartedAt = Date.now();
    const requestedContext = instructionContextKey(false, directory, null);
    try {
      const [fetched, visualReferences] = await Promise.all([
        openCode.sessions(directory),
        openCode.visualPreviewSessions(directory).catch(() => []),
      ]);
      const originContext = workspaceContextForDirectory(directory);
      const existingState = workspaceStateStore.get(originContext);
      const mergedSessions = reconcileSessionsFromServer(fetched, existingState.sessions, requestStartedAt, requestedContext);
      const knownSessions = new Set(mergedSessions.map((session) => session.id));
      workspaceStateStore.patchWorkspace(originContext, {
        sessions: [...mergedSessions, ...visualReferences.filter((reference) => !knownSessions.has(reference.sessionId))
          .map((reference) => ({ id: reference.sessionId, title: reference.title }))],
      });
      if (activeInstanceRef.current !== 'project' || instructionContextKey(false, projectRef.current ?? '', null) !== requestedContext) return;
      setSessions((current) => {
        const reconciled = reconcileSessionsFromServer(fetched, current, requestStartedAt, requestedContext);
        const known = new Set(reconciled.map((session) => session.id));
        return [...reconciled, ...visualReferences.filter((reference) => !known.has(reference.sessionId))
          .map((reference) => ({ id: reference.sessionId, title: reference.title }))];
      });
    }
    catch (reason) {
      if (activeInstanceRef.current !== 'project' || instructionContextKey(false, projectRef.current ?? '', null) !== requestedContext) return;
      setSessions((current) => current.map((session) => {
        const { active: _active, executionStatus: _status, executionObservedAt: _observed, executionEventTimestamp: _eventTimestamp, ...preserved } = session;
        return preserved;
      }));
      setError(friendlyError(reason));
    }
  }, [projectRegistrySnapshot, workspaceContext, project, personalMode]);

  useEffect(() => {
    if (!startupReady || (isTauri() && personalMode) || isActivityVisualPreview || sessionMenuPreview || instructionsPreview || personalityPreview) return;
    return startHealthPolling(checkConnection);
  }, [checkConnection, isActivityVisualPreview, personalMode, startupReady]);
  useEffect(() => {
    if (!startupReady || personalMode || !project || connection !== 'connected' || (activeSection !== 'chat' && activeSection !== 'sessions')) return;
    void refreshSessions(project);
    const timer = window.setInterval(() => { void refreshSessions(project); }, 15_000);
    return () => window.clearInterval(timer);
  }, [activeSection, project, connection, refreshSessions, personalMode, sessionStatusRefreshNonce, startupReady]);
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    const reconcile = () => {
      if (!active) return;
      const operations = taskCoordinator.getActiveOperations().filter((operation) => (
        operation.instance === 'personal' ? personalConnection : connection
      ) === 'connected');
      void Promise.all(operations.map((operation) => reconcileActiveChatOperationFromOpenCode(operation)));
    };
    reconcile();
    const timer = window.setInterval(reconcile, 2_500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [connection, personalConnection]);
  useEffect(() => {
    if (!startupReady || !personalMode || !isTauri() || personalityPreview || instructionsPreview || sessionMenuPreview || isActivityVisualPreview) return;
    let active = true;
    const stopHealthPolling = startHealthPolling(async () => {
      const healthy = await checkPersonalConnection();
      if (active && healthy) await refreshPersonalSessions();
    });
    void refreshMirrorState().catch((reason: unknown) => { if (active) setMirrorLoadError(friendlyError(reason)); });
    void refreshLocalMirrorGeneratorStatus().catch(() => undefined);
    void refreshLocalMirrorVisionStatus().catch(() => undefined);
    return () => { active = false; stopHealthPolling(); };
  }, [personalMode, checkPersonalConnection, refreshPersonalSessions, refreshMirrorState, refreshLocalMirrorGeneratorStatus, refreshLocalMirrorVisionStatus, personalityPreview, instructionsPreview, sessionMenuPreview, isActivityVisualPreview, startupReady]);

  useEffect(() => {
    const memory = mirrorState?.memory;
    if (!isTauri() || !personalMode || !memory?.localAutonomyEnabled) return;

    const intervalMinutes = memory.localAutonomyIntervalMinutes ?? DEFAULT_LOCAL_MIRROR_AUTONOMY_INTERVAL_MINUTES;
    const maxAttempts = memory.localAutonomyMaxAttempts ?? DEFAULT_LOCAL_MIRROR_AUTONOMY_MAX_ATTEMPTS;
    if (!localMirrorGeneratorStatus.configured || !localMirrorVisionStatus.configured) {
      setMirrorAutomationNotice('A iniciativa espontânea está ativada, mas requer FLUX.2 Klein 4B e Qwen3-VL 2B locais configurados. Nenhuma inferência foi iniciada.');
      return;
    }

    if (localAutonomySessionAttemptsRef.current >= maxAttempts) {
      if (localAutonomyLimitNoticeRef.current !== maxAttempts) {
        localAutonomyLimitNoticeRef.current = maxAttempts;
        setMirrorAutomationNotice(`Limite de ${maxAttempts} tentativas espontâneas atingido nesta sessão do aplicativo. O contador reinicia quando o aplicativo for reaberto.`);
      }
      return;
    }

    let lastAttemptNotice: string | null = null;
    return startLocalMirrorAutonomyScheduler({
      intervalMs: intervalMinutes * 60_000,
      maxAttempts,
      getAttemptCount: () => localAutonomySessionAttemptsRef.current,
      recordAttempt: () => {
        localAutonomyLimitNoticeRef.current = null;
        return ++localAutonomySessionAttemptsRef.current;
      },
      canRun: () => Boolean(
        personalModeRef.current
        && mirrorStateRef.current?.memory.localAutonomyEnabled
        && !sendingRef.current
        && !localMirrorCommandInFlightRef.current
        && !localAutonomyCycleInFlightRef.current,
      ),
      runAttempt: async (attempt, limit) => {
        const currentVersionId = mirrorStateRef.current?.memory.currentPortrait.versionId;
        const runCycle = localAutonomyCycleRef.current;
        if (!currentVersionId || !runCycle) throw new Error('O retrato atual ou o ciclo local do Espelho não está disponível.');
        setMirrorAutomationNotice(`Iniciativa espontânea: tentativa ${attempt}/${limit} desta sessão. A análise ocorre somente em Vulkan local.`);
        const outcome = await runCycle(currentVersionId);
        lastAttemptNotice = `${localAutonomyOutcomeMessage(outcome)} Tentativa ${attempt}/${limit} desta sessão.`;
        setMirrorAutomationNotice(lastAttemptNotice);
      },
      onError: (reason, attempt) => {
        lastAttemptNotice = `A tentativa espontânea ${attempt}/${maxAttempts} falhou: ${friendlyError(reason)}. O retrato atual foi preservado.`;
        setMirrorAutomationNotice(lastAttemptNotice);
      },
      onLimitReached: () => {
        if (localAutonomyLimitNoticeRef.current === maxAttempts) return;
        localAutonomyLimitNoticeRef.current = maxAttempts;
        const limitNotice = `Limite de ${maxAttempts} tentativas espontâneas atingido nesta sessão do aplicativo. O contador reinicia quando o aplicativo for reaberto.`;
        setMirrorAutomationNotice(lastAttemptNotice ? `${lastAttemptNotice} ${limitNotice}` : limitNotice);
      },
    });
  }, [personalMode, mirrorState?.memory.localAutonomyEnabled, mirrorState?.memory.localAutonomyIntervalMinutes, mirrorState?.memory.localAutonomyMaxAttempts, localMirrorGeneratorStatus.configured, localMirrorVisionStatus.configured]);

  useEffect(() => () => {
    const activeId = activeSessionRef.current;
    const activeContext = workspaceContextForDirectory(projectRef.current, activeInstanceRef.current);
    if (activeId && !workspaceSlotKeepsSession(activeContext, activeId)) {
      if (personalMode) void openCode.personalUnwatchSession(activeId).catch(() => undefined);
      else if (project) void openCode.unwatchSession(project, activeId).catch(() => undefined);
    }
  }, [project, personalMode]);

  function projectSwitchBlockReason(): string | null {
    if (projectFinishStageIsRunning()) return 'Aguarde a finalização de etapa terminar antes de trocar de projeto.';
    const activeOperations = taskCoordinator.getActiveOperations();
    if (activeOperations.length === 0 && (sending || visualPreviewBusy || worktreeBlockingStatuses.includes(executionStatus)
      || Boolean(activeProjectExecutionContext?.sessionId && isSessionRunning(activeProjectExecutionContext.sessionId))
      || Boolean(visualPreviewState && !visualPreviewState.applied))) return 'Aguarde a execução atual terminar ou seu estado ser reconciliado antes de trocar de projeto.';
    return null;
  }

  function applySelectedProject(snapshot: ProjectRegistrySnapshot, projectId: string | null, directory: string | null): void {
    persistVisibleWorkspaceState();
    setProjectRegistrySnapshot(snapshot);
    setProjectRegistryError(null);
    const currentProjectId = projectRegistrySnapshot?.selectedProjectId ?? null;
    const currentDirectory = project;
    if (currentProjectId === projectId && currentDirectory === directory && !personalMode) return;
    if (sessionId && !workspaceSlotKeepsSession(workspaceContext, sessionId)) {
      if (personalMode) void openCode.personalUnwatchSession(sessionId).catch(() => undefined);
      else if (project) void openCode.unwatchSession(project, sessionId).catch(() => undefined);
    }
    activeSessionRef.current = null;
    setSelectedWorktreeDirectory(null);
    setProjectRoot(directory ?? '');
    setPersonalMode(false);
    setPreparedProjectVisualAnalysis(null);
    setError(null);
  }

  function selectedDirectoryFor(snapshot: ProjectRegistrySnapshot, projectId: string, worktreeId?: string | null): string | null {
    const record = snapshot.projects.find((item) => item.id === projectId);
    const availability = snapshot.availability.find((item) => item.projectId === projectId);
    if (!record || !availability?.available) return null;
    const selectedWorktree = record.worktrees.find((item) => item.id === (worktreeId ?? snapshot.selectedWorktreeId ?? record.selectedWorktreeId));
    if (selectedWorktree && normalizedDirectory(selectedWorktree.directory) === normalizedDirectory(availability.directory)) return selectedWorktree.directory;
    return availability.directory;
  }

  async function persistVisibleProjectSession(): Promise<void> {
    const projectId = projectRegistrySnapshot?.selectedProjectId;
    if (personalMode || !projectId || !sessionId || !isTauri()) return;
    const worktreeId = projectRegistrySnapshot.projects.find((item) => item.id === projectId)?.selectedWorktreeId;
    if (!worktreeId) throw new Error('A worktree ativa não está registrada no catálogo.');
    const snapshot = await projectRegistry.setSession(projectId, worktreeId, sessionId);
    setProjectRegistrySnapshot((current) => current ? {
      ...current,
      projects: current.projects.map((item) => item.id === projectId
        ? mergeProjectSessionMetadata(item, snapshot.projects.find((saved) => saved.id === projectId))
        : item),
    } : snapshot);
  }

  function mergeProjectSessionMetadata(projectRecord: ProjectRecord, savedRecord: ProjectRecord | undefined): ProjectRecord {
    if (!savedRecord) return projectRecord;
    return {
      ...projectRecord,
      worktrees: projectRecord.worktrees.map((worktree) => {
        const savedWorktree = savedRecord.worktrees.find((item) => item.id === worktree.id);
        return savedWorktree ? { ...worktree, selectedSessionId: savedWorktree.selectedSessionId } : worktree;
      }),
    };
  }

  async function selectProjectTab(projectId: string, worktreeId?: string, allowDuringOperation = false): Promise<void> {
    const blocked = projectSwitchBlockReason();
    if (blocked && !allowDuringOperation) { setProjectRegistryError(blocked); return; }
    setProjectRegistryBusy(true);
    try {
      await persistVisibleProjectSession();
      // Selection is atomic with tab creation in the native registry.
      const snapshot = await projectRegistry.select(projectId, worktreeId);
      const directory = selectedDirectoryFor(snapshot, projectId, snapshot.selectedWorktreeId);
      if (!directory) {
        setProjectRegistrySnapshot(snapshot);
        setProjectRegistryError('A pasta deste projeto não está disponível. Reassocie uma pasta existente antes de abri-lo.');
        return;
      }
      applySelectedProject(snapshot, projectId, directory);
    } catch (reason) { setProjectRegistryError(friendlyError(reason)); }
    finally { setProjectRegistryBusy(false); }
  }

  async function closeProjectTab(projectId: string, worktreeId: string): Promise<void> {
    const blocked = projectSwitchBlockReason();
    const isSelected = projectRegistrySnapshot?.selectedProjectId === projectId
      && projectRegistrySnapshot.selectedWorktreeId === worktreeId;
    if (blocked && isSelected) { setProjectRegistryError(blocked); return; }
    setProjectRegistryBusy(true);
    try {
      if (isSelected) await persistVisibleProjectSession();
      const snapshot = await projectRegistry.close(projectId, worktreeId);
      const nextId = snapshot.selectedProjectId;
      if (isSelected) {
        applySelectedProject(snapshot, nextId, nextId ? selectedDirectoryFor(snapshot, nextId, snapshot.selectedWorktreeId) : null);
      } else {
        setProjectRegistrySnapshot(snapshot);
      }
    } catch (reason) { setProjectRegistryError(friendlyError(reason)); }
    finally { setProjectRegistryBusy(false); }
  }

  async function reassociateProject(projectId: string): Promise<void> {
    const blocked = projectSwitchBlockReason();
    if (blocked) { setProjectRegistryError(blocked); return; }
    if (!isTauri()) return;
    const selected = await open({ directory: true, multiple: false, title: 'Reassocie a pasta existente deste projeto' });
    if (typeof selected !== 'string') return;
    setProjectRegistryBusy(true);
    try {
      await persistVisibleProjectSession();
      const snapshot = await projectRegistry.reassociate(projectId, selected);
      applySelectedProject(snapshot, projectId, selectedDirectoryFor(snapshot, projectId));
    } catch (reason) { setProjectRegistryError(friendlyError(reason)); }
    finally { setProjectRegistryBusy(false); }
  }

  async function chooseProject() {
    const blocked = projectSwitchBlockReason();
    if (blocked) { setProjectRegistryError(blocked); return; }
    if (!isTauri()) {
      setError('A seleção de pastas requer a janela nativa Normandy Desktop.');
      return;
    }
    const selected = await open({
      directory: true,
      multiple: false,
      title: 'Selecione a pasta do projeto',
      ...(nativeTestProject ? { defaultPath: nativeTestProject } : {}),
    });
    if (typeof selected === 'string') {
      const changedDuringPicker = projectSwitchBlockReason();
      if (changedDuringPicker) { setProjectRegistryError(changedDuringPicker); return; }
      setProjectRegistryBusy(true);
      try {
        await persistVisibleProjectSession();
        const snapshot = await projectRegistry.register(selected);
        const projectId = snapshot.selectedProjectId;
        if (!projectId) throw new Error('O catálogo não selecionou o projeto cadastrado.');
        applySelectedProject(snapshot, projectId, selectedDirectoryFor(snapshot, projectId) ?? selected);
      } catch (reason) { setProjectRegistryError(friendlyError(reason)); }
      finally { setProjectRegistryBusy(false); }
    }
  }

  async function createProjectWorktree(projectId: string, baseWorktreeId: string): Promise<void> {
    const blocked = projectSwitchBlockReason();
    if (blocked) { setProjectRegistryError(blocked); return; }
    if (!isTauri()) { setProjectRegistryError('A criação de worktrees requer a janela nativa Normandy Desktop.'); return; }
    setProjectRegistryBusy(true);
    try {
      await persistVisibleProjectSession();
      const snapshot = await projectRegistry.createWorktree(projectId, baseWorktreeId);
      const directory = selectedDirectoryFor(snapshot, projectId, snapshot.selectedWorktreeId);
      if (!directory) throw new Error('A nova worktree foi criada, mas não ficou disponível no catálogo.');
      applySelectedProject(snapshot, projectId, directory);
    } catch (reason) { setProjectRegistryError(friendlyError(reason)); }
    finally { setProjectRegistryBusy(false); }
  }

  async function selectProjectWorktreeDirectory(projectDirectory: string): Promise<void> {
    const switchRevision = ++worktreeSwitchRevisionRef.current;
    const switchProject = project;
    const stillCurrent = () => switchRevision === worktreeSwitchRevisionRef.current
      && projectRef.current === switchProject && !personalModeRef.current;
    const runningStatuses: SessionExecutionStatus[] = ['preparing', 'checking_session', 'waiting_model', 'running', 'running_tool', 'testing', 'awaiting_authorization', 'awaiting_input', 'processing', 'cancelling', 'reconnecting'];
    if (!isTauri() || personalMode || !projectRoot) throw new Error('A seleção de worktree requer um projeto aberto na janela desktop.');
    const activeOperations = taskCoordinator.getActiveOperations();
    if (projectFinishStageIsRunning()
      || activeOperations.some((operation) => !operation.monitoringReady)
      || (activeOperations.length === 0 && (sending || visualPreviewBusy || runningStatuses.includes(executionStatus) || (sessionId && isSessionRunning(sessionId))))
      || Boolean(visualPreviewState && !visualPreviewState.applied && activeOperations.length === 0)) {
      throw new Error('A troca de worktree está bloqueada enquanto há uma execução ou prévia visual pendente.');
    }
    const localServer = await projectEnvironment.devServerStatus(project);
    if (!stillCurrent()) throw new Error('A seleção do projeto mudou durante a verificação; nenhuma worktree foi trocada.');
    if (localServer.scriptName && localServer.state !== 'stopped') {
      throw new Error('O servidor gerenciado pode continuar ativo ou sem associação confirmada. Pare-o explicitamente antes de trocar de worktree.');
    }
    const refreshed = await projectEnvironment.worktrees(project);
    if (!stillCurrent()) throw new Error('A seleção do projeto mudou durante a consulta ao Git; nenhuma worktree foi trocada.');
    const trusted = refreshed.worktrees.find((item) => normalizedDirectory(item.projectDirectory) === normalizedDirectory(projectDirectory));
    if (!trusted || trusted.prunable || trusted.locked || !trusted.projectDirectoryAvailable) throw new Error('A worktree deixou de estar disponível, não contém o subdiretório selecionado ou está bloqueada no Git; atualize o ambiente e tente novamente.');
    if (trusted.current) return;
    const currentWorktree = refreshed.worktrees.find((item) => item.current);
    if (currentWorktree && !confirmWorktreeSwitch(currentWorktree, trusted, (message) => window.confirm(message))) return;
    const registryProjectId = projectRegistrySnapshot?.selectedProjectId;
    if (registryProjectId) {
      persistVisibleWorkspaceState();
      const registrySnapshot = await projectRegistry.register(trusted.projectDirectory);
      if (registrySnapshot.selectedProjectId !== registryProjectId) throw new Error('A worktree não pôde ser vinculada sem ambiguidade ao projeto atual; nenhuma worktree foi trocada.');
      setProjectRegistrySnapshot(registrySnapshot);
    }

    const oldProject = project;
    const oldSession = sessionId;
    if (oldSession && !workspaceSlotKeepsSession(workspaceContext, oldSession)) await openCode.unwatchSession(oldProject, oldSession);
    if (!stillCurrent()) throw new Error('A seleção mudou antes de concluir a troca; a sessão atual foi preservada.');
    if (oldProject && (!oldSession || !taskCoordinator.protectsWatcher(workspaceContext, oldSession))) removeStoredVisualPreviewContext(oldProject, oldSession);
    activeSessionRef.current = null;
    setSelectedWorktreeDirectory(trusted.projectDirectory);
    setSessions([]);
    setSessionId(null);
    setMessages([]);
    setVisualPreview(null);
    setVisualPreviewHistory([]);
    setVisualPreviewClosed(false);
    setVisualTaskReferences(null);
    setVisualPreviewDraft(null);
    setExecutionStatus('idle');
    setExecutionError(null);
    setError(null);
    setCanAbortSession(false);
  }

  function enterPersonalMode() {
    if (personalMode) return;
    const blocked = projectSwitchBlockReason();
    if (blocked) { setProjectRegistryError(blocked); return; }
    if (sessionId && !workspaceSlotKeepsSession(workspaceContext, sessionId)) {
      void (personalMode ? openCode.personalUnwatchSession(sessionId) : project ? openCode.unwatchSession(project, sessionId) : Promise.resolve()).catch(() => undefined);
    }
    activeSessionRef.current = null;
    setPersonalMode(true); setSessionId(null); setMessages([]); setExecutionStatus('idle'); setExecutionError(null); setError(null);
  }

  function enterProjectMode() {
    const blocked = projectSwitchBlockReason();
    if (blocked) { setProjectRegistryError(blocked); return; }
    if (personalMode && sessionId) void openCode.personalUnwatchSession(sessionId).catch(() => undefined);
    activeSessionRef.current = null;
    setPersonalMode(false); setSessionId(null); setMessages([]); setExecutionStatus('idle'); setExecutionError(null); setError(null);
    if (!project) void chooseProject();
  }

  function navigateWorkspace(section: WorkspaceSection) {
    if (section === 'visualqa' && personalMode) {
      if (sending || visualPreviewBusy || projectFinishStageIsRunning()) { setError('Aguarde a operação atual terminar antes de abrir a QA Visual.'); return; }
      enterProjectMode();
      setActiveSection(section);
      return;
    }
    if (section === 'project' && personalMode) {
      const blocked = projectSwitchBlockReason();
      if (blocked) {
        setProjectRegistryError(blocked);
        return;
      }
      enterProjectMode();
    }
    if (section === 'mirror') {
      if (settingsOpen) setSettingsOpen(false);
      if (!personalMode) {
        const blocked = projectSwitchBlockReason();
        if (blocked) {
          setProjectRegistryError(blocked);
          return;
        }
        enterPersonalMode();
      }
      setActiveSection(section);
      refreshMirrorWorkspace();
      return;
    }
    if (section === 'sessions') {
      if (personalMode) void refreshPersonalSessions();
      else if (project) void refreshSessions(project);
    }
    if (section !== 'settings' && settingsOpen) setSettingsOpen(false);
    if (section === 'settings') setSettingsOpen(true);
    setActiveSection(section);
  }

  function refreshMirrorWorkspace() {
    setMirrorLoading(true);
    setMirrorLoadError(null);
    void Promise.all([refreshMirrorState(), refreshPersonalImageGeneratorCatalog(), refreshLocalMirrorGeneratorStatus(), refreshLocalMirrorVisionStatus()])
      .catch((reason: unknown) => setMirrorLoadError(friendlyError(reason)))
      .finally(() => setMirrorLoading(false));
  }

  function openPersonalityEditor() {
    if (sending) { setError('Aguarde a execução pessoal terminar antes de alterar a personalidade.'); return; }
    setSettingsOpen(false);
    setActiveSection('chat');
    setPersonalityOpen(true);
  }

  async function reconcilePendingQuestionForms(targetSessionId: string, directory: string) {
    if (!isTauri() || !questionFormsSupportedRef.current || !directory) return;
    const key = sessionActivityKey('project', targetSessionId, directory);
    const forms = (await openCode.pendingForms(directory, targetSessionId)).map((form) => ({
      ...form,
      conversationSessionID: targetSessionId,
      conversationDirectory: directory,
    }));
    if (activeInstanceRef.current !== 'project' || activeSessionRef.current !== targetSessionId
      || normalizedDirectory(projectRef.current) !== normalizedDirectory(directory)) return;
    const pendingIds = new Set(forms.map((form) => form.id));
    if (forms.length > 0) resolvedQuestionFormsBySessionRef.current.delete(key);
    setActivitiesBySession((current) => {
      let next = current[key] ?? [];
      for (const form of forms) {
        next = mergeSessionActivity(next, {
          instance: 'project',
          sessionId: targetSessionId,
          eventId: `form-recovered:${form.id}`,
          eventType: 'session.form.created',
          activityId: `form:${form.id}`,
          activityKind: 'tool',
          activityStatus: 'waiting',
          title: form.title,
          tool: 'question',
          formId: form.id,
          form,
        }, targetSessionId);
      }
      next = next.map((activity) => activity.tool === 'question' && activity.formId
        && activity.status === 'waiting' && !pendingIds.has(activity.formId)
        ? { ...activity, form: undefined, status: 'interrupted', title: 'Pergunta encerrada durante a reconexão', updatedAt: Date.now() }
        : activity);
      return { ...current, [key]: next };
    });
  }

  async function replyToQuestionForm(form: OpenCodePendingForm, answer: OpenCodeFormAnswer) {
    const targetSessionId = form.conversationSessionID ?? activeSessionRef.current;
    const sessionDirectory = form.directory ?? projectRef.current;
    const conversationDirectory = form.conversationDirectory ?? projectRef.current;
    const sessionForRequest = form.sessionID;
    if (questionFormPreviewRequested && targetSessionId) {
      const key = sessionActivityKey('project', targetSessionId, conversationDirectory);
      resolvedQuestionFormsBySessionRef.current.add(key);
      setActivitiesBySession((current) => ({
        ...current,
        [key]: mergeSessionActivity(current[key] ?? [], {
          instance: 'project', sessionId: targetSessionId, eventId: `preview-form-replied:${Date.now()}`,
          eventType: 'session.form.replied', activityId: `form:${form.id}`, activityKind: 'tool',
          activityStatus: 'completed', title: 'Prévia · resposta selecionada', tool: 'question', formId: form.id,
        }, targetSessionId),
      }));
      setExecutionStatus('completed');
      void answer;
      return;
    }
    if (!questionFormsSupportedRef.current || activeInstanceRef.current !== 'project' || !targetSessionId
      || !sessionForRequest || !sessionDirectory || !conversationDirectory) {
      throw new Error('A sessão atual não oferece o protocolo Forms necessário para responder esta pergunta.');
    }
    if (activeSessionRef.current !== targetSessionId
      || normalizedDirectory(projectRef.current) !== normalizedDirectory(conversationDirectory)) {
      throw new Error('Esta pergunta pertence a outra sessão ou worktree. Reabra a sessão que a gerou antes de responder.');
    }
    if (questionFormRequestsRef.current.has(form.id)) return;
    questionFormRequestsRef.current.add(form.id);
    try {
      const result = await openCode.replyToForm(sessionDirectory, sessionForRequest, form.id, answer);
      if (activeSessionRef.current !== targetSessionId || activeInstanceRef.current !== 'project'
        || normalizedDirectory(projectRef.current) !== normalizedDirectory(conversationDirectory)) return;
      const key = sessionActivityKey('project', targetSessionId, conversationDirectory);
      resolvedQuestionFormsBySessionRef.current.add(key);
      setActivitiesBySession((current) => ({
        ...current,
        [key]: mergeSessionActivity(current[key] ?? [], {
          instance: 'project', sessionId: targetSessionId, directory: conversationDirectory,
          eventId: `form-replied-ui:${form.id}:${Date.now()}`,
          eventType: 'session.form.replied', activityId: `form:${form.id}`,
          activityKind: 'tool', activityStatus: 'completed',
          title: 'Pergunta respondida · execução retomada', tool: 'question', formId: form.id,
        }, targetSessionId),
      }));
      setExecutionStatus('processing');
      setExecutionError(null);
      setCanAbortSession(true);
      if (result !== 'answered') throw new Error('O OpenCode não confirmou a resposta ao formulário.');
    } finally {
      questionFormRequestsRef.current.delete(form.id);
    }
  }

  async function cancelQuestionForm(form: OpenCodePendingForm) {
    const targetSessionId = form.conversationSessionID ?? activeSessionRef.current;
    const sessionDirectory = form.directory ?? projectRef.current;
    const conversationDirectory = form.conversationDirectory ?? projectRef.current;
    const sessionForRequest = form.sessionID;
    if (questionFormPreviewRequested && targetSessionId) {
      const key = sessionActivityKey('project', targetSessionId, conversationDirectory);
      setActivitiesBySession((current) => ({
        ...current,
        [key]: mergeSessionActivity(current[key] ?? [], {
          instance: 'project', sessionId: targetSessionId, eventId: `preview-form-cancelled:${Date.now()}`,
          eventType: 'session.form.cancelled', activityId: `form:${form.id}`, activityKind: 'tool',
          activityStatus: 'cancelled', title: 'Prévia · pergunta cancelada', tool: 'question', formId: form.id,
        }, targetSessionId),
      }));
      setExecutionStatus('interrupted');
      return;
    }
    if (!questionFormsSupportedRef.current || activeInstanceRef.current !== 'project' || !targetSessionId
      || !sessionForRequest || !sessionDirectory || !conversationDirectory) {
      throw new Error('A sessão atual não oferece o protocolo Forms necessário para cancelar esta pergunta.');
    }
    if (activeSessionRef.current !== targetSessionId
      || normalizedDirectory(projectRef.current) !== normalizedDirectory(conversationDirectory)) {
      throw new Error('Esta pergunta pertence a outra sessão ou worktree. Reabra a sessão que a gerou antes de cancelar.');
    }
    if (questionFormRequestsRef.current.has(form.id)) return;
    questionFormRequestsRef.current.add(form.id);
    try {
      const result = await openCode.cancelForm(sessionDirectory, sessionForRequest, form.id);
      if (activeSessionRef.current !== targetSessionId || activeInstanceRef.current !== 'project'
        || normalizedDirectory(projectRef.current) !== normalizedDirectory(conversationDirectory)) return;
      const key = sessionActivityKey('project', targetSessionId, conversationDirectory);
      setActivitiesBySession((current) => ({
        ...current,
        [key]: mergeSessionActivity(current[key] ?? [], {
          instance: 'project', sessionId: targetSessionId, directory: conversationDirectory,
          eventId: `form-cancelled-ui:${form.id}:${Date.now()}`,
          eventType: 'session.form.cancelled', activityId: `form:${form.id}`,
          activityKind: 'tool', activityStatus: 'cancelled',
          title: 'Pergunta cancelada', tool: 'question', formId: form.id,
        }, targetSessionId),
      }));
      setExecutionStatus('processing');
      setCanAbortSession(true);
      setExecutionError(null);
      if (result !== 'cancelled') throw new Error('O OpenCode não confirmou o cancelamento do formulário.');
    } finally {
      questionFormRequestsRef.current.delete(form.id);
    }
  }

  function updateAutomaticScreenshotActivity(
    directory: string,
    targetSessionId: string,
    requestId: string,
    status: SessionActivity['status'],
    detail: string,
    filename?: string,
  ): void {
    const key = sessionActivityKey('project', targetSessionId, directory);
    const activity: SessionActivity = {
      id: `automatic-screenshot:${requestId}`,
      sessionId: targetSessionId,
      requestId,
      kind: 'operation',
      title: status === 'running' ? 'Captura visual automática' : status === 'completed' ? 'Screenshot salva' : 'Screenshot automática bloqueada',
      status,
      timestamp: Date.now(),
      tool: 'screenshot',
      ...(filename ? { filePath: filename } : {}),
      detail,
    };
    setActivitiesBySession((current) => {
      const previous = current[key] ?? [];
      const next = [...previous.filter((item) => item.id !== activity.id), activity]
        .sort((left, right) => left.timestamp - right.timestamp);
      return { ...current, [key]: next };
    });
  }

  async function captureTaskVisualChange(
    directory: string,
    targetSessionId: string,
    requestId: string,
    record: TaskChangeRecord,
    prompt: string,
    correlatedResponse: ChatMessage | null,
  ): Promise<void> {
    if (!record.projectId || record.sessionId !== targetSessionId || record.requestId !== requestId
      || !taskChangeRequiresVisualCapture(record)) return;
    const key = automaticScreenshotRequestKey(record.projectId, targetSessionId, requestId);
    if (automaticScreenshotRequestsRef.current.has(key)) return;
    automaticScreenshotRequestsRef.current.add(key);
    updateAutomaticScreenshotActivity(directory, targetSessionId, requestId, 'running', 'Diff real de arquivos visuais detectado; validando a worktree e reutilizando ou iniciando somente os serviços locais necessários.');
    try {
      const result = await captureAutomaticVisualScreenshot(directory, prompt, requestId);
      const dataUrl = await openCode.projectScreenshotReadManual(result.worktreeDirectory, result.route, result.filename);
      const attachment: ChatAttachment = {
        id: `automatic-screenshot:${record.projectId}:${targetSessionId}:${requestId}`,
        filename: result.filename,
        mime: 'image/png',
        size: Math.floor((dataUrl.length - dataUrl.indexOf(',') - 1) * 3 / 4),
        dataUrl,
        role: null,
      };
      const context = projectWorkspaceContextForDirectory(projectRegistrySnapshotRef.current, directory);
      const session = workspaceStateStore.get(context).sessionStates[targetSessionId];
      if (session) {
        const nextMessages = attachScreenshotToAssistantResponse(
          session.messages, targetSessionId, requestId, attachment, correlatedResponse,
        );
        workspaceStateStore.patchSession(context, targetSessionId, { messages: nextMessages });
        if (activeSessionRef.current === targetSessionId && normalizedDirectory(projectRef.current) === normalizedDirectory(directory)) {
          setMessages(nextMessages);
        }
      }
      updateAutomaticScreenshotActivity(directory, targetSessionId, requestId, 'completed', `Captura real salva em screenshots/${result.projectRelativePath} e na biblioteca compartilhada.`, `screenshots/${result.projectRelativePath}`);
    } catch (reason) {
      const detail = reason instanceof Error ? reason.message : 'A captura real não pôde ser concluída.';
      updateAutomaticScreenshotActivity(directory, targetSessionId, requestId, 'failed', `Bloqueio real: ${detail}`);
    }
  }

  async function refreshTaskConclusions(
    targetSessionId: string,
    personal: boolean,
    directory: string,
    automaticScreenshotRequestId?: string,
  ): Promise<{ messages: unknown[]; activityHistory: OpenCodeRuntimeEvent[] }> {
    const key = sessionActivityKey(personal ? 'personal' : 'project', targetSessionId, directory);
    const revision = (taskConclusionRefreshRevisionRef.current.get(key) ?? 0) + 1;
    taskConclusionRefreshRevisionRef.current.set(key, revision);
    const [history, activityHistory] = await Promise.all(personal
      ? [openCode.personalMessages(targetSessionId), openCode.personalActivityHistory(targetSessionId)]
      : [openCode.messages(directory, targetSessionId), openCode.activityHistory(directory, targetSessionId)]);
    const requestIds = taskChangeRequestIdsFromHistory(history, targetSessionId);
    let captureLoadError: string | undefined;
    const [changeRecords, manualCompletions] = requestIds.length === 0 ? [[], []] : await Promise.all([
      (personal
      ? openCode.personalTaskChanges(targetSessionId, requestIds)
      : openCode.taskChanges(directory, targetSessionId, requestIds)).catch((reason: unknown) => {
        captureLoadError = `Não foi possível recuperar os registros de diff: ${friendlyError(reason)}`;
        return [];
      }),
      Promise.all(requestIds.map((requestId) => personal
        ? openCode.personalManualTaskCompletions(targetSessionId, requestId)
        : openCode.manualTaskCompletions(directory, targetSessionId, requestId).catch(() => [])))
        .then((records) => records.flat())
        .catch(() => []),
    ]);
    if (taskConclusionRefreshRevisionRef.current.get(key) !== revision) return { messages: history, activityHistory };
    if (!personal && automaticScreenshotRequestId) {
      const changeRecord = changeRecords.find((record) => record.sessionId === targetSessionId
        && record.requestId === automaticScreenshotRequestId);
      if (changeRecord && taskChangeRequiresVisualCapture(changeRecord)) {
        const requestMessage = chatMessagesFromHistory(history, targetSessionId)
          .find((message) => message.role === 'user'
            && (message.id === automaticScreenshotRequestId || message.requestId === automaticScreenshotRequestId));
        const correlatedResponse = assistantResponseFromHistory(history, targetSessionId, automaticScreenshotRequestId);
        void captureTaskVisualChange(directory, targetSessionId, automaticScreenshotRequestId, changeRecord,
          requestMessage?.text ?? '', correlatedResponse);
      }
    }
    const operations = activityHistory.reduce<SessionActivity[]>(
      (items, event) => mergeSessionActivity(items, event, targetSessionId),
      [],
    );
    const projectScope = personal ? 'personal' : directory;
    setActivitiesBySession((current) => ({
      ...current,
      [key]: activityHistory.reduce<SessionActivity[]>((items, event) => mergeSessionActivity(items, event, targetSessionId), current[key] ?? []),
    }));
    setConclusionsBySession((current) => {
      const refreshed = taskConclusionsFromHistory(history, operations, targetSessionId, changeRecords, activityHistory, manualCompletions, captureLoadError);
      return { ...current, [key]: preserveCapturedTaskChanges(refreshed, current[key] ?? [], projectScope) };
    });
    return { messages: history, activityHistory };
  }

  async function reconcileSessionAfterReconnect(targetSessionId: string, personal: boolean, directory: string): Promise<void> {
    const key = sessionActivityKey(personal ? 'personal' : 'project', targetSessionId, directory);
    const revision = (reconnectHistoryRevisionRef.current.get(key) ?? 0) + 1;
    reconnectHistoryRevisionRef.current.set(key, revision);
    const lifecycleAtStart = taskProgressRequestLifecycleRef.current.get(key);
    const refreshed = await refreshTaskConclusions(targetSessionId, personal, directory).catch(() => null);
    if (!refreshed
      || activeSessionRef.current !== targetSessionId
      || activeInstanceRef.current !== (personal ? 'personal' : 'project')
      || reconnectHistoryRevisionRef.current.get(key) !== revision) return;
    const lifecycleNow = taskProgressRequestLifecycleRef.current.get(key);
    if (lifecycleNow?.requestId !== lifecycleAtStart?.requestId || lifecycleNow?.startedAt !== lifecycleAtStart?.startedAt) return;
    const recoveredMessages = chatMessagesFromHistory(refreshed.messages, targetSessionId);
    setMessages((current) => reconcileConversationHistory(current, recoveredMessages));
    setActivitiesBySession((current) => ({
      ...current,
      [key]: refreshed.activityHistory.reduce<SessionActivity[]>(
        (items, event) => mergeSessionActivity(items, event, targetSessionId),
        current[key] ?? [],
      ),
    }));
  }

  function reconcileTaskProgressFromHistory(
    targetSessionId: string,
    personal: boolean,
    messages: readonly unknown[],
    activityHistory: readonly OpenCodeRuntimeEvent[],
    directory = projectRef.current,
  ): void {
    const user = latestUserMessage(messages);
    if (!user.id) return;
    const requestId = user.id;
    const outcome = taskProgressOutcomeFromHistory(messages, targetSessionId, requestId);
    if (!outcome) return;
    const terminalAt = taskProgressTerminalTimestampFromHistory(messages, targetSessionId, requestId);
    const taskStartedAt = taskProgressTaskStartFromHistory(messages, targetSessionId, requestId, CONTINUATION_PROMPT);
    const key = sessionActivityKey(personal ? 'personal' : 'project', targetSessionId, directory);
    const lifecycle = taskProgressRequestLifecycleRef.current.get(key);
    if (lifecycle && ((lifecycle.requestId && lifecycle.requestId !== requestId)
      || (!lifecycle.requestId && user.timestamp < lifecycle.startedAt))) return;
    setTaskProgressBySession((current) => {
      const inMemory = current[key];
      const continuation = taskProgressContinuationFromHistory(messages, activityHistory, targetSessionId, requestId, CONTINUATION_PROMPT);
      const recovered = replayTaskProgressForRequest(continuation ?? inMemory, activityHistory, targetSessionId, requestId, user.timestamp, user.text, outcome, taskStartedAt, terminalAt);
      return { ...current, [key]: recovered };
    });
  }

  function continuationScopeFor(
    targetSessionId: string,
    personal: boolean,
    directory: string,
    taskId: string,
  ): TaskContinuationScope {
    const context = workspaceContextForDirectory(directory, personal ? 'personal' : 'project');
    return {
      instance: personal ? 'personal' : 'project',
      projectId: personal ? null : context.projectId,
      worktreeId: personal ? null : context.worktreeId,
      sessionId: targetSessionId,
      taskId,
    };
  }

  function terminalTaskProgressFromHistory(
    targetSessionId: string,
    messages: readonly unknown[],
    activityHistory: readonly OpenCodeRuntimeEvent[],
  ): TaskProgressSnapshot | null {
    const user = latestUserMessage(messages);
    if (!user.id) return null;
    const outcome = taskProgressOutcomeFromHistory(messages, targetSessionId, user.id);
    if (!outcome) return null;
    const continuation = taskProgressContinuationFromHistory(messages, activityHistory, targetSessionId, user.id, CONTINUATION_PROMPT);
    const turnEvents = activityHistory.filter((event) => event.taskProgressRequestId === user.id);
    const progress = continuation ?? taskProgressFromEvents(turnEvents, targetSessionId, user.timestamp, user.text, user.id);
    progress.requestId = user.id;
    progress.taskId ??= user.id;
    return settleTaskProgress(progress, outcome, '', taskProgressTerminalTimestampFromHistory(messages, targetSessionId, user.id));
  }

  function dispatchAuthorizedContinuation(
    targetSessionId: string,
    personal: boolean,
    directory: string,
    progress: TaskProgressSnapshot,
  ): void {
    const taskId = progress.taskId ?? progress.requestId;
    const terminalRequestId = progress.requestId;
    if (!taskId || !terminalRequestId) return;
    const scope = continuationScopeFor(targetSessionId, personal, directory, taskId);
    const dispatchKey = [scope.instance, scope.projectId ?? '', scope.worktreeId ?? '', scope.sessionId, scope.taskId, terminalRequestId].join('\0');
    if (pendingAutomaticContinuationKeysRef.current.has(dispatchKey)) return;
    pendingAutomaticContinuationKeysRef.current.add(dispatchKey);

    window.setTimeout(() => {
      void (async () => {
        try {
          for (let attempt = 0; attempt < 300; attempt += 1) {
            if (!readTaskContinuationAuthorization(scope)) return;
            const sameVisibleContext = activeSessionRef.current === targetSessionId
              && activeInstanceRef.current === scope.instance
              && (personal || normalizedDirectory(projectRef.current ?? '') === normalizedDirectory(directory));
            if (!sameVisibleContext) return;
            const context = workspaceContextForDirectory(directory, scope.instance);
            const operation = taskCoordinator.getOperationForSession(context, targetSessionId);
            if (!inFlightSessionsRef.current.has(targetSessionId) && !operation) {
              const decision = reserveAutomaticContinuation(scope, progress, terminalRequestId);
              if (decision.kind === 'limit') {
                setExecutionError('O limite de três continuações automáticas foi atingido. Revise o checkpoint e continue manualmente ou encerre a tarefa.');
                return;
              }
              if (decision.kind !== 'continue') return;
              try {
                const sent = await sendMessage(CONTINUATION_PROMPT, [], undefined, undefined, 'general');
                if (!sent) setExecutionError('A continuação automática foi bloqueada por um gate da execução. O checkpoint foi preservado para intervenção manual.');
              } catch (reason) {
                setExecutionError(`A continuação automática falhou antes da confirmação do envio. O checkpoint foi preservado: ${friendlyError(reason)}`);
              }
              return;
            }
            await new Promise<void>((resolve) => window.setTimeout(resolve, 100));
          }
          if (activeSessionRef.current === targetSessionId) setExecutionError('A operação anterior não liberou o coordenador no prazo. A continuação automática foi pausada; o checkpoint foi preservado.');
        } catch (reason) {
          if (activeSessionRef.current === targetSessionId) {
            setExecutionError(`A continuação automática não pôde ser preparada. O checkpoint foi preservado: ${friendlyError(reason)}`);
          }
        } finally {
          pendingAutomaticContinuationKeysRef.current.delete(dispatchKey);
        }
      })();
    }, 0);
  }

  function considerAutomaticContinuation(
    targetSessionId: string,
    personal: boolean,
    directory: string,
    messages: readonly unknown[],
    activityHistory: readonly OpenCodeRuntimeEvent[],
  ): void {
    if (workMode === 'visual') return;
    const progress = terminalTaskProgressFromHistory(targetSessionId, messages, activityHistory);
    if (!progress?.taskId || !taskNeedsContinuation(progress.steps)) return;
    const scope = continuationScopeFor(targetSessionId, personal, directory, progress.taskId);
    if (!readTaskContinuationAuthorization(scope)) return;
    if (activeSessionRef.current !== targetSessionId || activeInstanceRef.current !== scope.instance) return;
    dispatchAuthorizedContinuation(targetSessionId, personal, directory, progress);
  }

  function reconcileCoordinatedOperationFromHistory(
    context: WorkspaceContext,
    targetSessionId: string,
    requestId: string,
    history: readonly unknown[],
  ): 'succeeded' | 'failed' | 'interrupted' | 'cancelled' | undefined {
    const operation = taskCoordinator.getOperationForSession(context, targetSessionId, requestId);
    if (!operation || operation.requestId !== requestId || operation.sessionId !== targetSessionId
      || workspaceContextKey(context) !== workspaceContextKey({
        instance: operation.instance,
        projectId: operation.projectId,
        worktreeId: operation.worktreeId,
        directory: operation.directory,
      }) || reconciledUnconfirmedOperationsRef.current.has(operation.operationId)) return undefined;
    const latestSessionOperation = workspaceStateStore.get(context).operations
      .filter((candidate) => candidate.sessionId === targetSessionId).at(-1);
    if (latestSessionOperation?.operationId !== operation.operationId) return undefined;

    const outcome = taskProgressOutcomeFromHistory(history, targetSessionId, requestId);
    if (!outcome) return undefined;
    const terminalStatus: OperationReference['status'] = outcome === 'succeeded' ? 'completed'
      : outcome === 'cancelled' ? 'cancelled'
        : outcome === 'interrupted' ? 'interrupted' : 'failed';
    if (['completed', 'failed', 'interrupted', 'cancelled'].includes(operation.status)
      && operation.status !== terminalStatus) return undefined;

    reconciledUnconfirmedOperationsRef.current.add(operation.operationId);
    try {
      if (!['completed', 'failed', 'interrupted', 'cancelled'].includes(operation.status)) {
        taskCoordinator.finishForRequest(
          context,
          requestId,
          terminalStatus,
          terminalStatus === 'failed' ? 'O histórico do OpenCode confirmou a falha desta operação.' : null,
          operation.result?.assistantMessageId ?? null,
        );
      }
      const current = workspaceStateStore.get(context).sessionStates[targetSessionId] ?? emptyWorkspaceSessionState();
      const messages = reconcileConversationHistory(current.messages, chatMessagesFromHistory(history, targetSessionId, true));
      const error = terminalStatus === 'failed'
        ? operation.error ?? 'O histórico do OpenCode confirmou a falha desta operação.'
        : terminalStatus === 'interrupted' ? operation.error ?? 'O histórico do OpenCode confirmou a interrupção desta operação.' : null;
      workspaceStateStore.patchSession(context, targetSessionId, {
        messages,
        sending: false,
        canCancel: false,
        cancelRequested: false,
        executionStatus: terminalStatus,
        executionError: error,
        error: terminalStatus === 'failed' || terminalStatus === 'interrupted' ? error : null,
      });
      releaseTerminalOperationTracking(operation);
      const visibleContext = workspaceContextForDirectory(projectRef.current, activeInstanceRef.current);
      if (activeSessionRef.current === targetSessionId
        && activeInstanceRef.current === operation.instance
        && workspaceContextKey(visibleContext) === workspaceContextKey(context)) {
        setMessages((currentMessages) => reconcileConversationHistory(currentMessages, messages));
        setExecutionStatus(terminalStatus);
        setExecutionError(error);
        setError(terminalStatus === 'failed' || terminalStatus === 'interrupted' ? error : null);
        setSending(false);
        setCanAbortSession(false);
      }
      return outcome;
    } finally {
      reconciledUnconfirmedOperationsRef.current.delete(operation.operationId);
    }
  }

  function releaseTerminalOperationTracking(operation: OperationReference): void {
    if (!operation.sessionId || !['completed', 'failed', 'interrupted', 'cancelled'].includes(operation.status)) return;
    activeOperationReleasesRef.current.get(operation.operationId)?.();
    const operationContext: WorkspaceContext = {
      instance: operation.instance,
      projectId: operation.projectId,
      worktreeId: operation.worktreeId,
      directory: operation.directory,
    };
    const operationSessionKey = workspaceSessionKey(operationContext, operation.sessionId);
    inFlightSessionsRef.current.delete(operationSessionKey);
    cancelRequestedSessionsRef.current.delete(operationSessionKey);
    const pendingKey = workspaceSessionKey(operationContext, operation.sessionId);
    const pending = pendingChatSubmissionRef.current.get(pendingKey);
    if (pending?.sessionId === operation.sessionId) {
      pending.acknowledge();
      pendingChatSubmissionRef.current.delete(pendingKey);
    }
  }

  function presentCoordinatedOperation(context: WorkspaceContext, operation: OperationReference): void {
    if (!operation.sessionId) return;
    const latestOperation = workspaceStateStore.get(context).operations
      .filter((candidate) => candidate.sessionId === operation.sessionId).at(-1);
    if (latestOperation?.operationId !== operation.operationId) return;
    releaseTerminalOperationTracking(operation);
    const status: SessionExecutionStatus = operation.status === 'unconfirmed' ? 'reconnecting' : operation.status;
    const terminal = ['completed', 'failed', 'interrupted', 'cancelled'].includes(operation.status);
    const error = operation.status === 'failed' || operation.status === 'interrupted' || operation.status === 'unconfirmed'
      ? operation.error : null;
    workspaceStateStore.patchSession(context, operation.sessionId, {
      executionStatus: status,
      executionError: error,
      error,
      ...(terminal ? { sending: false, canCancel: false, cancelRequested: false } : {}),
      ...(operation.status === 'unconfirmed' ? { canCancel: true } : {}),
    });
    const visibleContext = workspaceContextForDirectory(projectRef.current, activeInstanceRef.current);
    if (activeSessionRef.current !== operation.sessionId || activeInstanceRef.current !== operation.instance
      || workspaceContextKey(visibleContext) !== workspaceContextKey(context)) return;
    setExecutionStatus(status);
    setExecutionError(error);
    setError(error);
    if (terminal) {
      setSending(false);
      setCanAbortSession(false);
    } else if (operation.status === 'unconfirmed') {
      setCanAbortSession(true);
    }
  }

  async function reconcileActiveChatOperationFromOpenCode(operation: OperationReference): Promise<void> {
    if (!operation?.sessionId || !operation.requestId || operation.kind !== 'chat'
      || operationHistoryChecksInFlightRef.current.has(operation.operationId)) return;
    operationHistoryChecksInFlightRef.current.add(operation.operationId);
    const context: WorkspaceContext = {
      instance: operation.instance,
      projectId: operation.projectId,
      worktreeId: operation.worktreeId,
      directory: operation.directory,
    };
    try {
      const sessionActive = operation.instance === 'personal'
        ? await openCode.personalSessionIsActive(operation.sessionId)
        : await openCode.sessionIsActive(operation.directory, operation.sessionId);
      if (sessionActive) return;
      const refreshed = await refreshTaskConclusions(
        operation.sessionId,
        operation.instance === 'personal',
        operation.directory,
      );
      reconcileTaskProgressFromHistory(
        operation.sessionId,
        operation.instance === 'personal',
        refreshed.messages,
        refreshed.activityHistory,
        operation.directory,
      );
      const outcome = reconcileCoordinatedOperationFromHistory(
        context,
        operation.sessionId,
        operation.requestId,
        refreshed.messages,
      );
      if (!outcome) {
        const current = taskCoordinator.getOperation(context, operation.operationId);
        if (current && !['completed', 'failed', 'interrupted', 'cancelled'].includes(current.status)) {
          taskCoordinator.markStatus(
            context,
            operation.operationId,
            'unconfirmed',
            'O OpenCode informa que a sessão está inativa, mas o histórico ainda não confirma o resultado desta operação. Nenhum prompt foi reenviado.',
          );
        }
      }
    } catch (reason) {
      const current = taskCoordinator.getOperation(context, operation.operationId);
      if (current && !['completed', 'failed', 'interrupted', 'cancelled'].includes(current.status)) {
        taskCoordinator.markStatus(
          context,
          operation.operationId,
          'unconfirmed',
          `Não foi possível reconciliar o resultado da operação com o OpenCode: ${friendlyError(reason)}`,
        );
      }
    } finally {
      operationHistoryChecksInFlightRef.current.delete(operation.operationId);
    }
  }

  async function refreshInstructionContext(targetSessionId: string | null, personal: boolean, directory: string, observedAgent?: ReturnType<typeof instructionAgentEvidenceFromHistory>): Promise<void> {
    const request = ++instructionStatusRequestRef.current;
    const contextKey = instructionContextKey(personal, directory, targetSessionId);
    if (!isTauri()) { setInstructionContextStatus(null); return; }
    if (!personal && !directory) { setInstructionContextStatus(null); return; }
    if ((personal ? personalConnection : connection) !== 'connected') {
      setInstructionContextStatus(null);
      return;
    }
    const previous = instructionStatusMatchesContext(instructionContextStatus, personal, directory, targetSessionId);
    const agentEvidence = observedAgent ?? (targetSessionId && previous?.sessionId === targetSessionId ? {
      sessionId: targetSessionId,
      agentId: previous.agentId,
      agentMessageId: previous.agentMessageId,
      agentRequestId: previous.agentRequestId,
      lastRequestAt: previous.lastRequestAt,
    } : null);
    try {
      const status = personal
        ? await openCode.personalInstructionStatus(targetSessionId, agentEvidence)
        : await openCode.projectInstructionStatus(directory, targetSessionId, agentEvidence);
      if (request === instructionStatusRequestRef.current) setInstructionContextStatus({ ...status, contextKey });
    } catch (reason) {
      if (request !== instructionStatusRequestRef.current) return;
      setInstructionContextStatus({
        state: 'error', contextKey, personal, selectedDirectory: personal ? 'Workspace pessoal' : directory,
        workingDirectory: null, sessionId: targetSessionId, agentId: null, agentSource: null,
        agentMessageId: null, agentRequestId: null, lastRequestAt: null, checkedAt: Date.now(), files: [],
        confirmationSource: 'O contexto não pôde ser consultado pelo comando nativo.',
        problems: [friendlyError(reason)],
      });
    }
  }

  async function reconcileVisualPreviewConversation(alias: VisualExecutionAlias): Promise<void> {
    const snapshots = await openCode.visualPreviewConversations(alias.sourceDirectory, alias.conversationSessionId).catch(() => []);
    const recovered = await visualPreviewMessagesFromHistory(snapshots);
    const activityKey = sessionActivityKey('project', alias.conversationSessionId, alias.sourceDirectory);
    for (const conversation of snapshots) {
      if (conversation.active === true || conversation.state === 'accepted' || conversation.state === 'processing') {
        visualExecutionAliasesRef.current.set(visualExecutionAliasKey(conversation.executionSessionId, alias.sourceDirectory, conversation.executionDirectory), {
          executionSessionId: conversation.executionSessionId,
          conversationSessionId: conversation.conversationSessionId,
          sourceSessionId: conversation.sourceSessionId,
          sourceDirectory: alias.sourceDirectory,
          executionDirectory: conversation.executionDirectory,
          previewId: conversation.previewId,
          submissionId: conversation.submissionId,
          requestId: conversation.requestId,
        });
      } else {
        visualExecutionAliasesRef.current.delete(visualExecutionAliasKey(conversation.executionSessionId, alias.sourceDirectory, conversation.executionDirectory));
      }
      setActivitiesBySession((current) => ({
        ...current,
        [activityKey]: upsertVisualPreviewActivity(conversation.activities.reduce<SessionActivity[]>(
          (items, rawEvent) => mergeSessionActivity(items, { ...rawEvent, sessionId: conversation.conversationSessionId, directory: alias.sourceDirectory }, conversation.conversationSessionId),
          current[activityKey] ?? [],
        ), visualPreviewActivity(
          conversation.conversationSessionId,
          conversation.submissionId,
          conversation.state === 'accepted' || conversation.state === 'processing' ? 'running' : conversation.error ? 'failed' : 'completed',
          conversation.state === 'accepted' ? 'Mudar visual · execução aceita' : conversation.state === 'processing' ? 'Mudar visual · preparando a prévia' : conversation.error ? 'Mudar visual · prévia exige revisão' : 'Mudar visual · prévia pronta',
          conversation.error ?? 'Resposta e referências reconciliadas com o histórico da execução OpenCode.',
        )),
      }));
    }
    if (activeSessionRef.current !== alias.conversationSessionId || projectRef.current !== alias.sourceDirectory || activeInstanceRef.current !== 'project') return;
    if (recovered.length > 0) setMessages((current) => reconcileConversationHistory(current, recovered));
    const active = snapshots.some((conversation) => conversation.active === true);
    const processing = snapshots.some((conversation) => conversation.state === 'processing');
    const unconfirmed = snapshots.some((conversation) => conversation.state === 'accepted' && conversation.active === null);
    setVisualPreviewBusy(false);
    if (active) {
      setExecutionStatus('running');
      setStreamConnectionBySession((current) => ({ ...current, [activityKey]: 'connected' }));
    } else if (unconfirmed) {
      setExecutionStatus('reconnecting');
      setStreamConnectionBySession((current) => ({ ...current, [activityKey]: 'reconnecting' }));
      setExecutionError('O estado do pedido Mudar visual aceito não pôde ser confirmado. Ele não será reenviado automaticamente.');
    } else if (processing) {
      setExecutionStatus('processing');
    } else {
      const failed = snapshots.some((conversation) => conversation.state === 'failed' || conversation.state === 'interrupted');
      setExecutionStatus(failed ? 'failed' : 'completed');
      setExecutionError(snapshots.find((conversation) => conversation.error)?.error ?? null);
    }
  }

  async function reconnectActivityStream(
    targetSessionId = activeSessionRef.current,
    targetPersonal = activeInstanceRef.current === 'personal',
    targetDirectory = projectRef.current,
  ): Promise<void> {
    if (!targetSessionId || (!targetPersonal && !targetDirectory) || !isTauri()) {
      throw new Error('Selecione uma sessão nativa antes de reconectar os eventos.');
    }
    const key = sessionActivityKey(targetPersonal ? 'personal' : 'project', targetSessionId, targetDirectory);
    setStreamConnectionBySession((current) => ({ ...current, [key]: 'reconnecting' }));
    try {
      if (targetPersonal) await openCode.personalWatchSession(targetSessionId);
      else {
        const visualConversations = await openCode.visualPreviewConversations(targetDirectory, targetSessionId).catch(() => []);
        const visualOnlySession = visualConversations.some((conversation) => conversation.sourceSessionId === null
          && conversation.conversationSessionId === targetSessionId);
        if (!visualOnlySession) await openCode.watchSession(targetDirectory, targetSessionId);
      }
      if (activeSessionRef.current === targetSessionId
        && activeInstanceRef.current === (targetPersonal ? 'personal' : 'project')
        && (targetPersonal || projectRef.current === targetDirectory)) {
        setStreamConnectionBySession((current) => ({ ...current, [key]: 'connected' }));
        setExecutionError(null);
      }
    } catch (reason) {
      if (activeSessionRef.current === targetSessionId) {
        setExecutionError(`O fluxo de eventos continua indisponível. A sessão e a tarefa não foram reenviadas. ${friendlyError(reason)}`);
      }
      throw reason;
    }
  }

  async function loadSession(id: string) {
    if (!isTauri()) return;
    const loadingInstance = personalMode ? 'personal' : 'project';
    const loadingProject = project;
    const loadingWorkspace = { ...workspaceContext };
    const loadingWorkspaceKey = workspaceContextKey(loadingWorkspace);
    const contextStillCurrent = () => activeInstanceRef.current === loadingInstance
      && (loadingInstance === 'personal' || projectRef.current === loadingProject)
      && workspaceContextKey(workspaceContext) === loadingWorkspaceKey;
    try {
      const sessionCatalog = personalMode
        ? await openCode.personalSessions()
        : await openCode.sessions(loadingProject);
      if (!contextStillCurrent()) return;
      if (!sessionCatalog.some((session) => session.id === id)) {
        setExecutionError('Esta sessão não pertence ao projeto/worktree ativa; seu histórico não foi carregado neste contexto.');
        return;
      }
    } catch (reason) {
      if (contextStillCurrent()) setExecutionError(`Não foi possível validar a sessão dentro do projeto/worktree ativa; o contexto visível foi preservado. ${friendlyError(reason)}`);
      return;
    }
    const stillLoadingSelection = () => activeSessionRef.current === id
      && activeInstanceRef.current === loadingInstance
      && (personalMode || projectRef.current === loadingProject)
      && workspaceContextKey(workspaceContext) === loadingWorkspaceKey;
    const previousSessionId = activeSessionRef.current;
    const previousInstance = activeInstanceRef.current;
    const previousDirectory = projectRef.current;
    const reloadingCurrentContext = previousSessionId === id && previousInstance === loadingInstance
      && (loadingInstance === 'personal' || previousDirectory === loadingProject);
    if (previousSessionId && (previousSessionId !== id || previousInstance !== loadingInstance
      || (loadingInstance === 'project' && previousDirectory !== loadingProject))) {
      const previousContext = workspaceContextForDirectory(previousDirectory, previousInstance);
      if (!workspaceSlotKeepsSession(previousContext, previousSessionId)) {
        if (previousInstance === 'personal') void openCode.personalUnwatchSession(previousSessionId).catch(() => undefined);
        else if (previousDirectory) void openCode.unwatchSession(previousDirectory, previousSessionId).catch(() => undefined);
      }
    }
    persistVisibleWorkspaceState();
    workspaceStateStore.patchWorkspace(loadingWorkspace, { selectedSessionId: id });
    activeSessionRef.current = id;
    activeInstanceRef.current = personalMode ? 'personal' : 'project';
    setSessionId(id);
    if (!reloadingCurrentContext) setMessages([]);
    setError(null); setExecutionError(null);
    setExecutionStatus('checking_session');
    if (!personalMode && !project) return;
    try {
      await eventListenerReadyRef.current;
      const sessionStatusCheckedAt = Date.now();
      const sessionActivePromise = personalMode
        ? openCode.personalSessionIsActive(id)
        : openCode.sessionIsActive(project, id);
      let visualConversationLoadError: string | undefined;
      const [history, activityHistory, sessionActive, visualConversations] = await Promise.all([
        personalMode ? openCode.personalMessages(id) : openCode.messages(project, id),
        personalMode ? openCode.personalActivityHistory(id) : openCode.activityHistory(project, id),
        sessionActivePromise.catch(() => null),
        personalMode ? Promise.resolve([]) : openCode.visualPreviewConversations(project, id).catch((reason: unknown) => {
          visualConversationLoadError = `Os pedidos Mudar visual aceitos não puderam ser reconciliados: ${friendlyError(reason)}`;
          return [];
        }),
      ]);
      const visualMessages = await visualPreviewMessagesFromHistory(visualConversations);
      const latestSessionOperation = taskCoordinator.getLatestOperationForSession(loadingWorkspace, id);
      const recoveredMessages = reconcileConversationHistory(
        chatMessagesFromHistory(history, id, sessionActive !== true),
        visualMessages,
      );
      const priorStoredSession = workspaceStateStore.get(loadingWorkspace).sessionStates[id];
      const storedActivities = activityHistory.reduce<SessionActivity[]>((items, event) => mergeSessionActivity(items, event, id), priorStoredSession?.activities ?? []);
      const modelHistory = [...history].reverse().find((entry) => {
        if (!entry || typeof entry !== 'object') return false;
        const model = (entry as { info?: { model?: { providerID?: string; modelID?: string } } }).info?.model;
        return Boolean(model?.providerID && model.modelID);
      }) as { info?: { model?: { providerID?: string; modelID?: string; variant?: string } } } | undefined;
      const restoredHistoricalModel = modelSelectionFromHistory(modelHistory?.info?.model);
      const restoredAgentId = instructionAgentEvidenceFromHistory(history, id).agentId;
      workspaceStateStore.patchSession(loadingWorkspace, id, {
        messages: reconcileConversationHistory(priorStoredSession?.messages ?? [], recoveredMessages),
        activities: storedActivities,
        agentId: restoredAgentId,
        events: [...(priorStoredSession?.events ?? []), ...activityHistory.filter((event) => !priorStoredSession?.events.some((stored) => stored.eventId === event.eventId))].slice(-2_000),
        ...(restoredHistoricalModel && !priorStoredSession?.selectedModel
          ? { selectedModel: restoredHistoricalModel }
          : {}),
        executionStatus: latestSessionOperation
          ? executionStatusForOperation(latestSessionOperation)
          : sessionActive === true ? 'running' : sessionActive === null ? 'checking_session' : 'idle',
        ...(latestSessionOperation ? {
          executionError: ['failed', 'interrupted', 'unconfirmed'].includes(latestSessionOperation.status) ? latestSessionOperation.error : null,
          error: ['failed', 'interrupted', 'unconfirmed'].includes(latestSessionOperation.status) ? latestSessionOperation.error : null,
        } : {}),
      });
      const updatedSessions = personalMode
        ? updateSessionActiveFromQuery(workspaceStateStore.get(loadingWorkspace).sessions, id, sessionActive, sessionStatusCheckedAt)
        : updateSessionActiveFromQuery(workspaceStateStore.get(loadingWorkspace).sessions, id, sessionActive, sessionStatusCheckedAt);
      workspaceStateStore.patchWorkspace(loadingWorkspace, { sessions: updatedSessions, selectedSessionId: id });
      if (!stillLoadingSelection()) return;
      if (!stillLoadingSelection()) return;
      const activeVisualConversations = visualConversations.filter((conversation) => conversation.active === true);
      const unconfirmedVisualConversations = visualConversations.filter((conversation) => conversation.active === null && conversation.state === 'accepted');
      const processingVisualConversations = visualConversations.filter((conversation) => conversation.state === 'processing');
      const visualOnlySession = visualConversations.some((conversation) => conversation.sourceSessionId === null && conversation.conversationSessionId === id);
       const assetLinkWarning = visualConversations.find((conversation) => conversation.assetLinkError)?.assetLinkError;
       // Historical staging conversations are displayed but never reattached automatically.
       setVisualPreviewBusy(false);
      for (const conversation of visualConversations) {
        if (conversation.active === true || conversation.state === 'accepted' || conversation.state === 'processing') {
           visualExecutionAliasesRef.current.set(visualExecutionAliasKey(conversation.executionSessionId, project, conversation.executionDirectory), {
             executionSessionId: conversation.executionSessionId,
            conversationSessionId: conversation.conversationSessionId,
            sourceSessionId: conversation.sourceSessionId,
            sourceDirectory: project,
            executionDirectory: conversation.executionDirectory,
            previewId: conversation.previewId,
            submissionId: conversation.submissionId,
            requestId: conversation.requestId,
          });
        } else {
           visualExecutionAliasesRef.current.delete(visualExecutionAliasKey(conversation.executionSessionId, project, conversation.executionDirectory));
        }
        const key = sessionActivityKey('project', conversation.conversationSessionId, project);
        setActivitiesBySession((current) => ({
          ...current,
          [key]: upsertVisualPreviewActivity(conversation.activities.reduce<SessionActivity[]>(
            (items, rawEvent) => {
              const event = { ...rawEvent, sessionId: conversation.conversationSessionId, directory: project };
              return mergeSessionActivity(items, event, conversation.conversationSessionId);
            },
            current[key] ?? [],
          ), visualPreviewActivity(
            conversation.conversationSessionId,
            conversation.submissionId,
            conversation.state === 'accepted' || conversation.state === 'processing' ? 'running' : conversation.error ? 'failed' : 'completed',
            conversation.state === 'accepted' ? 'Mudar visual · execução aceita' : conversation.state === 'processing' ? 'Mudar visual · preparando a prévia' : conversation.error ? 'Mudar visual · prévia exige revisão' : 'Mudar visual · prévia pronta',
            conversation.error ?? 'Resposta e referências reconciliadas com o histórico da execução OpenCode.',
          )),
        }));
      }
      if (personalMode) setPersonalSessions((current) => updateSessionActiveFromQuery(current, id, sessionActive, sessionStatusCheckedAt));
      else setSessions((current) => updateSessionActiveFromQuery(current, id, sessionActive, sessionStatusCheckedAt));
      void refreshInstructionContext(id, personalMode, project, instructionAgentEvidenceFromHistory(history, id));
      const requestIds = taskChangeRequestIdsFromHistory(history, id);
      let captureLoadError: string | undefined;
      const [changeRecords, manualCompletions, activityDismissals] = await Promise.all([
        requestIds.length === 0 ? Promise.resolve([]) : (personalMode
          ? openCode.personalTaskChanges(id, requestIds)
          : openCode.taskChanges(project, id, requestIds)).catch((reason: unknown) => {
            captureLoadError = `Não foi possível recuperar os registros de diff: ${friendlyError(reason)}`;
            return [];
          }),
        requestIds.length === 0 ? Promise.resolve([]) : Promise.all(requestIds.map((requestId) => personalMode
          ? openCode.personalManualTaskCompletions(id, requestId)
          : openCode.manualTaskCompletions(project, id, requestId).catch(() => [])))
          .then((records) => records.flat())
          .catch(() => []),
        (personalMode ? openCode.personalActivityDismissals(id) : openCode.activityDismissals(project, id)).catch(() => []),
      ]);
      const activityKey = sessionActivityKey(personalMode ? 'personal' : 'project', id, project);
      const storedWorkspace = workspaceStateStore.get(loadingWorkspace);
      const storedSession = storedWorkspace.sessionStates[id];
      const loadedActivities = activityHistory.reduce<SessionActivity[]>((items, event) => mergeSessionActivity(items, event, id), storedSession?.activities ?? []);
      workspaceStateStore.patchSession(loadingWorkspace, id, {
        activities: loadedActivities,
        events: [...(storedSession?.events ?? []), ...activityHistory.filter((event) => !storedSession?.events.some((existing) => existing.eventId === event.eventId))].slice(-2_000),
      });
      workspaceStateStore.patchWorkspace(loadingWorkspace, {
        sessions: updateSessionActiveFromQuery(storedWorkspace.sessions, id, sessionActive, sessionStatusCheckedAt),
        selectedSessionId: id,
      });
      if (!stillLoadingSelection()) return;
      setActivityDismissalsBySession((current) => ({ ...current, [activityKey]: activityDismissals }));
      const lastModelMessage = [...history].reverse().find((entry) => {
        if (!entry || typeof entry !== 'object') return false;
        const model = (entry as { info?: { model?: { providerID?: string; modelID?: string } } }).info?.model;
        return Boolean(model?.providerID && model.modelID);
      }) as { info?: { model?: { providerID?: string; modelID?: string; variant?: string } } } | undefined;
      const restoredModel = modelSelectionFromHistory(lastModelMessage?.info?.model);
      const hasSessionModelSelection = Boolean(workspaceStateStore.get(loadingWorkspace).sessionStates[id]?.selectedModel);
      if (restoredModel && !hasSessionModelSelection) {
        const selection = restoredModel;
        if (personalMode) setPersonalSelectedModels((current) => ({ ...current, [id]: selection }));
        else {
          workspaceStateStore.patchSession(loadingWorkspace, id, { selectedModel: selection });
          setSelectedModels((current) => ({ ...current, [workspaceSessionKey(loadingWorkspace, id)]: selection }));
        }
      }
       const loaded = chatMessagesFromHistory(history, id, sessionActive !== true);
       const recoveredConversation = reconcileConversationHistory(loaded, visualMessages);
       setMessages((current) => reconcileConversationHistory(current, recoveredConversation));
      const reconstructedActivities = activityHistory.reduce<SessionActivity[]>((items, event) => mergeSessionActivity(items, event, id), []);
      setActivitiesBySession((current) => ({
        ...current,
        [activityKey]: activityHistory.reduce<SessionActivity[]>((items, event) => mergeSessionActivity(items, event, id), current[activityKey] ?? []),
      }));
      setConclusionsBySession((current) => ({
        ...current,
        [activityKey]: preserveCapturedTaskChanges(
          taskConclusionsFromHistory(history, reconstructedActivities, id, changeRecords, activityHistory, manualCompletions, captureLoadError),
          current[activityKey] ?? [],
          personalMode ? 'personal' : project,
        ),
      }));
      const latestUser = latestUserMessage(history);
      if (latestUser.id) taskProgressRequestLifecycleRef.current.set(activityKey, {
        requestId: latestUser.id,
        startedAt: latestUser.timestamp,
      });
      else taskProgressRequestLifecycleRef.current.delete(activityKey);
      const durableTaskOutcome = latestUser.id ? taskProgressOutcomeFromHistory(history, id, latestUser.id) : undefined;
      const terminalTaskTimestamp = latestUser.id ? taskProgressTerminalTimestampFromHistory(history, id, latestUser.id) : undefined;
      if (latestUser.id && durableTaskOutcome) {
        const operation = taskCoordinator.getOperationForSession(loadingWorkspace, id, latestUser.id);
        if (operation) {
          const terminalStatus = durableTaskOutcome === 'succeeded' ? 'completed'
            : durableTaskOutcome === 'cancelled' ? 'cancelled'
              : durableTaskOutcome === 'interrupted' ? 'interrupted' : 'failed';
          taskCoordinator.finishForRequest(
            loadingWorkspace,
            latestUser.id,
            terminalStatus,
            terminalStatus === 'failed' ? 'O histórico do OpenCode confirmou a falha desta operação.' : null,
          );
        }
      } else if (latestUser.id && sessionActive === false) {
        const operation = taskCoordinator.getOperationForSession(loadingWorkspace, id, latestUser.id);
        if (operation && !['completed', 'failed', 'interrupted', 'cancelled'].includes(operation.status)) {
          taskCoordinator.markStatus(loadingWorkspace, operation.operationId, 'unconfirmed',
            'A sessão está inativa, mas o histórico não confirmou um resultado terminal para esta operação.');
        }
      }
      const catalogOutcome = (personalMode ? personalSessions : sessions).find((item) => item.id === id)?.outcome;
      const sessionOutcome = durableTaskOutcome ?? (sessionActive === false ? catalogOutcome : undefined);
      const finalReport = latestAssistantMessage(history, latestUser.timestamp, latestUser.id);
      const effectiveOutcome = sessionActive === true ? undefined : sessionOutcome ?? (sessionActive === false ? 'inactive' : undefined);
      const historicalTaskProgress = latestUser.id
        ? taskProgressContinuationFromHistory(history, activityHistory, id, latestUser.id, CONTINUATION_PROMPT)
          ?? taskProgressFromEvents(activityHistory, id, latestUser.timestamp, latestUser.text, latestUser.id)
        : taskProgressFromEvents(activityHistory, id, latestUser.timestamp, latestUser.text);
      if (latestUser.id) historicalTaskProgress.requestId = latestUser.id;
      const restoredTaskProgress = preferNewerTaskProgress(historicalTaskProgress, taskProgressBySession[activityKey]);
      const resolvedTaskProgress = settleTaskProgress(restoredTaskProgress, effectiveOutcome, finalReport, terminalTaskTimestamp);
      setTaskProgressBySession((current) => ({
        ...current,
        [activityKey]: settleTaskProgress(
          preferNewerTaskProgress(historicalTaskProgress, current[activityKey]),
          effectiveOutcome,
          finalReport,
          terminalTaskTimestamp,
        ),
      }));
      considerAutomaticContinuation(id, personalMode, project, history, activityHistory);
      const stepFailure = resolvedTaskProgress.steps.some((step) => step.status === 'failed');
      const stepInterruption = resolvedTaskProgress.steps.some((step) => step.status === 'interrupted');
      const historyPresentationStatus: SessionExecutionStatus = visualConversationLoadError
        ? 'reconnecting'
        : activeVisualConversations.length > 0
          ? 'running'
          : unconfirmedVisualConversations.length > 0
            ? 'reconnecting'
            : processingVisualConversations.length > 0
              ? 'processing'
              : sessionActive === true
                ? 'running'
                : sessionOutcome === 'failed' || stepFailure
                  ? 'failed'
                  : sessionOutcome === 'cancelled'
                    ? 'cancelled'
                    : sessionOutcome === 'interrupted' || stepInterruption
                      ? 'interrupted'
                      : sessionOutcome === 'succeeded'
                        ? 'completed'
                        : sessionActive === false
                          ? 'idle'
                          : 'checking_session';
      const finalSessionOperation = taskCoordinator.getLatestOperationForSession(loadingWorkspace, id);
      const coordinatedChatOperation = finalSessionOperation?.kind === 'chat' ? finalSessionOperation : null;
      const finalExecutionStatus = coordinatedChatOperation
        ? executionStatusForOperation(coordinatedChatOperation)
        : historyPresentationStatus;
      const finalExecutionError = coordinatedChatOperation
        ? ['failed', 'interrupted', 'unconfirmed'].includes(coordinatedChatOperation.status) ? coordinatedChatOperation.error : null
        : visualConversationLoadError ?? (unconfirmedVisualConversations.length > 0
            ? 'Há um pedido Mudar visual aceito cujo estado não pôde ser confirmado. Nenhuma nova tarefa será enviada até a reconciliação com o OpenCode.'
            : assetLinkWarning ? `A solicitação e a resposta foram preservadas, mas a associação histórica de um Asset falhou: ${assetLinkWarning}`
              : sessionActive === null ? 'O histórico foi carregado, mas não foi possível confirmar se a sessão ainda está ativa. O envio permanecerá bloqueado até a próxima verificação.'
                : null);
        setExecutionStatus(finalExecutionStatus);
        setCanAbortSession(sessionActive === true || activeVisualConversations.length > 0);
        setExecutionError(finalExecutionError);
        workspaceStateStore.patchSession(loadingWorkspace, id, {
          executionStatus: finalExecutionStatus,
          executionError: finalExecutionError,
          ...(coordinatedChatOperation ? { error: finalExecutionError } : {}),
        });
       if (activeVisualConversations.length > 0 || unconfirmedVisualConversations.length > 0 || processingVisualConversations.length > 0) {
         setStreamConnectionBySession((current) => ({ ...current, [activityKey]: 'reconnecting' }));
       } else {
         setStreamConnectionBySession((current) => {
           const next = { ...current };
           delete next[activityKey];
           return next;
         });
       }
       if (personalMode) await openCode.personalWatchSession(id);
       else if (!visualOnlySession) await openCode.watchSession(project, id);
      } catch (reason) { if (stillLoadingSelection()) setExecutionError(friendlyError(reason)); }
    }

  useEffect(() => {
    if (!pendingOperationNavigationId) return;
    const operation = taskCoordinator.getActiveOperations().find((item) => item.operationId === pendingOperationNavigationId);
    if (!operation) { setPendingOperationNavigationId(null); return; }
    if (operation.instance === 'personal') {
      if (!personalMode) {
        const blocked = projectSwitchBlockReason();
        if (blocked) { setProjectRegistryError(blocked); setPendingOperationNavigationId(null); return; }
        enterPersonalMode();
        return;
      }
    } else {
      if (personalMode || projectRegistrySnapshot?.selectedProjectId !== operation.projectId) {
        if (!projectRegistryBusy && projectRegistrySnapshot?.selectedProjectId !== operation.projectId) {
          setPendingOperationNavigationId(null);
        }
        return;
      }
      if (normalizedDirectory(project) !== normalizedDirectory(operation.directory)) {
        if (operationNavigationInFlightRef.current === operation.operationId) return;
        operationNavigationInFlightRef.current = operation.operationId;
        void selectProjectWorktreeDirectory(operation.directory)
          .catch((reason: unknown) => {
            setProjectRegistryError(friendlyError(reason));
            setPendingOperationNavigationId(null);
          })
          .finally(() => {
            if (operationNavigationInFlightRef.current === operation.operationId) operationNavigationInFlightRef.current = null;
          });
        return;
      }
    }
    if (!operation.sessionId) return;
    if (sessionId !== operation.sessionId) {
      setPendingOperationNavigationId(null);
      void loadSession(operation.sessionId);
    } else {
      setPendingOperationNavigationId(null);
    }
  }, [pendingOperationNavigationId, personalMode, project, projectRegistryBusy, projectRegistrySnapshot, sessionId, workspaceContext]);

  useEffect(() => {
    if (!isTauri() || personalMode || !project || connection !== 'connected' || !projectRegistrySnapshot?.selectedProjectId) return;
    const projectId = projectRegistrySnapshot.selectedProjectId;
    if (!projectRegistrySnapshot.openProjectTabs.some((tab) => tab.projectId === projectId && tab.worktreeId === projectRegistrySnapshot.selectedWorktreeId)) return;
    const record = projectRegistrySnapshot.projects.find((item) => item.id === projectId);
    const savedSessionId = record?.worktrees.find((worktree) => worktree.id === record.selectedWorktreeId)?.selectedSessionId;
    if (!savedSessionId || sessionId === savedSessionId) return;
    const key = `${projectId}:${record?.selectedWorktreeId ?? ''}:${savedSessionId}`;
    if (restoredProjectSessionsRef.current.has(key)) return;
    const directory = selectedDirectoryFor(projectRegistrySnapshot, projectId);
    if (!directory || normalizedDirectory(directory) !== normalizedDirectory(project)) return;
    restoredProjectSessionsRef.current.add(key);
    void loadSession(savedSessionId);
  }, [connection, personalMode, project, projectRegistrySnapshot, sessionId]);

  useEffect(() => {
    const projectId = projectRegistrySnapshot?.selectedProjectId;
    if (!isTauri() || hydratedWorkspaceKey !== workspaceKey || personalMode || !projectId || !sessionId) return;
    if (!workspaceContextMatchesVisibleSelection(workspaceContext)) return;
    if (workspaceStateStore.get(workspaceContext).selectedSessionId !== sessionId) return;
    const worktreeId = projectRegistrySnapshot?.projects.find((item) => item.id === projectId)?.selectedWorktreeId;
    if (!worktreeId) return;
    void projectRegistry.setSession(projectId, worktreeId, sessionId).then((snapshot) => {
      setProjectRegistrySnapshot((current) => current ? {
        ...current,
        projects: current.projects.map((item) => item.id === projectId
          ? mergeProjectSessionMetadata(item, snapshot.projects.find((saved) => saved.id === projectId))
          : item),
      } : snapshot);
    }).catch((reason: unknown) => setProjectRegistryError(`Não foi possível salvar a sessão selecionada do projeto: ${friendlyError(reason)}`));
  }, [hydratedWorkspaceKey, personalMode, projectRegistrySnapshot?.selectedProjectId, sessionId, workspaceContext, workspaceKey]);

  async function renameSession(id: string, title: string) {
    if ((!personalMode && !project) || !isTauri()) throw new Error('Renomear sessões requer a janela nativa e um espaço válido.');
    const normalized = title.trim();
    if (!normalized) throw new Error('Informe um título para a sessão.');
    if (personalMode) { await openCode.personalRenameSession(id, normalized); await refreshPersonalSessions(); }
    else { await openCode.renameSession(project, id, normalized); await refreshSessions(project); }
  }

  async function createPersonalSession() {
    if (!isTauri() || !personalMode) return;
    if (sending) { setError('Aguarde a execução atual terminar antes de criar outra sessão.'); return; }
    try {
      const created = await openCode.personalCreateSession();
      await refreshPersonalSessions();
      await loadSession(created.id);
    } catch (reason) { setError(friendlyError(reason)); }
  }

  async function deleteSession(id: string) {
    if ((!personalMode && !project) || !isTauri()) throw new Error('Excluir sessões requer a janela nativa e um espaço válido.');
    if (visualPreviewBusy && activeSessionRef.current === id) throw new Error('Aguarde a execução visual aceita terminar ou reconciliar antes de excluir esta sessão.');
    if (sending && activeSessionRef.current === id) throw new Error('Cancele ou aguarde a execução desta sessão antes de excluí-la.');
    const deleted = personalMode ? await openCode.personalDeleteSession(id) : await openCode.deleteSession(project, id);
    if (!deleted) throw new Error('O OpenCode não confirmou a exclusão da sessão.');
    if (activeSessionRef.current === id) {
      if (personalMode) await openCode.personalUnwatchSession(id).catch(() => undefined);
      else await openCode.unwatchSession(project, id).catch(() => undefined);
      if (!personalMode && projectRegistrySnapshot?.selectedProjectId) {
        const activeWorktreeId = projectRegistrySnapshot.projects.find((item) => item.id === projectRegistrySnapshot.selectedProjectId)?.selectedWorktreeId;
        if (!activeWorktreeId) throw new Error('A worktree ativa não está registrada no catálogo.');
        const snapshot = await projectRegistry.setSession(projectRegistrySnapshot.selectedProjectId, activeWorktreeId, null);
        setProjectRegistrySnapshot(snapshot);
      }
      activeSessionRef.current = null;
      setSessionId(null);
      setMessages([]);
      setCanAbortSession(false);
      setExecutionStatus('idle');
    }
    if (personalMode) await refreshPersonalSessions();
    else await refreshSessions(project);
  }

  function isSessionRunning(id: string) {
    if (sending && activeSessionRef.current === id) return true;
    const operation = taskCoordinator.getOperationForSession(workspaceContext, id);
    if (operation) return true;
    const session = (personalMode ? personalSessions : sessions).find((item) => item.id === id);
    return isSessionExecutionMutationLocked(session);
  }

  function getSessionDisplayStatus(id: string): OpenCodeSessionDisplayState {
    const operation = taskCoordinator.getLatestOperationForSession(workspaceContext, id);
    if (operation) return executionStatusForOperation(operation);
    if (sending && activeSessionRef.current === id && executionStatus !== 'idle' && executionStatus !== 'completed' && executionStatus !== 'failed' && executionStatus !== 'cancelled' && executionStatus !== 'interrupted') {
      return executionStatus;
    }
    const session = (personalMode ? personalSessions : sessions).find((item) => item.id === id);
    return session ? openCodeSessionDisplayState(session) : 'unknown';
  }

  function removeStoredVisualPreviewContext(directory: string, targetSessionId: string | null): void {
    try { localStorage.removeItem(visualPreviewContextStorageKey(directory, targetSessionId)); } catch { /* a prévia deixa de ser recuperável */ }
  }

  function visualPreviewContextId(continuePending: boolean, activePreview: VisualPreviewRecord | null): string {
    const storedContext = project ? readVisualPreviewContext(project, sessionId) : null;
    if (continuePending && activePreview && isCurrentVisualPreviewContext(storedContext, activePreview.contextSessionId)) {
      return activePreview.contextSessionId;
    }
    if (project && storedContext) removeStoredVisualPreviewContext(project, sessionId);
    const generated = `visual-task-${crypto.randomUUID()}`;
    if (project) {
      try { localStorage.setItem(visualPreviewContextStorageKey(project, sessionId), generated); } catch { /* recuperação fica limitada à sessão nativa */ }
    }
    return generated;
  }

  async function applyVisualPreview(): Promise<void> {
    if (!visualPreview || !project || visualPreviewBusy || projectFinishStageIsRunning()) return;
    setVisualPreviewBusy(true);
    setError(null);
    try {
      const applied = await openCode.visualPreviewApply(project, visualPreview.previewId);
      const assistantMessage: ChatMessage = {
        id: crypto.randomUUID(),
        sessionId: sessionId ?? undefined,
        role: 'assistant',
        text: applied.responseText || 'A versão aprovada foi aplicada ao projeto.',
        time: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
        timestamp: Date.now(),
        final: true,
      };
      setMessages((current) => [...current, assistantMessage]);
      setVisualPreviewHistory((current) => current.map((item) => item.previewId === applied.previewId ? applied : item));
      setVisualPreview(null);
      setVisualPreviewClosed(false);
      removeStoredVisualPreviewContext(project, sessionId);
      setVisualTaskReferences(null);
      setExecutionStatus('completed');
      setExecutionError(null);
      if (project) await refreshSessions(project).catch(() => undefined);
    } catch (reason) {
      setError(`A prévia não foi aplicada: ${friendlyError(reason)}`);
    } finally { setVisualPreviewBusy(false); }
  }

  function requestVisualPreviewAdjustments() {
    setVisualPreviewDraft('Ajuste para a prévia visual: ');
    setVisualPreviewClosed(false);
  }

  const analyzeProjectVisual = useCallback(async (
    attachments: ChatAttachment[],
    sourceKind: 'attachments' | 'screenshot',
    analysisId: string,
    model: ModelSelection | null,
    target?: SendCellTarget,
  ): Promise<ProjectVisualAnalysis> => {
    if (!isTauri()) throw new Error('A interpretação de imagem com OpenCode requer a janela Tauri.');
    const scopeProject = target ? target.directory : project;
    const scopeSessionId = target ? target.sessionId : sessionId;
    if ((target ? target.personal : personalMode) || !scopeProject) throw new Error('A interpretação de imagem está disponível somente no perfil ativo de projetos.');
    if (!scopeSessionId) throw new Error('Selecione ou crie uma sessão do projeto antes de analisar imagens.');
    if (!model) throw new Error('Selecione um provedor e modelo antes de interpretar a imagem.');
    const requestProject = scopeProject;
    const requestSessionId = scopeSessionId;
    const analysis = await openCode.runProjectVisualAnalysis(requestProject, requestSessionId, analysisId, sourceKind, attachments, model);
    if (target) return analysis;
    const currentScope = visualAnalysisScopeRef.current;
    if (currentScope.project !== requestProject || currentScope.sessionId !== requestSessionId || currentScope.personalMode) {
      throw new Error('O projeto ou a sessão mudou durante a análise; o resultado ficou salvo somente no contexto de origem.');
    }
    return analysis;
  }, [personalMode, project, sessionId]);

  const loadProjectVisualAnalyses = useCallback(async (target?: SendCellTarget): Promise<ProjectVisualAnalysis[]> => {
    const scopeProject = target ? target.directory : project;
    const scopeSessionId = target ? target.sessionId : sessionId;
    if (!isTauri() || (target ? target.personal : personalMode) || !scopeProject || !scopeSessionId) return [];
    const requestProject = scopeProject;
    const requestSessionId = scopeSessionId;
    const analyses = await openCode.projectVisualAnalyses(requestProject, requestSessionId);
    if (target) return analyses;
    return projectRef.current === requestProject && activeSessionRef.current === requestSessionId && activeInstanceRef.current === 'project' ? analyses : [];
  }, [personalMode, project, sessionId]);

  const analyzePreviewScreenshot = useCallback(async (preview: VisualPreviewRecord): Promise<ProjectVisualAnalysis> => {
    if (preview.screenshotKind !== 'real' || !preview.screenshotDataUrl.startsWith('data:image/png;base64,')) {
      throw new Error('Somente uma screenshot PNG real validada pode ser analisada.');
    }
    if (personalMode || !project || !sessionId || visualPreview?.previewId !== preview.previewId) {
      throw new Error('A prévia pertence a outra sessão. Reabra a prévia na sessão ativa antes de analisar.');
    }
    const screenshot = await mirrorImageAttachment(preview.screenshotDataUrl, `screenshot-${preview.previewId}.png`);
    const analysisId = `visual-${crypto.randomUUID()}`;
    const analysis = await analyzeProjectVisual([screenshot], 'screenshot', analysisId, selectedModel);
    const currentScope = visualAnalysisScopeRef.current;
    if (currentScope.personalMode || currentScope.project !== project || currentScope.sessionId !== sessionId || visibleVisualPreviewRef.current?.previewId !== preview.previewId) {
      throw new Error('O projeto, a sessão ou a screenshot mudou durante a análise; o resultado ficou salvo somente no contexto de origem.');
    }
    setPreparedProjectVisualAnalysis({ analysis, attachments: [screenshot] });
    setVisualPreviewDraft('Revise a interpretação visual anexada, use-a como evidência auxiliar e confira os pixels da screenshot.');
    return analysis;
  }, [analyzeProjectVisual, personalMode, project, selectedModel, sessionId, visualPreview?.previewId]);

  const analyzeGalleryScreenshot = useCallback(async (image: ProjectPreviewImage, dataUrl: string): Promise<void> => {
    if (!dataUrl.startsWith(`data:${image.mime};base64,`)) {
      throw new Error('Somente bytes de imagem validados da biblioteca podem ser analisados.');
    }
    if (personalMode || !project || !sessionId) {
      throw new Error('Abra uma sessão de projeto antes de analisar esta screenshot.');
    }
    const requestProject = project;
    const requestSessionId = sessionId;
    const attachment = await mirrorImageAttachment(dataUrl, image.filename);
    const analysis = await analyzeProjectVisual([attachment], 'screenshot', `visual-${crypto.randomUUID()}`, selectedModel);
    const currentScope = visualAnalysisScopeRef.current;
    if (currentScope.personalMode || currentScope.project !== requestProject || currentScope.sessionId !== requestSessionId) {
      throw new Error('O projeto ou a sessão mudou durante a análise; o relatório permaneceu associado ao contexto original.');
    }
    setPreparedProjectVisualAnalysis({ analysis, attachments: [attachment] });
    setVisualPreviewDraft(`Revise a interpretação da screenshot ${image.filename} e confira os pixels originais antes de continuar.`);
  }, [analyzeProjectVisual, personalMode, project, selectedModel, sessionId]);

  useEffect(() => listenForProjectScreenshotAnalysis(analyzeGalleryScreenshot), [analyzeGalleryScreenshot]);

  const captureAndAnalyzeOpenRpScreenshot = useCallback(async (): Promise<void> => {
    if (personalMode || !project || !sessionId || !selectedModel || !isTauri()) {
      throw new Error('Selecione uma sessão e um modelo no projeto OpenRP antes de analisar a captura.');
    }
    const requestProject = project;
    const requestSessionId = sessionId;
    const bytes = await normandyQaBridge.captureScreenshot();
    await sendCapturedOpenRpScreenshot(bytes, async (prompt, attachment) => {
      const scope = visualAnalysisScopeRef.current;
      if (scope.personalMode || scope.project !== requestProject || scope.sessionId !== requestSessionId
        || activeInstanceRef.current !== 'project' || activeSessionRef.current !== requestSessionId) {
        throw new Error('O projeto ou a sessão mudou durante a captura; a imagem não foi enviada a outro contexto.');
      }
      const confirmation: { response?: CompletedConversationResponse } = {};
      const sent = await sendMessage(prompt, [attachment], async (response) => { confirmation.response = response; }, undefined, 'visual_analysis');
      requireOpenRpScreenshotResponse(requestSessionId, sent, null, confirmation.response ?? null);
    });
  }, [personalMode, project, selectedModel, sendMessage, sessionId]);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ resolve?: () => void; reject?: (error: Error) => void }>).detail;
      void captureAndAnalyzeOpenRpScreenshot().then(() => detail?.resolve?.()).catch((reason: unknown) => {
        detail?.reject?.(reason instanceof Error ? reason : new Error('Falha na captura/análise OpenRP.'));
      });
    };
    window.addEventListener('normandy:qa-capture-requested', handler);
    return () => window.removeEventListener('normandy:qa-capture-requested', handler);
  }, [captureAndAnalyzeOpenRpScreenshot]);

  const retryVisualPreviewScreenshot = useCallback(async (
    previewId: string,
    route: string,
    interactiveAuth: boolean,
  ): Promise<VisualPreviewRecord> => {
    const currentPreview = visibleVisualPreviewRef.current;
    if (!isTauri() || personalMode || !project || !sessionId || !currentPreview || currentPreview.previewId !== previewId || normalizedDirectory(currentPreview.directory) !== normalizedDirectory(project)) {
      throw new Error('A prévia pertence a outro projeto ou sessão; reabra-a no contexto original antes de capturar novamente.');
    }
    const requestProject = project;
    const requestSessionId = sessionId;
    if (sending) throw new Error('Aguarde o envio atual ser aceito ou terminar antes de repetir a screenshot.');
    if (visualPreviewBusy) {
      let visualConversations: VisualPreviewConversation[];
      try { visualConversations = await openCode.visualPreviewConversations(requestProject, currentPreview.sourceSessionId ?? sessionId); }
      catch (reason) { throw new Error(`Não foi possível confirmar se há uma execução visual ativa; a screenshot não foi iniciada. ${friendlyError(reason)}`); }
      const activeVisualExecution = visualConversations.some((conversation) => conversation.active === true
        || conversation.state === 'accepted' || conversation.state === 'processing');
      if (activeVisualExecution) throw new Error('O agente ou a captura anterior ainda está em andamento. Aguarde a reconciliação; nenhum prompt será reenviado.');
      const activePreviewSession = await openCode.sessionIsActive(requestProject, currentPreview.sessionId).catch(() => null);
      if (activePreviewSession !== false) throw new Error('O estado da sessão de prévia não pôde ser confirmado como inativo; a captura não foi repetida para evitar concorrência.');
      setVisualPreviewBusy(false);
    }
    const references = currentPreview.referenceAttachments ?? [];
    setVisualPreviewBusy(true);
    try {
      const result = await openCode.visualPreviewRetryScreenshot(requestProject, previewId, route, interactiveAuth);
      const scope = visualAnalysisScopeRef.current;
      if (scope.personalMode || scope.project !== requestProject || scope.sessionId !== requestSessionId || activeInstanceRef.current !== 'project' || visibleVisualPreviewRef.current?.previewId !== previewId) {
        throw new Error('O projeto, a sessão ou a prévia mudou durante a captura; o resultado não foi associado ao contexto novo.');
      }
      const updated: VisualPreviewRecord = { ...result, referenceAttachments: references };
      setVisualPreview(updated);
      setVisualPreviewHistory((current) => [...current.filter((item) => item.previewId !== updated.previewId), updated]);
      return updated;
    } finally {
      setVisualPreviewBusy(false);
    }
  }, [personalMode, project, sending, sessionId, visualPreviewBusy]);

  useEffect(() => {
    function handlePreviewAnalysis(event: Event) {
      const request = (event as CustomEvent<VisualPreviewAnalysisRequest>).detail;
      if (!request?.preview || typeof request.resolve !== 'function' || typeof request.reject !== 'function') return;
      event.preventDefault();
      void analyzePreviewScreenshot(request.preview).then(request.resolve, (reason: unknown) => {
        request.reject(reason instanceof Error ? reason : new Error('Não foi possível analisar a screenshot localmente.'));
      });
    }
    window.addEventListener(VISUAL_PREVIEW_ANALYSIS_EVENT, handlePreviewAnalysis);
    return () => window.removeEventListener(VISUAL_PREVIEW_ANALYSIS_EVENT, handlePreviewAnalysis);
  }, [analyzePreviewScreenshot]);

  useEffect(() => {
    function handleVisualPreviewScreenshotRetry(event: Event) {
      const request = (event as CustomEvent<VisualPreviewScreenshotRetryRequest>).detail;
      if (!request || typeof request.resolve !== 'function' || typeof request.reject !== 'function') return;
      event.preventDefault();
      void retryVisualPreviewScreenshot(request.previewId, request.route, request.interactiveAuth)
        .then(request.resolve, (reason: unknown) => request.reject(reason instanceof Error ? reason : new Error('Não foi possível repetir a screenshot da prévia visual.')));
    }
    window.addEventListener(VISUAL_PREVIEW_SCREENSHOT_RETRY_EVENT, handleVisualPreviewScreenshotRetry);
    return () => window.removeEventListener(VISUAL_PREVIEW_SCREENSHOT_RETRY_EVENT, handleVisualPreviewScreenshotRetry);
  }, [retryVisualPreviewScreenshot]);

  const clearPreparedProjectVisualAnalysis = useCallback(() => setPreparedProjectVisualAnalysis(null), []);

  function updateVisualPreviewActivity(sourceSessionId: string | null, submissionId: string, status: SessionActivity['status'], title: string, detail: string, directory = project) {
    if (!sourceSessionId) return;
    const key = sessionActivityKey('project', sourceSessionId, directory);
    const activity = visualPreviewActivity(sourceSessionId, submissionId, status, title, detail);
    setActivitiesBySession((current) => ({
      ...current,
      [key]: upsertVisualPreviewActivity(current[key] ?? [], activity),
    }));
    const context = workspaceContextForDirectory(directory);
    const previous = workspaceStateStore.get(context).sessionStates[sourceSessionId] ?? emptyWorkspaceSessionState();
    workspaceStateStore.patchSession(context, sourceSessionId, { activities: upsertVisualPreviewActivity(previous.activities, activity) });
  }

  async function sendMessage(
    text: string,
    attachments: ChatAttachment[],
    onCompleted?: (response: CompletedConversationResponse) => Promise<void>,
    onSubmitted?: () => void,
    requestWorkMode: ChatWorkMode = 'general',
    visualAnalysis?: ProjectVisualAnalysis | null,
    visualTargetRoute?: string,
    mobileTarget?: MobileSendTarget,
    mobileRequestId?: string,
    onMobileOutcome?: (outcome: MobileBridgeSendOutcome) => void,
    sendTarget?: SendCellTarget,
  ): Promise<boolean> {
    const cellPersonal = sendTarget ? sendTarget.personal : personalMode;
    const cellDirectory = sendTarget ? sendTarget.directory : project;
    const cellProjectLive = sendTarget ? sendTarget.directory : projectRef.current;
    const cellSessionId = sendTarget ? sendTarget.sessionId : sessionId;
    let cellActiveSession = sendTarget ? sendTarget.sessionId : activeSessionRef.current;
    const cellModelSource = sendTarget ? sendTarget.model : selectedModel;
    const cellContext = sendTarget?.context ?? workspaceContext;
    const cellStateSessionId = () => cellActiveSession ?? cellSessionId ?? '__draft__';
    const patchCellSession = (patch: Partial<ReturnType<typeof emptyWorkspaceSessionState>>) => {
      if (!sendTarget) return false;
      workspaceStateStore.patchSession(cellContext, cellStateSessionId(), patch);
      return true;
    };
    const cellSetError = (value: string | null) => { if (!patchCellSession({ error: value })) setError(value); };
    const cellSetExecutionError = (value: string | null) => { if (!patchCellSession({ executionError: value })) setExecutionError(value); };
    const cellSetSending = (value: boolean) => { if (!patchCellSession({ sending: value })) setSending(value); };
    const cellSetCanAbortSession = (value: boolean) => { if (!patchCellSession({ canCancel: value })) setCanAbortSession(value); };
    const cellSetExecutionStatus = (value: SessionExecutionStatus) => { if (!patchCellSession({ executionStatus: value })) setExecutionStatus(value); };
    const cellSetSessionId = (value: string | null) => {
      if (!sendTarget) { setSessionId(value); return; }
      if (mobileTarget) return;
      if (sendTarget.context.projectId && sendTarget.context.worktreeId) {
        workspaceSlotsStore.setSessionForWorkspace(sendTarget.slotIndex, sendTarget.context.projectId, sendTarget.context.worktreeId, value);
      }
    };
    const cellSetMessages = (update: ChatMessage[] | ((current: ChatMessage[]) => ChatMessage[])) => {
      if (!sendTarget) { setMessages(update); return; }
      const sessionIdForUpdate = cellStateSessionId();
      const current = workspaceStateStore.get(cellContext).sessionStates[sessionIdForUpdate]?.messages ?? [];
      workspaceStateStore.patchSession(cellContext, sessionIdForUpdate, { messages: typeof update === 'function' ? update(current) : update });
    };
    const cellSetTaskProgressBySession = (update: typeof taskProgressBySession | ((current: typeof taskProgressBySession) => typeof taskProgressBySession)) => {
      if (!sendTarget) { setTaskProgressBySession(update); return; }
      setTaskProgressBySession((current) => {
        const next = typeof update === 'function' ? update(current) : update;
        const key = sessionActivityKey('project', cellStateSessionId(), cellDirectory);
        const progress = next[key];
        if (progress) patchCellSession({ taskProgress: progress });
        return next;
      });
    };
    const cellSetActivitiesBySession = (update: typeof activitiesBySession | ((current: typeof activitiesBySession) => typeof activitiesBySession)) => {
      if (!sendTarget) { setActivitiesBySession(update); return; }
      setActivitiesBySession((current) => {
        const next = typeof update === 'function' ? update(current) : update;
        const key = sessionActivityKey('project', cellStateSessionId(), cellDirectory);
        const activities = next[key];
        if (activities) patchCellSession({ activities });
        return next;
      });
    };
    const cellSetSessions = (update: typeof sessions | ((current: typeof sessions) => typeof sessions)) => {
      if (!sendTarget) { setSessions(update); return; }
      const current = workspaceStateStore.get(cellContext).sessions;
      workspaceStateStore.patchWorkspace(cellContext, { sessions: typeof update === 'function' ? update(current) : update });
    };
    const cellSetPersonalSessions = (update: typeof personalSessions | ((current: typeof personalSessions) => typeof personalSessions)) => {
      if (!sendTarget) { setPersonalSessions(update); return; }
      const current = workspaceStateStore.get(cellContext).sessions;
      workspaceStateStore.patchWorkspace(cellContext, { sessions: typeof update === 'function' ? update(current) : update });
    };
    const cellSetVisualPreview = (value: Parameters<typeof setVisualPreview>[0]) => { if (!sendTarget) setVisualPreview(value); };
    const cellSetVisualPreviewHistory = (value: Parameters<typeof setVisualPreviewHistory>[0]) => { if (!sendTarget) setVisualPreviewHistory(value); };
    const cellSetVisualPreviewClosed = (value: Parameters<typeof setVisualPreviewClosed>[0]) => { if (!sendTarget) setVisualPreviewClosed(value); };
    const cellSetVisualPreviewBusy = (value: Parameters<typeof setVisualPreviewBusy>[0]) => { if (!sendTarget) setVisualPreviewBusy(value); };
    const cellSetVisualPreviewDraft = (value: Parameters<typeof setVisualPreviewDraft>[0]) => { if (!sendTarget) setVisualPreviewDraft(value); };
    const cellSetVisualTaskReferences = (value: Parameters<typeof setVisualTaskReferences>[0]) => { if (!sendTarget) setVisualTaskReferences(value); };
    let mobileOutcomeReported = false;
    const reportMobileOutcome = (outcome: MobileBridgeSendOutcome) => {
      if (!mobileTarget || !onMobileOutcome || mobileOutcomeReported) return;
      mobileOutcomeReported = true;
      onMobileOutcome(outcome);
    };
    const mobileModel = mobileTarget ? mobileModelSelectionFromTarget(mobileTarget) : null;
    if (mobileTarget && (cellSessionId !== mobileTarget.sessionId || !mobileTargetStillCurrent(mobileTarget))) {
      cellSetExecutionError('A conversa ativa mudou antes do envio móvel. Nenhum prompt foi encaminhado.');
      reportMobileOutcome({ status: 'failed', errorCode: 'contextChanged' });
      return false;
    }
    if (mobileTarget && !mobileModel) {
      cellSetExecutionError('O envio móvel foi bloqueado porque o modelo ou o identificador do pedido não pôde ser confirmado.');
      reportMobileOutcome({ status: 'failed', errorCode: 'modelUnavailable' });
      return false;
    }
    if (mobileTarget && !mobileRequestId) {
      cellSetExecutionError('O envio móvel foi bloqueado porque o identificador do pedido não pôde ser confirmado.');
      reportMobileOutcome({ status: 'failed', errorCode: 'desktopBlocked' });
      return false;
    }
    const requestWorkspaceContext: WorkspaceContext = sendTarget ? { ...sendTarget.context } : { ...workspaceContext };
    const cellSessionKey = (targetSessionId: string | null) => workspaceSessionKey(requestWorkspaceContext, targetSessionId ?? '__draft__');
    if (projectFinishStageIsRunning()) {
      cellSetExecutionError('Aguarde a finalização de etapa terminar antes de iniciar outra tarefa.');
      reportMobileOutcome({ status: 'failed', errorCode: 'operationBusy' });
      return false;
    }
    const activeCoordinatedOperations = taskCoordinator.getActiveOperations();
    const conflictingOperation = activeCoordinatedOperations.find((operation) => workspaceContextKey({
      instance: operation.instance,
      projectId: operation.projectId,
      worktreeId: operation.worktreeId,
      directory: operation.directory,
    }) === workspaceContextKey(requestWorkspaceContext)
      || normalizedDirectory(operation.directory) === normalizedDirectory(requestWorkspaceContext.directory));
    if (conflictingOperation) {
      cellSetExecutionError(`A operação ${conflictingOperation.operationId} ainda está ${conflictingOperation.status} nesta worktree.`);
      reportMobileOutcome({ status: 'failed', errorCode: 'operationBusy' });
      return false;
    }
    if (!sendTarget && visualPreviewBusy && activeCoordinatedOperations.length === 0) {
      cellSetExecutionError('A Prévia Visual ainda está reconciliando a execução aceita. Aguarde; a tarefa não será reenviada.');
      reportMobileOutcome({ status: 'failed', errorCode: 'operationBusy' });
      return false;
    }
    if (requestWorkMode === 'visual') {
      const routeError = visualTargetRouteError(visualTargetRoute ?? '');
      if (routeError) { cellSetError(routeError); return false; }
    }
    const contextKey = workspaceContextKey(requestWorkspaceContext);
    let sendGate = sendGatesRef.current.get(contextKey);
    if (!sendGate) {
      sendGate = createSingleFlightGate();
      sendGatesRef.current.set(contextKey, sendGate);
    }
    const releaseSendGate = sendGate.acquire();
    if (!releaseSendGate) {
      cellSetExecutionError('Já existe um envio em andamento nesta janela. A nova tentativa não foi enviada.');
      reportMobileOutcome({ status: 'failed', errorCode: 'operationBusy' });
      return false;
    }
    const requestProjectAtSubmission = cellDirectory;
    // Keep the gateway's idempotency key traceable through TaskCoordinator and OpenCode events.
    const operationId = mobileRequestId ?? crypto.randomUUID();
    const worktreeAssetLockId = `visual-asset-send:${crypto.randomUUID()}`;
    const visualProjectAssetRequested = requestWorkMode === 'visual' && attachments.some((attachment) => attachment.visualAssetIntent === 'use_in_project');
    let worktreeAssetLockHeld = visualProjectAssetRequested;
    let sendGateReleased = false;
    let releaseCapacityLease: (() => void) | null = null;
    if (worktreeAssetLockHeld) publishProjectWorktreeSwitchOperationLock(worktreeAssetLockId, true);
    const releaseSend = () => {
      if (sendGateReleased) return;
      sendGateReleased = true;
      if (activeOperationReleasesRef.current.get(operationId) === releaseSend) {
        activeOperationReleasesRef.current.delete(operationId);
      }
      if (worktreeAssetLockHeld) {
        worktreeAssetLockHeld = false;
        publishProjectWorktreeSwitchOperationLock(worktreeAssetLockId, false);
      }
      releaseSendGate();
    };
    activeOperationReleasesRef.current.set(operationId, releaseSend);
    if (visualProjectAssetRequested && (!isTauri() || cellPersonal || !requestProjectAtSubmission)) {
      releaseSend();
      cellSetError('“Usar no projeto” exige uma worktree de projeto ativa na janela Normandy Desktop. Nenhuma imagem foi enviada ou substituída.');
      return false;
    }
    const requestModel: ModelSelection | null = mobileTarget ? mobileModel : cellModelSource;
    let submissionAcknowledged = false;
    let optimisticUserMessageId: string | null = null;
    let trackedOperation = false;
    let trackedOperationStatus: OperationReference['status'] = 'failed';
    let trackedAssistantMessageId: string | null = null;
    let visualCapture: { directory: string; page: string; date: string; route: string; serverUrl: string; interactiveAuthAuthorized: boolean } | null = null;
    const acknowledgeSubmission = () => {
      if (submissionAcknowledged) return;
      submissionAcknowledged = true;
      onSubmitted?.();
    };
    const beginCoordinatedOperation = async (operationSessionId: string | null): Promise<boolean> => {
      try {
        releaseCapacityLease = await taskCoordinator.acquireCapacity(operationId, () => {
          workspaceStateStore.patchSession(requestWorkspaceContext, operationSessionId ?? '__draft__', {
            sending: true,
            executionStatus: 'queued',
            executionError: null,
          });
        });
        if (operationSessionId) workspaceStateStore.patchSession(requestWorkspaceContext, operationSessionId, {
          sending: true, executionStatus: 'preparing', executionError: null,
        });
        await taskCoordinator.beginNative(requestWorkspaceContext, {
          operationId,
          requestId: null,
          sessionId: operationSessionId,
          kind: requiresVisualPreview(requestWorkMode) ? 'visual_preview' : 'chat',
          providerId: requestModel?.providerID ?? null,
          modelId: requestModel?.modelID ?? null,
          variant: requestModel?.variant ?? null,
          agentId: (operationSessionId ? workspaceStateStore.get(requestWorkspaceContext).sessionStates[operationSessionId]?.agentId : null)
            ?? workspaceStateStore.get(requestWorkspaceContext).defaultAgentId,
        });
        trackedOperation = true;
        trackedOperationStatus = 'preparing';
        return true;
      } catch (reason) {
        releaseCapacityLease?.();
        releaseCapacityLease = null;
        releaseSend();
        cellSetExecutionError(friendlyError(reason));
        return false;
      }
    };
    if (visualAnalysis && (cellPersonal || !cellDirectory || visualAnalysis.sessionId !== (cellSessionId ?? cellActiveSession))) {
      releaseSend();
      cellSetError('A análise visual local pertence a outro projeto ou sessão. Refaça-a no contexto atual antes de enviar.');
      return false;
    }
    if (visualAnalysis && !isTauri()) {
      releaseSend();
      cellSetError('A análise visual local só pode ser transmitida pela janela Tauri.');
      return false;
    }
    const visibleRequestText = visualAnalysisDisplayText(text, visualAnalysis);
    let modelRequestText = requestTextForWorkMode(requestWorkMode, visibleRequestText);
    if (!cellPersonal && !cellDirectory) { releaseSend(); cellSetError('Selecione uma pasta de projeto antes de conversar.'); return false; }
    if (cellPersonal && (personalConnection !== 'connected' || personalConnectedProviders.length === 0)) { releaseSend(); cellSetError('Conecte um provedor no perfil pessoal antes de enviar. As credenciais dos projetos não são compartilhadas.'); return false; }
    if (cellPersonal) {
      const modelConfigured = requestModel && personalProviders.some((provider) => provider.id === requestModel.providerID && Object.prototype.hasOwnProperty.call(provider.models ?? {}, requestModel.modelID));
      if (!modelConfigured) {
        releaseSend();
        cellSetError('O modelo selecionado não está configurado no perfil pessoal. Escolha um modelo disponível para esta conversa.');
        return false;
      }
    }
    if (cellPersonal && attachments.some((attachment) => attachment.mime.startsWith('image/'))
      && (!requestModel || !modelSupportsAttachments(requestModel.providerID, requestModel.modelID, personalProviders, true))) {
      releaseSend();
      cellSetError('O modelo pessoal selecionado não confirma suporte visual. Nenhuma análise do retrato foi enviada.');
      return false;
    }
    const storedPreviewContext = !cellPersonal && cellDirectory ? readVisualPreviewContext(cellDirectory, cellSessionId) : null;
    const cellPendingPreview = sendTarget && cellSessionId
      ? [...(workspaceStateStore.get(requestWorkspaceContext).sessionStates[cellSessionId]?.visualPreviews ?? [])].reverse().find((preview) => !preview.applied) ?? null
      : visualPreviewState;
    const pendingPreviewState = requestWorkMode !== 'visual' && !cellPersonal && isTauri() && cellPendingPreview && !cellPendingPreview.applied
      && isCurrentVisualPreviewContext(storedPreviewContext, cellPendingPreview.contextSessionId)
      ? cellPendingPreview
      : null;
    const pendingVisualPreview = requiresVisualPreview(requestWorkMode) ? pendingPreviewState : null;
    if (pendingPreviewState && isTauri() && isApprovalBypassRequest(text)) {
      releaseSend();
      cellSetError(requestWorkMode === 'visual'
        ? 'Use “Aplicar mudanças” na prévia visual para liberar exatamente a versão aprovada.'
        : 'Há uma Prévia Visual pendente. Abra Mudar visual para revisá-la; nenhuma mensagem de chat pode aprová-la.');
      return false;
    }
    const continuePendingPreview = Boolean(pendingVisualPreview);
    const matchingTaskReferences = !sendTarget && continuePendingPreview
      && visualTaskReferences?.directory === cellDirectory
      && visualTaskReferences.sourceSessionId === cellSessionId
      && visualTaskReferences.contextSessionId === pendingVisualPreview?.contextSessionId
      ? visualTaskReferences.attachments
      : null;
    const conversationMessagesForTarget = sendTarget
      ? workspaceStateStore.get(requestWorkspaceContext).sessionStates[cellSessionId ?? '__draft__']?.messages ?? []
      : messages;
    const recoveredTaskReferences = continuePendingPreview && pendingVisualPreview
      ? [...conversationMessagesForTarget].reverse().find((message) => message.role === 'user'
          && (message.timestamp ?? 0) <= pendingVisualPreview.generatedAt
          && message.attachments?.some((attachment) => attachment.mime.startsWith('image/')
            && (attachment.usage === 'visual_reference' || attachment.role !== null)))?.attachments?.filter((attachment) => attachment.mime.startsWith('image/')
          && (attachment.usage === 'visual_reference' || attachment.role !== null)) ?? []
      : [];
    const previousTaskReferences = matchingTaskReferences ?? recoveredTaskReferences;
    const attachmentsToResolve = requestWorkMode === 'visual'
      ? visualTaskAttachments(attachments, previousTaskReferences, continuePendingPreview)
      : attachments;
    if (requestWorkMode === 'visual' && (attachmentsToResolve.length > MAX_ATTACHMENT_COUNT
      || attachmentsToResolve.reduce((sum, attachment) => sum + attachment.size, 0) > MAX_ATTACHMENT_TOTAL_BYTES)) {
      releaseSend();
      cellSetError(`A tarefa Mudar visual pode usar até ${MAX_ATTACHMENT_COUNT} imagens e ${Math.round(MAX_ATTACHMENT_TOTAL_BYTES / (1024 * 1024))} MiB no total, incluindo referências existentes. Reduza a seleção; nenhum arquivo foi lido ou enviado.`);
      return false;
    }
    let assetLibraryDirectory = '';
    if (!cellPersonal && cellDirectory) {
      assetLibraryDirectory = projectAssetDirectoryFor(cellDirectory) ?? '';
      if (!assetLibraryDirectory && sendTarget?.context.projectId) {
        assetLibraryDirectory = projectRegistrySnapshotRef.current?.projects.find((item) => item.id === sendTarget.context.projectId)?.directory ?? '';
        if (assetLibraryDirectory) rememberProjectAssetDirectory(cellDirectory, assetLibraryDirectory);
      }
      if (!assetLibraryDirectory) {
        try {
          const environment = await projectEnvironment.worktrees(cellDirectory);
          assetLibraryDirectory = environment.repositoryRoot;
          rememberProjectAssetDirectory(cellDirectory, assetLibraryDirectory);
        } catch (reason) {
          releaseSend();
          cellSetError(`Não foi possível validar a raiz estável do repositório para associar os anexos: ${friendlyError(reason)}`);
          return false;
        }
      }
    }
    if (worktreeAssetLockHeld && (!requestProjectAtSubmission || cellProjectLive !== requestProjectAtSubmission)) {
      releaseSend();
      cellSetError('A worktree ativa mudou antes de preparar a imagem escolhida. Selecione novamente a worktree e a imagem; nenhum arquivo alternativo será usado.');
      return false;
    }
    let outgoingAttachments = attachmentsToResolve;
    if (isTauri()) {
      try {
        outgoingAttachments = await resolveOutgoingAssets({ directory: cellPersonal ? cellDirectory : assetLibraryDirectory, personal: cellPersonal }, attachmentsToResolve);
      } catch (reason) {
        releaseSend();
        cellSetError(`O anexo original não pôde ser disponibilizado com segurança: ${friendlyError(reason)}`);
        return false;
      }
    }
    if (requestWorkMode === 'visual' && (outgoingAttachments.length > MAX_ATTACHMENT_COUNT
      || outgoingAttachments.reduce((sum, attachment) => sum + attachment.size, 0) > MAX_ATTACHMENT_TOTAL_BYTES)) {
      releaseSend();
      cellSetError(`A tarefa Mudar visual pode usar até ${MAX_ATTACHMENT_COUNT} imagens e ${Math.round(MAX_ATTACHMENT_TOTAL_BYTES / (1024 * 1024))} MiB no total, incluindo as referências já vinculadas. Reduza as novas imagens; nenhuma mensagem ou imagem foi enviada.`);
      return false;
    }
    let projectAssetFiles: ProjectVisualAssetSelection[] = [];
    if (requestWorkMode === 'visual' && !cellPersonal && isTauri()) {
      const exportSelection = selectVisualAssetsForExport(attachments);
      if (exportSelection.kind === 'missing') {
        releaseSend();
        cellSetError('A imagem marcada “Usar no projeto” não tem um assetId/SHA-256 válido em Assets do Projeto. Reanexe ou escolha “Referência visual”; nenhum arquivo alternativo será usado.');
        return false;
      }
      if (exportSelection.kind === 'selected') {
        try {
          if (!cellDirectory || !assetLibraryDirectory) throw new Error('O projeto/worktree ativa e os assets originais não estão disponíveis.');
          if (cellProjectLive !== requestProjectAtSubmission || normalizedDirectory(cellDirectory) !== normalizedDirectory(requestProjectAtSubmission)) {
            throw new Error('A worktree mudou durante o preparo. Atualize a seleção; nenhuma imagem substituta será usada.');
          }
          projectAssetFiles = await Promise.all(exportSelection.attachments.map(async (attachment) => {
            if (!attachment.assetId) throw new Error(`O asset original de ${attachment.filename} não está disponível.`);
            const copied = await projectAssets.exportToWorktree(
              { directory: assetLibraryDirectory, personal: false }, requestProjectAtSubmission, attachment.assetId, null,
            );
            if (copied.assetId !== attachment.assetId || copied.sha256 !== attachment.assetId || !copied.path) {
              throw new Error(`A cópia de ${attachment.filename} não corresponde exatamente ao asset escolhido.`);
            }
            return { attachmentId: attachment.id, assetId: attachment.assetId, sha256: copied.sha256, path: copied.path, relativePath: copied.relativePath };
          }));
          for (const file of projectAssetFiles) {
            modelRequestText += visualAssetProjectInstruction(file);
          }
        } catch (reason) {
          releaseSend();
          cellSetError(`Não foi possível copiar e verificar a imagem escolhida na worktree ativa: ${friendlyError(reason)}. Nenhum outro arquivo será usado.`);
          return false;
        }
      }
    }
    if (!cellPersonal && isTauri() && requiresVisualPreview(requestWorkMode)) {
      if (!await beginCoordinatedOperation(cellSessionId)) return false;
      if (!continuePendingPreview) {
        cellSetVisualPreview(null);
        cellSetVisualPreviewHistory([]);
        cellSetVisualPreviewClosed(false);
        if (cellDirectory) removeStoredVisualPreviewContext(cellDirectory, cellSessionId);
      }
      cellSetError(null);
      cellSetExecutionError(null);
      cellSetSending(true);
      cellSetCanAbortSession(false);
      cellSetExecutionStatus('preparing');
      const startedAt = Date.now();
      const requestProject = cellDirectory;
      const requestSessionId = cellSessionId;
      const submissionId = `visual-submit-${crypto.randomUUID()}`;
      const contextSessionId = visualPreviewContextId(continuePendingPreview, pendingVisualPreview);
      const time = new Date(startedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
      const userMessage: ChatMessage = { id: crypto.randomUUID(), sessionId: requestSessionId ?? undefined, role: 'user', text: visibleRequestText, attachments: outgoingAttachments, workMode: requestWorkMode, time, timestamp: startedAt, final: true, deliveryState: 'pending' };
      optimisticUserMessageId = userMessage.id;
       cellSetMessages((current) => upsertChatMessage(current, userMessage));
       workspaceStateStore.patchSession(requestWorkspaceContext, requestSessionId ?? '__draft__', {
         messages: upsertChatMessage(workspaceStateStore.get(requestWorkspaceContext).sessionStates[requestSessionId ?? '__draft__']?.messages ?? [], userMessage),
        sending: true,
        executionStatus: 'preparing',
      });
      pendingVisualSubmissionRef.current.set(submissionId, {
        submissionId,
        operationId,
        sourceSessionId: requestSessionId,
        conversationSessionId: requestSessionId,
        sourceDirectory: requestProject,
        contextSessionId,
        userMessageId: userMessage.id,
        targeted: Boolean(sendTarget),
        slotIndex: sendTarget?.slotIndex ?? null,
        accepted: false,
        acknowledge: acknowledgeSubmission,
        complete: () => { releaseSend(); cellSetSending(false); },
      });
      let visualExecutionStillActive = false;
      updateVisualPreviewActivity(requestSessionId, submissionId, 'running', 'Mudar visual · preparando', 'Validando a referência original e preparando o staging do projeto.', requestProject);
      try {
        await eventListenerReadyRef.current;
        const record = await openCode.visualPreviewGenerate(requestProject, contextSessionId, modelRequestText, requestModel, outgoingAttachments, requestSessionId, visualAnalysis?.analysisId ?? null, submissionId, assetLibraryDirectory, projectAssetFiles);
        const pending = pendingVisualSubmissionRef.current.get(submissionId);
        const conversationSessionId = pending?.conversationSessionId ?? requestSessionId ?? record.sessionId;
        if (conversationSessionId) await taskCoordinator.attachSession(requestWorkspaceContext, operationId, conversationSessionId);
        if (sendTarget && conversationSessionId && sendTarget.context.projectId && sendTarget.context.worktreeId) {
          workspaceSlotsStore.setSessionForWorkspace(sendTarget.slotIndex, sendTarget.context.projectId, sendTarget.context.worktreeId, conversationSessionId);
        }
        if (record.requestId) await taskCoordinator.associateRequest(requestWorkspaceContext, operationId, record.requestId);
        trackedAssistantMessageId = record.assistantMessageId ?? null;
        acknowledgeSubmission();
        pendingVisualSubmissionRef.current.delete(submissionId);
        const assistantReply = visualPreviewAssistantReply(record, conversationSessionId, time, Date.now());
        if (conversationSessionId) {
          const existing = workspaceStateStore.get(requestWorkspaceContext).sessionStates[conversationSessionId] ?? emptyWorkspaceSessionState();
          workspaceStateStore.patchSession(requestWorkspaceContext, conversationSessionId, {
            messages: assistantReply ? upsertChatMessage(existing.messages, assistantReply) : existing.messages,
            sending: false,
            executionStatus: 'completed',
            visualPreviews: [...existing.visualPreviews.filter((preview) => preview.previewId !== record.previewId), record],
          });
        }
        trackedOperationStatus = 'completed';
        if (sendTarget || cellProjectLive !== requestProject || cellActiveSession !== conversationSessionId || activeInstanceRef.current !== 'project') {
          return true;
        }
        if (assistantReply) cellSetMessages((current) => upsertChatMessage(current, assistantReply));
        const noVerifiedChanges = record.changesStatus === 'noChanges'
          || (record.changesStatus !== 'unavailable' && record.changes.length === 0);
        if (noVerifiedChanges) {
          updateVisualPreviewActivity(
            conversationSessionId,
            submissionId,
            record.changesError ? 'failed' : 'completed',
            record.changesError ? 'Mudar visual · imagem não aplicada' : 'Mudar visual · sem alterações',
            record.changesError ?? 'Nenhuma alteração verificável; screenshot dispensada. A resposta está no chat.',
            requestProject,
          );
          cellSetVisualPreview(null);
          cellSetVisualPreviewHistory([]);
          cellSetVisualPreviewClosed(true);
          removeStoredVisualPreviewContext(requestProject, conversationSessionId);
          cellSetVisualTaskReferences(null);
          cellSetExecutionStatus('completed');
          cellSetError(record.changesError ?? (assistantReply
            ? 'Resposta exibida no chat. Nenhuma alteração verificável foi produzida, então a screenshot de revisão não foi executada. Use Analisar visual para pedidos apenas descritivos.'
            : 'O OpenCode não retornou resposta textual nem alterações verificáveis; a screenshot de revisão não foi executada.'));
          return true;
        }
        const taskReferences = outgoingAttachments.filter((attachment) => attachment.mime.startsWith('image/')
          && (attachment.usage === 'visual_reference' || attachment.role !== null));
        cellSetVisualTaskReferences({ directory: requestProject, sourceSessionId: conversationSessionId, contextSessionId: record.contextSessionId, attachments: taskReferences });
        const screenshotVerified = record.screenshotKind === 'real' && !record.screenshotError;
        const changesVerified = record.changesStatus !== 'unavailable' && record.changes.length > 0;
        const selectedAssetsApplied = !record.changesError;
        updateVisualPreviewActivity(conversationSessionId, submissionId,
          screenshotVerified && changesVerified && selectedAssetsApplied ? 'completed' : 'failed',
          record.changesError
            ? 'Mudar visual · imagem não aplicada'
            : screenshotVerified ? changesVerified ? 'Mudar visual · prévia pronta' : 'Mudar visual · contagem indisponível' : 'Mudar visual · captura falhou',
          record.changesError
            ? `A aplicação de todas as imagens selecionadas não foi comprovada. ${record.changesError}`
            : screenshotVerified && changesVerified
              ? 'Resposta do agente recebida; screenshot real disponível para revisão e aprovação manual.'
              : `${record.screenshotError ?? 'A captura ou a contagem de alterações não pôde ser validada.'} A resposta pública do agente permanece no chat.`, requestProject);
        if (record.changesError) cellSetError(`A prévia não pode ser aplicada: ${record.changesError}`);
        else if (!assistantReply) cellSetError('O OpenCode concluiu o pedido visual sem retornar texto público. Consulte a Prévia Visual para ver o estado do staging e os erros de captura.');
        const previewWithReferences: VisualPreviewRecord = { ...record, referenceAttachments: taskReferences };
        cellSetVisualPreview(previewWithReferences);
        cellSetVisualPreviewHistory((current) => continuePendingPreview
          ? [...current.filter((item) => item.previewId !== record.previewId), previewWithReferences]
          : [previewWithReferences]);
        cellSetVisualPreviewClosed(false);
        cellSetExecutionStatus('completed');
        return true;
      } catch (reason) {
        const reasonText = friendlyError(reason);
        const pending = pendingVisualSubmissionRef.current.get(submissionId);
        const conversationSessionId = pending?.conversationSessionId ?? requestSessionId;
        const requestWasAccepted = submissionAcknowledged || pending?.accepted === true || reasonText.startsWith('OPENCODE_PROMPT_ACCEPTED:');
        if (requestWasAccepted) acknowledgeSubmission();
        else if (optimisticUserMessageId) cellSetMessages((current) => current.filter((message) => message.id !== optimisticUserMessageId));
        if (conversationSessionId) {
          const sourceState = workspaceStateStore.get(requestWorkspaceContext).sessionStates[conversationSessionId] ?? emptyWorkspaceSessionState();
          workspaceStateStore.patchSession(requestWorkspaceContext, conversationSessionId, {
            messages: !requestWasAccepted && optimisticUserMessageId
              ? sourceState.messages.filter((message) => message.id !== optimisticUserMessageId)
              : sourceState.messages,
            sending: false,
            executionStatus: requestWasAccepted ? 'reconnecting' : 'failed',
            executionError: reasonText.replace(/^OPENCODE_PROMPT_ACCEPTED:/, ''),
          });
          trackedOperationStatus = requestWasAccepted ? 'running' : 'failed';
        }
        const activeExecution = pending?.executionSessionId
          ? await openCode.sessionIsActive(requestProject, pending.executionSessionId).catch(() => null)
          : requestWasAccepted ? null : false;
        if (requestWasAccepted && activeExecution !== false) {
          visualExecutionStillActive = true;
          cellSetVisualPreviewBusy(true);
          trackedOperationStatus = activeExecution === true ? 'running' : 'unconfirmed';
          const activeError = `O OpenCode aceitou o pedido. A conexão ou a espera foi interrompida; nenhuma tarefa foi reenviada. ${reasonText.replace(/^OPENCODE_PROMPT_ACCEPTED:/, '')}`;
          taskCoordinator.markStatus(requestWorkspaceContext, operationId, trackedOperationStatus, activeError);
          if (conversationSessionId) workspaceStateStore.patchSession(requestWorkspaceContext, conversationSessionId, {
            sending: false, canCancel: true,
            executionStatus: activeExecution === true ? 'running' : 'reconnecting', executionError: activeError,
          });
          cellSetExecutionStatus(activeExecution === true ? 'running' : 'reconnecting');
          cellSetExecutionError(activeError);
          updateVisualPreviewActivity(conversationSessionId, submissionId, 'running', 'Mudar visual · execução aceita', 'O OpenCode ainda pode estar executando. Reconecte para acompanhar ou selecione a sessão para reconciliar o histórico.', requestProject);
          pendingVisualSubmissionRef.current.delete(submissionId);
          return true;
        }
        let recoveredAcceptedState: VisualPreviewConversation['state'] | undefined;
        if (requestWasAccepted) {
          const recovered = await openCode.visualPreviewConversations(requestProject, conversationSessionId).catch(() => []);
          const recoveredMessages = await visualPreviewMessagesFromHistory(recovered);
          if (conversationSessionId) {
            const previous = workspaceStateStore.get(requestWorkspaceContext).sessionStates[conversationSessionId] ?? emptyWorkspaceSessionState();
            if (recoveredMessages.length > 0) {
              workspaceStateStore.patchSession(requestWorkspaceContext, conversationSessionId, {
                messages: reconcileConversationHistory(previous.messages, recoveredMessages),
              });
            }
          }
          if (recoveredMessages.length > 0) cellSetMessages((current) => reconcileConversationHistory(current, recoveredMessages));
          const conversation = recovered.find((item) => item.previewId === pending?.previewId || item.submissionId === pending?.submissionId);
          recoveredAcceptedState = conversation?.state;
          if (conversation?.requestId) await taskCoordinator.associateRequest(requestWorkspaceContext, operationId, conversation.requestId);
          cellSetMessages((current) => current.map((message) => message.role === 'user' && message.requestId === pending?.userMessageId
            ? { ...message, deliveryState: conversation?.state === 'completed' ? 'completed' : 'failed' }
            : message));
          if (conversation?.state === 'completed' || conversation?.state === 'processing') cellSetExecutionStatus(conversation.state === 'processing' ? 'processing' : 'completed');
          else if (conversation?.state === 'interrupted') cellSetExecutionStatus('interrupted');
          else if (conversation?.state === 'failed') cellSetExecutionStatus('failed');
          else cellSetExecutionStatus('reconnecting');
          trackedOperationStatus = recoveredAcceptedState === 'interrupted' ? 'interrupted'
            : recoveredAcceptedState === 'completed' ? 'completed'
              : recoveredAcceptedState === 'processing' ? 'running'
                : recoveredAcceptedState === 'failed' ? 'failed' : 'unconfirmed';
        }
        updateVisualPreviewActivity(conversationSessionId, submissionId,
          recoveredAcceptedState === 'completed' || recoveredAcceptedState === 'processing' ? 'completed' : 'failed',
          recoveredAcceptedState === 'completed' ? 'Mudar visual · resposta reconciliada' : recoveredAcceptedState === 'processing' ? 'Mudar visual · captura em processamento' : 'Mudar visual · envio falhou',
          recoveredAcceptedState === 'completed' || recoveredAcceptedState === 'processing'
            ? 'A mensagem e a resposta foram recuperadas do recibo e do histórico OpenCode; o prompt não foi reenviado.'
             : reasonText.replace(/^OPENCODE_PROMPT_ACCEPTED:/, ''), requestProject);
        pendingVisualSubmissionRef.current.delete(submissionId);
        if (sendTarget || cellProjectLive !== requestProject || cellActiveSession !== conversationSessionId || activeInstanceRef.current !== 'project') {
          return requestWasAccepted;
        }
        if (recoveredAcceptedState !== 'completed' && recoveredAcceptedState !== 'processing') cellSetExecutionStatus('failed');
        const errorText = reasonText.replace(/^OPENCODE_PROMPT_ACCEPTED:/, '');
        cellSetError(recoveredAcceptedState === 'completed' || recoveredAcceptedState === 'processing'
          ? `A tarefa aceita foi reconciliada. A prévia pode exigir captura adicional: ${errorText}`
          : `Não foi possível gerar a prévia visual: ${errorText}`);
        return requestWasAccepted;
      } finally {
        pendingVisualSubmissionRef.current.delete(submissionId);
        if (trackedOperation) taskCoordinator.markStatus(requestWorkspaceContext, operationId, trackedOperationStatus, null, trackedAssistantMessageId);
        releaseSend();
        cellSetSending(false);
        if (!visualExecutionStillActive) cellSetVisualPreviewBusy(false);
      }
    }
    if (!cellPersonal && isTauri() && requestWorkMode === 'general') {
      cellSetVisualPreview(null);
      cellSetVisualPreviewClosed(true);
      if (cellDirectory) removeStoredVisualPreviewContext(cellDirectory, cellSessionId);
      cellSetVisualPreviewDraft(null);
      cellSetVisualTaskReferences(null);
    }
    const existingSession = mobileTarget?.sessionId ?? cellActiveSession;
    if (mobileTarget && (existingSession !== mobileTarget.sessionId || !mobileTargetStillCurrent(mobileTarget))) {
      releaseSend();
      cellSetExecutionError('A conversa, sessão ou modelo mudou durante a validação. Nenhum prompt móvel foi enviado.');
      return false;
    }
    const taskProgressKeyForAttempt = existingSession
      ? sessionActivityKey(cellPersonal ? 'personal' : 'project', existingSession, cellDirectory)
      : null;
    const previousTaskProgress = taskProgressKeyForAttempt ? taskProgressBySession[taskProgressKeyForAttempt] : undefined;
    const continuingTask = Boolean(existingSession && text.trim() === CONTINUATION_PROMPT && previousTaskProgress?.steps.length);
    if (existingSession && isTauri()) {
      try {
        const sessionStatusCheckedAt = Date.now();
        const active = cellPersonal
          ? await openCode.personalSessionIsActive(existingSession)
          : await openCode.sessionIsActive(cellDirectory, existingSession);
        if (cellPersonal) cellSetPersonalSessions((current) => updateSessionActiveFromQuery(current, existingSession, active, sessionStatusCheckedAt));
        else cellSetSessions((current) => updateSessionActiveFromQuery(current, existingSession, active, sessionStatusCheckedAt));
        if (active) {
          if (trackedOperation) taskCoordinator.markStatus(requestWorkspaceContext, operationId, 'unconfirmed', 'A sessão ainda aparece ativa; aguardando seu evento terminal sem reenviar o prompt.');
          releaseSend();
          cellSetExecutionStatus('running');
          cellSetExecutionError('O OpenCode ainda informa esta sessão como ativa. Nenhuma nova mensagem foi enviada; aguarde ou interrompa a execução atual.');
          cellSetCanAbortSession(true);
          reportMobileOutcome({ status: 'failed', errorCode: 'sessionBusy' });
          return false;
        }
      } catch (reason) {
        if (trackedOperation) taskCoordinator.markStatus(requestWorkspaceContext, operationId, 'failed', friendlyError(reason));
        releaseSend();
        cellSetExecutionError(`Não foi possível verificar o estado da sessão; o envio foi bloqueado para evitar duplicação. ${friendlyError(reason)}`);
        reportMobileOutcome({ status: 'failed', errorCode: 'desktopBlocked' });
        return false;
      }
    }
    if (mobileTarget && (cellActiveSession !== mobileTarget.sessionId || !mobileTargetStillCurrent(mobileTarget))) {
      releaseSend();
      cellSetExecutionError('A conversa mudou durante a validação. Nenhum prompt móvel foi enviado.');
      reportMobileOutcome({ status: 'failed', errorCode: 'contextChanged' });
      return false;
    }
    if (isTauri() && !await beginCoordinatedOperation(existingSession)) {
      reportMobileOutcome({ status: 'failed', errorCode: 'desktopBlocked' });
      return false;
    }
    if (mobileTarget && (cellActiveSession !== mobileTarget.sessionId || !mobileTargetStillCurrent(mobileTarget))) {
      if (trackedOperation) {
        trackedOperationStatus = 'failed';
        taskCoordinator.markStatus(requestWorkspaceContext, operationId, trackedOperationStatus, 'O contexto ativo mudou antes do envio móvel.');
      }
      releaseSend();
      cellSetExecutionError('O contexto ativo mudou antes do envio. Nenhum prompt móvel foi enviado.');
      reportMobileOutcome({ status: 'failed', errorCode: 'contextChanged' });
      return false;
    }
    const taskProgressSince = Date.now();
    if (existingSession) {
      const progressKey = sessionActivityKey(cellPersonal ? 'personal' : 'project', existingSession, cellDirectory);
      taskProgressRequestLifecycleRef.current.set(progressKey, { startedAt: taskProgressSince });
      cellSetTaskProgressBySession((current) => continuingTask
        ? continueTaskProgressForSession(current, progressKey, taskProgressSince)
        : resetTaskProgressForSession(current, progressKey, text, taskProgressSince));
    }
    cellSetError(null); cellSetSending(true);
    cellSetExecutionError(null);
    cellSetExecutionStatus('preparing');
    if (!mobileTarget) workspaceStateStore.patchWorkspace(requestWorkspaceContext, { selectedSessionId: existingSession });
    if (existingSession) workspaceStateStore.patchSession(requestWorkspaceContext, existingSession, {
      sending: true, canCancel: true, executionStatus: 'preparing', executionError: null,
      ...(!mobileTarget ? { selectedModel: requestModel } : {}),
    });
    let activeSession = mobileTarget?.sessionId ?? cellActiveSession;
    let backendSessionStillActive: boolean | null = false;
    let confirmedHistoryOutcome: 'succeeded' | 'failed' | 'interrupted' | 'cancelled' | undefined;
    let confirmedHistoryMobileOutcome: MobileBridgeSendOutcome | null = null;
    let noPublicResponse = false;
    let mobileModelMismatch = false;
    try {
      await eventListenerReadyRef.current;
      if (!activeSession && mobileTarget) {
        throw new Error('A sessão móvel ativa não está mais selecionada. Nenhum prompt foi enviado.');
      }
      if (!activeSession) {
        const created = cellPersonal ? await openCode.personalCreateSession() : await openCode.createSession(cellDirectory);
        activeSession = created.id;
        if (!sendTarget) activeSessionRef.current = created.id;
        cellActiveSession = created.id;
        if (!mobileTarget && sendTarget && sendTarget.context.projectId && sendTarget.context.worktreeId) {
          workspaceSlotsStore.setSessionForWorkspace(sendTarget.slotIndex, sendTarget.context.projectId, sendTarget.context.worktreeId, created.id);
        }
        if (!sendTarget) cellSetSessionId(created.id);
        workspaceStateStore.patchSession(requestWorkspaceContext, created.id, { selectedModel: requestModel });
        await taskCoordinator.attachSession(requestWorkspaceContext, operationId, created.id);
        workspaceStateStore.patchWorkspace(requestWorkspaceContext, {
          ...(!mobileTarget ? { selectedSessionId: created.id } : {}),
          sessions: [...workspaceStateStore.get(requestWorkspaceContext).sessions.filter((session) => session.id !== created.id), created],
        });
        const progressKey = sessionActivityKey(cellPersonal ? 'personal' : 'project', created.id, cellDirectory);
        taskProgressRequestLifecycleRef.current.set(progressKey, { startedAt: taskProgressSince });
        cellSetActivitiesBySession((current) => ({ ...current, [progressKey]: [] }));
        cellSetTaskProgressBySession((current) => resetTaskProgressForSession(current, progressKey, text, taskProgressSince));
      }
      failedSessionsRef.current.delete(cellSessionKey(activeSession));
      interruptedSessionsRef.current.delete(cellSessionKey(activeSession));
      sessionFailureMessagesRef.current.delete(cellSessionKey(activeSession));
        if (cellPersonal) await openCode.personalWatchSession(activeSession);
        else await openCode.watchSession(cellDirectory, activeSession);
        if (trackedOperation) taskCoordinator.markMonitoringReady(requestWorkspaceContext, operationId);
      await refreshInstructionContext(activeSession, cellPersonal, cellDirectory);
      if (mobileTarget && (cellActiveSession !== mobileTarget.sessionId || !mobileTargetStillCurrent(mobileTarget))) {
        throw new Error('O projeto, a sessão ou o modelo mudou antes do envio móvel. Nenhum prompt foi enviado.');
      }
      const userMessage: ChatMessage = { id: crypto.randomUUID(), sessionId: activeSession, role: 'user', text: visibleRequestText, attachments: outgoingAttachments, workMode: requestWorkMode, time: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }), timestamp: taskProgressSince, final: true };
      optimisticUserMessageId = userMessage.id;
       cellSetMessages((current) => upsertChatMessage(current, userMessage));
      const originSessionState = workspaceStateStore.get(requestWorkspaceContext).sessionStates[activeSession] ?? emptyWorkspaceSessionState();
      workspaceStateStore.patchSession(requestWorkspaceContext, activeSession, {
        messages: upsertChatMessage(originSessionState.messages, userMessage), sending: true, canCancel: true,
        executionStatus: 'waiting_model', error: null, executionError: null,
      });
      pendingChatSubmissionRef.current.set(workspaceSessionKey(requestWorkspaceContext, activeSession), { sessionId: activeSession, acknowledge: acknowledgeSubmission });
      inFlightSessionsRef.current.add(cellSessionKey(activeSession));
      cellSetCanAbortSession(true);
      cellSetExecutionStatus('waiting_model');
      if (requestWorkMode === 'visual' && !cellPersonal && isTauri()) {
        try {
          const snapshot = await projectEnvironment.worktrees(cellDirectory);
          const activeWorktree = snapshot.worktrees.find((worktree) => worktree.current);
          if (!activeWorktree) throw new Error('A worktree ativa não foi identificada; a implementação seguirá sem captura.');
           const promptOrigin = visualLoopbackOriginFromPrompt(text);
           if (promptOrigin.kind === 'ambiguous') throw new Error('O pedido contém mais de uma origem localhost. Selecione uma única URL no campo Servidor local antes de enviar.');
           const selectedLocalhostUrl = promptOrigin.kind === 'selected'
             ? `${promptOrigin.origin}/`
             : projectLocalhostUrlFor(activeWorktree.path);
          const server = selectedLocalhostUrl
            ? await projectEnvironment.connectLocalhost(cellDirectory, selectedLocalhostUrl)
            : await projectEnvironment.devServerStatus(cellDirectory);
          if (selectedLocalhostUrl) rememberProjectLocalhostSelection(activeWorktree.path, server);
          clearProjectLocalhostDraft(activeWorktree.path);
          if (!server.url) throw new Error(server.error ?? 'Nenhum frontend localhost válido foi conectado para esta worktree. A implementação seguirá sem captura.');
          const managedRootNeedsRouteProbe = server.state === 'running' && server.verifiedForWorktree
            && server.scriptName !== null && server.httpStatus === 404;
          if (!['running', 'connected'].includes(server.state) || server.httpStatus === null || server.httpStatus < 200 || server.httpStatus >= 400) {
            if (!managedRootNeedsRouteProbe) throw new Error(server.error ?? 'Nenhum frontend localhost válido foi conectado para esta worktree. A implementação seguirá sem captura.');
          }
          if (!selectedLocalhostUrl && !server.verifiedForWorktree) throw new Error('O servidor respondeu, mas não foi confirmado como iniciado na worktree ativa. Conecte o servidor da worktree no Ambiente do Projeto.');
           const captureRoute = visualTargetRoute!.trim();
           modelRequestText += `\n\n${visualDevelopmentContext(activeWorktree.path, cellDirectory, server, captureRoute)}`;
          const beforeCapture = { directory: activeWorktree.path, page: visualScreenshotPage(captureRoute), date: visualScreenshotDate(), route: captureRoute, serverUrl: server.url, interactiveAuthAuthorized: false };
          visualCapture = beforeCapture;
          beforeCapture.interactiveAuthAuthorized = await captureProjectScreenshot(beforeCapture.directory, beforeCapture.serverUrl, beforeCapture.route, beforeCapture.page, beforeCapture.date, 'antes');
        } catch (reason) {
          visualCapture = null;
          cellSetError(`Screenshot ANTES indisponível: ${friendlyError(reason)} A implementação continuará normalmente.`);
        }
      }
      const responsePromise = cellPersonal
        ? openCode.personalSend(activeSession, modelRequestText, requestModel, outgoingAttachments, operationId, taskCoordinator.instanceId)
        : openCode.send(cellDirectory, activeSession, modelRequestText, requestModel, outgoingAttachments, visualAnalysis?.analysisId ?? null, assetLibraryDirectory, operationId, taskCoordinator.instanceId);
      const response = await responsePromise;
      if (requestWorkMode === 'visual' && visualCapture && cellDirectory) {
        try {
          await captureProjectScreenshot(visualCapture.directory, visualCapture.serverUrl, visualCapture.route, visualCapture.page, visualCapture.date, 'depois', visualCapture.interactiveAuthAuthorized);
          await projectEnvironment.compareScreenshots(visualCapture.directory, visualCapture.page, visualCapture.date);
          window.dispatchEvent(new CustomEvent('normandy:cellDirectory-screenshots-updated', { detail: cellDirectory }));
        } catch (reason) {
          cellSetError(`Screenshot DEPOIS/comparação indisponível: ${friendlyError(reason)} A resposta do agente foi preservada.`);
        }
      }
      // Release the request slot once OpenCode confirms its response so local completion
      // callbacks can deliberately start a follow-up request in the same session.
      releaseSend();
      acknowledgeSubmission();
      pendingChatSubmissionRef.current.delete(workspaceSessionKey(requestWorkspaceContext, activeSession));
      const data = response as {
        info?: {
          id?: string;
          parentID?: string;
          sessionID?: string;
          model?: { providerID?: unknown; modelID?: unknown; variant?: unknown };
        };
        parts?: Array<{ type?: string; text?: string }>;
        attachments?: unknown;
      };
      trackedAssistantMessageId = data.info?.id ?? null;
      const receivedSessionId = data.info?.sessionID ?? activeSession;
      const acceptedRequestId = data.info?.parentID ?? taskCoordinator.getOperation(requestWorkspaceContext, operationId)?.requestId ?? undefined;
      if (acceptedRequestId) {
        await taskCoordinator.associateRequest(requestWorkspaceContext, operationId, acceptedRequestId);
        const storedMessages = workspaceStateStore.get(requestWorkspaceContext).sessionStates[activeSession]?.messages;
        if (storedMessages) workspaceStateStore.patchSession(requestWorkspaceContext, activeSession, {
          messages: associateLatestUserMessageWithRequest(storedMessages, acceptedRequestId, taskProgressSince),
        });
        const progressKey = sessionActivityKey(cellPersonal ? 'personal' : 'project', activeSession, cellDirectory);
        const requestLifecycle = taskProgressRequestLifecycleRef.current.get(progressKey);
        if (requestLifecycle && requestLifecycle.startedAt === taskProgressSince) {
          taskProgressRequestLifecycleRef.current.set(progressKey, { requestId: acceptedRequestId, startedAt: requestLifecycle.startedAt });
        }
        cellSetTaskProgressBySession((current) => {
          const progress = current[progressKey];
          if (!progress) return current;
          return { ...current, [progressKey]: { ...progress, requestId: acceptedRequestId } };
        });
        cellSetMessages((current) => associateLatestUserMessageWithRequest(current, acceptedRequestId, taskProgressSince));
      }
      if (cancelledSessionsRef.current.delete(cellSessionKey(activeSession))) {
        cancelRequestedSessionsRef.current.delete(cellSessionKey(activeSession));
        trackedOperationStatus = 'cancelled';
        workspaceStateStore.patchSession(requestWorkspaceContext, activeSession, { sending: false, canCancel: false, executionStatus: 'cancelled' });
        cellSetExecutionStatus('cancelled');
        return true;
      }
      if (failedSessionsRef.current.has(cellSessionKey(activeSession))) {
        throw new Error(sessionFailureMessagesRef.current.get(cellSessionKey(activeSession)) ?? 'O OpenCode encerrou a execução com erro.');
      }
      const ownsVisibleConversation = !sendTarget && cellActiveSession === receivedSessionId;
      if (receivedSessionId && ownsVisibleConversation) cellSetSessionId(receivedSessionId);
      const reply = data.parts?.filter((part) => part.type === 'text').map((part) => part.text ?? '').join('\n') ?? '';
      const responseAttachments = restoreHistoricalAttachments(data.attachments);
      if (!reply.trim() && responseAttachments.length === 0) {
        noPublicResponse = true;
        throw new Error(sessionFailureMessagesRef.current.get(cellSessionKey(activeSession)) ?? 'O OpenCode encerrou a execução sem produzir uma resposta. Verifique o estado do provedor e do modelo.');
      }
      if (mobileTarget && requestModel) {
        const mobileOutcome = mobileOpenCodeOutcome({
          publicText: reply,
          hasAttachments: responseAttachments.length > 0,
          model: data.info?.model,
          openCodeRequestId: acceptedRequestId ?? null,
        }, requestModel);
        mobileModelMismatch = mobileOutcome.status === 'failed';
        reportMobileOutcome(mobileOutcome);
      }
      const originState = workspaceStateStore.get(requestWorkspaceContext).sessionStates[receivedSessionId]
        ?? workspaceStateStore.get(requestWorkspaceContext).sessionStates[activeSession]
        ?? emptyWorkspaceSessionState();
      const originMessages = reply.trim()
        ? finalizeAssistantMessage(originState.messages, data.info?.id, reply, new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }), acceptedRequestId, Date.now(), receivedSessionId)
        : [...originState.messages, { id: data.info?.id ?? crypto.randomUUID(), sessionId: receivedSessionId, role: 'assistant' as const, text: '', attachments: responseAttachments, time: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }), timestamp: Date.now(), requestId: acceptedRequestId, final: true }];
      workspaceStateStore.patchSession(requestWorkspaceContext, receivedSessionId, {
        messages: originMessages,
        sending: false,
        canCancel: false,
        executionStatus: mobileModelMismatch ? 'failed' : 'completed',
        executionError: mobileModelMismatch
          ? 'O OpenCode respondeu com um modelo diferente da seleção ativa; a resposta foi preservada, mas o envio móvel não será marcado como concluído.'
          : null,
        error: null,
      });
      if (!mobileTarget) workspaceStateStore.patchWorkspace(requestWorkspaceContext, { selectedSessionId: receivedSessionId });
      trackedOperationStatus = mobileModelMismatch ? 'failed' : 'completed';
      if (reply.trim() && ownsVisibleConversation) {
        const time = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
        cellSetMessages((current) => finalizeAssistantMessage(current, data.info?.id, reply, time, acceptedRequestId, Date.now(), receivedSessionId));
      } else if (responseAttachments.length > 0 && ownsVisibleConversation) {
        const time = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
         cellSetMessages((current) => [...current, { id: data.info?.id ?? crypto.randomUUID(), sessionId: receivedSessionId, role: 'assistant', text: '', attachments: responseAttachments, time, timestamp: Date.now(), requestId: acceptedRequestId, final: true }]);
      }
      if (cellActiveSession === receivedSessionId) {
        const progressKey = sessionActivityKey(cellPersonal ? 'personal' : 'project', receivedSessionId, cellDirectory);
        cellSetTaskProgressBySession((current) => {
          const progress = current[progressKey];
          return progress
            ? { ...current, [progressKey]: settleTaskProgress(progress, mobileModelMismatch ? 'failed' : 'succeeded', reply) }
            : current;
        });
      }
      if (onCompleted && (reply.trim() || responseAttachments.length > 0)) {
        await onCompleted({
          sessionId: receivedSessionId,
          userMessageId: data.info?.parentID,
          assistantMessageId: data.info?.id,
          text: reply,
          attachments: responseAttachments,
        });
      }
      if (cellActiveSession === receivedSessionId) {
        const refreshed = await refreshTaskConclusions(receivedSessionId, cellPersonal, cellDirectory).catch(() => ({ messages: [], activityHistory: [] }));
        reconcileTaskProgressFromHistory(receivedSessionId, cellPersonal, refreshed.messages, refreshed.activityHistory);
        considerAutomaticContinuation(receivedSessionId, cellPersonal, cellDirectory, refreshed.messages, refreshed.activityHistory);
        await refreshInstructionContext(receivedSessionId, cellPersonal, cellDirectory, instructionAgentEvidenceFromHistory(refreshed.messages, receivedSessionId));
      }
      if (cellActiveSession === receivedSessionId) failedSessionsRef.current.delete(cellSessionKey(receivedSessionId));
      if (cellActiveSession === receivedSessionId) interruptedSessionsRef.current.delete(cellSessionKey(receivedSessionId));
      if (!sendTarget && cellActiveSession === receivedSessionId) cellSetExecutionError(mobileModelMismatch
        ? 'O OpenCode respondeu com um modelo diferente da seleção ativa; a resposta foi preservada, mas o envio móvel não será marcado como concluído.'
        : null);
      if (!sendTarget && cellActiveSession === receivedSessionId) cellSetExecutionStatus(mobileModelMismatch ? 'failed' : 'completed');
      if (cellPersonal) await refreshPersonalSessions();
      else if (cellDirectory) await refreshSessions(cellDirectory);
      return true;
      } catch (reason) {
      let requestWasAccepted = submissionAcknowledged;
      let abortConfirmed = false;
      let confirmedSuccessfulResponse = false;
      let recoveredHistoryResponse: ChatMessage | null = null;
      if (cellActiveSession === activeSession) {
        const reasonText = friendlyError(reason);
        const acceptedPrefix = 'OPENCODE_PROMPT_ACCEPTED:';
        const promptWasAccepted = reasonText.startsWith(acceptedPrefix);
        if (promptWasAccepted) acknowledgeSubmission();
        requestWasAccepted = promptWasAccepted || submissionAcknowledged;
        if (activeSession) pendingChatSubmissionRef.current.delete(workspaceSessionKey(requestWorkspaceContext, activeSession));
        if (!requestWasAccepted && optimisticUserMessageId) {
          cellSetMessages((current) => current.filter((message) => message.id !== optimisticUserMessageId));
        }
        const errorText = promptWasAccepted ? reasonText.slice(acceptedPrefix.length) : reasonText;
        if (activeSession) {
          const refreshed = await refreshTaskConclusions(activeSession, cellPersonal, cellDirectory).catch(() => ({ messages: [], activityHistory: [] }));
          reconcileTaskProgressFromHistory(activeSession, cellPersonal, refreshed.messages, refreshed.activityHistory);
          considerAutomaticContinuation(activeSession, cellPersonal, cellDirectory, refreshed.messages, refreshed.activityHistory);
          await refreshInstructionContext(activeSession, cellPersonal, cellDirectory, instructionAgentEvidenceFromHistory(refreshed.messages, activeSession));
          const operation = taskCoordinator.getOperation(requestWorkspaceContext, operationId);
          if (operation?.requestId) {
            confirmedHistoryOutcome = reconcileCoordinatedOperationFromHistory(
              requestWorkspaceContext,
              activeSession,
              operation.requestId,
              refreshed.messages,
            );
            if (mobileTarget && requestModel && confirmedHistoryOutcome === 'succeeded') {
              confirmedHistoryMobileOutcome = mobileOpenCodeOutcomeFromHistory(
                refreshed.messages,
                operation.requestId,
                requestModel,
              );
            }
            if (operation.sessionId === activeSession
              && operation.requestId
              && taskProgressOutcomeFromHistory(refreshed.messages, activeSession, operation.requestId) === 'succeeded') {
              recoveredHistoryResponse = assistantResponseFromHistory(refreshed.messages, activeSession, operation.requestId);
              if (recoveredHistoryResponse) {
                const recoveredResponse = recoveredHistoryResponse;
                const currentState = workspaceStateStore.get(requestWorkspaceContext).sessionStates[activeSession] ?? emptyWorkspaceSessionState();
                const reconciledMessages = reconcileConversationHistory(currentState.messages, [recoveredResponse]);
                workspaceStateStore.patchSession(requestWorkspaceContext, activeSession, { messages: reconciledMessages });
                const visibleContext = workspaceContextForDirectory(projectRef.current, activeInstanceRef.current);
                if (activeSessionRef.current === activeSession && activeInstanceRef.current === operation.instance
                  && workspaceContextKey(visibleContext) === workspaceContextKey(requestWorkspaceContext)) {
                  setMessages((currentMessages) => activeSessionRef.current === activeSession
                    && activeInstanceRef.current === operation.instance
                    && workspaceContextKey(workspaceContextForDirectory(projectRef.current, activeInstanceRef.current)) === workspaceContextKey(requestWorkspaceContext)
                    ? reconcileConversationHistory(currentMessages, [recoveredResponse])
                    : currentMessages);
                }
                if (onCompleted) {
                  await onCompleted({ sessionId: activeSession, userMessageId: operation.requestId, assistantMessageId: recoveredResponse.id, text: recoveredResponse.text, attachments: recoveredResponse.attachments ?? [] });
                }
              }
            }
          }
        }
        if (activeSession && requestWasAccepted) {
          const statusSessionId = activeSession;
          backendSessionStillActive = await (cellPersonal
            ? openCode.personalSessionIsActive(statusSessionId)
            : openCode.sessionIsActive(cellDirectory, statusSessionId)).catch(() => null);
          if (cellPersonal) cellSetPersonalSessions((current) => updateSessionActiveFromQuery(current, statusSessionId, backendSessionStillActive));
          else cellSetSessions((current) => updateSessionActiveFromQuery(current, statusSessionId, backendSessionStillActive));
          if (!cellPersonal && cellDirectory) void refreshSessions(cellDirectory);
          else if (cellPersonal) void refreshPersonalSessions();
        }
        const abortRequest = activeSession ? abortRequestsRef.current.get(cellSessionKey(activeSession)) : undefined;
        abortConfirmed = activeSession
          ? cancelledSessionsRef.current.has(cellSessionKey(activeSession)) || (abortRequest ? await abortRequest.catch(() => false) : false)
          : false;
        confirmedSuccessfulResponse = Boolean(recoveredHistoryResponse)
          && (!mobileTarget || confirmedHistoryMobileOutcome?.status === 'completed');
        if (activeSession && abortConfirmed) {
          cancelledSessionsRef.current.delete(cellSessionKey(activeSession));
          cancelRequestedSessionsRef.current.delete(cellSessionKey(activeSession));
          cellSetExecutionStatus('cancelled');
          cellSetError(null);
          cellSetExecutionError(null);
          cellSetMessages(preservePartialAssistantMessages);
          const progressKey = sessionActivityKey(cellPersonal ? 'personal' : 'project', activeSession, cellDirectory);
          cellSetTaskProgressBySession((current) => {
            const progress = current[progressKey];
            return progress ? { ...current, [progressKey]: settleTaskProgress(progress, 'cancelled') } : current;
          });
        } else if (confirmedHistoryOutcome === 'cancelled') {
          if (activeSession) {
            cancelledSessionsRef.current.delete(activeSession);
            cancelRequestedSessionsRef.current.delete(activeSession);
          }
          setExecutionStatus('cancelled');
          setExecutionError(null);
          setError(null);
          setCanAbortSession(false);
          setMessages(preservePartialAssistantMessages);
        } else if (confirmedSuccessfulResponse) {
          if (activeSession) {
            failedSessionsRef.current.delete(cellSessionKey(activeSession));
            interruptedSessionsRef.current.delete(cellSessionKey(activeSession));
            sessionFailureMessagesRef.current.delete(cellSessionKey(activeSession));
          }
          cellSetExecutionStatus('completed');
          cellSetExecutionError(null);
          cellSetError(null);
          cellSetCanAbortSession(false);
          cellSetSending(false);
        } else if (confirmedHistoryMobileOutcome?.status === 'failed') {
          const mismatch = confirmedHistoryMobileOutcome.errorCode === 'modelMismatch';
          cellSetExecutionStatus('failed');
          cellSetExecutionError(mismatch
            ? 'O OpenCode respondeu com um modelo diferente da seleção ativa; a resposta foi preservada, mas o envio móvel não será marcado como concluído.'
            : errorText);
          cellSetError(null);
          cellSetCanAbortSession(false);
        } else if (noPublicResponse || confirmedHistoryMobileOutcome?.status === 'noResponse') {
          cellSetExecutionStatus('failed');
          cellSetExecutionError(errorText);
          cellSetError(errorText);
          cellSetCanAbortSession(false);
          if (taskProgressKeyForAttempt) {
            cellSetTaskProgressBySession((current) => {
              const progress = current[taskProgressKeyForAttempt];
              return progress ? { ...current, [taskProgressKeyForAttempt]: settleTaskProgress(progress, 'failed') } : current;
            });
          }
        } else if (errorText.includes('Esta sessão ainda está executando no OpenCode.')) {
          backendSessionStillActive = true;
          cellSetExecutionStatus('running');
          cellSetExecutionError(errorText);
          cellSetCanAbortSession(true);
          if (taskProgressKeyForAttempt) {
            cellSetTaskProgressBySession((current) => {
              const next = { ...current };
              if (previousTaskProgress) next[taskProgressKeyForAttempt] = previousTaskProgress;
              else delete next[taskProgressKeyForAttempt];
              return next;
            });
          }
        } else if (backendSessionStillActive === true) {
          cellSetExecutionStatus('running');
          cellSetExecutionError(`${errorText} A execução ainda aparece ativa no OpenCode; o envio está bloqueado até ela terminar ou ser interrompida.`);
          cellSetCanAbortSession(true);
        } else if (requestWasAccepted && backendSessionStillActive === null) {
          cellSetExecutionStatus('reconnecting');
          cellSetExecutionError(`${errorText} O prompt foi aceito, mas não foi possível confirmar o estado atual da sessão. Nenhum novo envio será feito automaticamente.`);
          cellSetCanAbortSession(false);
        } else if (activeSession && requestWasAccepted && !confirmedHistoryOutcome && !interruptedSessionsRef.current.has(cellSessionKey(activeSession))) {
          cellSetExecutionStatus('reconnecting');
          cellSetExecutionError(`${errorText} A sessão está inativa, mas o histórico não confirmou o resultado terminal. A operação permanece não confirmada e nenhum prompt será reenviado.`);
          cellSetCanAbortSession(false);
        } else {
          const interrupted = Boolean(activeSession && interruptedSessionsRef.current.has(cellSessionKey(activeSession)));
          const reportedFailure = Boolean(activeSession && failedSessionsRef.current.has(cellSessionKey(activeSession)));
          if (activeSession) failedSessionsRef.current.add(cellSessionKey(activeSession));
          cellSetExecutionStatus(interrupted ? 'interrupted' : 'failed');
          cellSetExecutionError(errorText);
          cellSetError(null);
          cellSetMessages(preservePartialAssistantMessages);
          if (activeSession) {
            const progressKey = sessionActivityKey(cellPersonal ? 'personal' : 'project', activeSession, cellDirectory);
            cellSetTaskProgressBySession((current) => {
              const progress = current[progressKey];
              const outcome = interrupted ? 'interrupted' : reportedFailure ? 'failed' : 'inactive';
              return progress ? { ...current, [progressKey]: settleTaskProgress(progress, outcome) } : current;
            });
          }
        }
      }
      if (activeSession) {
        const originState = workspaceStateStore.get(requestWorkspaceContext).sessionStates[activeSession] ?? emptyWorkspaceSessionState();
        const cancelled = abortConfirmed || cancelledSessionsRef.current.has(cellSessionKey(activeSession));
        const interrupted = interruptedSessionsRef.current.has(cellSessionKey(activeSession));
        const confirmedHistoryFailure = confirmedHistoryMobileOutcome?.status === 'failed'
          || confirmedHistoryMobileOutcome?.status === 'noResponse';
        const originStatus: SessionExecutionStatus = cancelled || confirmedHistoryOutcome === 'cancelled' ? 'cancelled'
          : backendSessionStillActive === true ? 'running'
            : backendSessionStillActive === null && requestWasAccepted ? 'reconnecting'
              : confirmedSuccessfulResponse ? 'completed'
                : noPublicResponse || confirmedHistoryFailure ? 'failed'
                  : confirmedHistoryOutcome === 'succeeded' ? 'completed'
                  : confirmedHistoryOutcome === 'failed' ? 'failed'
                    : confirmedHistoryOutcome === 'interrupted' || interrupted ? 'interrupted'
                      : requestWasAccepted ? 'reconnecting' : 'failed';
        const failureMessage = friendlyError(reason).replace(/^OPENCODE_PROMPT_ACCEPTED:/, '');
        const originMessages = !requestWasAccepted && optimisticUserMessageId
          ? originState.messages.filter((message) => message.id !== optimisticUserMessageId)
          : cancelled ? preservePartialAssistantMessages(originState.messages) : originState.messages;
        workspaceStateStore.patchSession(requestWorkspaceContext, activeSession, {
          messages: originMessages,
          sending: false,
          canCancel: backendSessionStillActive === true || (requestWasAccepted && backendSessionStillActive === null),
          cancelRequested: false,
          executionStatus: originStatus,
          executionError: cancelled || confirmedSuccessfulResponse ? null : failureMessage,
          error: originStatus === 'failed' || originStatus === 'interrupted' ? failureMessage : null,
        });
        trackedOperationStatus = originStatus === 'running' ? 'running'
          : originStatus === 'cancelled' ? 'cancelled'
            : originStatus === 'completed' ? 'completed'
              : originStatus === 'failed' ? 'failed'
                : originStatus === 'interrupted' ? 'interrupted' : 'unconfirmed';
      }
      if (mobileTarget && !mobileOutcomeReported) {
        const openCodeRequestId = taskCoordinator.getOperation(requestWorkspaceContext, operationId)?.requestId ?? null;
        reportMobileOutcome(mobileOutcomeAfterSendError({
          noPublicResponse,
          historyOutcome: confirmedHistoryOutcome === 'cancelled' ? 'interrupted' : confirmedHistoryOutcome,
          historyResponse: confirmedHistoryMobileOutcome,
          requestAccepted: requestWasAccepted,
          backendSessionStillActive,
          errorCode: mobileRequestErrorCode(reason),
          openCodeRequestId,
        }));
      }
      return requestWasAccepted || abortConfirmed;
    }
    finally {
      if (trackedOperation) taskCoordinator.markStatus(requestWorkspaceContext, operationId, trackedOperationStatus,
        trackedOperationStatus === 'failed' || trackedOperationStatus === 'interrupted' ? executionError : null,
        trackedAssistantMessageId);
      if (activeSession) workspaceStateStore.patchSession(requestWorkspaceContext, activeSession, { sending: false, cancelRequested: false });
      releaseSend();
      if (activeSession) {
        inFlightSessionsRef.current.delete(cellSessionKey(activeSession));
        cancelRequestedSessionsRef.current.delete(cellSessionKey(activeSession));
        cancelledSessionsRef.current.delete(cellSessionKey(activeSession));
        interruptedSessionsRef.current.delete(cellSessionKey(activeSession));
      }
      if (activeSession) pendingChatSubmissionRef.current.delete(workspaceSessionKey(requestWorkspaceContext, activeSession));
      cellSetCanAbortSession(backendSessionStillActive === true);
      cellSetSending(false);
    }
  }

  async function cancelCurrentSession(target?: SendCellTarget) {
    const cancelPersonal = target ? target.personal : personalMode;
    const cancelDirectory = target ? target.directory : project;
    const cancelSessionId = target ? target.sessionId : sessionId;
    if (!target && questionFormPreviewRequested) {
      setCanAbortSession(false);
      setSending(false);
      setExecutionStatus('cancelled');
      return;
    }
    const storedCanCancel = target && cancelSessionId
      ? workspaceStateStore.get(target.context).sessionStates[cancelSessionId]?.canCancel === true
      : canAbortSession;
    if ((!cancelPersonal && !cancelDirectory) || !cancelSessionId || !storedCanCancel) return;
    const cancellationWorkspace: WorkspaceContext = target ? { ...target.context } : { ...workspaceContext };
    const cancellationSessionId = cancelSessionId;
    const cancelSessionKey = workspaceSessionKey(cancellationWorkspace, cancellationSessionId);
    const cancelSetExecutionStatus = (value: SessionExecutionStatus) => {
      if (target) workspaceStateStore.patchSession(cancellationWorkspace, cancellationSessionId, { executionStatus: value });
      else setExecutionStatus(value);
    };
    const cancelSetExecutionError = (value: string | null) => {
      if (target) workspaceStateStore.patchSession(cancellationWorkspace, cancellationSessionId, { executionError: value });
      else setExecutionError(value);
    };
    const cancelSetError = (value: string | null) => {
      if (target) workspaceStateStore.patchSession(cancellationWorkspace, cancellationSessionId, { error: value });
      else setError(value);
    };
    const cancelSetSending = (value: boolean) => {
      if (target) workspaceStateStore.patchSession(cancellationWorkspace, cancellationSessionId, { sending: value });
      else setSending(value);
    };
    const cancelSetCanAbortSession = (value: boolean) => {
      if (target) workspaceStateStore.patchSession(cancellationWorkspace, cancellationSessionId, { canCancel: value });
      else setCanAbortSession(value);
    };
    const cancelSetMessages = (update: ChatMessage[] | ((current: ChatMessage[]) => ChatMessage[])) => {
      if (!target) { cancelSetMessages(update); return; }
      const current = workspaceStateStore.get(cancellationWorkspace).sessionStates[cancellationSessionId]?.messages ?? [];
      workspaceStateStore.patchSession(cancellationWorkspace, cancellationSessionId, { messages: typeof update === 'function' ? update(current) : update });
    };
    const coordinatedCancellation = taskCoordinator.getOperationForSession(cancellationWorkspace, cancellationSessionId);
    if (coordinatedCancellation && !taskCoordinator.requestCancel(cancellationWorkspace, coordinatedCancellation.operationId)) {
      throw new Error('Esta operação já terminou ou seu estado de cancelamento não pôde ser confirmado.');
    }
    if (!cancelPersonal) {
      const visualExecution = [...visualExecutionAliasesRef.current.values()].find((alias) => alias.conversationSessionId === cancelSessionId
        && alias.sourceDirectory === cancelDirectory);
      if (visualExecution) {
        cancelSetExecutionStatus('cancelling');
        cancelSetExecutionError(null);
        workspaceStateStore.patchSession(cancellationWorkspace, cancellationSessionId, { cancelRequested: true, executionStatus: 'cancelling', executionError: null });
        try {
          const cancelled = await openCode.visualPreviewAbortExecution(visualExecution.sourceDirectory, visualExecution.previewId);
          if (cancelled) {
            if (coordinatedCancellation) taskCoordinator.markStatus(cancellationWorkspace, coordinatedCancellation.operationId, 'cancelled');
            cancelSetCanAbortSession(false);
            cancelSetExecutionStatus('cancelled');
            cancelSetSending(false);
            cancelSetMessages((current) => preservePartialAssistantMessages(current.map((message) => message.role === 'user' && message.requestId === visualExecution.requestId
              ? { ...message, deliveryState: 'failed' }
              : message)));
            const stored = workspaceStateStore.get(cancellationWorkspace).sessionStates[cancellationSessionId] ?? emptyWorkspaceSessionState();
            workspaceStateStore.patchSession(cancellationWorkspace, cancellationSessionId, {
              cancelRequested: false, canCancel: false, sending: false, executionStatus: 'cancelled',
              messages: preservePartialAssistantMessages(stored.messages.map((message) => message.role === 'user' && message.requestId === visualExecution.requestId ? { ...message, deliveryState: 'failed' } : message)),
            });
          } else {
            if (coordinatedCancellation) taskCoordinator.markStatus(cancellationWorkspace, coordinatedCancellation.operationId, 'running');
            cancelSetExecutionError('O OpenCode não confirmou a interrupção do pedido visual; a sessão não foi reenviada.');
          }
        } catch (reason) {
          if (coordinatedCancellation) taskCoordinator.markStatus(cancellationWorkspace, coordinatedCancellation.operationId, 'unconfirmed', friendlyError(reason));
          cancelSetExecutionStatus('running');
          cancelSetExecutionError(friendlyError(reason));
          throw reason;
        }
        return;
      }
    }
    cancelRequestedSessionsRef.current.add(cancelSessionKey);
    cancelSetExecutionStatus('cancelling');
    cancelSetError(null);
    workspaceStateStore.patchSession(cancellationWorkspace, cancellationSessionId, { cancelRequested: true, executionStatus: 'cancelling', executionError: null });
    const abortRequest = coordinatedCancellation?.kind === 'chat'
      ? openCode.cancelTaskOperation(coordinatedCancellation.operationId, coordinatedCancellation.instanceId, coordinatedCancellation.requestId)
      : cancelPersonal ? openCode.personalAbortSession(cancelSessionId) : openCode.abortSession(cancelDirectory, cancelSessionId);
    abortRequestsRef.current.set(cancelSessionKey, abortRequest);
    try {
      const cancelled = await abortRequest;
      if (cancelled) {
        if (coordinatedCancellation) taskCoordinator.markStatus(cancellationWorkspace, coordinatedCancellation.operationId, 'cancelled');
        cancelledSessionsRef.current.add(cancelSessionKey);
        failedSessionsRef.current.delete(cancelSessionKey);
        interruptedSessionsRef.current.delete(cancelSessionKey);
        cancelSetExecutionError(null);
        cancelSetExecutionStatus('cancelled');
        cancelSetMessages(preservePartialAssistantMessages);
        const stored = workspaceStateStore.get(cancellationWorkspace).sessionStates[cancellationSessionId] ?? emptyWorkspaceSessionState();
        workspaceStateStore.patchSession(cancellationWorkspace, cancellationSessionId, {
          cancelRequested: false, sending: false, canCancel: false, executionStatus: 'cancelled', executionError: null,
          messages: preservePartialAssistantMessages(stored.messages),
        });
      } else if (!cancelledSessionsRef.current.has(cancelSessionKey)) {
        if (coordinatedCancellation) taskCoordinator.markStatus(cancellationWorkspace, coordinatedCancellation.operationId, 'unconfirmed', 'O OpenCode não confirmou o cancelamento.');
        cancelRequestedSessionsRef.current.delete(cancelSessionKey);
        cancelSetExecutionStatus('running');
        cancelSetExecutionError('O OpenCode não confirmou o cancelamento; a execução pode já ter terminado.');
        workspaceStateStore.patchSession(cancellationWorkspace, cancellationSessionId, { cancelRequested: false, canCancel: true, executionStatus: 'running', executionError: 'O OpenCode não confirmou o cancelamento; a execução pode já ter terminado.' });
      }
    } catch (reason) {
      if (coordinatedCancellation) taskCoordinator.markStatus(cancellationWorkspace, coordinatedCancellation.operationId, 'unconfirmed', friendlyError(reason));
      cancelRequestedSessionsRef.current.delete(cancelSessionKey);
      cancelSetExecutionStatus('failed');
      cancelSetExecutionError(friendlyError(reason));
      cancelSetError(null);
      workspaceStateStore.patchSession(cancellationWorkspace, cancellationSessionId, { cancelRequested: false, canCancel: false, executionStatus: 'failed', executionError: friendlyError(reason) });
    } finally {
      if (abortRequestsRef.current.get(cancelSessionKey) === abortRequest) abortRequestsRef.current.delete(cancelSessionKey);
    }
  }

  async function prepareContinuation(): Promise<boolean> {
    const progressKey = sessionId ? sessionActivityKey(personalMode ? 'personal' : 'project', sessionId, project) : '';
    const progress = progressKey ? taskProgressBySession[progressKey] : undefined;
    const incompleteSuccessfulTurn = progress?.terminalOutcome === 'succeeded' && taskNeedsContinuation(progress.steps);
    if (!sessionId || sending || (!incompleteSuccessfulTurn
      && executionStatus !== 'failed' && executionStatus !== 'interrupted' && executionStatus !== 'cancelled')) return false;
    try {
      const active = personalMode
        ? await openCode.personalSessionIsActive(sessionId)
        : project ? await openCode.sessionIsActive(project, sessionId) : false;
      if (active) {
        setExecutionStatus('running');
        setCanAbortSession(true);
        setExecutionError('O OpenCode confirma que esta sessão ainda está ativa. A continuação não foi preparada para evitar sobreposição.');
        return false;
      }
      setCanAbortSession(false);
      setExecutionError(null);
      return true;
    } catch (reason) {
      setExecutionError(`Não foi possível verificar se a sessão terminou; a continuação foi bloqueada. ${friendlyError(reason)}`);
      return false;
    }
  }

  async function saveManualTaskCompletion(conclusion: TaskConclusion, stepIndex: number, observation: string, evidenceUrl: string): Promise<void> {
    if (!conclusion.taskProgress?.terminalOutcome || !isProgrammingConclusion(conclusion)) throw new Error('A conclusão manual está disponível somente para etapas de tarefas de programação com execução encerrada.');
    const step = conclusion.taskProgress.steps[stepIndex];
    if (!step || step.status === 'completed') throw new Error('A etapa selecionada não pode receber uma conclusão manual.');
    const record = personalMode
      ? await openCode.personalSaveManualTaskCompletion(conclusion.sessionId, conclusion.requestId, stepIndex, step.content, observation, evidenceUrl)
      : await openCode.saveManualTaskCompletion(project, conclusion.sessionId, conclusion.requestId, stepIndex, step.content, observation, evidenceUrl);
    const key = sessionActivityKey(personalMode ? 'personal' : 'project', conclusion.sessionId, project);
    setConclusionsBySession((current) => ({
      ...current,
      [key]: (current[key] ?? []).map((item) => {
        if (item.id !== conclusion.id) return item;
        const manualCompletions = [...(item.manualCompletions ?? []).filter((existing) => existing.stepIndex !== stepIndex), record].sort((left, right) => left.stepIndex - right.stepIndex);
        return {
          ...item,
          manualCompletions,
          status: taskConclusionStatus(item.outcome, item.taskProgress, manualCompletions, item.operations.some((operation) => operation.status === 'completed')),
        };
      }),
    }));
  }

  async function removeManualTaskCompletion(conclusion: TaskConclusion, record: ManualTaskCompletion): Promise<void> {
    if (!conclusion.taskProgress?.terminalOutcome || !isProgrammingConclusion(conclusion)) throw new Error('Não é possível alterar manualmente uma requisição sem encerramento confirmado.');
    const removed = personalMode
      ? await openCode.personalRemoveManualTaskCompletion(conclusion.sessionId, conclusion.requestId, record.stepIndex, record.stepContent)
      : await openCode.removeManualTaskCompletion(project, conclusion.sessionId, conclusion.requestId, record.stepIndex, record.stepContent);
    if (!removed) throw new Error('A conclusão manual já não existe no armazenamento local.');
    const key = sessionActivityKey(personalMode ? 'personal' : 'project', conclusion.sessionId, project);
    setConclusionsBySession((current) => ({
      ...current,
      [key]: (current[key] ?? []).map((item) => {
        if (item.id !== conclusion.id) return item;
        const manualCompletions = (item.manualCompletions ?? []).filter((existing) => existing.stepIndex !== record.stepIndex);
        return {
          ...item,
          manualCompletions,
          status: taskConclusionStatus(item.outcome, item.taskProgress, manualCompletions, item.operations.some((operation) => operation.status === 'completed')),
        };
      }),
    }));
  }

  async function dismissActivityRecord(recordKind: 'activity' | 'conclusion', recordId: string): Promise<void> {
    if (!sessionId || !recordId) throw new Error('Selecione uma sessão válida antes de remover o registro.');
    const targetSessionId = sessionId;
    const targetPersonal = personalMode;
    const targetProject = project;
    const key = sessionActivityKey(targetPersonal ? 'personal' : 'project', targetSessionId, project);
    const record = targetPersonal
      ? await openCode.personalDismissActivityRecord(targetSessionId, recordKind, recordId)
      : await openCode.dismissActivityRecord(targetProject, targetSessionId, recordKind, recordId);
    setActivityDismissalsBySession((current) => {
      const previous = current[key] ?? [];
      if (previous.some((item) => item.recordKind === record.recordKind && item.recordId === record.recordId)) return current;
      return { ...current, [key]: [...previous, record] };
    });
  }

  async function respondToPermission(permissionId: string, response: 'once' | 'reject') {
    if (personalMode || !project || !sessionId) return;
    setPermissionBusyId(permissionId);
    try { await openCode.respondToPermission(project, sessionId, permissionId, response); }
    finally { setPermissionBusyId(null); }
  }

  function selectConversationModel(model: ModelSelection | null) {
    if (personalMode) {
      if (!sessionId) { setPersonalDefaultModel(model); return; }
      setPersonalSelectedModels((current) => {
        if (model) return { ...current, [sessionId]: model };
        const { [sessionId]: _removed, ...remaining } = current;
        return remaining;
      });
      return;
    }
    if (!sessionId) {
      setDefaultModel(model);
      workspaceStateStore.patchWorkspace(workspaceContext, { defaultModel: model });
      setWorkspaceDefaultModels((current) => ({ ...current, [workspaceKey]: model }));
      return;
    }
    workspaceStateStore.patchSession(workspaceContext, sessionId, { selectedModel: model });
    setSelectedModels((current) => {
      const key = workspaceSessionKey(workspaceContext, sessionId);
      if (model) return { ...current, [key]: model };
      const { [key]: _removed, ...remaining } = current;
      return remaining;
    });
  }

  function focusWorkOperation(operationId: string): void {
    const operation = taskCoordinator.getActiveOperations().find((item) => item.operationId === operationId);
    if (!operation) return;
    const blocked = projectSwitchBlockReason();
    const sameVisibleSession = operation.sessionId === sessionId
      && workspaceContextKey({ instance: operation.instance, projectId: operation.projectId, worktreeId: operation.worktreeId, directory: operation.directory }) === workspaceKey;
    if (blocked && !sameVisibleSession) {
      setProjectRegistryError(blocked);
      return;
    }
    setPendingOperationNavigationId(operationId);
    if (operation.instance === 'personal') {
      if (!personalMode) enterPersonalMode();
      return;
    }
    if (projectRegistrySnapshot?.selectedProjectId !== operation.projectId
      || projectRegistrySnapshot.selectedWorktreeId !== operation.worktreeId) {
      if (operation.projectId) void selectProjectTab(operation.projectId, operation.worktreeId ?? undefined);
    }
  }

  const projectLabel = useMemo(() => project ? project.split(/[\\/]/).filter(Boolean).at(-1) ?? project : 'Nenhum projeto', [project]);
  const activeWorkOperations = isActivityVisualPreview ? activityPreviewOperations : taskCoordinator.getActiveOperations();
  const selectedWorkOperationId = isActivityVisualPreview
    ? activityPreviewSelectedOperationId
    : activeWorkOperations.find((operation) => operation.sessionId === sessionId
    && workspaceContextKey({ instance: operation.instance, projectId: operation.projectId, worktreeId: operation.worktreeId, directory: operation.directory }) === workspaceKey)?.operationId ?? null;
  const latestVisibleSessionOperation = sessionId
    ? taskCoordinator.getLatestOperationForSession(workspaceContext, sessionId)
    : null;
  const visibleExecutionStatus = latestVisibleSessionOperation
    ? latestVisibleSessionOperation.status === 'running'
      && ['waiting_model', 'running_tool', 'testing', 'awaiting_authorization', 'awaiting_input', 'processing'].includes(executionStatus)
      ? executionStatus
      : executionStatusForOperation(latestVisibleSessionOperation)
    : executionStatus;
  const visibleExecutionError = latestVisibleSessionOperation
    && ['failed', 'interrupted', 'unconfirmed'].includes(latestVisibleSessionOperation.status)
    ? latestVisibleSessionOperation.error
    : ['completed', 'cancelled'].includes(latestVisibleSessionOperation?.status ?? '')
      ? null
      : executionError;
  const projectWindowContext: ProjectWindowContext = {
    visibleProjectId: personalMode ? null : projectRegistrySnapshot?.selectedProjectId ?? null,
    visibleWorktreeId: personalMode ? null : projectRegistrySnapshot?.selectedWorktreeId ?? null,
    openProjectTabs: projectRegistrySnapshot?.openProjectTabs ?? [],
  };
  const projectOperationStatuses = useMemo(
    () => taskCoordinator.projectStatuses(projectRegistrySnapshot?.projects.map((item) => item.id) ?? []),
    [projectRegistrySnapshot, workspaceRevision],
  );
  const activeProjectExecutionContext: ProjectExecutionContext | null = !personalMode && projectWindowContext.visibleProjectId
    ? {
        projectId: projectWindowContext.visibleProjectId,
        worktreeId: projectRegistrySnapshot?.projects.find((item) => item.id === projectWindowContext.visibleProjectId)?.selectedWorktreeId ?? null,
        sessionId,
        operationId: taskCoordinator.getActiveFor(workspaceContext)?.operationId ?? null,
      }
    : null;
  const activeConnection = personalMode ? personalConnection : connection;
  const activeVersion = personalMode ? personalVersion : version;
  const activeEndpoint = personalMode ? personalEndpoint : serverEndpoint;
  const visibleSessions = personalMode ? personalSessions : sessions;
  const activeActivityKey = sessionActivityKey(personalMode ? 'personal' : 'project', sessionId ?? '', project);
  const currentLiveActivity = (activitiesBySession[activeActivityKey] ?? [])
    .filter((activity) => activity.sessionId === sessionId && ['waiting', 'running', 'awaiting_authorization'].includes(activity.status))
    .sort((left, right) => (right.updatedAt ?? right.timestamp) - (left.updatedAt ?? left.timestamp))[0] ?? null;
  const pendingQuestionForms = (activitiesBySession[activeActivityKey] ?? [])
    .filter((activity) => activity.sessionId === sessionId && activity.form?.state !== 'answered' && activity.form?.state !== 'cancelled')
    .flatMap((activity) => activity.form ? [activity.form] : []);
  const activeTaskLabel = [...messages].reverse().find((message) => message.role === 'user')?.text.replace(/\s+/g, ' ').trim().slice(0, 220) ?? null;
  const visualPreviewCanApply = Boolean(visualPreview && !visualPreview.applied && visualPreview.screenshotKind === 'real' && !visualPreview.screenshotError && !visualPreview.changesError && (visualPreview.changesStatus === undefined || visualPreview.changesStatus === 'captured') && visualPreview.screenshotDataUrl.startsWith('data:image/png;base64,') && visualPreview.changes.length > 0);
  const activeTaskProgress = taskProgressBySession[activeActivityKey] ?? { steps: [], since: 0, updatedAt: null };
  const canPrepareContinuation = Boolean(sessionId && !sending && activeConnection === 'connected'
    && (visibleExecutionStatus === 'failed' || visibleExecutionStatus === 'interrupted'
      || (visibleExecutionStatus === 'cancelled' && activeTaskProgress.steps.length > 0 && taskNeedsContinuation(activeTaskProgress.steps))
      || (activeTaskProgress.terminalOutcome === 'succeeded' && taskNeedsContinuation(activeTaskProgress.steps))));
  const mirrorGeneratorChoices = useMemo(() => personalImageGenerators.map((generator) => ({
    providerId: generator.providerID,
    modelId: generator.modelID,
    providerName: generator.providerName,
    modelName: generator.modelName,
  })), [personalImageGenerators]);
  const activeWorktreeLabel = useMemo(() => workspaceWorktreeDisplayName(
    projectRegistrySnapshot,
    workspaceContext.projectId,
    workspaceContext.worktreeId,
    selectedWorktreeDirectory ?? project,
  ), [projectRegistrySnapshot, project, selectedWorktreeDirectory, workspaceContext.projectId, workspaceContext.worktreeId]);
  const activeMobileProject = workspaceContext.projectId
    ? projectRegistrySnapshot?.projects.find((item) => item.id === workspaceContext.projectId)
    : undefined;
  const activeMobileWorktree = activeMobileProject?.worktrees.find((item) => item.id === workspaceContext.worktreeId);
  const activeMobileSession = visibleSessions.find((item) => item.id === sessionId);
  const activeMobileProviders = personalMode ? personalProviders : providers;
  const activeMobileConnectedProviders = personalMode ? personalConnectedProviders : connectedProviders;
  const activeMobileProvider = selectedModel
    ? activeMobileProviders.find((item) => item.id === selectedModel.providerID)
    : undefined;
  const activeMobileModel = selectedModel ? activeMobileProvider?.models?.[selectedModel.modelID] : undefined;
  const activeMobileVariantReady = Boolean(!selectedModel?.variant
    || Object.prototype.hasOwnProperty.call(activeMobileModel?.variants ?? {}, selectedModel.variant));
  const activeMobileModelReady = Boolean(selectedModel
    && activeMobileModel
    && activeMobileModel.capabilities?.input?.text === true
    && activeMobileVariantReady
    && activeMobileConnectedProviders.includes(selectedModel.providerID));
  const activeMobileTargetReady = Boolean(sessionId
    && activeMobileSession
    && (personalMode || (workspaceContext.projectId && workspaceContext.worktreeId && activeMobileWorktree && project)));
  const activeMobileOperationBusy = sending
    || Boolean(taskCoordinator.getActiveOperation())
    || visualPreviewBusy
    || projectFinishStageIsRunning();
  const mobileBlockedReason = activeConnection !== 'connected'
    ? 'Conecte o OpenCode no Desktop antes de enviar pelo celular.'
    : !activeMobileTargetReady
      ? 'Selecione uma sessão ativa (e projeto/worktree no modo Projeto) na Normandy Desktop.'
      : !selectedModel
        ? 'Selecione explicitamente um modelo da conversa na Normandy Desktop.'
        : !activeMobileModelReady
          ? 'O provedor/modelo da conversa não está conectado e configurado.'
          : activeMobileOperationBusy
            ? 'Aguarde a operação ativa terminar antes de enviar outra mensagem.'
            : null;
  const activeMobileContext = useMemo<MobileBridgeContextInput>(() => ({
    instance: personalMode ? 'personal' : 'project',
    projectId: personalMode ? null : workspaceContext.projectId,
    worktreeId: personalMode ? null : workspaceContext.worktreeId,
    sessionId,
    directory: personalMode ? '' : project,
    projectLabel: personalMode ? 'Conversa livre' : activeMobileProject?.name ?? projectLabel,
    worktreeLabel: personalMode ? null : activeMobileWorktree?.directory.split(/[\\/]/).filter(Boolean).at(-1) ?? (activeWorktreeLabel || 'principal'),
    sessionTitle: activeMobileSession?.title ?? null,
    modelProviderId: selectedModel?.providerID ?? null,
    modelId: selectedModel?.modelID ?? null,
    modelVariant: selectedModel?.variant ?? null,
    modelLabel: selectedModel ? `${selectedModel.providerID}/${selectedModel.modelID}${selectedModel.variant ? ` · ${selectedModel.variant}` : ''}` : null,
    connected: activeConnection === 'connected',
    sending: activeMobileOperationBusy,
    targetReady: activeMobileTargetReady,
    providerReady: activeMobileModelReady,
    blockedReason: mobileBlockedReason,
  }), [activeConnection, activeMobileModelReady, activeMobileProject?.name, activeMobileSession?.title,
    activeMobileTargetReady, activeMobileWorktree?.directory, activeWorktreeLabel, activeMobileOperationBusy, executionStatus,
    mobileBlockedReason, personalMode, project, projectLabel, selectedModel, sending, sessionId,
    visualPreviewBusy, workspaceContext, workspaceRevision]);
  mobileBridgeContextRef.current = activeMobileContext;
  mobileSendTargetRef.current = activeMobileContext.sessionId
    && activeMobileContext.modelProviderId
    && activeMobileContext.modelId
    && (activeMobileContext.instance === 'personal'
      || (activeMobileContext.projectId && activeMobileContext.worktreeId))
    ? {
        instance: activeMobileContext.instance,
        projectId: activeMobileContext.projectId,
        worktreeId: activeMobileContext.worktreeId,
        directory: activeMobileContext.directory,
        sessionId: activeMobileContext.sessionId,
        modelProviderId: activeMobileContext.modelProviderId,
        modelId: activeMobileContext.modelId,
        modelVariant: activeMobileContext.modelVariant,
      }
    : null;

  const mobileCatalogInputSignature = useMemo(() => {
    const registryWorktrees = projectRegistrySnapshot?.projects.flatMap((projectRecord) => {
      const availability = projectRegistrySnapshot.availability.find((item) => item.projectId === projectRecord.id);
      if (availability?.available === false) return [];
      return projectRecord.worktrees.map((worktree) => {
        const context = { instance: 'project' as const, projectId: projectRecord.id, worktreeId: worktree.id, directory: worktree.directory };
        const state = workspaceStateStore.get(context);
        return [projectRecord.id, worktree.id, worktree.directory, projectRecord.name,
          state.sessions.map(({ id, title }) => [id, title]), state.defaultModel,
          Object.entries(state.sessionStates).map(([id, session]) => [id, session.selectedModel])];
      });
    }) ?? [];
    const providerModelSignature = providers ? {
      connected: connectedProviders,
      models: providers.map((provider) => [provider.id, Object.entries(provider.models ?? {}).map(([id, model]) => [id, model.capabilities, Object.keys(model.variants ?? {})])]),
    } : null;
    return JSON.stringify({ registryWorktrees, slotRefreshHint: workspaceSlotsStore.get().slots, providerModelSignature });
  }, [projectRegistrySnapshot, workspaceRevision, workspaceSlotsRevision, providers, connectedProviders]);

  useEffect(() => {
    if (!isTauri() || !projectRegistrySnapshot) return;
    const revision = ++mobileCatalogPublishRevisionRef.current;
    void (async () => {
      const projectHealth = await openCode.health(true);
      if (!projectHealth.healthy) return;
      const registryWorktrees = projectRegistrySnapshot.projects.flatMap((projectRecord) => {
        const availability = projectRegistrySnapshot.availability.find((item) => item.projectId === projectRecord.id);
        if (availability?.available === false) return [];
        return projectRecord.worktrees.map((worktree) => ({ projectRecord, worktree }));
      });
      const worktrees = await Promise.all(registryWorktrees.map(async ({ projectRecord, worktree }) => {
        const context = { instance: 'project' as const, projectId: projectRecord.id, worktreeId: worktree.id, directory: worktree.directory };
        const workspace = workspaceStateStore.get(context);
        let sessions: OpenCodeSession[];
        try {
          sessions = await openCode.sessions(worktree.directory);
        } catch {
          return null;
        }
        let providers: ProviderCatalogSnapshot | null = null;
        let providerCatalogFailed = false;
        try {
          providers = await openCode.providerCatalog(worktree.directory);
        } catch {
          providerCatalogFailed = true;
        }
        return {
          projectId: projectRecord.id,
          worktreeId: worktree.id,
          directory: worktree.directory,
          projectLabel: projectRecord.name,
          worktreeLabel: worktree.directory.split(/[\\/]/).filter(Boolean).at(-1) ?? 'principal',
          sessions,
          modelBySession: Object.fromEntries(Object.entries(workspace.sessionStates).map(([sessionId, state]) => [sessionId, state.selectedModel ?? undefined])),
          defaultModel: workspace.defaultModel,
          providers,
          providerCatalogFailed,
        };
      }));
      if (mobileCatalogPublishRevisionRef.current !== revision) return;
      const availableWorktrees = worktrees.filter((worktree): worktree is NonNullable<typeof worktree> => worktree !== null);
      if (registryWorktrees.length > 0 && availableWorktrees.length === 0) return;
      const targets = buildMobileCatalogTargets(availableWorktrees);
      const models = buildMobileCatalogModelOptions(availableWorktrees);
      const targetWorktreeDiagnostics = availableWorktrees
        .map((worktree) => diagnoseMobileModelCatalog(worktree, models))
        .filter((diagnostic) => diagnostic.worktreeLabel.toLocaleLowerCase('en-US') === 'normandy-mobile-android');
      setMobileModelCatalogDiagnostic(mobileModelCatalogDiagnosticMessage(targetWorktreeDiagnostics));
      mobileCatalogPublishQueueRef.current = mobileCatalogPublishQueueRef.current
        .catch(() => undefined)
        .then(async () => {
          if (mobileCatalogPublishRevisionRef.current === revision) {
            await mobileBridge.setCatalog(targets, models);
            mobileCatalogTargetsRef.current = new Map(targets
              .filter((target): target is MobileBridgeCatalogTargetInput & { sessionId: string } => target.sessionId !== null)
              .map((target) => [mobileCatalogTargetKey(target.projectId, target.worktreeId, target.sessionId), target]));
          }
        });
      await mobileCatalogPublishQueueRef.current;
    })().catch(() => undefined);
  }, [connection, mobileCatalogInputSignature, personalMode]);

  if (!startupReady) {
    return <main className="startup-restore" role="status" aria-live="polite">Restaurando seu último espaço…</main>;
  }

  return (
    <ActivityTaskLabelContext.Provider value={activeTaskLabel}>
    <WorkspaceSectionContext.Provider value={{ section: activeSection, workspaceContext, mirror: mirrorState, portraitUrl: mirrorPortraitDataUrl, mirrorLoading, mirrorError: mirrorLoadError, personalConnection, navigate: navigateWorkspace, refreshMirror: refreshMirrorWorkspace, openMirrorControls: () => void openPersonalMirror(), projectProviderOAuth: questionFormsSupported && !personalMode && project ? { start: (_providerId, methodId) => openCode.startOpenCodeOAuth(methodId, project), complete: (flow, code) => openCode.completeOpenCodeOAuth(flow, code, flow.directory ?? project), cancel: (flow) => openCode.cancelOpenCodeOAuth(flow, flow.directory ?? project) } : null, projectTabs: { snapshot: projectRegistrySnapshot, windowContext: projectWindowContext, operationStatuses: projectOperationStatuses, busy: projectRegistryBusy, error: projectRegistryError, preview: projectTabsPreviewRequested, onAdd: () => void chooseProject(), onCreateWorktree: (projectId, baseWorktreeId) => void createProjectWorktree(projectId, baseWorktreeId), onOpen: (projectId, worktreeId) => void selectProjectTab(projectId, worktreeId), onSelect: (projectId, worktreeId) => void selectProjectTab(projectId, worktreeId), onClose: (projectId, worktreeId) => void closeProjectTab(projectId, worktreeId), onReassociate: (projectId) => void reassociateProject(projectId) } }}>
    <TaskOperationNavigationContext.Provider value={{
      operations: activeWorkOperations,
      selectedOperationId: selectedWorkOperationId,
      onSelectOperation: isActivityVisualPreview
        ? setActivityPreviewSelectedOperationId
        : focusWorkOperation,
    }}>
    <ExecutionPresentationContext.Provider value={{ status: visibleExecutionStatus, error: visibleExecutionError }}>
    <main className={`desktop-shell desktop-shell--${activeSection}${personalMode ? ' desktop-shell--personal' : ' desktop-shell--project-mode'}`}>
      <header className="topbar">
        <div className="brand"><span className="brand__emblem"><Sparkles size={19} /></span><span className="brand__name">NORMANDY</span><span className="brand__edition">DESKTOP</span></div>
          <ConnectionBadge state={activeConnection} version={activeVersion} endpoint={activeEndpoint} otherInstanceDetected={personalMode ? false : otherOpenCodeInstance} onRetry={() => void (personalMode ? checkPersonalConnection() : checkConnection())} />
          <AIOrchestratorControl
            context={workspaceContext}
            sessionId={sessionId}
            executorAgentId={sessionId ? workspaceSessionState.agentId ?? workspaceState.defaultAgentId ?? 'build' : null}
            providers={providers}
            connectedProviderIds={connectedProviders}
            currentModel={selectedModel}
            enabled={isTauri() && !personalMode && activeConnection === 'connected' && Boolean(sessionId && workspaceContext.projectId && workspaceContext.worktreeId)}
          />
            <MobileBridgeControl
              nativeAvailable={isTauri()}
              activeContext={activeMobileContext}
              modelCatalogDiagnostic={mobileModelCatalogDiagnostic}
            validateTarget={async (target) => (await mobileSendTargetForSnapshot(target)) !== null}
            onSendPrompt={async (requestId, text, target, onSubmitted, onMobileOutcome) => {
              const resolved = await mobileSendTargetForSnapshot(target);
              if (resolved) {
                return sendMessage(text, [], undefined, onSubmitted, 'general', null, undefined,
                  resolved.mobileTarget, requestId, onMobileOutcome, resolved.sendTarget);
              }
              const current = mobileSendTargetRef.current;
              if (!current || !target.canSubmit || !mobileSnapshotMatchesTarget(target, current)) {
                setExecutionError('O projeto, worktree, sessão ou modelo não corresponde mais ao catálogo real. Atualize no celular antes de enviar.');
                onMobileOutcome({ status: 'failed', errorCode: 'desktopBlocked' });
                return Promise.resolve(false);
              }
              return sendMessage(text, [], undefined, onSubmitted, 'general', null, undefined, current, requestId, onMobileOutcome);
            }}
          />
        <button className="topbar__settings" onClick={() => navigateWorkspace('settings')} title="Configurações" aria-label="Configurações"><Settings2 size={18} /></button>
        </header>

      {mirrorAutomationNotice && !mirrorOpen && <div className="mirror-dialog__notice mirror-autonomy-toast" role="status" aria-live="polite"><span>{mirrorAutomationNotice}</span><button type="button" className="secondary-button" onClick={() => setMirrorAutomationNotice(null)}>Dispensar</button></div>}

        <MainNavigation activeSection={activeSection} onNavigate={navigateWorkspace} />

      <Suspense fallback={<div className="workspace" role="status">Carregando módulo…</div>}><div className={`workspace${activeSection === 'chat' ? ' workspace--dashboard' : ''}`} id="project-workspace">
        {activeSection === 'chat' && !personalMode && <WorkspaceGrid snapshot={projectRegistrySnapshot} providers={providers} connectedProviders={connectedProviders} connection={activeConnection} nativeAvailable={isTauri()} onSend={(target, text, attachments, onSubmitted, mode, analysis, route) => sendMessage(text, attachments, undefined, onSubmitted, mode, analysis, route, undefined, undefined, undefined, target)} onCancel={(target) => cancelCurrentSession(target)} onAnalyzeVisual={(target, attachments, sourceKind, analysisId, model) => analyzeProjectVisual(attachments, sourceKind, analysisId, model, target)} onLoadVisualAnalyses={(target) => loadProjectVisualAnalyses(target)} onFocus={(projectId, worktreeId) => { void selectProjectTab(projectId, worktreeId, true); }} onAddProject={() => void chooseProject()} onSelectModel={(context, targetSessionId, model) => {
          if (targetSessionId) {
            workspaceStateStore.patchSession(context, targetSessionId, { selectedModel: model });
              setSelectedModels((current) => {
                const key = workspaceSessionKey(context, targetSessionId);
                if (model) return { ...current, [key]: model };
                const next = { ...current };
                delete next[key];
                return next;
              });
          } else {
            workspaceStateStore.patchWorkspace(context, { defaultModel: model });
          }
        }} />}
        {activeSection === 'visualqa' ? <VisualQaPanel key={`${project}:${sessionId ?? 'no-session'}`} directory={personalMode ? '' : project} sessionId={personalMode ? null : sessionId} nativeAvailable={isTauri()} /> : <>
        <div className="visual-column"><AssistantPanel personalMode={personalMode} personalPortraitUrl={personalMode ? mirrorPortraitDataUrl : null} /><SessionStatusPanel project={personalMode ? 'Conversa livre' : projectLabel} worktree={personalMode ? '' : activeWorktreeLabel} session={visibleSessions.find((session) => session.id === sessionId)?.title ?? null} model={selectedModel ? `${selectedModel.providerID}/${selectedModel.modelID}${selectedModel.variant ? ` · ${selectedModel.variant}` : ''}` : null} mode={workMode === 'visual' ? 'Mudar visual' : workMode === 'visual_analysis' ? 'Analisar visual' : 'Geral'} connection={activeConnection} version={activeVersion} executionStatus={executionStatus} messageCount={messages.length} /></div>
          <div className="conversation-column"><ChatPanel messages={messages} connection={activeConnection} sending={sending} canCancel={canAbortSession && Boolean(sessionId) && !isActivityVisualPreview} error={error} onSend={(text, attachments, onSubmitted, selectedWorkMode, analysis, route) => sendMessage(text, attachments, undefined, onSubmitted, selectedWorkMode, analysis, route)} onAnalyzeVisual={analyzeProjectVisual} onLoadVisualAnalyses={loadProjectVisualAnalyses} activeSessionId={sessionId} externalVisualAnalysis={preparedProjectVisualAnalysis} onClearExternalVisualAnalysis={clearPreparedProjectVisualAnalysis} onCancel={cancelCurrentSession} canPrepareContinuation={canPrepareContinuation} onPrepareContinuation={prepareContinuation} draftPrefill={visualPreviewDraft} onDraftPrefillConsumed={() => setVisualPreviewDraft(null)} draftStoreSessionKey={`app-shell:${sessionId ?? '__draft__'}`} assetDirectory={project} currentActivity={currentLiveActivity} pendingQuestionForms={questionFormsSupported && !personalMode ? pendingQuestionForms : []} questionFormsEnabled={questionFormsSupported && !personalMode} questionFormsConnected={questionFormPreviewRequested || (questionFormsSupported && activeConnection === 'connected' && !personalMode)} onReplyToQuestionForm={replyToQuestionForm} onCancelQuestionForm={cancelQuestionForm} workMode={workMode} onWorkModeChange={setWorkMode} demoLabel={isActivityVisualPreview ? 'PRÉVIA VISUAL — atividades e mensagens fictícias para revisão; não correspondem a uma execução real.' : questionFormPreviewRequested ? 'PRÉVIA VISUAL — formulário sintético para revisão da interface; não representa uma execução OpenCode.' : isReportVisualPreview ? 'PRÉVIA ISOLADA: mensagem fictícia de teste; não é uma conversa real.' : null} openReportOnMount={isReportDialogPreview} providers={personalMode ? personalProviders : providers} selectedModel={selectedModel} onSelectModel={selectConversationModel} executionLabel={executionStatusLabel(executionStatus)} executionStatus={executionStatus} freeMode={personalMode} personalPortraitUrl={mirrorPortraitDataUrl} /></div>
            <aside className="context-column">{sessionMenuPreview && <div className="visual-demo-banner" role="note">PRÉVIA VISUAL — sessão fictícia de teste; nenhuma API ou operação real será chamada.</div>}<ProjectPanel project={personalMode ? 'Conversa livre' : project} sessions={visibleSessions} activeSession={sessionId} nativeAvailable={isTauri()} onPick={personalMode ? enterProjectMode : chooseProject} onNewSession={() => void createPersonalSession()} onSelectSession={(id) => void loadSession(id)} onRenameSession={renameSession} onDeleteSession={deleteSession} isSessionRunning={isSessionRunning} getSessionDisplayStatus={getSessionDisplayStatus} onOpenInstructions={() => personalMode ? openPersonalityEditor() : setProjectInstructionsOpen(true)} instructionStatus={instructionStatusMatchesContext(instructionContextStatus, personalMode, project, sessionId)} onRefreshInstructionStatus={() => refreshInstructionContext(sessionId, personalMode, project)} personal={personalMode} onOpenMirror={() => void openPersonalMirror()} /><TaskProgressPanel progress={taskProgressBySession[activeActivityKey] ?? { steps: [], since: 0, updatedAt: null }} executionStatus={executionStatus} sessionId={sessionId} connection={activeConnection} /><ActivityPanel activities={sessionId ? activitiesBySession[activeActivityKey] ?? [] : []} conclusions={sessionId ? conclusionsBySession[activeActivityKey] ?? [] : []} dismissals={sessionId ? activityDismissalsBySession[activeActivityKey] ?? [] : []} onDismissActivity={(activity) => dismissActivityRecord('activity', activity.id)} onDismissConclusion={(conclusion) => dismissActivityRecord('conclusion', conclusion.id)} status={executionStatus} activeSessionId={sessionId} permissionBusyId={permissionBusyId} onPermissionResponse={respondToPermission} onSaveManualCompletion={saveManualTaskCompletion} onRemoveManualCompletion={removeManualTaskCompletion} connection={activeConnection} streamConnection={streamConnectionBySession[activeActivityKey] ?? 'unknown'} lastEvent={lastEventBySession[activeActivityKey] ?? null} technicalError={executionError} /><div className="security-note"><ShieldCheck size={14} /><span>{personalMode ? 'Perfil pessoal separado; sem acesso a projetos.' : 'Conexão restrita ao computador local.'}</span></div>{visualPreview && !visualPreviewClosed && <VisualPreviewPanel preview={visualPreview} history={visualPreviewHistory} busy={visualPreviewBusy} canApply={visualPreviewCanApply} onApply={applyVisualPreview} onAdjust={requestVisualPreviewAdjustments} onClose={() => setVisualPreviewClosed(true)} />}{visualPreview && visualPreviewClosed && !visualPreview.applied && <button type="button" className="visual-preview-empty" onClick={() => setVisualPreviewClosed(false)}><strong>Prévia visual pendente</strong><span>Reabrir a versão mais recente antes de aplicar.</span></button>}</aside>
        </>}
      </div></Suspense>
        <footer className="statusbar"><span><i className={activeConnection === 'connected' ? 'status-dot status-dot--online' : 'status-dot'} />{personalMode ? activeConnection === 'connected' ? personalConnectedProviders.length > 0 ? 'OpenCode pessoal · provedor conectado (inferência não validada)' : 'OpenCode pessoal · sem provedor autenticado' : activeConnection === 'checking' ? 'Iniciando perfil pessoal' : activeConnection === 'web_preview' ? 'Prévia web' : 'OpenCode pessoal indisponível' : activeConnection === 'connected' ? 'API OpenCode' : activeConnection === 'checking' ? 'Verificando conexão' : activeConnection === 'web_preview' ? 'Prévia web' : 'OpenCode desconectado'}</span><span><ShieldCheck size={13} /> Autenticações separadas por perfil</span><span>{__NORMANDY_DESKTOP2__ ? 'Normandy Desktop 2' : 'Normandy Desktop'} <b>{__NORMANDY_DESKTOP2__ ? 'v2.0.0' : 'v0.1.1'}</b></span></footer>
         {settingsOpen && <SettingsDialog endpoint={activeEndpoint} otherInstanceDetected={personalMode ? false : otherOpenCodeInstance} providers={personalMode ? personalProviders : providers} connectedProviders={personalMode ? personalConnectedProviders : connectedProviders} authMethods={personalMode ? personalProviderAuthMethods : providerAuthMethods} accounts={personalMode ? personalProviderAccounts : providerAccounts} selectedModel={personalMode ? personalDefaultModel : defaultModel} onSelectModel={personalMode ? setPersonalDefaultModel : setDefaultModel} onRefreshProviders={() => personalMode ? refreshPersonalProviders() : refreshProviders(project)} onSetApiKey={(providerID, apiKey) => personalMode ? openCode.personalSetApiKey(providerID, apiKey) : openCode.setApiKey(providerID, apiKey, project)} onActivateAccount={(providerID, credentialId) => personalMode ? openCode.personalActivateAccount(providerID, credentialId) : openCode.activateAccount(providerID, credentialId, project)} onRemoveAccount={(providerID, credentialId) => personalMode ? openCode.personalRemoveAccount(providerID, credentialId) : openCode.removeAccount(providerID, credentialId, project)} onSetNvidiaApiKey={openCode.personalSetNvidiaApiKey} onRemoveNvidiaAuth={openCode.personalRemoveNvidiaAuth} nvidiaCatalogState={personalMode ? personalNvidiaCatalog : undefined} onStartOpenAIOAuth={(methodId) => personalMode ? openCode.personalStartOpenAIOAuth(methodId) : openCode.startOpenAIOAuth(methodId, project)} onCompleteOpenAIOAuth={(flow, code) => personalMode ? openCode.personalCompleteOpenAIOAuth(flow, code) : openCode.completeOpenAIOAuth(flow, code, project)} onCancelOpenAIOAuth={(flow) => personalMode ? openCode.personalCancelOpenAIOAuth(flow) : openCode.cancelOpenAIOAuth(flow, project)} structuredPlanning={structuredPlanning} structuredPlanningObserved={Boolean(taskProgressBySession[activeActivityKey]?.source === 'todowrite' || taskProgressBySession[activeActivityKey]?.source === 'todowrite_draft')} onSetStructuredPlanning={setStructuredPlanningPreference} visualPreview={isOpenAIIdentityVisualPreview} personalProfile={personalMode} onOpenPersonality={openPersonalityEditor} onClose={() => setSettingsOpen(false)} />}
        {projectInstructionsOpen && project && <InstructionsDialog directory={project} previewContent={instructionsPreview ? '# Instruções do projeto\n\nPRÉVIA VISUAL — exemplo ilustrativo de conteúdo do AGENTS.md.\n\n- Convenções específicas deste projeto\n- Comandos de validação aprovados\n' : undefined} onClose={() => setProjectInstructionsOpen(false)} />}
        {personalityOpen && <InstructionsDialog personal previewContent={personalityPreview ? '# Personalidade da Normandy\n\nEste arquivo ainda está vazio por escolha do usuário. Defina aqui as características desejadas para a assistente virtual no modo Conversa livre.\n' : undefined} onClose={() => setPersonalityOpen(false)} />}
        {mirrorOpen && <Suspense fallback={<div className="mirror-dialog-loading" role="status">Carregando Espelho…</div>}><MirrorDialog
          memory={mirrorState?.memory ?? null}
          currentPortraitDataUrl={mirrorPortraitDataUrl}
          loading={mirrorLoading}
          loadError={mirrorLoadError}
          automationNotice={mirrorAutomationNotice}
          canCancel={sending && canAbortSession}
          canAnalyzeImage={Boolean(selectedModel && modelSupportsAttachments(selectedModel.providerID, selectedModel.modelID, personalProviders, true) && modelSupportsTextOutput(selectedModel.providerID, selectedModel.modelID, personalProviders))}
          imageGenerators={mirrorGeneratorChoices}
          imageGeneratorCatalog={personalImageGeneratorCatalog}
          imageGeneratorCatalogError={personalImageGeneratorCatalogError}
          localGeneratorStatus={localMirrorGeneratorStatus}
          localVisionStatus={localMirrorVisionStatus}
          enableAestheticAutonomy={!__NORMANDY_DESKTOP2__}
          onReflect={reflectInMirror}
          onSetAutonomy={setMirrorAutonomy}
          onSetLocalAutonomy={setLocalMirrorAutonomy}
          onSetLocalAutonomySchedule={setLocalMirrorAutonomySchedule}
          onSelectLocalGenerator={configureLocalMirrorGenerator}
          onSelectLocalVisionModel={configureLocalMirrorVision}
          onEvaluateLocalVision={evaluateLocalMirror}
          onRunSpontaneousReflectionTest={isTauri() && import.meta.env.DEV && personalMode ? runSpontaneousReflectionValidation : undefined}
          canCreatePersonalReflection={Boolean(isTauri() && personalMode && !sending && selectedModel && personalConnectedProviders.length > 0 && modelSupportsTextOutput(selectedModel.providerID, selectedModel.modelID, personalProviders))}
          onCreatePersonalReflection={createPersonalMirrorReflection}
          onGenerateLocal={generateLocalMirrorPreview}
          onPreviewPortrait={openCode.previewPersonalMirrorPortrait}
          onSavePortrait={saveMirrorPortrait}
          onLoadPortraitVersion={loadMirrorPortraitVersion}
          onRetry={() => void openPersonalMirror()}
          onCancel={cancelCurrentSession}
          onRestorePortrait={restoreMirrorPortrait}
          onClose={() => setMirrorOpen(false)}
        /></Suspense>}
    </main>
    </ExecutionPresentationContext.Provider>
    </TaskOperationNavigationContext.Provider>
    </WorkspaceSectionContext.Provider>
    </ActivityTaskLabelContext.Provider>
  );
}

export default App;
