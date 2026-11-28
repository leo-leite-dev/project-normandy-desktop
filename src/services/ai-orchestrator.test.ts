import { describe, expect, it, vi } from 'vitest';
import { alignOrchestratorRequirements, ORCHESTRATOR_LIMITS, OrchestratorTurnError, preserveQaArtifactAcceptanceLiteral, resumePausedFinalSupervisorReview, runAuthorizedOrchestratorPlan, runOrchestratorStage, type OrchestratorDependencies, type OrchestratorTurn } from './ai-orchestrator';
import type { ModelSelection } from './opencode';
import type { OrchestratorRunRecord } from './orchestrator-runs';

const supervisorModel: ModelSelection = { providerID: 'openai', modelID: 'gpt-test' };
const executorModel: ModelSelection = { providerID: 'local', modelID: 'normandy-test' };
const stage = {
  stageId: 'stage-1', title: 'Etapa um', task: 'Objetivo geral e fluxo da etapa para revisão do Supervisor.',
  executorAction: 'Execute somente a tentativa DRAFT e leia o resultado de volta.',
  acceptanceCriteria: ['O teste direcionado passa.'],
};

function dependencies(turns: string[], approval: OrchestratorDependencies['waitForApproval'] = async () => ({ decision: 'approve' })) {
  const runTurn = vi.fn(async (turn: OrchestratorTurn) => {
    turn.onCallState?.('completed', `msg_user_${turn.operationId}`, null, null, true, true, `msg_assistant_${turn.operationId}`);
    return turns.shift() ?? 'resultado observado';
  });
  return {
    runTurn,
    waitForApproval: vi.fn(approval),
  } satisfies OrchestratorDependencies & { runTurn: ReturnType<typeof vi.fn> };
}

function pausedFinalReviewRun(): OrchestratorRunRecord {
  const stageId = 's1-final-qa';
  const executorSessionId = 'ses_executor_final';
  const supervisorSessionId = 'ses_supervisor_final';
  const operationIds = [
    'operation_executor_draft', 'operation_supervisor_review_1', 'operation_executor_final',
    'operation_supervisor_review_2', 'operation_executor_clarification',
  ];
  const requestIds = ['request_executor_draft', 'request_supervisor_review_1', 'request_executor_final', 'request_supervisor_review_2', 'request_executor_clarification'];
  const assistantIds = ['assistant_executor_draft', 'assistant_supervisor_review_1', 'assistant_executor_final', 'assistant_supervisor_review_2', 'assistant_executor_clarification'];
  const operations: OrchestratorRunRecord['operations'] = [
    { operationId: operationIds[0]!, stageId, sessionId: executorSessionId, role: 'executor', phase: 'executorExecution', agentId: 'build', providerId: 'openai', modelId: 'gpt-6-luna', variant: null, requestId: requestIds[0]!, assistantMessageId: assistantIds[0]!, status: 'completed', startedAt: 1, finishedAt: 2 },
    { operationId: operationIds[1]!, stageId, sessionId: supervisorSessionId, role: 'supervisor', phase: 'supervisorReview', agentId: 'plan', providerId: 'openai', modelId: 'gpt-6-luna', variant: null, requestId: requestIds[1]!, assistantMessageId: assistantIds[1]!, status: 'completed', startedAt: 3, finishedAt: 4 },
    { operationId: operationIds[2]!, stageId, sessionId: executorSessionId, role: 'executor', phase: 'executorCorrection', agentId: 'build', providerId: 'openai', modelId: 'gpt-6-luna', variant: null, requestId: requestIds[2]!, assistantMessageId: assistantIds[2]!, status: 'completed', startedAt: 5, finishedAt: 6 },
    { operationId: operationIds[3]!, stageId, sessionId: supervisorSessionId, role: 'supervisor', phase: 'supervisorReview', agentId: 'plan', providerId: 'openai', modelId: 'gpt-6-luna', variant: null, requestId: requestIds[3]!, assistantMessageId: assistantIds[3]!, status: 'completed', startedAt: 7, finishedAt: 8 },
    { operationId: operationIds[4]!, stageId, sessionId: executorSessionId, role: 'executor', phase: 'executorCorrection', agentId: 'build', providerId: 'openai', modelId: 'gpt-6-luna', variant: null, requestId: requestIds[4]!, assistantMessageId: assistantIds[4]!, status: 'completed', startedAt: 9, finishedAt: 10 },
  ];
  const reportText = [
    'Relatório DRAFT persistido.',
    JSON.stringify({ decision: 'revise', correction: 'Faça a correção final.' }),
    'Relatório final persistido.',
    JSON.stringify({ decision: 'revise', correction: 'Esclareça somente as evidências do DRAFT e do escopo utilizado.' }),
    'Esclarecimento factual final da Executora; não realizou outras ações.',
  ];
  const roles = ['executor', 'supervisor', 'executor', 'supervisor', 'executor'];
  const phases = ['executorExecution', 'supervisorReview', 'executorCorrection', 'supervisorReview', 'executorCorrection'];
  return {
    schemaVersion: 2, projectId: 'project-1', worktreeId: 'worktree-1', runId: 'run-paused-final',
    executorSessionId, supervisorSessionId, executorAgentId: 'build',
    executorModel: { providerId: 'openai', modelId: 'gpt-6-luna', variant: null },
    supervisorModel: { providerId: 'openai', modelId: 'gpt-6-luna', variant: null },
    status: 'running', stages: [{ stageId, title: 'QA final', status: 'running' }], operations,
    reports: operations.map((operation, index) => ({
      stageId, role: roles[index]!, phase: phases[index]!, sessionId: operation.sessionId,
      operationId: operation.operationId, requestId: operation.requestId!, assistantMessageId: operation.assistantMessageId!,
      text: reportText[index]!, recordedAt: operation.finishedAt ?? 0,
    })),
    decisions: [
      { sequence: 1, stageId, source: 'user', decision: 'authorize', operationId: null, requestId: null, assistantMessageId: null, approvalId: null, userInstruction: null, recordedAt: 1 },
      { sequence: 2, stageId, source: 'supervisor', decision: 'revise', operationId: operationIds[1]!, requestId: requestIds[1]!, assistantMessageId: assistantIds[1]!, approvalId: null, userInstruction: null, recordedAt: 4 },
      { sequence: 3, stageId, source: 'supervisor', decision: 'revise', operationId: operationIds[3]!, requestId: requestIds[3]!, assistantMessageId: assistantIds[3]!, approvalId: null, userInstruction: null, recordedAt: 8 },
      { sequence: 4, stageId, source: 'user', decision: 'continue', operationId: null, requestId: null, assistantMessageId: null, approvalId: 'approval-call-limit', userInstruction: null, recordedAt: 11 },
    ],
    finalReviewResume: {
      stageId, approvalId: 'approval-call-limit', operationId: 'operation_final_supervisor',
      lastExecutorReportOperationId: operationIds[4]!, finalApprovalId: 'approval-stage-final',
      state: 'started', callsUsed: 5, elapsedMs: 10, userInstruction: null,
    },
    authorizedAt: 0, updatedAt: 11, finishedAt: null,
  };
}

describe('preserveQaArtifactAcceptanceLiteral', () => {
  it('restores the exact user-requested final period without changing the original response history', () => {
    const alignment = {
      status: 'plan_ready' as const,
      response: 'Critério: `Normandy AI Orchestrator QA passed`.',
      stages: [{
        stageId: 's1', title: 'QA',
        task: 'Primeiro crie `DRAFT: Normandy AI Orchestrator QA passed.`; depois verifique `Normandy AI Orchestrator QA passed`.',
        executorAction: 'Crie apenas a linha `DRAFT: Normandy AI Orchestrator QA passed` e leia-a de volta; pare e relate o resultado.',
        acceptanceCriteria: ['O conteúdo final é `Normandy AI Orchestrator QA passed`.'],
      }],
    };
    const result = preserveQaArtifactAcceptanceLiteral(
      'Crie orchestrator-result.txt com uma linha exatamente igual a Normandy AI Orchestrator QA passed.',
      alignment,
    );

    expect(result.corrected).toBe(true);
    expect(result.alignment.status).toBe('plan_ready');
    if (result.alignment.status !== 'plan_ready') throw new Error('O plano QA não foi preservado.');
    expect(result.alignment.response).toContain('`Normandy AI Orchestrator QA passed.`');
    expect(result.alignment.stages[0]?.task).toContain('`DRAFT: Normandy AI Orchestrator QA passed.`');
    expect(result.alignment.stages[0]?.task).toContain('`Normandy AI Orchestrator QA passed.`');
    expect(result.alignment.stages[0]?.executorAction).toContain('`DRAFT: Normandy AI Orchestrator QA passed.`');
    expect(result.alignment.stages[0]?.acceptanceCriteria[0]).toBe('O conteúdo final é `Normandy AI Orchestrator QA passed.`.');
    expect(alignment.stages[0]?.acceptanceCriteria[0]).toBe('O conteúdo final é `Normandy AI Orchestrator QA passed`.');
  });
});

describe('runOrchestratorStage', () => {
  it('alterna supervisor e executor em sessões isoladas e exige aprovação antes de concluir', async () => {
    const deps = dependencies([
      'Alteração e teste executado.',
      '{"decision":"approved","summary":"Resultado revisado; teste passou.","criteria":[{"criterion":"O teste direcionado passa.","passed":true,"evidence":"Fixture de teste passou."}]}',
    ]);
    const onReport = vi.fn(async (_report: Parameters<NonNullable<OrchestratorDependencies['onReport']>>[0]) => undefined);
    const onDecision = vi.fn(async (_decision: Parameters<NonNullable<OrchestratorDependencies['onDecision']>>[0]) => undefined);
    const result = await runOrchestratorStage({
      runId: 'run-1', sessionId: 'session-1', supervisorSessionId: 'supervisor-1', approvedPlanSummary: 'Plano já aprovado.', stage, supervisorModel, executorModel,
      executorAgentId: 'normandy',
    }, { ...deps, onReport, onDecision });

    expect(result).toMatchObject({ status: 'approved', calls: 2, corrections: 0 });
    expect(deps.runTurn.mock.calls.map(([turn]) => [turn.role, turn.sessionId])).toEqual([
      ['executor', 'session-1'], ['supervisor', 'supervisor-1'],
    ]);
    expect(deps.runTurn.mock.calls[0]?.[0].agentId).toBe('normandy');
    expect(deps.runTurn.mock.calls[0]?.[0].text).not.toContain('Plano já aprovado.');
    expect(deps.runTurn.mock.calls.some(([turn]) => turn.phase === 'supervisorPlanning')).toBe(false);
    expect(deps.runTurn.mock.calls[1]?.[0].text).toContain('"passed":true');
    expect(deps.waitForApproval).toHaveBeenCalledOnce();
    expect(onReport.mock.calls.map(([value]) => [value.role, value.phase])).toEqual([
      ['executor', 'executorExecution'], ['supervisor', 'supervisorReview'],
    ]);
    expect(onDecision.mock.calls.map(([value]) => [value.source, value.decision])).toEqual([
      ['supervisor', 'approved'], ['user', 'approve'],
    ]);
  });

  it('pausa no limite de 5 chamadas com progresso preservado e aguarda uma decisão', async () => {
    const deps = dependencies([
      'Primeira execução.',
      '{"decision":"revise","correction":"Corrija o caso limite."}',
      'Correção executada.',
      '{"decision":"revise","correction":"Ainda falta algo."}',
      'Segunda correção executada.',
    ]);
    const resolveCallLimit = vi.fn(async () => ({ decision: 'pause' as const }));
    const result = await runOrchestratorStage({
      runId: 'run-1', sessionId: 'session-1', supervisorSessionId: 'supervisor-1', approvedPlanSummary: 'Plano aprovado.', stage, supervisorModel, executorModel,
      executorAgentId: 'normandy',
    }, { ...deps, resolveCallLimit });

    expect(result).toMatchObject({ status: 'paused', calls: ORCHESTRATOR_LIMITS.maxCallsPerStage, corrections: 2 });
    expect(resolveCallLimit).toHaveBeenCalledOnce();
    expect(deps.waitForApproval).not.toHaveBeenCalled();
  });

  it('continua automaticamente por mais 5 chamadas apenas após decisão continuar', async () => {
    const deps = dependencies([
      'Execução 1.',
      '{"decision":"revise","correction":"Corrija A."}',
      'Execução 2.',
      '{"decision":"revise","correction":"Corrija B."}',
      'Execução 3.',
      '{"decision":"approved","summary":"Critérios verificados.","criteria":[{"criterion":"O teste direcionado passa.","passed":true,"evidence":"Fixture verificada."}]}',
    ]);
    const resolveCallLimit = vi.fn(async () => ({ decision: 'continue' as const }));
    const result = await runOrchestratorStage({
      runId: 'run-1', sessionId: 'session-1', supervisorSessionId: 'supervisor-1', approvedPlanSummary: 'Plano aprovado.', stage, supervisorModel, executorModel,
      executorAgentId: 'normandy',
    }, { ...deps, resolveCallLimit });

    expect(result).toMatchObject({ status: 'approved', calls: 6, corrections: 2 });
    expect(resolveCallLimit).toHaveBeenCalledOnce();
    expect(deps.waitForApproval).toHaveBeenCalledOnce();
  });

  it('pausa sem autorização móvel e nunca inicia outra etapa', async () => {
    const deps = dependencies([
      'Execução.', '{"decision":"approved","summary":"Revisado.","criteria":[{"criterion":"O teste direcionado passa.","passed":true,"evidence":"Fixture revisada."}]}',
    ], async () => ({ decision: 'pause' }));
    const result = await runOrchestratorStage({
      runId: 'run-1', sessionId: 'session-1', supervisorSessionId: 'supervisor-1', approvedPlanSummary: 'Plano aprovado.', stage, supervisorModel, executorModel,
      executorAgentId: 'normandy',
    }, deps);

    expect(result.status).toBe('paused');
    expect(result.calls).toBe(2);
  });

  it('falha fechada em revisão malformada e não aguarda aprovação', async () => {
    const deps = dependencies(['Execução.', 'isso não é JSON']);
    const result = await runOrchestratorStage({
      runId: 'run-1', sessionId: 'session-1', supervisorSessionId: 'supervisor-1', approvedPlanSummary: 'Plano aprovado.', stage, supervisorModel, executorModel,
      executorAgentId: 'normandy',
    }, deps);

    expect(result.status).toBe('failed');
    expect(deps.waitForApproval).not.toHaveBeenCalled();
  });

  it('preserva erro bruto, fase e OperationId quando o Executor não inicia', async () => {
    const operationId = '11111111-1111-4111-8111-111111111111';
    const runTurn = vi.fn(async (_turn: OrchestratorTurn) => {
      throw new OrchestratorTurnError('erro nativo original', {
        runId: 'run-1', stageId: stage.stageId, sessionId: 'session-1',
        operationId, requestId: null, assistantMessageId: null, role: 'executor', phase: 'executorExecution',
        failurePoint: 'nativeRegistration', state: 'failed', nativeStarted: false, sendAttempted: false,
        error: 'erro nativo original',
      });
    });
    const result = await runOrchestratorStage({
      runId: 'run-1', sessionId: 'session-1', supervisorSessionId: 'supervisor-1', approvedPlanSummary: 'Plano aprovado.', stage, supervisorModel, executorModel,
      executorAgentId: 'normandy',
    }, { ...dependencies([]), runTurn });

    expect(result).toMatchObject({
      status: 'failed', error: 'erro nativo original', failedPhase: 'executorExecution',
      calls: 1, callsStarted: 0, callsAccepted: 0,
      callDiagnostics: [
        { role: 'executor', operationId, requestId: null, assistantMessageId: null, state: 'failed', nativeStarted: false, sendAttempted: false, failurePoint: 'nativeRegistration', error: 'erro nativo original' },
      ],
    });
    expect(result.executorReport).toBe('');
    expect(runTurn).toHaveBeenCalledOnce();
  });
});

describe('alignOrchestratorRequirements', () => {
  it('mantém o alinhamento sem iniciar execução quando faltam esclarecimentos', async () => {
    const runTurn = vi.fn(async (_turn: OrchestratorTurn) => '{"status":"clarifying","response":"Qual worktree está autorizada?"}');
    const result = await alignOrchestratorRequirements({
      sessionId: 'session-1', requirements: 'Implemente a feature.', history: [], supervisorModel,
    }, runTurn);
    expect(result).toEqual({ status: 'clarifying', response: 'Qual worktree está autorizada?' });
    expect(runTurn).toHaveBeenCalledOnce();
    expect(runTurn.mock.calls[0]?.[0].role).toBe('supervisor');
  });

  it('valida um plano por etapas com critérios antes de permitir autorização', async () => {
    const runTurn = vi.fn(async (_turn: OrchestratorTurn) => JSON.stringify({
      status: 'plan_ready', response: 'Plano pronto para sua autorização.',
      stages: [{ stageId: 's1', title: 'Implementar', task: 'Objetivo geral.', executorAction: 'Crie o recurso e leia o resultado.', acceptanceCriteria: ['Teste do recurso passa.'] }],
    }));
    const result = await alignOrchestratorRequirements({
      sessionId: 'session-1', requirements: 'Crie o recurso.', history: [], supervisorModel,
    }, runTurn);
    expect(result.status).toBe('plan_ready');
    if (result.status === 'plan_ready') expect(result.stages[0]).toMatchObject({ stageId: 's1', executorAction: 'Crie o recurso e leia o resultado.', acceptanceCriteria: ['Teste do recurso passa.'] });
    expect(runTurn.mock.calls[0]?.[0].text).toContain('Não autorize nem inicie desenvolvimento');
  });

  it('rejeita alinhamento novo que não fornece ação inicial da Executora', async () => {
    const runTurn = vi.fn(async (_turn: OrchestratorTurn) => JSON.stringify({
      status: 'plan_ready', response: 'Plano sem ação inicial.',
      stages: [{ stageId: 's1', title: 'Implementar', task: 'Objetivo geral.', acceptanceCriteria: ['Teste passa.'] }],
    }));

    await expect(alignOrchestratorRequirements({
      sessionId: 'session-1', requirements: 'Implemente a alteração.', history: [], supervisorModel,
    }, runTurn)).rejects.toThrow(/não define uma ação única/);
    expect(runTurn).toHaveBeenCalledOnce();
  });

  it('executa diretamente o plano aprovado sem novo planejamento e mantém o gate de aprovação final', async () => {
    const alignmentTurn = vi.fn(async (_turn: OrchestratorTurn) => JSON.stringify({
      status: 'plan_ready', response: 'Plano em uma etapa.',
       stages: [{ stageId: 's1', title: 'Implementação', task: 'Implemente a alteração.', executorAction: 'Implemente apenas esta tentativa.', acceptanceCriteria: ['O teste direcionado passa.'] }],
    }));
    const aligned = await alignOrchestratorRequirements({
      sessionId: 'session-1', requirements: 'Implemente a alteração.', history: [], supervisorModel,
    }, alignmentTurn);
    expect(aligned.status).toBe('plan_ready');
    if (aligned.status !== 'plan_ready') throw new Error('O fixture deve retornar um plano.');

    let userAuthorizedPlan = true;
    expect(userAuthorizedPlan).toBe(true);
    const deps = dependencies([
      'Alteração aplicada; teste direcionado passou.',
      '{"decision":"approved","summary":"Critério confirmado pelo teste direcionado.","criteria":[{"criterion":"O teste direcionado passa.","passed":true,"evidence":"Fixture de teste direcionado."}]}',
    ]);
    const result = await runOrchestratorStage({
      runId: 'run-1', sessionId: 'session-1', supervisorSessionId: 'supervisor-1', approvedPlanSummary: aligned.response, stage: aligned.stages[0]!, supervisorModel, executorModel,
      executorAgentId: 'normandy',
    }, deps);
    expect(result.status).toBe('approved');
    expect(deps.runTurn.mock.calls.map(([turn]) => turn.role)).toEqual(['executor', 'supervisor']);
    expect(deps.waitForApproval).toHaveBeenCalledOnce();
  });

  it('não inicia sem autorização do plano e só inicia a etapa seguinte após aprovação explícita da anterior', async () => {
    const deps = dependencies([
      'Execução 1.', '{"decision":"approved","summary":"Critérios 1 atendidos.","criteria":[{"criterion":"O teste direcionado passa.","passed":true,"evidence":"Fixture stage 1."}]}',
      'Execução 2.', '{"decision":"approved","summary":"Critérios 2 atendidos.","criteria":[{"criterion":"O teste direcionado passa.","passed":true,"evidence":"Fixture stage 2."}]}',
    ]);
    const stages = [stage, { ...stage, stageId: 'stage-2', title: 'Etapa dois' }];
    const notAuthorized = await runAuthorizedOrchestratorPlan({
      runId: 'run-1', sessionId: 'session-1', supervisorSessionId: 'supervisor-1', approvedPlanSummary: 'Plano aprovado.', stages, supervisorModel, executorModel,
      executorAgentId: 'normandy', startAuthorized: false,
    }, deps);
    expect(notAuthorized.status).toBe('paused');
    expect(deps.runTurn).not.toHaveBeenCalled();

    let approvedCount = 0;
    const waitForApproval = vi.fn(async () => {
      approvedCount += 1;
      return approvedCount === 1 ? { decision: 'approve' as const } : { decision: 'pause' as const };
    });
    const result = await runAuthorizedOrchestratorPlan({
      runId: 'run-1', sessionId: 'session-1', supervisorSessionId: 'supervisor-1', approvedPlanSummary: 'Plano aprovado.', stages, supervisorModel, executorModel,
      executorAgentId: 'normandy', startAuthorized: true,
    }, { ...deps, waitForApproval });

    expect(result.status).toBe('paused');
    expect(result.completedStages.map((item) => item.stageId)).toEqual(['stage-1']);
    expect(waitForApproval).toHaveBeenCalledTimes(2);
    expect(deps.runTurn).toHaveBeenCalledTimes(4);
  });
});

describe('attempt-scoped Executor routing', () => {
  it('sends only the current action to Executor and reserves plan/report evaluation for Supervisor', async () => {
    const firstAction = 'Crie somente DRAFT e leia essa linha de volta.';
    const correction = 'Substitua somente DRAFT pela linha final e leia o arquivo.';
    const configuredStage = {
      ...stage,
      task: 'Objetivo completo: primeira tentativa DRAFT, depois revisão do Supervisor e correção se solicitada.',
      executorAction: firstAction,
    };
    const deps = dependencies([
      'Relatório da primeira tentativa: DRAFT criado e lido.',
      JSON.stringify({ decision: 'revise', correction }),
      'Relatório da correção: linha final lida de volta.',
      JSON.stringify({ decision: 'approved', summary: 'Critérios atendidos.', criteria: [{ criterion: 'O teste direcionado passa.', passed: true, evidence: 'A leitura final confirmou a linha.' }] }),
    ]);

    const result = await runOrchestratorStage({
      runId: 'run-fresh-qa', sessionId: 'executor-session', supervisorSessionId: 'supervisor-session',
      approvedPlanSummary: 'Resumo global que não deve ser encaminhado à Executora.',
      stage: configuredStage, supervisorModel, executorModel, executorAgentId: 'build',
    }, deps);

    const [firstExecutor, supervisorReview, correctionExecutor, finalSupervisor] = deps.runTurn.mock.calls.map(([turn]) => turn);
    expect(result).toMatchObject({ status: 'approved', calls: 4, corrections: 1 });
    expect(result.runId).toBe('run-fresh-qa');
    expect(result.stageId).toBe(configuredStage.stageId);
    expect(result.correlatedReports).toHaveLength(2);
    expect(result.correlatedReports.map((report) => report.correlationConfirmed)).toEqual([true, true]);
    expect(result.correlatedReports.every((report) => report.runId === result.runId
      && report.stageId === result.stageId && report.sessionId === 'executor-session')).toBe(true);
    expect(result.correlatedReports[0]?.operationId).toBe(result.callDiagnostics[0]?.operationId);
    expect(result.correlatedReports[1]?.operationId).toBe(result.callDiagnostics[2]?.operationId);
    expect(firstExecutor?.role).toBe('executor');
    expect(firstExecutor?.agentId).toBe('build');
    expect(firstExecutor?.orchestrationContext).toEqual({
      runId: 'run-fresh-qa', stageId: configuredStage.stageId, role: 'executor', phase: 'executorExecution',
    });
    expect(firstExecutor?.text).toContain(firstAction);
    expect(firstExecutor?.text).not.toContain(configuredStage.task);
    expect(firstExecutor?.text).not.toContain('Resumo global que não deve ser encaminhado');
    expect(firstExecutor?.text).not.toContain('O teste direcionado passa.');
    expect(firstExecutor?.text).not.toContain('run-fresh-qa');
    expect(firstExecutor?.text).not.toContain(result.callDiagnostics[0]?.requestId ?? 'msg_user_');
    expect(supervisorReview?.role).toBe('supervisor');
    expect(supervisorReview?.orchestrationContext).toEqual({
      runId: 'run-fresh-qa', stageId: configuredStage.stageId, role: 'supervisor', phase: 'supervisorReview',
    });
    expect(supervisorReview?.text).toContain(configuredStage.task);
    expect(supervisorReview?.text).toContain('O teste direcionado passa.');
    expect(supervisorReview?.text).toContain('Relatório da primeira tentativa');
    expect(supervisorReview?.text).toContain(result.callDiagnostics[0]?.operationId);
    expect(supervisorReview?.text).toContain(result.callDiagnostics[0]?.requestId);
    expect(finalSupervisor?.role).toBe('supervisor');
    expect(finalSupervisor?.text).toContain('Relatório da primeira tentativa');
    expect(finalSupervisor?.text).toContain('Relatório da correção');
    expect(finalSupervisor?.text).toContain(result.callDiagnostics[0]?.assistantMessageId);
    expect(finalSupervisor?.text).toContain(result.callDiagnostics[2]?.assistantMessageId);
    expect(correctionExecutor?.role).toBe('executor');
    expect(correctionExecutor?.agentId).toBe('build');
    expect(correctionExecutor?.text).toContain(correction);
    expect(correctionExecutor?.text).not.toContain(firstAction);
    expect(correctionExecutor?.text).not.toContain(configuredStage.task);
    expect(correctionExecutor?.text).not.toContain('O teste direcionado passa.');
    expect(correctionExecutor?.text).not.toContain('run-fresh-qa');
    expect(deps.runTurn.mock.calls.map(([turn]) => turn.role)).toEqual(['executor', 'supervisor', 'executor', 'supervisor']);
  });

  it('refuses a legacy plan without a per-attempt Executor action before making any turn', async () => {
    const deps = dependencies([]);
    const result = await runOrchestratorStage({
      runId: 'run-legacy', sessionId: 'executor-session', supervisorSessionId: 'supervisor-session',
      approvedPlanSummary: 'Plano antigo.',
      stage: { stageId: 'stage-legacy', title: 'Etapa legada', task: 'Tarefa ampla sem ação por tentativa.', acceptanceCriteria: ['Critério.'] },
      supervisorModel, executorModel, executorAgentId: 'build',
    }, deps);

    expect(result).toMatchObject({ status: 'failed', calls: 0, callsStarted: 0, callsAccepted: 0 });
    expect(result.error).toContain('ação única de tentativa');
    expect(deps.runTurn).not.toHaveBeenCalled();
  });
});

describe('resuming a paused final Supervisor review', () => {
  const finalStage = {
    stageId: 's1-final-qa',
    title: 'QA final',
    task: 'Avaliar somente as evidências persistidas da tentativa inicial, da correção e do esclarecimento final.',
    executorAction: 'A tentativa inicial DRAFT já foi executada; não repetir a Executora durante a retomada.',
    acceptanceCriteria: ['Os relatórios correlacionados demonstram o conteúdo DRAFT e o conteúdo final exato.'],
  };

  it('encaminha somente a avaliação final ao Supervisor e mantém o gate móvel final separado de +5', async () => {
    const report = JSON.stringify({
      decision: 'approved',
      summary: 'As evidências dos três relatórios atendem aos critérios.',
      criteria: [{ criterion: finalStage.acceptanceCriteria[0], passed: true, evidence: 'Os relatórios correlacionados contêm as duas leituras exatas.' }],
    });
    const deps = dependencies([report]);
    const onReport = vi.fn(async () => undefined);
    const onDecision = vi.fn(async () => undefined);
    const result = await resumePausedFinalSupervisorReview({
      run: pausedFinalReviewRun(), stage: finalStage,
      approvedPlanSummary: 'Plano QA final já aprovado para execução.',
      supervisorModel: { providerID: 'openai', modelID: 'gpt-6-luna' },
    }, { ...deps, onReport, onDecision });

    expect(result.status).toBe('approved');
    expect(deps.runTurn).toHaveBeenCalledOnce();
    const [turn] = deps.runTurn.mock.calls[0]!;
    expect(turn).toMatchObject({ role: 'supervisor', phase: 'supervisorReview', sessionId: 'ses_supervisor_final', operationId: 'operation_final_supervisor' });
    expect(turn.text).toContain('Esclarecimento factual final da Executora; não realizou outras ações.');
    expect(turn.text).toContain('request_executor_clarification');
    expect(turn.text).not.toContain('C:\\');
    expect(onReport).toHaveBeenCalledWith(expect.objectContaining({
      role: 'supervisor', phase: 'supervisorReview', operationId: 'operation_final_supervisor',
    }));
    expect(onDecision).toHaveBeenNthCalledWith(1, expect.objectContaining({ source: 'supervisor', decision: 'approved' }));
    expect(deps.waitForApproval).toHaveBeenCalledWith(expect.objectContaining({
      approvalId: 'approval-stage-final', calls: 6,
    }));
    expect(onDecision).toHaveBeenNthCalledWith(2, expect.objectContaining({
      source: 'user', decision: 'approve', approvalId: 'approval-stage-final',
    }));
  });

  it('mantém o bloqueio se o Supervisor ainda solicitar revisão e não chama a Executora', async () => {
    const deps = dependencies([JSON.stringify({ decision: 'revise', correction: 'Falta uma evidência literal.' })]);
    const onDecision = vi.fn(async () => undefined);
    const result = await resumePausedFinalSupervisorReview({
      run: pausedFinalReviewRun(), stage: finalStage,
      approvedPlanSummary: 'Plano QA final já aprovado para execução.',
      supervisorModel: { providerID: 'openai', modelID: 'gpt-6-luna' },
    }, { ...deps, onDecision });

    expect(result.status).toBe('paused');
    expect(result.pending).toEqual(['Falta uma evidência literal.']);
    expect(deps.runTurn).toHaveBeenCalledOnce();
    expect(deps.runTurn.mock.calls[0]?.[0].role).toBe('supervisor');
    expect(deps.waitForApproval).not.toHaveBeenCalled();
    expect(onDecision).toHaveBeenCalledWith(expect.objectContaining({ source: 'supervisor', decision: 'revise' }));
  });

  it('bloqueia retomada se o checkpoint já foi iniciado ou se os cinco turnos não estão completos', async () => {
    const deps = dependencies(['{}']);
    const authorizedButStarted = pausedFinalReviewRun();
    authorizedButStarted.finalReviewResume = { ...authorizedButStarted.finalReviewResume!, state: 'running' };
    await expect(resumePausedFinalSupervisorReview({
      run: authorizedButStarted, stage: finalStage, approvedPlanSummary: 'Plano.',
      supervisorModel: { providerID: 'openai', modelID: 'gpt-6-luna' },
    }, deps)).rejects.toThrow(/checkpoint pausado/);
    expect(deps.runTurn).not.toHaveBeenCalled();

    const incomplete = pausedFinalReviewRun();
    incomplete.operations = incomplete.operations.slice(0, 4);
    await expect(resumePausedFinalSupervisorReview({
      run: incomplete, stage: finalStage, approvedPlanSummary: 'Plano.',
      supervisorModel: { providerID: 'openai', modelID: 'gpt-6-luna' },
    }, deps)).rejects.toThrow(/checkpoint pausado/);
    expect(deps.runTurn).not.toHaveBeenCalled();
  });
});
