import { describe, expect, it } from 'vitest';
import type { OpenCodeRuntimeEvent, OpenCodeSession } from '../types';
import { isSessionExecutionMutationLocked, openCodeSessionDisplayState, reconcileSessionsFromServer, updateSessionActiveFromQuery, updateSessionExecutionFromEvent } from './session-status';

const session = (overrides: Partial<OpenCodeSession> = {}): OpenCodeSession => ({ id: 'ses_one', title: 'Projeto de teste', ...overrides });
const event = (eventId: string, eventType: string, eventTimestamp: number): OpenCodeRuntimeEvent => ({
  sessionId: 'ses_one', eventId, eventType, eventTimestamp, activityStatus: undefined,
});

describe('estado oficial da sessão na lista', () => {
  it('distingue requisição ativa, inativa com histórico e desconhecida', () => {
    expect(openCodeSessionDisplayState(session({ active: true }))).toBe('running');
    expect(openCodeSessionDisplayState(session({ active: false, outcome: 'succeeded' }))).toBe('completed');
    expect(openCodeSessionDisplayState(session({ active: false }))).toBe('idle');
    expect(openCodeSessionDisplayState(session())).toBe('unknown');
    expect(isSessionExecutionMutationLocked(session())).toBe(true);
    expect(isSessionExecutionMutationLocked(session({ active: false }))).toBe(false);
  });

  it('usa SSE para diferenciar espera de modelo, ferramenta, permissão e conclusão', () => {
    const busy = updateSessionExecutionFromEvent([session({ active: false, outcome: 'succeeded' })], event('evt_wait', 'session.next.text.started', 2_000), 'waiting_model', 2_010);
    expect(openCodeSessionDisplayState(busy[0]!)).toBe('waiting_model');
    const permission = updateSessionExecutionFromEvent(busy, event('evt_permission', 'permission.asked', 3_000), 'awaiting_authorization', 3_010);
    expect(openCodeSessionDisplayState(permission[0]!)).toBe('awaiting_authorization');
    const complete = updateSessionExecutionFromEvent(permission, event('evt_idle', 'session.idle', 4_000), 'completed', 4_010);
    expect(complete[0]?.active).toBe(false);
    expect(openCodeSessionDisplayState(complete[0]!)).toBe('completed');
    const failed = updateSessionExecutionFromEvent([session({ active: true })], event('evt_failed', 'session.error', 6_000), 'failed', 6_010);
    expect(failed[0]?.outcome).toBe('failed');
    expect(openCodeSessionDisplayState(failed[0]!)).toBe('failed');
    const interrupted = updateSessionExecutionFromEvent([session({ active: true })], event('evt_interrupted', 'session.error', 7_000), 'interrupted', 7_010);
    expect(interrupted[0]?.outcome).toBe('interrupted');
    expect(openCodeSessionDisplayState(interrupted[0]!)).toBe('interrupted');
  });

  it('descarta eventos SSE atrasados e permite reconciliação oficial posterior', () => {
    const complete = updateSessionExecutionFromEvent([session({ active: true })], event('evt_idle', 'session.idle', 5_000), 'completed', 5_010);
    const stale = updateSessionExecutionFromEvent(complete, event('evt_old_busy', 'session.status', 4_000), 'running', 5_020);
    expect(stale[0]).toBe(complete[0]);
    const apiActive = reconcileSessionsFromServer([session({ active: true })], stale, Date.now() - 20);
    expect(openCodeSessionDisplayState(apiActive[0]!)).toBe('running');
    const apiInactive = reconcileSessionsFromServer([session({ active: false, outcome: 'interrupted' })], apiActive, Date.now() + 1);
    expect(openCodeSessionDisplayState(apiInactive[0]!)).toBe('interrupted');
  });

  it('usa a consulta oficial pontual ao selecionar sessão e limpa execução antiga quando a consulta falha', () => {
    const existing = [session({ active: true, executionStatus: 'running_tool', executionObservedAt: 1_000, executionEventTimestamp: 1_000 })];
    const inactive = updateSessionActiveFromQuery(existing, 'ses_one', false, 2_000);
    expect(inactive[0]?.active).toBe(false);
    expect(openCodeSessionDisplayState(inactive[0]!)).toBe('idle');
    const unknown = updateSessionActiveFromQuery(existing, 'ses_one', null, 3_000);
    expect(unknown[0]?.active).toBeUndefined();
    expect(unknown[0]?.executionStatus).toBeUndefined();
    expect(openCodeSessionDisplayState(unknown[0]!)).toBe('unknown');
  });

  it('não deixa uma resposta de status lenta sobrescrever um evento SSE mais novo', () => {
    const newerEvent = updateSessionExecutionFromEvent([session({ active: true })], event('evt_idle_new', 'session.idle', 5_000), 'completed', 5_100);
    const lateQueryResult = updateSessionActiveFromQuery(newerEvent, 'ses_one', true, 4_000);
    expect(lateQueryResult[0]).toBe(newerEvent[0]);
    expect(openCodeSessionDisplayState(lateQueryResult[0]!)).toBe('completed');
  });

  it('não reutiliza estado de outra sessão quando o contexto troca', () => {
    const previous = [session({ active: true, executionStatus: 'running', executionObservedAt: 2_000, executionEventTimestamp: 2_000 })];
    const switched = reconcileSessionsFromServer([session({ id: 'ses_other', active: undefined })], previous, 1_000);
    expect(switched[0]?.executionStatus).toBeUndefined();
    expect(openCodeSessionDisplayState(switched[0]!)).toBe('unknown');
  });
});
