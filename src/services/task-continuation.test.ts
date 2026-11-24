import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskProgressSnapshot } from '../types';
import {
  MAX_AUTOMATIC_CONTINUATION_TURNS,
  readTaskContinuationAuthorization,
  reserveAutomaticContinuation,
  setTaskContinuationAuthorization,
  taskContinuationBlocked,
  taskNeedsContinuation,
  type TaskContinuationScope,
} from './task-continuation';

const storage = new Map<string, string>();
const fakeStorage: Storage = {
  get length() { return storage.size; },
  clear: () => storage.clear(),
  getItem: (key) => storage.get(key) ?? null,
  key: (index) => [...storage.keys()][index] ?? null,
  removeItem: (key) => { storage.delete(key); },
  setItem: (key, value) => { storage.set(key, value); },
};

const scope: TaskContinuationScope = {
  instance: 'project', projectId: 'project-a', worktreeId: 'worktree-a', sessionId: 'ses-a', taskId: 'msg-task',
};

function progress(statuses: Array<'pending' | 'completed' | 'executing' | 'unconfirmed' | 'failed' | 'interrupted' | 'cancelled'>): TaskProgressSnapshot {
  return {
    steps: statuses.map((status, index) => ({ content: `Etapa ${index + 1}`, status })),
    since: 1_000, updatedAt: 2_000, requestId: 'msg-turn', taskId: 'msg-task', terminalOutcome: 'succeeded',
  };
}

afterEach(() => {
  storage.clear();
  vi.unstubAllGlobals();
});

describe('continuação automática de tarefa', () => {
  it('requer autorização explícita e reserva uma única vez cada turno terminal', () => {
    vi.stubGlobal('localStorage', fakeStorage);
    expect(reserveAutomaticContinuation(scope, progress(['pending']), 'msg-turn').kind).toBe('unauthorized');
    const authorization = setTaskContinuationAuthorization(scope, true, 5_000);
    expect(authorization).toMatchObject({ authorizedAt: 5_000, maxTurns: 3, terminalRequestIds: [] });
    expect(reserveAutomaticContinuation(scope, progress(['pending']), 'msg-turn').kind).toBe('continue');
    expect(reserveAutomaticContinuation(scope, progress(['pending']), 'msg-turn').kind).toBe('duplicate');
    expect(readTaskContinuationAuthorization(scope)?.terminalRequestIds).toEqual(['msg-turn']);
  });

  it('limita a três turnos automáticos e exige intervenção para continuar depois do teto', () => {
    vi.stubGlobal('localStorage', fakeStorage);
    setTaskContinuationAuthorization(scope, true);
    for (let index = 1; index <= MAX_AUTOMATIC_CONTINUATION_TURNS; index += 1) {
      expect(reserveAutomaticContinuation(scope, progress(['pending']), `turn-${index}`).kind).toBe('continue');
    }
    expect(reserveAutomaticContinuation(scope, progress(['pending']), 'turn-4').kind).toBe('limit');
  });

  it('só permite avançar tarefas bem-sucedidas com etapas pendentes seguras', () => {
    vi.stubGlobal('localStorage', fakeStorage);
    setTaskContinuationAuthorization(scope, true);
    expect(taskNeedsContinuation([{ content: 'Validar', status: 'pending' }])).toBe(true);
    expect(taskNeedsContinuation([{ content: 'Validar', status: 'completed' }])).toBe(false);
    expect(taskNeedsContinuation([{ content: 'Concluir etapa', status: 'completed', subtasks: [{ content: 'Subetapa', status: 'pending' }] }])).toBe(true);
    for (const status of ['executing', 'unconfirmed', 'failed', 'interrupted', 'cancelled'] as const) {
      const current = progress([status]);
      expect(taskContinuationBlocked(current.steps)).toBe(true);
      expect(reserveAutomaticContinuation(scope, current, `blocked-${status}`).kind).toBe('blocked');
    }
    expect(reserveAutomaticContinuation(scope, { ...progress(['pending']), terminalOutcome: 'failed' }, 'failed-turn').kind).toBe('blocked');
    expect(reserveAutomaticContinuation(scope, progress(['completed']), 'done-turn').kind).toBe('complete');
  });

  it('isola autorizações por projeto, worktree, sessão e tarefa, e permite revogação', () => {
    vi.stubGlobal('localStorage', fakeStorage);
    setTaskContinuationAuthorization(scope, true);
    expect(readTaskContinuationAuthorization({ ...scope, worktreeId: 'worktree-b' })).toBeNull();
    expect(readTaskContinuationAuthorization({ ...scope, sessionId: 'ses-b' })).toBeNull();
    expect(readTaskContinuationAuthorization({ ...scope, taskId: 'msg-other-task' })).toBeNull();
    setTaskContinuationAuthorization(scope, false);
    expect(readTaskContinuationAuthorization(scope)).toBeNull();
  });

  it('falha fechada se o armazenamento persistente não estiver disponível', () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => { throw new Error('quota'); } });
    setTaskContinuationAuthorization(scope, true);
    expect(readTaskContinuationAuthorization(scope)).toBeNull();
    expect(reserveAutomaticContinuation(scope, progress(['pending']), 'turn').kind).toBe('unauthorized');
  });
});
