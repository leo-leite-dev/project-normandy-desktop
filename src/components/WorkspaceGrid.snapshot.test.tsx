// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { workspaceWorktreeOptionValue, type ProjectRegistrySnapshot } from '../services/project-registry';
import { taskCoordinator } from '../services/task-coordinator';
import { workspaceStateStore, type WorkspaceContext } from '../services/workspace-state';
import { workspaceSlotsStore } from '../services/workspace-slots';

const mocks = vi.hoisted(() => ({
  workspaceSessionSnapshot: vi.fn(),
  providerCatalog: vi.fn(),
  devServerStatus: vi.fn(),
  localhostSelectionFor: vi.fn(),
  devScripts: vi.fn(),
  executableCandidates: vi.fn(),
  executableStatus: vi.fn(),
  localhostCandidates: vi.fn(),
  connectLocalhost: vi.fn(),
  startExecutable: vi.fn(),
  runtimePreferenceFor: vi.fn(),
  rememberRuntimePreference: vi.fn(),
  subscribeRuntimePreference: vi.fn(),
  runtimePreferences: new Map<string, { mode: 'web' | 'exe'; executablePath: string | null }>(),
  runtimePreferenceListeners: new Set<(projectId: string, worktreeId: string, preference: { mode: 'web' | 'exe'; executablePath: string | null }) => void>(),
  workspaceRenderCounts: new Map<string, number>(),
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
  currentLoopbackOrigin: () => 'http://127.0.0.1:1420',
  normalizedDirectory: (directory: string) => directory.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase(),
  projectEnvironment: {
    devServerStatus: mocks.devServerStatus,
    devScripts: mocks.devScripts,
    executableCandidates: mocks.executableCandidates,
    executableStatus: mocks.executableStatus,
    localhostCandidates: mocks.localhostCandidates,
    connectLocalhost: mocks.connectLocalhost,
    startExecutable: mocks.startExecutable,
  },
  projectLocalhostSelectionFor: mocks.localhostSelectionFor,
  projectRuntimePreferenceFor: mocks.runtimePreferenceFor,
  rememberProjectRuntimePreference: mocks.rememberRuntimePreference,
  subscribeProjectRuntimePreference: mocks.subscribeRuntimePreference,
  rememberProjectLocalhostSelection: vi.fn(),
}));

vi.mock('./ChatPanel', async () => {
  const { memo } = await import('react');
  return { ChatPanel: memo((props: {
    messages: Array<{ text: string }>;
    pendingQuestionForms: Array<{ id: string }>;
    executionStatus: string;
    logsRefreshedAt: number | null;
    workspaceContextOverride: WorkspaceContext;
    onOpenLogs: () => void;
  }) => {
    const renderKey = props.workspaceContextOverride.worktreeId ?? props.workspaceContextOverride.projectId ?? props.workspaceContextOverride.directory;
    mocks.workspaceRenderCounts.set(renderKey, (mocks.workspaceRenderCounts.get(renderKey) ?? 0) + 1);
    return <section data-testid={`chat-${props.executionStatus}`}>
      <span>{props.messages.map((message) => message.text).join(' ')}</span>
      {props.pendingQuestionForms.map((form) => <span key={form.id} data-testid="pending-form">{form.id}</span>)}
      <button type="button" aria-label="Abrir Logs / Terminal" onClick={props.onOpenLogs}>Logs</button>
      <output>{props.logsRefreshedAt ?? ''}</output>
    </section>;
  }) };
});

vi.mock('./ProjectPreviewsGallery', () => ({ ProjectPreviewsGallery: () => null }));
vi.mock('./ProjectEnvironmentSection', () => ({ ProjectEnvironmentSection: (props: {
  runtimeControl?: {
    kind: 'web' | 'exe' | 'hybrid' | 'unknown';
    requiresRuntimeChoice: boolean;
    preference: { mode: 'web' | 'exe'; executablePath: string | null };
    executableCandidates: string[];
    onPreferenceChange: (preference: { mode: 'web' | 'exe'; executablePath: string | null }, confirmChoice?: boolean) => void;
  };
}) => props.runtimeControl ? <div>
  {props.runtimeControl.kind === 'hybrid' && <select aria-label="Destino do botão de conexão" value={props.runtimeControl.requiresRuntimeChoice ? '' : props.runtimeControl.preference.mode} onChange={(event) => props.runtimeControl?.onPreferenceChange({ ...props.runtimeControl.preference, mode: event.currentTarget.value as 'web' | 'exe' }, true)}>
    {props.runtimeControl.requiresRuntimeChoice && <option value="" disabled>Escolha destino</option>}
    <option value="web">Web</option><option value="exe">EXE</option>
  </select>}
  <select aria-label="Executável Windows" value={props.runtimeControl.preference.executablePath ?? ''} onChange={(event) => props.runtimeControl?.onPreferenceChange({ ...props.runtimeControl.preference, executablePath: event.currentTarget.value || null })}>
    <option value="">Escolha</option>{props.runtimeControl.executableCandidates.map((candidate) => <option key={candidate} value={candidate}>{candidate}</option>)}
  </select>
</div> : null }));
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
  cleanup();
  vi.restoreAllMocks();
  mocks.workspaceSessionSnapshot.mockReset();
  mocks.providerCatalog.mockReset();
  mocks.devServerStatus.mockReset();
  mocks.localhostSelectionFor.mockReset();
  mocks.devScripts.mockReset();
  mocks.executableCandidates.mockReset();
  mocks.executableStatus.mockReset();
  mocks.localhostCandidates.mockReset();
  mocks.connectLocalhost.mockReset();
  mocks.startExecutable.mockReset();
  mocks.runtimePreferenceFor.mockReset();
  mocks.rememberRuntimePreference.mockReset();
  mocks.subscribeRuntimePreference.mockReset();
  mocks.runtimePreferences.clear();
  mocks.runtimePreferenceListeners.clear();
  mocks.workspaceRenderCounts.clear();
});

beforeEach(() => {
  mocks.providerCatalog.mockResolvedValue({ catalog: { all: [], connected: [] }, configured: { default: null, providers: [] } });
  mocks.devServerStatus.mockResolvedValue(null);
  mocks.devScripts.mockResolvedValue({ packageDirectory: 'C:\\qa\\project', packageManager: 'npm', scripts: [] });
  mocks.executableCandidates.mockResolvedValue([]);
  mocks.executableStatus.mockResolvedValue({ state: 'stopped', executablePath: null, processId: null, exitCode: null, error: null });
  mocks.localhostCandidates.mockResolvedValue([]);
  mocks.connectLocalhost.mockImplementation(async (_directory: string, url: string) => ({ state: 'connected', url, worktreePath: 'C:\\qa\\project', scriptName: null, verifiedForWorktree: true, httpStatus: 200, error: null }));
  mocks.startExecutable.mockImplementation(async (_directory: string, executablePath: string) => ({ state: 'running', executablePath, processId: 1234, exitCode: null, error: null }));
  mocks.runtimePreferenceFor.mockImplementation((projectId: string, worktreeId: string) => mocks.runtimePreferences.get(`${projectId}:${worktreeId}`) ?? null);
  mocks.rememberRuntimePreference.mockImplementation((projectId: string, worktreeId: string, preference: { mode: 'web' | 'exe'; executablePath: string | null }) => {
    mocks.runtimePreferences.set(`${projectId}:${worktreeId}`, preference);
    for (const listener of mocks.runtimePreferenceListeners) listener(projectId, worktreeId, preference);
  });
  mocks.subscribeRuntimePreference.mockImplementation((listener: (projectId: string, worktreeId: string, preference: { mode: 'web' | 'exe'; executablePath: string | null }) => void) => {
    mocks.runtimePreferenceListeners.add(listener);
    return () => { mocks.runtimePreferenceListeners.delete(listener); };
  });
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

  const sessionRefreshes: Array<() => void> = [];
  const serverRefreshes: Array<() => void> = [];
  vi.spyOn(window, 'setInterval').mockImplementation(((callback: TimerHandler, delay?: number) => {
    if (typeof callback === 'function') {
      if (delay === 30_000) sessionRefreshes.push(callback as () => void);
      if (delay === 60_000) serverRefreshes.push(callback as () => void);
    }
    return sessionRefreshes.length + serverRefreshes.length as unknown as number;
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
  expect(sessionRefreshes).toHaveLength(6);
  expect(serverRefreshes).toHaveLength(6);
  for (let index = 0; index < contexts.length; index += 1) {
    expect(workspaceStateStore.get(contexts[index]!).sessionStates[`session-${index + 1}`]?.events)
      .toEqual([expect.objectContaining({ sessionId: `session-${index + 1}`, requestId: `request-${index + 1}` })]);
  }

  await act(async () => { sessionRefreshes.forEach((refresh) => refresh()); });
  await waitFor(() => expect(mocks.workspaceSessionSnapshot).toHaveBeenCalledTimes(12));
  for (let index = 0; index < 6; index += 1) {
    expect(mocks.workspaceSessionSnapshot).toHaveBeenNthCalledWith(index + 1, contexts[index]!.directory, `session-${index + 1}`);
    expect(mocks.workspaceSessionSnapshot).toHaveBeenNthCalledWith(index + 7, contexts[index]!.directory, `session-${index + 1}`);
  }

  fireEvent.click(screen.getAllByRole('button', { name: 'Abrir Logs / Terminal' })[0]!);
  const logsDialog = screen.getByRole('dialog', { name: /Logs \/ Terminal/ });
  expect(logsDialog.querySelector('.workspace-slot__logs')).toBeTruthy();
  expect(logsDialog.textContent).toContain('operation-1');
  await waitFor(() => expect(mocks.workspaceSessionSnapshot).toHaveBeenCalledTimes(13));
  expect(sessionRefreshes).toHaveLength(7);
  view.unmount();
}, 15_000);

it('does not repeat full history snapshots for idle cards while Logs / Terminal is closed', async () => {
  for (let index = 0; index < 6; index += 1) workspaceSlotsStore.close(index);
  const registry = makeSnapshot();
  const worktree = registry.projects[0]!.worktrees[0]!;
  const context: WorkspaceContext = { instance: 'project', projectId: 'project-qa', worktreeId: worktree.id, directory: worktree.directory };
  workspaceSlotsStore.assign(0, { projectId: 'project-qa', worktreeId: worktree.id, sessionId: 'session-1' });
  workspaceStateStore.patchWorkspace(context, { selectedSessionId: 'session-1', sessions: [{ id: 'session-1', title: 'Sessão idle' }] });
  mocks.workspaceSessionSnapshot.mockResolvedValue({ messages: [], activityHistory: [], pendingForms: [], sessionActive: false });
  const intervals: number[] = [];
  vi.spyOn(window, 'setInterval').mockImplementation(((callback: TimerHandler, delay?: number) => {
    if (typeof callback === 'function' && typeof delay === 'number') intervals.push(delay);
    return intervals.length as unknown as number;
  }) as typeof window.setInterval);
  vi.spyOn(window, 'clearInterval').mockImplementation(vi.fn() as typeof window.clearInterval);
  const props = {
    snapshot: registry, providers: [], connectedProviders: [], connection: 'connected' as const, nativeAvailable: true,
    onSend: vi.fn(async () => true), onCancel: vi.fn(async () => undefined),
    onAnalyzeVisual: vi.fn(async () => { throw new Error('not used'); }), onLoadVisualAnalyses: vi.fn(async () => []),
    onFocus: vi.fn(), onAddProject: vi.fn(), onSelectModel: vi.fn(),
  };
  const view = render(<WorkspaceGrid {...props} />);
  await waitFor(() => expect(mocks.workspaceSessionSnapshot).toHaveBeenCalledTimes(1));
  expect(intervals).toContain(60_000);
  expect(intervals).not.toContain(30_000);
  view.unmount();
});

it('rerenders only the card whose workspace/session state changed', async () => {
  for (let index = 0; index < 6; index += 1) workspaceSlotsStore.close(index);
  const registry = makeSnapshot();
  const contexts: WorkspaceContext[] = registry.projects[0]!.worktrees.map((worktree, index) => {
    const context: WorkspaceContext = { instance: 'project', projectId: 'project-qa', worktreeId: worktree.id, directory: worktree.directory };
    const sessionId = `session-${index + 1}`;
    workspaceSlotsStore.assign(index, { projectId: 'project-qa', worktreeId: worktree.id, sessionId });
    workspaceStateStore.patchWorkspace(context, { selectedSessionId: sessionId, sessions: [{ id: sessionId, title: sessionId }] });
    return context;
  });
  const props = {
    snapshot: registry, providers: [], connectedProviders: [], connection: 'disconnected' as const, nativeAvailable: false,
    onSend: vi.fn(async () => true), onCancel: vi.fn(async () => undefined),
    onAnalyzeVisual: vi.fn(async () => { throw new Error('not used'); }), onLoadVisualAnalyses: vi.fn(async () => []),
    onFocus: vi.fn(), onAddProject: vi.fn(), onSelectModel: vi.fn(),
  };
  const view = render(<WorkspaceGrid {...props} />);
  await waitFor(() => expect(mocks.workspaceRenderCounts.size).toBe(6));
  const before = new Map(mocks.workspaceRenderCounts);
  workspaceStateStore.patchSession(contexts[0]!, 'session-1', { draft: 'Rascunho atualizado' });
  await waitFor(() => expect(mocks.workspaceRenderCounts.get('worktree-1')).toBeGreaterThan(before.get('worktree-1') ?? 0));
  for (let index = 1; index < contexts.length; index += 1) {
    expect(mocks.workspaceRenderCounts.get(`worktree-${index + 1}`)).toBe(before.get(`worktree-${index + 1}`));
  }
  view.unmount();
});

it('does not rerender existing chat cards when assigning a new empty slot', async () => {
  for (let index = 0; index < 6; index += 1) workspaceSlotsStore.close(index);
  const registry = makeSnapshot();
  for (let index = 0; index < 5; index += 1) {
    const worktree = registry.projects[0]!.worktrees[index]!;
    const context: WorkspaceContext = { instance: 'project', projectId: 'project-qa', worktreeId: worktree.id, directory: worktree.directory };
    const sessionId = `session-${index + 1}`;
    workspaceSlotsStore.assign(index, { projectId: 'project-qa', worktreeId: worktree.id, sessionId });
    workspaceStateStore.patchWorkspace(context, { selectedSessionId: sessionId, sessions: [{ id: sessionId, title: sessionId }] });
  }
  const props = {
    snapshot: registry, providers: [], connectedProviders: [], connection: 'disconnected' as const, nativeAvailable: false,
    onSend: vi.fn(async () => true), onCancel: vi.fn(async () => undefined),
    onAnalyzeVisual: vi.fn(async () => { throw new Error('not used'); }), onLoadVisualAnalyses: vi.fn(async () => []),
    onFocus: vi.fn(), onAddProject: vi.fn(), onSelectModel: vi.fn(),
  };
  const view = render(<WorkspaceGrid {...props} />);
  await waitFor(() => expect(mocks.workspaceRenderCounts.size).toBe(5));
  const before = new Map(mocks.workspaceRenderCounts);

  act(() => workspaceSlotsStore.assign(5, { projectId: 'project-qa', worktreeId: 'worktree-6', sessionId: 'session-6' }));

  await waitFor(() => expect(mocks.workspaceRenderCounts.get('worktree-6')).toBeGreaterThan(0));
  for (let index = 1; index <= 5; index += 1) {
    expect(mocks.workspaceRenderCounts.get(`worktree-${index}`)).toBe(before.get(`worktree-${index}`));
  }
  view.unmount();
});

it('does not rerender the chat when only a card-local modal opens', async () => {
  for (let index = 0; index < 6; index += 1) workspaceSlotsStore.close(index);
  const registry = makeSnapshot();
  const worktree = registry.projects[0]!.worktrees[0]!;
  workspaceSlotsStore.assign(0, { projectId: 'project-qa', worktreeId: worktree.id, sessionId: null });
  const props = {
    snapshot: registry, providers: [], connectedProviders: [], connection: 'disconnected' as const, nativeAvailable: false,
    onSend: vi.fn(async () => true), onCancel: vi.fn(async () => undefined),
    onAnalyzeVisual: vi.fn(async () => { throw new Error('not used'); }), onLoadVisualAnalyses: vi.fn(async () => []),
    onFocus: vi.fn(), onAddProject: vi.fn(), onSelectModel: vi.fn(),
  };
  render(<WorkspaceGrid {...props} />);
  const chat = await screen.findByRole('button', { name: 'Abrir Logs / Terminal' });
  await waitFor(() => expect(mocks.workspaceRenderCounts.get(worktree.id)).toBeGreaterThan(0));
  const rendersBefore = mocks.workspaceRenderCounts.get(worktree.id);

  fireEvent.click(chat);

  expect(await screen.findByRole('dialog', { name: /Logs \/ Terminal/ })).toBeTruthy();
  expect(mocks.workspaceRenderCounts.get(worktree.id)).toBe(rendersBefore);
});

it('keeps Web on the existing verified-localhost connection flow', async () => {
  for (let index = 0; index < 6; index += 1) workspaceSlotsStore.close(index);
  const registry = makeSnapshot();
  const worktree = registry.projects[0]!.worktrees[0]!;
  workspaceSlotsStore.assign(0, { projectId: 'project-qa', worktreeId: worktree.id, sessionId: null });
  const webServer = { state: 'connected' as const, url: 'http://127.0.0.1:4173/', worktreePath: worktree.directory, scriptName: null, verifiedForWorktree: true, httpStatus: 200, error: null };
  mocks.devScripts.mockResolvedValue({ packageDirectory: worktree.directory, packageManager: 'npm', scripts: [{ name: 'dev', packageManager: 'npm', packageDirectory: worktree.directory }] });
  mocks.devServerStatus.mockResolvedValue(webServer);
  const props = {
    snapshot: registry, providers: [], connectedProviders: [], connection: 'connected' as const, nativeAvailable: true,
    onSend: vi.fn(async () => true), onCancel: vi.fn(async () => undefined),
    onAnalyzeVisual: vi.fn(async () => { throw new Error('not used'); }), onLoadVisualAnalyses: vi.fn(async () => []),
    onFocus: vi.fn(), onAddProject: vi.fn(), onSelectModel: vi.fn(),
  };
  render(<WorkspaceGrid {...props} />);
  const button = screen.getByRole('button', { name: 'Conectar servidor da conversa 1' });
  await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
  expect(button.className).toContain('workspace-slot__connect--online');
  fireEvent.click(button);
  await waitFor(() => expect(mocks.connectLocalhost).toHaveBeenCalledWith(worktree.directory, webServer.url));
  expect(mocks.startExecutable).not.toHaveBeenCalled();
});

it('starts the selected EXE with the shared card button and polls its automatic exit', async () => {
  for (let index = 0; index < 6; index += 1) workspaceSlotsStore.close(index);
  const registry = makeSnapshot();
  const worktree = registry.projects[0]!.worktrees[0]!;
  workspaceSlotsStore.assign(0, { projectId: 'project-qa', worktreeId: worktree.id, sessionId: null });
  const executablePath = `${worktree.directory}\\bin\\demo.exe`;
  mocks.executableCandidates.mockResolvedValue([executablePath]);
  let pollExecutable: (() => void) | null = null;
  vi.spyOn(window, 'setInterval').mockImplementation(((handler: TimerHandler, delay?: number) => {
    if (delay === 1_000 && typeof handler === 'function') pollExecutable = handler as () => void;
    return 1 as unknown as number;
  }) as typeof window.setInterval);
  vi.spyOn(window, 'clearInterval').mockImplementation(vi.fn() as typeof window.clearInterval);
  const props = {
    snapshot: registry, providers: [], connectedProviders: [], connection: 'connected' as const, nativeAvailable: true,
    onSend: vi.fn(async () => true), onCancel: vi.fn(async () => undefined),
    onAnalyzeVisual: vi.fn(async () => { throw new Error('not used'); }), onLoadVisualAnalyses: vi.fn(async () => []),
    onFocus: vi.fn(), onAddProject: vi.fn(), onSelectModel: vi.fn(),
  };
  render(<WorkspaceGrid {...props} />);
  const button = screen.getByRole('button', { name: 'Conectar servidor da conversa 1' });
  await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
  expect(button.className).toContain('workspace-slot__connect--offline');
  fireEvent.click(button);
  await waitFor(() => expect(mocks.startExecutable).toHaveBeenCalledWith(worktree.directory, executablePath));
  await waitFor(() => expect(button.className).toContain('workspace-slot__connect--online'));
  expect(document.querySelector('.workspace-slot__server-state')?.textContent).toContain('Windows EXE · PID 1234');
  expect(pollExecutable).toBeTypeOf('function');
  await act(async () => { pollExecutable?.(); await Promise.resolve(); });
  await waitFor(() => expect(button.className).toContain('workspace-slot__connect--offline'));
  expect(document.querySelector('.workspace-slot__server-state')?.textContent).toContain('Windows EXE · parado');
});

it('corrects a stale Web preference for an EXE-only project and never searches localhost on click', async () => {
  for (let index = 0; index < 6; index += 1) workspaceSlotsStore.close(index);
  const registry = makeSnapshot();
  const worktree = registry.projects[0]!.worktrees[0]!;
  workspaceSlotsStore.assign(0, { projectId: 'project-qa', worktreeId: worktree.id, sessionId: null });
  const executablePath = `${worktree.directory}\\bin\\Release\\game.exe`;
  mocks.executableCandidates.mockResolvedValue([executablePath]);
  mocks.runtimePreferences.set('project-qa:worktree-1', { mode: 'web', executablePath: null });
  const props = {
    snapshot: registry, providers: [], connectedProviders: [], connection: 'connected' as const, nativeAvailable: true,
    onSend: vi.fn(async () => true), onCancel: vi.fn(async () => undefined),
    onAnalyzeVisual: vi.fn(async () => { throw new Error('not used'); }), onLoadVisualAnalyses: vi.fn(async () => []),
    onFocus: vi.fn(), onAddProject: vi.fn(), onSelectModel: vi.fn(),
  };

  render(<WorkspaceGrid {...props} />);
  const button = screen.getByRole('button', { name: 'Conectar servidor da conversa 1' });
  await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
  expect(mocks.runtimePreferences.get('project-qa:worktree-1')).toEqual({ mode: 'exe', executablePath });
  fireEvent.click(button);

  await waitFor(() => expect(mocks.startExecutable).toHaveBeenCalledWith(worktree.directory, executablePath));
  expect(mocks.localhostCandidates).not.toHaveBeenCalled();
  expect(mocks.connectLocalhost).not.toHaveBeenCalled();
});

it('keeps the saved Web choice for a hybrid project when both runtimes are available', async () => {
  for (let index = 0; index < 6; index += 1) workspaceSlotsStore.close(index);
  const registry = makeSnapshot();
  const worktree = registry.projects[0]!.worktrees[0]!;
  workspaceSlotsStore.assign(0, { projectId: 'project-qa', worktreeId: worktree.id, sessionId: null });
  const executablePath = `${worktree.directory}\\bin\\Release\\game.exe`;
  const webServer = { state: 'connected' as const, url: 'http://127.0.0.1:4173/', worktreePath: worktree.directory, scriptName: null, verifiedForWorktree: true, httpStatus: 200, error: null };
  mocks.devScripts.mockResolvedValue({ packageDirectory: worktree.directory, packageManager: 'npm', scripts: [{ name: 'dev', packageManager: 'npm', packageDirectory: worktree.directory }] });
  mocks.executableCandidates.mockResolvedValue([executablePath]);
  mocks.runtimePreferences.set('project-qa:worktree-1', { mode: 'web', executablePath: null });
  mocks.localhostCandidates.mockResolvedValue([{ ...webServer, url: webServer.url }]);
  mocks.devServerStatus.mockResolvedValue(webServer);
  const props = {
    snapshot: registry, providers: [], connectedProviders: [], connection: 'connected' as const, nativeAvailable: true,
    onSend: vi.fn(async () => true), onCancel: vi.fn(async () => undefined),
    onAnalyzeVisual: vi.fn(async () => { throw new Error('not used'); }), onLoadVisualAnalyses: vi.fn(async () => []),
    onFocus: vi.fn(), onAddProject: vi.fn(), onSelectModel: vi.fn(),
  };

  render(<WorkspaceGrid {...props} />);
  const button = screen.getByRole('button', { name: 'Conectar servidor da conversa 1' });
  await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
  fireEvent.click(button);

  await waitFor(() => expect(mocks.connectLocalhost).toHaveBeenCalledWith(worktree.directory, webServer.url));
  expect(mocks.startExecutable).not.toHaveBeenCalled();
});

it('asks which runtime and executable to use for a hybrid project, then saves the chosen worktree preference', async () => {
  for (let index = 0; index < 6; index += 1) workspaceSlotsStore.close(index);
  const registry = makeSnapshot();
  const worktree = registry.projects[0]!.worktrees[0]!;
  workspaceSlotsStore.assign(0, { projectId: 'project-qa', worktreeId: worktree.id, sessionId: null });
  const firstExecutable = `${worktree.directory}\\bin\\one.exe`;
  const preferredExecutable = `${worktree.directory}\\bin\\two.exe`;
  mocks.devScripts.mockResolvedValue({ packageDirectory: worktree.directory, packageManager: 'npm', scripts: [{ name: 'dev', packageManager: 'npm', packageDirectory: worktree.directory }] });
  mocks.executableCandidates.mockResolvedValue([firstExecutable, preferredExecutable]);
  mocks.localhostCandidates.mockResolvedValue([]);
  mocks.devServerStatus.mockResolvedValue(null);
  const props = {
    snapshot: registry, providers: [], connectedProviders: [], connection: 'connected' as const, nativeAvailable: true,
    onSend: vi.fn(async () => true), onCancel: vi.fn(async () => undefined),
    onAnalyzeVisual: vi.fn(async () => { throw new Error('not used'); }), onLoadVisualAnalyses: vi.fn(async () => []),
    onFocus: vi.fn(), onAddProject: vi.fn(), onSelectModel: vi.fn(),
  };
  render(<WorkspaceGrid {...props} />);
  const button = screen.getByRole('button', { name: 'Conectar servidor da conversa 1' });
  await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
  fireEvent.click(button);
  const dialog = await screen.findByRole('dialog', { name: 'Worktree - Workspace QA' });
  expect((within(dialog).getByRole('combobox', { name: 'Destino do botão de conexão' }) as HTMLSelectElement).value).toBe('');
  fireEvent.change(within(dialog).getByRole('combobox', { name: 'Destino do botão de conexão' }), { target: { value: 'exe' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Fechar Worktree - Workspace QA' }));
  fireEvent.click(button);
  expect(await screen.findByText(/contém vários executáveis/)).toBeTruthy();
  const reopenedDialog = screen.getByRole('dialog', { name: 'Worktree - Workspace QA' });
  fireEvent.change(within(reopenedDialog).getByRole('combobox', { name: 'Executável Windows' }), { target: { value: preferredExecutable } });
  expect(mocks.runtimePreferences.get('project-qa:worktree-1')).toEqual({ mode: 'exe', executablePath: preferredExecutable });
  fireEvent.click(within(reopenedDialog).getByRole('button', { name: 'Fechar Worktree - Workspace QA' }));
  fireEvent.click(button);
  await waitFor(() => expect(mocks.startExecutable).toHaveBeenCalledWith(worktree.directory, preferredExecutable));
});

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
  expect(worktreePicker.options).toHaveLength(3);
  expect(worktreePicker.value).toBe('');
  expect(worktreePicker.options[0]?.textContent).toBe('main');
  expect([...worktreePicker.options].filter((option) => option.value).map((option) => option.textContent)).toEqual([
    'Normandy-Visual-QA', 'Normandy-Mobile-Android',
  ]);
  expect(main.worktrees[1]).toEqual(expect.objectContaining({ id: 'worktree-mobile-bridge', selectedSessionId: 'ses-mobile-bridge' }));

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
  expect(emptyWorktreePicker.options).toHaveLength(3);
  expect(emptyWorktreePicker.options[0]?.textContent).toBe('main');
  expect([...emptyWorktreePicker.options].some((option) => option.value === workspaceWorktreeOptionValue(main.id, 'worktree-mobile-bridge'))).toBe(false);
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
