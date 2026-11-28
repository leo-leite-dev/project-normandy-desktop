import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Camera, CheckCircle2, CircleDashed, CircleX, ExternalLink, ListTodo, LoaderCircle, Plus, RefreshCw, Server, Wifi, WifiOff, X } from 'lucide-react';
import { ChatPanel } from './ChatPanel';
import { ProjectPreviewsGallery } from './ProjectPreviewsGallery';
import { ProjectEnvironmentSection } from './ProjectEnvironmentSection';
import { TaskProgressPanel } from './TaskProgressPanel';
import { chatMessagesFromHistory, reconcileConversationHistory } from '../services/conversation';
import { modelSelectionFromHistory, openCode, type ModelSelection, type Provider } from '../services/opencode';
import { CONTINUATION_PROMPT } from '../services/opencode-events';
import {
  clearProjectLocalhostDraft,
  projectEnvironment,
  projectLocalhostSelectionFor,
  rememberProjectLocalhostSelection,
} from '../services/project-environment';
import { taskCoordinator } from '../services/task-coordinator';
import { workspaceContextKey, workspaceSessionKey, workspaceStateStore, type OperationReference, type SendCellTarget, type WorkspaceContext } from '../services/workspace-state';
import type { OpenCodeFormAnswer, OpenCodePendingForm } from '../services/opencode-forms';
import { MAX_WORKSPACE_SLOTS, workspaceSlotsStore, type WorkspaceSlotAssignment, type WorkspaceSlotState } from '../services/workspace-slots';
import { resolveProjectModelPreference, sameModelSelection } from '../services/model-preferences';
import type { ChatAttachment, ChatWorkMode, ConnectionState, ProjectDevServerInfo, ProjectVisualAnalysis, SessionExecutionStatus } from '../types';
import {
  workspaceProjectGroups,
  workspaceWorktreeOptionValue,
  type ProjectRecord,
  type ProjectRegistrySnapshot,
  type WorkspaceProjectGroup,
} from '../services/project-registry';

const WORKSPACE_LOG_REFRESH_INTERVAL_MS = 30_000;

interface Props {
  snapshot: ProjectRegistrySnapshot | null;
  providers: Provider[];
  connectedProviders?: string[];
  connection: ConnectionState;
  nativeAvailable: boolean;
  onSend: (target: SendCellTarget, text: string, attachments: ChatAttachment[], onSubmitted?: () => void, mode?: ChatWorkMode, analysis?: ProjectVisualAnalysis | null, route?: string) => Promise<boolean>;
  onCancel: (target: SendCellTarget) => Promise<void>;
  onAnalyzeVisual: (target: SendCellTarget, attachments: ChatAttachment[], sourceKind: 'attachments' | 'screenshot', analysisId: string, model: ModelSelection | null) => Promise<ProjectVisualAnalysis>;
  onLoadVisualAnalyses: (target: SendCellTarget) => Promise<ProjectVisualAnalysis[]>;
  onFocus: (projectId: string, worktreeId: string) => void;
  onAddProject: () => void;
  onSelectModel: (context: WorkspaceContext, sessionId: string | null, model: ModelSelection | null) => void;
}

function contextFor(snapshot: ProjectRegistrySnapshot, assignment: WorkspaceSlotAssignment): WorkspaceContext | null {
  const project = snapshot.projects.find((item) => item.id === assignment.projectId);
  const worktree = project?.worktrees.find((item) => item.id === assignment.worktreeId);
  if (!project || !worktree) return null;
  return { instance: 'project', projectId: project.id, worktreeId: worktree.id, directory: worktree.directory };
}

function sessionForAssignment(context: WorkspaceContext | null, fallbackSessionId: string | null): string | null {
  if (!context) return fallbackSessionId;
  const workspace = workspaceStateStore.get(context);
  const activeOperation = [...workspace.operations].reverse().find((operation) => operation.sessionId
    && ['preparing', 'running', 'unconfirmed', 'cancelling'].includes(operation.status));
  return activeOperation?.sessionId ?? workspace.selectedSessionId ?? fallbackSessionId;
}

function worktreeFor(project: ProjectRecord, worktreeId: string) {
  return project.worktrees.find((worktree) => worktree.id === worktreeId) ?? null;
}

function defaultGroupWorktree(group: WorkspaceProjectGroup) {
  return group.principalWorktree;
}

function worktreeSelectionValue(group: WorkspaceProjectGroup, projectId: string, worktreeId: string): string {
  return group.principalWorktree.project.id === projectId && group.principalWorktree.worktree.id === worktreeId
    ? ''
    : workspaceWorktreeOptionValue(projectId, worktreeId);
}

function principalWorktreeLabel(group: WorkspaceProjectGroup): string {
  if (group.principalWorktree.status === 'prunable') return 'Principal · prunable';
  if (group.principalWorktree.status === 'historical') return 'Principal · ausente/histórica';
  return group.isGitRepository ? 'Principal (main)' : 'Pasta do projeto';
}

function worktreeLabel(directory: string, project: ProjectRecord, principal: ProjectRecord, status: 'active' | 'historical' | 'prunable'): string {
  const name = directory.split(/[\\/]/).filter(Boolean).at(-1) ?? directory;
  const label = project.id === principal.id || name.toLowerCase() === project.name.toLowerCase()
    ? name
    : `${name} · ${project.name}`;
  return status === 'active' ? label : `${label} · ${status === 'prunable' ? 'prunable' : 'ausente/histórica'}`;
}

function operationStatusIcon(status: OperationReference['status'] | 'waiting' | 'awaiting_authorization') {
  if (status === 'completed') return <CheckCircle2 size={13} className="workspace-slot__log-status workspace-slot__log-status--success" />;
  if (status === 'failed' || status === 'interrupted' || status === 'cancelled') return <CircleX size={13} className="workspace-slot__log-status workspace-slot__log-status--error" />;
  if (['preparing', 'running', 'cancelling', 'waiting', 'awaiting_authorization'].includes(status)) return <LoaderCircle size={13} className="workspace-slot__log-status workspace-slot__log-status--running spin" />;
  return <CircleDashed size={13} className="workspace-slot__log-status workspace-slot__log-status--unknown" />;
}

function operationStatusLabel(status: OperationReference['status']): string {
  switch (status) {
    case 'preparing': return 'Preparando';
    case 'running': return 'Executando';
    case 'unconfirmed': return 'Sem confirmação';
    case 'cancelling': return 'Cancelando';
    case 'completed': return 'Concluída';
    case 'failed': return 'Falhou';
    case 'interrupted': return 'Interrompida';
    case 'cancelled': return 'Cancelada';
  }
}

function logTime(timestamp: number | null | undefined): string {
  return typeof timestamp === 'number' && Number.isFinite(timestamp) && timestamp > 0
    ? new Date(timestamp).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : 'Horário não informado';
}

function serverLabelForCard(server: ProjectDevServerInfo | null, rememberedUrl?: string | null): string {
  if (!server) return 'indisponível';
  if (server.state === 'connected') return 'connected';
  if (server.state === 'running') return 'running';
  if (server.state === 'starting') return 'verificando';
  if (server.state === 'unassociated') {
    const sameRememberedEndpoint = Boolean(
      server.url && rememberedUrl && (() => {
        try {
          return new URL(server.url).origin === new URL(rememberedUrl).origin;
        } catch {
          return false;
        }
      })(),
    );
    return sameRememberedEndpoint
      ? 'frontend detectado · vínculo salvo; confirmação atual pendente'
      : server.url ? 'frontend detectado · worktree não confirmada' : 'frontends sem worktree confirmada';
  }
  if (server.state === 'unavailable') return 'falha de comunicação';
  if (server.state === 'ambiguous') return 'frontend ambíguo';
  return server.state;
}

function useSlotSnapshot() {
  return useSyncExternalStore(workspaceSlotsStore.subscribe.bind(workspaceSlotsStore), workspaceSlotsStore.get.bind(workspaceSlotsStore));
}

function useWorkspaceSnapshot(context: WorkspaceContext) {
  const key = workspaceContextKey(context);
  const [workspace, setWorkspace] = useState(() => workspaceStateStore.get(context));
  useEffect(() => {
    setWorkspace(workspaceStateStore.get(context));
    return workspaceStateStore.subscribe(() => setWorkspace(workspaceStateStore.get(context)));
  }, [context, key]);
  return workspace;
}

function sendTarget(slotIndex: number, context: WorkspaceContext, sessionId: string | null, model: ModelSelection | null): SendCellTarget {
  return { slotIndex, context, sessionId, directory: context.directory, personal: false, model };
}

type WorkspaceModalKind = 'server' | 'screenshots' | 'tasks' | 'logs';

function WorkspaceAuxiliaryModal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return createPortal(<div className="workspace-auxiliary-backdrop" role="presentation" onMouseDown={(event) => {
    if (event.target === event.currentTarget) onClose();
  }} onKeyDown={(event) => {
    if (event.key === 'Escape') { event.preventDefault(); onClose(); }
  }}>
    <section className="workspace-auxiliary-modal" role="dialog" aria-modal="true" aria-label={title}>
      <header><h2>{title}</h2><button type="button" className="icon-button" autoFocus aria-label={`Fechar ${title}`} onClick={onClose}><X size={17} /></button></header>
      <div className="workspace-auxiliary-modal__body">{children}</div>
    </section>
  </div>, document.body);
}

function WorkspaceSlotCard({ index, slot, project, projectGroup, projectGroups, context: contextProp, props }: {
  index: number;
  slot: WorkspaceSlotState;
  project: ProjectRecord;
  projectGroup: WorkspaceProjectGroup | null;
  projectGroups: WorkspaceProjectGroup[];
  context: WorkspaceContext;
  props: Props;
}) {
  const context = useMemo(() => contextProp, [contextProp.instance, contextProp.projectId, contextProp.worktreeId, contextProp.directory]);
  const workspace = useWorkspaceSnapshot(context);
  const sessionId = slot.sessionId;
  const session = sessionId ? workspace.sessionStates[sessionId] : undefined;
  const selectedModel = session?.selectedModel
    ?? (sessionId ? workspace.defaultModel : workspace.sessionStates.__draft__?.selectedModel ?? workspace.defaultModel);
  const target = useMemo(() => sendTarget(index, context, sessionId, selectedModel), [index, context, sessionId, selectedModel]);
  const [activeModal, setActiveModal] = useState<WorkspaceModalKind | null>(null);
  const [connectingServer, setConnectingServer] = useState(false);
  const [serverConnectMessage, setServerConnectMessage] = useState('');
  const [serverLabel, setServerLabel] = useState('verificando');
  const [serverInfo, setServerInfo] = useState<ProjectDevServerInfo | null>(null);
  const [pendingForms, setPendingForms] = useState<OpenCodePendingForm[]>([]);
  const [cellProviders, setCellProviders] = useState(props.providers);
  const [cellConnectedProviders, setCellConnectedProviders] = useState(props.connectedProviders ?? []);
  const [lastRefresh, setLastRefresh] = useState<number | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);

  useEffect(() => {
    if (!props.nativeAvailable || props.connection !== 'connected') {
      setCellProviders(props.providers);
      setCellConnectedProviders(props.connectedProviders ?? []);
      return undefined;
    }
    let current = true;
    void openCode.providerCatalog(context.directory).then((snapshot) => {
      if (!current) return;
      setCellProviders(snapshot.catalog.all);
      setCellConnectedProviders(snapshot.catalog.connected);
      const workspaceDefaults = workspaceStateStore.get(context);
      const selectedSession = sessionId ? workspaceDefaults.sessionStates[sessionId] : workspaceDefaults.sessionStates.__draft__;
      const configuredSessionModel = selectedSession?.selectedModel
        ? resolveProjectModelPreference(selectedSession.selectedModel, snapshot.configured.default, snapshot.configured.providers)
        : null;
      const configuredWorkspaceDefault = resolveProjectModelPreference(
        workspaceDefaults.defaultModel,
        snapshot.configured.default,
        snapshot.configured.providers,
      );
      if (selectedSession?.selectedModel && !sameModelSelection(selectedSession.selectedModel, configuredSessionModel)) {
        workspaceStateStore.patchSession(context, sessionId ?? '__draft__', { selectedModel: configuredSessionModel });
      }
      if (!sameModelSelection(workspaceDefaults.defaultModel, configuredWorkspaceDefault)) {
        workspaceStateStore.patchWorkspace(context, { defaultModel: configuredWorkspaceDefault });
      }
    }).catch(() => undefined);
    return () => { current = false; };
  }, [context, props.connection, props.nativeAvailable, props.providers, props.connectedProviders, sessionId]);

  const refreshCell = useCallback(async () => {
    if (!props.nativeAvailable) {
      setServerLabel('prévia web');
      setServerInfo(null);
      return;
    }
    const serverStatus = projectEnvironment.devServerStatus(context.directory).catch(() => null);
    const server = await serverStatus;
    const rememberedServer = projectLocalhostSelectionFor(context.directory);
    setServerLabel(serverLabelForCard(server, rememberedServer?.url));
    setServerInfo(server ?? null);
    if (!sessionId) {
      return;
    }
    if (props.connection !== 'connected') {
      setRefreshError(null);
      return;
    }
    try {
      const snapshot = await openCode.workspaceSessionSnapshot(context.directory, sessionId);
      const { messages, activityHistory: events, pendingForms: forms, sessionActive } = snapshot;
      const current = workspaceStateStore.get(context).sessionStates[sessionId];
      const activeOperation = taskCoordinator.getOperationForSession(context, sessionId);
      const latestHistoricalModel = [...messages].reverse().find((entry) => {
        if (!entry || typeof entry !== 'object') return false;
        const model = (entry as { info?: { model?: { providerID?: unknown; modelID?: unknown; variant?: unknown } } }).info?.model;
        return modelSelectionFromHistory(model) !== null;
      }) as { info?: { model?: { providerID?: unknown; modelID?: unknown; variant?: unknown } } } | undefined;
      const restoredModel = modelSelectionFromHistory(latestHistoricalModel?.info?.model);
      const checkingStatus = current?.executionStatus === 'checking_session';
      const checkedStatus: SessionExecutionStatus | undefined = checkingStatus
        ? activeOperation
          ? activeOperation.status === 'unconfirmed' ? 'reconnecting' : activeOperation.status
          : sessionActive === true ? 'running' : sessionActive === false ? 'idle' : undefined
        : undefined;
      if (current) {
        const historyMessages = chatMessagesFromHistory(messages, sessionId, true);
        workspaceStateStore.patchSession(context, sessionId, {
          messages: reconcileConversationHistory(current.messages, historyMessages),
          ...(!current.selectedModel && restoredModel ? { selectedModel: restoredModel } : {}),
          ...(checkedStatus ? { executionStatus: checkedStatus } : {}),
        });
      } else {
        workspaceStateStore.patchSession(context, sessionId, {
          messages: chatMessagesFromHistory(messages, sessionId, true),
          ...(restoredModel ? { selectedModel: restoredModel } : {}),
          ...(sessionActive === true ? { executionStatus: 'running' } : sessionActive === false ? { executionStatus: 'idle' } : {}),
        });
      }
      for (const event of events) taskCoordinator.recordRuntimeEvent(context, event);
      setPendingForms(forms);
      setLastRefresh(Date.now());
      setRefreshError(null);
    } catch (reason) {
      setRefreshError(reason instanceof Error ? reason.message : 'Não foi possível atualizar o log da sessão.');
    }
  }, [context, props.connection, props.nativeAvailable, sessionId]);

  useEffect(() => {
    void refreshCell();
    const timer = window.setInterval(() => { void refreshCell(); }, WORKSPACE_LOG_REFRESH_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [refreshCell]);

  useEffect(() => {
    if (!props.nativeAvailable || !sessionId || session?.executionStatus !== 'checking_session') return undefined;
    let current = true;
    let timer: number | undefined;
    const checkSelectedSession = async () => {
      let active: boolean | null = null;
      try {
        active = await openCode.sessionIsActive(context.directory, sessionId);
      } catch {
        // Keep the composer fail-closed and retry automatically below.
      }
      if (!current) return;
      const latestState = workspaceStateStore.get(context).sessionStates[sessionId];
      if (latestState?.executionStatus !== 'checking_session') return;

      const activeOperation = taskCoordinator.getOperationForSession(context, sessionId);
      if (activeOperation) {
        workspaceStateStore.patchSession(context, sessionId, {
          executionStatus: activeOperation.status === 'unconfirmed' ? 'reconnecting' : activeOperation.status,
          sending: true,
        });
        return;
      }
      if (active !== null) {
        const latestOperation = taskCoordinator.getLatestOperationForSession(context, sessionId);
        const terminalStatus: SessionExecutionStatus | undefined = latestOperation?.status === 'completed'
          || latestOperation?.status === 'failed' || latestOperation?.status === 'interrupted' || latestOperation?.status === 'cancelled'
          ? latestOperation.status : undefined;
        workspaceStateStore.patchSession(context, sessionId, active
          ? { executionStatus: 'running', sending: true }
          : { executionStatus: terminalStatus ?? 'idle', sending: false, canCancel: false, cancelRequested: false });
        return;
      }
      timer = window.setTimeout(() => { void checkSelectedSession(); }, 1_000);
    };
    void checkSelectedSession();
    return () => {
      current = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [context, props.nativeAvailable, session?.executionStatus, sessionId]);

  const setWorkMode = useCallback((nextMode: ChatWorkMode) => {
    workspaceStateStore.patchWorkspace(context, { workMode: nextMode });
  }, [context]);
  const setSessionDraft = useCallback((draft: string) => {
    workspaceStateStore.patchSession(context, sessionId ?? '__draft__', { draft });
  }, [context, sessionId]);
  const setSessionModel = useCallback((model: ModelSelection | null) => {
    const assignment = workspaceSlotsStore.get().slots[index];
    if (!assignment || assignment.projectId !== context.projectId || assignment.worktreeId !== context.worktreeId) return;
    const assignedSessionId = assignment.sessionId;
    if (assignedSessionId) props.onSelectModel(context, assignedSessionId, model);
    else workspaceStateStore.patchSession(context, '__draft__', { selectedModel: model });
  }, [context, index, props.onSelectModel]);
  const focusCard = useCallback(() => {
    if (workspaceStateStore.get(context).selectedSessionId !== sessionId) {
      workspaceStateStore.patchWorkspace(context, { selectedSessionId: sessionId });
    }
    props.onFocus(slot.projectId, slot.worktreeId);
  }, [context, props.onFocus, sessionId, slot.projectId, slot.worktreeId]);
  const connectProjectServer = useCallback(async () => {
    if (!props.nativeAvailable || connectingServer) return;
    setConnectingServer(true);
    setServerConnectMessage('Procurando frontend verificado…');
    try {
      const [candidateResult, statusResult] = await Promise.allSettled([
        projectEnvironment.localhostCandidates(context.directory),
        projectEnvironment.devServerStatus(context.directory),
      ]);
      const candidates = candidateResult.status === 'fulfilled'
        ? candidateResult.value.filter((candidate) => candidate.verifiedForWorktree
          && candidate.httpStatus >= 200 && candidate.httpStatus < 300)
        : [];
      const current = statusResult.status === 'fulfilled' ? statusResult.value : null;
      const existing = current?.verifiedForWorktree && current.url
        && ['connected', 'running'].includes(current.state)
        && current.httpStatus !== null && current.httpStatus >= 200 && current.httpStatus < 300
        ? current.url : null;
      if (!existing && candidates.length > 1) {
        setServerConnectMessage('Mais de um frontend verificado pertence a esta worktree; a conexão automática não escolheu uma origem ambígua.');
        setActiveModal('server');
        return;
      }
      const candidateUrl = candidates[0]?.url;
      const url = existing ?? candidateUrl;
      if (!url) {
        setServerConnectMessage('Nenhum frontend verificado foi encontrado nesta worktree. Inicie o servidor nela e tente novamente.');
        setActiveModal('server');
        return;
      }
      const connected = await projectEnvironment.connectLocalhost(context.directory, url);
      if (!connected.verifiedForWorktree || !connected.url || connected.httpStatus === null
        || connected.httpStatus < 200 || connected.httpStatus >= 300) {
        throw new Error('O servidor detectado não pôde ser confirmado como frontend desta worktree.');
      }
      rememberProjectLocalhostSelection(context.directory, connected);
      clearProjectLocalhostDraft(context.directory);
       setServerLabel(serverLabelForCard(connected));
      setServerInfo(connected);
      setServerConnectMessage('');
    } catch (reason) {
      setServerConnectMessage(reason instanceof Error ? reason.message : 'Não foi possível identificar o servidor desta worktree.');
      setActiveModal('server');
    } finally {
      setConnectingServer(false);
    }
  }, [connectingServer, context.directory, props.nativeAvailable]);
  const serverChecking = serverLabel === 'verificando';
  const serverOnline = Boolean(serverInfo && serverInfo.verifiedForWorktree
    && (serverInfo.state === 'connected' || serverInfo.state === 'running'));
  const serverTone: 'checking' | 'online' | 'offline' | 'unavailable' | 'unassociated' | 'ambiguous' = serverChecking ? 'checking'
    : serverOnline ? 'online'
      : serverInfo?.state === 'unavailable' ? 'unavailable'
        : serverInfo?.state === 'unassociated' ? 'unassociated'
          : serverInfo?.state === 'ambiguous' ? 'ambiguous' : 'offline';
  const connectionTooltip = serverOnline && serverInfo?.url ? `Frontend conectado à worktree: ${serverInfo.url}` : null;
  const openableServerUrl = serverOnline && serverInfo?.url
    && serverInfo.httpStatus !== null && serverInfo.httpStatus >= 200 && serverInfo.httpStatus < 300
    ? serverInfo.url : null;
  const openProjectFrontend = useCallback(async () => {
    if (!openableServerUrl) return;
    try {
      await projectEnvironment.openLocalhost(openableServerUrl);
    } catch (reason) {
      setServerConnectMessage(reason instanceof Error ? reason.message : 'Não foi possível abrir o frontend local desta worktree.');
      setActiveModal('server');
    }
  }, [openableServerUrl]);
  const mode = workspace.workMode ?? 'general';
  const projectLabel = projectGroup?.name ?? project.name;
  const status: SessionExecutionStatus = session?.executionStatus ?? 'idle';
  const projectTitle = worktreeFor(project, slot.worktreeId)?.directory.split(/[\\/]/).filter(Boolean).at(-1) ?? project.name;
  const activities = session?.activities ?? [];
  const sessionOperations = (session?.operations ?? []).filter((operation) => operation.sessionId === sessionId)
    .sort((left, right) => left.startedAt - right.startedAt).slice(-8).reverse();
  const latestTaskMessage = [...(session?.messages ?? [])].reverse().find((message) => message.role === 'user');
  const taskTitle = latestTaskMessage?.text.split(/\r?\n/, 1)[0]?.trim().slice(0, 180) || null;
  const operationTaskTitle = (operation: OperationReference) => {
    const associatedMessage = operation.requestId
      ? session?.messages.find((message) => message.role === 'user' && (message.requestId === operation.requestId || message.id === operation.requestId))
      : [...(session?.messages ?? [])].reverse().find((message) => message.role === 'user' && (message.timestamp ?? 0) <= operation.startedAt);
    const title = associatedMessage?.text.split(/\r?\n/, 1)[0]?.trim();
    return title?.slice(0, 180) || `${operation.kind === 'visual_preview' ? 'Mudar visual' : 'Solicitação OpenCode'} · ${operation.operationId.slice(0, 8)}`;
  };

  const chat = <ChatPanel
    compact
    workspaceContextOverride={context}
    messages={session?.messages ?? []}
    connection={props.connection}
    sending={Boolean(session?.sending || status === 'checking_session')}
    canCancel={Boolean(session?.canCancel)}
    error={session?.error ?? session?.executionError ?? null}
    onSend={(text, attachments, onSubmitted, workMode, analysis, route) => props.onSend(target, text, attachments, onSubmitted, workMode, analysis, route)}
    onCancel={() => props.onCancel(target)}
    demoLabel={null}
    openReportOnMount={false}
    providers={cellProviders}
    connectedProviders={cellConnectedProviders}
    selectedModel={selectedModel}
    onSelectModel={setSessionModel}
    executionLabel={status}
    executionStatus={status}
    freeMode={false}
    canPrepareContinuation={Boolean(session?.taskProgress?.steps.length && (status === 'failed' || status === 'interrupted'))}
    onPrepareContinuation={() => props.onSend(target, CONTINUATION_PROMPT, [], undefined, mode)}
    assetDirectory={context.directory}
    draftScopeKey={workspaceSessionKey(context, sessionId ?? '__draft__')}
    draftValue={session?.draft ?? ''}
    onDraftChange={setSessionDraft}
    currentActivity={activities.at(-1) ?? null}
    pendingQuestionForms={pendingForms}
    questionFormsEnabled
    questionFormsConnected={props.connection === 'connected'}
    onReplyToQuestionForm={async (form, answer: OpenCodeFormAnswer) => {
      if (!sessionId) throw new Error('Selecione uma sessão antes de responder ao formulário.');
      await openCode.replyToForm(context.directory, sessionId, form.id, answer);
      await refreshCell();
    }}
    onCancelQuestionForm={async (form) => {
      if (!sessionId) throw new Error('Selecione uma sessão antes de cancelar o formulário.');
      await openCode.cancelForm(context.directory, sessionId, form.id);
      await refreshCell();
    }}
    workMode={mode}
    onWorkModeChange={setWorkMode}
    activeSessionId={sessionId}
    onAnalyzeVisual={(attachments, sourceKind, analysisId, model) => props.onAnalyzeVisual(target, attachments, sourceKind, analysisId, model)}
    onLoadVisualAnalyses={() => props.onLoadVisualAnalyses(target)}
    onOpenLogs={() => setActiveModal('logs')}
    logsRefreshedAt={lastRefresh}
  />;

  const logsSection = <section className="workspace-slot__logs workspace-slot__logs--modal" aria-label={`Logs / Terminal · ${projectTitle}`}>
    <header><strong>Logs / Terminal</strong><span title={taskTitle ?? session?.executionStatus ?? 'sem operação'}>{taskTitle ?? session?.executionStatus ?? 'sem operação'}</span><button type="button" aria-label="Atualizar log" onClick={() => void refreshCell()}><RefreshCw size={13} /></button></header>
    <div className="workspace-slot__log-body" aria-live="polite">
      {refreshError && <p role="alert">{refreshError}</p>}
      {taskTitle && <div className="workspace-slot__log-task"><small>Tarefa da sessão · {logTime(latestTaskMessage?.timestamp)}</small><strong title={taskTitle}>{taskTitle}</strong></div>}
      <section className="workspace-slot__log-operations" aria-label="Operações OpenCode">
        <header><strong>Operações OpenCode</strong><span>{sessionOperations.length || activities.length}</span></header>
        {sessionOperations.length > 0
          ? <ol>{sessionOperations.map((operation) => {
            const operationEvents = (session?.events ?? []).filter((event) => {
              const eventRequestId = event.taskProgressRequestId ?? event.requestId;
              if (operation.requestId) return eventRequestId === operation.requestId;
              const timestamp = event.eventTimestamp ?? 0;
              return timestamp >= operation.startedAt && (operation.finishedAt === null || timestamp <= operation.finishedAt);
            }).slice(-40);
            const operationActivities = activities.filter((activity) => operation.requestId
              ? activity.requestId === operation.requestId
              : activity.timestamp >= operation.startedAt && (operation.finishedAt === null || activity.timestamp <= operation.finishedAt));
            const technicalLines = operationEvents.map((event) => [
              `${logTime(event.eventTimestamp)} · ${event.eventType}`,
              event.title,
              event.tool ? `Ferramenta: ${event.tool}` : null,
              event.command ? `Comando: ${event.command}` : null,
              event.filePath ? `Arquivo: ${event.filePath}` : null,
              event.detail ?? event.detailDelta ?? event.textDelta,
            ].filter(Boolean).join('\n')).filter(Boolean);
            for (const activity of operationActivities) {
              technicalLines.push([
                `${logTime(activity.updatedAt ?? activity.timestamp)} · ${activity.title}`,
                activity.tool ? `Ferramenta: ${activity.tool}` : null,
                activity.command ? `Comando: ${activity.command}` : null,
                activity.filePath ? `Arquivo: ${activity.filePath}` : null,
                activity.detail,
              ].filter(Boolean).join('\n'));
            }
            return <li className={`workspace-slot__log-operation workspace-slot__log-operation--${operation.status}`} key={operation.operationId}>
              <details>
                <summary>
                  {operationStatusIcon(operation.status)}
                  <span className="workspace-slot__log-operation-title" title={operationTaskTitle(operation)}>{operationTaskTitle(operation)}</span>
                  <time>{logTime(operation.startedAt)}</time>
                  <small>{operationStatusLabel(operation.status)}</small>
                </summary>
                <div className="workspace-slot__log-operation-details">
                  <p><span>Operation ID</span><code>{operation.operationId}</code></p>
                  {operation.requestId && <p><span>Request ID</span><code>{operation.requestId}</code></p>}
                  <p><span>Modelo</span><code>{operation.providerId && operation.modelId ? `${operation.providerId}/${operation.modelId}${operation.variant ? ` · ${operation.variant}` : ''}` : 'Padrão OpenCode'}</code></p>
                  {operation.error && <p className="workspace-slot__log-operation-error"><span>Falha</span>{operation.error}</p>}
                  <pre aria-label={`Logs técnicos da operação ${operation.operationId}`}>{technicalLines.length ? technicalLines.join('\n\n') : 'O OpenCode ainda não forneceu linhas técnicas para esta operação.'}</pre>
                </div>
              </details>
            </li>;
          })}</ol>
          : activities.length > 0
            ? <ol>{activities.slice(-8).reverse().map((activity) => <li className={`workspace-slot__log-operation workspace-slot__log-operation--${activity.status}`} key={activity.id}>
              <details><summary>{operationStatusIcon(activity.status)}<span className="workspace-slot__log-operation-title" title={activity.title}>{activity.title}</span><time>{logTime(activity.updatedAt ?? activity.timestamp)}</time><small>{activity.status}</small></summary>
                <div className="workspace-slot__log-operation-details">{activity.command && <p><span>Comando</span><code>{activity.command}</code></p>}{activity.filePath && <p><span>Arquivo</span><code>{activity.filePath}</code></p>}<pre>{activity.detail ?? 'Sem detalhes técnicos registrados nesta atividade.'}</pre></div>
              </details>
            </li>)}</ol>
            : <p>{session?.taskProgress?.steps.length ? `${session.taskProgress.steps.length} etapa(s) registrada(s)` : 'Nenhuma operação registrada nesta sessão.'}</p>}
      </section>
      <small>{lastRefresh ? `Atualizado ${new Date(lastRefresh).toLocaleTimeString('pt-BR')}` : 'Aguardando atualização (30 s)'}</small>
    </div>
  </section>;

  const modalTitle = activeModal === 'server' ? `Worktree - ${projectLabel}`
    : activeModal === 'screenshots' ? `Previews / Screenshots · ${projectTitle}`
      : activeModal === 'tasks' ? `Tasks · ${projectTitle}`
        : activeModal === 'logs' ? `Logs / Terminal · ${projectTitle}` : '';

  return <>
  <article className="workspace-slot" onFocus={() => {
    const wasFocused = workspaceSlotsStore.get().focusedIndex === index;
    const contextWasActive = props.snapshot?.selectedProjectId === slot.projectId && props.snapshot.selectedWorktreeId === slot.worktreeId;
    workspaceSlotsStore.focus(index);
    if (!wasFocused || !contextWasActive) focusCard();
  }}>
    <header className="workspace-slot__header">
      <div className="workspace-slot__identity">
       <strong>{projectLabel}</strong>
        <span title={context.directory}>{projectTitle}</span>
        <small className={`workspace-slot__server-state workspace-slot__server-state--${serverTone}`}>
          <i className="workspace-slot__server-state__icon" aria-hidden="true">{serverChecking ? <LoaderCircle size={11} className="spin" /> : serverOnline ? <Wifi size={11} /> : <WifiOff size={11} />}</i>
          Frontend do projeto · {serverLabel}
        </small>
      </div>
      <label><span>Projeto</span><select aria-label={`Projeto do card ${index + 1}`} value={projectGroup?.principal.id ?? project.id} onChange={(event) => {
        const snapshot = props.snapshot;
        const nextGroup = projectGroups.find((group) => group.selectable && group.principal.id === event.currentTarget.value);
        const selected = nextGroup ? defaultGroupWorktree(nextGroup) : null;
        if (!selected || !snapshot) return;
        const nextContext = contextFor(snapshot, { projectId: selected.project.id, worktreeId: selected.worktree.id, sessionId: null });
        const nextSessionId = sessionForAssignment(nextContext, selected.worktree.selectedSessionId);
        if (workspaceSlotsStore.assign(index, { projectId: selected.project.id, worktreeId: selected.worktree.id, sessionId: nextSessionId })) {
          if (nextContext && workspaceStateStore.get(nextContext).selectedSessionId !== nextSessionId) workspaceStateStore.patchWorkspace(nextContext, { selectedSessionId: nextSessionId });
          props.onFocus(selected.project.id, selected.worktree.id);
        }
      }}>{projectGroups.filter((group) => group.selectable || group.principal.id === projectGroup?.principal.id).map((group) => <option key={group.principal.id} value={group.principal.id} disabled={!group.selectable}>{group.name}</option>)}</select></label>
      <label><span>Worktree</span><select aria-label={`Worktree do card ${index + 1}`} value={projectGroup ? worktreeSelectionValue(projectGroup, project.id, slot.worktreeId) : workspaceWorktreeOptionValue(project.id, slot.worktreeId)} onChange={(event) => {
        const next = event.currentTarget.value === ''
          ? projectGroup?.principalWorktree
          : projectGroup?.secondaryWorktrees.find(({ project: owner, worktree }) => workspaceWorktreeOptionValue(owner.id, worktree.id) === event.currentTarget.value);
        if (!next || next.status !== 'active') return;
        const nextContext = props.snapshot ? contextFor(props.snapshot, { projectId: next.project.id, worktreeId: next.worktree.id, sessionId: null }) : null;
        const nextSessionId = sessionForAssignment(nextContext, next.worktree.selectedSessionId);
        if (workspaceSlotsStore.assign(index, { projectId: next.project.id, worktreeId: next.worktree.id, sessionId: nextSessionId })) {
          if (nextContext && workspaceStateStore.get(nextContext).selectedSessionId !== nextSessionId) workspaceStateStore.patchWorkspace(nextContext, { selectedSessionId: nextSessionId });
          props.onFocus(next.project.id, next.worktree.id);
        }
      }}>{projectGroup && <option value="" disabled={projectGroup.principalWorktree.status !== 'active'}>{principalWorktreeLabel(projectGroup)}</option>}{(projectGroup?.secondaryWorktrees ?? []).map(({ project: owner, worktree, status: worktreeStatus }) => <option key={workspaceWorktreeOptionValue(owner.id, worktree.id)} value={workspaceWorktreeOptionValue(owner.id, worktree.id)} disabled={worktreeStatus !== 'active'}>{worktreeLabel(worktree.directory, owner, projectGroup?.principal ?? project, worktreeStatus)}</option>)}</select></label>
      <label><span>Sessão</span><select aria-label={`Sessão do card ${index + 1}`} value={sessionId ?? ''} onChange={(event) => {
        const nextSessionId = event.currentTarget.value || null;
        if (nextSessionId === slot.sessionId && workspace.selectedSessionId === nextSessionId) return;
        workspaceSlotsStore.setSession(index, nextSessionId);
        if (nextSessionId) workspaceStateStore.patchSession(context, nextSessionId, { executionStatus: 'checking_session' });
        workspaceStateStore.patchWorkspace(context, { selectedSessionId: nextSessionId });
      }}>
        <option value="">Nova sessão</option>{workspace.sessions.map((item) => <option key={item.id} value={item.id}>{item.title || item.id}</option>)}
      </select></label>
      <div className="workspace-slot__actions">
        <button type="button" className={`workspace-slot__connect workspace-slot__connect--${serverTone}`} title={connectionTooltip ?? 'Conectar ao servidor verificado desta worktree'} aria-label={`Conectar servidor da conversa ${index + 1}`} disabled={!props.nativeAvailable || connectingServer} onClick={() => void connectProjectServer()}>{connectingServer ? '…' : serverOnline ? <Wifi size={13} /> : <WifiOff size={13} />}</button>
        <button type="button" title={openableServerUrl ? `Abrir ${openableServerUrl} no navegador` : 'Nenhum frontend local conectado para abrir'} aria-label={`Abrir frontend local da conversa ${index + 1}`} disabled={!openableServerUrl} onClick={() => void openProjectFrontend()}><ExternalLink size={13} /></button>
        <button type="button" title="Abrir o resumo de Servidor / Worktree desta conversa" aria-label={`Painel Servidor e Worktree da conversa ${index + 1}`} aria-haspopup="dialog" onClick={() => { focusCard(); setServerConnectMessage(''); setActiveModal('server'); }}><Server size={15} /> Servidor / Worktree</button>
        <button type="button" title="Abrir Previews / Screenshots desta conversa" aria-label={`Painel Screenshots da conversa ${index + 1}`} aria-haspopup="dialog" onClick={() => setActiveModal('screenshots')}><Camera size={15} /> Screenshots</button>
        <button type="button" title="Abrir tarefas desta conversa" aria-label={`Painel Tasks da conversa ${index + 1}`} aria-haspopup="dialog" onClick={() => setActiveModal('tasks')}><ListTodo size={15} /> Tasks</button>
        <button type="button" title="Fechar card; tarefas continuam em segundo plano" aria-label="Fechar card" onClick={() => workspaceSlotsStore.close(index)}><X size={14} /></button>
      </div>
    </header>
      <div className="workspace-slot__conversation">{chat}</div>
  </article>
  {activeModal && <WorkspaceAuxiliaryModal title={modalTitle} onClose={() => setActiveModal(null)}>
    {activeModal === 'server' && <>{serverConnectMessage && <p className="workspace-auxiliary-modal__status" role="status">{serverConnectMessage}</p>}<ProjectEnvironmentSection key={context.directory} activeDirectory={context.directory} nativeAvailable={props.nativeAvailable} compact strictWorktreeServer summaryOnly allowWorktreeSelection={false} onRepositoryRootChanged={() => undefined} /></>}
    {activeModal === 'screenshots' && <ProjectPreviewsGallery directory={context.directory} nativeAvailable={props.nativeAvailable} personal={false} />}
    {activeModal === 'tasks' && <TaskProgressPanel progress={session?.taskProgress ?? { steps: [], since: 0, updatedAt: null }} executionStatus={status} sessionId={sessionId} connection={props.connection} />}
    {activeModal === 'logs' && logsSection}
  </WorkspaceAuxiliaryModal>}
  </>;
}

export function WorkspaceGrid(props: Props) {
  const slots = useSlotSnapshot();
  const projectGroups = useMemo(() => workspaceProjectGroups(props.snapshot), [props.snapshot]);
  const selectableProjectGroups = useMemo(() => projectGroups.filter((group) => group.selectable), [projectGroups]);
  const projectGroupsByProjectId = useMemo(() => new Map(
    projectGroups.flatMap((group) => group.projects.map((project) => [project.id, group] as const)),
  ), [projectGroups]);
  const [pendingProjectId, setPendingProjectId] = useState('');
  const [emptySelections, setEmptySelections] = useState<Record<number, { projectId: string; worktreeId: string }>>({});
  const focusedProjectId = slots.focusedIndex === null ? null : slots.slots[slots.focusedIndex]?.projectId ?? null;
  const focusProject = useCallback((projectId: string, worktreeId: string) => {
    if (props.nativeAvailable) props.onFocus(projectId, worktreeId);
  }, [props.nativeAvailable, props.onFocus]);

  useEffect(() => {
    if (!props.snapshot || slots.slots.some(Boolean)) return;
    const selectedTab = props.snapshot.openProjectTabs.find((tab) => tab.projectId === props.snapshot?.selectedProjectId
      && tab.worktreeId === props.snapshot.selectedWorktreeId) ?? props.snapshot.openProjectTabs[0];
    if (!selectedTab) return;
    const project = props.snapshot.projects.find((item) => item.id === selectedTab.projectId);
    const worktree = project?.worktrees.find((item) => item.id === selectedTab.worktreeId);
    if (!project || !worktree) return;
    const context = contextFor(props.snapshot, { projectId: project.id, worktreeId: worktree.id, sessionId: null });
    const sessionId = sessionForAssignment(context, worktree.selectedSessionId);
    if (workspaceSlotsStore.assign(0, { projectId: project.id, worktreeId: worktree.id, sessionId })) {
      if (context && workspaceStateStore.get(context).selectedSessionId !== sessionId) workspaceStateStore.patchWorkspace(context, { selectedSessionId: sessionId });
      focusProject(project.id, worktree.id);
    }
  }, [props.snapshot, focusProject, slots.slots]);

  const assignProject = (index: number, principalProjectId: string, requested?: { projectId: string; worktreeId: string }) => {
    const group = selectableProjectGroups.find((item) => item.principal.id === principalProjectId);
    const selected = requested
      ? group?.worktrees.find(({ project, worktree }) => project.id === requested.projectId && worktree.id === requested.worktreeId)
      : group ? defaultGroupWorktree(group) : null;
    if (!selected || selected.status !== 'active' || !props.snapshot) return;
    const context = contextFor(props.snapshot, { projectId: selected.project.id, worktreeId: selected.worktree.id, sessionId: null });
    const sessionId = sessionForAssignment(context, selected.worktree.selectedSessionId);
    if (!workspaceSlotsStore.assign(index, { projectId: selected.project.id, worktreeId: selected.worktree.id, sessionId })) return;
    if (context && workspaceStateStore.get(context).selectedSessionId !== sessionId) workspaceStateStore.patchWorkspace(context, { selectedSessionId: sessionId });
    focusProject(selected.project.id, selected.worktree.id);
    setEmptySelections((current) => { const next = { ...current }; delete next[index]; return next; });
    setPendingProjectId('');
  };

  return <section className="workspace-grid" aria-label="Workspace multiprojetos 3 por 2">
    <div className="workspace-grid__toolbar"><strong>Conversas de projetos</strong><span>{slots.slots.filter(Boolean).length}/{MAX_WORKSPACE_SLOTS} cards</span><label><span>Projeto</span><select aria-label="Selecionar projeto para abrir card" value={pendingProjectId} onChange={(event) => setPendingProjectId(event.currentTarget.value)}><option value="">Escolher…</option>{selectableProjectGroups.map((group) => <option key={group.principal.id} value={group.principal.id}>{group.name}</option>)}</select></label><button type="button" disabled={!pendingProjectId || slots.slots.every(Boolean)} onClick={() => {
      const index = slots.slots.findIndex((slot) => slot === null);
      if (index >= 0) assignProject(index, pendingProjectId);
    }}><Plus size={14} /> Abrir no primeiro slot livre</button><button type="button" onClick={props.onAddProject}>Adicionar projeto…</button></div>
    <div className="workspace-grid__cells">
      {slots.slots.map((slot, index) => {
        if (!slot) return <article className="workspace-slot workspace-slot--empty" key={`empty-${index}`}>
          <strong>Slot {index + 1} livre</strong>
          <label><span>Projeto</span><select aria-label={`Projeto para slot ${index + 1}`} value={projectGroupsByProjectId.get(emptySelections[index]?.projectId ?? '')?.principal.id ?? ''} onChange={(event) => {
            const group = selectableProjectGroups.find((item) => item.principal.id === event.currentTarget.value);
            const selected = group ? defaultGroupWorktree(group) : null;
            setEmptySelections((current) => ({ ...current, [index]: selected
              ? { projectId: selected.project.id, worktreeId: selected.worktree.id }
              : { projectId: '', worktreeId: '' } }));
          }}><option value="">Selecionar projeto…</option>{selectableProjectGroups.map((group) => <option key={group.principal.id} value={group.principal.id}>{group.name}</option>)}</select></label>
          <label><span>Worktree</span><select aria-label={`Worktree para slot ${index + 1}`} value={emptySelections[index]
            ? (() => {
              const group = projectGroupsByProjectId.get(emptySelections[index].projectId);
              return group ? worktreeSelectionValue(group, emptySelections[index].projectId, emptySelections[index].worktreeId)
                : workspaceWorktreeOptionValue(emptySelections[index].projectId, emptySelections[index].worktreeId);
            })()
            : ''} disabled={!emptySelections[index]?.projectId} onChange={(event) => {
            const selection = emptySelections[index];
            const group = projectGroupsByProjectId.get(selection?.projectId ?? '');
            const next = event.currentTarget.value === ''
              ? group?.principalWorktree
              : group?.secondaryWorktrees.find(({ project, worktree }) => workspaceWorktreeOptionValue(project.id, worktree.id) === event.currentTarget.value);
            if (!next || next.status !== 'active') return;
            setEmptySelections((current) => ({ ...current, [index]: { projectId: next.project.id, worktreeId: next.worktree.id } }));
          }}><option value="" disabled={projectGroupsByProjectId.get(emptySelections[index]?.projectId ?? '')?.principalWorktree.status !== 'active'}>{projectGroupsByProjectId.get(emptySelections[index]?.projectId ?? '')
            ? principalWorktreeLabel(projectGroupsByProjectId.get(emptySelections[index]?.projectId ?? '')!)
            : 'Pasta principal'}</option>{projectGroupsByProjectId.get(emptySelections[index]?.projectId ?? '')?.secondaryWorktrees.map(({ project, worktree, status }) => {
            const group = projectGroupsByProjectId.get(project.id);
            return <option key={workspaceWorktreeOptionValue(project.id, worktree.id)} value={workspaceWorktreeOptionValue(project.id, worktree.id)} disabled={status !== 'active'}>{worktreeLabel(worktree.directory, project, group?.principal ?? project, status)}</option>;
          })}</select></label>
          <button type="button" disabled={!emptySelections[index]?.projectId || !emptySelections[index]?.worktreeId} onClick={() => {
            const selection = emptySelections[index];
            const group = projectGroupsByProjectId.get(selection?.projectId ?? '');
            if (selection && group) assignProject(index, group.principal.id, selection);
          }}>Abrir conversa</button>
          <button type="button" onClick={props.onAddProject}><Plus size={14} /> Adicionar projeto</button>
        </article>;
        const project = props.snapshot?.projects.find((item) => item.id === slot.projectId);
        const context = props.snapshot ? contextFor(props.snapshot, slot) : null;
        if (!project || !context) return <article className="workspace-slot workspace-slot--invalid" key={`${slot.projectId}:${slot.worktreeId}`}><p>Projeto ou worktree indisponível no catálogo.</p><button type="button" onClick={() => workspaceSlotsStore.close(index)}>Fechar card</button></article>;
        return <WorkspaceSlotCard key={`${slot.projectId}:${slot.worktreeId}`} index={index} slot={slot} project={project} projectGroup={projectGroupsByProjectId.get(project.id) ?? null} projectGroups={projectGroups} context={context} props={{ ...props, onFocus: focusProject }} />;
      })}
    </div>
    {focusedProjectId && <span className="workspace-grid__focus-note" role="status">Execuções e histórico permanecem independentes por conversa.</span>}
  </section>;
}
