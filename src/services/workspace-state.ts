import type { ChatAttachment, ChatMessage, ChatWorkMode, OpenCodeRuntimeEvent, OpenCodeSession, SessionActivity, SessionExecutionStatus, TaskProgressSnapshot, VisualPreviewRecord } from '../types';
import type { ModelSelection } from './opencode';
import { appendAssistantDelta, dedupeChatMessages } from './conversation';
import { executionStatusFromRuntimeEvent, mergeSessionActivity } from './opencode-events';
import { mergeTaskProgressBySession } from './task-progress';

export interface WorkspaceContext {
  instance: 'project' | 'personal';
  projectId: string | null;
  worktreeId: string | null;
  directory: string;
}

export interface OrchestratorOperationContext {
  runId: string;
  stageId: string;
  role: 'supervisor' | 'executor';
  phase: 'supervisorPlanning' | 'executorExecution' | 'supervisorReview' | 'executorCorrection';
}

export interface OperationReference {
  operationId: string;
  instanceId: string;
  kind: 'chat' | 'visual_preview';
  requestId: string | null;
  projectId: string | null;
  worktreeId: string | null;
  sessionId: string | null;
  instance: 'project' | 'personal';
  directory: string;
  providerId: string | null;
  modelId: string | null;
  variant: string | null;
  agentId: string | null;
  orchestratorContext?: OrchestratorOperationContext | null;
  status: 'preparing' | 'running' | 'unconfirmed' | 'cancelling' | 'completed' | 'failed' | 'interrupted' | 'cancelled';
  monitoringReady: boolean;
  progress: TaskProgressSnapshot | null;
  lastEventTimestamp: number | null;
  startedAt: number;
  finishedAt: number | null;
  error: string | null;
  result: { assistantMessageId: string | null; outcome: OperationReference['status'] } | null;
}

export interface SendCellTarget {
  slotIndex: number;
  context: WorkspaceContext;
  sessionId: string | null;
  directory: string;
  personal: boolean;
  model: ModelSelection | null;
}

export interface WorkspaceSessionState {
  messages: ChatMessage[];
  draft: string;
  composer: WorkspaceComposerState;
  selectedModel: ModelSelection | null;
  agentId: string | null;
  executionStatus: SessionExecutionStatus;
  executionError: string | null;
  error: string | null;
  sending: boolean;
  canCancel: boolean;
  cancelRequested: boolean;
  activities: SessionActivity[];
  taskProgress: TaskProgressSnapshot | null;
  events: OpenCodeRuntimeEvent[];
  visualPreviews: VisualPreviewRecord[];
  operations: OperationReference[];
  updatedAt: number;
}

export interface WorkspaceComposerState {
  attachmentMode: 'simple' | 'compare';
  attachments: ChatAttachment[];
  visualAnalysisAttachments: ChatAttachment[];
  currentImage: ChatAttachment | null;
  targetImage: ChatAttachment | null;
  objectiveReferences: ChatAttachment[];
  visualTargetRoute: string;
}

export interface WorkspaceState {
  context: WorkspaceContext;
  sessions: OpenCodeSession[];
  selectedSessionId: string | null;
  workMode: ChatWorkMode;
  defaultModel: ModelSelection | null;
  defaultAgentId: string | null;
  operations: OperationReference[];
  sessionStates: Record<string, WorkspaceSessionState>;
  updatedAt: number;
}

export function workspaceContextKey(context: WorkspaceContext): string {
  if (context.instance === 'personal') return JSON.stringify(['personal']);
  if (context.projectId && context.worktreeId) return JSON.stringify(['project', context.projectId, context.worktreeId]);
  const directory = context.directory.replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase();
  return JSON.stringify(['project-legacy', directory]);
}

export function workspaceSessionKey(context: WorkspaceContext, sessionId: string): string {
  return JSON.stringify([workspaceContextKey(context), sessionId]);
}

export function emptyWorkspaceSessionState(): WorkspaceSessionState {
  return {
    messages: [], draft: '', selectedModel: null, agentId: null,
    composer: { attachmentMode: 'simple', attachments: [], visualAnalysisAttachments: [], currentImage: null, targetImage: null, objectiveReferences: [], visualTargetRoute: '' },
    executionStatus: 'idle', executionError: null, error: null,
    sending: false, canCancel: false, cancelRequested: false,
    activities: [], taskProgress: null, events: [], visualPreviews: [], operations: [], updatedAt: Date.now(),
  };
}

function emptyWorkspace(context: WorkspaceContext): WorkspaceState {
  return {
    context: { ...context }, sessions: [], selectedSessionId: null, workMode: 'general',
    defaultModel: null, defaultAgentId: null, operations: [], sessionStates: {}, updatedAt: Date.now(),
  };
}

function cloneSessionState(session: WorkspaceSessionState): WorkspaceSessionState {
  return {
    ...session,
    messages: [...session.messages],
    composer: {
      ...session.composer,
      attachments: [...session.composer.attachments],
      visualAnalysisAttachments: [...session.composer.visualAnalysisAttachments],
      objectiveReferences: [...session.composer.objectiveReferences],
    },
    activities: [...session.activities],
    events: [...session.events],
    visualPreviews: [...session.visualPreviews],
    operations: [...session.operations],
  };
}

function viewSessionState(session: WorkspaceSessionState): WorkspaceSessionState {
  // Store updates replace arrays; rendering a card can share these read-only views without copying history.
  return { ...session, composer: { ...session.composer } };
}

export class WorkspaceStateStore {
  private readonly workspaces = new Map<string, WorkspaceState>();
  private readonly listeners = new Set<() => void>();
  private readonly contextListeners = new Map<string, Set<() => void>>();

  reset(): void {
    this.workspaces.clear();
    this.notify();
  }

  resolveContext(context: WorkspaceContext): WorkspaceContext {
    if (context.instance === 'personal') return { instance: 'personal', projectId: null, worktreeId: null, directory: '' };
    const directory = context.directory.replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase();
    for (const state of this.workspaces.values()) {
      const candidate = state.context;
      if (candidate.instance !== 'project') continue;
      const candidateDirectory = candidate.directory.replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase();
      if (candidateDirectory === directory && candidate.projectId && candidate.worktreeId) return { ...candidate };
    }
    return { ...context };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  subscribeContext(context: WorkspaceContext, listener: () => void): () => void {
    const key = workspaceContextKey(context);
    const listeners = this.contextListeners.get(key) ?? new Set<() => void>();
    listeners.add(listener);
    this.contextListeners.set(key, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.contextListeners.delete(key);
    };
  }

  private notify(context?: WorkspaceContext): void {
    for (const listener of this.listeners) listener();
    const notifyContext = (listeners: Set<() => void> | undefined) => {
      if (listeners) for (const listener of listeners) listener();
    };
    if (context) notifyContext(this.contextListeners.get(workspaceContextKey(context)));
    else for (const listeners of this.contextListeners.values()) notifyContext(listeners);
  }

  get(context: WorkspaceContext): WorkspaceState {
    const state = this.workspaces.get(workspaceContextKey(context)) ?? emptyWorkspace(context);
    return {
      ...state,
      context: { ...state.context },
      sessions: [...state.sessions],
      operations: [...state.operations],
      sessionStates: Object.fromEntries(Object.entries(state.sessionStates).map(([id, session]) => [id, cloneSessionState(session)])),
    };
  }

  getSummary(context: WorkspaceContext): WorkspaceState {
    const state = this.workspaces.get(workspaceContextKey(context)) ?? emptyWorkspace(context);
    return {
      ...state,
      context: { ...state.context },
      // These arrays are immutable-by-convention and replaced by patchWorkspace.
      sessions: state.sessions,
      operations: state.operations,
      sessionStates: {},
    };
  }

  getOperations(context: WorkspaceContext): OperationReference[] {
    return [...(this.workspaces.get(workspaceContextKey(context))?.operations ?? [])];
  }

  allOperations(): OperationReference[] {
    return [...this.workspaces.values()].flatMap((workspace) => workspace.operations);
  }

  getSessionOperations(context: WorkspaceContext, sessionId: string): OperationReference[] {
    return [...(this.workspaces.get(workspaceContextKey(context))?.sessionStates[sessionId]?.operations ?? [])];
  }

  getSessionMessages(context: WorkspaceContext, sessionId: string): ChatMessage[] {
    return [...(this.workspaces.get(workspaceContextKey(context))?.sessionStates[sessionId]?.messages ?? [])];
  }

  getSessionTaskProgress(context: WorkspaceContext, sessionId: string): TaskProgressSnapshot | null {
    return this.workspaces.get(workspaceContextKey(context))?.sessionStates[sessionId]?.taskProgress ?? null;
  }

  getForSession(context: WorkspaceContext, sessionId: string | null): WorkspaceState {
    const state = this.workspaces.get(workspaceContextKey(context)) ?? emptyWorkspace(context);
    const key = sessionId ?? '__draft__';
    const session = state.sessionStates[key];
    return {
      ...state,
      context: { ...state.context },
      sessions: state.sessions,
      operations: state.operations,
      sessionStates: session ? { [key]: viewSessionState(session) } : {},
    };
  }

  list(): WorkspaceState[] {
    return [...this.workspaces.values()].map((state) => this.get(state.context));
  }

  patchWorkspace(context: WorkspaceContext, patch: Partial<Omit<WorkspaceState, 'context' | 'sessionStates'>>): WorkspaceState {
    const key = workspaceContextKey(context);
    const previous = this.workspaces.get(key) ?? emptyWorkspace(context);
    const next = { ...previous, ...patch, context: { ...context }, updatedAt: Date.now() };
    this.workspaces.set(key, next);
    this.notify(context);
    return this.get(context);
  }

  patchSession(context: WorkspaceContext, sessionId: string, patch: Partial<WorkspaceSessionState>): WorkspaceSessionState {
    const key = workspaceContextKey(context);
    const workspace = this.workspaces.get(key) ?? emptyWorkspace(context);
    const previous = workspace.sessionStates[sessionId] ?? emptyWorkspaceSessionState();
    const next = {
      ...previous,
      ...patch,
      ...(patch.messages ? { messages: dedupeChatMessages(patch.messages) } : {}),
      updatedAt: Date.now(),
    };
    this.workspaces.set(key, {
      ...workspace,
      context: { ...context },
      sessionStates: { ...workspace.sessionStates, [sessionId]: next },
      updatedAt: Date.now(),
    });
    this.notify(context);
    return { ...next, messages: [...next.messages], activities: [...next.activities], events: [...next.events], operations: [...next.operations] };
  }

  beginOperation(
    context: WorkspaceContext,
    operation: Omit<OperationReference, 'projectId' | 'worktreeId' | 'sessionId' | 'instance' | 'directory' | 'status' | 'startedAt' | 'finishedAt' | 'error' | 'monitoringReady' | 'progress' | 'lastEventTimestamp' | 'result'> & { sessionId: string | null },
  ): OperationReference {
    const workspace = this.get(context);
    const reference: OperationReference = {
      ...operation,
      instanceId: operation.instanceId,
      kind: operation.kind,
      projectId: context.projectId,
      worktreeId: context.worktreeId,
      sessionId: operation.sessionId,
      instance: context.instance,
      directory: context.directory,
      status: 'preparing',
      monitoringReady: false,
      progress: null,
      lastEventTimestamp: null,
      startedAt: Date.now(),
      finishedAt: null,
      error: null,
      result: null,
    };
    this.patchWorkspace(context, { operations: [...workspace.operations, reference] });
    if (operation.sessionId) {
      const session = workspace.sessionStates[operation.sessionId] ?? emptyWorkspaceSessionState();
      this.patchSession(context, operation.sessionId, { operations: [...session.operations, reference] });
    }
    return reference;
  }

  attachOperationSession(context: WorkspaceContext, operationId: string, sessionId: string): void {
    const previousWorkspace = this.get(context);
    const operation = previousWorkspace.operations.find((item) => item.operationId === operationId);
    if (!operation) return;
    const updated = { ...operation, sessionId };
    this.patchWorkspace(context, { operations: previousWorkspace.operations.map((item) => item.operationId === operationId ? updated : item) });
    const priorSession = previousWorkspace.sessionStates[operation.sessionId ?? ''];
    if (priorSession) this.patchSession(context, operation.sessionId!, { operations: priorSession.operations.filter((item) => item.operationId !== operationId) });
    const targetSession = this.get(context).sessionStates[sessionId] ?? emptyWorkspaceSessionState();
    this.patchSession(context, sessionId, { operations: [...targetSession.operations.filter((item) => item.operationId !== operationId), updated] });
  }

  associateRequest(context: WorkspaceContext, operationId: string, requestId: string): void {
    this.updateOperation(context, operationId, (operation) => ({ ...operation, requestId }));
  }

  finishOperation(context: WorkspaceContext, operationId: string, status: OperationReference['status'], error: string | null = null, assistantMessageId: string | null = null): void {
    this.updateOperation(context, operationId, (operation) => ({
      ...operation,
      status,
      error,
      result: ['completed', 'failed', 'interrupted', 'cancelled'].includes(status) ? { assistantMessageId, outcome: status } : null,
      finishedAt: status === 'preparing' || status === 'running' ? null : Date.now(),
    }));
  }

  finishOperationForRequest(context: WorkspaceContext, requestId: string, status: OperationReference['status'], error: string | null = null, assistantMessageId: string | null = null): void {
    const operation = this.get(context).operations.find((item) => item.requestId === requestId);
    if (operation) this.finishOperation(context, operation.operationId, status, error, assistantMessageId);
  }

  upsertOperation(context: WorkspaceContext, operation: OperationReference): void {
    const workspace = this.get(context);
    const operations = [...workspace.operations.filter((item) => item.operationId !== operation.operationId), operation];
    this.patchWorkspace(context, { operations });
    if (!operation.sessionId) return;
    const session = this.get(context).sessionStates[operation.sessionId] ?? emptyWorkspaceSessionState();
    this.patchSession(context, operation.sessionId, {
      operations: [...session.operations.filter((item) => item.operationId !== operation.operationId), operation],
    });
  }

  recordRuntimeEvent(context: WorkspaceContext, event: OpenCodeRuntimeEvent): void {
    const previous = this.workspaces.get(workspaceContextKey(context))?.sessionStates[event.sessionId] ?? emptyWorkspaceSessionState();
    if (previous.events.some((item) => item.eventId === event.eventId)) return;
    const events = [...previous.events, event].slice(-2_000);
    const latestOperation = [...previous.operations]
      .filter((operation) => operation.sessionId === event.sessionId)
      .at(-1);
    const eventRequestId = event.taskProgressRequestId ?? event.requestId;
    const terminal = event.eventType === 'session.idle' || event.eventType === 'session.error'
      || (event.eventType === 'session.status' && event.activityStatus === 'completed');
    const terminalRequiresHistoryConfirmation = event.eventType === 'session.idle'
      || (event.eventType === 'session.status' && event.activityStatus === 'completed');
    const operationAlreadyTerminal = Boolean(latestOperation
      && ['completed', 'failed', 'interrupted', 'cancelled'].includes(latestOperation.status));
    const eventPredatesOperation = Boolean(latestOperation && event.eventTimestamp !== undefined
      && (event.eventTimestamp < latestOperation.startedAt
        || (latestOperation.lastEventTimestamp !== null && event.eventTimestamp < latestOperation.lastEventTimestamp)));
    const eventRequestMismatch = Boolean(latestOperation && eventRequestId && latestOperation.requestId !== eventRequestId);
    const eventRequestUncorrelated = Boolean(latestOperation
      && event.eventType !== 'transport.connected' && event.eventType !== 'transport.reconnecting'
      && (!latestOperation.requestId || eventRequestId !== latestOperation.requestId));
    const uncorrelatedTerminalEvent = Boolean(latestOperation && terminal
      && (!latestOperation.requestId || !eventRequestId || latestOperation.requestId !== eventRequestId));
    const unconfirmedNonterminalEvent = latestOperation?.status === 'unconfirmed' && !terminal;
    const preserveOperationState = Boolean(latestOperation && (operationAlreadyTerminal
      || eventPredatesOperation || eventRequestMismatch || eventRequestUncorrelated
      || terminalRequiresHistoryConfirmation || uncorrelatedTerminalEvent || unconfirmedNonterminalEvent));
    const messages = preserveOperationState ? previous.messages : event.textDelta && event.assistantMessageId
      ? appendAssistantDelta(previous.messages, event, new Date(event.eventTimestamp ?? Date.now()).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }), event.sessionId)
      : event.eventType === 'session.idle'
        ? previous.messages.map((message) => message.sessionId === event.sessionId && message.role === 'assistant' && message.streaming
          ? { ...message, streaming: false, final: true }
          : message)
        : previous.messages;
    const executionStatus = executionStatusFromRuntimeEvent(event) ?? previous.executionStatus;
    const activities = event.activityKind && !preserveOperationState
      ? mergeSessionActivity(previous.activities, event, event.sessionId)
      : previous.activities;
    const progressKey = workspaceSessionKey(context, event.sessionId);
    const currentProgress = previous.taskProgress ?? { steps: [], since: 0, updatedAt: null, activeToolSteps: {} };
    const progressByKey = mergeTaskProgressBySession({ [progressKey]: currentProgress }, progressKey, event, event.sessionId);
    const progressMatchesOperation = Boolean(latestOperation?.requestId
      && eventRequestId === latestOperation.requestId);
    const taskProgress = latestOperation && !progressMatchesOperation
      ? previous.taskProgress
      : progressByKey[progressKey] ?? null;
    this.patchSession(context, event.sessionId, {
      events, messages, activities,
      taskProgress,
      executionStatus: preserveOperationState ? previous.executionStatus : executionStatus,
      ...(!preserveOperationState && event.eventType === 'session.error' ? { executionError: event.detail ?? 'O OpenCode informou uma falha nesta sessão.' } : {}),
      ...(!preserveOperationState && terminal ? { sending: false, canCancel: false, cancelRequested: false } : {}),
      ...(!preserveOperationState && terminal && executionStatus === 'completed' ? { executionError: null } : {}),
    });
  }

  private updateOperation(context: WorkspaceContext, operationId: string, update: (operation: OperationReference) => OperationReference): void {
    const workspace = this.get(context);
    const stored = workspace.operations.find((operation) => operation.operationId === operationId);
    if (!stored) return;
    const updated = update(stored);
    this.patchWorkspace(context, { operations: workspace.operations.map((operation) => operation.operationId === operationId ? updated : operation) });
    for (const [sessionId, session] of Object.entries(workspace.sessionStates)) {
      if (!session.operations.some((operation) => operation.operationId === operationId)) continue;
      this.patchSession(context, sessionId, { operations: session.operations.map((operation) => operation.operationId === operationId ? updated : operation) });
      return;
    }
  }
}

export const workspaceStateStore = new WorkspaceStateStore();
