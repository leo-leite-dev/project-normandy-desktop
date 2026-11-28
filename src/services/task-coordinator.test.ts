import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskCoordinator } from './task-coordinator';
import { workspaceStateStore, type WorkspaceContext } from './workspace-state';
import type { OpenCodeRuntimeEvent } from '../types';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

const workspaceA: WorkspaceContext = { instance: 'project', projectId: 'project-a', worktreeId: 'tree-a', directory: 'C:\\Projects\\A' };
const workspaceB: WorkspaceContext = { instance: 'project', projectId: 'project-b', worktreeId: 'tree-b', directory: 'C:\\Projects\\B' };

function operation(operationId: string, sessionId: string, kind: 'chat' | 'visual_preview' = 'chat') {
  return {
    operationId, requestId: null, sessionId, kind,
    providerId: 'provider-fixture', modelId: 'model-fixture', variant: 'high', agentId: 'agent-fixture',
  };
}

function idleEvent(overrides: Partial<OpenCodeRuntimeEvent> = {}): OpenCodeRuntimeEvent {
  return {
    instance: 'project', directory: workspaceA.directory, sessionId: 'session-a', eventId: 'event-idle',
    eventType: 'session.idle', requestId: 'request-a', ...overrides,
  };
}

beforeEach(() => { workspaceStateStore.reset(); vi.clearAllMocks(); });

describe('TaskCoordinator', () => {
  it('honors a configured limit of one without changing the default six-slot limit', () => {
    const coordinator = new TaskCoordinator(1);
    coordinator.begin(workspaceA, operation('operation-a', 'session-a'));
    expect(() => coordinator.begin(workspaceB, operation('operation-b', 'session-b'))).toThrow(/limite de 1/);
  });

  it('keeps equal opaque session IDs scoped to their own worktrees', async () => {
    const coordinator = new TaskCoordinator();
    coordinator.begin(workspaceA, { ...operation('operation-a', 'session-a'), sessionId: null });
    coordinator.begin(workspaceB, { ...operation('operation-b', 'session-b'), sessionId: null });
    await coordinator.attachSession(workspaceA, 'operation-a', 'session-shared');
    await coordinator.attachSession(workspaceB, 'operation-b', 'session-shared');
    expect(coordinator.getOperation(workspaceA, 'operation-a')?.sessionId).toBe('session-shared');
    expect(coordinator.getOperation(workspaceB, 'operation-b')?.sessionId).toBe('session-shared');
  });

  it('enforces an explicit two-operation limit and requires every active watcher before navigation', () => {
    const coordinator = new TaskCoordinator(2);
    const first = coordinator.begin(workspaceA, operation('operation-a', 'session-a'));
    const second = coordinator.begin(workspaceB, operation('operation-b', 'session-b'));
    expect(first).toMatchObject({ projectId: 'project-a', worktreeId: 'tree-a', instanceId: coordinator.instanceId, monitoringReady: false });
    expect(second).toMatchObject({ projectId: 'project-b', worktreeId: 'tree-b' });
    expect(coordinator.canNavigate()).toBe(false);
    expect(() => coordinator.begin(workspaceA, operation('operation-a2', 'session-a2'))).toThrow(/worktree/);
    const workspaceC: WorkspaceContext = { instance: 'project', projectId: 'project-c', worktreeId: 'tree-c', directory: 'C:\\Projects\\C' };
    expect(() => coordinator.begin(workspaceC, operation('operation-c', 'session-c'))).toThrow(/limite de 2/);

    coordinator.markMonitoringReady(workspaceA, 'operation-a');
    expect(coordinator.canNavigate()).toBe(false);
    coordinator.markMonitoringReady(workspaceB, 'operation-b');
    expect(coordinator.canNavigate()).toBe(true);
    expect(coordinator.protectsWatcher(workspaceA, 'session-a')).toBe(true);
    expect(coordinator.protectsWatcher(workspaceB, 'session-a')).toBe(false);
    expect(coordinator.projectStatuses(['project-a', 'project-b'])).toEqual({ 'project-a': 'running', 'project-b': 'running' });
  });

  it('queues a seventh operation and grants capacity automatically when one task finishes', async () => {
    const coordinator = new TaskCoordinator();
    const contexts: WorkspaceContext[] = Array.from({ length: 7 }, (_, index) => ({
      instance: 'project', projectId: `project-${index}`, worktreeId: `tree-${index}`, directory: `C:\\Projects\\${index}`,
    }));
    const releases: Array<() => void> = [];
    for (let index = 0; index < 6; index += 1) {
      releases.push(await coordinator.acquireCapacity(`operation-${index}`));
      coordinator.begin(contexts[index]!, operation(`operation-${index}`, `session-${index}`));
    }

    let markedQueued = false;
    const queuedCapacity = coordinator.acquireCapacity('operation-6', () => { markedQueued = true; });
    expect(markedQueued).toBe(true);
    expect(coordinator.queuedCount()).toBe(1);

    coordinator.markStatus(contexts[0]!, 'operation-0', 'completed');
    const releaseSeventh = await queuedCapacity;
    expect(coordinator.queuedCount()).toBe(0);
    expect(coordinator.getActiveOperations()).toHaveLength(5);

    releaseSeventh();
    releases.slice(1).forEach((release) => release());
  });

  it('stores a delayed completion in its origin and ignores a late event with a different RequestId', () => {
    const coordinator = new TaskCoordinator();
    coordinator.begin(workspaceA, operation('operation-a', 'session-a'));
    coordinator.markMonitoringReady(workspaceA, 'operation-a');
    coordinator.associateRequest(workspaceA, 'operation-a', 'request-current');

    expect(coordinator.observeRuntimeEvent(workspaceA, idleEvent({ eventId: 'old', requestId: 'request-old' }))).toBeNull();
    expect(coordinator.getActiveOperation()?.status).toBe('running');

    const terminal = idleEvent({ eventId: 'current', requestId: 'request-current' });
    coordinator.observeRuntimeEvent(workspaceA, terminal);
    expect(coordinator.getActiveOperation()?.status).toBe('unconfirmed');
    coordinator.markStatus(workspaceA, 'operation-a', 'completed', null, 'assistant-a');
    expect(coordinator.getActiveOperation()).toBeNull();
    expect(workspaceStateStore.get(workspaceA).sessionStates['session-a']?.events.map((event) => event.eventId)).toEqual(['old', 'current']);
    expect(workspaceStateStore.get(workspaceB).sessionStates['session-a']).toBeUndefined();
  });

  it('does not route a mismatched RequestId to the active operation in the same session', () => {
    const coordinator = new TaskCoordinator();
    coordinator.begin(workspaceA, operation('operation-a', 'session-a'));
    coordinator.associateRequest(workspaceA, 'operation-a', 'request-current');

    const event = idleEvent({ requestId: 'request-previous', eventTimestamp: Date.now() + 1 });
    expect(coordinator.recordRuntimeEvent(workspaceA, event)).toBeNull();
    expect(coordinator.getLatestOperationForSession(workspaceA, 'session-a'))
      .toMatchObject({ operationId: 'operation-a', requestId: 'request-current', status: 'preparing' });
  });

  it('accepts OpenCode history events whose Windows directory uses the verbatim prefix', () => {
    const coordinator = new TaskCoordinator();
    coordinator.begin(workspaceA, operation('operation-a', 'session-a'));
    coordinator.associateRequest(workspaceA, 'operation-a', 'request-a');

    const event = idleEvent({
      eventId: 'verbatim-history-event',
      eventType: 'message.part.updated',
      requestId: 'request-a',
      directory: `\\\\?\\${workspaceA.directory}`,
      eventTimestamp: Date.now() + 1,
      detail: 'Ferramenta todowrite registrada pelo OpenCode.',
    });

    expect(coordinator.recordRuntimeEvent(workspaceA, event)?.operationId).toBe('operation-a');
    expect(workspaceStateStore.get(workspaceA).sessionStates['session-a']?.events).toContainEqual(event);
  });

  it('keeps an unassociated terminal RequestId unconfirmed without adopting it', () => {
    const coordinator = new TaskCoordinator();
    coordinator.begin(workspaceA, { ...operation('operation-a', 'session-a'), requestId: null });

    const result = coordinator.observeRuntimeEvent(workspaceA, idleEvent({
      eventType: 'session.error', requestId: 'request-from-another-turn', eventTimestamp: Date.now() + 1,
    }));

    expect(result).toMatchObject({ operationId: 'operation-a', requestId: null, status: 'unconfirmed' });
    expect(coordinator.getOperation(workspaceA, 'operation-a')?.error).toMatch(/não corresponde a um RequestId/);
  });

  it('treats uncorrelated terminal events as unconfirmed and retains the operation slot', () => {
    const coordinator = new TaskCoordinator(2);
    coordinator.begin(workspaceA, operation('operation-a', 'session-a'));
    coordinator.associateRequest(workspaceA, 'operation-a', 'request-current');
    coordinator.observeRuntimeEvent(workspaceA, idleEvent({ eventId: 'uncorrelated', requestId: undefined }));
    expect(coordinator.getActiveOperation()).toMatchObject({ status: 'unconfirmed' });
    coordinator.begin(workspaceB, operation('operation-b', 'session-b'));
    const workspaceC: WorkspaceContext = { instance: 'project', projectId: 'project-c', worktreeId: 'tree-c', directory: 'C:\\Projects\\C' };
    expect(() => coordinator.begin(workspaceC, operation('operation-c', 'session-c'))).toThrow(/limite de 2/);
  });

  it('marks SSE transport loss as not monitor-ready and restores navigation readiness on reconnect', () => {
    const coordinator = new TaskCoordinator();
    coordinator.begin(workspaceA, operation('operation-a', 'session-a'));
    coordinator.markMonitoringReady(workspaceA, 'operation-a');
    expect(coordinator.canNavigate()).toBe(true);

    coordinator.observeRuntimeEvent(workspaceA, idleEvent({ eventId: 'transport-down', eventType: 'transport.reconnecting', requestId: undefined }));
    expect(coordinator.getActiveOperation()?.monitoringReady).toBe(false);
    expect(coordinator.canNavigate()).toBe(false);

    coordinator.observeRuntimeEvent(workspaceA, idleEvent({ eventId: 'transport-up', eventType: 'transport.connected', requestId: undefined }));
    expect(coordinator.getActiveOperation()?.monitoringReady).toBe(true);
    expect(coordinator.canNavigate()).toBe(true);
  });

  it('deduplicates repeated SSE IDs and does not let an earlier timestamp finish a newer request', () => {
    const coordinator = new TaskCoordinator();
    coordinator.begin(workspaceA, operation('operation-a', 'session-a'));
    coordinator.markMonitoringReady(workspaceA, 'operation-a');
    coordinator.associateRequest(workspaceA, 'operation-a', 'request-current');
    const stale = idleEvent({ eventId: 'duplicate-id', requestId: 'request-old', eventTimestamp: Date.now() - 10_000 });
    coordinator.observeRuntimeEvent(workspaceA, stale);
    coordinator.observeRuntimeEvent(workspaceA, stale);
    expect(coordinator.getActiveOperation()).toMatchObject({ operationId: 'operation-a', requestId: 'request-current', status: 'running' });
    expect(workspaceStateStore.get(workspaceA).sessionStates['session-a']?.events.filter((event) => event.eventId === 'duplicate-id')).toHaveLength(1);
  });

  it('ignores an out-of-order terminal event for the otherwise matching RequestId', () => {
    const coordinator = new TaskCoordinator();
    const startedOperation = coordinator.begin(workspaceA, operation('operation-a', 'session-a'));
    coordinator.markMonitoringReady(workspaceA, 'operation-a');
    coordinator.associateRequest(workspaceA, 'operation-a', 'request-current');
    coordinator.observeRuntimeEvent(workspaceA, idleEvent({
      eventId: 'request-start', eventType: 'session.next.text.started', requestId: 'request-current',
      eventTimestamp: startedOperation.startedAt + 20,
    }));

    coordinator.observeRuntimeEvent(workspaceA, idleEvent({
      eventId: 'older-terminal', eventType: 'session.error', activityStatus: 'failed', requestId: 'request-current',
      eventTimestamp: startedOperation.startedAt + 10,
    }));

    expect(coordinator.getOperation(workspaceA, 'operation-a')).toMatchObject({
      status: 'running', requestId: 'request-current', lastEventTimestamp: startedOperation.startedAt + 20,
    });
  });

  it('keeps a visual-preview task alive after agent idle until the preview receipt finishes it', () => {
    const coordinator = new TaskCoordinator();
    coordinator.begin(workspaceA, operation('operation-visual', 'session-a', 'visual_preview'));
    coordinator.markMonitoringReady(workspaceA, 'operation-visual');
    coordinator.associateRequest(workspaceA, 'operation-visual', 'request-a');
    coordinator.observeRuntimeEvent(workspaceA, idleEvent());
    expect(coordinator.getActiveOperation()?.status).toBe('running');

    coordinator.finishForRequest(workspaceA, 'request-a', 'completed', null, 'assistant-a');
    expect(coordinator.getActiveOperation()).toBeNull();
    expect(workspaceStateStore.get(workspaceA).operations[0]?.result).toEqual({ assistantMessageId: 'assistant-a', outcome: 'completed' });
  });

  it('cancels only the exact active operation and rejects repeat cancellation after completion', () => {
    const coordinator = new TaskCoordinator();
    coordinator.begin(workspaceA, operation('operation-a', 'session-a'));
    expect(coordinator.requestCancel(workspaceA, 'operation-a')).toBe(true);
    expect(coordinator.getActiveOperation()?.status).toBe('cancelling');
    expect(coordinator.requestCancel(workspaceA, 'missing-operation')).toBe(false);
    coordinator.markStatus(workspaceA, 'operation-a', 'cancelled');
    expect(coordinator.requestCancel(workspaceA, 'operation-a')).toBe(false);
    expect(workspaceStateStore.get(workspaceB).operations).toHaveLength(0);
    expect(coordinator.getActiveOperation()).toBeNull();
  });

  it('keeps a terminal result immutable when a stale native update arrives later', () => {
    const coordinator = new TaskCoordinator();
    coordinator.begin(workspaceA, operation('operation-a', 'session-a'));
    coordinator.associateRequest(workspaceA, 'operation-a', 'request-a');
    coordinator.markStatus(workspaceA, 'operation-a', 'completed', null, 'assistant-a');

    const terminal = workspaceStateStore.get(workspaceA).operations[0]!;
    expect(coordinator.getOperation(workspaceA, 'operation-a')).toMatchObject({ status: 'completed', requestId: 'request-a' });
    expect(coordinator.getOperation(workspaceB, 'operation-a')).toBeNull();
    expect(coordinator.mirrorNativeOperation({ ...terminal, status: 'running', finishedAt: null, result: null })).toBe(false);
    expect(coordinator.mirrorNativeOperation({ ...terminal, error: 'late stale error' })).toBe(true);
    coordinator.markStatus(workspaceA, 'operation-a', 'failed', 'late stale error');

    expect(workspaceStateStore.get(workspaceA).operations[0]).toMatchObject({
      operationId: 'operation-a', status: 'completed', error: null,
      result: { assistantMessageId: 'assistant-a', outcome: 'completed' },
    });
  });

  it('reconciles a persisted native operation using its original InstanceId after a WebView reload', async () => {
    const coordinator = new TaskCoordinator();
    const persisted = {
      operationId: 'operation-a', instanceId: 'original-tauri-instance', kind: 'chat', requestId: 'request-a',
      projectId: 'project-a', worktreeId: 'tree-a', sessionId: 'session-a', instance: 'project',
      directory: workspaceA.directory, providerId: 'provider-fixture', modelId: 'model-fixture', variant: null,
      agentId: 'plan', status: 'failed', monitoringReady: false, progress: null, lastEventTimestamp: null,
      startedAt: 1, finishedAt: 2, error: 'history recovery failed',
      result: { assistantMessageId: null, outcome: 'failed' },
    };
    coordinator.mirrorNativeOperation(persisted);
    invoke.mockResolvedValue({
      ...persisted, status: 'completed', finishedAt: 3, error: null,
      result: { assistantMessageId: 'assistant-a', outcome: 'completed' },
    });

    const recovered = await coordinator.reconcileNativeResponse(workspaceA, 'operation-a', 'request-a');

    expect(invoke).toHaveBeenCalledWith('opencode_task_operation_reconcile', {
      operationId: 'operation-a', instanceId: 'original-tauri-instance', requestId: 'request-a', sessionId: 'session-a',
    });
    expect(recovered).toMatchObject({ status: 'completed', result: { assistantMessageId: 'assistant-a' } });
  });

  it('does not reconcile a native operation using a different RequestId', async () => {
    const coordinator = new TaskCoordinator();
    coordinator.mirrorNativeOperation({
      operationId: 'operation-a', instanceId: 'original-tauri-instance', kind: 'chat', requestId: 'request-a',
      projectId: 'project-a', worktreeId: 'tree-a', sessionId: 'session-a', instance: 'project',
      directory: workspaceA.directory, providerId: 'provider-fixture', modelId: 'model-fixture', variant: null,
      agentId: 'plan', status: 'failed', monitoringReady: false, progress: null, lastEventTimestamp: null,
      startedAt: 1, finishedAt: 2, error: 'history recovery failed',
      result: { assistantMessageId: null, outcome: 'failed' },
    });

    await expect(coordinator.reconcileNativeResponse(workspaceA, 'operation-a', 'request-other'))
      .rejects.toThrow(/não corresponde à operação, sessão e worktree/);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('separates simultaneous sessions in one ProjectId by WorktreeId', () => {
    const coordinator = new TaskCoordinator();
    const feature: WorkspaceContext = { instance: 'project', projectId: 'project-a', worktreeId: 'tree-feature', directory: 'C:\\Projects\\A-feature' };
    const main: WorkspaceContext = { ...workspaceA, projectId: 'project-a' };
    coordinator.begin(main, operation('operation-main', 'session-same'));
    coordinator.markStatus(main, 'operation-main', 'completed');
    const next = coordinator.begin(feature, operation('operation-feature', 'session-same'));
    expect(next.worktreeId).toBe('tree-feature');
    expect(coordinator.isActiveFor(feature)).toBe(true);
    expect(coordinator.isActiveFor(main)).toBe(false);
  });
});
