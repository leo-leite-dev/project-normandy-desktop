import { describe, expect, it } from 'vitest';
import type { OpenCodeRuntimeEvent, TaskProgressSnapshot } from '../types';
import { acceptTaskProgressRequest, continueTaskProgressForSession, extractTaskPlan, latestAssistantMessage, latestUserMessage, latestUserMessageTimestamp, mergeTaskProgressBySession, preferNewerTaskProgress, replayTaskProgressForRequest, resetTaskProgressForSession, settleTaskProgress, taskOverallPercentage, taskProgressContinuationFromHistory, taskProgressFromEvents, taskProgressOutcomeFromHistory, taskProgressPresentation, taskProgressTaskStartFromHistory, taskProgressTerminalTimestampFromHistory, taskStepPercentage } from './task-progress';

function event(overrides: Partial<OpenCodeRuntimeEvent> = {}): OpenCodeRuntimeEvent {
  return {
    sessionId: 'ses_alpha',
    eventId: 'evt_task_1',
    eventType: 'message.part.updated',
    eventTimestamp: 2_000,
    taskProgressMode: 'committed',
    taskProgress: [
      { content: 'Inspecionar arquivos', status: 'completed' },
      { content: 'Implementar painel', status: 'executing' },
      { content: 'Validar mudanças', status: 'pending' },
    ],
    ...overrides,
  };
}

describe('progresso estruturado por sessão', () => {
  it('separa o ciclo A→B no aceite oficial, descarta snapshots atrasados e reinicia o tempo da requisição', () => {
    const key = 'project:ses_youdj_4a';
    const sessionId = 'ses_youdj_4a';
    const requestA = 'user_publish_previous';
    const requestB = 'user_publish_4a';
    const stepsA = ['A1', 'A2', 'A3', 'A4'].map((content) => ({ content, status: 'completed' as const }));
    let state = resetTaskProgressForSession({}, key, 'Publicar etapa anterior', 10_000);
    state = acceptTaskProgressRequest(state, key, requestA, 10_100, 'opencode_user_message');
    state = mergeTaskProgressBySession(state, key, event({
      sessionId, eventId: 'request-a:final', eventTimestamp: 14_000,
      taskProgressRequestId: requestA, taskProgressMode: 'committed', taskProgress: stepsA,
    }), sessionId);
    state = { ...state, [key]: settleTaskProgress({ ...state[key]!, durationSamplesMs: [6_000, 8_000] }, 'succeeded', '', 15_000) };
    expect(taskProgressPresentation(state[key]!, 30_000).overallPercentage).toBe(100);
    expect(taskProgressPresentation(state[key]!, 30_000).requestElapsedMs).toBe(4_900);

    // O evento oficial deve reiniciar o painel mesmo se o reset de envio tiver sido perdido.
    state = acceptTaskProgressRequest(state, key, requestB, 20_500, 'opencode_user_message');
    expect(state[key]).toMatchObject({
      requestId: requestB, since: 20_500, requestStartedAt: 20_500,
      requestStartedAtSource: 'opencode_user_message', steps: [], terminalOutcome: undefined,
      durationSamplesMs: [],
    });
    expect(taskProgressPresentation(state[key]!, 25_000).requestElapsedMs).toBe(4_500);
    expect(taskProgressPresentation(state[key]!, 25_000).overallPercentage).toBeNull();
    expect(taskProgressPresentation(state[key]!, 25_000).sampleCount).toBe(0);
    expect(taskProgressPresentation(state[key]!, 25_000).remainingMs).toBeNull();

    state = mergeTaskProgressBySession(state, key, event({
      sessionId, eventId: 'request-a:delayed', eventTimestamp: 22_000,
      taskProgressRequestId: requestA, taskProgressMode: 'committed', taskProgress: stepsA,
    }), sessionId);
    expect(state[key]?.steps).toEqual([]);
    expect(state[key]?.requestId).toBe(requestB);
    expect(state[key]?.diagnostics).toMatchObject({ lastDiscardReason: 'stale_turn', discarded: 1 });
    const staleRecovery = replayTaskProgressForRequest(
      state[key],
      [event({ sessionId, eventId: 'request-a:history', eventTimestamp: 14_000, taskProgressRequestId: requestA, taskProgressMode: 'committed', taskProgress: stepsA })],
      sessionId,
      requestA,
      10_100,
      'Publicar etapa anterior',
      'succeeded',
    );
    expect(staleRecovery).toBe(state[key]);

    const stepsB = [
      { content: 'Publicar Etapa 4A', status: 'completed' as const },
      { content: 'Verificar publicação', status: 'pending' as const },
      { content: 'Validar fluxo', status: 'pending' as const },
      { content: 'Relatar resultado', status: 'pending' as const },
    ];
    state = mergeTaskProgressBySession(state, key, event({
      sessionId, eventId: 'request-b:progress', eventTimestamp: 23_000,
      taskProgressRequestId: requestB, taskProgressMode: 'committed', taskProgress: stepsB,
    }), sessionId);
    expect(state[key]?.steps.map((step) => step.content)).toEqual(stepsB.map((step) => step.content));
    expect(taskProgressPresentation(state[key]!, 25_000).overallPercentage).toBe(25);
    expect(taskProgressPresentation(state[key]!, 25_000).requestElapsedMs).toBe(4_500);

    const reopened = taskProgressFromEvents([
      event({ sessionId, eventId: 'request-a:history', eventTimestamp: 14_000, taskProgressRequestId: requestA, taskProgressMode: 'committed', taskProgress: stepsA }),
      event({ sessionId, eventId: 'request-b:history', eventTimestamp: 23_000, taskProgressRequestId: requestB, taskProgressMode: 'committed', taskProgress: stepsB }),
    ], sessionId, 20_500, 'Publicar Etapa 4A', requestB);
    expect(reopened.requestId).toBe(requestB);
    expect(reopened.steps.map((step) => step.content)).toEqual(stepsB.map((step) => step.content));
    expect(taskProgressPresentation(reopened, 25_000).requestElapsedMs).toBe(4_500);
  });

  it('mantém início da tarefa consistente no evento aceito, continuação e recuperação histórica', () => {
    const sessionKey = 'project:ses_timer';
    const initial = resetTaskProgressForSession({}, sessionKey, 'Tarefa nova', 10_000);
    const accepted = acceptTaskProgressRequest(initial, sessionKey, 'user_turn_1', 10_250, 'opencode_user_message');
    expect(accepted[sessionKey]).toMatchObject({
      requestId: 'user_turn_1', requestStartedAt: 10_250, taskStartedAt: 10_250,
      requestStartedAtSource: 'opencode_user_message', taskStartedAtSource: 'opencode_history',
    });

    const continued = continueTaskProgressForSession({
      ...accepted,
      [sessionKey]: { ...accepted[sessionKey]!, steps: [
        { content: 'Concluída antes', status: 'completed' },
        { content: 'Pendente anteriormente', status: 'interrupted' },
      ] },
    }, sessionKey, 20_000);
    expect(continued[sessionKey]?.steps.map((step) => step.status)).toEqual(['completed', 'pending']);
    const continuedAccepted = acceptTaskProgressRequest(continued, sessionKey, 'user_turn_2', 20_100, 'opencode_user_message');
    expect(continuedAccepted[sessionKey]).toMatchObject({ taskStartedAt: 10_250, requestStartedAt: 20_100, continuation: true });
    expect(continuedAccepted[sessionKey]?.taskId).toBe('user_turn_1');
    expect(continuedAccepted[sessionKey]?.steps.map((step) => step.status)).toEqual(['completed', 'pending']);

    const history = [
      { info: { role: 'user', id: 'user_turn_1', sessionID: 'ses_timer', time: { created: 10_250 } }, parts: [{ type: 'text', text: 'Tarefa nova' }] },
      { info: { role: 'user', id: 'user_turn_2', sessionID: 'ses_timer', time: { created: 20_100 } }, parts: [{ type: 'text', text: 'CONTINUE' }] },
    ];
    expect(taskProgressTaskStartFromHistory(history, 'ses_timer', 'user_turn_2', 'CONTINUE')).toBe(10_250);
    const presentation = taskProgressPresentation(continuedAccepted[sessionKey]!, 80_100);
    expect(presentation.requestElapsedMs).toBe(60_000);
    expect(presentation.taskElapsedMs).toBe(69_850);
  });

  it('reconstrói checks confirmados da tarefa original ao reabrir uma continuação explícita', () => {
    const sessionId = 'ses_continue_restore';
    const history = [
      { info: { role: 'user', id: 'user_task', sessionID: sessionId, time: { created: 1_000 } }, parts: [{ type: 'text', text: 'Tarefa original' }] },
      { info: { role: 'user', id: 'user_continue', sessionID: sessionId, time: { created: 5_000 } }, parts: [{ type: 'text', text: 'CONTINUE' }] },
    ];
    const events = [
      event({ sessionId, eventId: 'original', eventTimestamp: 2_000, taskProgressRequestId: 'user_task', taskProgress: [
        { content: 'Inspecionar', status: 'completed' },
        { content: 'Implementar', status: 'interrupted' },
      ] }),
      event({ sessionId, eventId: 'continued', eventTimestamp: 6_000, taskProgressRequestId: 'user_continue', taskProgress: [
        { content: 'Implementar', status: 'executing' },
        { content: 'Validar', status: 'pending' },
      ] }),
    ];
    const restored = taskProgressContinuationFromHistory(history, events, sessionId, 'user_continue', 'CONTINUE');
    expect(restored?.steps.map((step) => [step.content, step.status])).toEqual([
      ['Implementar', 'executing'], ['Validar', 'pending'], ['Inspecionar', 'completed'],
    ]);
    expect(restored?.requestId).toBe('user_continue');
    expect(restored?.taskId).toBe('user_task');
  });

  it('calcula apenas avanços determinados pelas etapas e subtarefas estruturadas', () => {
    const steps = [
      { content: 'Concluída', status: 'completed' as const },
      { content: 'Pendente', status: 'pending' as const },
      { content: 'Parcial', status: 'executing' as const, subtasks: [
        { content: 'Marco 1', status: 'completed' as const },
        { content: 'Marco 2', status: 'pending' as const },
        { content: 'Marco 3', status: 'pending' as const },
        { content: 'Marco 4', status: 'pending' as const },
      ] },
    ];
    expect(taskStepPercentage(steps[0]!)).toBe(100);
    expect(taskStepPercentage(steps[1]!)).toBe(0);
    expect(taskStepPercentage(steps[2]!)).toBe(25);
    expect(taskOverallPercentage(steps)).toBe(33);
    expect(taskStepPercentage({ content: 'Sem marcos', status: 'executing' })).toBeNull();
    expect(taskOverallPercentage([...steps, { content: 'Sem avanço parcial', status: 'executing' }])).toBe(25);
  });

  it('reproduz a progressão geral 0, 25, 50, 75 e 100 somente com snapshots estruturados recebidos', () => {
    const contents = ['Etapa 1', 'Etapa 2', 'Etapa 3', 'Etapa 4'];
    const snapshot = (completed: number) => contents.map((content, index) => ({
      content,
      status: index < completed ? 'completed' as const : 'pending' as const,
    }));
    let current = taskProgressFromEvents([event({ taskProgress: snapshot(0) })], 'ses_alpha');
    const percentages = [taskOverallPercentage(current.steps)];
    for (let completed = 1; completed <= contents.length; completed++) {
      current = taskProgressFromEvents([
        event({ eventId: `evt_progress_${completed}`, eventTimestamp: 2_000 + completed * 1_000, taskProgress: snapshot(completed) }),
      ], 'ses_alpha');
      percentages.push(taskOverallPercentage(current.steps));
    }
    expect(percentages).toEqual([0, 25, 50, 75, 100]);
  });

  it('não inclui estimativas parciais no percentual, mesmo com durações observadas', () => {
    const now = 50_000;
    const presentation = taskProgressPresentation({
      since: 38_000, taskStartedAt: 38_000,
      steps: [
        { content: 'Concluída', status: 'completed' },
        { content: 'Em execução', status: 'executing' },
        { content: 'Pendente 1', status: 'pending' },
        { content: 'Pendente 2', status: 'pending' },
      ],
      activeStepStartedAt: { '1:Em execução': 47_000 },
      durationSamplesMs: [6_000, 8_000],
      updatedAt: 49_000,
    }, now);
    expect(presentation.steps.map((step) => step.percentage)).toEqual([null, null, null, null]);
    expect(presentation.steps[1]?.estimated).toBe(false);
    expect(presentation.overallPercentage).toBe(25);
    expect(presentation.overallEstimated).toBe(false);
    expect(presentation.elapsedMs).toBe(12_000);
    expect(presentation.remainingMs).toBeNull();
    expect(presentation.sampleCount).toBe(0);
  });

  it('atualiza duração observada do passo somente em transições committed', () => {
    const key = 'project:ses_duration_live';
    const proposal = event({
      sessionId: 'ses_alpha', eventId: 'proposal_running', eventTimestamp: 2_000,
      taskProgressMode: 'proposal', taskProgress: [{ content: 'Passo de trabalho', status: 'executing' }],
    });
    const committedStart = event({
      sessionId: 'ses_alpha', eventId: 'committed_running', eventTimestamp: 3_000,
      taskProgressMode: 'committed', taskProgress: [{ content: 'Passo de trabalho', status: 'executing' }],
    });
    const committedDone = event({
      sessionId: 'ses_alpha', eventId: 'committed_completed', eventTimestamp: 8_000,
      taskProgressMode: 'committed', taskProgress: [{ content: 'Passo de trabalho', status: 'completed' }],
    });
    const draft = mergeTaskProgressBySession({}, key, proposal, 'ses_alpha');
    expect(draft[key]?.activeStepStartedAt).toEqual({});
    const running = mergeTaskProgressBySession(draft, key, committedStart, 'ses_alpha');
    expect(running[key]?.activeStepStartedAt).toEqual({ '0:Passo de trabalho': 3_000 });
    const completed = mergeTaskProgressBySession(running, key, committedDone, 'ses_alpha');
    expect(completed[key]?.durationSamplesMs).toEqual([5_000]);
    expect(completed[key]?.activeStepStartedAt).toEqual({});
  });

  it('mantém progresso indeterminado sem amostras suficientes e não prevê prazo para terminal', () => {
    const progress: TaskProgressSnapshot = {
      since: 10_000, updatedAt: null, taskStartedAt: 10_000,
      steps: [{ content: 'Ativa sem marcos', status: 'executing' }, { content: 'Outra etapa', status: 'pending' }],
      activeStepStartedAt: { '0:Ativa sem marcos': 12_000 }, durationSamplesMs: [7_000],
    };
    const withoutSamples = taskProgressPresentation(progress, 15_000);
    expect(withoutSamples.steps[0]).toEqual({ percentage: null, estimated: false });
    expect(withoutSamples.overallPercentage).toBe(0);
    expect(withoutSamples.remainingMs).toBeNull();
    expect(withoutSamples.elapsedMs).toBe(5_000);
    expect(taskProgressPresentation({ ...progress, terminalOutcome: 'failed', durationSamplesMs: [7_000, 9_000] }, 15_000).remainingMs).toBeNull();
  });

  it('continua a checklist preservando conclusões e reabre somente etapas não concluídas', () => {
    const current = { project: {
      steps: [{ content: 'Última etapa', status: 'unconfirmed' as const }],
      since: 1_000, updatedAt: 2_000, taskStartedAt: 1_000, requestId: 'request_old', terminalOutcome: 'succeeded' as const,
      durationSamplesMs: [4_000, 6_000], diagnostics: { received: 5, applied: 4, discarded: 1 },
    } };
    const continued = continueTaskProgressForSession(current, 'project', 3_000).project!;
    expect(continued.steps).toEqual([{ content: 'Última etapa', status: 'pending' }]);
    expect(continued.durationSamplesMs).toEqual([]);
    expect(continued.taskStartedAt).toBe(1_000);
    expect(continued.requestStartedAt).toBe(3_000);
    expect(continued.requestId).toBeUndefined();
    expect(continued.terminalOutcome).toBeUndefined();
    const independent = resetTaskProgressForSession(current, 'project', 'Nova tarefa', 4_000).project!;
    expect(independent.steps).toEqual([]);
    expect(independent.durationSamplesMs).toEqual([]);
    expect(independent.diagnostics?.received).toBe(0);
  });

  it('reconcilia a sequência durável da mesma requisição depois de idle e isola uma requisição anterior', () => {
    const sessionId = 'ses_youdj_history_fixture';
    const requestId = 'msg_youdj_request_fixture';
    const contents = ['Inspecionar o projeto', 'Implementar alterações', 'Validar o resultado', 'Relatar conclusões'];
    const snapshot = (completed: number) => contents.map((content, index) => ({
      content,
      status: index < completed ? 'completed' as const : 'pending' as const,
    }));
    const stale = event({ eventId: 'history:old-turn', sessionId, taskProgressRequestId: 'msg_previous_request', eventTimestamp: 1_793_754_274_000, taskProgressMode: 'committed', taskProgress: snapshot(4) });
    const updates = [0, 1, 2, 3, 4].map((completed, index) => event({
      eventId: `history:todo-${index}`,
      sessionId,
      taskProgressRequestId: requestId,
      eventTimestamp: 1_793_754_273_180 + index * 10_000,
      taskProgressMode: 'committed',
      taskProgress: snapshot(completed),
    }));
    const idle = event({ eventId: 'history:idle', sessionId, eventType: 'session.idle', eventTimestamp: 1_793_754_330_000, taskProgress: undefined });
    const recovered = [stale, ...updates, idle].reduce<Record<string, TaskProgressSnapshot>>(
      (state, update) => mergeTaskProgressBySession(state, sessionId, update, sessionId),
      { [sessionId]: { steps: [], since: 1_793_754_273_170, updatedAt: null, requestId, diagnostics: { received: 0, applied: 0, discarded: 0 } } },
    )[sessionId]!;
    expect(recovered.steps.map((step) => step.status)).toEqual(['completed', 'completed', 'completed', 'completed']);
    expect(taskOverallPercentage(recovered.steps)).toBe(100);
    expect(recovered.diagnostics).toMatchObject({ received: 6, applied: 5, discarded: 1, lastDiscardReason: 'stale_turn' });
    expect(recovered.requestId).toBe(requestId);
  });

  it('reconstrói pela requisição exata e aceita o snapshot final estruturado que chega depois do idle', () => {
    const sessionId = 'ses_recovery';
    const requestId = 'user_current';
    const contents = ['Inspecionar', 'Implementar', 'Validar', 'Relatar'];
    const todos = (completed: number) => contents.map((content, index) => ({ content, status: index < completed ? 'completed' as const : 'pending' as const }));
    const historyEvents = [
      event({ eventId: 'old-task', sessionId, eventTimestamp: 1_500, taskProgressMode: 'committed', taskProgressRequestId: 'user_old', taskProgress: todos(4) }),
      ...[0, 1, 2, 3].map((completed) => event({
        eventId: `turn-step-${completed}`, sessionId, eventTimestamp: 2_000 + completed * 1_000,
        taskProgressMode: 'committed', taskProgressRequestId: requestId, taskProgress: todos(completed),
      })),
      event({ eventId: 'turn-idle', sessionId, eventType: 'session.idle', eventTimestamp: 5_500, taskProgress: undefined }),
      event({ eventId: 'turn-final-todowrite', sessionId, eventTimestamp: 6_000, taskProgressMode: 'committed', taskProgressRequestId: requestId, taskProgress: todos(4) }),
    ];
    const prior = { steps: [{ content: 'Etapa anterior', status: 'completed' as const }], since: 500, updatedAt: 900, requestId: 'user_old' };
    const recovered = replayTaskProgressForRequest(prior, historyEvents, sessionId, requestId, 1_000, '', 'succeeded');
    expect(recovered.steps.map((step) => step.status)).toEqual(['completed', 'completed', 'completed', 'completed']);
    expect(taskOverallPercentage(recovered.steps)).toBe(100);
    expect(recovered.requestId).toBe(requestId);
    expect(recovered.diagnostics).toMatchObject({ received: 6, applied: 5, discarded: 1, lastDiscardReason: 'stale_turn' });
  });

  it('registra snapshots recebidos, aplicados e descartados com o motivo sem guardar conteúdo sensível', () => {
    const current = { session: { steps: [], since: 1_000, updatedAt: null, requestId: 'user_current' } };
    const stale = mergeTaskProgressBySession(current, 'session', event({
      eventId: 'evt_previous_request', eventTimestamp: 2_000, taskProgressRequestId: 'user_previous',
      taskProgress: [{ content: 'snapshot privado', status: 'completed' }],
    }), 'ses_alpha');
    expect(stale.session?.diagnostics).toMatchObject({ received: 1, applied: 0, discarded: 1, lastDiscardReason: 'stale_turn' });
    expect(JSON.stringify(stale.session?.diagnostics)).not.toContain('snapshot privado');
    const applied = mergeTaskProgressBySession(stale, 'session', event({
      eventId: 'evt_current_request', eventTimestamp: 3_000, taskProgressRequestId: 'user_current',
      taskProgress: [{ content: 'Etapa atual', status: 'completed' }],
    }), 'ses_alpha');
    expect(applied.session?.diagnostics).toMatchObject({ received: 2, applied: 1, discarded: 1 });
  });

  it('reconstrói o percentual de marcos estruturados ao recuperar o histórico', () => {
    const restored = taskProgressFromEvents([event({ taskProgress: [{
      content: 'Implementar recurso', status: 'executing', subtasks: [
        { content: 'Contrato', status: 'completed' },
        { content: 'Componente', status: 'completed' },
        { content: 'Verificação', status: 'pending' },
      ],
    }] })], 'ses_alpha');
    expect(taskStepPercentage(restored.steps[0]!)).toBe(67);
    expect(taskOverallPercentage(restored.steps)).toBe(0);
  });

  it('atualiza etapas reais e preserva as concluídas no próximo snapshot', () => {
    const first = taskProgressFromEvents([event()], 'ses_alpha');
    const updated = taskProgressFromEvents([
      event(),
      event({ eventId: 'evt_task_2', eventTimestamp: 3_000, taskProgress: [
        { content: 'Inspecionar arquivos', status: 'completed' },
        { content: 'Implementar painel', status: 'completed' },
        { content: 'Validar mudanças', status: 'executing' },
      ] }),
    ], 'ses_alpha');
    expect(first.steps[1]?.status).toBe('executing');
    expect(updated.steps.map((step) => step.status)).toEqual(['completed', 'completed', 'executing']);
  });

  it('preserva checks concluídos quando o plano é reorganizado ou recebe etapas novas', () => {
    const key = 'project:ses_replanned';
    const initial = mergeTaskProgressBySession({}, key, event({
      sessionId: 'ses_replanned', eventTimestamp: 2_000, taskProgressRequestId: 'user_replanned',
      taskProgress: [
        { content: 'Inspecionar', status: 'completed' },
        { content: 'Implementar', status: 'executing' },
      ],
    }), 'ses_replanned');
    const revised = mergeTaskProgressBySession(initial, key, event({
      sessionId: 'ses_replanned', eventId: 'revised', eventTimestamp: 3_000, taskProgressRequestId: 'user_replanned',
      taskProgress: [
        { content: 'Implementar', status: 'pending' },
        { content: 'Inspecionar', status: 'pending' },
        { content: 'Validar', status: 'pending' },
      ],
    }), 'ses_replanned');
    expect(revised[key]?.steps.map((step) => step.status)).toEqual(['pending', 'completed', 'pending']);
    expect(taskOverallPercentage(revised[key]!.steps)).toBe(33);
  });

  it('não interpreta texto do pedido como plano estruturado', () => {
    expect(extractTaskPlan('1. Ler o módulo\n2) Atualizar o componente\n3. Rodar testes').steps).toEqual([]);
    expect(extractTaskPlan('Primeiro revisar a API, depois atualizar a tela e por fim testar.').steps).toEqual([]);
    expect(extractTaskPlan('Pode revisar este arquivo e me dizer o que acha?').steps).toEqual([]);
  });

  it('reinicia apenas a sessão da nova requisição', () => {
    const alpha: TaskProgressSnapshot = { steps: event().taskProgress ?? [], since: 1_000, updatedAt: 2_000 };
    const beta: TaskProgressSnapshot = { steps: [{ content: 'Outra sessão', status: 'completed' }], since: 1_000, updatedAt: 2_000 };
    const initial = { 'personal:ses_alpha': alpha, 'project:ses_beta': beta };
    const next = resetTaskProgressForSession(initial, 'personal:ses_alpha', 'Nova solicitação', 3_000);
    expect(next['personal:ses_alpha']?.steps).toEqual([]);
    expect(next['personal:ses_alpha']?.since).toBe(3_000);
    expect(next['project:ses_beta']).toBe(beta);
  });

  it('mantém a checklist concluída após o evento de término, até um reset explícito', () => {
    const completed = event({ taskProgress: [
      { content: 'Etapa única', status: 'completed' },
    ] });
    const snapshot = taskProgressFromEvents([
      completed,
      event({ eventId: 'evt_idle', eventType: 'session.idle', eventTimestamp: 3_000, taskProgress: undefined }),
    ], 'ses_alpha');
    expect(snapshot.steps).toEqual([{ content: 'Etapa única', status: 'completed' }]);
    expect(resetTaskProgressForSession({ 'project:ses_alpha': snapshot }, 'project:ses_alpha', 'Nova tarefa', 4_000)['project:ses_alpha']?.steps)
      .toEqual([]);
  });

  it('encerra a etapa ativa como sem confirmação quando a execução termina sem prova individual', () => {
    const final = taskProgressFromEvents([
      event({ eventType: 'session.status', activityStatus: 'running', taskProgress: undefined }),
      event({ eventId: 'evt_success', eventType: 'session.idle', eventTimestamp: 3_000, taskProgress: undefined }),
    ], 'ses_alpha', 0, '1. Implementar o painel\n2. Validar os testes');
    expect(final.steps).toEqual([]);
  });

  it('não mistura eventos de outra sessão e ignora snapshots anteriores à requisição atual', () => {
    const progress = resetTaskProgressForSession({}, 'personal:ses_alpha', 'Nova tarefa', 3_000);
    const switched = mergeTaskProgressBySession(progress, 'personal:ses_alpha', event({ sessionId: 'ses_beta' }), 'ses_alpha');
    const stale = mergeTaskProgressBySession(switched, 'personal:ses_alpha', event({ eventTimestamp: 2_999 }), 'ses_alpha');
    const untimed = mergeTaskProgressBySession(stale, 'personal:ses_alpha', event({ eventId: 'evt_no_timestamp', eventTimestamp: undefined }), 'ses_alpha');
    expect(untimed['personal:ses_alpha']?.steps).toEqual([]);
  });

  it('descarta snapshot SSE sem ID de requisição quando já acompanha um turno específico', () => {
    const key = 'project:ses_correlated';
    const current = { [key]: { steps: [{ content: 'Etapa nova', status: 'executing' as const }], since: 3_000, updatedAt: 4_000, requestId: 'user_new' } };
    const lateUncorrelated = mergeTaskProgressBySession(current, key, event({
      sessionId: 'ses_correlated', eventId: 'late_without_request_id', eventTimestamp: 5_000,
      taskProgress: [{ content: 'Checklist anterior', status: 'completed' }],
    }), 'ses_correlated');
    expect(lateUncorrelated[key]?.steps).toEqual([{ content: 'Etapa nova', status: 'executing' }]);
    expect(lateUncorrelated[key]?.diagnostics).toMatchObject({ discarded: 1, lastDiscardReason: 'stale_turn' });
  });

  it('ignora eventos de ferramenta sem evidência lexical suficiente para associar a uma etapa', () => {
    const initial = taskProgressFromEvents([], 'ses_alpha', 0, '1. Atualizar o painel de configurações\n2. Rodar testes de integração');
    const unrelated = mergeTaskProgressBySession({ alpha: initial }, 'alpha', event({
      eventId: 'evt_unrelated', activityKind: 'tool', activityId: 'tool:read',
      title: 'Ler arquivo LICENSE', activityStatus: 'completed', taskProgress: undefined,
    }), 'ses_alpha');
    expect(unrelated.alpha?.steps).toEqual([]);
  });

  it('preserva concluídas e marca somente a etapa ativa como falha ou interrupção', () => {
    const initial = taskProgressFromEvents([event()], 'ses_alpha');
    const failed = taskProgressFromEvents([
      event(),
      event({ eventId: 'evt_failed', eventType: 'session.error', eventTimestamp: 3_000, taskProgress: undefined, activityStatus: 'failed' }),
    ], 'ses_alpha');
    const interrupted = taskProgressFromEvents([
      event(),
      event({ eventId: 'evt_interrupted', eventType: 'session.error', eventTimestamp: 3_000, taskProgress: undefined, activityStatus: 'interrupted' }),
    ], 'ses_alpha');
    const cancelled = settleTaskProgress(initial, 'cancelled');
    expect(initial.steps[0]?.status).toBe('completed');
    expect(failed.steps.map((step) => step.status)).toEqual(['completed', 'failed', 'pending']);
    expect(interrupted.steps.map((step) => step.status)).toEqual(['completed', 'interrupted', 'pending']);
    expect(cancelled.steps.map((step) => step.status)).toEqual(['completed', 'cancelled', 'pending']);
  });

  it('reconstrói o plano posterior à última mensagem do usuário ao trocar de sessão', () => {
    const messages = [
      { info: { role: 'user', time: { created: 1_000 } } },
      { info: { role: 'user', time: { created: 3_000 } }, parts: [{ type: 'text', text: 'Plano da requisição atual' }] },
    ];
    const since = latestUserMessageTimestamp(messages);
    expect(since).toBe(3_000);
    expect(latestUserMessage(messages).text).toBe('Plano da requisição atual');
    const snapshot = taskProgressFromEvents([
      event({ eventTimestamp: 2_000 }),
      event({ eventId: 'evt_current', eventTimestamp: 4_000, taskProgress: [{ content: 'Plano da requisição atual', status: 'executing' }] }),
    ], 'ses_alpha', since);
    expect(snapshot.steps).toEqual([{ content: 'Plano da requisição atual', status: 'executing' }]);
  });

  it('não carrega a checklist anterior quando a requisição atual ainda não tem todowrite', () => {
    const progress = taskProgressFromEvents([
      event({ eventTimestamp: 2_000, taskProgress: [
        { content: 'Etapa da requisição anterior', status: 'completed' },
      ] }),
    ], 'ses_alpha', 3_000, 'Solicitação atual sem registro todowrite');
    expect(progress.steps).toEqual([]);
  });

  it('associa o relatório reconstruído somente à resposta ligada à mensagem atual', () => {
    const history = [
      { info: { role: 'user', id: 'user_old', time: { created: 1_000 } }, parts: [{ type: 'text', text: 'Tarefa antiga' }] },
      { info: { role: 'assistant', id: 'assistant_old', parentID: 'user_old', time: { created: 2_000 } }, parts: [{ type: 'text', text: 'Relatório antigo' }] },
      { info: { role: 'user', id: 'user_current', time: { created: 3_000 } }, parts: [{ type: 'text', text: 'Tarefa atual' }] },
      { info: { role: 'assistant', id: 'assistant_unrelated', parentID: 'user_old', time: { created: 4_000 } }, parts: [{ type: 'text', text: 'Resposta fora de ordem' }] },
      { info: { role: 'assistant', id: 'assistant_current', parentID: 'user_current', time: { created: 5_000 } }, parts: [{ type: 'text', text: 'Relatório atual' }] },
    ];
    const user = latestUserMessage(history);
    expect(user.id).toBe('user_current');
    expect(latestAssistantMessage(history, user.timestamp, user.id)).toBe('Relatório atual');
  });

  it('recupera outcome terminal somente do idle oficial associado à requisição', () => {
    const messages = [
      { info: { role: 'idle', id: 'idle_old', sessionID: 'ses_alpha', outcome: 'failed', requestIDs: ['user_old'] } },
      { info: { role: 'idle', id: 'idle_wrong_session', sessionID: 'ses_beta', outcome: 'succeeded', requestIDs: ['user_current'] } },
      { info: { role: 'idle', id: 'idle_current', sessionID: 'ses_alpha', outcome: 'succeeded', requestIDs: ['user_current'], time: { created: 8_000 } } },
    ];
    expect(taskProgressOutcomeFromHistory(messages, 'ses_alpha', 'user_current')).toBe('succeeded');
    expect(taskProgressOutcomeFromHistory(messages, 'ses_alpha', 'user_missing')).toBeUndefined();
    expect(taskProgressTerminalTimestampFromHistory(messages, 'ses_alpha', 'user_current')).toBe(8_000);
  });

  it('recupera o outcome persistido da sessão sem alterar etapas já concluídas', () => {
    const latest = taskProgressFromEvents([event()], 'ses_alpha');
    const interrupted = settleTaskProgress(latest, 'interrupted');
    expect(interrupted.steps.map((step) => step.status)).toEqual(['completed', 'interrupted', 'pending']);
    expect(settleTaskProgress(latest, 'succeeded').steps.map((step) => step.status)).toEqual(['completed', 'unconfirmed', 'pending']);
  });

  it('ao terminar a execução, não deixa etapa ativa presa e só confirma itens explícitos no relatório', () => {
    const running = taskProgressFromEvents([event({ taskProgress: [
      { content: 'Atualizar o painel TaskProgress', status: 'executing' },
      { content: 'Rodar testes', status: 'pending' },
    ] })], 'ses_alpha');
    const finished = taskProgressFromEvents([
      event({ taskProgress: [
        { content: 'Atualizar o painel TaskProgress', status: 'executing' },
        { content: 'Rodar testes', status: 'pending' },
      ] }),
      event({ eventId: 'evt_idle', eventType: 'session.idle', eventTimestamp: 5_000, taskProgress: undefined }),
    ], 'ses_alpha');
    const withoutProof = settleTaskProgress(running, 'succeeded');
    expect(withoutProof.steps.map((step) => step.status)).toEqual(['unconfirmed', 'pending']);
    const lateProposal = mergeTaskProgressBySession({ alpha: finished }, 'alpha', event({
      eventId: 'evt_late_proposal', eventTimestamp: 4_000, taskProgressMode: 'proposal', taskProgress: [
        { content: 'Atualizar o painel TaskProgress', status: 'executing' },
        { content: 'Rodar testes', status: 'pending' },
      ],
    }), 'ses_alpha');
    expect(lateProposal.alpha?.steps.map((step) => step.status)).toEqual(['unconfirmed', 'pending']);
    const lateCommit = mergeTaskProgressBySession(lateProposal, 'alpha', event({
      eventId: 'evt_late_todowrite_success', eventTimestamp: 4_500, taskProgressMode: 'committed', taskProgress: [
        { content: 'Atualizar o painel TaskProgress', status: 'completed' },
        { content: 'Rodar testes', status: 'executing' },
      ],
    }), 'ses_alpha');
    expect(lateCommit.alpha?.steps.map((step) => step.status)).toEqual(['completed', 'unconfirmed']);
    const withReportProof = settleTaskProgress(running, 'succeeded', 'Atualizar o painel TaskProgress concluído. Os testes ficaram pendentes.');
    expect(withReportProof.steps.map((step) => step.status)).toEqual(['unconfirmed', 'pending']);
    const inactiveWithoutOutcome = settleTaskProgress(running, 'inactive');
    expect(inactiveWithoutOutcome.steps.map((step) => step.status)).toEqual(['unconfirmed', 'pending']);
  });

  it('prefere eventos mais recentes e não ressuscita progresso de um turno anterior', () => {
    const old = { steps: [{ content: 'Plano antigo', status: 'completed' as const }], since: 1_000, updatedAt: 2_000 };
    const reloaded = { steps: [{ content: 'Plano novo', status: 'executing' as const }], since: 4_000, updatedAt: 5_000 };
    expect(preferNewerTaskProgress(reloaded, old)).toBe(reloaded);
    const newerEvent = { steps: [{ content: 'Etapa atualizada', status: 'completed' as const }], since: 4_000, updatedAt: 6_000 };
    expect(preferNewerTaskProgress(reloaded, newerEvent)).toBe(newerEvent);
  });

  it('prefere o último snapshot todowrite em vez de updatedAt de terminalização mais recente', () => {
    const memory = {
      steps: [{ content: 'Estado atual confirmado', status: 'completed' as const }],
      since: 1_000, updatedAt: 7_000, taskProgressUpdatedAt: 4_000, terminalUpdatedAt: 7_000,
    };
    const historical = {
      steps: [{ content: 'Snapshot antigo', status: 'pending' as const }],
      since: 1_000, updatedAt: 8_000, taskProgressUpdatedAt: 3_000, terminalUpdatedAt: 8_000,
    };
    expect(preferNewerTaskProgress(historical, memory)).toBe(memory);
  });

  it('aceita terminalização posterior ao último todowrite mesmo se updatedAt refletir outro evento mais recente', () => {
    const state: TaskProgressSnapshot = {
      steps: [{ content: 'Etapa ativa', status: 'executing' }],
      since: 1_000, updatedAt: 5_000, taskProgressUpdatedAt: 3_000,
    };
    const failed = mergeTaskProgressBySession({ session: state }, 'session', event({
      eventId: 'evt_failure_after_todo', eventType: 'session.error', eventTimestamp: 4_000,
      taskProgress: undefined, activityStatus: 'failed',
    }), 'ses_alpha');
    expect(failed.session?.steps[0]?.status).toBe('failed');
    expect(failed.session?.terminalUpdatedAt).toBe(4_000);
  });

  it('ignora erro terminal atrasado em relação ao idle, mas aceita erro posterior real', () => {
    const active = taskProgressFromEvents([event({ taskProgress: [{ content: 'Etapa', status: 'executing' }] })], 'ses_alpha');
    const idleFirst = mergeTaskProgressBySession({ session: active }, 'session', event({
      eventId: 'evt_idle_first', eventType: 'session.idle', eventTimestamp: 5_000, taskProgress: undefined,
    }), 'ses_alpha');
    const staleFailure = mergeTaskProgressBySession(idleFirst, 'session', event({
      eventId: 'evt_old_error', eventType: 'session.error', eventTimestamp: 4_000, taskProgress: undefined, activityStatus: 'failed',
    }), 'ses_alpha');
    expect(staleFailure.session?.terminalOutcome).toBe('succeeded');
    const laterFailure = mergeTaskProgressBySession(staleFailure, 'session', event({
      eventId: 'evt_later_error', eventType: 'session.error', eventTimestamp: 6_000, taskProgress: undefined, activityStatus: 'failed',
    }), 'ses_alpha');
    expect(laterFailure.session?.terminalOutcome).toBe('failed');
    expect(laterFailure.session?.steps[0]?.status).toBe('unconfirmed');
  });

  it('aplica snapshot committed atrasado depois do idle e o preserva como concluído', () => {
    const active = taskProgressFromEvents([event({ taskProgress: [
      { content: 'Uma etapa', status: 'executing' },
    ] })], 'ses_alpha');
    const idle = mergeTaskProgressBySession({ session: active }, 'session', event({
      eventId: 'evt_idle_before_delayed_todo', eventType: 'session.idle', eventTimestamp: 4_000, taskProgress: undefined,
    }), 'ses_alpha');
    expect(idle.session?.steps[0]?.status).toBe('unconfirmed');
    const delayedCommit = mergeTaskProgressBySession(idle, 'session', event({
      eventId: 'evt_todo_complete_delayed', eventTimestamp: 5_000, taskProgressMode: 'committed',
      taskProgress: [{ content: 'Uma etapa', status: 'completed' }],
    }), 'ses_alpha');
    expect(delayedCommit.session?.steps[0]?.status).toBe('completed');
    expect(taskStepPercentage(delayedCommit.session!.steps[0]!)).toBe(100);
  });

  it('preserva eventos todowrite com mais de vinte etapas dentro do limite nativo', () => {
    const steps = Array.from({ length: 24 }, (_, index) => ({ content: `Etapa ${index + 1}`, status: 'pending' as const }));
    expect(taskProgressFromEvents([event({ taskProgress: steps })], 'ses_alpha').steps).toHaveLength(24);
  });

  it('usa somente os passos nativos do todowrite, sem conciliar com a mensagem', () => {
    const reconciled = taskProgressFromEvents([event({ taskProgress: [
      { content: 'Inspecionar arquivos do projeto', status: 'completed' },
      { content: 'Executar testes direcionados', status: 'executing' },
      { content: 'Revisar o diff final', status: 'pending' },
    ] })], 'ses_alpha', 0, '1. Inspecionar os arquivos do projeto\n2. Executar os testes direcionados');
    expect(reconciled.steps).toHaveLength(3);
    expect(reconciled.steps.map((step) => step.status)).toEqual(['completed', 'executing', 'pending']);
    expect(reconciled.source).toBe('todowrite');
  });

  it('mostra o plano estruturado assim que o todowrite termina de receber a proposta, sem aceitar conclusão antes do sucesso', () => {
    const proposal = taskProgressFromEvents([
      event({
        taskProgressMode: 'proposal',
        taskProgress: [
          { content: 'Inspecionar arquivos do projeto', status: 'executing' },
          { content: 'Executar testes direcionados', status: 'pending' },
        ],
      }),
    ], 'ses_alpha', 0, '1. Inspecionar os arquivos do projeto\n2. Executar testes direcionados');
    expect(proposal.steps.map((step) => step.status)).toEqual(['executing', 'pending']);
    expect(proposal.source).toBe('todowrite_draft');

    const committed = taskProgressFromEvents([
      event({
        taskProgressMode: 'proposal',
        taskProgress: [
          { content: 'Inspecionar arquivos do projeto', status: 'executing' },
          { content: 'Executar testes direcionados', status: 'pending' },
        ],
      }),
      event({ eventId: 'evt_todowrite_success', eventTimestamp: 3_000, taskProgressMode: 'committed', taskProgress: [
        { content: 'Inspecionar arquivos do projeto', status: 'completed' },
        { content: 'Executar testes direcionados', status: 'executing' },
      ] }),
    ], 'ses_alpha', 0, '1. Inspecionar os arquivos do projeto\n2. Executar testes direcionados');
    expect(committed.steps.map((step) => step.status)).toEqual(['completed', 'executing']);
  });

  it('reconstrói os quatro checks concluídos a partir de snapshots de histórico', () => {
    const sessionId = 'ses_fixture_history';
    const since = 1_000;
    const firstSteps = [
      { content: 'Verificar o contexto e os arquivos do projeto', status: 'executing' as const },
      { content: 'Validar a configuração da ferramenta', status: 'pending' as const },
      { content: 'Executar verificações e registrar resultados', status: 'pending' as const },
      { content: 'Relatar o resumo sem alterar dados', status: 'pending' as const },
    ];
    const secondSteps = [
      { content: firstSteps[0]!.content, status: 'completed' as const },
      { content: firstSteps[1]!.content, status: 'executing' as const },
      { content: firstSteps[2]!.content, status: 'pending' as const },
      { content: firstSteps[3]!.content, status: 'pending' as const },
    ];
    const completedSteps = firstSteps.map((step) => ({ ...step, status: 'completed' as const }));
    const historyEvents: OpenCodeRuntimeEvent[] = [
      event({
        sessionId, eventId: 'history:todo-snapshot-1',
        eventTimestamp: 1_010, taskProgressMode: 'committed', taskProgress: firstSteps,
      }),
      event({
        sessionId, eventId: 'history:todo-snapshot-2',
        eventTimestamp: 1_020, taskProgressMode: 'committed', taskProgress: secondSteps,
      }),
      event({
        sessionId, eventId: 'history:todo-snapshot-3',
        eventTimestamp: 1_030, taskProgressMode: 'committed', taskProgress: completedSteps,
      }),
      event({
        sessionId, eventId: 'history:session-idle', eventType: 'session.idle',
        eventTimestamp: 1_040, taskProgress: undefined,
      }),
    ];
    const live = taskProgressFromEvents(historyEvents, sessionId, since);
    expect(live.steps.map((step) => step.status)).toEqual(['completed', 'completed', 'completed', 'completed']);

    const reopened = taskProgressFromEvents(historyEvents, sessionId, since);
    expect(reopened.steps.map((step) => step.content)).toEqual(firstSteps.map((step) => step.content));
    expect(reopened.steps.map((step) => step.status)).toEqual(['completed', 'completed', 'completed', 'completed']);
  });

  it('reconstrói quatro snapshots todowrite mesmo quando os commits chegam após session.idle', () => {
    const sessionId = 'ses_fixture_delayed';
    const since = 2_000;
    const contents = [
      'Identificar o diretório atual do projeto',
      'Consultar o estado do Git',
      'Identificar tecnologias e dependências principais',
      'Apresentar resumo das verificações realizadas',
    ];
    const snapshot = (statuses: Array<'pending' | 'executing' | 'completed'>) => contents.map((content, index) => ({
      content,
      status: statuses[index] ?? 'pending',
    }));
    const updates: OpenCodeRuntimeEvent[] = [
      event({ sessionId, eventId: 'call_fixture_1', eventTimestamp: 2_010, taskProgressMode: 'committed', taskProgress: snapshot(['executing', 'pending', 'pending', 'pending']) }),
      event({ sessionId, eventId: 'call_fixture_2', eventTimestamp: 2_020, taskProgressMode: 'committed', taskProgress: snapshot(['completed', 'executing', 'pending', 'pending']) }),
      event({ sessionId, eventId: 'call_fixture_3', eventTimestamp: 2_030, taskProgressMode: 'committed', taskProgress: snapshot(['completed', 'completed', 'executing', 'pending']) }),
      event({ sessionId, eventId: 'call_fixture_4', eventTimestamp: 2_040, taskProgressMode: 'committed', taskProgress: snapshot(['completed', 'completed', 'completed', 'completed']) }),
    ];
    const ended = event({
      sessionId, eventId: 'msg_fixture_idle',
      eventType: 'session.idle', eventTimestamp: 2_050, taskProgress: undefined,
    });

    const delayed = updates.slice(0, 1).concat(ended, updates.slice(1)).reduce<Record<string, TaskProgressSnapshot>>(
      (state, update) => mergeTaskProgressBySession(state, sessionId, update, sessionId),
      {},
    );
    expect(delayed[sessionId]?.steps.map((step) => step.status)).toEqual([
      'completed', 'completed', 'completed', 'completed',
    ]);

    const reopened = taskProgressFromEvents([...updates, ended], sessionId, since);
    expect(reopened.steps.map((step) => step.status)).toEqual([
      'completed', 'completed', 'completed', 'completed',
    ]);
  });

  it('não deriva estados de etapa de eventos de ferramenta; aceita apenas atualizações todowrite', () => {
    const initial = taskProgressFromEvents([event({ taskProgress: [
      { content: 'Inspecionar arquivos', status: 'pending' },
      { content: 'Rodar testes', status: 'pending' },
    ] })], 'ses_alpha');
    const started = mergeTaskProgressBySession({ alpha: initial }, 'alpha', event({
      eventType: 'session.status', activityStatus: 'running', taskProgress: undefined,
    }), 'ses_alpha');
    expect(started.alpha?.steps[0]?.status).toBe('pending');
    const toolStarted = mergeTaskProgressBySession(started, 'alpha', event({
      eventId: 'evt_read', eventType: 'session.next.tool.called', activityId: 'tool:read',
      activityKind: 'tool', activityStatus: 'running', title: 'Inspecionar arquivos', taskProgress: undefined,
    }), 'ses_alpha');
    const toolDone = mergeTaskProgressBySession(toolStarted, 'alpha', event({
      eventId: 'evt_read_done', eventType: 'session.next.tool.success', activityId: 'tool:read',
      activityKind: 'tool', activityStatus: 'completed', title: 'Inspecionar arquivos', taskProgress: undefined,
    }), 'ses_alpha');
    expect(toolDone.alpha?.steps.map((step) => step.status)).toEqual(['pending', 'pending']);
    const nextToolStarted = mergeTaskProgressBySession(toolDone, 'alpha', event({
      eventId: 'evt_tests_started', eventType: 'session.next.tool.called', activityId: 'tool:tests',
      activityKind: 'shell', activityStatus: 'running', title: 'Rodar testes', command: 'npm run tests', taskProgress: undefined,
      eventTimestamp: 4_000,
    }), 'ses_alpha');
    expect(nextToolStarted.alpha?.steps.map((step) => step.status)).toEqual(['pending', 'pending']);

    const failedAttempt = mergeTaskProgressBySession(started, 'alpha', event({
      eventId: 'evt_read_failed', eventType: 'session.next.tool.failed', activityId: 'tool:read-failed',
      activityKind: 'tool', activityStatus: 'failed', title: 'Inspecionar arquivos',
      detail: 'A leitura falhou', taskProgress: undefined,
    }), 'ses_alpha');
    expect(failedAttempt.alpha?.steps[0]?.status).toBe('pending');
    const retry = mergeTaskProgressBySession(failedAttempt, 'alpha', event({
      eventId: 'evt_read_retry', eventType: 'session.next.tool.called', activityId: 'tool:read-retry',
      activityKind: 'tool', activityStatus: 'running', title: 'Inspecionar arquivos',
      eventTimestamp: 5_000, taskProgress: undefined,
    }), 'ses_alpha');
    expect(retry.alpha?.steps[0]?.status).toBe('pending');
  });

  it('não deixa um timestamp posterior de atividade não estruturada descartar o snapshot todowrite da requisição', () => {
    const current = {
      alpha: { steps: [], since: 1_000, updatedAt: 5_000, activeToolSteps: {} },
    };
    const updated = mergeTaskProgressBySession(current, 'alpha', event({
      eventId: 'evt_todo_earlier_than_activity', eventTimestamp: 3_000,
      taskProgressMode: 'committed', taskProgress: [
        { content: 'Verificar diretório', status: 'completed' },
        { content: 'Consultar Git', status: 'pending' },
      ],
    }), 'ses_alpha');
    expect(updated.alpha?.steps.map((step) => step.status)).toEqual(['completed', 'pending']);
    expect(updated.alpha?.updatedAt).toBe(5_000);
    expect(updated.alpha?.taskProgressUpdatedAt).toBe(3_000);
  });

  it('não cria uma etapa genérica a partir do texto, nem a conclui no evento de sucesso', () => {
    const initial = taskProgressFromEvents([], 'ses_alpha', 0, 'Pode verificar o projeto?');
    const running = taskProgressFromEvents([
      event({ eventType: 'session.status', activityStatus: 'running', taskProgress: undefined }),
    ], 'ses_alpha', 0, 'Pode verificar o projeto?');
    const completed = taskProgressFromEvents([
      event({ eventType: 'session.status', activityStatus: 'running', taskProgress: undefined }),
      event({ eventId: 'evt_success', eventType: 'session.idle', eventTimestamp: 3_000, taskProgress: undefined }),
    ], 'ses_alpha', 0, 'Pode verificar o projeto?');
    expect(initial.steps).toEqual([]);
    expect(running.steps).toEqual([]);
    expect(completed.steps).toEqual([]);
    expect(settleTaskProgress(completed, 'succeeded', 'A solicitação foi atendida e concluída.').steps).toEqual([]);
  });

  it('não altera checks estruturados com base na redação do relatório final', () => {
    const progress = taskProgressFromEvents([event({ taskProgress: [
      { content: 'Atualizar o painel Progresso da Tarefa', status: 'pending' },
      { content: 'Executar testes direcionados', status: 'pending' },
    ] })], 'ses_alpha');
    const final = settleTaskProgress(progress, 'succeeded', [
      '## Implementado',
      '- Atualizei o painel Progresso da Tarefa.',
      '## Pendências',
      '- Não executei testes direcionados nesta sessão.',
    ].join('\n'));
    expect(final.steps.map((step) => step.status)).toEqual(['pending', 'pending']);
  });

  it('não deriva falha de etapa a partir do relatório textual', () => {
    const progress = taskProgressFromEvents([event({ taskProgress: [
      { content: 'Validar autenticação OAuth', status: 'pending' },
    ] })], 'ses_alpha');
    const final = settleTaskProgress(progress, 'failed', [
      '## Implementado',
      '- Não foi possível validar autenticação OAuth; a validação falhou.',
    ].join('\n'));
    expect(final.steps[0]?.status).toBe('pending');
  });
});
