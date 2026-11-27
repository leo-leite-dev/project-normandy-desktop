// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ProjectRegistrySnapshot } from '../services/project-registry';
import { taskCoordinator } from '../services/task-coordinator';
import { workspaceStateStore, type WorkspaceContext } from '../services/workspace-state';
import { workspaceSlotsStore } from '../services/workspace-slots';

const mocks = vi.hoisted(() => ({
  workspaceSessionSnapshot: vi.fn(),
  providerCatalog: vi.fn(),
  devServerStatus: vi.fn(),
  localhostSelectionFor: vi.fn(),
}));

vi.mock('../services/opencode', () => ({
  CONTINUATION_PROMPT: 'Continue',
  modelSelectionFromHistory: () => null,
  openCode: {
    workspaceSessionSnapshot: mocks.workspaceSessionSnapshot,
    providerCatalog: mocks.providerCatalog,
  },
}));

vi.mock('../services/project-environment', () => ({
  clearProjectLocalhostDraft: vi.fn(),
  normalizedDirectory: (directory: string) => directory.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase(),
  projectEnvironment: { devServerStatus: mocks.devServerStatus },
  projectLocalhostSelectionFor: mocks.localhostSelectionFor,
  rememberProjectLocalhostSelection: vi.fn(),
}));

vi.mock('./ChatPanel', () => ({
  ChatPanel: (props: {
    messages: Array<{ text: string }>;
    pendingQuestionForms: Array<{ id: string }>;
    executionStatus: string;
    logsRefreshedAt: number | null;
    onOpenLogs: () => void;
  }) => <section data-testid={`chat-${props.executionStatus}`}>
    <span>{props.messages.map((message) => message.text).join(' ')}</span>
    {props.pendingQuestionForms.map((form) => <span key={form.id} data-testid="pending-form">{form.id}</span>)}
    <button type="button" aria-label="Abrir Logs / Terminal" onClick={props.onOpenLogs}>Logs</button>
    <output>{props.logsRefreshedAt ?? ''}</output>
  </section>,
}));

vi.mock('./ProjectPreviewsGallery', () => ({ ProjectPreviewsGallery: () => null }));
vi.mock('./ProjectEnvironmentSection', () => ({ ProjectEnvironmentSection: () => null }));
vi.mock('./TaskProgressPanel', () => ({ TaskProgressPanel: () => null }));

import { WorkspaceGrid } from './WorkspaceGrid';

function makeSnapshot(): ProjectRegistrySnapshot {
  const worktrees = Array.from({ length: 6 }, (_, index) => ({
    id: `worktree-${index + 1}`,
    directory: `C:\\qa\\project\\wt-${index + 1}`,
    gitCommonDirectory: null,
    selectedSessionId: `session-${index + 1}`,
  }));
  return {
    schemaVersion: 1,
    projects: [{
      id: 'project-qa',
      name: 'Workspace QA',
      directory: worktrees[0]!.directory,
      alternateDirectories: [],
      worktrees,
      selectedWorktreeId: worktrees[0]!.id,
      metadata: {},
      createdAt: 1,
      updatedAt: 1,
    }],
    openProjectIds: ['project-qa'],
    openProjectTabs: [{ projectId: 'project-qa', worktreeId: worktrees[0]!.id }],
    selectedProjectId: 'project-qa',
    selectedWorktreeId: worktrees[0]!.id,
    availability: [{ projectId: 'project-qa', available: true, moved: false, directory: worktrees[0]!.directory }],
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  mocks.workspaceSessionSnapshot.mockReset();
  mocks.providerCatalog.mockReset();
  mocks.devServerStatus.mockReset();
  mocks.localhostSelectionFor.mockReset();
});

it('refreshes all six isolated sessions, preserves forms and operations, and schedules the next refresh', async () => {
  const registry = makeSnapshot();
  const contexts: WorkspaceContext[] = [];
  for (const [index, worktree] of registry.projects[0]!.worktrees.entries()) {
    const sessionId = `session-${index + 1}`;
    const context: WorkspaceContext = {
      instance: 'project',
      projectId: 'project-qa',
      worktreeId: worktree.id,
      directory: worktree.directory,
    };
    contexts.push(context);
    workspaceSlotsStore.assign(index, { projectId: 'project-qa', worktreeId: worktree.id, sessionId });
    workspaceStateStore.patchWorkspace(context, {
      selectedSessionId: sessionId,
      sessions: [{ id: sessionId, title: `Sessão ${index + 1}` }],
    });
    workspaceStateStore.patchSession(context, sessionId, { executionStatus: 'idle' });
    taskCoordinator.begin(context, {
      operationId: `operation-${index + 1}`,
      requestId: `request-${index + 1}`,
      sessionId,
      kind: 'chat',
      providerId: 'mock',
      modelId: 'mock-model',
      variant: null,
      agentId: null,
    });
    mocks.workspaceSessionSnapshot.mockImplementation(async (directory: string, requestedSession: string) => ({
      messages: [{ info: { id: `message-${requestedSession}`, sessionID: requestedSession, role: 'assistant' }, parts: [{ type: 'text', text: `history-${requestedSession}` }] }],
      activityHistory: [{
        instance: 'project', sessionId: requestedSession, directory, eventId: `event-${requestedSession}`,
        eventType: 'message.part.updated', requestId: `request-${requestedSession.slice('session-'.length)}`,
        eventTimestamp: Date.now() + 1, activityId: `tool-${requestedSession}`, activityKind: 'tool',
        activityStatus: 'running', title: `Atividade ${requestedSession}`, tool: 'read', patterns: [],
      }],
      pendingForms: [{
        id: `form-${requestedSession}`, sessionID: requestedSession, directory,
        title: `Formulário ${requestedSession}`, fields: [{ key: 'answer', type: 'string' }], state: 'pending',
      }],
      sessionActive: true,
    }));
  }
  mocks.providerCatalog.mockResolvedValue({ catalog: { all: [], connected: [] }, configured: { default: null, providers: [] } });
  mocks.devServerStatus.mockImplementation(async (directory: string) => {
    if (directory.endsWith('wt-1')) return {
      state: 'connected', url: 'http://127.0.0.1:8788/', worktreePath: directory,
      scriptName: null, verifiedForWorktree: true, httpStatus: 200, error: null, logs: null,
    };
    if (directory.endsWith('wt-2')) return {
      state: 'unassociated', url: 'http://127.0.0.1:8787/', worktreePath: directory,
      scriptName: null, verifiedForWorktree: false, httpStatus: 200,
      error: 'listener owner not correlated', logs: null,
    };
    return null;
  });
  mocks.localhostSelectionFor.mockImplementation((directory: string) => directory.endsWith('wt-2')
    ? { state: 'starting', url: 'http://127.0.0.1:8787/', worktreePath: null, scriptName: null, verifiedForWorktree: false, httpStatus: null, error: null, logs: null }
    : null);

  const scheduled: Array<() => void> = [];
  vi.spyOn(window, 'setInterval').mockImplementation(((callback: TimerHandler, delay?: number) => {
    if (delay === 30_000 && typeof callback === 'function') scheduled.push(callback as () => void);
    return scheduled.length as unknown as number;
  }) as typeof window.setInterval);
  vi.spyOn(window, 'clearInterval').mockImplementation(vi.fn() as typeof window.clearInterval);

  const props = {
    snapshot: registry,
    providers: [],
    connectedProviders: [],
    connection: 'connected' as const,
    nativeAvailable: true,
    onSend: vi.fn(async () => true),
    onCancel: vi.fn(async () => undefined),
    onAnalyzeVisual: vi.fn(async () => { throw new Error('not used'); }),
    onLoadVisualAnalyses: vi.fn(async () => []),
    onFocus: vi.fn(),
    onAddProject: vi.fn(),
    onSelectModel: vi.fn(),
  };
  const view = render(<WorkspaceGrid {...props} />);

  await waitFor(() => {
    expect(mocks.workspaceSessionSnapshot).toHaveBeenCalledTimes(6);
    for (let index = 1; index <= 6; index += 1) {
      expect(screen.getByText(`history-session-${index}`)).toBeTruthy();
      expect(screen.getByText(`form-session-${index}`)).toBeTruthy();
    }
  });
  expect(document.querySelectorAll('.workspace-slot')).toHaveLength(6);
  expect(document.querySelectorAll('.workspace-slot')[0]?.textContent).toContain('Frontend do projeto · connected');
  expect(document.querySelectorAll('.workspace-slot')[1]?.textContent).toContain('frontend detectado · vínculo salvo; confirmação atual pendente');
  expect(document.querySelectorAll('.workspace-slot')[1]?.textContent).not.toContain('associação perdida');
  expect(taskCoordinator.getActiveOperations()).toHaveLength(6);
  expect(scheduled).toHaveLength(6);
  for (let index = 0; index < contexts.length; index += 1) {
    expect(workspaceStateStore.get(contexts[index]!).sessionStates[`session-${index + 1}`]?.events)
      .toEqual([expect.objectContaining({ sessionId: `session-${index + 1}`, requestId: `request-${index + 1}` })]);
  }

  fireEvent.click(screen.getAllByRole('button', { name: 'Abrir Logs / Terminal' })[0]!);
  const logsDialog = screen.getByRole('dialog', { name: /Logs \/ Terminal/ });
  expect(logsDialog.querySelector('.workspace-slot__logs')).toBeTruthy();
  expect(logsDialog.textContent).toContain('operation-1');

  await act(async () => { scheduled.forEach((refresh) => refresh()); });
  await waitFor(() => expect(mocks.workspaceSessionSnapshot).toHaveBeenCalledTimes(12));
  for (let index = 0; index < 6; index += 1) {
    expect(mocks.workspaceSessionSnapshot).toHaveBeenNthCalledWith(index + 1, contexts[index]!.directory, `session-${index + 1}`);
    expect(mocks.workspaceSessionSnapshot).toHaveBeenNthCalledWith(index + 7, contexts[index]!.directory, `session-${index + 1}`);
  }
  view.unmount();
});
