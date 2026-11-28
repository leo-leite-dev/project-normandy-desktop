import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { orchestratorRuns } from './orchestrator-runs';
import type { WorkspaceContext } from './workspace-state';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const context: WorkspaceContext = {
  instance: 'project', projectId: 'project-1', worktreeId: 'worktree-1', directory: 'C:\\project',
};

const runRecord = {
  schemaVersion: 1,
  projectId: 'project-1',
  worktreeId: 'worktree-1',
  runId: 'run-1',
  executorSessionId: 'session-executor',
  supervisorSessionId: 'session-supervisor',
  executorAgentId: 'build',
  executorModel: { providerId: 'provider-a', modelId: 'model-a', variant: null },
  supervisorModel: { providerId: 'provider-b', modelId: 'model-b', variant: null },
  status: 'running',
  stages: [{ stageId: 'stage-1', title: 'Stage', status: 'running' }],
  operations: [], reports: [], decisions: [],
  authorizedAt: 1, updatedAt: 1, finishedAt: null,
};

describe('orchestratorRuns', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.useRealTimers());

  it('strips a runtime input.directory and sends the registered directory only at the native top level', async () => {
    vi.mocked(invoke).mockResolvedValue(runRecord);
    const unauthorizedStageDirectory = 'C:\\unauthorized-stage-path';
    const beginInput = {
      runId: 'run-1',
      executorSessionId: 'session-executor',
      supervisorSessionId: 'session-supervisor',
      executorAgentId: 'build',
      executorModel: { providerID: 'provider-a', modelID: 'model-a' },
      supervisorModel: { providerID: 'provider-b', modelID: 'model-b' },
      stages: [{ stageId: 'stage-1', title: 'Stage', directory: unauthorizedStageDirectory }],
      directory: 'C:\\unauthorized-runtime-path',
      projectId: 'unauthorized-project',
      worktreeId: 'unauthorized-worktree',
    };
    await orchestratorRuns.begin(context, beginInput);

    const [command, arguments_] = vi.mocked(invoke).mock.calls[0] ?? [];
    expect(command).toBe('opencode_orchestrator_run_begin');
    expect(arguments_).toMatchObject({
      directory: context.directory,
      input: {
        projectId: 'project-1',
        worktreeId: 'worktree-1',
        runId: 'run-1',
        executorSessionId: 'session-executor',
        supervisorSessionId: 'session-supervisor',
        executorAgentId: 'build',
        executorModel: { providerId: 'provider-a', modelId: 'model-a', variant: null },
        supervisorModel: { providerId: 'provider-b', modelId: 'model-b', variant: null },
        stages: [{ stageId: 'stage-1', title: 'Stage', status: 'pending' }],
      },
    });
    expect(arguments_).not.toHaveProperty('input.directory');
    expect(JSON.stringify(arguments_)).not.toContain(beginInput.directory);
    expect(JSON.stringify(arguments_)).not.toContain(unauthorizedStageDirectory);
    expect(JSON.stringify(arguments_)).not.toContain(beginInput.projectId);
    expect(JSON.stringify(arguments_)).not.toContain(beginInput.worktreeId);
  });

  it('redacts recognized credentials before sending a report to native persistence', async () => {
    vi.mocked(invoke).mockResolvedValue(runRecord);
    await orchestratorRuns.report(context, {
      runId: 'run-1', stageId: 'stage-1', role: 'executor', phase: 'executorExecution',
      sessionId: 'session-executor', operationId: 'operation-1', requestId: 'request-1',
      assistantMessageId: 'assistant-1',
      text: 'Bearer bearer-secret sk-12345678901234567890 password=not-for-storage',
    });

    const [, arguments_] = vi.mocked(invoke).mock.calls[0] ?? [];
    expect(arguments_).toMatchObject({
      input: {
        text: 'Bearer [credencial redigida] [credencial redigida] [credencial redigida]',
      },
    });
    expect(JSON.stringify(arguments_)).not.toContain('bearer-secret');
    expect(JSON.stringify(arguments_)).not.toContain('12345678901234567890');
    expect(JSON.stringify(arguments_)).not.toContain('not-for-storage');
  });

  it('times out a stalled resume IPC with an explicit unconfirmed-outcome error', async () => {
    vi.useFakeTimers();
    vi.mocked(invoke).mockImplementation(() => new Promise(() => undefined));
    const operation = orchestratorRuns.prepareFinalReviewResume(context, {
      runId: 'run-1', stageId: 'stage-1', approvalId: 'approval-call-limit',
      operationId: 'operation-final', finalApprovalId: 'approval-final',
    });
    const rejection = expect(operation).rejects.toThrow(/excedeu 15 segundos; o resultado ainda não foi confirmado/);
    await vi.advanceTimersByTimeAsync(15_000);
    await rejection;
    expect(vi.getTimerCount()).toBe(0);
  });
});
