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
    taskId: 'msg-task', requestId: 'msg-turn',
    steps: statuses.map((status, index) => ({ content: `Etapa ${index + 1}`, status })),
    since: 1_000, updatedAt: 2_000, terminalOutcome: 'succeeded',
  };
}

afterEach(() => {
  storage.clear();
  vi.unstubAllGlobals();
});

describe('continuação automática de tarefa', () => {
  it('exige autorização explícita e reserva cada turno terminal apenas uma vez', () => {
    vi.stubGlobal('localStorage', fakeStorage);
    expect(reserveAutomaticContinuation(scope, progress(['pending']), 'msg-turn').kind).toBe('unauthorized');
    expect(setTaskContinuationAuthorization(scope, true, 5_000)).toMatchObject({ authorizedAt: 5_000, maxTurns: 3, terminalRequestIds: [] });
    expect(reserveAutomaticContinuation(scope, progress(['pending']), 'msg-turn').kind).toBe('continue');
    expect(reserveAutomaticContinuation(scope, progress(['pending']), 'msg-turn').kind).toBe('duplicate');
    expect(readTaskContinuationAuthorization(scope)?.terminalRequestIds).toEqual(['msg-turn']);
  });

  it('limita continuações e para em estados ambíguos, cancelados ou ainda ativos', () => {
    vi.stubGlobal('localStorage', fakeStorage);
    setTaskContinuationAuthorization(scope, true);
    for (let index = 1; index <= MAX_AUTOMATIC_CONTINUATION_TURNS; index += 1) {
      expect(reserveAutomaticContinuation(scope, progress(['pending']), `turn-${index}`).kind).toBe('continue');
    }
    expect(reserveAutomaticContinuation(scope, progress(['pending']), 'turn-4').kind).toBe('limit');
    for (const status of ['executing', 'unconfirmed', 'interrupted', 'cancelled'] as const) {
      expect(taskContinuationBlocked(progress([status]).steps)).toBe(true);
    }
    expect(reserveAutomaticContinuation(scope, { ...progress(['pending']), terminalOutcome: 'interrupted' }, 'interrupted-turn').kind).toBe('blocked');
    const retryScope = { ...scope, taskId: 'retry-task' };
    setTaskContinuationAuthorization(retryScope, true);
    expect(reserveAutomaticContinuation(retryScope, { ...progress(['failed']), taskId: 'retry-task', terminalOutcome: 'failed' }, 'recoverable-failure').kind).toBe('continue');
    expect(taskNeedsContinuation([{ content: 'Feito', status: 'completed' }])).toBe(false);
  });

  it('isola por instância/projeto/worktree/sessão/tarefa e revoga sem limpar outros escopos', () => {
    vi.stubGlobal('localStorage', fakeStorage);
    const other = { ...scope, worktreeId: 'worktree-b' };
    setTaskContinuationAuthorization(scope, true);
    setTaskContinuationAuthorization(other, true);
    expect(readTaskContinuationAuthorization({ ...scope, sessionId: 'ses-b' })).toBeNull();
    setTaskContinuationAuthorization(scope, false);
    expect(readTaskContinuationAuthorization(scope)).toBeNull();
    expect(readTaskContinuationAuthorization(other)).not.toBeNull();
  });

  it('falha fechada quando armazenamento de autorização não está disponível', () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => { throw new Error('quota'); } });
    expect(setTaskContinuationAuthorization(scope, true)).toBeNull();
    expect(reserveAutomaticContinuation(scope, progress(['pending']), 'turn').kind).toBe('unauthorized');
  });
});
