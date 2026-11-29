import { describe, expect, it, vi } from 'vitest';
import { WorkspaceStateStore, workspaceContextKey, type WorkspaceContext } from './workspace-state';

const context = (projectId: string, worktreeId: string, directory: string): WorkspaceContext => ({
  instance: 'project', projectId, worktreeId, directory,
});

describe('WorkspaceStateStore', () => {
  it('notifies only the card context that changed and projects a single-session snapshot', () => {
    const store = new WorkspaceStateStore();
    const projectA = context('project-shared', 'tree-a', 'C:\\Projects\\A');
    const projectB = context('project-shared', 'tree-b', 'C:\\Projects\\B');
    const updatesA = vi.fn();
    const updatesB = vi.fn();
    const unsubscribeA = store.subscribeContext(projectA, updatesA);
    const unsubscribeB = store.subscribeContext(projectB, updatesB);
    store.patchSession(projectA, 'session-a', { messages: [{ id: 'message-a', sessionId: 'session-a', role: 'user', text: 'A', time: '10:00' }] });
    expect(updatesA).toHaveBeenCalledTimes(1);
    expect(updatesB).not.toHaveBeenCalled();

    store.patchSession(projectA, 'session-b', { messages: [{ id: 'message-b', sessionId: 'session-b', role: 'user', text: 'B', time: '10:01' }] });
    const snapshot = store.getForSession(projectA, 'session-a');
    expect(Object.keys(snapshot.sessionStates)).toEqual(['session-a']);
    expect(snapshot.sessionStates['session-a']?.messages).toHaveLength(1);
    expect(store.getSummary(projectA).sessionStates).toEqual({});
    store.patchSession(projectB, 'session-b', { draft: 'Contexto B' });
    expect(updatesA).toHaveBeenCalledTimes(2);
    expect(updatesB).toHaveBeenCalledTimes(1);
    unsubscribeA();
    unsubscribeB();
  });

  it('keeps sessions, drafts, models, agents, messages and execution state isolated for A, B and C', () => {
    const store = new WorkspaceStateStore();
    const workspaces = [context('project-shared', 'tree-a', 'C:\\Projects\\A'), context('project-shared', 'tree-b', 'C:\\Projects\\B'), context('project-shared', 'tree-c', 'C:\\Projects\\C')];
    const sessions = ['session-a', 'session-b', 'session-c'];

    workspaces.forEach((workspace, index) => {
      const sessionId = sessions[index]!;
      const model = { providerID: `provider-${index}`, modelID: `model-${index}`, variant: `variant-${index}` };
      store.patchWorkspace(workspace, { sessions: [{ id: sessionId, title: `Sessão ${index}` }], selectedSessionId: sessionId, defaultModel: model, defaultAgentId: `agent-${index}`, workMode: index === 1 ? 'visual' : 'general' });
      store.patchSession(workspace, sessionId, {
        messages: [{ id: `message-${index}`, sessionId, role: 'user', text: `A tarefa ${index}`, time: '10:00' }],
        draft: `Rascunho ${index}`, selectedModel: model, agentId: `agent-${index}`,
        composer: {
          attachmentMode: index === 2 ? 'compare' : 'simple',
          attachments: [], visualAnalysisAttachments: [], currentImage: null, targetImage: null,
          objectiveReferences: index === 1 ? [{ id: 'objective-b', filename: 'B.png', mime: 'image/png', size: 10, dataUrl: 'data:image/png;base64,AA==', role: 'reference', usage: 'visual_reference' }] : [],
          visualTargetRoute: index === 1 ? '/feature' : '',
        },
        executionStatus: index === 1 ? 'failed' : 'idle', executionError: index === 1 ? 'falha B' : null,
      });
    });

    for (let index = 0; index < workspaces.length; index += 1) {
      const state = store.get(workspaces[index]!);
      const session = state.sessionStates[sessions[index]!]!;
      expect(state.selectedSessionId).toBe(sessions[index]);
      expect(state.sessions[0]?.id).toBe(sessions[index]);
      expect(state.defaultAgentId).toBe(`agent-${index}`);
      expect(state.workMode).toBe(index === 1 ? 'visual' : 'general');
      expect(state.defaultModel?.variant).toBe(`variant-${index}`);
      expect(session.messages[0]?.text).toBe(`A tarefa ${index}`);
      expect(session.draft).toBe(`Rascunho ${index}`);
      expect(session.selectedModel?.providerID).toBe(`provider-${index}`);
    }
    expect(store.get(workspaces[1]!).sessionStates['session-b']?.executionError).toBe('falha B');
    expect(store.get(workspaces[1]!).sessionStates['session-b']?.composer.objectiveReferences[0]?.filename).toBe('B.png');
    expect(store.get(workspaces[0]!).sessionStates['session-a']?.composer.objectiveReferences).toHaveLength(0);
    expect(store.get(workspaces[2]!).sessionStates['session-c']?.composer.attachmentMode).toBe('compare');
    expect(store.get(workspaces[0]!).sessionStates['session-a']?.executionError).toBeNull();
  });

  it('deduplicates repeated message IDs in a session without dropping intentional repeated text', () => {
    const store = new WorkspaceStateStore();
    const project = context('project-messages', 'tree-messages', 'C:\\Projects\\Messages');
    store.patchSession(project, 'session-1', { messages: [
      { id: 'request-1', sessionId: 'session-1', role: 'user', text: 'Mesmo texto', time: '10:00' },
      { id: 'request-1', sessionId: 'session-1', role: 'user', text: 'Mesmo texto', time: '10:00', requestId: 'request-1' },
      { id: 'request-2', sessionId: 'session-1', role: 'user', text: 'Mesmo texto', time: '10:01' },
    ] });

    const messages = store.get(project).sessionStates['session-1']?.messages ?? [];
    expect(messages).toHaveLength(2);
    expect(messages.map((message) => message.id)).toEqual(['request-1', 'request-2']);
    expect(messages[0]?.requestId).toBe('request-1');
  });

  it('separates worktrees of one ProjectId and applies a delayed event to its originating operation', () => {
    const store = new WorkspaceStateStore();
    const main = context('project-a', 'worktree-main', 'C:\\Projects\\A');
    const feature = context('project-a', 'worktree-feature', 'C:\\Projects\\A-feature');
    expect(workspaceContextKey(main)).not.toBe(workspaceContextKey(feature));

    const operation = store.beginOperation(main, {
      operationId: 'operation-1', instanceId: 'fixture', kind: 'chat', requestId: null, sessionId: 'session-a',
      providerId: 'provider-a', modelId: 'model-a', variant: 'thinking', agentId: 'agent-a',
    });
    store.patchSession(feature, 'session-a', { messages: [{ id: 'feature-message', sessionId: 'session-a', role: 'user', text: 'Feature', time: '10:01' }] });
    store.associateRequest(main, operation.operationId, 'request-a');

    const visibleContext = feature;
    store.recordRuntimeEvent(main, {
      instance: 'project', directory: main.directory, sessionId: 'session-a', eventId: 'event-a-1',
      eventType: 'session.text.delta', requestId: 'request-a', assistantMessageId: 'assistant-a', textDelta: 'Resposta de A',
    });
    store.finishOperation(main, operation.operationId, 'completed');

    expect(workspaceContextKey(visibleContext)).toBe(workspaceContextKey(feature));
    expect(store.get(main).operations[0]?.requestId).toBe('request-a');
    expect(store.get(main).operations[0]?.status).toBe('completed');
    expect(store.get(main).sessionStates['session-a']?.events[0]?.directory).toBe(main.directory);
    expect(store.get(main).sessionStates['session-a']?.messages.some((message) => message.id === 'assistant-a' && message.text === 'Resposta de A')).toBe(true);
    expect(store.get(feature).sessionStates['session-a']?.messages[0]?.text).toBe('Feature');
    expect(store.get(feature).sessionStates['session-a']?.events).toHaveLength(0);
  });

  it('associates a late completion to an operation ID after its session becomes known', () => {
    const store = new WorkspaceStateStore();
    const origin = context('project-b', 'tree-b', 'C:\\Projects\\B');
    const operation = store.beginOperation(origin, {
      operationId: 'operation-b', instanceId: 'fixture', kind: 'chat', requestId: null, sessionId: null,
      providerId: 'provider-b', modelId: 'model-b', variant: null, agentId: 'agent-b',
    });
    store.attachOperationSession(origin, operation.operationId, 'session-b');
    store.associateRequest(origin, operation.operationId, 'request-b');
    store.patchSession(origin, 'session-b', {
      messages: [{ id: 'assistant-b', sessionId: 'session-b', role: 'assistant', text: 'Resposta atrasada', time: '10:02', requestId: 'request-b', final: true }],
      executionStatus: 'completed', sending: false, canCancel: false,
    });
    store.finishOperation(origin, operation.operationId, 'completed');

    expect(store.get(origin).operations[0]).toMatchObject({
      operationId: 'operation-b', requestId: 'request-b', sessionId: 'session-b',
      projectId: 'project-b', worktreeId: 'tree-b', status: 'completed',
    });
    expect(store.get(origin).sessionStates['session-b']?.messages[0]?.text).toBe('Resposta atrasada');
  });

  it('does not route an event from the same SessionId to a different ProjectId', () => {
    const store = new WorkspaceStateStore();
    const projectA = context('project-a', 'tree-a', 'C:\\Projects\\A');
    const projectB = context('project-b', 'tree-b', 'C:\\Projects\\B');
    store.recordRuntimeEvent(projectA, {
      instance: 'project', directory: projectA.directory, sessionId: 'shared-session', eventId: 'event-a',
      eventType: 'session.text.delta', requestId: 'request-a', assistantMessageId: 'assistant-a', textDelta: 'A only',
    });
    expect(store.get(projectA).sessionStates['shared-session']?.messages[0]?.text).toBe('A only');
    expect(store.get(projectB).sessionStates['shared-session']).toBeUndefined();
  });

  it('preserves a confirmed operation state against late terminal events from its own and older requests', () => {
    const store = new WorkspaceStateStore();
    const projectA = context('project-a', 'tree-a', 'C:\\Projects\\A');
    const first = store.beginOperation(projectA, {
      operationId: 'operation-a1', instanceId: 'fixture', kind: 'chat', requestId: null, sessionId: 'session-a',
      providerId: null, modelId: null, variant: null, agentId: null,
    });
    store.associateRequest(projectA, first.operationId, 'request-a1');
    store.patchSession(projectA, 'session-a', { executionStatus: 'completed', executionError: null, sending: false });
    store.finishOperation(projectA, first.operationId, 'completed');

    store.recordRuntimeEvent(projectA, {
      instance: 'project', directory: projectA.directory, sessionId: 'session-a', eventId: 'late-error-current',
      eventType: 'session.error', requestId: 'request-a1', activityStatus: 'failed', detail: 'late error', eventTimestamp: Date.now(),
    });
    expect(store.get(projectA).sessionStates['session-a']).toMatchObject({ executionStatus: 'completed', executionError: null });

    const second = store.beginOperation(projectA, {
      operationId: 'operation-a2', instanceId: 'fixture', kind: 'chat', requestId: null, sessionId: 'session-a',
      providerId: null, modelId: null, variant: null, agentId: null,
    });
    store.associateRequest(projectA, second.operationId, 'request-a2');
    store.patchSession(projectA, 'session-a', { executionStatus: 'running', executionError: null, sending: true });
    store.recordRuntimeEvent(projectA, {
      instance: 'project', directory: projectA.directory, sessionId: 'session-a', eventId: 'late-error-previous',
      eventType: 'session.error', requestId: 'request-a1', activityStatus: 'failed', detail: 'old operation failed', eventTimestamp: Date.now(),
    });
    expect(store.get(projectA).sessionStates['session-a']).toMatchObject({ executionStatus: 'running', executionError: null, sending: true });
    expect(store.get(projectA).operations.find((item) => item.operationId === 'operation-a2')?.status).toBe('preparing');

    store.recordRuntimeEvent(projectA, {
      instance: 'project', directory: projectA.directory, sessionId: 'session-a', eventId: 'uncorrelated-terminal',
      eventType: 'session.error', activityStatus: 'failed', detail: 'unmatched failure', eventTimestamp: Date.now() + 1,
    });
    expect(store.get(projectA).sessionStates['session-a']).toMatchObject({ executionStatus: 'running', executionError: null, sending: true });
    expect(store.get(projectA).operations.find((item) => item.operationId === 'operation-a2')?.status).toBe('preparing');
  });

  it('keeps the personal runtime distinct from every project context', () => {
    const store = new WorkspaceStateStore();
    const personal: WorkspaceContext = { instance: 'personal', projectId: null, worktreeId: null, directory: '' };
    const project = context('project-a', 'tree-a', 'C:\\Projects\\A');
    store.patchWorkspace(personal, { sessions: [{ id: 'same-session-id', title: 'Pessoal' }] });
    store.patchWorkspace(project, { sessions: [{ id: 'same-session-id', title: 'Projeto' }] });
    expect(workspaceContextKey(personal)).not.toBe(workspaceContextKey(project));
    expect(store.get(personal).sessions[0]?.title).toBe('Pessoal');
    expect(store.get(project).sessions[0]?.title).toBe('Projeto');
  });

  it('resolves a rendered chat workspace back to ProjectId/WorktreeId rather than relying on its directory key', () => {
    const store = new WorkspaceStateStore();
    const registered = context('project-a', 'tree-feature', 'C:\\Projects\\A-feature');
    store.patchWorkspace(registered, { selectedSessionId: 'session-feature' });
    const resolved = store.resolveContext({ instance: 'project', projectId: null, worktreeId: null, directory: 'c:/projects/a-feature/' });
    expect(workspaceContextKey(resolved)).toBe(workspaceContextKey(registered));
    expect(store.get(resolved).selectedSessionId).toBe('session-feature');
  });
});
