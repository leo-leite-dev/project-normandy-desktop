import { beforeEach, describe, expect, it } from 'vitest';
import { TaskCoordinator } from './task-coordinator';
import { workspaceStateStore, type WorkspaceContext } from './workspace-state';
import type { OpenCodeRuntimeEvent } from '../types';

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

beforeEach(() => workspaceStateStore.reset());

describe('TaskCoordinator', () => {
  it('enforces one global operation and unlocks navigation only after the source watcher is ready', () => {
    const coordinator = new TaskCoordinator();
    const first = coordinator.begin(workspaceA, operation('operation-a', 'session-a'));
    expect(first).toMatchObject({ projectId: 'project-a', worktreeId: 'tree-a', instanceId: coordinator.instanceId, monitoringReady: false });
    expect(coordinator.canNavigate()).toBe(false);
    expect(() => coordinator.begin(workspaceB, operation('operation-b', 'session-b'))).toThrow(/operation-a/);

    coordinator.markMonitoringReady(workspaceA, 'operation-a');
    expect(coordinator.canNavigate()).toBe(true);
    expect(coordinator.protectsWatcher(workspaceA, 'session-a')).toBe(true);
    expect(coordinator.protectsWatcher(workspaceB, 'session-a')).toBe(false);
    expect(coordinator.projectStatuses(['project-a', 'project-b'])).toEqual({ 'project-a': 'running' });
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

  it('treats uncorrelated terminal events as unconfirmed and keeps the global lock', () => {
    const coordinator = new TaskCoordinator();
    coordinator.begin(workspaceA, operation('operation-a', 'session-a'));
    coordinator.associateRequest(workspaceA, 'operation-a', 'request-current');
    coordinator.observeRuntimeEvent(workspaceA, idleEvent({ eventId: 'uncorrelated', requestId: undefined }));
    expect(coordinator.getActiveOperation()).toMatchObject({ status: 'unconfirmed' });
    expect(() => coordinator.begin(workspaceB, operation('operation-b', 'session-b'))).toThrow(/unconfirmed/);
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
