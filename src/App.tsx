import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import { FolderKanban, Settings2, ShieldCheck, Sparkles } from 'lucide-react';
import { AssistantPanel } from './components/AssistantPanel';
import { ActivityPanel, ActivityTaskLabelContext } from './components/ActivityPanel';
import { ChatPanel } from './components/ChatPanel';
import { ConnectionBadge } from './components/ConnectionBadge';
import { ProjectPanel } from './components/ProjectPanel';
import { InstructionsDialog } from './components/InstructionsDialog';
import { SettingsDialog } from './components/SettingsDialog';
import { TaskProgressPanel } from './components/TaskProgressPanel';
import { VisualPreviewPanel } from './components/VisualPreviewPanel';
import { MainNavigation, type WorkspaceSection } from './components/MainNavigation';
import { WorkspaceSectionContext } from './components/WorkspaceSectionContext';
import { ACTIVITY_STREAM_RECONNECT_EVENT, openCode, personalProvidersWithConfiguredModels, type ActivityStreamReconnectRequest } from './services/opencode';
import type { ActivityDismissal, ChatAttachment, ChatMessage, ChatWorkMode, ConnectionState, InstructionContextStatus, LocalMirrorGeneratorStatus, LocalMirrorVisionRunResult, LocalMirrorVisionStatus, ManualTaskCompletion, MirrorImageGeneratorCatalog, OpenCodeRuntimeEvent, OpenCodeSession, OpenCodeSessionDisplayState, PersonalProviderCatalogState, ProjectVisualAnalysis, ProjectVisualAssetSelection, SessionActivity, SessionExecutionStatus, StructuredPlanningSettings, TaskConclusion, TaskProgressSnapshot, VisualPreviewConversation, VisualPreviewRecord } from './types';
import type { ImageGeneratorSelection, ModelSelection, Provider, ProviderAccount, ProviderAuthMethod } from './services/opencode';
import { CONTINUATION_PROMPT, executionStatusFromRuntimeEvent, executionStatusLabel, mergeSessionActivity, reconcileQuestionActivity, unsupportedQuestionExpired } from './services/opencode-events';
import { acceptTaskProgressRequest, continueTaskProgressForSession, latestAssistantMessage, latestUserMessage, mergeTaskProgressBySession, preferNewerTaskProgress, replayTaskProgressForRequest, resetTaskProgressForSession, settleTaskProgress, taskProgressContinuationFromHistory, taskProgressFromEvents, taskProgressOutcomeFromHistory, taskProgressTaskStartFromHistory, taskProgressTerminalTimestampFromHistory } from './services/task-progress';
import { isProgrammingConclusion, preserveCapturedTaskChanges, taskChangeRequestIdsFromHistory, taskConclusionStatus, taskConclusionsFromHistory } from './services/task-conclusions';
import { instructionAgentEvidenceFromHistory } from './services/instruction-context';
import { isSessionExecutionMutationLocked, openCodeSessionDisplayState, reconcileSessionsFromServer, updateSessionActiveFromQuery, updateSessionExecutionFromEvent } from './services/session-status';
import { appendAssistantDelta, associateLatestUserMessageWithRequest, chatMessagesFromHistory, createSingleFlightGate, dedupeRuntimeEvents, finalizeAssistantMessage, preservePartialAssistantMessages, reconcileConversationHistory } from './services/conversation';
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
import { applyProjectFolderSelection } from './services/project-selection';
import { visualPreviewMessagesFromHistory } from './services/visual-preview-conversation';

const MirrorDialog = lazy(() => import('./components/MirrorDialog').then((module) => ({ default: module.MirrorDialog })));

const sampleReportMessage: ChatMessage = {
  id: 'visual-test-only-ai-response',
  role: 'assistant',
  text: 'MENSAGEM FICTÍCIA DE TESTE VISUAL. Não é uma resposta real de IA nem pertence a uma sessão OpenCode.',
  time: 'teste',
};

const worktreeBlockingStatuses: readonly SessionExecutionStatus[] = ['preparing', 'checking_session', 'waiting_model', 'running', 'running_tool', 'testing', 'awaiting_authorization', 'processing', 'cancelling', 'reconnecting'];

const openAIIdentityPreviewProviders: Provider[] = [
  { id: 'openai', name: 'OpenAI', models: {} },
  { id: 'opencode-go', name: 'OpenCode Go', models: {} },
];

type ActivityPreviewMode = 'running' | 'failed' | 'completed';
interface VisualExecutionAlias {
  conversationSessionId: string;
  sourceSessionId: string | null;
  sourceDirectory: string;
  executionDirectory: string;
  previewId: string;
  submissionId: string;
  requestId: string;
}
const activityPreviewSession = 'ses_visual_preview';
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


function App() {
  const nativeTestProject = import.meta.env.DEV
    ? new URLSearchParams(window.location.search).get('native-test-project')?.trim()
    : undefined;
  const isReportVisualPreview = import.meta.env.DEV && new URLSearchParams(window.location.search).get('visual-test') === 'ai-report';
  const isReportDialogPreview = isReportVisualPreview && new URLSearchParams(window.location.search).get('report-dialog') === '1';
  const isOpenAIIdentityVisualPreview = import.meta.env.DEV && new URLSearchParams(window.location.search).get('visual-test') === 'openai-identity';
  const activityPreviewRequested = import.meta.env.DEV && new URLSearchParams(window.location.search).get('visual-test') === 'activity-monitor';
  const sessionMenuPreview = import.meta.env.DEV && new URLSearchParams(window.location.search).get('visual-test') === 'session-menu';
  const instructionsPreview = import.meta.env.DEV && new URLSearchParams(window.location.search).get('visual-test') === 'project-instructions';
  const personalityPreview = import.meta.env.DEV && new URLSearchParams(window.location.search).get('visual-test') === 'personal-personality';
  const activityPreviewMode: ActivityPreviewMode = activityPreviewRequested && ['running', 'failed', 'completed'].includes(new URLSearchParams(window.location.search).get('activity-state') ?? '')
    ? new URLSearchParams(window.location.search).get('activity-state') as ActivityPreviewMode
    : 'running';
  const isActivityVisualPreview = activityPreviewRequested;
  const webPreviewRequested = !isTauri() || isActivityVisualPreview || sessionMenuPreview || instructionsPreview || personalityPreview;
  const [connection, setConnection] = useState<ConnectionState>(() => webPreviewRequested ? 'web_preview' : 'checking');
  const [personalConnection, setPersonalConnection] = useState<ConnectionState>(() => webPreviewRequested || isReportVisualPreview || isOpenAIIdentityVisualPreview ? 'web_preview' : 'checking');
  const [personalVersion, setPersonalVersion] = useState<string | null>(null);
  const [personalEndpoint, setPersonalEndpoint] = useState<string | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  const [projectRoot, setProjectRoot] = useState(() => nativeTestProject || (isActivityVisualPreview || sessionMenuPreview || instructionsPreview ? 'C:\\Projetos\\exemplo-visual' : ''));
  const [selectedWorktreeDirectory, setSelectedWorktreeDirectory] = useState<string | null>(null);
  const [activeSection, setActiveSection] = useState<WorkspaceSection>('chat');
  const project = selectedWorktreeDirectory ?? projectRoot;
  const [personalMode, setPersonalMode] = useState(() => nativeTestProject ? false : !(isActivityVisualPreview || sessionMenuPreview || instructionsPreview || isOpenAIIdentityVisualPreview));
  const [sessions, setSessions] = useState<OpenCodeSession[]>(() => sessionMenuPreview ? [{ id: 'ses_visual_preview', title: 'Sessão de prévia do menu' }] : []);
  const [personalSessions, setPersonalSessions] = useState<OpenCodeSession[]>([]);
  const [sessionStatusRefreshNonce, setSessionStatusRefreshNonce] = useState(0);
  const [sessionId, setSessionId] = useState<string | null>(() => isActivityVisualPreview ? activityPreviewSession : null);
  const [messages, setMessages] = useState<ChatMessage[]>(() => isActivityVisualPreview ? makeActivityPreviewMessages(activityPreviewMode) : isReportVisualPreview ? [sampleReportMessage] : []);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const [sending, setSending] = useState(() => isActivityVisualPreview && activityPreviewMode === 'running');
  const [canAbortSession, setCanAbortSession] = useState(false);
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
  const [defaultModel, setDefaultModel] = useState<ModelSelection | null>(null);
  const [personalDefaultModel, setPersonalDefaultModel] = useState<ModelSelection | null>(null);
  const [selectedModels, setSelectedModels] = useState<Record<string, ModelSelection>>({});
  const [personalSelectedModels, setPersonalSelectedModels] = useState<Record<string, ModelSelection>>({});
  const [activitiesBySession, setActivitiesBySession] = useState<Record<string, SessionActivity[]>>((): Record<string, SessionActivity[]> => isActivityVisualPreview ? { [sessionActivityKey('project', activityPreviewSession, project)]: makeActivityPreview(activityPreviewMode) } : {});
  const activitiesBySessionRef = useRef(activitiesBySession);
  activitiesBySessionRef.current = activitiesBySession;
  const [activityDismissalsBySession, setActivityDismissalsBySession] = useState<Record<string, ActivityDismissal[]>>({});
  const [conclusionsBySession, setConclusionsBySession] = useState<Record<string, TaskConclusion[]>>({});
  const [taskProgressBySession, setTaskProgressBySession] = useState<Record<string, TaskProgressSnapshot>>({});
  const [executionStatus, setExecutionStatus] = useState<SessionExecutionStatus>(() => isActivityVisualPreview ? activityPreviewMode === 'running' ? 'testing' : activityPreviewMode : 'idle');
  const [executionError, setExecutionError] = useState<string | null>(null);
  const [visualPreviewState, setVisualPreview] = useState<VisualPreviewRecord | null>(null);
  const [visualPreviewHistory, setVisualPreviewHistory] = useState<VisualPreviewRecord[]>([]);
  const [visualPreviewClosed, setVisualPreviewClosed] = useState(false);
  const [visualPreviewBusy, setVisualPreviewBusy] = useState(false);
  const [visualPreviewDraft, setVisualPreviewDraft] = useState<string | null>(null);
  const [preparedProjectVisualAnalysis, setPreparedProjectVisualAnalysis] = useState<{ analysis: ProjectVisualAnalysis; attachments: ChatAttachment[] } | null>(null);
  const [workMode, setWorkMode] = useState<ChatWorkMode>('general');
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
  const activeInstanceRef = useRef<'project' | 'personal'>('personal');
  const projectRef = useRef(project);
  const worktreeSwitchRevisionRef = useRef(0);
  const cancelRequestedSessionsRef = useRef<Set<string>>(new Set());
  const cancelledSessionsRef = useRef<Set<string>>(new Set());
  const failedSessionsRef = useRef<Set<string>>(new Set());
  const interruptedSessionsRef = useRef<Set<string>>(new Set());
  const taskProgressRequestLifecycleRef = useRef(new Map<string, { requestId?: string; startedAt: number }>());
  const reconnectHistoryRevisionRef = useRef(new Map<string, number>());
  const taskConclusionRefreshRevisionRef = useRef(new Map<string, number>());
  const sessionFailureMessagesRef = useRef<Map<string, string>>(new Map());
  const inFlightSessionsRef = useRef<Set<string>>(new Set());
  const sendGateRef = useRef(createSingleFlightGate());
  const pendingChatSubmissionRef = useRef<{ sessionId: string; acknowledge: () => void } | null>(null);
  const pendingVisualSubmissionRef = useRef<{ submissionId: string; previewId?: string; executionSessionId?: string; sourceSessionId: string | null; conversationSessionId: string | null; sourceDirectory: string; contextSessionId: string; userMessageId: string; accepted: boolean; acknowledge: () => void; complete: () => void } | null>(null);
  const visualExecutionAliasesRef = useRef(new Map<string, VisualExecutionAlias>());
  const abortRequestsRef = useRef<Map<string, Promise<boolean>>>(new Map());
  const unsupportedQuestionObservedAtRef = useRef(new Map<string, number>());
  const rememberRuntimeEventRef = useRef(dedupeRuntimeEvents());
  const instructionStatusRequestRef = useRef(0);
  const textStreamSourceByMessageRef = useRef<Map<string, string>>(new Map());
  const eventListenerReadyRef = useRef<Promise<void>>(Promise.resolve());
  const selectedModel = personalMode
    ? sessionId ? personalSelectedModels[sessionId] ?? personalDefaultModel : personalDefaultModel
    : sessionId ? selectedModels[sessionId] ?? defaultModel : defaultModel;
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

  useEffect(() => { activeSessionRef.current = sessionId; activeInstanceRef.current = personalMode ? 'personal' : 'project'; }, [sessionId, personalMode]);
  useEffect(() => { projectRef.current = project; }, [project]);
  useEffect(() => { worktreeSwitchRevisionRef.current += 1; }, [projectRoot, personalMode]);
  useEffect(() => { setWorkMode('general'); }, [projectRoot, personalMode]);
  useEffect(() => { setVisualTaskReferences(null); }, [project, sessionId, personalMode]);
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
    let active = true;
    let checking = false;
    const reconcileQuestionStatus = async () => {
      if (!active || checking) return;
      const questions = (activitiesBySessionRef.current[key] ?? []).filter((item) => item.tool === 'question' && ['running', 'waiting'].includes(item.status));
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
          const overdue = questions.find((question) => unsupportedQuestionExpired(unsupportedQuestionObservedAtRef.current.get(`${key}:${question.id}`) ?? observedAt, observedAt));
          for (const question of questions) {
            const questionKey = `${key}:${question.id}`;
            if (!unsupportedQuestionObservedAtRef.current.has(questionKey)) unsupportedQuestionObservedAtRef.current.set(questionKey, observedAt);
          }
          if (overdue) {
            cancelRequestedSessionsRef.current.add(targetSessionId);
            const cancelled = targetPersonal
              ? await openCode.personalAbortSession(targetSessionId)
              : await openCode.abortSession(targetDirectory, targetSessionId);
            if (!active || activeSessionRef.current !== targetSessionId) return;
            if (!cancelled) throw new Error('O OpenCode não confirmou o cancelamento automático da pergunta incompatível.');
            cancelledSessionsRef.current.add(targetSessionId);
            setActivitiesBySession((current) => ({
              ...current,
              [key]: (current[key] ?? []).map((item) => questions.some((question) => question.id === item.id)
                ? { ...item, status: 'interrupted', title: 'Pergunta incompatível · execução cancelada', updatedAt: observedAt }
                : item),
            }));
            setCanAbortSession(false);
            setExecutionStatus('cancelled');
            setExecutionError('A versão do OpenCode não oferece resposta oficial à ferramenta question. A execução foi cancelada após 2 minutos para não deixar a sessão presa; o histórico foi preservado. Envie sua resposta como uma nova mensagem nesta mesma sessão para continuar.');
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
          setExecutionError(`A ferramenta question continua sem protocolo de resposta documentado e o estado ativo da sessão não pôde ser confirmado. ${friendlyError(reason)}`);
        }
      } finally {
        checking = false;
      }
    };
    void reconcileQuestionStatus();
    const timer = window.setInterval(() => { void reconcileQuestionStatus(); }, 8_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [project, personalMode, sessionId]);

  useEffect(() => {
    if (isActivityVisualPreview || sessionMenuPreview || instructionsPreview || personalityPreview) return;
    if (!isTauri()) return;
    let cancelled = false;
    const listener = listen<OpenCodeRuntimeEvent>('opencode-runtime-event', ({ payload: incomingPayload }) => {
      const visualAlias = visualExecutionAliasesRef.current.get(incomingPayload.sessionId);
      if (!visualAlias && (incomingPayload.instance ?? 'project') !== activeInstanceRef.current) return;
      const payload: OpenCodeRuntimeEvent = visualAlias
        ? { ...incomingPayload, sessionId: visualAlias.conversationSessionId, directory: visualAlias.sourceDirectory }
        : incomingPayload;
      const eventKey = `${payload.instance ?? 'project'}:${payload.eventId}`;
      if (!rememberRuntimeEventRef.current(eventKey)) return;
      const eventInstance = payload.instance ?? 'project';
      const eventDirectory = payload.directory ?? (eventInstance === 'project' ? projectRef.current : '');
      const activityKey = sessionActivityKey(eventInstance, payload.sessionId, eventDirectory);
      const eventMatchesActiveDirectory = eventInstance !== 'project'
        || !payload.directory
        || sessionActivityKey('project', payload.sessionId, payload.directory) === sessionActivityKey('project', activeSessionRef.current ?? '', projectRef.current);
      if (payload.eventType === 'session.idle'
        && payload.sessionId === activeSessionRef.current && eventMatchesActiveDirectory
        && (cancelRequestedSessionsRef.current.has(payload.sessionId) || cancelledSessionsRef.current.has(payload.sessionId) || failedSessionsRef.current.has(payload.sessionId))) return;
      if (payload.eventType === 'session.next.text.started' && payload.sessionId === activeSessionRef.current && eventMatchesActiveDirectory) {
        failedSessionsRef.current.delete(payload.sessionId);
        interruptedSessionsRef.current.delete(payload.sessionId);
        sessionFailureMessagesRef.current.delete(payload.sessionId);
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
      const staleRequestEvent = eventIsBeforeCurrentRequest || eventBelongsToOlderRequest || uncorrelatedTerminalEvent;
      setLastEventBySession((current) => ({
        ...current,
        [activityKey]: { eventType: payload.eventType, timestamp: payload.eventTimestamp ?? Date.now() },
      }));
      if (payload.eventType === 'transport.connected' || payload.eventType === 'transport.reconnecting') {
        const streamState = payload.eventType === 'transport.connected' ? 'connected' : 'reconnecting';
        setStreamConnectionBySession((current) => ({ ...current, [activityKey]: streamState }));
      }
      const status = executionStatusFromRuntimeEvent(payload);
      if (status && payload.sessionId === activeSessionRef.current && eventMatchesActiveDirectory && !staleRequestEvent) setExecutionStatus(status);
      const eventStatus = status ?? (payload.eventType === 'session.idle' ? 'completed' : null);
      if (eventStatus && eventMatchesActiveDirectory && !staleRequestEvent) {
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
          }
        }
      }
      if (payload.eventType === 'session.status' && payload.activityStatus === 'completed' && payload.sessionId === activeSessionRef.current && eventMatchesActiveDirectory && !staleRequestEvent) {
        setCanAbortSession(false);
        if (visualAlias) {
          setExecutionStatus('processing');
          setSending(false);
          updateVisualPreviewActivity(payload.sessionId, visualAlias.submissionId, 'running', 'Mudar visual · preparando a prévia', 'O agente concluiu a execução; a Normandy está persistindo alterações e capturando o staging.');
        } else {
          setExecutionStatus('completed');
          const terminalInstance = activeInstanceRef.current === 'personal';
          const lifecycleStartedAt = requestLifecycle?.startedAt;
          void refreshTaskConclusions(payload.sessionId, terminalInstance, eventDirectory).then(({ messages, activityHistory }) => {
            if (taskProgressRequestLifecycleRef.current.get(activityKey)?.startedAt !== lifecycleStartedAt) return;
            reconcileTaskProgressFromHistory(payload.sessionId, terminalInstance, messages, activityHistory, eventDirectory);
          }).catch(() => undefined);
        }
      }
      if (payload.activityId) {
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
        if (payload.sessionId === activeSessionRef.current && eventMatchesActiveDirectory) {
          setMessages((current) => associateLatestUserMessageWithRequest(current, acceptedProgressRequestId, acceptedProgressAt));
          const pendingSubmission = pendingChatSubmissionRef.current;
          if (pendingSubmission?.sessionId === payload.sessionId) {
            pendingChatSubmissionRef.current = null;
            pendingSubmission.acknowledge();
          }
        }
      }
      if (!uncorrelatedTerminalEvent) {
        setTaskProgressBySession((current) => mergeTaskProgressBySession(current, activityKey, payload, payload.sessionId));
      }
      if (payload.textDelta && payload.assistantMessageId && payload.sessionId === activeSessionRef.current && eventMatchesActiveDirectory && !staleRequestEvent) {
        const messageKey = `${payload.instance ?? 'project'}:${payload.sessionId}:${payload.assistantMessageId}`;
          const source = textStreamSourceByMessageRef.current.get(messageKey);
          if (source && source !== payload.eventType) return;
          textStreamSourceByMessageRef.current.set(messageKey, payload.eventType);
          const time = new Date(payload.eventTimestamp ?? Date.now()).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
          setMessages((current) => appendAssistantDelta(current, payload, time, activeSessionRef.current ?? undefined));
      }
      if (payload.eventType === 'session.idle' && payload.sessionId === activeSessionRef.current && eventMatchesActiveDirectory && !staleRequestEvent) {
        setCanAbortSession(false);
        setMessages((current) => current.map((message) => message.role === 'assistant' && message.streaming ? { ...message, streaming: false, final: true } : message));
        setSessionStatusRefreshNonce((current) => current + 1);
        if (visualAlias) {
          setExecutionStatus('processing');
          setSending(false);
          setMessages((current) => current.map((message) => message.role === 'user' && message.requestId === visualAlias.requestId
            ? { ...message, deliveryState: 'completed' }
            : message));
          updateVisualPreviewActivity(payload.sessionId, visualAlias.submissionId, 'running', 'Mudar visual · preparando a prévia', 'O agente encerrou a execução; aguardando a captura real do staging.');
          void reconcileVisualPreviewConversation(visualAlias);
        } else {
          const terminalInstance = activeInstanceRef.current === 'personal';
          const lifecycleStartedAt = requestLifecycle?.startedAt;
          void refreshTaskConclusions(payload.sessionId, terminalInstance, eventDirectory)
            .then(({ messages, activityHistory }) => {
              if (taskProgressRequestLifecycleRef.current.get(activityKey)?.startedAt !== lifecycleStartedAt) return;
              reconcileTaskProgressFromHistory(payload.sessionId, terminalInstance, messages, activityHistory, eventDirectory);
            })
            .catch(() => undefined);
        }
        for (const key of textStreamSourceByMessageRef.current.keys()) {
          if (key.startsWith(`${payload.instance ?? 'project'}:${payload.sessionId}:`)) textStreamSourceByMessageRef.current.delete(key);
        }
      }
      if (payload.eventType === 'session.error' && payload.sessionId === activeSessionRef.current && eventMatchesActiveDirectory && !staleRequestEvent) {
        setCanAbortSession(false);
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
          if (!cancelled) updateVisualPreviewActivity(payload.sessionId, visualAlias.submissionId, 'failed', 'Mudar visual · execução falhou', payload.detail ?? 'O OpenCode encerrou a tarefa sem resposta final.');
          void openCode.visualPreviewUnwatchExecution(visualAlias.sourceDirectory, visualAlias.previewId).catch(() => undefined);
        } else {
          const terminalInstance = activeInstanceRef.current === 'personal';
          const lifecycleStartedAt = requestLifecycle?.startedAt;
          void refreshTaskConclusions(payload.sessionId, terminalInstance, eventDirectory)
            .then(({ messages, activityHistory }) => {
              if (taskProgressRequestLifecycleRef.current.get(activityKey)?.startedAt !== lifecycleStartedAt) return;
              reconcileTaskProgressFromHistory(payload.sessionId, terminalInstance, messages, activityHistory, eventDirectory);
            })
            .catch(() => undefined);
        }
        if (visualAlias) {
          setMessages((current) => preservePartialAssistantMessages(current.map((message) => message.role === 'user' && message.requestId === visualAlias.requestId
            ? { ...message, deliveryState: payload.activityStatus === 'cancelled' ? 'accepted' : 'failed' }
            : message)));
        } else if (payload.activityStatus === 'cancelled') {
          setCanAbortSession(false);
          cancelledSessionsRef.current.add(payload.sessionId);
          setExecutionStatus('cancelled');
          setError(null);
          setExecutionError(null);
          setMessages(preservePartialAssistantMessages);
        } else {
          failedSessionsRef.current.add(payload.sessionId);
          if (payload.activityStatus === 'interrupted') interruptedSessionsRef.current.add(payload.sessionId);
          sessionFailureMessagesRef.current.set(payload.sessionId, payload.detail ?? 'O OpenCode informou uma falha nesta sessão.');
          setExecutionStatus(payload.activityStatus === 'interrupted' ? 'interrupted' : 'failed');
          setExecutionError(sessionFailureMessagesRef.current.get(payload.sessionId) ?? 'O OpenCode informou uma falha nesta sessão.');
          setError(null);
          setMessages(preservePartialAssistantMessages);
        }
      }
    });
    const previewAcceptedListener = listen<{ submissionId: string; previewId: string; sessionId: string; executionDirectory: string; userMessageId: string }>('visual-preview-prompt-accepted', ({ payload }) => {
      if (!payload || typeof payload.submissionId !== 'string' || typeof payload.previewId !== 'string'
        || typeof payload.sessionId !== 'string' || typeof payload.executionDirectory !== 'string'
        || typeof payload.userMessageId !== 'string') return;
      const pending = pendingVisualSubmissionRef.current;
      if (!pending || pending.accepted || pending.submissionId !== payload.submissionId) return;
      pending.accepted = true;
      pending.previewId = payload.previewId;
      pending.executionSessionId = payload.sessionId;
      const conversationSessionId = pending.sourceSessionId ?? payload.sessionId;
      pending.conversationSessionId = conversationSessionId;
      visualExecutionAliasesRef.current.set(payload.sessionId, {
        conversationSessionId,
        sourceSessionId: pending.sourceSessionId,
        sourceDirectory: pending.sourceDirectory,
        executionDirectory: payload.executionDirectory,
        previewId: payload.previewId,
        submissionId: payload.submissionId,
        requestId: payload.userMessageId,
      });
      if (!pending.sourceSessionId) {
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
      setExecutionStatus('running');
      setVisualPreviewBusy(true);
      setCanAbortSession(true);
      const key = sessionActivityKey('project', conversationSessionId, pending.sourceDirectory);
      const activity = visualPreviewActivity(conversationSessionId, pending.submissionId, 'running', 'Mudar visual · OpenCode aceitou o pedido', 'Implementação isolada em andamento; mensagem e referências foram persistidas.');
      setActivitiesBySession((current) => ({ ...current, [key]: upsertVisualPreviewActivity(current[key] ?? [], activity) }));
      setMessages((current) => current.map((message) => message.id === pending.userMessageId
        ? { ...message, id: payload.userMessageId, requestId: payload.userMessageId, sessionId: conversationSessionId, deliveryState: 'accepted' }
        : message));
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
      if (!payload || typeof payload.conversationSessionId !== 'string' || typeof payload.directory !== 'string'
        || normalizedDirectory(payload.directory) !== normalizedDirectory(projectRef.current)) return;
      const pending = pendingVisualSubmissionRef.current;
      const conversationSessionId = payload.conversationSessionId;
      const sourceDirectory = projectRef.current;
      if (payload.state === 'accepted') {
        setVisualPreviewBusy(true);
        setExecutionStatus('reconnecting');
        if (payload.error) setExecutionError(`O pedido visual foi aceito e não foi repetido. ${payload.error}`);
        return;
      }
      if (pending?.previewId === payload.previewId && pending.conversationSessionId === conversationSessionId) {
        pending.complete();
        pendingVisualSubmissionRef.current = null;
      }
      if (activeInstanceRef.current !== 'project' || activeSessionRef.current !== conversationSessionId) return;
      visualExecutionAliasesRef.current.delete(payload.executionSessionId);
      setVisualPreviewBusy(false);
      setSending(false);
      setCanAbortSession(false);
      if (payload.state === 'failed' || !payload.record) {
        setExecutionStatus('failed');
        const error = payload.error ?? 'O pedido foi aceito, mas o OpenCode não confirmou uma resposta final. O pedido não foi reenviado.';
        setExecutionError(error);
        if (pending?.conversationSessionId === conversationSessionId) {
          updateVisualPreviewActivity(conversationSessionId, pending.submissionId, 'failed', 'Mudar visual · execução falhou', error);
        }
        setMessages((current) => current.map((message) => message.role === 'user' && message.requestId === payload.requestId
          ? { ...message, deliveryState: 'failed' }
          : message));
        return;
      }
      const record = payload.record;
      const reply = visualPreviewAssistantReply(record, conversationSessionId, new Date(record.generatedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }), record.generatedAt);
      if (reply) setMessages((current) => upsertChatMessage(current, reply));
      const userMessage = [...messagesRef.current].reverse().find((message) => message.role === 'user' && message.sessionId === conversationSessionId);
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
          record.screenshotError ?? record.changesError ?? 'Resposta do agente persistida; screenshot real disponível para revisão.');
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
    eventListenerReadyRef.current = Promise.all([listener, previewAcceptedListener, previewExecutionListener]).then(([unlistenRuntime, unlistenPreview, unlistenExecution]) => {
      if (cancelled) { unlistenRuntime(); unlistenPreview(); unlistenExecution(); }
    }).catch((reason: unknown) => {
      if (!cancelled) setExecutionError(friendlyError(reason));
    });
    return () => {
      cancelled = true;
      window.removeEventListener(ACTIVITY_STREAM_RECONNECT_EVENT, reconnectEventHandler);
      void listener.then((unlisten) => unlisten());
      void previewAcceptedListener.then((unlisten) => unlisten());
      void previewExecutionListener.then((unlisten) => unlisten());
    };
  }, []);

  const refreshProviders = useCallback(async (directory: string | null = project): Promise<string[]> => {
    if (!isTauri()) return [];
    try {
      const snapshot = await openCode.providerCatalog(directory);
      setConnectedProviders(snapshot.catalog.connected);
      setProviderAuthMethods(snapshot.authMethods);
      setProviderAccounts(snapshot.accounts);
      setProviders(snapshot.catalog.all);
      setDefaultModel((current) => current ?? snapshot.configured.default ?? null);
      return snapshot.catalog.connected;
    } catch (reason) { setError(friendlyError(reason)); throw reason; }
  }, [project]);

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
    if (activePersonalSession && inFlightSessionsRef.current.has(activePersonalSession)) {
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
    setPersonalConnection(catalog.connected.length > 0 ? 'connected' : 'disconnected');
    if (activePersonalSession) await openCode.personalWatchSession(activePersonalSession).catch(() => undefined);
    return catalog.connected;
  }, [refreshPersonalImageGeneratorCatalog]);

  const checkPersonalConnection = useCallback(async () => {
    if (!isTauri()) { setPersonalConnection('web_preview'); return; }
    setPersonalConnection('checking');
    try {
      const health = await openCode.personalHealth();
      setPersonalVersion(health.version);
      setPersonalEndpoint(health.endpoint);
      await refreshPersonalProviders();
      setPersonalConnection('connected');
    } catch (reason) {
      setPersonalConnection('error');
      setError(friendlyError(reason));
    }
  }, [refreshPersonalProviders]);

  const refreshPersonalSessions = useCallback(async () => {
    if (!isTauri()) return;
    const requestStartedAt = Date.now();
    try {
      const fetched = await openCode.personalSessions();
      if (activeInstanceRef.current !== 'personal') return;
      setPersonalSessions((current) => reconcileSessionsFromServer(fetched, current, requestStartedAt, instructionContextKey(true, '', null)));
    }
    catch (reason) {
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

  const checkConnection = useCallback(async (showChecking = true, startIfMissing = true) => {
    if (!isTauri()) {
      setVersion(null);
      setServerEndpoint(null);
      setOtherOpenCodeInstance(false);
      setConnection('web_preview');
      setError('Prévia web: integração OpenCode e recursos nativos ficam disponíveis na janela Normandy Desktop.');
      return;
    }
    if (showChecking) setConnection('checking');
    setError(null);
    try {
      // Load and apply the saved preference before health can start the managed server.
      const planningPreference = await openCode.structuredPlanningSettings();
      setStructuredPlanning(planningPreference);
      const health = await openCode.health(startIfMissing);
      setVersion(health.version); setServerEndpoint(health.endpoint); setOtherOpenCodeInstance(health.otherInstanceDetected); setConnection(health.healthy ? 'connected' : 'error');
      setStructuredPlanning(await openCode.structuredPlanningSettings());
      await refreshProviders();
    } catch (reason) { setServerEndpoint(null); setOtherOpenCodeInstance(false); setConnection('disconnected'); setError(friendlyError(reason)); }
  }, [refreshProviders]);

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
  }, []);

  useEffect(() => {
    if (isActivityVisualPreview || sessionMenuPreview || instructionsPreview || personalityPreview) return;
    let checking = false;
    let mounted = true;
    const refreshHealth = async (showChecking: boolean) => {
      if (checking || !mounted) return;
      checking = true;
      await checkConnection(showChecking, showChecking);
      checking = false;
    };
    void refreshHealth(true);
    const timer = window.setInterval(() => { void refreshHealth(false); }, 15000);
    return () => { mounted = false; window.clearInterval(timer); };
  }, [checkConnection, isActivityVisualPreview]);
  useEffect(() => {
    if (personalMode || !project || connection !== 'connected') return;
    void refreshSessions(project);
    const timer = window.setInterval(() => { void refreshSessions(project); }, 15_000);
    return () => window.clearInterval(timer);
  }, [project, connection, refreshSessions, personalMode, sessionStatusRefreshNonce]);
  useEffect(() => {
    if (!personalMode || !isTauri()) return;
    const timer = window.setInterval(() => { void refreshPersonalSessions(); }, 15_000);
    return () => window.clearInterval(timer);
  }, [personalMode, refreshPersonalSessions]);
  useEffect(() => {
    if (!personalMode || !isTauri() || personalityPreview || instructionsPreview || sessionMenuPreview || isActivityVisualPreview) return;
    let active = true;
    void checkPersonalConnection().then(() => { if (active) void refreshPersonalSessions(); });
    void refreshMirrorState().catch((reason: unknown) => { if (active) setMirrorLoadError(friendlyError(reason)); });
    void refreshLocalMirrorGeneratorStatus().catch(() => undefined);
    void refreshLocalMirrorVisionStatus().catch(() => undefined);
    return () => { active = false; };
  }, [personalMode, checkPersonalConnection, refreshPersonalSessions, refreshMirrorState, refreshLocalMirrorGeneratorStatus, refreshLocalMirrorVisionStatus, personalityPreview, instructionsPreview, sessionMenuPreview, isActivityVisualPreview]);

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
    if (activeId) {
      if (personalMode) void openCode.personalUnwatchSession(activeId).catch(() => undefined);
      else if (project) void openCode.unwatchSession(project, activeId).catch(() => undefined);
    }
  }, [project, personalMode]);

  async function chooseProject(targetSection: WorkspaceSection = 'project') {
    if (projectFinishStageIsRunning()) { setError('Aguarde a finalização de etapa terminar antes de trocar de projeto.'); return; }
    if (visualPreviewBusy) { setError('Aguarde a execução aceita de Mudar visual terminar ou reconciliar antes de trocar de projeto.'); return; }
    if (sending) { setError('Aguarde a execução atual terminar ou cancele-a antes de trocar de projeto.'); return; }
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
    const currentContext = { projectRoot, selectedWorktreeDirectory, personalMode, sessionId };
    const nextContext = applyProjectFolderSelection(currentContext, selected);
    if (nextContext === currentContext) return;
    if (sessionId) {
      if (personalMode) void openCode.personalUnwatchSession(sessionId).catch(() => undefined);
      else if (project) void openCode.unwatchSession(project, sessionId).catch(() => undefined);
    }
    activeSessionRef.current = null;
    setProjectRoot(nextContext.projectRoot);
    setSelectedWorktreeDirectory(nextContext.selectedWorktreeDirectory);
    setSessions([]);
    setPersonalMode(nextContext.personalMode);
    setSessionId(nextContext.sessionId);
    setMessages([]);
    setExecutionStatus('idle');
    setExecutionError(null);
    setCanAbortSession(false);
    setError(null);
    setActiveSection(targetSection);
  }

  async function selectProjectWorktreeDirectory(projectDirectory: string): Promise<void> {
    const switchRevision = ++worktreeSwitchRevisionRef.current;
    const switchProject = project;
    const stillCurrent = () => switchRevision === worktreeSwitchRevisionRef.current
      && projectRef.current === switchProject && !personalModeRef.current;
    const runningStatuses: SessionExecutionStatus[] = ['preparing', 'checking_session', 'waiting_model', 'running', 'running_tool', 'testing', 'awaiting_authorization', 'processing', 'cancelling', 'reconnecting'];
    if (!isTauri() || personalMode || !projectRoot) throw new Error('A seleção de worktree requer um projeto aberto na janela desktop.');
    if (projectFinishStageIsRunning() || sending || visualPreviewBusy || runningStatuses.includes(executionStatus) || (sessionId && isSessionRunning(sessionId)) || Boolean(visualPreviewState && !visualPreviewState.applied)) {
      throw new Error('A troca de worktree está bloqueada enquanto há uma execução ou prévia visual pendente.');
    }
    const localServer = await projectEnvironment.devServerStatus(project);
    if (!stillCurrent()) throw new Error('A seleção do projeto mudou durante a verificação; nenhuma worktree foi trocada.');
    if (localServer.state === 'starting' || localServer.state === 'running') {
      throw new Error('Encerre o servidor localhost gerenciado antes de trocar de worktree.');
    }
    const refreshed = await projectEnvironment.worktrees(project);
    if (!stillCurrent()) throw new Error('A seleção do projeto mudou durante a consulta ao Git; nenhuma worktree foi trocada.');
    const trusted = refreshed.worktrees.find((item) => normalizedDirectory(item.projectDirectory) === normalizedDirectory(projectDirectory));
    if (!trusted || trusted.prunable || trusted.locked || !trusted.projectDirectoryAvailable) throw new Error('A worktree deixou de estar disponível, não contém o subdiretório selecionado ou está bloqueada no Git; atualize o ambiente e tente novamente.');
    if (trusted.current) return;
    const currentWorktree = refreshed.worktrees.find((item) => item.current);
    if (currentWorktree && !confirmWorktreeSwitch(currentWorktree, trusted, (message) => window.confirm(message))) return;

    const oldProject = project;
    const oldSession = sessionId;
    if (oldSession) await openCode.unwatchSession(oldProject, oldSession);
    if (!stillCurrent()) throw new Error('A seleção mudou antes de concluir a troca; a sessão atual foi preservada.');
    if (oldProject) removeStoredVisualPreviewContext(oldProject, oldSession);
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
    if (visualPreviewBusy) { setError('Aguarde a execução aceita de Mudar visual terminar ou reconciliar antes de trocar de modo.'); return; }
    if (sending) { setError('Aguarde a execução atual terminar ou cancele-a antes de trocar de modo.'); return; }
    if (sessionId) void (personalMode ? openCode.personalUnwatchSession(sessionId) : project ? openCode.unwatchSession(project, sessionId) : Promise.resolve()).catch(() => undefined);
    activeSessionRef.current = null;
    setPersonalMode(true); setSessionId(null); setMessages([]); setExecutionStatus('idle'); setExecutionError(null); setError(null);
  }

  function enterProjectMode() {
    if (projectFinishStageIsRunning()) { setError('Aguarde a finalização de etapa terminar antes de trocar de modo.'); return; }
    if (visualPreviewBusy) { setError('Aguarde a execução aceita de Mudar visual terminar ou reconciliar antes de trocar de modo.'); return; }
    if (sending) { setError('Aguarde a execução atual terminar ou cancele-a antes de trocar de modo.'); return; }
    if (personalMode) void chooseProject('project');
  }

  function navigateWorkspace(section: WorkspaceSection) {
    if ((section === 'project' || section === 'models3d') && personalMode) {
      if (sending || visualPreviewBusy || projectFinishStageIsRunning()) {
        setError('Aguarde a operação atual terminar antes de abrir um workspace de projeto.');
        return;
      }
      if (!project) {
        void chooseProject(section);
        return;
      }
      enterProjectMode();
    }
    if (section === 'mirror') {
      if (settingsOpen) setSettingsOpen(false);
      if (!personalMode) {
        if (sending || visualPreviewBusy || projectFinishStageIsRunning()) {
          setError('Aguarde a operação atual terminar antes de abrir o Espelho Vivo.');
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

  async function refreshTaskConclusions(targetSessionId: string, personal: boolean, directory: string): Promise<{ messages: unknown[]; activityHistory: OpenCodeRuntimeEvent[] }> {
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

  async function refreshInstructionContext(targetSessionId: string | null, personal: boolean, directory: string, observedAgent?: ReturnType<typeof instructionAgentEvidenceFromHistory>): Promise<void> {
    const request = ++instructionStatusRequestRef.current;
    const contextKey = instructionContextKey(personal, directory, targetSessionId);
    if (!isTauri()) { setInstructionContextStatus(null); return; }
    if (!personal && !directory) { setInstructionContextStatus(null); return; }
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
        visualExecutionAliasesRef.current.set(conversation.executionSessionId, {
          conversationSessionId: conversation.conversationSessionId,
          sourceSessionId: conversation.sourceSessionId,
          sourceDirectory: alias.sourceDirectory,
          executionDirectory: conversation.executionDirectory,
          previewId: conversation.previewId,
          submissionId: conversation.submissionId,
          requestId: conversation.requestId,
        });
      } else {
        visualExecutionAliasesRef.current.delete(conversation.executionSessionId);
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
    if (visualPreviewBusy && activeSessionRef.current !== id) { setError('Aguarde a execução visual aceita terminar ou reconciliar antes de trocar de sessão.'); return; }
    if (sending && activeSessionRef.current !== id) { setError('Aguarde a execução atual terminar ou cancele-a antes de trocar de sessão.'); return; }
    const loadingInstance = personalMode ? 'personal' : 'project';
    const loadingProject = project;
    const stillLoadingSelection = () => activeSessionRef.current === id
      && activeInstanceRef.current === loadingInstance
      && (personalMode || projectRef.current === loadingProject);
    const previousSessionId = activeSessionRef.current;
    const previousInstance = activeInstanceRef.current;
    const previousDirectory = projectRef.current;
    const reloadingCurrentContext = previousSessionId === id && previousInstance === loadingInstance
      && (loadingInstance === 'personal' || previousDirectory === loadingProject);
    if (previousSessionId && (previousSessionId !== id || previousInstance !== loadingInstance
      || (loadingInstance === 'project' && previousDirectory !== loadingProject))) {
      if (previousInstance === 'personal') void openCode.personalUnwatchSession(previousSessionId).catch(() => undefined);
      else if (previousDirectory) void openCode.unwatchSession(previousDirectory, previousSessionId).catch(() => undefined);
    }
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
      if (!stillLoadingSelection()) return;
      const visualMessages = await visualPreviewMessagesFromHistory(visualConversations);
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
          visualExecutionAliasesRef.current.set(conversation.executionSessionId, {
            conversationSessionId: conversation.conversationSessionId,
            sourceSessionId: conversation.sourceSessionId,
            sourceDirectory: project,
            executionDirectory: conversation.executionDirectory,
            previewId: conversation.previewId,
            submissionId: conversation.submissionId,
            requestId: conversation.requestId,
          });
        } else {
          visualExecutionAliasesRef.current.delete(conversation.executionSessionId);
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
      if (!stillLoadingSelection()) return;
      const activityKey = sessionActivityKey(personalMode ? 'personal' : 'project', id, project);
      setActivityDismissalsBySession((current) => ({ ...current, [activityKey]: activityDismissals }));
      const lastModelMessage = [...history].reverse().find((entry) => {
        if (!entry || typeof entry !== 'object') return false;
        const model = (entry as { info?: { model?: { providerID?: string; modelID?: string } } }).info?.model;
        return Boolean(model?.providerID && model.modelID);
      }) as { info?: { model?: { providerID?: string; modelID?: string; variant?: string } } } | undefined;
      const restoredModel = lastModelMessage?.info?.model;
      if (restoredModel?.providerID && restoredModel.modelID) {
        const selection = { providerID: restoredModel.providerID, modelID: restoredModel.modelID, ...(restoredModel.variant ? { variant: restoredModel.variant } : {}) };
        if (personalMode) setPersonalSelectedModels((current) => ({ ...current, [id]: selection }));
        else setSelectedModels((current) => ({ ...current, [id]: selection }));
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
      const stepFailure = resolvedTaskProgress.steps.some((step) => step.status === 'failed');
      const stepInterruption = resolvedTaskProgress.steps.some((step) => step.status === 'interrupted');
       setExecutionStatus(visualConversationLoadError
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
          : sessionOutcome === 'interrupted' || stepInterruption
            ? 'interrupted'
            : sessionOutcome === 'succeeded'
              ? 'completed'
            : sessionActive === false
              ? 'idle'
              : 'checking_session');
       setCanAbortSession(sessionActive === true || activeVisualConversations.length > 0);
       if (unconfirmedVisualConversations.length > 0) setExecutionError('Há um pedido Mudar visual aceito cujo estado não pôde ser confirmado. Nenhuma nova tarefa será enviada até a reconciliação com o OpenCode.');
       else if (visualConversationLoadError) setExecutionError(visualConversationLoadError);
       else if (assetLinkWarning) setExecutionError(`A solicitação e a resposta foram preservadas, mas a associação histórica de um Asset falhou: ${assetLinkWarning}`);
       else if (sessionActive === null) setExecutionError('O histórico foi carregado, mas não foi possível confirmar se a sessão ainda está ativa. O envio permanecerá bloqueado até a próxima verificação.');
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
    const session = (personalMode ? personalSessions : sessions).find((item) => item.id === id);
    return isSessionExecutionMutationLocked(session);
  }

  function getSessionDisplayStatus(id: string): OpenCodeSessionDisplayState {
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
  ): Promise<ProjectVisualAnalysis> => {
    if (!isTauri()) throw new Error('A análise Qwen local requer a janela Tauri.');
    if (personalMode || !project) throw new Error('A análise Qwen genérica está disponível somente em uma sessão de projeto.');
    if (!sessionId) throw new Error('Selecione ou crie uma sessão do projeto antes de analisar imagens.');
    const requestProject = project;
    const requestSessionId = sessionId;
    const analysis = await openCode.runProjectVisualAnalysis(requestProject, requestSessionId, analysisId, sourceKind, attachments);
    const currentScope = visualAnalysisScopeRef.current;
    if (currentScope.project !== requestProject || currentScope.sessionId !== requestSessionId || currentScope.personalMode) {
      throw new Error('O projeto ou a sessão mudou durante a análise; o resultado ficou salvo somente no contexto de origem.');
    }
    return analysis;
  }, [personalMode, project, sessionId]);

  const loadProjectVisualAnalyses = useCallback(async (): Promise<ProjectVisualAnalysis[]> => {
    if (!isTauri() || personalMode || !project || !sessionId) return [];
    const requestProject = project;
    const requestSessionId = sessionId;
    const analyses = await openCode.projectVisualAnalyses(requestProject, requestSessionId);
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
    const analysis = await analyzeProjectVisual([screenshot], 'screenshot', analysisId);
    const currentScope = visualAnalysisScopeRef.current;
    if (currentScope.personalMode || currentScope.project !== project || currentScope.sessionId !== sessionId || visibleVisualPreviewRef.current?.previewId !== preview.previewId) {
      throw new Error('O projeto, a sessão ou a screenshot mudou durante a análise; o resultado ficou salvo somente no contexto de origem.');
    }
    setPreparedProjectVisualAnalysis({ analysis, attachments: [screenshot] });
    setVisualPreviewDraft('Revise as observações da análise visual local Qwen anexada e use-as como evidência auxiliar, conferindo os pixels da screenshot.');
    return analysis;
  }, [analyzeProjectVisual, personalMode, project, sessionId, visualPreview?.previewId]);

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

  function updateVisualPreviewActivity(sourceSessionId: string | null, submissionId: string, status: SessionActivity['status'], title: string, detail: string) {
    if (!sourceSessionId) return;
    const key = sessionActivityKey('project', sourceSessionId, project);
    const activity = visualPreviewActivity(sourceSessionId, submissionId, status, title, detail);
    setActivitiesBySession((current) => ({
      ...current,
      [key]: upsertVisualPreviewActivity(current[key] ?? [], activity),
    }));
  }

  async function sendMessage(
    text: string,
    attachments: ChatAttachment[],
    onCompleted?: (response: CompletedConversationResponse) => Promise<void>,
    onSubmitted?: () => void,
    requestWorkMode: ChatWorkMode = 'general',
    visualAnalysis?: ProjectVisualAnalysis | null,
    visualTargetRoute?: string,
  ): Promise<boolean> {
    if (projectFinishStageIsRunning()) {
      setExecutionError('Aguarde a finalização de etapa terminar antes de iniciar outra tarefa.');
      return false;
    }
    if (visualPreviewBusy) {
      setExecutionError('A Prévia Visual ainda está reconciliando a execução aceita. Aguarde; a tarefa não será reenviada.');
      return false;
    }
    if (requestWorkMode === 'visual') {
      const routeError = visualTargetRouteError(visualTargetRoute ?? '');
      if (routeError) { setError(routeError); return false; }
    }
    const releaseSendGate = sendGateRef.current.acquire();
    if (!releaseSendGate) {
      setExecutionError('Já existe um envio em andamento nesta janela. A nova tentativa não foi enviada.');
      return false;
    }
    const requestProjectAtSubmission = project;
    const worktreeAssetLockId = `visual-asset-send:${crypto.randomUUID()}`;
    const visualProjectAssetRequested = requestWorkMode === 'visual' && attachments.some((attachment) => attachment.visualAssetIntent === 'use_in_project');
    let worktreeAssetLockHeld = visualProjectAssetRequested;
    let sendGateReleased = false;
    if (worktreeAssetLockHeld) publishProjectWorktreeSwitchOperationLock(worktreeAssetLockId, true);
    const releaseSend = () => {
      if (sendGateReleased) return;
      sendGateReleased = true;
      if (worktreeAssetLockHeld) {
        worktreeAssetLockHeld = false;
        publishProjectWorktreeSwitchOperationLock(worktreeAssetLockId, false);
      }
      releaseSendGate();
    };
    if (visualProjectAssetRequested && (!isTauri() || personalMode || !requestProjectAtSubmission)) {
      releaseSend();
      setError('“Usar no projeto” exige uma worktree de projeto ativa na janela Normandy Desktop. Nenhuma imagem foi enviada ou substituída.');
      return false;
    }
    const requestModel: ModelSelection | null = selectedModel;
    let submissionAcknowledged = false;
    let optimisticUserMessageId: string | null = null;
    let visualCapture: { directory: string; page: string; date: string; route: string; serverUrl: string; interactiveAuthAuthorized: boolean } | null = null;
    const acknowledgeSubmission = () => {
      if (submissionAcknowledged) return;
      submissionAcknowledged = true;
      onSubmitted?.();
    };
    if (visualAnalysis && (personalMode || !project || visualAnalysis.sessionId !== (sessionId ?? activeSessionRef.current))) {
      releaseSend();
      setError('A análise visual local pertence a outro projeto ou sessão. Refaça-a no contexto atual antes de enviar.');
      return false;
    }
    if (visualAnalysis && !isTauri()) {
      releaseSend();
      setError('A análise visual local só pode ser transmitida pela janela Tauri.');
      return false;
    }
    const visibleRequestText = visualAnalysisDisplayText(text, visualAnalysis);
    let modelRequestText = requestTextForWorkMode(requestWorkMode, visibleRequestText);
    if (!personalMode && !project) { releaseSend(); setError('Selecione uma pasta de projeto antes de conversar.'); return false; }
    if (personalMode && (personalConnection !== 'connected' || personalConnectedProviders.length === 0)) { releaseSend(); setError('Conecte um provedor no perfil pessoal antes de enviar. As credenciais dos projetos não são compartilhadas.'); return false; }
    if (personalMode) {
      const modelConfigured = requestModel && personalProviders.some((provider) => provider.id === requestModel.providerID && Object.prototype.hasOwnProperty.call(provider.models ?? {}, requestModel.modelID));
      if (!modelConfigured) {
        releaseSend();
        setError('O modelo selecionado não está configurado no perfil pessoal. Escolha um modelo disponível para esta conversa.');
        return false;
      }
    }
    if (personalMode && attachments.some((attachment) => attachment.mime.startsWith('image/'))
      && (!requestModel || !modelSupportsAttachments(requestModel.providerID, requestModel.modelID, personalProviders, true))) {
      releaseSend();
      setError('O modelo pessoal selecionado não confirma suporte visual. Nenhuma análise do retrato foi enviada.');
      return false;
    }
    const storedPreviewContext = !personalMode && project ? readVisualPreviewContext(project, sessionId) : null;
    const pendingPreviewState = requestWorkMode !== 'visual' && !personalMode && isTauri() && visualPreviewState && !visualPreviewState.applied
      && isCurrentVisualPreviewContext(storedPreviewContext, visualPreviewState.contextSessionId)
      ? visualPreviewState
      : null;
    const pendingVisualPreview = requiresVisualPreview(requestWorkMode) ? pendingPreviewState : null;
    if (pendingPreviewState && isTauri() && isApprovalBypassRequest(text)) {
      releaseSend();
      setError(requestWorkMode === 'visual'
        ? 'Use “Aplicar mudanças” na prévia visual para liberar exatamente a versão aprovada.'
        : 'Há uma Prévia Visual pendente. Abra Mudar visual para revisá-la; nenhuma mensagem de chat pode aprová-la.');
      return false;
    }
    const continuePendingPreview = Boolean(pendingVisualPreview);
    const matchingTaskReferences = continuePendingPreview
      && visualTaskReferences?.directory === project
      && visualTaskReferences.sourceSessionId === sessionId
      && visualTaskReferences.contextSessionId === pendingVisualPreview?.contextSessionId
      ? visualTaskReferences.attachments
      : null;
    const recoveredTaskReferences = continuePendingPreview && pendingVisualPreview
      ? [...messages].reverse().find((message) => message.role === 'user'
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
      setError(`A tarefa Mudar visual pode usar até ${MAX_ATTACHMENT_COUNT} imagens e ${Math.round(MAX_ATTACHMENT_TOTAL_BYTES / (1024 * 1024))} MiB no total, incluindo referências existentes. Reduza a seleção; nenhum arquivo foi lido ou enviado.`);
      return false;
    }
    let assetLibraryDirectory = '';
    if (!personalMode && project) {
      assetLibraryDirectory = projectAssetDirectoryFor(project) ?? '';
      if (!assetLibraryDirectory) {
        try {
          const environment = await projectEnvironment.worktrees(project);
          assetLibraryDirectory = environment.repositoryRoot;
          rememberProjectAssetDirectory(project, assetLibraryDirectory);
        } catch (reason) {
          releaseSend();
          setError(`Não foi possível validar a raiz estável do repositório para associar os anexos: ${friendlyError(reason)}`);
          return false;
        }
      }
    }
    if (worktreeAssetLockHeld && (!requestProjectAtSubmission || projectRef.current !== requestProjectAtSubmission)) {
      releaseSend();
      setError('A worktree ativa mudou antes de preparar a imagem escolhida. Selecione novamente a worktree e a imagem; nenhum arquivo alternativo será usado.');
      return false;
    }
    let outgoingAttachments = attachmentsToResolve;
    if (isTauri()) {
      try {
        outgoingAttachments = await resolveOutgoingAssets({ directory: personalMode ? project : assetLibraryDirectory, personal: personalMode }, attachmentsToResolve);
      } catch (reason) {
        releaseSend();
        setError(`O anexo original não pôde ser disponibilizado com segurança: ${friendlyError(reason)}`);
        return false;
      }
    }
    if (requestWorkMode === 'visual' && (outgoingAttachments.length > MAX_ATTACHMENT_COUNT
      || outgoingAttachments.reduce((sum, attachment) => sum + attachment.size, 0) > MAX_ATTACHMENT_TOTAL_BYTES)) {
      releaseSend();
      setError(`A tarefa Mudar visual pode usar até ${MAX_ATTACHMENT_COUNT} imagens e ${Math.round(MAX_ATTACHMENT_TOTAL_BYTES / (1024 * 1024))} MiB no total, incluindo as referências já vinculadas. Reduza as novas imagens; nenhuma mensagem ou imagem foi enviada.`);
      return false;
    }
    let projectAssetFile: ProjectVisualAssetSelection | null = null;
    if (requestWorkMode === 'visual' && !personalMode && isTauri()) {
      const exportSelection = selectVisualAssetsForExport(attachments);
      if (exportSelection.kind === 'missing') {
        releaseSend();
        setError('A imagem marcada “Usar no projeto” não tem um assetId/SHA-256 válido em Assets do Projeto. Reanexe ou escolha “Referência visual”; nenhum arquivo alternativo será usado.');
        return false;
      }
      if (exportSelection.kind === 'ambiguous') {
        releaseSend();
        setError(`Há ${exportSelection.count} imagens marcadas “Usar no projeto”. Marque somente uma; imagens não serão escolhidas por nome, histórico ou data.`);
        return false;
      }
      if (exportSelection.kind === 'selected') {
        try {
          const attachment = exportSelection.attachment;
          if (!project || !assetLibraryDirectory || !attachment.assetId) throw new Error('O projeto/worktree ativa e o asset original não estão disponíveis.');
          if (projectRef.current !== requestProjectAtSubmission || normalizedDirectory(project) !== normalizedDirectory(requestProjectAtSubmission)) {
            throw new Error('A worktree mudou durante o preparo. Atualize a seleção; nenhuma imagem substituta será usada.');
          }
          const copied = await projectAssets.exportToWorktree(
            { directory: assetLibraryDirectory, personal: false }, requestProjectAtSubmission, attachment.assetId, null,
          );
          if (copied.assetId !== attachment.assetId || copied.sha256 !== attachment.assetId || !copied.path) {
            throw new Error('A cópia retornada não corresponde exatamente ao asset escolhido.');
          }
          projectAssetFile = {
            attachmentId: attachment.id, assetId: attachment.assetId, sha256: copied.sha256,
            path: copied.path, relativePath: copied.relativePath,
          };
          modelRequestText += visualAssetProjectInstruction(projectAssetFile);
        } catch (reason) {
          releaseSend();
          setError(`Não foi possível copiar e verificar a imagem escolhida na worktree ativa: ${friendlyError(reason)}. Nenhum outro arquivo será usado.`);
          return false;
        }
      }
    }
    if (!personalMode && isTauri() && requiresVisualPreview(requestWorkMode)) {
      if (!continuePendingPreview) {
        setVisualPreview(null);
        setVisualPreviewHistory([]);
        setVisualPreviewClosed(false);
        if (project) removeStoredVisualPreviewContext(project, sessionId);
      }
      setError(null);
      setExecutionError(null);
      setSending(true);
      setCanAbortSession(false);
      setExecutionStatus('preparing');
      const startedAt = Date.now();
      const requestProject = project;
      const requestSessionId = sessionId;
      const submissionId = `visual-submit-${crypto.randomUUID()}`;
      const contextSessionId = visualPreviewContextId(continuePendingPreview, pendingVisualPreview);
      const time = new Date(startedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
      const userMessage: ChatMessage = { id: crypto.randomUUID(), sessionId: requestSessionId ?? undefined, role: 'user', text: visibleRequestText, attachments: outgoingAttachments, workMode: requestWorkMode, time, timestamp: startedAt, final: true, deliveryState: 'pending' };
      optimisticUserMessageId = userMessage.id;
      setMessages((current) => [...current, userMessage]);
      pendingVisualSubmissionRef.current = {
        submissionId,
        sourceSessionId: requestSessionId,
        conversationSessionId: requestSessionId,
        sourceDirectory: requestProject,
        contextSessionId,
        userMessageId: userMessage.id,
        accepted: false,
        acknowledge: acknowledgeSubmission,
        complete: () => { releaseSend(); setSending(false); },
      };
      let visualExecutionStillActive = false;
      updateVisualPreviewActivity(requestSessionId, submissionId, 'running', 'Mudar visual · preparando', 'Validando a referência original e preparando o staging do projeto.');
      try {
        await eventListenerReadyRef.current;
        const record = await openCode.visualPreviewGenerate(requestProject, contextSessionId, modelRequestText, requestModel, outgoingAttachments, requestSessionId, visualAnalysis?.analysisId ?? null, submissionId, assetLibraryDirectory, projectAssetFile);
        const pending = pendingVisualSubmissionRef.current;
        const conversationSessionId = pending?.submissionId === submissionId
          ? pending.conversationSessionId ?? requestSessionId
          : requestSessionId;
        acknowledgeSubmission();
        pendingVisualSubmissionRef.current = null;
        if (projectRef.current !== requestProject || activeSessionRef.current !== conversationSessionId || activeInstanceRef.current !== 'project') {
          return true;
        }
        const assistantReply = visualPreviewAssistantReply(record, conversationSessionId, time, Date.now());
        if (assistantReply) setMessages((current) => upsertChatMessage(current, assistantReply));
        const noVerifiedChanges = record.changesStatus === 'noChanges'
          || (record.changesStatus !== 'unavailable' && record.changes.length === 0);
        if (noVerifiedChanges) {
          updateVisualPreviewActivity(conversationSessionId, submissionId, 'completed', 'Mudar visual · sem alterações', 'Nenhuma alteração verificável; screenshot dispensada. A resposta está no chat.');
          setVisualPreview(null);
          setVisualPreviewHistory([]);
          setVisualPreviewClosed(true);
          removeStoredVisualPreviewContext(requestProject, conversationSessionId);
          setVisualTaskReferences(null);
          setExecutionStatus('completed');
          setError(assistantReply
            ? 'Resposta exibida no chat. Nenhuma alteração verificável foi produzida, então a screenshot de revisão não foi executada. Use Analisar visual para pedidos apenas descritivos.'
            : 'O OpenCode não retornou resposta textual nem alterações verificáveis; a screenshot de revisão não foi executada.');
          return true;
        }
        const taskReferences = outgoingAttachments.filter((attachment) => attachment.mime.startsWith('image/')
          && (attachment.usage === 'visual_reference' || attachment.role !== null));
        setVisualTaskReferences({ directory: requestProject, sourceSessionId: conversationSessionId, contextSessionId: record.contextSessionId, attachments: taskReferences });
        const screenshotVerified = record.screenshotKind === 'real' && !record.screenshotError;
        const changesVerified = record.changesStatus !== 'unavailable' && record.changes.length > 0;
        updateVisualPreviewActivity(conversationSessionId, submissionId,
          screenshotVerified && changesVerified ? 'completed' : 'failed',
          screenshotVerified ? changesVerified ? 'Mudar visual · prévia pronta' : 'Mudar visual · contagem indisponível' : 'Mudar visual · captura falhou',
          screenshotVerified && changesVerified
            ? 'Resposta do agente recebida; screenshot real disponível para revisão e aprovação manual.'
            : `${record.screenshotError ?? record.changesError ?? 'A captura ou a contagem de alterações não pôde ser validada.'} A resposta pública do agente permanece no chat.`);
        if (!assistantReply) setError('O OpenCode concluiu o pedido visual sem retornar texto público. Consulte a Prévia Visual para ver o estado do staging e os erros de captura.');
        const previewWithReferences: VisualPreviewRecord = { ...record, referenceAttachments: taskReferences };
        setVisualPreview(previewWithReferences);
        setVisualPreviewHistory((current) => continuePendingPreview
          ? [...current.filter((item) => item.previewId !== record.previewId), previewWithReferences]
          : [previewWithReferences]);
        setVisualPreviewClosed(false);
        setExecutionStatus('completed');
        return true;
      } catch (reason) {
        const reasonText = friendlyError(reason);
        const pending = pendingVisualSubmissionRef.current;
        const conversationSessionId = pending?.submissionId === submissionId
          ? pending.conversationSessionId ?? requestSessionId
          : requestSessionId;
        const requestWasAccepted = submissionAcknowledged || pending?.accepted === true || reasonText.startsWith('OPENCODE_PROMPT_ACCEPTED:');
        if (requestWasAccepted) acknowledgeSubmission();
        else if (optimisticUserMessageId) setMessages((current) => current.filter((message) => message.id !== optimisticUserMessageId));
        const activeExecution = pending?.executionSessionId
          ? await openCode.sessionIsActive(requestProject, pending.executionSessionId).catch(() => null)
          : requestWasAccepted ? null : false;
        if (requestWasAccepted && activeExecution !== false) {
          visualExecutionStillActive = true;
          setVisualPreviewBusy(true);
          setExecutionStatus(activeExecution === true ? 'running' : 'reconnecting');
          setExecutionError(`O OpenCode aceitou o pedido. A conexão ou a espera foi interrompida; nenhuma tarefa foi reenviada. ${reasonText.replace(/^OPENCODE_PROMPT_ACCEPTED:/, '')}`);
          updateVisualPreviewActivity(conversationSessionId, submissionId, 'running', 'Mudar visual · execução aceita', 'O OpenCode ainda pode estar executando. Reconecte para acompanhar ou selecione a sessão para reconciliar o histórico.');
          pendingVisualSubmissionRef.current = null;
          return true;
        }
        let recoveredAcceptedState: VisualPreviewConversation['state'] | undefined;
        if (requestWasAccepted) {
          const recovered = await openCode.visualPreviewConversations(requestProject, conversationSessionId).catch(() => []);
          const recoveredMessages = await visualPreviewMessagesFromHistory(recovered);
          if (recoveredMessages.length > 0) setMessages((current) => reconcileConversationHistory(current, recoveredMessages));
          const conversation = recovered.find((item) => item.previewId === pending?.previewId || item.submissionId === pending?.submissionId);
          recoveredAcceptedState = conversation?.state;
          setMessages((current) => current.map((message) => message.role === 'user' && message.requestId === pending?.userMessageId
            ? { ...message, deliveryState: conversation?.state === 'completed' ? 'completed' : 'failed' }
            : message));
          if (conversation?.state === 'completed' || conversation?.state === 'processing') setExecutionStatus(conversation.state === 'processing' ? 'processing' : 'completed');
          else if (conversation?.state === 'interrupted') setExecutionStatus('interrupted');
          else setExecutionStatus('failed');
        }
        updateVisualPreviewActivity(conversationSessionId, submissionId,
          recoveredAcceptedState === 'completed' || recoveredAcceptedState === 'processing' ? 'completed' : 'failed',
          recoveredAcceptedState === 'completed' ? 'Mudar visual · resposta reconciliada' : recoveredAcceptedState === 'processing' ? 'Mudar visual · captura em processamento' : 'Mudar visual · envio falhou',
          recoveredAcceptedState === 'completed' || recoveredAcceptedState === 'processing'
            ? 'A mensagem e a resposta foram recuperadas do recibo e do histórico OpenCode; o prompt não foi reenviado.'
            : reasonText.replace(/^OPENCODE_PROMPT_ACCEPTED:/, ''));
        pendingVisualSubmissionRef.current = null;
        if (projectRef.current !== requestProject || activeSessionRef.current !== conversationSessionId || activeInstanceRef.current !== 'project') {
          return requestWasAccepted;
        }
        if (recoveredAcceptedState !== 'completed' && recoveredAcceptedState !== 'processing') setExecutionStatus('failed');
        const errorText = reasonText.replace(/^OPENCODE_PROMPT_ACCEPTED:/, '');
        setError(recoveredAcceptedState === 'completed' || recoveredAcceptedState === 'processing'
          ? `A tarefa aceita foi reconciliada. A prévia pode exigir captura adicional: ${errorText}`
          : `Não foi possível gerar a prévia visual: ${errorText}`);
        return requestWasAccepted;
      } finally {
        if (pendingVisualSubmissionRef.current?.submissionId === submissionId) pendingVisualSubmissionRef.current = null;
        releaseSend();
        setSending(false);
        if (!visualExecutionStillActive) setVisualPreviewBusy(false);
      }
    }
    if (!personalMode && isTauri() && requestWorkMode === 'general') {
      setVisualPreview(null);
      setVisualPreviewClosed(true);
      if (project) removeStoredVisualPreviewContext(project, sessionId);
      setVisualPreviewDraft(null);
      setVisualTaskReferences(null);
    }
    const existingSession = activeSessionRef.current;
    const taskProgressKeyForAttempt = existingSession
      ? sessionActivityKey(personalMode ? 'personal' : 'project', existingSession, project)
      : null;
    const previousTaskProgress = taskProgressKeyForAttempt ? taskProgressBySession[taskProgressKeyForAttempt] : undefined;
    const continuingTask = Boolean(existingSession && text.trim() === CONTINUATION_PROMPT && previousTaskProgress?.steps.length);
    if (existingSession && isTauri()) {
      try {
        const sessionStatusCheckedAt = Date.now();
        const active = personalMode
          ? await openCode.personalSessionIsActive(existingSession)
          : await openCode.sessionIsActive(project, existingSession);
        if (personalMode) setPersonalSessions((current) => updateSessionActiveFromQuery(current, existingSession, active, sessionStatusCheckedAt));
        else setSessions((current) => updateSessionActiveFromQuery(current, existingSession, active, sessionStatusCheckedAt));
        if (active) {
          releaseSend();
          setExecutionStatus('running');
          setExecutionError('O OpenCode ainda informa esta sessão como ativa. Nenhuma nova mensagem foi enviada; aguarde ou interrompa a execução atual.');
          setCanAbortSession(true);
          return false;
        }
      } catch (reason) {
        releaseSend();
        setExecutionError(`Não foi possível verificar o estado da sessão; o envio foi bloqueado para evitar duplicação. ${friendlyError(reason)}`);
        return false;
      }
    }
    const taskProgressSince = Date.now();
    if (existingSession) {
      const progressKey = sessionActivityKey(personalMode ? 'personal' : 'project', existingSession, project);
      taskProgressRequestLifecycleRef.current.set(progressKey, { startedAt: taskProgressSince });
      setTaskProgressBySession((current) => continuingTask
        ? continueTaskProgressForSession(current, progressKey, taskProgressSince)
        : resetTaskProgressForSession(current, progressKey, text, taskProgressSince));
    }
    setError(null); setSending(true);
    setExecutionError(null);
    setExecutionStatus('preparing');
    let activeSession = activeSessionRef.current;
    let backendSessionStillActive: boolean | null = false;
    try {
      await eventListenerReadyRef.current;
      if (!activeSession) {
        const created = personalMode ? await openCode.personalCreateSession() : await openCode.createSession(project);
        activeSession = created.id;
        activeSessionRef.current = created.id;
        setSessionId(created.id);
        const progressKey = sessionActivityKey(personalMode ? 'personal' : 'project', created.id, project);
        taskProgressRequestLifecycleRef.current.set(progressKey, { startedAt: taskProgressSince });
        setActivitiesBySession((current) => ({ ...current, [progressKey]: [] }));
        setTaskProgressBySession((current) => resetTaskProgressForSession(current, progressKey, text, taskProgressSince));
      }
      failedSessionsRef.current.delete(activeSession);
      interruptedSessionsRef.current.delete(activeSession);
      sessionFailureMessagesRef.current.delete(activeSession);
      if (personalMode) await openCode.personalWatchSession(activeSession);
      else await openCode.watchSession(project, activeSession);
      await refreshInstructionContext(activeSession, personalMode, project);
      const userMessage: ChatMessage = { id: crypto.randomUUID(), sessionId: activeSession, role: 'user', text: visibleRequestText, attachments: outgoingAttachments, workMode: requestWorkMode, time: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }), timestamp: taskProgressSince, final: true };
      optimisticUserMessageId = userMessage.id;
      setMessages((current) => [...current, userMessage]);
      pendingChatSubmissionRef.current = { sessionId: activeSession, acknowledge: acknowledgeSubmission };
      inFlightSessionsRef.current.add(activeSession);
      setCanAbortSession(true);
      setExecutionStatus('waiting_model');
      if (requestWorkMode === 'visual' && !personalMode && isTauri()) {
        try {
          const snapshot = await projectEnvironment.worktrees(project);
          const activeWorktree = snapshot.worktrees.find((worktree) => worktree.current);
          if (!activeWorktree) throw new Error('A worktree ativa não foi identificada; a implementação seguirá sem captura.');
           const promptOrigin = visualLoopbackOriginFromPrompt(text);
           if (promptOrigin.kind === 'ambiguous') throw new Error('O pedido contém mais de uma origem localhost. Selecione uma única URL no campo Servidor local antes de enviar.');
           const selectedLocalhostUrl = promptOrigin.kind === 'selected'
             ? `${promptOrigin.origin}/`
             : projectLocalhostUrlFor(activeWorktree.path);
          const server = selectedLocalhostUrl
            ? await projectEnvironment.connectLocalhost(project, selectedLocalhostUrl)
            : await projectEnvironment.devServerStatus(project);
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
           modelRequestText += `\n\n${visualDevelopmentContext(activeWorktree.path, project, server, captureRoute)}`;
          const beforeCapture = { directory: activeWorktree.path, page: visualScreenshotPage(captureRoute), date: visualScreenshotDate(), route: captureRoute, serverUrl: server.url, interactiveAuthAuthorized: false };
          visualCapture = beforeCapture;
          beforeCapture.interactiveAuthAuthorized = await captureProjectScreenshot(beforeCapture.directory, beforeCapture.serverUrl, beforeCapture.route, beforeCapture.page, beforeCapture.date, 'antes');
        } catch (reason) {
          visualCapture = null;
          setError(`Screenshot ANTES indisponível: ${friendlyError(reason)} A implementação continuará normalmente.`);
        }
      }
      const responsePromise = personalMode
        ? openCode.personalSend(activeSession, modelRequestText, requestModel, outgoingAttachments)
        : openCode.send(project, activeSession, modelRequestText, selectedModel, outgoingAttachments, visualAnalysis?.analysisId ?? null, assetLibraryDirectory);
      const response = await responsePromise;
      if (requestWorkMode === 'visual' && visualCapture && project) {
        try {
          await captureProjectScreenshot(visualCapture.directory, visualCapture.serverUrl, visualCapture.route, visualCapture.page, visualCapture.date, 'depois', visualCapture.interactiveAuthAuthorized);
          await projectEnvironment.compareScreenshots(visualCapture.directory, visualCapture.page, visualCapture.date);
          window.dispatchEvent(new CustomEvent('normandy:project-screenshots-updated', { detail: project }));
        } catch (reason) {
          setError(`Screenshot DEPOIS/comparação indisponível: ${friendlyError(reason)} A resposta do agente foi preservada.`);
        }
      }
      // Release the request slot once OpenCode confirms its response so local completion
      // callbacks can deliberately start a follow-up request in the same session.
      releaseSend();
      acknowledgeSubmission();
      if (pendingChatSubmissionRef.current?.sessionId === activeSession) pendingChatSubmissionRef.current = null;
      const data = response as { info?: { id?: string; parentID?: string; sessionID?: string }; parts?: Array<{ type?: string; text?: string }>; attachments?: unknown };
      const receivedSessionId = data.info?.sessionID ?? activeSession;
      const acceptedRequestId = data.info?.parentID;
      if (acceptedRequestId) {
        const progressKey = sessionActivityKey(personalMode ? 'personal' : 'project', activeSession, project);
        const requestLifecycle = taskProgressRequestLifecycleRef.current.get(progressKey);
        if (requestLifecycle && requestLifecycle.startedAt === taskProgressSince) {
          taskProgressRequestLifecycleRef.current.set(progressKey, { requestId: acceptedRequestId, startedAt: requestLifecycle.startedAt });
        }
        setTaskProgressBySession((current) => {
          const progress = current[progressKey];
          if (!progress) return current;
          return { ...current, [progressKey]: { ...progress, requestId: acceptedRequestId } };
        });
        setMessages((current) => associateLatestUserMessageWithRequest(current, acceptedRequestId, taskProgressSince));
      }
      if (cancelledSessionsRef.current.delete(activeSession)) {
        cancelRequestedSessionsRef.current.delete(activeSession);
        setExecutionStatus('cancelled');
        return true;
      }
      if (failedSessionsRef.current.has(activeSession)) {
        throw new Error(sessionFailureMessagesRef.current.get(activeSession) ?? 'O OpenCode encerrou a execução com erro.');
      }
      const ownsVisibleConversation = activeSessionRef.current === receivedSessionId;
      if (receivedSessionId && ownsVisibleConversation) setSessionId(receivedSessionId);
      const reply = data.parts?.filter((part) => part.type === 'text').map((part) => part.text ?? '').join('\n') ?? '';
      const responseAttachments = restoreHistoricalAttachments(data.attachments);
      if (!reply.trim() && responseAttachments.length === 0) {
        throw new Error(sessionFailureMessagesRef.current.get(activeSession) ?? 'O OpenCode encerrou a execução sem produzir uma resposta. Verifique o estado do provedor e do modelo.');
      }
      if (reply.trim() && ownsVisibleConversation) {
        const time = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
        setMessages((current) => finalizeAssistantMessage(current, data.info?.id, reply, time, acceptedRequestId, Date.now(), receivedSessionId));
      } else if (responseAttachments.length > 0 && ownsVisibleConversation) {
        const time = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
         setMessages((current) => [...current, { id: data.info?.id ?? crypto.randomUUID(), sessionId: receivedSessionId, role: 'assistant', text: '', attachments: responseAttachments, time, timestamp: Date.now(), requestId: acceptedRequestId, final: true }]);
      }
      if (activeSessionRef.current === receivedSessionId) {
        const progressKey = sessionActivityKey(personalMode ? 'personal' : 'project', receivedSessionId, project);
        setTaskProgressBySession((current) => {
          const progress = current[progressKey];
          return progress
            ? { ...current, [progressKey]: settleTaskProgress(progress, 'succeeded', reply) }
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
      if (activeSessionRef.current === receivedSessionId) {
        const refreshed = await refreshTaskConclusions(receivedSessionId, personalMode, project).catch(() => ({ messages: [], activityHistory: [] }));
        reconcileTaskProgressFromHistory(receivedSessionId, personalMode, refreshed.messages, refreshed.activityHistory);
        await refreshInstructionContext(receivedSessionId, personalMode, project, instructionAgentEvidenceFromHistory(refreshed.messages, receivedSessionId));
      }
      if (activeSessionRef.current === receivedSessionId) failedSessionsRef.current.delete(receivedSessionId);
      if (activeSessionRef.current === receivedSessionId) interruptedSessionsRef.current.delete(receivedSessionId);
      if (activeSessionRef.current === receivedSessionId) setExecutionError(null);
      if (activeSessionRef.current === receivedSessionId) setExecutionStatus('completed');
      if (personalMode) await refreshPersonalSessions();
      else if (project) await refreshSessions(project);
      return true;
      } catch (reason) {
      let requestWasAccepted = submissionAcknowledged;
      let abortConfirmed = false;
      if (activeSessionRef.current === activeSession) {
        const reasonText = friendlyError(reason);
        const acceptedPrefix = 'OPENCODE_PROMPT_ACCEPTED:';
        const promptWasAccepted = reasonText.startsWith(acceptedPrefix);
        if (promptWasAccepted) acknowledgeSubmission();
        requestWasAccepted = promptWasAccepted || submissionAcknowledged;
        if (pendingChatSubmissionRef.current?.sessionId === activeSession) pendingChatSubmissionRef.current = null;
        if (!requestWasAccepted && optimisticUserMessageId) {
          setMessages((current) => current.filter((message) => message.id !== optimisticUserMessageId));
        }
        const errorText = promptWasAccepted ? reasonText.slice(acceptedPrefix.length) : reasonText;
        if (activeSession) {
          const refreshed = await refreshTaskConclusions(activeSession, personalMode, project).catch(() => ({ messages: [], activityHistory: [] }));
          reconcileTaskProgressFromHistory(activeSession, personalMode, refreshed.messages, refreshed.activityHistory);
          await refreshInstructionContext(activeSession, personalMode, project, instructionAgentEvidenceFromHistory(refreshed.messages, activeSession));
        }
        if (activeSession && requestWasAccepted) {
          const statusSessionId = activeSession;
          backendSessionStillActive = await (personalMode
            ? openCode.personalSessionIsActive(statusSessionId)
            : openCode.sessionIsActive(project, statusSessionId)).catch(() => null);
          if (personalMode) setPersonalSessions((current) => updateSessionActiveFromQuery(current, statusSessionId, backendSessionStillActive));
          else setSessions((current) => updateSessionActiveFromQuery(current, statusSessionId, backendSessionStillActive));
          if (!personalMode && project) void refreshSessions(project);
          else if (personalMode) void refreshPersonalSessions();
        }
        const abortRequest = activeSession ? abortRequestsRef.current.get(activeSession) : undefined;
        abortConfirmed = activeSession
          ? cancelledSessionsRef.current.has(activeSession) || (abortRequest ? await abortRequest.catch(() => false) : false)
          : false;
        if (activeSession && abortConfirmed) {
          cancelledSessionsRef.current.delete(activeSession);
          cancelRequestedSessionsRef.current.delete(activeSession);
          setExecutionStatus('cancelled');
          setError(null);
          setExecutionError(null);
          setMessages(preservePartialAssistantMessages);
          const progressKey = sessionActivityKey(personalMode ? 'personal' : 'project', activeSession, project);
          setTaskProgressBySession((current) => {
            const progress = current[progressKey];
            return progress ? { ...current, [progressKey]: settleTaskProgress(progress, 'cancelled') } : current;
          });
        } else if (errorText.includes('Esta sessão ainda está executando no OpenCode.')) {
          backendSessionStillActive = true;
          setExecutionStatus('running');
          setExecutionError(errorText);
          setCanAbortSession(true);
          if (taskProgressKeyForAttempt) {
            setTaskProgressBySession((current) => {
              const next = { ...current };
              if (previousTaskProgress) next[taskProgressKeyForAttempt] = previousTaskProgress;
              else delete next[taskProgressKeyForAttempt];
              return next;
            });
          }
        } else if (backendSessionStillActive === true) {
          setExecutionStatus('running');
          setExecutionError(`${errorText} A execução ainda aparece ativa no OpenCode; o envio está bloqueado até ela terminar ou ser interrompida.`);
          setCanAbortSession(true);
        } else if (requestWasAccepted && backendSessionStillActive === null) {
          setExecutionStatus('reconnecting');
          setExecutionError(`${errorText} O prompt foi aceito, mas não foi possível confirmar o estado atual da sessão. Nenhum novo envio será feito automaticamente.`);
          setCanAbortSession(false);
        } else {
          const interrupted = Boolean(activeSession && interruptedSessionsRef.current.has(activeSession));
          const reportedFailure = Boolean(activeSession && failedSessionsRef.current.has(activeSession));
          if (activeSession) failedSessionsRef.current.add(activeSession);
          setExecutionStatus(interrupted ? 'interrupted' : 'failed');
          setExecutionError(errorText);
          setError(null);
          setMessages(preservePartialAssistantMessages);
          if (activeSession) {
            const progressKey = sessionActivityKey(personalMode ? 'personal' : 'project', activeSession, project);
            setTaskProgressBySession((current) => {
              const progress = current[progressKey];
              const outcome = interrupted ? 'interrupted' : reportedFailure ? 'failed' : 'inactive';
              return progress ? { ...current, [progressKey]: settleTaskProgress(progress, outcome) } : current;
            });
          }
        }
      }
      return requestWasAccepted || abortConfirmed;
    }
    finally {
      releaseSend();
      if (activeSession) {
        inFlightSessionsRef.current.delete(activeSession);
        cancelRequestedSessionsRef.current.delete(activeSession);
        cancelledSessionsRef.current.delete(activeSession);
        interruptedSessionsRef.current.delete(activeSession);
      }
      if (pendingChatSubmissionRef.current?.sessionId === activeSession) pendingChatSubmissionRef.current = null;
      setCanAbortSession(backendSessionStillActive === true);
      setSending(false);
    }
  }

  async function cancelCurrentSession() {
    if ((!personalMode && !project) || !sessionId || !canAbortSession) return;
    if (!personalMode) {
      const visualExecution = [...visualExecutionAliasesRef.current.values()].find((alias) => alias.conversationSessionId === sessionId
        && alias.sourceDirectory === projectRef.current);
      if (visualExecution) {
        setExecutionStatus('cancelling');
        setExecutionError(null);
        try {
          const cancelled = await openCode.visualPreviewAbortExecution(visualExecution.sourceDirectory, visualExecution.previewId);
          if (cancelled) {
            setCanAbortSession(false);
            setExecutionStatus('cancelled');
            setSending(false);
            setMessages((current) => preservePartialAssistantMessages(current.map((message) => message.role === 'user' && message.requestId === visualExecution.requestId
              ? { ...message, deliveryState: 'failed' }
              : message)));
          } else {
            setExecutionError('O OpenCode não confirmou a interrupção do pedido visual; a sessão não foi reenviada.');
          }
        } catch (reason) {
          setExecutionStatus('running');
          setExecutionError(friendlyError(reason));
          throw reason;
        }
        return;
      }
    }
    cancelRequestedSessionsRef.current.add(sessionId);
    setExecutionStatus('cancelling');
    setError(null);
    const abortRequest = personalMode ? openCode.personalAbortSession(sessionId) : openCode.abortSession(project, sessionId);
    abortRequestsRef.current.set(sessionId, abortRequest);
    try {
      const cancelled = await abortRequest;
      if (cancelled) {
        cancelledSessionsRef.current.add(sessionId);
        failedSessionsRef.current.delete(sessionId);
        interruptedSessionsRef.current.delete(sessionId);
        setExecutionError(null);
        setExecutionStatus('cancelled');
        setMessages(preservePartialAssistantMessages);
      } else if (!cancelledSessionsRef.current.has(sessionId)) {
        cancelRequestedSessionsRef.current.delete(sessionId);
        setExecutionStatus('running');
        setExecutionError('O OpenCode não confirmou o cancelamento; a execução pode já ter terminado.');
      }
    } catch (reason) {
      cancelRequestedSessionsRef.current.delete(sessionId);
      setExecutionStatus('failed');
      setExecutionError(friendlyError(reason));
      setError(null);
    } finally {
      if (abortRequestsRef.current.get(sessionId) === abortRequest) abortRequestsRef.current.delete(sessionId);
    }
  }

  async function prepareContinuation(): Promise<boolean> {
    if (!sessionId || sending || (executionStatus !== 'failed' && executionStatus !== 'interrupted')) return false;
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
    if (!sessionId) { setDefaultModel(model); return; }
    setSelectedModels((current) => {
      if (model) return { ...current, [sessionId]: model };
      const { [sessionId]: _removed, ...remaining } = current;
      return remaining;
    });
  }

  const projectLabel = useMemo(() => project ? project.split(/[\\/]/).filter(Boolean).at(-1) ?? project : 'Nenhum projeto', [project]);
  const activeConnection = personalMode ? personalConnection : connection;
  const activeVersion = personalMode ? personalVersion : version;
  const activeEndpoint = personalMode ? personalEndpoint : serverEndpoint;
  const visibleSessions = personalMode ? personalSessions : sessions;
  const activeActivityKey = sessionActivityKey(personalMode ? 'personal' : 'project', sessionId ?? '', project);
  const currentLiveActivity = (activitiesBySession[activeActivityKey] ?? [])
    .filter((activity) => activity.sessionId === sessionId && ['waiting', 'running', 'awaiting_authorization'].includes(activity.status))
    .sort((left, right) => (right.updatedAt ?? right.timestamp) - (left.updatedAt ?? left.timestamp))[0] ?? null;
  const activeTaskLabel = [...messages].reverse().find((message) => message.role === 'user')?.text.replace(/\s+/g, ' ').trim().slice(0, 220) ?? null;
  const visualPreviewCanApply = Boolean(visualPreview && !visualPreview.applied && visualPreview.screenshotKind === 'real' && !visualPreview.screenshotError && !visualPreview.changesError && (visualPreview.changesStatus === undefined || visualPreview.changesStatus === 'captured') && visualPreview.screenshotDataUrl.startsWith('data:image/png;base64,') && visualPreview.changes.length > 0);
  const canPrepareContinuation = Boolean(sessionId && !sending && activeConnection === 'connected' && (executionStatus === 'failed' || executionStatus === 'interrupted'));
  const mirrorGeneratorChoices = useMemo(() => personalImageGenerators.map((generator) => ({
    providerId: generator.providerID,
    modelId: generator.modelID,
    providerName: generator.providerName,
    modelName: generator.modelName,
  })), [personalImageGenerators]);
  const activeWorktreeLabel = (selectedWorktreeDirectory ?? project).split(/[\\/]/).filter(Boolean).at(-1) ?? '';

  return (
    <ActivityTaskLabelContext.Provider value={activeTaskLabel}>
    <WorkspaceSectionContext.Provider value={{ section: activeSection, mirror: mirrorState, portraitUrl: mirrorPortraitDataUrl, mirrorLoading, mirrorError: mirrorLoadError, personalConnection, navigate: navigateWorkspace, refreshMirror: refreshMirrorWorkspace, openMirrorControls: () => void openPersonalMirror() }}>
    <main className={`desktop-shell desktop-shell--${activeSection}${personalMode ? ' desktop-shell--personal' : ' desktop-shell--project-mode'}`}>
      <header className="topbar">
        <div className="brand"><span className="brand__emblem"><Sparkles size={19} /></span><span className="brand__name">NORMANDY</span><span className="brand__edition">DESKTOP</span></div>
          <div className="topbar__context"><button type="button" className="topbar__project" onClick={() => personalMode ? void chooseProject('project') : navigateWorkspace('project')} title={personalMode ? 'Selecionar e abrir um projeto' : project || 'Nenhum projeto selecionado'}><FolderKanban size={15} /><span className="topbar__project-label">{personalMode ? 'PERFIL' : 'PROJETO'}</span><strong>{personalMode ? 'Conversa livre' : projectLabel}</strong><span className="topbar__project-action">{personalMode ? 'Selecionar projeto' : 'Selecionar'}</span></button>{!personalMode && project && <span className="topbar__worktree" title={selectedWorktreeDirectory ?? project}><small>Worktree</small><strong>{activeWorktreeLabel || 'principal'}</strong></span>}</div>
          <ConnectionBadge state={activeConnection} version={activeVersion} endpoint={activeEndpoint} otherInstanceDetected={personalMode ? false : otherOpenCodeInstance} onRetry={() => void (personalMode ? checkPersonalConnection() : checkConnection())} />
        <button className="topbar__settings" onClick={() => navigateWorkspace('settings')} title="Configurações" aria-label="Configurações"><Settings2 size={18} /></button>
      </header>

      {mirrorAutomationNotice && !mirrorOpen && <div className="mirror-dialog__notice mirror-autonomy-toast" role="status" aria-live="polite"><span>{mirrorAutomationNotice}</span><button type="button" className="secondary-button" onClick={() => setMirrorAutomationNotice(null)}>Dispensar</button></div>}

        <MainNavigation activeSection={activeSection} onNavigate={navigateWorkspace} />

      <div className="workspace">
        <div className="visual-column"><AssistantPanel personalMode={personalMode} personalPortraitUrl={personalMode ? mirrorPortraitDataUrl : null} /></div>
          <div className="conversation-column"><ChatPanel messages={messages} connection={activeConnection} sending={sending} canCancel={canAbortSession && Boolean(sessionId) && !isActivityVisualPreview} error={error} onSend={(text, attachments, onSubmitted, selectedWorkMode, analysis, route) => sendMessage(text, attachments, undefined, onSubmitted, selectedWorkMode, analysis, route)} onAnalyzeVisual={analyzeProjectVisual} onLoadVisualAnalyses={loadProjectVisualAnalyses} activeSessionId={sessionId} externalVisualAnalysis={preparedProjectVisualAnalysis} onClearExternalVisualAnalysis={clearPreparedProjectVisualAnalysis} onCancel={cancelCurrentSession} canPrepareContinuation={canPrepareContinuation} onPrepareContinuation={prepareContinuation} draftPrefill={visualPreviewDraft} onDraftPrefillConsumed={() => setVisualPreviewDraft(null)} assetDirectory={project} currentActivity={currentLiveActivity} workMode={workMode} onWorkModeChange={setWorkMode} demoLabel={isActivityVisualPreview ? 'PRÉVIA VISUAL — atividades e mensagens fictícias para revisão; não correspondem a uma execução real.' : isReportVisualPreview ? 'PRÉVIA ISOLADA: mensagem fictícia de teste; não é uma conversa real.' : null} openReportOnMount={isReportDialogPreview} providers={personalMode ? personalProviders : providers} selectedModel={selectedModel} onSelectModel={selectConversationModel} executionLabel={executionStatusLabel(executionStatus)} executionStatus={executionStatus} freeMode={personalMode} personalPortraitUrl={mirrorPortraitDataUrl} /></div>
            <aside className="context-column">{sessionMenuPreview && <div className="visual-demo-banner" role="note">PRÉVIA VISUAL — sessão fictícia de teste; nenhuma API ou operação real será chamada.</div>}<ProjectPanel project={personalMode ? 'Conversa livre' : project} sessions={visibleSessions} activeSession={sessionId} nativeAvailable={isTauri()} onPick={personalMode ? enterProjectMode : chooseProject} onNewSession={() => void createPersonalSession()} onSelectSession={(id) => void loadSession(id)} onRenameSession={renameSession} onDeleteSession={deleteSession} isSessionRunning={isSessionRunning} getSessionDisplayStatus={getSessionDisplayStatus} onOpenInstructions={() => personalMode ? openPersonalityEditor() : setProjectInstructionsOpen(true)} instructionStatus={instructionStatusMatchesContext(instructionContextStatus, personalMode, project, sessionId)} onRefreshInstructionStatus={() => refreshInstructionContext(sessionId, personalMode, project)} personal={personalMode} onOpenMirror={() => void openPersonalMirror()} /><TaskProgressPanel progress={taskProgressBySession[activeActivityKey] ?? { steps: [], since: 0, updatedAt: null }} executionStatus={executionStatus} sessionId={sessionId} connection={activeConnection} /><ActivityPanel activities={sessionId ? activitiesBySession[activeActivityKey] ?? [] : []} conclusions={sessionId ? conclusionsBySession[activeActivityKey] ?? [] : []} dismissals={sessionId ? activityDismissalsBySession[activeActivityKey] ?? [] : []} onDismissActivity={(activity) => dismissActivityRecord('activity', activity.id)} onDismissConclusion={(conclusion) => dismissActivityRecord('conclusion', conclusion.id)} status={executionStatus} activeSessionId={sessionId} permissionBusyId={permissionBusyId} onPermissionResponse={respondToPermission} onSaveManualCompletion={saveManualTaskCompletion} onRemoveManualCompletion={removeManualTaskCompletion} connection={activeConnection} streamConnection={streamConnectionBySession[activeActivityKey] ?? 'unknown'} lastEvent={lastEventBySession[activeActivityKey] ?? null} technicalError={executionError} /><div className="security-note"><ShieldCheck size={14} /><span>{personalMode ? 'Perfil pessoal separado; sem acesso a projetos.' : 'Conexão restrita ao computador local.'}</span></div>{visualPreview && !visualPreviewClosed && <VisualPreviewPanel preview={visualPreview} history={visualPreviewHistory} busy={visualPreviewBusy} canApply={visualPreviewCanApply} onApply={applyVisualPreview} onAdjust={requestVisualPreviewAdjustments} onClose={() => setVisualPreviewClosed(true)} />}{visualPreview && visualPreviewClosed && !visualPreview.applied && <button type="button" className="visual-preview-empty" onClick={() => setVisualPreviewClosed(false)}><strong>Prévia visual pendente</strong><span>Reabrir a versão mais recente antes de aplicar.</span></button>}</aside>
      </div>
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
    </WorkspaceSectionContext.Provider>
    </ActivityTaskLabelContext.Provider>
  );
}

export default App;
