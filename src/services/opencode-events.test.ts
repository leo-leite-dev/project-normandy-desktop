import { describe, expect, it } from 'vitest';
import { executionStatusFromRuntimeEvent, mergeSessionActivity } from './opencode-events';
import type { OpenCodeRuntimeEvent, SessionActivity } from '../types';

function runtimeEvent(overrides: Partial<OpenCodeRuntimeEvent> = {}): OpenCodeRuntimeEvent {
  return {
    sessionId: 'ses_fake_1', eventId: 'evt_fake_1', eventType: 'session.next.tool.called',
    activityId: 'tool:call_fake_1', activityKind: 'tool', activityStatus: 'running',
    title: 'Ferramenta: read', tool: 'read', filePath: 'src/App.tsx',
    ...overrides,
  };
}

describe('eventos e atividades OpenCode', () => {
  it('insere e atualiza uma ferramenta pela mesma chave de chamada sem duplicar', () => {
    const started = mergeSessionActivity([], runtimeEvent());
    const completed = mergeSessionActivity(started, runtimeEvent({
      eventId: 'evt_fake_2', eventType: 'session.next.tool.success', activityStatus: 'completed', detail: 'Operação concluída.',
    }));
    expect(started).toHaveLength(1);
    expect(completed).toHaveLength(1);
    expect(completed[0]?.status).toBe('completed');
    expect(completed[0]?.detail).toBe('Operação concluída.');
  });

  it('ignora eventos sem sessão e sem uma atividade operacional', () => {
    const existing: SessionActivity[] = [];
    expect(mergeSessionActivity(existing, runtimeEvent({ activityId: undefined }))).toBe(existing);
    expect(mergeSessionActivity(existing, runtimeEvent({ sessionId: 'ses_other' }), 'ses_fake_1')).toBe(existing);
  });

  it('mapeia autorização pendente, reconexão e término usando eventos tipados', () => {
    expect(executionStatusFromRuntimeEvent(runtimeEvent({ eventType: 'permission.asked' }))).toBe('awaiting_authorization');
    expect(executionStatusFromRuntimeEvent(runtimeEvent({ eventType: 'transport.reconnecting' }))).toBe('reconnecting');
    expect(executionStatusFromRuntimeEvent(runtimeEvent({ eventType: 'session.idle' }))).toBe('completed');
    expect(executionStatusFromRuntimeEvent(runtimeEvent({ eventType: 'session.error' }))).toBe('failed');
    expect(executionStatusFromRuntimeEvent(runtimeEvent({ eventType: 'session.error', activityStatus: 'cancelled' }))).toBe('cancelled');
  });

  it('mantém falha terminal quando chega uma atualização antiga fora de ordem', () => {
    const failed = mergeSessionActivity([], runtimeEvent({ activityStatus: 'failed' }));
    const lateProgress = mergeSessionActivity(failed, runtimeEvent({ eventId: 'evt_old', activityStatus: 'running' }), 'ses_fake_1');
    expect(lateProgress[0]?.status).toBe('failed');
  });

  it('limita o histórico visível de atividades para tarefas longas', () => {
    let activities: SessionActivity[] = [];
    for (let index = 0; index < 300; index += 1) {
      activities = mergeSessionActivity(activities, runtimeEvent({
        eventId: `evt_${index}`,
        activityId: `tool:call_${index}`,
        title: `Ferramenta ${index}`,
      }), 'ses_fake_1');
    }
    expect(activities).toHaveLength(250);
    expect(activities[0]?.title).toBe('Ferramenta 50');
    expect(activities.at(-1)?.title).toBe('Ferramenta 299');
  });

  it('preserva status terminal diante de atualização SSE mais antiga, sem regredir a operação', () => {
    const complete = mergeSessionActivity([], runtimeEvent({ activityStatus: 'completed' }));
    const lateRunning = mergeSessionActivity(complete, runtimeEvent({ eventId: 'evt_late', activityStatus: 'running', title: 'Estado antigo' }), 'ses_fake_1');
    expect(lateRunning[0]?.status).toBe('completed');
  });
});
