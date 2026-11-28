import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Provider } from './opencode';
import {
  loadOrchestratorModelAssignments,
  parseOrchestratorModelAssignments,
  saveOrchestratorModelAssignments,
  validateOrchestratorModelSelection,
} from './ai-orchestrator-models';
import type { WorkspaceContext } from './workspace-state';

const context: WorkspaceContext = {
  instance: 'project', projectId: 'project-id', worktreeId: 'worktree-id', directory: 'C:\\worktree',
};
const providers: Provider[] = [
  { id: 'openai', models: { 'gpt-low-usage': { id: 'gpt-low-usage', capabilities: { input: { text: true }, output: { text: true } }, variants: {} } } },
  { id: 'executor-provider', models: { executor: { id: 'executor', capabilities: { input: { text: true }, output: { text: true } }, variants: {} } } },
];

describe('AI Orchestrator role model assignments', () => {
  let values: Map<string, string>;
  beforeEach(() => {
    values = new Map();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
      removeItem: (key: string) => { values.delete(key); },
      clear: () => { values.clear(); },
    });
  });

  it('persists supervisor and executor provider/model selections independently per project/worktree/session', () => {
    const assignments = {
      supervisor: { providerID: 'openai', modelID: 'gpt-low-usage' },
      executor: { providerID: 'executor-provider', modelID: 'executor' },
      supervisorSessionId: 'ses_supervisor_fixture',
    };
    saveOrchestratorModelAssignments(context, 'ses-1', assignments);

    expect(loadOrchestratorModelAssignments(context, 'ses-1')).toEqual(assignments);
    expect(loadOrchestratorModelAssignments(context, 'ses-2')).toEqual({ supervisor: null, executor: null, supervisorSessionId: null });
    expect(loadOrchestratorModelAssignments({ ...context, worktreeId: 'other-worktree' }, 'ses-1'))
      .toEqual({ supervisor: null, executor: null, supervisorSessionId: null });
  });

  it('requires separately configured connected providers and text-capable models for each role', () => {
    const supervisor = validateOrchestratorModelSelection(
      { providerID: 'openai', modelID: 'gpt-low-usage' }, providers, ['openai'], 'supervisor',
    );
    const executor = validateOrchestratorModelSelection(
      { providerID: 'executor-provider', modelID: 'executor' }, providers, ['executor-provider'], 'executor',
    );
    expect(supervisor.providerID).not.toBe(executor.providerID);
    expect(() => validateOrchestratorModelSelection(
      { providerID: 'openai', modelID: 'gpt-low-usage' }, providers, ['executor-provider'], 'supervisor',
    )).toThrow(/não está configurado e conectado/);
  });

  it('ignores malformed persisted selections without changing existing provider configuration', () => {
    const key = 'normandy.ai-orchestrator.models.v1:project-id:worktree-id:ses-1';
    values.set(key, JSON.stringify({ supervisor: { providerID: 'openai' }, executor: null }));
    expect(loadOrchestratorModelAssignments(context, 'ses-1')).toEqual({ supervisor: null, executor: null, supervisorSessionId: null });
    expect(() => parseOrchestratorModelAssignments({ supervisor: { providerID: 'openai' }, executor: null, supervisorSessionId: null }))
      .toThrow(/seleção de modelo/);
  });

  it('preserves role model selections saved before the supervisor transcript was isolated', () => {
    expect(parseOrchestratorModelAssignments({
      supervisor: { providerID: 'openai', modelID: 'gpt-low-usage' },
      executor: { providerID: 'executor-provider', modelID: 'executor' },
    })).toEqual({
      supervisor: { providerID: 'openai', modelID: 'gpt-low-usage' },
      executor: { providerID: 'executor-provider', modelID: 'executor' },
      supervisorSessionId: null,
    });
  });
});
