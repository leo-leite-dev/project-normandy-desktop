// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { workspaceWorktreeOptionValue, type ProjectRegistrySnapshot } from '../services/project-registry';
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
}, 15_000);

it('shows one principal repository and keeps linked worktrees selectable with their original IDs', () => {
  for (let index = 0; index < 6; index += 1) workspaceSlotsStore.close(index);
  const main = {
    id: 'project-main', name: 'Normandy-Mobile-Bridge', directory: 'C:\\worktrees\\Normandy-Mobile-Bridge', alternateDirectories: [],
    worktrees: [
      { id: 'worktree-main', directory: 'D:\\repos\\normandy', gitCommonDirectory: 'D:\\repos\\normandy\\.git', selectedSessionId: 'ses-main' },
      { id: 'worktree-mobile-bridge', directory: 'C:\\worktrees\\Normandy-Mobile-Bridge', gitCommonDirectory: 'D:\\repos\\normandy\\.git', selectedSessionId: 'ses-mobile-bridge' },
    ],
    selectedWorktreeId: 'worktree-main', metadata: {}, createdAt: 1, updatedAt: 1,
  };
  const visualQa = {
    id: 'project-visual-qa', name: 'Normandy-Visual-QA', directory: 'C:\\worktrees\\Normandy-Visual-QA', alternateDirectories: [],
    worktrees: [{ id: 'worktree-visual-qa', directory: 'C:\\worktrees\\Normandy-Visual-QA', gitCommonDirectory: 'D:\\repos\\normandy\\.git', selectedSessionId: 'ses-visual-qa' }],
    selectedWorktreeId: 'worktree-visual-qa', metadata: {}, createdAt: 2, updatedAt: 2,
  };
  const mobileAndroid = {
    id: 'project-mobile-android', name: 'Normandy-Mobile-Android', directory: 'C:\\worktrees\\Normandy-Mobile-Android', alternateDirectories: [],
    worktrees: [{ id: 'worktree-mobile-android', directory: 'C:\\worktrees\\Normandy-Mobile-Android', gitCommonDirectory: 'D:\\repos\\normandy\\.git', selectedSessionId: 'ses-mobile-android' }],
    selectedWorktreeId: 'worktree-mobile-android', metadata: {}, createdAt: 4, updatedAt: 4,
  };
  const snapshot: ProjectRegistrySnapshot = {
    schemaVersion: 1,
    projects: [main, visualQa, mobileAndroid],
    repositoryGroups: [{
      principalProjectId: main.id,
      principalWorktreeId: 'worktree-main',
      principalDirectory: main.worktrees[0]!.directory,
      principalName: 'Normandy Desktop',
      isGitRepository: true,
      selectable: true,
      projectIds: [main.id, visualQa.id, mobileAndroid.id],
      worktrees: [
        { projectId: main.id, worktreeId: 'worktree-main', status: 'active' },
        { projectId: main.id, worktreeId: 'worktree-mobile-bridge', status: 'historical' },
        { projectId: visualQa.id, worktreeId: 'worktree-visual-qa', status: 'active' },
        { projectId: mobileAndroid.id, worktreeId: 'worktree-mobile-android', status: 'active' },
      ],
    }],
    openProjectIds: [main.id],
    openProjectTabs: [{ projectId: main.id, worktreeId: 'worktree-main' }],
    selectedProjectId: main.id,
    selectedWorktreeId: 'worktree-main',
    availability: [
      { projectId: main.id, available: true, moved: false, directory: main.directory },
      { projectId: visualQa.id, available: true, moved: false, directory: visualQa.directory },
      { projectId: mobileAndroid.id, available: true, moved: false, directory: mobileAndroid.directory },
    ],
  };
  workspaceSlotsStore.assign(0, { projectId: main.id, worktreeId: 'worktree-main', sessionId: 'ses-main' });
  const props = {
    snapshot,
    providers: [],
    connectedProviders: [],
    connection: 'disconnected' as const,
    nativeAvailable: false,
    onSend: vi.fn(async () => true),
    onCancel: vi.fn(async () => undefined),
    onAnalyzeVisual: vi.fn(async () => { throw new Error('not used'); }),
    onLoadVisualAnalyses: vi.fn(async () => []),
    onFocus: vi.fn(),
    onAddProject: vi.fn(),
    onSelectModel: vi.fn(),
  };

  const view = render(<WorkspaceGrid {...props} />);
  const projectPicker = screen.getByRole('combobox', { name: 'Projeto do card 1' }) as HTMLSelectElement;
  const worktreePicker = screen.getByRole('combobox', { name: 'Worktree do card 1' }) as HTMLSelectElement;
  const toolbarProjectPicker = screen.getByRole('combobox', { name: 'Selecionar projeto para abrir card' }) as HTMLSelectElement;
  expect(projectPicker.options).toHaveLength(1);
  expect(projectPicker.options[0]?.textContent).toBe('Normandy Desktop');
  expect(projectPicker.value).toBe(main.id);
  expect(toolbarProjectPicker.options).toHaveLength(2);
  expect(worktreePicker.options).toHaveLength(4);
  expect(worktreePicker.value).toBe('');
  expect(worktreePicker.options[0]?.textContent).toBe('Principal (main)');
  expect([...worktreePicker.options].filter((option) => option.value).map((option) => option.textContent)).toEqual([
    'Normandy-Mobile-Bridge · ausente/histórica', 'Normandy-Visual-QA', 'Normandy-Mobile-Android',
  ]);
  expect(worktreePicker.options[1]?.disabled).toBe(true);

  fireEvent.change(worktreePicker, { target: { value: workspaceWorktreeOptionValue(visualQa.id, 'worktree-visual-qa') } });
  expect(workspaceSlotsStore.get().slots[0]).toEqual({
    projectId: visualQa.id,
    worktreeId: 'worktree-visual-qa',
    sessionId: 'ses-visual-qa',
  });
  expect(projectPicker.value).toBe(main.id);
  fireEvent.change(screen.getByRole('combobox', { name: 'Worktree do card 1' }), { target: { value: '' } });
  expect(workspaceSlotsStore.get().slots[0]).toEqual({
    projectId: main.id,
    worktreeId: 'worktree-main',
    sessionId: 'ses-main',
  });

  const emptyProjectPicker = screen.getByRole('combobox', { name: 'Projeto para slot 2' }) as HTMLSelectElement;
  const emptyWorktreePicker = screen.getByRole('combobox', { name: 'Worktree para slot 2' }) as HTMLSelectElement;
  expect(emptyProjectPicker.options).toHaveLength(2);
  fireEvent.change(emptyProjectPicker, { target: { value: main.id } });
  expect(emptyWorktreePicker.options).toHaveLength(4);
  expect(emptyWorktreePicker.options[0]?.textContent).toBe('Principal (main)');
  fireEvent.change(emptyWorktreePicker, { target: { value: workspaceWorktreeOptionValue(main.id, 'worktree-mobile-bridge') } });
  expect(emptyWorktreePicker.value).toBe('');
  expect(workspaceSlotsStore.get().slots[1]).toBeNull();
  fireEvent.change(emptyWorktreePicker, { target: { value: workspaceWorktreeOptionValue(mobileAndroid.id, 'worktree-mobile-android') } });
  const secondEmptySlot = screen.getByText('Slot 2 livre').closest('article');
  expect(secondEmptySlot).toBeTruthy();
  fireEvent.click(within(secondEmptySlot!).getByRole('button', { name: 'Abrir conversa' }));
  expect(workspaceSlotsStore.get().slots[1]).toEqual({
    projectId: mobileAndroid.id,
    worktreeId: 'worktree-mobile-android',
    sessionId: 'ses-mobile-android',
  });
  view.unmount();
  workspaceSlotsStore.close(0);
  workspaceSlotsStore.close(1);
});
