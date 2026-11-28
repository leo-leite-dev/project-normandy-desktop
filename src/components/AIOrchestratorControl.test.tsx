// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AIOrchestratorControl } from './AIOrchestratorControl';
import type { WorkspaceContext } from '../services/workspace-state';
import type { Provider } from '../services/opencode';

const { align, runPlan, resumeFinalReview, mobileDependencies, publishQaApproval, runner, bridgeStatus, currentApproval, cancelApproval, saveModels, createSession, renameSession, restoreSessionSelection, recover, recoverHistoryFailure, reconcile, loadModels, beginRun, listRuns, prepareResume, decideCallLimit, claimResume, recordRunReport, decideRun, finishRun } = vi.hoisted(() => ({
  align: vi.fn(), runPlan: vi.fn(), runner: vi.fn(), bridgeStatus: vi.fn(), saveModels: vi.fn(), reconcile: vi.fn(), recoverHistoryFailure: vi.fn(),
  createSession: vi.fn(), renameSession: vi.fn(), restoreSessionSelection: vi.fn(), recover: vi.fn(), loadModels: vi.fn(),
  resumeFinalReview: vi.fn(), mobileDependencies: vi.fn(), publishQaApproval: vi.fn(), currentApproval: vi.fn(), cancelApproval: vi.fn(),
  beginRun: vi.fn(), listRuns: vi.fn(), prepareResume: vi.fn(), decideCallLimit: vi.fn(), claimResume: vi.fn(),
  recordRunReport: vi.fn(), decideRun: vi.fn(), finishRun: vi.fn(),
}));
vi.mock('../services/ai-orchestrator', async (importOriginal) => ({
  ...await importOriginal<typeof import('../services/ai-orchestrator')>(),
  alignOrchestratorRequirements: align,
  createMobileOrchestratorDependencies: mobileDependencies,
  createOpenCodeTurnRunner: runner,
  publishQaCallLimitApprovalForDisplay: publishQaApproval,
  resumePausedFinalSupervisorReview: resumeFinalReview,
  recoverLatestOrchestratorAlignment: recover,
  recoverLatestOrchestratorHistoryFailure: recoverHistoryFailure,
  reconcileOrchestratorTurnFromHistory: reconcile,
  runAuthorizedOrchestratorPlan: runPlan,
}));
vi.mock('../services/ai-orchestrator-models', () => ({
  loadOrchestratorModelAssignments: loadModels,
  saveOrchestratorModelAssignments: saveModels,
  validateOrchestratorModelSelection: vi.fn((selection) => selection),
}));
vi.mock('../services/mobile-bridge', () => ({ mobileBridge: {
  status: bridgeStatus, currentOrchestratorApproval: currentApproval, cancelOrchestratorApproval: cancelApproval,
} }));
vi.mock('../services/opencode', () => ({ openCode: { createSession, renameSession, restoreProjectSessionSelection: restoreSessionSelection } }));
vi.mock('../services/orchestrator-runs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/orchestrator-runs')>();
  return {
    ...actual,
    orchestratorRuns: {
      begin: beginRun, list: listRuns, prepareFinalReviewResume: prepareResume, decideFinalReviewCallLimit: decideCallLimit,
      claimFinalReviewResume: claimResume, report: recordRunReport, decide: decideRun, finish: finishRun,
    },
  };
});

const context: WorkspaceContext = {
  instance: 'project', projectId: 'project-1', worktreeId: 'worktree-1', directory: 'C:\\project',
};
const providers: Provider[] = [
  { id: 'openai', name: 'OpenAI', models: { gpt: { id: 'gpt', name: 'GPT fixture', capabilities: { input: { text: true }, output: { text: true } } } } },
  { id: 'normandy', name: 'Normandy', models: { executor: { id: 'executor', name: 'Executor fixture', capabilities: { input: { text: true }, output: { text: true } } } } },
];

function pausedReviewRun() {
  const stageId = 's1';
  const operations = [
    ['executor', 'executorExecution'], ['supervisor', 'supervisorReview'], ['executor', 'executorCorrection'],
    ['supervisor', 'supervisorReview'], ['executor', 'executorCorrection'],
  ].map(([role, phase], index) => ({
    operationId: `operation-${index + 1}`, stageId, sessionId: role === 'executor' ? 'ses_fixture' : 'ses_supervisor_fixture',
    role, phase, agentId: role === 'executor' ? 'normandy' : 'plan', providerId: role === 'executor' ? 'normandy' : 'openai',
    modelId: role === 'executor' ? 'executor' : 'gpt', variant: null, requestId: `request-${index + 1}`,
    assistantMessageId: `message-${index + 1}`, status: 'completed', startedAt: index + 1, finishedAt: index + 2,
  }));
  return {
    schemaVersion: 2, projectId: 'project-1', worktreeId: 'worktree-1', runId: 'run-resume-fixture',
    executorSessionId: 'ses_fixture', supervisorSessionId: 'ses_supervisor_fixture', executorAgentId: 'normandy',
    executorModel: { providerId: 'normandy', modelId: 'executor', variant: null },
    supervisorModel: { providerId: 'openai', modelId: 'gpt', variant: null }, status: 'paused',
    stages: [{ stageId, title: 'Etapa QA', status: 'running' }], operations,
    reports: [
      { stageId, role: 'supervisor', phase: 'supervisorReview', sessionId: 'ses_supervisor_fixture', operationId: 'operation-4', requestId: 'request-4', assistantMessageId: 'message-4', text: '{"decision":"revise","correction":"Esclarecer o resultado."}', recordedAt: 10 },
      { stageId, role: 'executor', phase: 'executorCorrection', sessionId: 'ses_fixture', operationId: 'operation-5', requestId: 'request-5', assistantMessageId: 'message-5', text: 'Esclarecimento factual final.', recordedAt: 20 },
    ],
    decisions: [{ sequence: 1, stageId, source: 'supervisor', decision: 'revise', operationId: 'operation-4', requestId: 'request-4', assistantMessageId: 'message-4', approvalId: null, recordedAt: 11 }],
    finalReviewResume: null, authorizedAt: 1, updatedAt: 20, finishedAt: null,
  };
}

describe('AIOrchestratorControl', () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    bridgeStatus.mockResolvedValue({ running: true, pairedDevices: [{ deviceId: 'device_fixture', expiresAtUnixMs: Date.now() + 60_000 }] });
    createSession.mockResolvedValue({ id: 'ses_supervisor_fixture' });
    renameSession.mockResolvedValue({ id: 'ses_supervisor_fixture' });
    restoreSessionSelection.mockResolvedValue(undefined);
    recover.mockResolvedValue(null);
    recoverHistoryFailure.mockResolvedValue(null);
    reconcile.mockResolvedValue({ assistantMessageId: 'msg_assistant_final', text: 'Resposta final recuperada.' });
    loadModels.mockReturnValue({ supervisor: null, executor: null, supervisorSessionId: null });
    runner.mockReturnValue(vi.fn());
    currentApproval.mockResolvedValue(null);
    cancelApproval.mockResolvedValue(true);
    publishQaApproval.mockResolvedValue(undefined);
    mobileDependencies.mockReturnValue({
      resolveCallLimit: vi.fn(async (input: { approvalId: string }) => ({ decision: 'continue', approvalId: input.approvalId, confirmed: true })),
      waitForApproval: vi.fn(async (input: { approvalId?: string }) => ({ decision: 'approve', approvalId: input.approvalId, confirmed: true })),
    });
    resumeFinalReview.mockResolvedValue({
      runId: 'run-resume-fixture', stageId: 's1', executorSessionId: 'ses_fixture', supervisorSessionId: 'ses_supervisor_fixture',
      status: 'approved', summary: 'Aprovado.', executorReport: 'Esclarecimento factual final.', supervisorEvaluation: 'Aprovado.',
      pending: [], calls: 6, callsStarted: 6, callsAccepted: 6, corrections: 2, failedPhase: null,
      callDiagnostics: [], correlatedReports: [],
    });
    align.mockResolvedValue({ status: 'plan_ready', response: 'Plano fixture pronto.', stages: [{ stageId: 's1', title: 'Etapa 1', task: 'Tarefa', acceptanceCriteria: ['Teste passa'] }] });
    runPlan.mockResolvedValue({ status: 'completed', completedStages: [], currentStageResult: null, recommendation: 'Concluído.' });
    const savedRun = {
      schemaVersion: 1, projectId: 'project-1', worktreeId: 'worktree-1', runId: 'run-fixture',
      executorSessionId: 'ses_fixture', supervisorSessionId: 'ses_supervisor_fixture', executorAgentId: 'normandy',
      executorModel: { providerId: 'normandy', modelId: 'executor', variant: null },
      supervisorModel: { providerId: 'openai', modelId: 'gpt', variant: null }, status: 'authorized',
      stages: [], operations: [], reports: [], decisions: [], authorizedAt: 1, updatedAt: 1, finishedAt: null,
    };
    beginRun.mockResolvedValue(savedRun);
    listRuns.mockResolvedValue([]);
    recordRunReport.mockResolvedValue(savedRun);
    decideRun.mockResolvedValue(savedRun);
    prepareResume.mockImplementation(async (_context, input) => ({
      ...pausedReviewRun(),
      finalReviewResume: {
        stageId: input.stageId, approvalId: input.approvalId, operationId: input.operationId,
        lastExecutorReportOperationId: 'operation-5', finalApprovalId: input.finalApprovalId,
        state: 'awaitingApproval', callsUsed: 5, elapsedMs: 1000, userInstruction: null,
      },
    }));
    decideCallLimit.mockImplementation(async () => {
      const prepared = await prepareResume.mock.results.at(-1)?.value;
      return { ...await prepared, status: 'running', finalReviewResume: { ...(await prepared).finalReviewResume, state: 'authorized' } };
    });
    claimResume.mockImplementation(async () => {
      const authorized = await decideCallLimit.mock.results.at(-1)?.value;
      return { ...await authorized, status: 'running', finalReviewResume: { ...(await authorized).finalReviewResume, state: 'started' } };
    });
    finishRun.mockResolvedValue({ ...savedRun, status: 'completed' });
  });

  it('configura papéis separadamente, alinha sem executar e só inicia após clique de autorização', async () => {
    render(<AIOrchestratorControl context={context} sessionId="ses_fixture" executorAgentId="normandy" providers={providers} connectedProviderIds={['openai', 'normandy']} currentModel={{ providerID: 'normandy', modelID: 'executor' }} enabled />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir AI Orchestrator' }));
    await waitFor(() => expect(bridgeStatus).toHaveBeenCalledOnce());
    fireEvent.change(screen.getByLabelText('GPT Supervisor'), { target: { value: 'openai::gpt' } });
    fireEvent.change(screen.getByLabelText('Normandy Executora'), { target: { value: 'normandy::executor' } });
    fireEvent.change(screen.getByLabelText('Requisitos'), { target: { value: 'Implemente e teste.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Conversar com Supervisor' }));
    await screen.findAllByText('Plano fixture pronto.');
    expect(runPlan).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Autorizar plano e iniciar' }));
    await waitFor(() => expect(runPlan).toHaveBeenCalledWith(expect.objectContaining({
      supervisorModel: { providerID: 'openai', modelID: 'gpt' },
      executorModel: { providerID: 'normandy', modelID: 'executor' },
      supervisorSessionId: 'ses_supervisor_fixture',
      approvedPlanSummary: 'Plano fixture pronto.',
      startAuthorized: true,
    }), expect.any(Object)));
    expect(createSession).toHaveBeenCalledWith(context.directory);
    expect(saveModels).toHaveBeenCalledTimes(3);
  });

  it('retoma somente a revisão final após aprovação móvel de +5 e reivindicação de uso único', async () => {
    const pausedRun = pausedReviewRun();
    const stage = {
      stageId: 's1', title: 'Etapa QA', task: 'Avaliar as evidências persistidas.',
      executorAction: 'Não repetir a Executora.', acceptanceCriteria: ['Evidências suficientes.'],
    };
    loadModels.mockReturnValue({
      supervisor: { providerID: 'openai', modelID: 'gpt' },
      executor: { providerID: 'normandy', modelID: 'executor' },
      supervisorSessionId: 'ses_supervisor_fixture',
    });
    listRuns.mockResolvedValue([pausedRun]);
    recover.mockResolvedValue({
      userText: 'Plano já aprovado.', supervisorText: 'Plano QA.',
      alignment: { status: 'plan_ready', response: 'Plano persistido.', stages: [stage] },
    });
    finishRun.mockImplementation(async (_context, runId, status) => ({ ...pausedRun, runId, status }));

    render(<AIOrchestratorControl context={context} sessionId="ses_fixture" executorAgentId="normandy" providers={providers} connectedProviderIds={['openai', 'normandy']} currentModel={{ providerID: 'normandy', modelID: 'executor' }} enabled />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir AI Orchestrator' }));
    const resume = await screen.findByRole('button', { name: 'Retomar avaliação final do Supervisor' });
    fireEvent.click(resume);

    await waitFor(() => expect(resumeFinalReview).toHaveBeenCalledOnce());
    expect(prepareResume).toHaveBeenCalledWith(context, expect.objectContaining({
      runId: pausedRun.runId, stageId: 's1',
    }));
    expect(decideCallLimit).toHaveBeenCalledWith(context, expect.objectContaining({
      runId: pausedRun.runId, decision: 'continue',
    }));
    expect(claimResume).toHaveBeenCalledWith(context, expect.objectContaining({
      runId: pausedRun.runId, stageId: 's1',
    }));
    expect(resumeFinalReview.mock.calls[0]?.[0]).toMatchObject({
      run: { runId: pausedRun.runId, finalReviewResume: { state: 'started' } },
      stage: { stageId: 's1' }, approvedPlanSummary: 'Plano persistido.',
    });
    expect(runPlan).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toContain('Plano concluído após avaliação do Supervisor');
  });

  it('exibe pedido móvel de QA, informa espera no Desktop e cancela sem gravar grant ou retomar', async () => {
    const pausedRun = {
      ...pausedReviewRun(),
      finalReviewResume: {
        stageId: 's1', approvalId: 'approval-call-limit', operationId: 'operation-final',
        lastExecutorReportOperationId: 'operation-5', finalApprovalId: 'approval-stage-final',
        state: 'awaitingApproval', callsUsed: 5, elapsedMs: 1000, userInstruction: null,
      },
    };
    loadModels.mockReturnValue({
      supervisor: { providerID: 'openai', modelID: 'gpt' },
      executor: { providerID: 'normandy', modelID: 'executor' },
      supervisorSessionId: 'ses_supervisor_fixture',
    });
    listRuns.mockResolvedValue([pausedRun]);
    recover.mockResolvedValue({
      userText: 'Plano já aprovado.', supervisorText: 'Plano QA.',
      alignment: {
        status: 'plan_ready', response: 'Plano persistido.',
        stages: [{ stageId: 's1', title: 'Etapa QA', task: 'Avaliar evidências.', executorAction: 'Não repetir a Executora.', acceptanceCriteria: ['Evidências suficientes.'] }],
      },
    });
    let expireApproval: (() => void) | null = null;
    const originalSetTimeout = window.setTimeout.bind(window);
    const timerSpy = vi.spyOn(window, 'setTimeout').mockImplementation(((callback: TimerHandler, timeout?: number, ...args: unknown[]) => {
      if (timeout === 120_000 && typeof callback === 'function') {
        expireApproval = () => callback(...args);
        return 42;
      }
      return originalSetTimeout(callback, timeout, ...args);
    }) as typeof window.setTimeout);

    render(<AIOrchestratorControl context={context} sessionId="ses_fixture" executorAgentId="normandy" providers={providers} connectedProviderIds={['openai', 'normandy']} currentModel={{ providerID: 'normandy', modelID: 'executor' }} enabled />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir AI Orchestrator' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Exibir solicitação +5 no Mobile Bridge (QA)' }));

    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Aguardando aprovação móvel +5'));
    expect(screen.getByRole('button', { name: /Solicitação móvel QA/ })).toBeTruthy();
    expect(publishQaApproval).toHaveBeenCalledWith(expect.objectContaining({
      runId: pausedRun.runId, stage: expect.objectContaining({ stageId: 's1' }),
      approvalId: 'approval-call-limit', calls: 5,
    }));
    expect(resumeFinalReview).not.toHaveBeenCalled();
    expect(claimResume).not.toHaveBeenCalled();
    expect(decideCallLimit).not.toHaveBeenCalled();

    await act(async () => { expireApproval?.(); await Promise.resolve(); });
    await waitFor(() => expect(cancelApproval).toHaveBeenCalledWith('approval-call-limit', pausedRun.runId, 's1'));
    expect(screen.getByRole('status').textContent).toContain('expirou e foi cancelada');
    expect(resumeFinalReview).not.toHaveBeenCalled();
    timerSpy.mockRestore();
  });

  it('libera o loading quando o IPC de checkpoint excede o prazo e bloqueia nova tentativa até recarregar', async () => {
    const pausedRun = pausedReviewRun();
    loadModels.mockReturnValue({
      supervisor: { providerID: 'openai', modelID: 'gpt' },
      executor: { providerID: 'normandy', modelID: 'executor' },
      supervisorSessionId: 'ses_supervisor_fixture',
    });
    listRuns.mockResolvedValue([pausedRun]);
    recover.mockResolvedValue({
      userText: 'Plano já aprovado.', supervisorText: 'Plano QA.',
      alignment: {
        status: 'plan_ready', response: 'Plano persistido.',
        stages: [{ stageId: 's1', title: 'Etapa QA', task: 'Avaliar evidências.', executorAction: 'Não repetir a Executora.', acceptanceCriteria: ['Evidências suficientes.'] }],
      },
    });
    prepareResume.mockRejectedValue(new Error('A chamada nativa opencode_orchestrator_run_final_review_prepare excedeu 15 segundos; o resultado ainda não foi confirmado.'));

    render(<AIOrchestratorControl context={context} sessionId="ses_fixture" executorAgentId="normandy" providers={providers} connectedProviderIds={['openai', 'normandy']} currentModel={{ providerID: 'normandy', modelID: 'executor' }} enabled />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir AI Orchestrator' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Retomar avaliação final do Supervisor' }));

    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('o resultado ainda não foi confirmado'));
    expect(screen.getByRole('status').textContent).toContain('nenhuma nova tentativa será liberada');
    expect(screen.queryByRole('button', { name: 'Retomada em andamento…' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retomar avaliação final do Supervisor' })).toBeNull();
    expect(resumeFinalReview).not.toHaveBeenCalled();
    expect(runPlan).not.toHaveBeenCalled();
  });

  it.each([
    { bridge: { running: false, pairedDevices: [] }, reason: 'Mobile Bridge está desligado' },
    { bridge: { running: true, pairedDevices: [] }, reason: 'não há celular pareado' },
  ])('responde ao clique com o impedimento do Mobile Bridge e não inicia o plano', async ({ bridge, reason }) => {
    bridgeStatus.mockResolvedValue(bridge);
    loadModels.mockReturnValue({
      supervisor: { providerID: 'openai', modelID: 'gpt' },
      executor: { providerID: 'normandy', modelID: 'executor' },
      supervisorSessionId: 'ses_supervisor_fixture',
    });
    render(<AIOrchestratorControl context={context} sessionId="ses_fixture" executorAgentId="normandy" providers={providers} connectedProviderIds={['openai', 'normandy']} currentModel={{ providerID: 'normandy', modelID: 'executor' }} enabled />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir AI Orchestrator' }));
    await waitFor(() => expect(bridgeStatus).toHaveBeenCalledOnce());
    fireEvent.change(screen.getByLabelText('Requisitos'), { target: { value: 'Tarefa de teste.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Conversar com Supervisor' }));
    await screen.findAllByText('Plano fixture pronto.');

    const authorize = screen.getByRole('button', { name: 'Autorizar plano e iniciar' }) as HTMLButtonElement;
    expect(authorize.disabled).toBe(false);
    fireEvent.click(authorize);
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain(reason));
    expect(screen.getByRole('button', { name: 'Autorizar plano e iniciar' })).toBeTruthy();
    expect(runPlan).not.toHaveBeenCalled();
    expect(bridgeStatus).toHaveBeenCalledTimes(2);
  });

  it('preserves the Bridge block when a delayed history-recovery check completes afterward', async () => {
    loadModels.mockReturnValue({
      supervisor: { providerID: 'openai', modelID: 'gpt' },
      executor: { providerID: 'normandy', modelID: 'executor' },
      supervisorSessionId: 'ses_supervisor_fixture',
    });
    bridgeStatus.mockResolvedValue({ running: false, pairedDevices: [{ deviceId: 'device_fixture', expiresAtUnixMs: Date.now() + 60_000 }] });
    recover.mockResolvedValue({
      userText: 'Novo plano de teste QA.',
      supervisorText: 'Plano encontrado para revisão.',
      alignment: {
        status: 'plan_ready', response: 'Plano fixture recuperado.',
        stages: [{ stageId: 's1', title: 'Etapa QA', task: 'Tarefa QA.', executorAction: 'Somente tentativa fixture.', acceptanceCriteria: ['Teste fixture passa.'] }],
      },
    });
    let rejectRecovery: ((reason: Error) => void) | null = null;
    recoverHistoryFailure.mockImplementationOnce(() => new Promise((_, reject) => { rejectRecovery = reject; }));

    render(<AIOrchestratorControl context={context} sessionId="ses_fixture" executorAgentId="normandy" providers={providers} connectedProviderIds={['openai', 'normandy']} currentModel={{ providerID: 'normandy', modelID: 'executor' }} enabled />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir AI Orchestrator' }));
    await screen.findByText('Etapa QA');
    await waitFor(() => expect(recoverHistoryFailure).toHaveBeenCalledOnce());

    fireEvent.click(screen.getByRole('button', { name: 'Autorizar plano e iniciar' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Mobile Bridge está desligado'));

    await act(async () => {
      rejectRecovery?.(new Error('Nenhuma operação corresponde ao modelo do Supervisor nesta sessão.'));
      await Promise.resolve();
    });

    expect(screen.getByRole('status').textContent).toContain('Plano não iniciado: o Mobile Bridge está desligado');
    expect(screen.getByRole('status').textContent).not.toContain('consulta somente leitura');
    expect(runPlan).not.toHaveBeenCalled();
  });

  it('restaura um plano plan_ready do histórico e mantém o gate de autorização sem nova inferência', async () => {
    loadModels.mockReturnValue({
      supervisor: { providerID: 'openai', modelID: 'gpt' },
      executor: { providerID: 'normandy', modelID: 'executor' },
      supervisorSessionId: 'ses_supervisor_fixture',
    });
    recover.mockResolvedValue({
      userText: 'Criar orchestrator-result.txt com uma linha exatamente igual a Normandy AI Orchestrator QA passed.',
      supervisorText: 'Critério recebido: `Normandy AI Orchestrator QA passed`.',
      alignment: {
        status: 'plan_ready', response: 'Plano recuperado para aprovação: `Normandy AI Orchestrator QA passed`.',
        stages: [{ stageId: 's1', title: 'Etapa recuperada', task: 'Criar arquivo QA e validar `Normandy AI Orchestrator QA passed`.', acceptanceCriteria: ['Conteúdo final igual a `Normandy AI Orchestrator QA passed`.'] }],
      },
    });
    render(<AIOrchestratorControl context={context} sessionId="ses_fixture" executorAgentId="normandy" providers={providers} connectedProviderIds={['openai', 'normandy']} currentModel={{ providerID: 'normandy', modelID: 'executor' }} enabled />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir AI Orchestrator' }));

    expect(await screen.findByText(/Plano recuperado para aprovação:/)).toBeTruthy();
    expect(screen.getByText('Etapa recuperada')).toBeTruthy();
    expect(screen.getByText('Critérios: Conteúdo final igual a `Normandy AI Orchestrator QA passed.`.')).toBeTruthy();
    expect(recoverHistoryFailure).toHaveBeenCalledOnce();
    expect((screen.getByRole('button', { name: 'Autorizar plano e iniciar' }) as HTMLButtonElement).disabled).toBe(false);
    expect(align).not.toHaveBeenCalled();
    expect(runPlan).not.toHaveBeenCalled();
    expect(screen.getByText('Critério recebido: `Normandy AI Orchestrator QA passed`.')).toBeTruthy();
  });

  it('expande operações, relatórios e decisões persistidos sem truncar seus IDs ou textos', async () => {
    const persistedRun = {
      schemaVersion: 1, projectId: 'project-1', worktreeId: 'worktree-1', runId: 'run-interrupted-fixture',
      executorSessionId: 'ses_executor_fixture', supervisorSessionId: 'ses_supervisor_fixture', executorAgentId: 'build',
      executorModel: { providerId: 'openai', modelId: 'gpt-6-luna', variant: null },
      supervisorModel: { providerId: 'openai', modelId: 'gpt-6-luna', variant: null },
      status: 'interrupted', stages: [{ stageId: 'stage-persisted', title: 'S1 final QA', status: 'interrupted' }],
      operations: [{
        operationId: 'operation-persisted', stageId: 'stage-persisted', sessionId: 'ses_executor_fixture',
        role: 'executor', phase: 'executorExecution', agentId: 'build', providerId: 'openai', modelId: 'gpt-6-luna',
        variant: null, requestId: null, assistantMessageId: null, status: 'interrupted', startedAt: 1_700_000_000_000,
        finishedAt: null,
      }],
      reports: [{
        stageId: 'stage-persisted', role: 'executor', phase: 'executorExecution', sessionId: 'ses_executor_fixture',
        operationId: 'operation-persisted', requestId: 'request-persisted', assistantMessageId: 'assistant-persisted',
        text: 'Relatório íntegro da primeira tentativa.\nLinha seguinte preservada.', recordedAt: 1_700_000_001_000,
      }],
      decisions: [{
        sequence: 1, stageId: 'stage-persisted', source: 'user', decision: 'authorize', operationId: null,
        requestId: null, assistantMessageId: null, approvalId: null, recordedAt: 1_700_000_002_000,
      }],
      authorizedAt: 1_700_000_000_000, updatedAt: 1_700_000_002_000, finishedAt: 1_700_000_002_000,
    };
    loadModels.mockReturnValue({
      supervisor: { providerID: 'openai', modelID: 'gpt' },
      executor: { providerID: 'normandy', modelID: 'executor' },
      supervisorSessionId: 'ses_supervisor_fixture',
    });
    listRuns.mockResolvedValue([persistedRun]);

    render(<AIOrchestratorControl context={context} sessionId="ses_fixture" executorAgentId="build" providers={providers} connectedProviderIds={['openai', 'normandy']} currentModel={{ providerID: 'normandy', modelID: 'executor' }} enabled />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir AI Orchestrator' }));
    await screen.findByText('Estado recuperado: interrupted');

    const operations = screen.getByText('Operações (1)').closest('details');
    expect(operations?.open).toBe(false);
    fireEvent.click(screen.getByText('Operações (1)'));
    expect(operations?.open).toBe(true);
    expect(screen.getAllByText('operation-persisted')).toHaveLength(2);
    expect(screen.getAllByText('RequestId').length).toBeGreaterThan(0);
    expect(screen.getByText('não confirmado')).toBeTruthy();

    fireEvent.click(screen.getByText('Relatórios (1)'));
    expect(screen.getByLabelText('Relatório executor operation-persisted').textContent).toContain('Relatório íntegro da primeira tentativa.\nLinha seguinte preservada.');
    expect(screen.getByText('assistant-persisted')).toBeTruthy();

    fireEvent.click(screen.getByText('Decisões (1)'));
    expect(screen.getByText('Decisão 1 · user · authorize · stage-persisted')).toBeTruthy();
    expect(screen.getByText('ApprovalId')).toBeTruthy();
    expect(screen.getAllByText('—').length).toBeGreaterThan(0);
    expect(runPlan).not.toHaveBeenCalled();
    expect(align).not.toHaveBeenCalled();
  });

  it('exibe erro original, fase, IDs e estado de chamadas sem truncar o relatório', async () => {
    loadModels.mockReturnValue({
      supervisor: { providerID: 'openai', modelID: 'gpt' },
      executor: { providerID: 'normandy', modelID: 'executor' },
      supervisorSessionId: 'ses_supervisor_fixture',
    });
    runPlan.mockResolvedValue({
      status: 'failed', completedStages: [], currentStageId: 's1', nextStageId: null,
      currentStageResult: {
        runId: 'run-fixture', executorSessionId: 'ses_fixture', supervisorSessionId: 'ses_supervisor_fixture',
        stageId: 's1', status: 'failed', summary: '', executorReport: '', supervisorEvaluation: '', pending: [],
        calls: 2, callsStarted: 1, callsAccepted: 1, corrections: 0, failedPhase: 'executorExecution',
        error: 'erro original completo',
        correlatedReports: [],
        callDiagnostics: [
          { runId: 'run-fixture', stageId: 's1', sessionId: 'ses_supervisor_fixture', operationId: 'op_supervisor', requestId: 'msg_supervisor', assistantMessageId: 'msg_supervisor_response', role: 'supervisor', phase: 'supervisorPlanning', failurePoint: null, state: 'completed', nativeStarted: true, sendAttempted: true, error: null },
          { runId: 'run-fixture', stageId: 's1', sessionId: 'ses_fixture', operationId: 'op_executor', requestId: null, assistantMessageId: null, role: 'executor', phase: 'executorExecution', failurePoint: 'nativeRegistration', state: 'failed', nativeStarted: false, sendAttempted: false, error: 'erro original completo' },
        ],
      },
      recommendation: 'Etapa parada.',
    });
    render(<AIOrchestratorControl context={context} sessionId="ses_fixture" executorAgentId="normandy" providers={providers} connectedProviderIds={['openai', 'normandy']} currentModel={{ providerID: 'normandy', modelID: 'executor' }} enabled />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir AI Orchestrator' }));
    fireEvent.change(screen.getByLabelText('GPT Supervisor'), { target: { value: 'openai::gpt' } });
    fireEvent.change(screen.getByLabelText('Normandy Executora'), { target: { value: 'normandy::executor' } });
    fireEvent.change(screen.getByLabelText('Requisitos'), { target: { value: 'Tarefa de teste.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Conversar com Supervisor' }));
    await screen.findAllByText('Plano fixture pronto.');
    fireEvent.click(screen.getByRole('button', { name: 'Autorizar plano e iniciar' }));

    const report = await screen.findByLabelText('Relatório completo da orquestração');
    await waitFor(() => expect(report.textContent).toContain('erro original completo'));
    expect(report.textContent).toContain('Execução inicial da Executora');
    expect(report.textContent).toContain('OperationId: op_executor');
    expect(report.textContent).toContain('RequestId: não confirmado pelo OpenCode');
    expect(report.textContent).toContain('Operação nativa iniciada: não');
    expect(report.textContent).toContain('Envio tentado ao OpenCode: não');
    expect(report.textContent).toContain('1 operação(ões) nativa(s) iniciada(s), 1 aceita(s)');
    fireEvent.click(screen.getByRole('button', { name: 'Preparar reteste (não iniciar)' }));
    expect(screen.getByRole('button', { name: 'Autorizar plano e iniciar' })).toBeTruthy();
    expect(report.textContent).toContain('erro original completo');
    expect(runPlan).toHaveBeenCalledOnce();
    expect(screen.getByRole('status').textContent).toContain('Nenhuma execução começou');
  });

  it('reconcilia o turno exato pelo histórico sem executar nem replanejar a etapa', async () => {
    const qaProviders: Provider[] = [
      { id: 'openai', name: 'OpenAI', models: {
        gpt: { id: 'gpt', name: 'GPT fixture', capabilities: { input: { text: true }, output: { text: true } } },
        'gpt-6-luna': { id: 'gpt-6-luna', name: 'GPT-6 Luna fixture', capabilities: { input: { text: true }, output: { text: true } } },
      } },
    ];
    loadModels.mockReturnValue({
      supervisor: { providerID: 'openai', modelID: 'gpt-6-luna' },
      executor: { providerID: 'openai', modelID: 'gpt-6-luna' },
      supervisorSessionId: 'ses_df7b07347ffeqnKGAxEVdFjfYn',
    });
    runPlan.mockResolvedValue({
      status: 'failed', completedStages: [], currentStageId: 's1', nextStageId: null,
      currentStageResult: {
        runId: 'run-fixture', executorSessionId: 'ses_executor_fixture', supervisorSessionId: 'ses_df7b07347ffeqnKGAxEVdFjfYn',
        stageId: 's1', status: 'failed', summary: '', executorReport: '', supervisorEvaluation: '', pending: [],
        calls: 1, callsStarted: 1, callsAccepted: 1, corrections: 0, failedPhase: 'supervisorPlanning',
        error: 'A resposta final pertence a outra sessão ou RequestId.',
        correlatedReports: [],
        callDiagnostics: [{
          runId: 'run-fixture', stageId: 's1', sessionId: 'ses_df7b07347ffeqnKGAxEVdFjfYn',
          operationId: 'edc5cc3d-c32a-476b-9c14-5cc7e6a5b9a9',
          requestId: 'msg_20a95d2de001YMM34KbjkulBP0', assistantMessageId: null,
          role: 'supervisor', phase: 'supervisorPlanning', failurePoint: 'historyRecovery',
          state: 'unconfirmed', nativeStarted: true, sendAttempted: true,
          error: 'A resposta final pertence a outra sessão ou RequestId.',
        }],
      },
      recommendation: 'Resolva o turno antes de retomar.',
    });
    render(<AIOrchestratorControl context={context} sessionId="ses_executor_fixture" executorAgentId="normandy" providers={qaProviders} connectedProviderIds={['openai']} currentModel={{ providerID: 'openai', modelID: 'gpt-6-luna' }} enabled />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir AI Orchestrator' }));
    fireEvent.change(screen.getByLabelText('Requisitos'), { target: { value: 'Tarefa QA.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Conversar com Supervisor' }));
    await screen.findAllByText('Plano fixture pronto.');
    fireEvent.click(screen.getByRole('button', { name: 'Autorizar plano e iniciar' }));
    await screen.findByLabelText('Relatório completo da orquestração');

    fireEvent.click(screen.getByRole('button', { name: 'Reconciliar resposta final pelo histórico' }));
    await waitFor(() => expect(reconcile).toHaveBeenCalledWith(expect.objectContaining({
      context,
      operationId: 'edc5cc3d-c32a-476b-9c14-5cc7e6a5b9a9',
      requestId: 'msg_20a95d2de001YMM34KbjkulBP0',
      sessionId: 'ses_df7b07347ffeqnKGAxEVdFjfYn',
      model: { providerID: 'openai', modelID: 'gpt-6-luna' },
      expectedAgentId: 'plan',
    })));
    expect(screen.getByRole('status').textContent).toContain('A S1 continua parada');
    expect(screen.getByLabelText('Relatório completo da orquestração').textContent).toContain('Resposta final recuperada.');
    expect(runPlan).toHaveBeenCalledOnce();
  });
});
