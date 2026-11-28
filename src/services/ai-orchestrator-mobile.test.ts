import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMobileOrchestratorDependencies, orchestratorMobileApprovalTimeoutMs, publishQaCallLimitApprovalForDisplay, QA_MOBILE_APPROVAL_TIMEOUT_MS, runAuthorizedOrchestratorPlan, type OrchestratorStage, type OrchestratorTurn } from './ai-orchestrator';

const { publish, take, cancel, current, bridgeStatus } = vi.hoisted(() => ({
  publish: vi.fn(),
  take: vi.fn(),
  cancel: vi.fn(),
  current: vi.fn(),
  bridgeStatus: vi.fn(async () => ({ running: true, pairedDevices: [{ deviceId: 'device_fixture', expiresAtUnixMs: Date.now() + 60_000 }] })),
}));
vi.mock('./mobile-bridge', () => ({
  mobileBridge: {
    publishOrchestratorApproval: publish,
    takeOrchestratorApproval: take,
    currentOrchestratorApproval: current,
    cancelOrchestratorApproval: cancel,
    status: bridgeStatus,
  },
}));

const stage: OrchestratorStage = {
  stageId: 'stage_1', title: 'Etapa 1', task: 'Tarefa delimitada.',
  executorAction: 'Execute somente a tentativa fixture e relate o resultado.',
  acceptanceCriteria: ['Fixture correto.'],
};

describe('createMobileOrchestratorDependencies', () => {
  afterEach(() => vi.useRealTimers());

  beforeEach(() => {
    vi.resetAllMocks();
    cancel.mockResolvedValue(true);
    take.mockResolvedValue(null);
    current.mockResolvedValue(null);
    bridgeStatus.mockResolvedValue({
      running: true,
      pairedDevices: [{ deviceId: 'device_fixture', expiresAtUnixMs: Date.now() + 60_000 }],
    });
  });

  it('publica relatório por etapa e só retorna aprovação após decisão correlacionada', async () => {
    take.mockResolvedValueOnce(null).mockResolvedValue({
      approvalId: '11111111-1111-4111-8111-111111111111',
      runId: '22222222-2222-4222-8222-222222222222',
      stageId: 'stage_1', action: 'approve', instruction: null,
    });
    const deps = createMobileOrchestratorDependencies(vi.fn(async () => 'fixture'));
    const result = await deps.waitForApproval({
      runId: '22222222-2222-4222-8222-222222222222', stage, summary: 'Relatório e testes fixture.',
      calls: 3, elapsedMs: 1000, signal: new AbortController().signal,
    });

    expect(result).toEqual({
      decision: 'approve', approvalId: '11111111-1111-4111-8111-111111111111', confirmed: true,
    });
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({
      runId: '22222222-2222-4222-8222-222222222222', stageId: 'stage_1', kind: 'stageReview', callsUsed: 3,
    }));
  });

  it('redige tokens e caminhos locais do resumo que será enviado ao telefone', async () => {
    take.mockResolvedValueOnce(null).mockResolvedValue({
      approvalId: '11111111-1111-4111-8111-111111111111',
      runId: '22222222-2222-4222-8222-222222222222', stageId: 'stage_1', action: 'approve', instruction: null,
    });
    const deps = createMobileOrchestratorDependencies(vi.fn(async () => 'fixture'));
    await deps.waitForApproval({
      runId: '22222222-2222-4222-8222-222222222222', stage,
      summary: 'Bearer secret-token sk-abcdefghijklmnopqrstuvwxyz C:\\Users\\Private\\project',
      calls: 3, elapsedMs: 1000, signal: new AbortController().signal,
    });
    const card = publish.mock.calls[0]?.[0];
    expect(card.summary).not.toContain('secret-token');
    expect(card.summary).not.toContain('sk-abcdefghijklmnopqrstuvwxyz');
    expect(card.summary).not.toContain('C:\\Users\\Private');
  });

  it('mapeia Continuar do celular ao único grant de mais cinco chamadas', async () => {
    take.mockResolvedValueOnce(null).mockResolvedValue({
      approvalId: '11111111-1111-4111-8111-111111111111',
      runId: '22222222-2222-4222-8222-222222222222',
      stageId: 'stage_1', action: 'continue', instruction: null,
    });
    const deps = createMobileOrchestratorDependencies(vi.fn(async () => 'fixture'));
    const result = await deps.resolveCallLimit?.({
      runId: '22222222-2222-4222-8222-222222222222', stage, calls: 5, elapsedMs: 5000,
      pendingCorrection: 'Corrigir validação.', executorReport: 'Arquivo alterado.',
      supervisorEvaluation: 'O teste precisa corrigir um caso.', signal: new AbortController().signal,
    });

    expect(result).toEqual({
      decision: 'continue', approvalId: '11111111-1111-4111-8111-111111111111', confirmed: true,
    });
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({ kind: 'callLimit', callsUsed: 5 }));
  });

  it('não registra pausa como decisão do usuário quando não há confirmação móvel', async () => {
    bridgeStatus.mockResolvedValue({ running: false, pairedDevices: [] });
    const deps = createMobileOrchestratorDependencies(vi.fn(async () => 'fixture'));
    const result = await deps.waitForApproval({
      runId: '22222222-2222-4222-8222-222222222222', stage, summary: 'Aguardando confirmação.',
      calls: 2, elapsedMs: 1000, signal: new AbortController().signal,
    });

    expect(result).toEqual({ decision: 'pause', confirmed: false });
    expect(take).toHaveBeenCalledOnce();
  });

  it('falha com timeout se o IPC da decisão móvel ficar pendente', async () => {
    vi.useFakeTimers();
    take.mockImplementation(() => new Promise(() => undefined));
    const deps = createMobileOrchestratorDependencies(vi.fn(async () => 'fixture'));
    const operation = deps.waitForApproval({
      runId: '22222222-2222-4222-8222-222222222222', stage,
      summary: 'Aguardando confirmação.', calls: 5, elapsedMs: 1000,
      signal: new AbortController().signal,
    });
    const rejection = expect(operation).rejects.toThrow(/decisão móvel excedeu 10 segundos/);
    await vi.advanceTimersByTimeAsync(10_000);
    await rejection;
    expect(publish).not.toHaveBeenCalled();
  });

  it('usa dois minutos somente em desenvolvimento e mantém o limite de produção de trinta minutos', () => {
    expect(QA_MOBILE_APPROVAL_TIMEOUT_MS).toBe(120_000);
    expect(orchestratorMobileApprovalTimeoutMs(true)).toBe(120_000);
    expect(orchestratorMobileApprovalTimeoutMs(false)).toBe(30 * 60 * 1_000);
  });

  it('publica o cartão de exibição QA sem ler/consumir decisão ou iniciar retomada', async () => {
    const publishQaApproval = publishQaCallLimitApprovalForDisplay({
      runId: '22222222-2222-4222-8222-222222222222', stage,
      approvalId: '11111111-1111-4111-8111-111111111111', calls: 5, elapsedMs: 1000,
    });
    await publishQaApproval;

    expect(publish).toHaveBeenCalledWith(expect.objectContaining({
      runId: '22222222-2222-4222-8222-222222222222',
      stageId: 'stage_1',
      approvalId: '11111111-1111-4111-8111-111111111111',
      kind: 'callLimit', callsUsed: 5,
      summary: expect.stringContaining('A resposta móvel não será consumida'),
    }));
    expect(take).not.toHaveBeenCalled();
  });

  it('simula execução sequencial e impede a etapa seguinte quando o celular pausa', async () => {
    let decisions = 0;
    const seen = new Set<string>();
    take.mockImplementation(async (approvalId: string, runId: string, stageId: string) => {
      if (!seen.has(approvalId)) { seen.add(approvalId); return null; }
      return {
        approvalId, runId, stageId,
        action: ++decisions === 1 ? 'approve' as const : 'pause' as const,
        instruction: null,
      };
    });
    const outputs = [
      'Execução 1.', '{"decision":"approved","summary":"Critério 1 verificado.","criteria":[{"criterion":"Fixture correto.","passed":true,"evidence":"Fixture 1."}]}',
      'Execução 2.', '{"decision":"approved","summary":"Critério 2 verificado.","criteria":[{"criterion":"Fixture correto.","passed":true,"evidence":"Fixture 2."}]}',
    ];
    const runTurn = vi.fn(async (turn: OrchestratorTurn) => {
      turn.onCallState?.('completed', `msg_user_${turn.operationId}`, null, null, true, true, `msg_assistant_${turn.operationId}`);
      return outputs.shift() ?? 'resultado fixture';
    });
    const result = await runAuthorizedOrchestratorPlan({
      runId: '22222222-2222-4222-8222-222222222222', sessionId: 'ses_executor_fixture', supervisorSessionId: 'ses_supervisor_fixture', approvedPlanSummary: 'Plano aprovado.', startAuthorized: true,
      stages: [stage, { ...stage, stageId: 'stage_2', title: 'Etapa 2' }],
      supervisorModel: { providerID: 'openai', modelID: 'gpt-fixture' },
      executorModel: { providerID: 'executor', modelID: 'model-fixture' }, executorAgentId: 'normandy',
    }, createMobileOrchestratorDependencies(runTurn));

    expect(result, JSON.stringify(result)).toMatchObject({ status: 'paused' });
    expect(result.completedStages.map((item) => item.stageId)).toEqual(['stage_1']);
    expect(runTurn).toHaveBeenCalledTimes(4);
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it('aplica Revisar do celular como correção na mesma etapa, obtém nova avaliação e exige nova aprovação', async () => {
    let decisions = 0;
    const seen = new Set<string>();
    take.mockImplementation(async (approvalId: string, runId: string, stageId: string) => {
      if (!seen.has(approvalId)) { seen.add(approvalId); return null; }
      const actionNumber = ++decisions;
      return {
        approvalId, runId, stageId,
        action: actionNumber === 1 ? 'revise' as const : 'approve' as const,
        instruction: actionNumber === 1 ? 'Inclua evidência do caso limite.' : null,
      };
    });
    const outputs = [
      'Execução inicial.',
      '{"decision":"approved","summary":"Critério inicial confirmado.","criteria":[{"criterion":"Fixture correto.","passed":true,"evidence":"Teste inicial."}]}',
      'Correção aplicada; teste do caso limite executado.',
      '{"decision":"approved","summary":"Revisão do usuário atendida.","criteria":[{"criterion":"Fixture correto.","passed":true,"evidence":"Teste do caso limite passou."}]}',
    ];
    const runTurn = vi.fn(async (turn: OrchestratorTurn) => {
      turn.onCallState?.('completed', `msg_user_${turn.operationId}`, null, null, true, true, `msg_assistant_${turn.operationId}`);
      return outputs.shift() ?? 'resultado fixture';
    });
    const result = await runAuthorizedOrchestratorPlan({
      runId: '22222222-2222-4222-8222-222222222222', sessionId: 'ses_executor_fixture', supervisorSessionId: 'ses_supervisor_fixture', approvedPlanSummary: 'Plano aprovado.', startAuthorized: true,
      stages: [stage], supervisorModel: { providerID: 'openai', modelID: 'gpt-fixture' },
      executorModel: { providerID: 'executor', modelID: 'model-fixture' }, executorAgentId: 'normandy',
    }, createMobileOrchestratorDependencies(runTurn));

    expect(result.status).toBe('completed');
    expect(result.completedStages[0]).toMatchObject({ corrections: 1, calls: 4, status: 'approved' });
    expect(runTurn).toHaveBeenCalledTimes(4);
    expect(publish).toHaveBeenCalledTimes(2);
  });
});
