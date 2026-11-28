import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createOpenCodeTurnRunner, reconcileOrchestratorTurnFromHistory, recoverLatestOrchestratorAlignment, recoverLatestOrchestratorHistoryFailure, recoverTurnFromHistory } from './ai-orchestrator';
import type { WorkspaceContext } from './workspace-state';

const { send, messages, beginNative, refreshNativeSnapshot, getOperation, snapshot, reconcileNativeResponse, confirmCompletedResponse, markStatus } = vi.hoisted(() => ({
  send: vi.fn(),
  messages: vi.fn(),
  beginNative: vi.fn(),
  refreshNativeSnapshot: vi.fn(),
  getOperation: vi.fn(),
  snapshot: vi.fn(),
  reconcileNativeResponse: vi.fn(),
  confirmCompletedResponse: vi.fn(),
  markStatus: vi.fn(),
}));

vi.mock('./opencode', () => ({ openCode: { send, messages } }));
vi.mock('./task-coordinator', () => ({ taskCoordinator: { instanceId: 'test-instance', beginNative, refreshNativeSnapshot, getOperation, snapshot, reconcileNativeResponse, confirmCompletedResponse, markStatus } }));

describe('createOpenCodeTurnRunner', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    refreshNativeSnapshot.mockResolvedValue(undefined);
    confirmCompletedResponse.mockResolvedValue(undefined);
    getOperation.mockReturnValue(null);
    snapshot.mockReturnValue({ operations: [] });
  });

  it('encaminha supervisor e executor para a sessão fixa e registra cada turno no TaskCoordinator', async () => {
    const operationId = '11111111-1111-4111-8111-111111111111';
    const orchestrationContext = {
      runId: '22222222-2222-4222-8222-222222222222', stageId: 's1_trace', role: 'supervisor' as const, phase: 'supervisorPlanning' as const,
    };
    beginNative.mockResolvedValueOnce({
      operationId, sessionId: 'ses_authorized', agentId: 'plan', orchestratorContext: orchestrationContext,
    });
    send.mockResolvedValue({
      info: { sessionID: 'ses_authorized', parentID: 'msg_user_1', id: 'msg_assistant_1', agent: 'Plan' },
      parts: [{ type: 'text', text: 'Resultado validado.' }],
    });
    const context: WorkspaceContext = {
      instance: 'project', projectId: 'project-1', worktreeId: 'worktree-1', directory: 'C:\\Projects\\authorized',
    };
    const runTurn = createOpenCodeTurnRunner(context);
    const result = await runTurn({
      role: 'supervisor', operationId, orchestrationContext, sessionId: 'ses_authorized', text: 'Planeje a etapa.',
      model: { providerID: 'openai', modelID: 'gpt-test' }, signal: new AbortController().signal,
    });

    expect(result).toBe('Resultado validado.');
    expect(beginNative).toHaveBeenCalledWith(context, expect.objectContaining({
      operationId, sessionId: 'ses_authorized', kind: 'chat', providerId: 'openai', modelId: 'gpt-test', agentId: 'plan',
      orchestratorContext: orchestrationContext,
    }));
    expect(send).toHaveBeenCalledWith(
      context.directory, 'ses_authorized', 'Planeje a etapa.',
      { providerID: 'openai', modelID: 'gpt-test' }, [], null, context.directory,
      operationId, 'test-instance', 'plan',
    );
    expect(confirmCompletedResponse).toHaveBeenCalledOnce();
    expect(confirmCompletedResponse).toHaveBeenCalledWith(context, operationId, 'msg_user_1', 'msg_assistant_1');
    expect(markStatus).not.toHaveBeenCalled();
  });

  it('blocks the OpenCode send when TaskCoordinator did not retain Orchestrator correlation', async () => {
    const operationId = '31111111-1111-4111-8111-111111111111';
    const orchestrationContext = {
      runId: '42222222-2222-4222-8222-222222222222', stageId: 's1_trace', role: 'supervisor' as const, phase: 'supervisorPlanning' as const,
    };
    beginNative.mockResolvedValueOnce({ operationId, sessionId: 'ses_authorized', agentId: 'plan', orchestratorContext: null });
    const context: WorkspaceContext = {
      instance: 'project', projectId: 'project-1', worktreeId: 'worktree-1', directory: 'C:\\Projects\\authorized',
    };

    await expect(createOpenCodeTurnRunner(context)({
      role: 'supervisor', operationId, orchestrationContext,
      sessionId: 'ses_authorized', text: 'Planeje.',
      model: { providerID: 'openai', modelID: 'gpt-test' }, signal: new AbortController().signal,
    })).rejects.toThrow(/TaskCoordinator não confirmou a correlação/);

    expect(send).not.toHaveBeenCalled();
    expect(markStatus).not.toHaveBeenCalled();
  });

  it('falha se o OpenCode responder em sessão diferente e registra falha na operação nativa', async () => {
    getOperation.mockReturnValue({ requestId: null });
    send.mockResolvedValue({
      info: { sessionID: 'ses_other', parentID: 'msg_user_1', id: 'msg_assistant_1' },
      parts: [{ type: 'text', text: 'Não deve ser aceito.' }],
    });
    const context: WorkspaceContext = {
      instance: 'project', projectId: 'project-1', worktreeId: 'worktree-1', directory: 'C:\\Projects\\authorized',
    };
    const runTurn = createOpenCodeTurnRunner(context);
    await expect(runTurn({
      role: 'executor', agentId: 'normandy', sessionId: 'ses_authorized', text: 'Execute.',
      model: { providerID: 'local', modelID: 'normandy-test' }, signal: new AbortController().signal,
    })).rejects.toThrow(/não confirmou a sessão/);
    expect(markStatus).toHaveBeenCalledWith(context, expect.any(String), 'failed', expect.stringMatching(/não confirmou a sessão/));
  });

  it('recusa resposta marcada como build em turno Supervisor e não a recupera do histórico', async () => {
    getOperation.mockReturnValue({ requestId: 'msg_user_1', agentId: 'plan' });
    send.mockResolvedValue({
      info: { sessionID: 'ses_authorized', parentID: 'msg_user_1', id: 'msg_assistant_1', agent: 'build' },
      parts: [{ type: 'text', text: '{"status":"plan_ready"}' }],
    });
    messages.mockResolvedValue([{
      info: { id: 'msg_assistant_1', role: 'assistant', sessionID: 'ses_authorized', parentID: 'msg_user_1', agent: 'build', model: { providerID: 'openai', modelID: 'gpt-test' } },
      parts: [{ type: 'text', text: '{"status":"plan_ready"}' }],
    }]);
    const context: WorkspaceContext = {
      instance: 'project', projectId: 'project-1', worktreeId: 'worktree-1', directory: 'C:\\Projects\\authorized',
    };
    const onCallState = vi.fn();

    await expect(createOpenCodeTurnRunner(context)({
      role: 'supervisor', operationId: 'e7111111-1111-4111-8111-111111111111', onCallState,
      sessionId: 'ses_authorized', text: 'Planeje.',
      model: { providerID: 'openai', modelID: 'gpt-test' }, signal: new AbortController().signal,
    })).rejects.toThrow(/identificou a resposta como agente build; o turno Supervisor solicitou plan/);

    expect(send).toHaveBeenCalledOnce();
    expect(messages).toHaveBeenCalledOnce();
    expect(reconcileNativeResponse).not.toHaveBeenCalled();
    expect(onCallState.mock.calls.some(([state]) => state === 'accepted')).toBe(false);
    expect(markStatus).toHaveBeenCalledWith(context, expect.any(String), 'failed', expect.stringMatching(/identificou a resposta como agente build/));
  });

  it('preserva erro string de beginNative e confirma que o envio ao OpenCode não começou', async () => {
    beginNative.mockRejectedValueOnce('bloqueio nativo original');
    const onCallState = vi.fn();
    const context: WorkspaceContext = {
      instance: 'project', projectId: 'project-1', worktreeId: 'worktree-1', directory: 'C:\\Projects\\authorized',
    };
    const operationId = '11111111-1111-4111-8111-111111111111';

    await expect(createOpenCodeTurnRunner(context)({
      role: 'executor', phase: 'executorExecution', operationId, onCallState,
      agentId: 'normandy', sessionId: 'ses_authorized', text: 'Execute.',
      model: { providerID: 'local', modelID: 'normandy-test' }, signal: new AbortController().signal,
    })).rejects.toMatchObject({
      name: 'OrchestratorTurnError',
      message: 'bloqueio nativo original',
      diagnostic: {
        operationId, requestId: null, assistantMessageId: null, phase: 'executorExecution', failurePoint: 'nativeRegistration',
        state: 'failed', nativeStarted: false, sendAttempted: false, error: 'bloqueio nativo original',
      },
    });

    expect(send).not.toHaveBeenCalled();
    expect(onCallState).toHaveBeenLastCalledWith('failed', null, 'bloqueio nativo original', 'nativeRegistration', false, false, null);
    expect(markStatus).not.toHaveBeenCalled();
  });

  it('recupera uma resposta pública já persistida no histórico após falha de transporte sem reenviar', async () => {
    const requestedModel = { providerID: 'openai', modelID: 'gpt-test' };
    send.mockRejectedValue('erro de transporte após resposta persistida');
    getOperation.mockReturnValue({ requestId: 'msg_user_1' });
    messages.mockResolvedValue([{
      info: { id: 'msg_assistant_1', role: 'assistant', sessionID: 'ses_authorized', parentID: 'msg_user_1', agent: 'Plan', model: requestedModel },
      parts: [{ type: 'text', text: 'Resposta recuperada do histórico.' }],
    }]);
    const context: WorkspaceContext = {
      instance: 'project', projectId: 'project-1', worktreeId: 'worktree-1', directory: 'C:\\Projects\\authorized',
    };
    const outcome = await createOpenCodeTurnRunner(context)({
      role: 'supervisor', sessionId: 'ses_authorized', text: 'Alinhe a tarefa.',
      model: requestedModel, signal: new AbortController().signal,
    }).then((value) => ({ value }), (error: unknown) => ({ error: String(error) }));

    expect(refreshNativeSnapshot).toHaveBeenCalledOnce();
    expect(getOperation).toHaveBeenCalledOnce();
    const historyFixture = await messages.mock.results[0]?.value;
    expect(recoverTurnFromHistory(historyFixture, 'ses_authorized', 'msg_user_1', requestedModel))
      .toEqual({ assistantMessageId: expect.any(String), text: 'Resposta recuperada do histórico.' });
    expect(reconcileNativeResponse).toHaveBeenCalledOnce();
    expect(messages).toHaveBeenCalledWith(context.directory, 'ses_authorized');
    expect(outcome).toEqual({ value: 'Resposta recuperada do histórico.' });
    expect(send).toHaveBeenCalledOnce();
    expect(messages).toHaveBeenCalledWith(context.directory, 'ses_authorized');
    expect(reconcileNativeResponse).toHaveBeenCalledWith(context, expect.any(String), 'msg_user_1');
    expect(markStatus).not.toHaveBeenCalled();
  });

  it('reconcilia pelo histórico apenas quando operação, sessão, RequestId e modelo coincidem', async () => {
    const context: WorkspaceContext = {
      instance: 'project', projectId: 'project-1', worktreeId: 'worktree-1', directory: 'C:\\Projects\\authorized',
    };
    const model = { providerID: 'openai', modelID: 'gpt-test' };
    const operationId = 'edc5cc3d-c32a-476b-9c14-5cc7e6a5b9a9';
    const requestId = 'msg_20a95d2de001YMM34KbjkulBP0';
    refreshNativeSnapshot.mockResolvedValue(undefined);
    getOperation.mockReturnValue({
      operationId, kind: 'chat', sessionId: 'ses_authorized', requestId, agentId: 'plan',
      providerId: model.providerID, modelId: model.modelID, variant: null, status: 'failed',
    });
    messages.mockResolvedValue([{
      info: {
        id: 'msg_assistant_final', role: 'assistant', sessionID: 'ses_authorized', parentID: requestId,
        agent: 'Plan', model, time: { created: 100, completed: 200 },
      },
      parts: [{ type: 'text', text: 'Resposta final já persistida.' }],
    }]);
    reconcileNativeResponse.mockResolvedValue({ operationId, requestId, status: 'completed' });

    await expect(reconcileOrchestratorTurnFromHistory({
      context, operationId, sessionId: 'ses_authorized', requestId, model, expectedAgentId: 'plan',
    })).resolves.toEqual({ assistantMessageId: 'msg_assistant_final', text: 'Resposta final já persistida.' });
    expect(refreshNativeSnapshot).toHaveBeenCalledOnce();
    expect(messages).toHaveBeenCalledWith(context.directory, 'ses_authorized');
    expect(reconcileNativeResponse).toHaveBeenCalledWith(context, operationId, requestId);
    expect(send).not.toHaveBeenCalled();
  });

  it('recusa a recuperação se o RequestId da resposta não for o da operação', async () => {
    const context: WorkspaceContext = {
      instance: 'project', projectId: 'project-1', worktreeId: 'worktree-1', directory: 'C:\\Projects\\authorized',
    };
    const operationId = 'edc5cc3d-c32a-476b-9c14-5cc7e6a5b9a9';
    const requestId = 'msg_20a95d2de001YMM34KbjkulBP0';
    getOperation.mockReturnValue({
      operationId, kind: 'chat', sessionId: 'ses_authorized', requestId: 'msg_other_request',
      providerId: 'openai', modelId: 'gpt-test', variant: null, status: 'failed',
    });

    await expect(reconcileOrchestratorTurnFromHistory({
      context, operationId, sessionId: 'ses_authorized', requestId,
      model: { providerID: 'openai', modelID: 'gpt-test' },
    })).rejects.toThrow(/não corresponde à sessão, RequestId, modelo e estado/);
    expect(messages).not.toHaveBeenCalled();
    expect(reconcileNativeResponse).not.toHaveBeenCalled();
  });

  it('recupera uma falha historyRecovery somente para a etapa, sessão e modelo exatos', async () => {
    const context: WorkspaceContext = {
      instance: 'project', projectId: 'project-1', worktreeId: 'worktree-1', directory: 'C:\\Projects\\authorized',
    };
    const operationId = 'edc5cc3d-c32a-476b-9c14-5cc7e6a5b9a9';
    const requestId = 'msg_20a95d2de001YMM34KbjkulBP0';
    const sessionId = 'ses_df7b07347ffeqnKGAxEVdFjfYn';
    const model = { providerID: 'openai', modelID: 'gpt-6-luna' };
    snapshot.mockReturnValue({ operations: [{
      operationId, kind: 'chat', instance: 'project', projectId: context.projectId, worktreeId: context.worktreeId,
      sessionId, requestId, agentId: 'plan', providerId: model.providerID, modelId: model.modelID, variant: null,
      status: 'failed', error: 'A resposta final pertence a outra sessão ou RequestId.', startedAt: 100,
    }] });
    messages.mockResolvedValue([
      { info: { id: requestId, role: 'user', sessionID: sessionId }, parts: [{ type: 'text', text: 'Planeje somente a etapa a seguir para a Normandy executar.\n\nEtapa: Criar e verificar o resultado de QA\nTarefa autorizada: Atuar somente sobre orchestrator-result.txt.' }] },
       { info: { id: 'msg_20a95d2f8001ChPsMpTKFk6CZn', role: 'assistant', sessionID: sessionId, parentID: requestId, agent: 'Plan', model, time: { completed: 1795473930343 } }, parts: [{ type: 'text', text: 'Resposta pública final do Supervisor.' }] },
    ]);

    await expect(recoverLatestOrchestratorHistoryFailure({
      context, sessionId, supervisorModel: model,
      stages: [{ stageId: 's1', title: 'Criar e verificar o resultado de QA', task: 'Atuar somente sobre orchestrator-result.txt.', acceptanceCriteria: ['Critério exato.'] }],
    })).resolves.toMatchObject({
      operationId, requestId, assistantMessageId: 'msg_20a95d2f8001ChPsMpTKFk6CZn',
      text: 'Resposta pública final do Supervisor.',
      error: 'A resposta final pertence a outra sessão ou RequestId.',
    });
    expect(refreshNativeSnapshot).toHaveBeenCalledOnce();
    expect(messages).toHaveBeenCalledWith(context.directory, sessionId);
    expect(reconcileNativeResponse).not.toHaveBeenCalled();
  });

  it('trata uma operação Supervisor concluída como ausência de falha recuperável', async () => {
    const context: WorkspaceContext = {
      instance: 'project', projectId: 'project-1', worktreeId: 'worktree-1', directory: 'C:\\Projects\\authorized',
    };
    const model = { providerID: 'openai', modelID: 'gpt-test' };
    snapshot.mockReturnValue({ operations: [{
      operationId: 'operation_done', kind: 'chat', instance: 'project', projectId: context.projectId,
      worktreeId: context.worktreeId, sessionId: 'ses_supervisor', requestId: 'msg_user_done', agentId: 'plan',
      providerId: model.providerID, modelId: model.modelID, variant: null,
      status: 'completed', result: { assistantMessageId: 'msg_assistant_done', outcome: 'completed' }, startedAt: 100,
    }] });

    await expect(recoverLatestOrchestratorHistoryFailure({
      context, sessionId: 'ses_supervisor', supervisorModel: model,
      stages: [{ stageId: 's1', title: 'Etapa', task: 'Tarefa', executorAction: 'Tentativa', acceptanceCriteria: ['Critério'] }],
    })).resolves.toBeNull();
    expect(refreshNativeSnapshot).toHaveBeenCalledOnce();
    expect(messages).not.toHaveBeenCalled();
  });

  it('recupera o alinhamento GPT do histórico exato da sessão sem fazer nova chamada', async () => {
    messages.mockResolvedValue([
      { info: { role: 'user', id: 'msg_alignment_user', sessionID: 'ses_authorized' }, parts: [{ type: 'text', text: 'Você é o GPT Supervisor da Normandy. Converse para alinhar escopo.\n\nNova mensagem do usuário:\nTarefa QA fixture.' }] },
      { info: { role: 'assistant', id: 'msg_alignment_assistant', parentID: 'msg_alignment_user', sessionID: 'ses_authorized', agent: 'Plan', model: { providerID: 'openai', modelID: 'gpt-test' } }, parts: [{ type: 'text', text: '{"status":"clarifying","response":"Plano fixture aguardando autorização."}' }] },
    ]);
    const result = await recoverLatestOrchestratorAlignment({
      context: { instance: 'project', projectId: 'project-1', worktreeId: 'worktree-1', directory: 'C:\\Projects\\authorized' },
      sessionId: 'ses_authorized', supervisorModel: { providerID: 'openai', modelID: 'gpt-test' },
    });

    expect(result?.supervisorText).toContain('aguardando autorização');
    expect(result?.alignment).toEqual({ status: 'clarifying', response: 'Plano fixture aguardando autorização.' });
    expect(messages).toHaveBeenCalledWith('C:\\Projects\\authorized', 'ses_authorized');
    expect(send).not.toHaveBeenCalled();
  });

  it('recupera o plano estruturado para revisão sem enviar outra inferência', async () => {
    const supervisorText = JSON.stringify({
      status: 'plan_ready',
      response: 'Plano QA recuperado para revisão.',
      stages: [{
        stageId: 's1', title: 'Etapa QA', task: 'Criar o artefato.',
        acceptanceCriteria: ['Normandy AI Orchestrator QA passed.'],
      }],
    });
    messages.mockResolvedValue([
      { info: { role: 'user', id: 'msg_plan_user', sessionID: 'ses_authorized' }, parts: [{ type: 'text', text: 'Você é o GPT Supervisor da Normandy. Converse para alinhar escopo.\n\nNova mensagem do usuário:\nTarefa QA.' }] },
      { info: { role: 'assistant', id: 'msg_plan_assistant', parentID: 'msg_plan_user', sessionID: 'ses_authorized', agent: 'Plan', model: { providerID: 'openai', modelID: 'gpt-test' } }, parts: [{ type: 'text', text: supervisorText }] },
    ]);

    const result = await recoverLatestOrchestratorAlignment({
      context: { instance: 'project', projectId: 'project-1', worktreeId: 'worktree-1', directory: 'C:\\Projects\\authorized' },
      sessionId: 'ses_authorized', supervisorModel: { providerID: 'openai', modelID: 'gpt-test' },
    });

    expect(result?.alignment).toEqual({
      status: 'plan_ready', response: 'Plano QA recuperado para revisão.',
      stages: [{ stageId: 's1', title: 'Etapa QA', task: 'Criar o artefato.', acceptanceCriteria: ['Normandy AI Orchestrator QA passed.'] }],
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('não recupera como Supervisor um plano cuja resposta persistida identifica build', async () => {
    messages.mockResolvedValue([
      { info: { role: 'user', id: 'msg_user_wrong_agent', sessionID: 'ses_authorized' }, parts: [{ type: 'text', text: 'Você é o GPT Supervisor da Normandy. Converse para alinhar escopo.\n\nNova mensagem do usuário:\nTarefa QA.' }] },
      { info: { role: 'assistant', id: 'msg_assistant_wrong_agent', parentID: 'msg_user_wrong_agent', sessionID: 'ses_authorized', agent: 'build', model: { providerID: 'openai', modelID: 'gpt-test' } }, parts: [{ type: 'text', text: '{"status":"plan_ready"}' }] },
    ]);

    await expect(recoverLatestOrchestratorAlignment({
      context: { instance: 'project', projectId: 'project-1', worktreeId: 'worktree-1', directory: 'C:\\Projects\\authorized' },
      sessionId: 'ses_authorized', supervisorModel: { providerID: 'openai', modelID: 'gpt-test' },
    })).resolves.toBeNull();
    expect(send).not.toHaveBeenCalled();
  });
});
