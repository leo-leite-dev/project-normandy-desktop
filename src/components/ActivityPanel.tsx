import { CheckCircle2, ChevronDown, ChevronRight, CircleDashed, CircleX, Clock3, FileText, ListTodo, LoaderCircle, MoreHorizontal, RefreshCw, ShieldAlert, Terminal, Trash2, X } from 'lucide-react';
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { ActivityDismissal, ConnectionState, ManualTaskCompletion, SessionActivity, SessionExecutionStatus, TaskConclusion, TaskConclusionStatus, TaskProgressSnapshot, TaskProgressStatus } from '../types';
import { activityDurationMs } from '../services/opencode-events';
import { requestActivityStreamReconnect } from '../services/opencode';
import { isProgrammingConclusion } from '../services/task-conclusions';
import { workspaceStateStore } from '../services/workspace-state';
import { TaskChangesDialog } from './TaskChangesDialog';
import { ProjectTabs } from './ProjectTabs';
import { ExecutionPresentationContext, TaskOperationNavigationContext, WorkspaceSectionContext } from './WorkspaceSectionContext';

interface Props {
  activities: SessionActivity[];
  status: SessionExecutionStatus;
  activeSessionId: string | null;
  permissionBusyId: string | null;
  onPermissionResponse: (permissionId: string, response: 'once' | 'reject') => Promise<void>;
  connection: ConnectionState;
  streamConnection: 'connected' | 'reconnecting' | 'unknown';
  lastEvent: { eventType: string; timestamp: number } | null;
  technicalError: string | null;
  conclusions: TaskConclusion[];
  taskLabel?: string;
  onReconnect?: () => Promise<void>;
  dismissals?: ActivityDismissal[];
  onDismissActivity?: (activity: SessionActivity) => Promise<void>;
  onDismissConclusion?: (conclusion: TaskConclusion) => Promise<void>;
  onSaveManualCompletion?: (conclusion: TaskConclusion, stepIndex: number, observation: string, evidenceUrl: string) => Promise<void>;
  onRemoveManualCompletion?: (conclusion: TaskConclusion, completion: ManualTaskCompletion) => Promise<void>;
}

interface DashboardLogsResizeStart {
  pointerId: number;
  startY: number;
  startHeight: number;
}

const DEFAULT_DASHBOARD_LOGS_HEIGHT = 320;
const MIN_DASHBOARD_OPERATIONS_HEIGHT = 152;

function cssPixels(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function blockHeight(element: HTMLElement): number {
  const rect = element.getBoundingClientRect();
  const style = getComputedStyle(element);
  return rect.height + cssPixels(style.marginTop) + cssPixels(style.marginBottom);
}

function dashboardLogsMinimumHeight(panel: HTMLElement | null): number {
  if (!panel) return 0;
  const panelStyle = getComputedStyle(panel);
  const fixedPanelHeight = [...panel.children]
    .filter((element) => {
      const style = getComputedStyle(element);
      return style.display !== 'none'
        && style.position !== 'absolute'
        && style.position !== 'fixed'
        && !element.classList.contains('activity-panel__expanded-content');
    })
    .reduce((sum, element) => sum + blockHeight(element as HTMLElement), 0);
  const expandedContent = panel.querySelector<HTMLElement>('.activity-panel__expanded-content');
  const body = expandedContent?.querySelector<HTMLElement>('.activity-panel__body');
  const fixedContentHeight = expandedContent
    ? [...expandedContent.children]
      .filter((element) => element !== body && getComputedStyle(element).display !== 'none')
      .reduce((sum, element) => sum + blockHeight(element as HTMLElement), 0)
      + blockHeight(expandedContent) - expandedContent.getBoundingClientRect().height
    : 0;
  const bodyMargins = body ? blockHeight(body) - body.getBoundingClientRect().height : 0;
  const padding = cssPixels(panelStyle.paddingTop) + cssPixels(panelStyle.paddingBottom);
  const borders = cssPixels(panelStyle.borderTopWidth) + cssPixels(panelStyle.borderBottomWidth);
  return Math.ceil(padding + borders + fixedPanelHeight + fixedContentHeight + bodyMargins + MIN_DASHBOARD_OPERATIONS_HEIGHT);
}

function dashboardLogsRowHeight(collapsed: boolean, expandedHeight: number | null): number | 'auto' | null {
  if (collapsed) return 'auto';
  return expandedHeight;
}

function dashboardLogsResizeBounds(workspace: HTMLElement | null): { min: number; max: number } {
  const width = window.innerWidth;
  if (width <= 760) {
    const min = 110;
    return { min, max: Math.max(min, Math.round(window.innerHeight * 0.62)) };
  }
  const viewportHeight = window.innerHeight;
  const preview = workspace?.querySelector<HTMLElement>('.visual-preview');
  const widthRangeMinimum = width <= 1100
    ? preview
      ? Math.min(270, viewportHeight * .3) + Math.min(140, viewportHeight * .2)
      : Math.min(270, viewportHeight * .3) + Math.min(200, viewportHeight * .22)
    : Math.min(330, Math.max(0, viewportHeight - 303));
  const workspaceStyle = workspace ? getComputedStyle(workspace) : null;
  const padding = workspaceStyle ? cssPixels(workspaceStyle.paddingTop) + cssPixels(workspaceStyle.paddingBottom) : 0;
  const gap = workspaceStyle ? cssPixels(workspaceStyle.rowGap || workspaceStyle.gap) : 0;
  const rowCount = width <= 1100 ? 4 : 3;
  const workspaceHeight = workspace?.clientHeight || Math.max(0, viewportHeight - 68);
  const securityNoteHeight = workspace?.querySelector<HTMLElement>('.security-note')?.getBoundingClientRect().height ?? 18;
  const previewHeightMinimum = width <= 1100 ? Math.min(150, viewportHeight * .15) : Math.min(180, viewportHeight * .12);
  const rowsBelowLogs = preview ? Math.max(securityNoteHeight, previewHeightMinimum) : securityNoteHeight;
  const chat = workspace?.querySelector<HTMLElement>('.chat');
  let minimumChatRemainder = 280;
  if (chat) {
    const chatStyle = getComputedStyle(chat);
    const messages = chat.querySelector<HTMLElement>('.chat__messages');
    const fixedChildren = [...chat.children].filter((child) => child !== messages)
      .filter((child) => {
        const style = getComputedStyle(child);
        return style.display !== 'none' && style.position !== 'absolute' && style.position !== 'fixed';
      })
      .reduce((sum, child) => {
        const rect = child.getBoundingClientRect();
        const style = getComputedStyle(child);
        return sum + rect.height + Number.parseFloat(style.marginTop || '0') + Number.parseFloat(style.marginBottom || '0');
      }, 0);
    const visibleChildren = [...chat.children].filter((child) => getComputedStyle(child).display !== 'none').length;
    const rowGap = cssPixels(chatStyle.rowGap || chatStyle.gap);
    minimumChatRemainder = fixedChildren + Math.max(0, visibleChildren - 1) * rowGap + 48;
  }
  const fallbackAvailable = workspaceHeight - padding - gap * (rowCount - 1) - widthRangeMinimum - rowsBelowLogs;
  const availableForLogs = (chat?.getBoundingClientRect().height ?? fallbackAvailable) - (chat ? minimumChatRemainder : 0);
  const max = Math.max(0, Math.min(Math.round(viewportHeight * .62), availableForLogs));
  const requestedMin = width <= 1100 ? 140 : 150;
  const panelMin = dashboardLogsMinimumHeight(workspace?.querySelector<HTMLElement>('.activity-panel--dashboard-logs') ?? null);
  const min = Math.min(Math.max(requestedMin, panelMin), max);
  return { min, max: Math.max(min, max) };
}

export const ActivityTaskLabelContext = createContext<string | null>(null);

const statusLabel: Record<SessionActivity['status'], string> = {
  waiting: 'Aguardando',
  running: 'Executando',
  completed: 'Concluído',
  failed: 'Falhou',
  cancelled: 'Cancelado',
  interrupted: 'Interrompido',
  awaiting_authorization: 'Aguardando autorização',
};

const executionLabel: Record<SessionExecutionStatus, string> = {
  idle: 'Sem operação em andamento',
  queued: 'Aguardando vaga para iniciar',
  preparing: 'Preparando solicitação',
  checking_session: 'Verificando estado da sessão',
  waiting_model: 'Aguardando resposta do modelo',
  running: 'Execução ativa',
  running_tool: 'Executando ferramenta',
  testing: 'Executando operações',
  awaiting_authorization: 'Aguardando autorização',
  awaiting_input: 'Aguardando resposta no Chat',
  processing: 'Processando resultados',
  cancelling: 'Solicitando interrupção',
  completed: 'Tarefa concluída',
  failed: 'Falha na execução',
  cancelled: 'Execução cancelada',
  interrupted: 'Interrompida pelo OpenCode',
  reconnecting: 'Reconectando ao fluxo de atividades',
};

function durationLabel(duration: number | null): string {
  if (duration === null) return 'duração não informada';
  const totalSeconds = Math.floor(duration / 1_000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0 ? `${minutes} min ${seconds} s` : `${seconds} s`;
}

function connectionLabel(connection: ConnectionState): string {
  switch (connection) {
    case 'connected': return 'Servidor conectado';
    case 'checking': return 'Conectando servidor';
    case 'disconnected': return 'Servidor indisponível';
    case 'error': return 'Erro no servidor';
    case 'web_preview': return 'Prévia web';
  }
}

const conclusionStatusLabel: Record<TaskConclusionStatus, string> = {
  completed: 'Concluída',
  incomplete: 'Incompleta',
  pending: 'Pendente',
  partially_completed: 'Parcialmente concluída',
  failed: 'Falhou',
  interrupted: 'Interrompida',
  paused: 'Pausada',
};

function conclusionTime(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return 'Horário não informado';
  return new Date(timestamp).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

function ActivityStatusIcon({ status }: { status: SessionActivity['status'] }) {
  if (status === 'completed') return <CheckCircle2 size={15} className="activity-item__status-icon activity-item__status-icon--done" />;
  if (status === 'failed' || status === 'cancelled' || status === 'interrupted') return <CircleX size={15} className="activity-item__status-icon activity-item__status-icon--failed" />;
  if (status === 'awaiting_authorization') return <ShieldAlert size={15} className="activity-item__status-icon activity-item__status-icon--permission" />;
  if (status === 'running') return <LoaderCircle size={15} className="activity-item__status-icon spin" />;
  return <CircleDashed size={15} className="activity-item__status-icon" />;
}

export function ActivityPanel({ activities, status, activeSessionId, permissionBusyId, onPermissionResponse, onSaveManualCompletion, onRemoveManualCompletion, onDismissActivity, onDismissConclusion, dismissals = [], connection, streamConnection, lastEvent, technicalError, conclusions, taskLabel, onReconnect }: Props) {
  const contextualTaskLabel = useContext(ActivityTaskLabelContext);
  const operationNavigation = useContext(TaskOperationNavigationContext);
  const executionPresentation = useContext(ExecutionPresentationContext);
  const displayedStatus = executionPresentation.status ?? status;
  const displayedTechnicalError = executionPresentation.status ? executionPresentation.error : technicalError;
  const dashboardLogsView = useContext(WorkspaceSectionContext)?.section === 'chat';
  const projectTabs = useContext(WorkspaceSectionContext)?.projectTabs;
  const panelRef = useRef<HTMLElement>(null);
  const resizeStartRef = useRef<DashboardLogsResizeStart | null>(null);
  const autoCollapsedQuestionRef = useRef<string | null>(null);
  const [dashboardCollapsed, setDashboardCollapsed] = useState(false);
  const [dashboardLogsHeight, setDashboardLogsHeight] = useState<number | null>(null);
  const [dashboardAutomaticHeight, setDashboardAutomaticHeight] = useState(DEFAULT_DASHBOARD_LOGS_HEIGHT);
  const [dashboardCollapsedChatHeight, setDashboardCollapsedChatHeight] = useState<number | null>(null);
  const [expanded, setExpanded] = useState<string | null>(() => activities.find((activity) => activity.tool === 'question'
    && (activity.status === 'running' || activity.status === 'waiting'))?.id ?? null);
  const [operationsOpen, setOperationsOpen] = useState(true);
  const [reconnecting, setReconnecting] = useState(false);
  const [reconnectError, setReconnectError] = useState<string | null>(null);
  const [permissionError, setPermissionError] = useState<string | null>(null);
  const [expandedConclusion, setExpandedConclusion] = useState<string | null>(null);
  const [conclusionTab, setConclusionTab] = useState<'result' | 'steps'>('result');
  const [changesConclusion, setChangesConclusion] = useState<TaskConclusion | null>(null);
  const [now, setNow] = useState(Date.now());
  const [dismissError, setDismissError] = useState<string | null>(null);
  const dismissedActivityIds = new Set(dismissals.filter((item) => item.sessionId === activeSessionId && item.recordKind === 'activity').map((item) => item.recordId));
  const visibleActivities = activities.filter((activity) => !dismissedActivityIds.has(activity.id));
  const timelineActivities = [...visibleActivities].sort((left, right) => (right.updatedAt ?? right.timestamp) - (left.updatedAt ?? left.timestamp));
  const dismissedConclusionIds = new Set(dismissals.filter((item) => item.sessionId === activeSessionId && item.recordKind === 'conclusion').map((item) => item.recordId));
  const visibleConclusions = conclusions.filter((conclusion) => !dismissedConclusionIds.has(conclusion.id));
  const currentChangesConclusion = changesConclusion
    ? conclusions.find((conclusion) => conclusion.id === changesConclusion.id
      && conclusion.sessionId === changesConclusion.sessionId
      && conclusion.requestId === changesConclusion.requestId) ?? changesConclusion
    : null;
  const hasActiveActivities = visibleActivities.some((activity) => activity.status === 'running' || activity.status === 'waiting' || activity.status === 'awaiting_authorization');
  const activeOperations = timelineActivities.filter((activity) => activity.status === 'running' || activity.status === 'waiting' || activity.status === 'awaiting_authorization').slice(0, 3);
  const activeQuestion = timelineActivities.find((activity) => activity.tool === 'question'
    && (activity.status === 'running' || activity.status === 'waiting'));

  useLayoutEffect(() => {
    if (!dashboardLogsView) return;
    const workspace = panelRef.current?.closest<HTMLElement>('.workspace--dashboard');
    if (!workspace) return;
    const applyRowHeight = () => {
      let height = dashboardLogsRowHeight(dashboardCollapsed, dashboardLogsHeight);
      workspace.classList.toggle('workspace--dashboard-logs-collapsed', dashboardCollapsed);
      workspace.style.removeProperty('--chat-dashboard-logs-chat-row-height');
      workspace.style.removeProperty('--chat-dashboard-logs-reference-row-height');
      if (height === null) {
        workspace.classList.remove('workspace--dashboard-logs-resized');
        workspace.style.removeProperty('--chat-dashboard-logs-row-height');
        const { max } = dashboardLogsResizeBounds(workspace);
        const preferredHeight = Math.min(520, Math.max(DEFAULT_DASHBOARD_LOGS_HEIGHT, Math.round(window.innerHeight * .38)));
        const minimumHeight = dashboardLogsMinimumHeight(panelRef.current);
        const defaultHeight = Math.min(max, Math.max(preferredHeight, minimumHeight));
        workspace.style.setProperty('--chat-dashboard-logs-height', `${defaultHeight}px`);
        setDashboardAutomaticHeight(defaultHeight);
        return;
      }
      if (typeof height === 'number') {
        const { min, max } = dashboardLogsResizeBounds(workspace);
        height = Math.max(min, Math.min(max, height));
      }
      workspace.classList.add('workspace--dashboard-logs-resized');
      workspace.style.setProperty('--chat-dashboard-logs-row-height', typeof height === 'number' ? `${height}px` : height);
      workspace.style.setProperty('--chat-dashboard-logs-height', `${typeof height === 'number' ? height : 42}px`);
      if (window.innerWidth <= 760 && dashboardCollapsed && dashboardCollapsedChatHeight !== null) {
        workspace.style.setProperty('--chat-dashboard-logs-chat-row-height', `${dashboardCollapsedChatHeight}px`);
      }
    };
    applyRowHeight();
    window.addEventListener('resize', applyRowHeight);
    return () => {
      window.removeEventListener('resize', applyRowHeight);
      workspace.classList.remove('workspace--dashboard-logs-resized');
      workspace.classList.remove('workspace--dashboard-logs-collapsed');
      workspace.style.removeProperty('--chat-dashboard-logs-row-height');
      workspace.style.removeProperty('--chat-dashboard-logs-height');
      workspace.style.removeProperty('--chat-dashboard-logs-chat-row-height');
      workspace.style.removeProperty('--chat-dashboard-logs-reference-row-height');
    };
  }, [dashboardCollapsed, dashboardCollapsedChatHeight, dashboardLogsHeight, dashboardLogsView]);

  useEffect(() => {
    const onPointerMove = (event: PointerEvent) => {
      const resize = resizeStartRef.current;
      if (!resize || event.pointerId !== resize.pointerId) return;
      const workspace = panelRef.current?.closest<HTMLElement>('.workspace--dashboard');
      if (!workspace) return;
      const { min, max } = dashboardLogsResizeBounds(workspace);
      const height = Math.max(min, Math.min(max, resize.startHeight + resize.startY - event.clientY));
      setDashboardLogsHeight(height);
    };
    const onPointerEnd = (event: PointerEvent) => {
      if (resizeStartRef.current?.pointerId === event.pointerId) resizeStartRef.current = null;
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerEnd);
    window.addEventListener('pointercancel', onPointerEnd);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerEnd);
      window.removeEventListener('pointercancel', onPointerEnd);
      resizeStartRef.current = null;
    };
  }, []);

  function toggleDashboardCollapsed() {
    if (dashboardCollapsed) {
      setDashboardCollapsedChatHeight(null);
      setDashboardCollapsed(false);
      return;
    }
    const workspace = panelRef.current?.closest<HTMLElement>('.workspace--dashboard');
    const chatHeight = workspace?.querySelector('.chat')?.getBoundingClientRect().height ?? 420;
    const measuredLogsHeight = panelRef.current?.getBoundingClientRect().height ?? 0;
    const logsHeight = measuredLogsHeight > 0 ? measuredLogsHeight : dashboardAutomaticHeight;
    setDashboardCollapsedChatHeight(Math.max(420, Math.round(chatHeight + logsHeight - 42)));
    setDashboardCollapsed(true);
  }

  function resizeDashboardWithKeyboard(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const workspace = panelRef.current?.closest<HTMLElement>('.workspace--dashboard');
    if (!workspace) return;
    const { min, max } = dashboardLogsResizeBounds(workspace);
    const measuredHeight = panelRef.current?.getBoundingClientRect().height ?? 0;
    const current = dashboardLogsHeight ?? (measuredHeight > 0 ? measuredHeight : dashboardAutomaticHeight);
    const height = Math.max(min, Math.min(max, current + (event.key === 'ArrowUp' ? 16 : -16)));
    setDashboardLogsHeight(height);
  }

  function startDashboardResize(event: ReactPointerEvent<HTMLButtonElement>) {
    if (!dashboardLogsView || dashboardCollapsed) return;
    const workspace = panelRef.current?.closest<HTMLElement>('.workspace--dashboard');
    if (!workspace) return;
    event.preventDefault();
    const measured = panelRef.current?.getBoundingClientRect().height ?? 0;
    resizeStartRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startHeight: dashboardLogsHeight ?? (measured > 0 ? measured : dashboardAutomaticHeight),
    };
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* pointer capture é opcional no WebView. */ }
  }

  async function reconnect() {
    if (!activeSessionId || reconnecting) return;
    setReconnectError(null);
    setReconnecting(true);
    try { await (onReconnect ? onReconnect() : requestActivityStreamReconnect(activeSessionId)); }
    catch (reason) { setReconnectError(reason instanceof Error ? reason.message : 'Não foi possível reconectar ao fluxo de eventos.'); }
    finally { setReconnecting(false); }
  }

  useEffect(() => {
    if (!hasActiveActivities) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [hasActiveActivities]);

  useEffect(() => {
    if (!activeQuestion) {
      autoCollapsedQuestionRef.current = null;
      return;
    }
    setExpanded(activeQuestion.id);
    if (dashboardLogsView && window.innerWidth <= 760 && autoCollapsedQuestionRef.current !== activeQuestion.id) {
      autoCollapsedQuestionRef.current = activeQuestion.id;
      if (!dashboardCollapsed) toggleDashboardCollapsed();
    }
  }, [activeQuestion?.id, dashboardLogsView]);

  async function respond(permissionId: string, response: 'once' | 'reject') {
    setPermissionError(null);
    try { await onPermissionResponse(permissionId, response); }
    catch (reason) { setPermissionError(reason instanceof Error ? reason.message : 'Não foi possível responder à autorização.'); }
  }

  async function dismissActivity(activity: SessionActivity) {
    if (!activeSessionId || activity.sessionId !== activeSessionId || activity.status === 'completed' || !onDismissActivity) return;
    setDismissError(null);
    try { await onDismissActivity(activity); }
    catch (reason) { setDismissError(reason instanceof Error ? reason.message : 'Não foi possível remover a atividade da lista.'); }
  }

  async function dismissConclusion(conclusion: TaskConclusion) {
    if (!activeSessionId || conclusion.sessionId !== activeSessionId || conclusion.status === 'completed' || !onDismissConclusion) return;
    setDismissError(null);
    try { await onDismissConclusion(conclusion); }
    catch (reason) { setDismissError(reason instanceof Error ? reason.message : 'Não foi possível remover a conclusão da lista.'); }
  }

  const dashboardResizeBounds = dashboardLogsResizeBounds(panelRef.current?.closest<HTMLElement>('.workspace--dashboard') ?? null);
  const measuredDashboardLogsHeight = panelRef.current?.getBoundingClientRect().height ?? 0;
  const renderedDashboardLogsHeight = dashboardLogsHeight ?? (measuredDashboardLogsHeight > 0 ? measuredDashboardLogsHeight : dashboardAutomaticHeight);
  const workOperationTabs = operationNavigation.operations.map((operation) => {
    const context = {
      instance: operation.instance,
      projectId: operation.projectId,
      worktreeId: operation.worktreeId,
      directory: operation.directory,
    } as const;
    const workspace = workspaceStateStore.getSummary(context);
    const sessionTitle = operation.sessionId
      ? workspace.sessions.find((session) => session.id === operation.sessionId)?.title
      : null;
    const projectName = operation.instance === 'personal'
      ? 'Conversa livre'
      : operation.directory.split(/[\\/]/).filter(Boolean).at(-1) ?? 'Projeto';
    const operationName = sessionTitle || (operation.sessionId ? `Sessão ${operation.sessionId.slice(0, 8)}` : 'Preparando sessão');
    return { operation, label: `${projectName} · ${operationName}` };
  });

  return (
    <section ref={panelRef} className={`panel activity-panel${dashboardLogsView ? ' activity-panel--dashboard-logs' : ''}${dashboardCollapsed ? ' activity-panel--dashboard-logs-collapsed' : ''}`} aria-label={dashboardLogsView ? 'Logs e terminal da sessão' : 'Atividades da sessão'}>
      {dashboardLogsView
        ? <div className="panel-heading activity-panel__dashboard-heading">
          <button type="button" className="activity-panel__collapse-toggle" aria-label={dashboardCollapsed ? 'Expandir Logs / Terminal' : 'Recolher Logs / Terminal'} aria-expanded={!dashboardCollapsed} aria-controls="activity-panel-expanded-content" onClick={toggleDashboardCollapsed}>
            {dashboardCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}<Terminal size={16} /><span>Logs / Terminal</span>
          </button>
          {projectTabs && <ProjectTabs {...projectTabs} />}
          {workOperationTabs.length > 0 && <div className="activity-panel__work-tabs" role="tablist" aria-label="Operações em execução">
            {workOperationTabs.map(({ operation, label }) => <button key={operation.operationId} type="button" role="tab" aria-selected={operation.operationId === operationNavigation.selectedOperationId} className={`activity-panel__work-tab activity-panel__work-tab--${operation.status}`} title={`${label} · ${operation.status}`} onClick={() => operationNavigation.onSelectOperation(operation.operationId)}>
              <span className="activity-panel__work-tab-indicator" aria-hidden="true" />{label}
            </button>)}
          </div>}
          <span className={`activity-live activity-live--${displayedStatus}`} role="status" aria-live="polite" title={executionLabel[displayedStatus]}>{displayedStatus === 'running' || displayedStatus === 'running_tool' || displayedStatus === 'testing' || displayedStatus === 'processing' ? <LoaderCircle size={11} className="spin" /> : <i />}{executionLabel[displayedStatus]}</span>
        </div>
        : <div className="panel-heading"><div><h2><ListTodo size={16} /> Atividades</h2></div><span className={`activity-live activity-live--${displayedStatus}`}>{displayedStatus === 'running' || displayedStatus === 'running_tool' || displayedStatus === 'testing' || displayedStatus === 'processing' ? <LoaderCircle size={11} className="spin" /> : <i />}{executionLabel[displayedStatus]}</span></div>}
      {dashboardLogsView && !dashboardCollapsed && <button type="button" className="activity-panel__resize-handle" role="separator" aria-orientation="horizontal" aria-label="Redimensionar altura de Logs / Terminal" aria-valuemin={dashboardResizeBounds.min} aria-valuemax={dashboardResizeBounds.max} aria-valuenow={renderedDashboardLogsHeight} aria-valuetext={`${Math.round(renderedDashboardLogsHeight)} px`} onPointerDown={startDashboardResize} onKeyDown={resizeDashboardWithKeyboard} />}
      <div id="activity-panel-expanded-content" className="activity-panel__expanded-content" hidden={dashboardCollapsed}>
      <div className="activity-connection"><span>{connectionLabel(connection)}</span><span className={`activity-connection__stream activity-connection__stream--${streamConnection}`} role="status">{streamConnection === 'connected' ? 'Eventos ao vivo conectados' : streamConnection === 'reconnecting' ? 'Reconectando eventos ao vivo' : 'Conexão dos eventos perdida ou não confirmada'}</span>{activeSessionId && connection !== 'web_preview' && streamConnection !== 'connected' && <button type="button" className="activity-reconnect" disabled={reconnecting} onClick={() => void reconnect()}><RefreshCw size={12} className={reconnecting ? 'spin' : undefined} />{reconnecting ? 'Conectando…' : 'Reconectar'}</button>}</div>
      {reconnectError && <p className="inline-error" role="alert">{reconnectError}</p>}
      {lastEvent && <p className="activity-last-event">Último evento: <code>{lastEvent.eventType}</code> · {new Date(lastEvent.timestamp).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</p>}
      <div className="activity-current" aria-live="polite">
        <span className="activity-current__label">Tarefa da sessão</span>
        <strong title={taskLabel ?? contextualTaskLabel ?? undefined}>{taskLabel ?? contextualTaskLabel ?? (activeSessionId ? 'Aguardando uma solicitação nesta sessão' : 'Selecione uma sessão')}</strong>
        {activeOperations.length > 0
          ? activeOperations.map((operation) => <p key={operation.id}><LoaderCircle size={12} className="spin" /><span>{operation.title}{operation.filePath ? ` · ${operation.filePath}` : operation.command ? ` · ${operation.command}` : ''}</span></p>)
          : <p><CircleDashed size={12} /><span>{executionLabel[displayedStatus]}</span></p>}
      </div>
      <div className="activity-panel__body">
       {!dashboardLogsView && <section className="activity-conclusions" aria-label="Conclusões das tarefas">
        <h3>Conclusões das tarefas <span>{visibleConclusions.length}</span></h3>
        {visibleConclusions.length === 0
          ? <p className="activity-conclusions__empty">{activeSessionId ? 'As conclusões aparecerão após o OpenCode registrar o fim da execução no histórico.' : 'Selecione uma sessão para consultar as conclusões registradas.'}</p>
          : <ol className="activity-conclusions__list">{visibleConclusions.map((conclusion) => {
            const isExpanded = expandedConclusion === conclusion.id;
            const dismissible = conclusion.status !== 'completed';
            return <li className={`activity-conclusion activity-conclusion--${conclusion.status}${dismissible ? ' activity-conclusion--dismissible' : ''}`} key={conclusion.id}>
              <button type="button" className="activity-conclusion__toggle" aria-label={`${isExpanded ? 'Recolher' : 'Abrir'} conclusão ${conclusion.title}`} aria-expanded={isExpanded} onClick={() => { setExpandedConclusion(isExpanded ? null : conclusion.id); setConclusionTab('result'); }}>
                <span className="activity-conclusion__heading"><strong>{conclusion.title}</strong><small>{conclusionTime(conclusion.timestamp)}</small></span>
                <span className={`activity-conclusion__status activity-conclusion__status--${conclusion.status}`}>{conclusionStatusLabel[conclusion.status]}</span>
                {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              </button>
              {dismissible && onDismissConclusion && <button type="button" className="activity-conclusion__dismiss" aria-label={`Excluir atividade ${conclusion.title} da lista`} title="Excluir da lista" onClick={() => void dismissConclusion(conclusion)}><Trash2 size={14} /></button>}
              {isExpanded && <div className="activity-conclusion__details">
                <div className="activity-conclusion__tabs" role="tablist" aria-label={`Detalhes de ${conclusion.title}`}>
                  <button type="button" role="tab" aria-selected={conclusionTab === 'result'} onClick={() => setConclusionTab('result')}>Resultado</button>
                  <button type="button" role="tab" aria-selected={conclusionTab === 'steps'} onClick={() => setConclusionTab('steps')}>Etapas</button>
                </div>
                {conclusionTab === 'result'
                  ? conclusion.responseOriginal
                    ? <div className="activity-conclusion__report activity-conclusion__markdown"><ReactMarkdown remarkPlugins={[remarkGfm]}>{conclusion.responseOriginal}</ReactMarkdown></div>
                    : <p className="activity-conclusions__empty">O histórico não contém uma resposta final associada a esta execução; não há relatório original disponível.</p>
                  : <ConclusionSteps conclusion={conclusion} onSaveManualCompletion={onSaveManualCompletion} onRemoveManualCompletion={onRemoveManualCompletion} />}
                <button type="button" className="activity-conclusion__changes" onClick={() => setChangesConclusion(conclusion)}>Ver alterações</button>
              </div>}
            </li>;
          })}</ol>}
       </section>}
        <details className="activity-technical-operations" open={operationsOpen} onToggle={(event) => setOperationsOpen(event.currentTarget.open)}>
          <summary>Operações OpenCode <span>{visibleActivities.length}</span></summary>
        {displayedTechnicalError && <details className="activity-technical-error"><summary>Detalhes técnicos da falha</summary><pre>{displayedTechnicalError}</pre></details>}
        {!activeSessionId && <div className="activity-empty"><div className="activity-empty__icon"><Clock3 size={19} /></div><div><strong>Aguardando sessão</strong><p>Selecione uma sessão para consultar as operações emitidas pelo OpenCode.</p></div></div>}
        {activeSessionId && visibleActivities.length === 0 && <div className="activity-empty"><div className="activity-empty__icon"><Clock3 size={19} /></div><div><strong>{activities.length > 0 ? 'Nenhum registro visível' : displayedStatus === 'idle' || displayedStatus === 'completed' ? 'Nenhuma operação registrada' : executionLabel[displayedStatus]}</strong><p>{activities.length > 0 ? 'Os registros removidos permanecem no histórico original do OpenCode.' : displayedStatus === 'reconnecting' ? 'A Normandy está tentando restabelecer o fluxo de eventos.' : 'As operações aparecerão quando o OpenCode emitir eventos para esta sessão.'}</p></div></div>}
       {timelineActivities.length > 0 && <ol className="activity-timeline">{timelineActivities.map((activity) => {
        const isExpanded = expanded === activity.id;
        const Icon = activity.kind === 'shell' || activity.kind === 'command' ? Terminal : activity.kind === 'permission' ? ShieldAlert : FileText;
        const time = new Date(activity.timestamp).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        return <li className={`activity-item activity-item--${activity.status}`} key={activity.id}>
          <div className="activity-item__rail"><ActivityStatusIcon status={activity.status} /></div>
          <div className="activity-item__content">
            <button type="button" className="activity-item__toggle" aria-label={`Detalhes da atividade ${activity.title}`} aria-expanded={isExpanded} onClick={() => setExpanded(isExpanded ? null : activity.id)}>
              <span className="activity-item__icon"><Icon size={14} /></span><span className="activity-item__summary"><strong>{activity.title}</strong><small>{activity.tool ? `${activity.tool} · ` : ''}{time} · {durationLabel(activityDurationMs(activity, now))}</small></span><span className={`activity-item__badge activity-item__badge--${activity.status}`}>{statusLabel[activity.status]}</span>{isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </button>
            {isExpanded && <div className="activity-item__details">
              {activity.tool === 'question' && <div className="activity-question-contract" role="note">
                <strong>Pergunta do agente</strong>
                <p>{activity.formId
                  ? `Formulário ${activity.formId} vinculado a esta sessão. A resposta no Chat é entregue pelo protocolo Forms e retoma a execução atual.`
                  : 'Esta chamada não possui um formulário Forms associado. A Normandy não enviará outra mensagem fingindo responder à execução pendente.'}</p>
              </div>}
              {activity.filePath && <p><span>Arquivo</span><code>{activity.filePath}</code></p>}
              {activity.command && <p><span>Comando</span><code>{activity.command}</code></p>}
              {activity.permission && <p><span>Permissão</span><code>{activity.permission}</code></p>}
              {activity.patterns && activity.patterns.length > 0 && <p><span>Escopo</span><code>{activity.patterns.join(', ')}</code></p>}
              {activity.tool === 'question' && activity.detail && <p><span>Argumentos recebidos do OpenCode</span></p>}
              {activity.detail && <pre>{activity.detail}</pre>}
              {activity.status === 'awaiting_authorization' && activity.permissionId && <div className="activity-item__permission-actions"><button type="button" className="primary-button" disabled={permissionBusyId === activity.permissionId} onClick={() => void respond(activity.permissionId!, 'once')}>{permissionBusyId === activity.permissionId ? 'Enviando…' : 'Aprovar uma vez'}</button><button type="button" className="secondary-button" disabled={permissionBusyId === activity.permissionId} onClick={() => void respond(activity.permissionId!, 'reject')}>Recusar</button></div>}
           </div>}
          </div>
          {activity.status !== 'completed' && onDismissActivity && <button type="button" className="activity-item__dismiss" aria-label={`Remover atividade ${activity.title} da lista`} title="Remover da lista" onClick={() => void dismissActivity(activity)}><Trash2 size={14} /></button>}
        </li>;
      })}</ol>}
      </details>
      </div>
      {permissionError && <p className="inline-error" role="alert">{permissionError}</p>}
      {dismissError && <p className="inline-error" role="alert">{dismissError}</p>}
      <div className="activity-footer"><Clock3 size={13} /><span>{activeSessionId ? `${visibleActivities.length} atividade(s) visível(is) desta sessão` : 'Eventos reais fornecidos pelo OpenCode'}</span></div>
      </div>
      {currentChangesConclusion && <TaskChangesDialog conclusion={currentChangesConclusion} onClose={() => setChangesConclusion(null)} />}
    </section>
  );
}

function ConclusionSteps({ conclusion, onSaveManualCompletion, onRemoveManualCompletion }: {
  conclusion: TaskConclusion;
  onSaveManualCompletion?: Props['onSaveManualCompletion'];
  onRemoveManualCompletion?: Props['onRemoveManualCompletion'];
}) {
  const progress = conclusion.taskProgress;
  const [menuStep, setMenuStep] = useState<number | null>(null);
  const [dialogStep, setDialogStep] = useState<number | null>(null);
  const [observation, setObservation] = useState('');
  const [evidenceUrl, setEvidenceUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const manualAllowed = Boolean(progress?.terminalOutcome && isProgrammingConclusion(conclusion) && onSaveManualCompletion && onRemoveManualCompletion);
  if (!progress?.steps.length) return <p className="activity-conclusions__empty">Esta requisição não registrou uma checklist estruturada.</p>;
  const endedAt = progress.terminalUpdatedAt ?? conclusion.timestamp;
  const duration = conclusion.durationMs ?? (progress.requestStartedAt && endedAt >= progress.requestStartedAt ? endedAt - progress.requestStartedAt : undefined);

  async function confirmManualCompletion() {
    if (dialogStep === null || !onSaveManualCompletion) return;
    setBusy(true);
    setError(null);
    try {
      await onSaveManualCompletion(conclusion, dialogStep, observation, evidenceUrl);
      setDialogStep(null);
      setObservation('');
      setEvidenceUrl('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível salvar a conclusão manual.');
    } finally {
      setBusy(false);
    }
  }

  return <div className="activity-conclusion__steps">
    <TaskStepsView
      progress={progress}
      manualCompletions={conclusion.manualCompletions ?? []}
      manualAllowed={manualAllowed}
      menuStep={menuStep}
      onToggleMenu={(index) => setMenuStep(menuStep === index ? null : index)}
      onBeginManual={(index) => { setMenuStep(null); setDialogStep(index); setObservation(''); setEvidenceUrl(''); setError(null); }}
      onUndoManual={onRemoveManualCompletion ? (record) => { void onRemoveManualCompletion(conclusion, record).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : 'Não foi possível desfazer a conclusão manual.')); } : undefined}
    />
    {error && <p className="inline-error" role="alert">{error}</p>}
    {dialogStep !== null && <div className="manual-completion-backdrop" role="presentation">
      <section className="manual-completion-dialog" role="dialog" aria-modal="true" aria-labelledby="manual-completion-title">
        <button type="button" className="icon-button manual-completion-dialog__close" aria-label="Fechar confirmação" disabled={busy} onClick={() => setDialogStep(null)}><X size={16} /></button>
        <h3 id="manual-completion-title">Confirmar conclusão manual</h3>
        <p>{progress.steps[dialogStep]?.content}</p>
        <label>Observação (opcional)<textarea value={observation} maxLength={2_000} onChange={(event) => setObservation(event.target.value)} /></label>
        <label>Link de evidência (opcional)<input type="url" value={evidenceUrl} maxLength={2_048} placeholder="https://…" onChange={(event) => setEvidenceUrl(event.target.value)} /></label>
        {error && <p className="inline-error" role="alert">{error}</p>}
        <div className="manual-completion-dialog__actions"><button type="button" className="secondary-button" disabled={busy} onClick={() => setDialogStep(null)}>Cancelar</button><button type="button" className="primary-button" disabled={busy} onClick={() => void confirmManualCompletion()}>{busy ? 'Salvando…' : 'Confirmar concluída manualmente'}</button></div>
      </section>
    </div>}
    <p className="activity-conclusion__duration">{duration === undefined ? 'Duração não disponível' : `Duração: ${durationLabel(duration)}`}</p>
  </div>;
}

function TaskStepsView({ progress, manualCompletions = [], manualAllowed = false, menuStep, onToggleMenu, onBeginManual, onUndoManual }: {
  progress: TaskProgressSnapshot;
  manualCompletions?: ManualTaskCompletion[];
  manualAllowed?: boolean;
  menuStep?: number | null;
  onToggleMenu?: (index: number) => void;
  onBeginManual?: (index: number) => void;
  onUndoManual?: (record: ManualTaskCompletion) => void;
}) {
  if (!progress.steps.length) return null;
  const manualForStep = (index: number, content: string) => manualCompletions.find((record) => record.stepIndex === index && record.stepContent === content);
  const completed = progress.steps.filter((step) => step.status === 'completed').length
    + progress.steps.reduce((count, step, index) => count + (step.status !== 'completed' && manualForStep(index, step.content) ? 1 : 0), 0);
  const percentage = Math.round((completed / progress.steps.length) * 100);
  const stepStatusLabel: Record<TaskProgressStatus, string> = {
    pending: 'Planejada', executing: 'Executando', completed: 'Concluída', failed: 'Falhou',
    interrupted: 'Interrompida', cancelled: 'Interrompida', unconfirmed: 'Sem confirmação',
  };
  return <div className="activity-conclusion__steps">
    <ol>{progress.steps.map((step, index) => {
      const manual = step.status === 'completed' ? undefined : manualForStep(index, step.content);
      const showMenu = manualAllowed && step.status !== 'completed';
      return <li className={`activity-conclusion__step activity-conclusion__step--${manual ? 'manual' : step.status}`} key={`${index}:${step.content}`}>
        <span className="activity-conclusion__step-label"><strong>{manual || step.status === 'completed' ? '✓' : step.status === 'failed' || step.status === 'interrupted' || step.status === 'cancelled' ? '!' : '○'}</strong><span>{step.content}{manual && <><small className="manual-completion-badge">Concluída manualmente</small>{manual.observation && <small className="manual-completion-note">{manual.observation}</small>}{manual.evidenceUrl && <a className="manual-completion-evidence" href={manual.evidenceUrl} target="_blank" rel="noreferrer">Ver evidência</a>}</>}</span><small>{manual ? 'Concluída manualmente' : stepStatusLabel[step.status]}</small>{showMenu && <span className="manual-completion-menu-wrap">
          <button type="button" className="manual-completion-menu-trigger" aria-label={`Opções da etapa ${step.content}`} aria-haspopup="menu" aria-expanded={menuStep === index} onClick={() => onToggleMenu?.(index)}><MoreHorizontal size={15} /></button>
          {menuStep === index && <span className="manual-completion-menu" role="menu">{manual
            ? <button type="button" role="menuitem" onClick={() => onUndoManual?.(manual)}>Desfazer conclusão manual</button>
            : <button type="button" role="menuitem" onClick={() => onBeginManual?.(index)}>Concluída manualmente</button>}</span>}
        </span>}</span>
      </li>;
    })}</ol>
    <div className="activity-conclusion__overall"><strong>Atividades concluídas</strong><span>{completed} de {progress.steps.length} concluídas — {percentage}%</span></div>
    <div className="activity-conclusion__step-meter" role="progressbar" aria-label="Atividades concluídas" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percentage}>
      <span style={{ width: `${percentage}%` }} />
    </div>
  </div>;
}
