import { invoke } from '@tauri-apps/api/core';
import type { OpenCodeRuntimeEvent } from '../types';
import { workspaceContextKey, workspaceStateStore, type OperationReference, type OrchestratorOperationContext, type WorkspaceContext } from './workspace-state';
import { normalizedDirectory } from './project-environment';
interface NativeTaskOperationSnapshot {
  activeOperation: OperationReference | null;
  activeOperations: OperationReference[];
  maxConcurrentOperations: number;
  operations: OperationReference[];
}

const DEFAULT_MAX_CONCURRENT_OPERATIONS = 6;

const operationStatuses = new Set<OperationReference['status']>([
  'preparing', 'running', 'unconfirmed', 'cancelling', 'completed', 'failed', 'interrupted', 'cancelled',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isTaskProgressSnapshot(value: unknown): boolean {
  if (!isRecord(value) || !Array.isArray(value.steps) || !Number.isSafeInteger(value.since)
    || !(value.updatedAt === null || Number.isSafeInteger(value.updatedAt))) return false;
  return value.steps.every((step) => isRecord(step) && typeof step.content === 'string'
    && ['pending', 'executing', 'completed', 'failed', 'interrupted', 'cancelled', 'unconfirmed'].includes(String(step.status)));
}

function parseNativeOperation(value: unknown): OperationReference {
  if (!isRecord(value) || typeof value.operationId !== 'string' || typeof value.instanceId !== 'string'
    || !['chat', 'visual_preview'].includes(String(value.kind)) || !operationStatuses.has(value.status as OperationReference['status'])
    || !['project', 'personal'].includes(String(value.instance)) || typeof value.directory !== 'string'
    || typeof value.monitoringReady !== 'boolean' || !Number.isSafeInteger(value.startedAt)
    || !(value.lastEventTimestamp === null || Number.isSafeInteger(value.lastEventTimestamp))
    || !(value.finishedAt === null || Number.isSafeInteger(value.finishedAt))
    || !isNullableString(value.requestId) || !isNullableString(value.projectId) || !isNullableString(value.worktreeId)
    || !isNullableString(value.sessionId) || !isNullableString(value.providerId) || !isNullableString(value.modelId)
    || !isNullableString(value.variant) || !isNullableString(value.agentId) || !isNullableString(value.error)
    || !(value.progress === null || isTaskProgressSnapshot(value.progress))
    || !(value.result === null || (isRecord(value.result) && isNullableString(value.result.assistantMessageId)
      && operationStatuses.has(value.result.outcome as OperationReference['status'])))
    || !(value.orchestratorContext === undefined || value.orchestratorContext === null
      || (isRecord(value.orchestratorContext)
        && typeof value.orchestratorContext.runId === 'string'
        && /^[A-Za-z0-9_-]{1,128}$/.test(value.orchestratorContext.runId)
        && typeof value.orchestratorContext.stageId === 'string'
        && /^[A-Za-z0-9_-]{1,64}$/.test(value.orchestratorContext.stageId)
        && ['supervisor', 'executor'].includes(String(value.orchestratorContext.role))
        && ['supervisorPlanning', 'executorExecution', 'supervisorReview', 'executorCorrection'].includes(String(value.orchestratorContext.phase))
        && value.kind === 'chat' && typeof value.sessionId === 'string'))
    || (value.instance === 'project') !== (typeof value.projectId === 'string' && typeof value.worktreeId === 'string')) {
    throw new Error('O snapshot de operação retornado pelo coordenador nativo é inválido.');
  }
  return value as unknown as OperationReference;
}

function parseNativeSnapshot(value: unknown): NativeTaskOperationSnapshot {
  if (!isRecord(value) || !Array.isArray(value.operations) || !Array.isArray(value.activeOperations)
    || !Number.isSafeInteger(value.maxConcurrentOperations) || Number(value.maxConcurrentOperations) < 1
    || Number(value.maxConcurrentOperations) > DEFAULT_MAX_CONCURRENT_OPERATIONS) {
    throw new Error('O snapshot global de operações do coordenador nativo é inválido.');
  }
  const operations = value.operations.map(parseNativeOperation);
  const activeOperations = value.activeOperations.map(parseNativeOperation);
  const operationIds = new Set(operations.map((operation) => operation.operationId));
  if (operationIds.size !== operations.length) {
    throw new Error('O snapshot contém OperationIds duplicados.');
  }
  const activeOperation = value.activeOperation === null ? null : parseNativeOperation(value.activeOperation);
  if (activeOperation && (!operationIds.has(activeOperation.operationId)
    || !['preparing', 'running', 'unconfirmed', 'cancelling'].includes(activeOperation.status))) {
    throw new Error('A operação ativa não pertence ao snapshot do coordenador nativo.');
  }
  const activeIds = new Set(activeOperations.map((operation) => operation.operationId));
  if (activeIds.size !== activeOperations.length || activeOperations.some((operation) => !operationIds.has(operation.operationId)
    || !['preparing', 'running', 'unconfirmed', 'cancelling'].includes(operation.status))
    || activeOperations.length > Number(value.maxConcurrentOperations)) {
    throw new Error('A lista de operações ativas não pertence ao snapshot do coordenador nativo.');
  }
  if ((activeOperations.at(-1)?.operationId ?? null) !== (activeOperation?.operationId ?? null)) {
    throw new Error('A operação ativa não corresponde à lista de operações ativas.');
  }
  return { activeOperation, activeOperations, maxConcurrentOperations: Number(value.maxConcurrentOperations), operations };
}

export interface BeginTaskOperation {
  operationId: string;
  requestId?: string | null;
  sessionId: string | null;
  kind: OperationReference['kind'];
  providerId: string | null;
  modelId: string | null;
  variant: string | null;
  agentId: string | null;
  orchestratorContext?: OrchestratorOperationContext;
}

export class TaskCoordinator {
  readonly instanceId = `normandy-${crypto.randomUUID()}`;
  private readonly nativeOperationQueues = new Map<string, Promise<void>>();
  private readonly capacityLeases = new Set<string>();
  private readonly capacityWaiters: Array<{ operationId: string; resolve: (release: () => void) => void }> = [];
  private maxConcurrentOperations: number;

  constructor(maxConcurrentOperations = DEFAULT_MAX_CONCURRENT_OPERATIONS) {
    if (!Number.isSafeInteger(maxConcurrentOperations) || maxConcurrentOperations < 1 || maxConcurrentOperations > DEFAULT_MAX_CONCURRENT_OPERATIONS) {
      throw new Error('O limite de operações simultâneas é inválido.');
    }
    this.maxConcurrentOperations = maxConcurrentOperations;
  }

  private enqueueNativeOperation(operationId: string, action: () => Promise<void>): Promise<void> {
    const previous = this.nativeOperationQueues.get(operationId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(action);
    this.nativeOperationQueues.set(operationId, next);
    void next.then(
      () => { if (this.nativeOperationQueues.get(operationId) === next) this.nativeOperationQueues.delete(operationId); },
      () => { if (this.nativeOperationQueues.get(operationId) === next) this.nativeOperationQueues.delete(operationId); },
    );
    return next;
  }

  begin(context: WorkspaceContext, input: BeginTaskOperation): OperationReference {
    const active = this.getActiveOperations();
    const conflicting = active.find((operation) => workspaceContextKey({
      instance: operation.instance,
      projectId: operation.projectId,
      worktreeId: operation.worktreeId,
      directory: operation.directory,
    }) === workspaceContextKey(context)
      || normalizedDirectory(operation.directory) === normalizedDirectory(context.directory));
    if (conflicting) {
      throw new Error(`A operação ${conflicting.operationId} ainda está ${conflicting.status} nesta worktree.`);
    }
    if (active.length >= this.maxConcurrentOperations) {
      throw new Error(`O limite de ${this.maxConcurrentOperations} operações simultâneas foi atingido.`);
    }
    const operation = workspaceStateStore.beginOperation(context, {
      ...input,
      instanceId: this.instanceId,
      requestId: input.requestId ?? null,
      sessionId: input.sessionId,
    });
    return operation;
  }

  acquireCapacity(operationId: string, onQueued: () => void = () => undefined): Promise<() => void> {
    if (!operationId || this.capacityLeases.has(operationId)
      || this.capacityWaiters.some((waiter) => waiter.operationId === operationId)) {
      return Promise.reject(new Error('O identificador de execução já aguarda ou reserva capacidade.'));
    }
    return new Promise((resolve) => {
      const waiter = { operationId, resolve };
      this.capacityWaiters.push(waiter);
      this.drainCapacityQueue();
      if (this.capacityWaiters.includes(waiter)) onQueued();
    });
  }

  releaseCapacity(operationId: string): void {
    this.capacityLeases.delete(operationId);
    this.drainCapacityQueue();
  }

  queuedCount(): number {
    return this.capacityWaiters.length;
  }

  private drainCapacityQueue(): void {
    while (this.capacityWaiters.length > 0) {
      const unleasedActive = this.getActiveOperations().filter((operation) => !this.capacityLeases.has(operation.operationId)).length;
      if (unleasedActive + this.capacityLeases.size >= this.maxConcurrentOperations) return;
      const waiter = this.capacityWaiters.shift();
      if (!waiter) return;
      this.capacityLeases.add(waiter.operationId);
      waiter.resolve(() => this.releaseCapacity(waiter.operationId));
    }
  }

  async beginNative(context: WorkspaceContext, input: BeginTaskOperation): Promise<OperationReference> {
    const operation = parseNativeOperation(await invoke<unknown>('opencode_task_operation_begin', {
      input: {
        ...input,
        instanceId: this.instanceId,
        requestId: input.requestId ?? null,
        sessionId: input.sessionId,
        instance: context.instance,
        projectId: context.projectId,
        worktreeId: context.worktreeId,
        directory: context.directory,
      },
    }));
    this.mirrorNativeOperation(operation);
    return operation;
  }

  async refreshNativeSnapshot(): Promise<void> {
    const snapshot = parseNativeSnapshot(await invoke<unknown>('opencode_task_operation_snapshot'));
    this.maxConcurrentOperations = snapshot.maxConcurrentOperations;
    for (const operation of snapshot.operations) this.mirrorNativeOperation(operation);
  }

  mirrorNativeOperation(value: unknown): boolean {
    let operation: OperationReference;
    try {
      operation = parseNativeOperation(value);
    } catch {
      return false;
    }
    const context: WorkspaceContext = {
      instance: operation.instance,
      projectId: operation.projectId,
      worktreeId: operation.worktreeId,
      directory: operation.directory,
    };
    const existing = workspaceStateStore.get(context).operations.find((item) => item.operationId === operation.operationId);
    const terminalStatuses: OperationReference['status'][] = ['completed', 'failed', 'interrupted', 'cancelled'];
    if (existing && terminalStatuses.includes(existing.status)) {
      if (operation.status !== existing.status) return false;
      return true;
    }
    workspaceStateStore.upsertOperation(context, operation);
    if (['completed', 'failed', 'interrupted', 'cancelled'].includes(operation.status)) this.releaseCapacity(operation.operationId);
    return true;
  }

  private persistNativeStatus(operation: OperationReference, confirmedTerminal: boolean): void {
    if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return;
    void this.enqueueNativeOperation(operation.operationId, async () => {
      const nativeOperation = parseNativeOperation(await invoke<unknown>('opencode_task_operation_update', {
        operationId: operation.operationId,
        instanceId: operation.instanceId,
        requestId: operation.requestId,
        status: operation.status,
        error: operation.error,
        assistantMessageId: operation.result?.assistantMessageId ?? null,
        confirmedTerminal,
        monitoringReady: operation.monitoringReady,
      }));
      this.mirrorNativeOperation(nativeOperation);
    }).catch(() => undefined);
  }

  async attachSession(context: WorkspaceContext, operationId: string, sessionId: string): Promise<void> {
    workspaceStateStore.attachOperationSession(context, operationId, sessionId);
    const operation = workspaceStateStore.get(context).operations.find((item) => item.operationId === operationId);
    if (operation && typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      await this.enqueueNativeOperation(operationId, async () => {
        const nativeOperation = parseNativeOperation(await invoke<unknown>('opencode_task_operation_attach_session', {
          operationId, instanceId: operation.instanceId, sessionId,
        }));
        this.mirrorNativeOperation(nativeOperation);
      });
    }
  }

  async associateRequest(context: WorkspaceContext, operationId: string, requestId: string): Promise<void> {
    workspaceStateStore.associateRequest(context, operationId, requestId);
    const operation = workspaceStateStore.get(context).operations.find((item) => item.operationId === operationId);
    if (operation && typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      await this.enqueueNativeOperation(operationId, async () => {
        const nativeOperation = parseNativeOperation(await invoke<unknown>('opencode_task_operation_associate_request', {
          operationId, instanceId: operation.instanceId, requestId,
        }));
        this.mirrorNativeOperation(nativeOperation);
      });
    }
  }

  async reconcileNativeResponse(context: WorkspaceContext, operationId: string, requestId: string): Promise<OperationReference> {
    const existing = workspaceStateStore.get(context).operations.find((item) => item.operationId === operationId);
    if (!existing?.sessionId) throw new Error('A operação não está associada a uma sessão para reconciliar sua resposta.');
    if (existing.requestId !== requestId || existing.instance !== context.instance
      || existing.projectId !== context.projectId || existing.worktreeId !== context.worktreeId) {
      throw new Error('A correlação de reconciliação não corresponde à operação, sessão e worktree originais.');
    }
    const operation = parseNativeOperation(await invoke<unknown>('opencode_task_operation_reconcile', {
      operationId, instanceId: existing.instanceId, requestId, sessionId: existing.sessionId,
    }));
    if (operation.operationId !== operationId || operation.instanceId !== existing.instanceId
      || operation.sessionId !== existing.sessionId || operation.requestId !== requestId
      || operation.projectId !== existing.projectId || operation.worktreeId !== existing.worktreeId
      || operation.status !== 'completed'
      || workspaceContextKey({ instance: operation.instance, projectId: operation.projectId, worktreeId: operation.worktreeId, directory: operation.directory }) !== workspaceContextKey(context)) {
      throw new Error('O resultado reconciliado não corresponde à operação e worktree do Orchestrator.');
    }
    workspaceStateStore.upsertOperation(context, operation);
    return operation;
  }

  markMonitoringReady(context: WorkspaceContext, operationId: string, ready = true): void {
    this.updateOperation(context, operationId, (operation) => ({
      ...operation,
      monitoringReady: ready,
      status: ready && operation.status === 'preparing' ? 'running' : operation.status,
    }));
    const operation = workspaceStateStore.get(context).operations.find((item) => item.operationId === operationId);
    if (operation) this.persistNativeStatus(operation, false);
  }

  markStatus(context: WorkspaceContext, operationId: string, status: OperationReference['status'], error: string | null = null, assistantMessageId: string | null = null): void {
    const current = workspaceStateStore.get(context).operations.find((operation) => operation.operationId === operationId);
    if (!current) return;
    if (['completed', 'failed', 'interrupted', 'cancelled'].includes(current.status)) return;
    if (['unconfirmed', 'cancelling'].includes(current.status) && ['preparing', 'running'].includes(status)) return;
    this.updateOperation(context, operationId, (operation) => ({
      ...operation,
      status,
      error,
      result: ['completed', 'failed', 'interrupted', 'cancelled'].includes(status) ? { assistantMessageId, outcome: status } : null,
      finishedAt: ['completed', 'failed', 'interrupted', 'cancelled'].includes(status) ? Date.now() : null,
    }));
    if (current.sessionId) {
      const executionStatus = status === 'preparing' ? 'preparing'
        : status === 'running' ? 'running'
          : status === 'unconfirmed' ? 'reconnecting'
            : status === 'cancelling' ? 'cancelling'
              : status;
      const terminal = ['completed', 'failed', 'interrupted', 'cancelled'].includes(status);
      workspaceStateStore.patchSession(context, current.sessionId, {
        executionStatus,
        executionError: error,
        ...(status === 'unconfirmed' ? { canCancel: true } : {}),
        ...(terminal ? { sending: false, canCancel: false, cancelRequested: false } : {}),
      });
    }
    const updated = workspaceStateStore.get(context).operations.find((operation) => operation.operationId === operationId);
    if (updated && ['completed', 'failed', 'interrupted', 'cancelled'].includes(status)) this.releaseCapacity(operationId);
    if (updated && status !== 'cancelling') this.persistNativeStatus(updated, ['completed', 'failed', 'interrupted', 'cancelled'].includes(status));
  }

  async confirmCompletedResponse(context: WorkspaceContext, operationId: string, requestId: string, assistantMessageId: string): Promise<void> {
    const operation = workspaceStateStore.get(context).operations.find((item) => item.operationId === operationId);
    if (!operation || operation.requestId !== requestId || operation.sessionId === null
      || operation.projectId !== context.projectId || operation.worktreeId !== context.worktreeId) {
      throw new Error('A resposta final não corresponde à operação, RequestId, sessão e worktree registrados.');
    }
    this.markStatus(context, operationId, 'completed', null, assistantMessageId);
    if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return;
    await this.enqueueNativeOperation(operationId, async () => {
      const nativeOperation = parseNativeOperation(await invoke<unknown>('opencode_task_operation_update', {
        operationId,
        instanceId: operation.instanceId,
        requestId,
        status: 'completed',
        error: null,
        assistantMessageId,
        confirmedTerminal: true,
        monitoringReady: true,
      }));
      if (nativeOperation.operationId !== operationId || nativeOperation.requestId !== requestId
        || nativeOperation.sessionId !== operation.sessionId || nativeOperation.status !== 'completed'
        || nativeOperation.result?.assistantMessageId !== assistantMessageId
        || nativeOperation.projectId !== context.projectId || nativeOperation.worktreeId !== context.worktreeId) {
        throw new Error('O processo nativo não confirmou o resultado final da operação correlacionada.');
      }
      this.mirrorNativeOperation(nativeOperation);
    });
  }

  requestCancel(context: WorkspaceContext, operationId: string): boolean {
    const operation = workspaceStateStore.get(context).operations.find((item) => item.operationId === operationId);
    if (!operation || !['preparing', 'running', 'unconfirmed'].includes(operation.status)) return false;
    this.markStatus(context, operationId, 'cancelling');
    if (operation.sessionId) workspaceStateStore.patchSession(context, operation.sessionId, { cancelRequested: true, canCancel: true });
    return true;
  }

  observeRuntimeEvent(context: WorkspaceContext, event: OpenCodeRuntimeEvent): OperationReference | null {
    if (context.instance === 'project' && event.directory
      && normalizedDirectory(event.directory) !== normalizedDirectory(context.directory)) return null;
    let operation = this.getOperationForSession(context, event.sessionId, event.requestId);
    if (!operation && event.requestId) {
      const pending = this.getOperationForSession(context, event.sessionId);
      const terminalEvent = event.eventType === 'session.error' || event.eventType === 'session.idle'
        || (event.eventType === 'session.status' && event.activityStatus === 'completed');
      if (pending?.requestId === null && terminalEvent) {
        this.markStatus(context, pending.operationId, 'unconfirmed', 'O evento terminal não corresponde a um RequestId associado à operação.');
        operation = this.getOperation(context, pending.operationId);
      }
    }
    if (operation && event.eventTimestamp !== undefined
      && (event.eventTimestamp < operation.startedAt
        || (operation.lastEventTimestamp !== null && event.eventTimestamp < operation.lastEventTimestamp))) {
      workspaceStateStore.recordRuntimeEvent(context, event);
      return operation;
    }
    workspaceStateStore.recordRuntimeEvent(context, event);
    if (!operation) return null;
    if (event.eventTimestamp !== undefined) {
      this.updateOperation(context, operation.operationId, (current) => ({ ...current, lastEventTimestamp: event.eventTimestamp! }));
    }
    const taskProgress = workspaceStateStore.get(context).sessionStates[event.sessionId]?.taskProgress ?? null;
    if (taskProgress) this.updateOperation(context, operation.operationId, (current) => ({ ...current, progress: taskProgress }));
    if (event.eventType === 'transport.reconnecting') this.markMonitoringReady(context, operation.operationId, false);
    else if (event.eventType === 'transport.connected') this.markMonitoringReady(context, operation.operationId, true);
    if (event.eventType === 'session.error') {
      if (!operation.requestId || event.requestId !== operation.requestId) {
        this.markStatus(context, operation.operationId, 'unconfirmed', 'O erro da sessão não pôde ser correlacionado com o RequestId desta operação.');
        return operation;
      }
      const status = event.activityStatus === 'cancelled' ? 'cancelled' : event.activityStatus === 'interrupted' ? 'interrupted' : 'failed';
      this.markStatus(context, operation.operationId, status, status === 'cancelled' ? null : event.detail ?? 'O OpenCode informou uma falha nesta operação.');
    } else if (operation.kind === 'chat' && (event.eventType === 'session.idle' || (event.eventType === 'session.status' && event.activityStatus === 'completed'))) {
      this.markStatus(context, operation.operationId, 'unconfirmed', operation.requestId && event.requestId === operation.requestId
        ? 'A sessão ficou inativa; a resposta final ainda está sendo reconciliada.'
        : 'O evento terminal não confirma o RequestId/resposta final desta operação.');
    }
    return operation;
  }

  recordRuntimeEvent(context: WorkspaceContext, event: OpenCodeRuntimeEvent): OperationReference | null {
    if (context.instance === 'project' && event.directory
      && normalizedDirectory(event.directory) !== normalizedDirectory(context.directory)) return null;
    workspaceStateStore.recordRuntimeEvent(context, event);
    if (event.requestId) return this.getOperationForSession(context, event.sessionId, event.requestId);
    return this.getOperationForSession(context, event.sessionId);
  }

  finishForRequest(context: WorkspaceContext, requestId: string, status: OperationReference['status'], error: string | null = null, assistantMessageId: string | null = null): void {
    const operation = workspaceStateStore.get(context).operations.find((item) => item.requestId === requestId);
    if (operation) this.markStatus(context, operation.operationId, status, error, assistantMessageId);
  }

  getActiveOperation(): OperationReference | null {
    return this.getActiveOperations().at(-1) ?? null;
  }

  getActiveOperations(): OperationReference[] {
    return workspaceStateStore.list().flatMap((workspace) => workspace.operations)
      .filter((operation) => ['preparing', 'running', 'unconfirmed', 'cancelling'].includes(operation.status))
      .sort((left, right) => left.startedAt - right.startedAt);
  }

  getOperation(context: WorkspaceContext, operationId: string): OperationReference | null {
    return workspaceStateStore.get(context).operations.find((operation) => operation.operationId === operationId) ?? null;
  }

  snapshot(): { activeOperation: OperationReference | null; activeOperations: OperationReference[]; maxConcurrentOperations: number; operations: OperationReference[] } {
    const operations = workspaceStateStore.list().flatMap((workspace) => workspace.operations)
      .sort((left, right) => left.startedAt - right.startedAt);
    const activeOperations = this.getActiveOperations();
    return {
      activeOperation: activeOperations.at(-1) ?? null,
      activeOperations,
      maxConcurrentOperations: this.maxConcurrentOperations,
      operations,
    };
  }

  getOperationForSession(context: WorkspaceContext, sessionId: string, requestId?: string): OperationReference | null {
    const operations = workspaceStateStore.get(context).operations.filter((operation) => operation.sessionId === sessionId);
    if (requestId) {
      const exact = operations.find((operation) => operation.requestId === requestId);
      return exact ?? null;
    }
    return operations.filter((operation) => operation.status === 'preparing' || operation.status === 'running' || operation.status === 'unconfirmed' || operation.status === 'cancelling').at(-1) ?? null;
  }

  getLatestOperationForSession(context: WorkspaceContext, sessionId: string): OperationReference | null {
    return workspaceStateStore.get(context).operations.filter((operation) => operation.sessionId === sessionId).at(-1) ?? null;
  }

  isActiveFor(context: WorkspaceContext): boolean {
    return this.getActiveFor(context) !== null;
  }

  getActiveFor(context: WorkspaceContext): OperationReference | null {
    return this.getActiveOperations().find((operation) => workspaceContextKey({
      instance: operation.instance,
      projectId: operation.projectId,
      worktreeId: operation.worktreeId,
      directory: operation.directory,
    }) === workspaceContextKey(context)) ?? null;
  }

  canNavigate(): boolean {
    return this.getActiveOperations().every((operation) => operation.monitoringReady);
  }

  protectsWatcher(context: WorkspaceContext, sessionId: string): boolean {
    return this.getActiveOperations().some((operation) => operation.monitoringReady && operation.sessionId === sessionId
      && workspaceContextKey({
        instance: operation.instance,
        projectId: operation.projectId,
        worktreeId: operation.worktreeId,
        directory: operation.directory,
      }) === workspaceContextKey(context));
  }

  projectStatuses(projectIds: readonly string[]): Record<string, OperationReference['status']> {
    const allowed = new Set(projectIds);
    const latest = new Map<string, OperationReference>();
    for (const workspace of workspaceStateStore.list()) {
      if (!workspace.context.projectId || !allowed.has(workspace.context.projectId)) continue;
      for (const operation of workspace.operations) {
        const previous = latest.get(operation.projectId!);
        if (!previous || operation.startedAt >= previous.startedAt) latest.set(operation.projectId!, operation);
      }
    }
    return Object.fromEntries([...latest].map(([projectId, operation]) => [projectId, operation.status]));
  }

  private updateOperation(context: WorkspaceContext, operationId: string, update: (operation: OperationReference) => OperationReference): void {
    const current = workspaceStateStore.get(context).operations.find((operation) => operation.operationId === operationId);
    if (!current) return;
    const status = update(current);
    if (status.status === current.status && status.monitoringReady === current.monitoringReady
      && status.requestId === current.requestId && status.lastEventTimestamp === current.lastEventTimestamp
      && status.progress === current.progress) return;
    // Store owns the snapshots; finishOperation keeps its status/error and timestamp contract.
    workspaceStateStore.patchWorkspace(context, {
      operations: workspaceStateStore.get(context).operations.map((operation) => operation.operationId === operationId ? status : operation),
    });
    for (const [sessionId, session] of Object.entries(workspaceStateStore.get(context).sessionStates)) {
      if (session.operations.some((operation) => operation.operationId === operationId)) {
        workspaceStateStore.patchSession(context, sessionId, {
          operations: session.operations.map((operation) => operation.operationId === operationId ? status : operation),
        });
        break;
      }
    }
  }
}

export const taskCoordinator = new TaskCoordinator();
