import { describe, expect, it } from 'vitest';
import { activityDurationMs, CONTINUATION_PROMPT, executionStatusFromRuntimeEvent, mergeSessionActivity, reconcileQuestionActivity, unsupportedQuestionExpired } from './opencode-events';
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
    const started = mergeSessionActivity([], runtimeEvent({ requestId: 'user_request_1' }));
    const completed = mergeSessionActivity(started, runtimeEvent({
      eventId: 'evt_fake_2', eventType: 'session.next.tool.success', activityStatus: 'completed', detail: 'Operação concluída.', requestId: undefined,
    }));
    expect(started).toHaveLength(1);
    expect(completed).toHaveLength(1);
    expect(completed[0]?.status).toBe('completed');
    expect(completed[0]?.requestId).toBe('user_request_1');
    expect(completed[0]?.detail).toBe('Operação concluída.');
  });

  it('acumula somente deltas reais de saída parcial e troca pelo snapshot final', () => {
    const started = mergeSessionActivity([], runtimeEvent({ detailDelta: 'saída parcial ' }));
    const progressed = mergeSessionActivity(started, runtimeEvent({
      eventId: 'evt_partial_2', detailDelta: 'continuada',
    }));
    expect(progressed).toHaveLength(1);
    expect(progressed[0]?.detail).toBe('saída parcial continuada');
    const completed = mergeSessionActivity(progressed, runtimeEvent({
      eventId: 'evt_final', activityStatus: 'completed', detail: 'saída final completa', detailDelta: undefined,
    }));
    expect(completed[0]?.detail).toBe('saída final completa');
  });

  it('ignora eventos sem sessão e sem uma atividade operacional', () => {
    const existing: SessionActivity[] = [];
    expect(mergeSessionActivity(existing, runtimeEvent({ activityId: undefined }))).toBe(existing);
    expect(mergeSessionActivity(existing, runtimeEvent({ sessionId: 'ses_other' }), 'ses_fake_1')).toBe(existing);
  });

  it('mapeia autorização pendente, reconexão e término usando eventos tipados', () => {
    expect(executionStatusFromRuntimeEvent(runtimeEvent({ eventType: 'permission.asked' }))).toBe('awaiting_authorization');
    expect(executionStatusFromRuntimeEvent(runtimeEvent({ eventType: 'transport.reconnecting' }))).toBeNull();
    expect(executionStatusFromRuntimeEvent(runtimeEvent({ eventType: 'session.idle' }))).toBe('completed');
    expect(executionStatusFromRuntimeEvent(runtimeEvent({ eventType: 'session.status', activityStatus: 'completed' }))).toBe('completed');
    expect(executionStatusFromRuntimeEvent(runtimeEvent({ eventType: 'session.error' }))).toBe('failed');
    expect(executionStatusFromRuntimeEvent(runtimeEvent({ eventType: 'session.error', activityStatus: 'cancelled' }))).toBe('cancelled');
    expect(executionStatusFromRuntimeEvent(runtimeEvent({ eventType: 'session.error', activityStatus: 'interrupted' }))).toBe('interrupted');
    expect(executionStatusFromRuntimeEvent(runtimeEvent({ eventType: 'session.status', activityStatus: 'running' }))).toBe('running');
    expect(executionStatusFromRuntimeEvent(runtimeEvent({ eventType: 'session.next.tool.failed' }))).toBe('processing');
    expect(executionStatusFromRuntimeEvent(runtimeEvent({ eventType: 'session.form.created' }))).toBe('awaiting_input');
    expect(executionStatusFromRuntimeEvent(runtimeEvent({ eventType: 'session.form.replied' }))).toBe('processing');
  });

  it('mantém a pergunta ligada ao formID e remove-a após resposta ou cancelamento', () => {
    const form = {
      id: 'frm_pending', sessionID: 'ses_fake_1', title: 'Escolha o layout',
      fields: [{ key: 'layout', type: 'string' as const, options: [{ value: 'wide', label: 'Ampla' }] }],
      state: 'pending' as const,
    };
    const pending = mergeSessionActivity([], runtimeEvent({
      eventType: 'session.form.created', activityId: 'form:frm_pending', activityStatus: 'waiting',
      tool: 'question', formId: form.id, form,
    }));
    expect(pending[0]).toMatchObject({ formId: form.id, form: { id: form.id }, status: 'waiting' });

    const answered = mergeSessionActivity(pending, runtimeEvent({
      eventId: 'evt_form_answered', eventType: 'session.form.replied', activityId: 'form:frm_pending',
      activityStatus: 'completed', formId: form.id,
    }));
    expect(answered[0]).toMatchObject({ formId: form.id, status: 'completed' });
    expect(answered[0]?.form).toBeUndefined();
    const delayedSnapshot = mergeSessionActivity(answered, runtimeEvent({
      eventId: 'evt_form_snapshot_after_reply', eventType: 'session.form.created', activityId: `form:${form.id}`,
      activityStatus: 'waiting', formId: form.id, form,
    }));
    expect(delayedSnapshot[0]?.status).toBe('completed');
    expect(delayedSnapshot[0]?.form).toBeUndefined();
  });

  it('reconcilia a ferramenta question contra estado oficial sem afirmar que está aguardando uma resposta', () => {
    const question = mergeSessionActivity([], runtimeEvent({ tool: 'question', title: 'Pergunta do agente', detail: '{"questions":[]}', activityStatus: 'running' }))[0]!;
    const active = reconcileQuestionActivity(question, true, 15_000);
    expect(active.status).toBe('running');
    expect(active.title).toBe('Pergunta do agente · sessão ativa');
    expect(active.detail).toContain('a sessão permanece ativa');
    expect(active.detail).not.toContain('aguardando resposta');

    const ended = reconcileQuestionActivity(question, false, 20_000);
    expect(ended.status).toBe('interrupted');
    expect(ended.title).toContain('sessão encerrou sem resultado');
    expect(ended.detail).toContain('histórico não contém resultado terminal');
    expect(reconcileQuestionActivity(question, null)).toBe(question);
    expect(reconcileQuestionActivity({ ...question, tool: 'read' }, false)).toMatchObject({ tool: 'read', status: 'running' });
  });

  it('expira perguntas incompatíveis após dois minutos, sem encurtar a janela', () => {
    expect(unsupportedQuestionExpired(10_000, 129_999)).toBe(false);
    expect(unsupportedQuestionExpired(10_000, 130_000)).toBe(true);
    expect(unsupportedQuestionExpired(Number.NaN, 200_000)).toBe(false);
  });

  it('retém duração da ferramenta e congela o relógio ao concluir', () => {
    const started = mergeSessionActivity([], runtimeEvent({ eventTimestamp: 10_000 }));
    expect(activityDurationMs(started[0]!, 15_000)).toBe(5_000);
    const completed = mergeSessionActivity(started, runtimeEvent({ eventId: 'evt_done', eventTimestamp: 18_000, activityStatus: 'completed' }));
    expect(completed[0]?.updatedAt).toBe(18_000);
    expect(activityDurationMs(completed[0]!, 30_000)).toBe(8_000);
    const historyOnly = mergeSessionActivity([], runtimeEvent({ eventTimestamp: 20_000, activityStatus: 'completed' }));
    expect(activityDurationMs(historyOnly[0]!, 30_000)).toBeNull();
  });

  it('prepara continuação orientada pelo estado sem solicitar replay automático de efeitos colaterais', () => {
    expect(CONTINUATION_PROMPT).toContain('revise o histórico');
    expect(CONTINUATION_PROMPT).toContain('Não repita comandos ou operações com efeitos colaterais');
    expect(CONTINUATION_PROMPT).toContain('peça confirmação');
  });

  it('mantém falha terminal quando chega uma atualização antiga fora de ordem', () => {
    const failed = mergeSessionActivity([], runtimeEvent({ activityStatus: 'failed' }));
    const lateProgress = mergeSessionActivity(failed, runtimeEvent({ eventId: 'evt_old', activityStatus: 'running' }), 'ses_fake_1');
    expect(lateProgress[0]?.status).toBe('failed');
  });

  it('preserva o estado atual quando a reconciliação retorna um evento histórico mais antigo', () => {
    const current = mergeSessionActivity([], runtimeEvent({
      eventTimestamp: 5_000, activityStatus: 'running', detail: 'progresso recente',
    }));
    const reconciled = mergeSessionActivity(current, runtimeEvent({
      eventId: 'evt_history_old', eventTimestamp: 4_000, activityStatus: 'completed', title: 'Estado histórico', detail: 'saída antiga',
    }));
    expect(reconciled[0]?.status).toBe('running');
    expect(reconciled[0]?.detail).toBe('progresso recente');
    expect(reconciled[0]?.updatedAt).toBe(current[0]?.updatedAt);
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
