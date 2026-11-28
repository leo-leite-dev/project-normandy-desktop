import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bot, Check, LoaderCircle, ShieldCheck, X } from 'lucide-react';
import {
  alignOrchestratorRequirements,
  createMobileOrchestratorDependencies,
  createOpenCodeTurnRunner,
  recoverLatestOrchestratorHistoryFailure,
  preserveQaArtifactAcceptanceLiteral,
  reconcileOrchestratorTurnFromHistory,
  recoverLatestOrchestratorAlignment,
  orchestratorMobileApprovalTimeoutMs,
  publishQaCallLimitApprovalForDisplay,
  QA_MOBILE_APPROVAL_TIMEOUT_MS,
  resumePausedFinalSupervisorReview,
  runAuthorizedOrchestratorPlan,
  type OrchestratorCallDiagnostic,
  type OrchestratorPhase,
  type OrchestratorStageResult,
  type OrchestratorStage,
} from '../services/ai-orchestrator';
import {
  loadOrchestratorModelAssignments,
  saveOrchestratorModelAssignments,
  validateOrchestratorModelSelection,
  type OrchestratorModelAssignments,
} from '../services/ai-orchestrator-models';
import { mobileBridge } from '../services/mobile-bridge';
import { withTimeout } from '../services/async-timeout';
import { canResumePausedFinalReview, orchestratorRuns, type OrchestratorRunRecord } from '../services/orchestrator-runs';
import { openCode, type Provider, type ModelSelection } from '../services/opencode';
import type { WorkspaceContext } from '../services/workspace-state';
import '../styles/ai-orchestrator.scss';

const phaseLabels: Record<OrchestratorPhase, string> = {
  supervisorPlanning: 'Planejamento do Supervisor',
  executorExecution: 'Execução inicial da Executora',
  supervisorReview: 'Revisão do Supervisor',
  executorCorrection: 'Correção da Executora',
  userApproval: 'Aguardando decisão do usuário',
};

const callStateLabels: Record<OrchestratorCallDiagnostic['state'], string> = {
  notStarted: 'Não iniciada',
  registered: 'Operação nativa registrada; envio ainda não iniciado',
  submitted: 'Envio tentado; aceite OpenCode não confirmado',
  accepted: 'Aceita pelo OpenCode',
  completed: 'Concluída',
  unconfirmed: 'Aceite/resposta sem confirmação final',
  failed: 'Falhou antes da confirmação de aceite',
};

const RESUME_PREFLIGHT_TIMEOUT_MS = 15_000;
const RESUME_APPROVAL_TIMEOUT_MS = orchestratorMobileApprovalTimeoutMs();
const RESUME_APPROVAL_TIMEOUT_MINUTES = Math.ceil(RESUME_APPROVAL_TIMEOUT_MS / 60_000);

function stageReportText(item: OrchestratorStageResult) {
  const correlatedReports = item.correlatedReports.map((report) => [
    `${phaseLabels[report.phase]} · tentativa ${report.attempt} · ${report.correlationConfirmed ? 'correlação confirmada' : 'correlação pendente'}`,
    `RunId: ${report.runId ?? 'não persistido na execução existente'}`,
    `StageId: ${report.stageId}`,
    `SessionId: ${report.sessionId}`,
    `OperationId: ${report.operationId}`,
    `RequestId: ${report.requestId ?? 'não confirmado pelo OpenCode'}`,
    `AssistantMessageId: ${report.assistantMessageId ?? 'não recebido'}`,
    `Relatório da Executora:\n${report.report}`,
  ].join('\n')).join('\n\n');
  const calls = item.callDiagnostics.map((call) => [
    `${call.role === 'executor' ? 'Executora' : 'Supervisor'} · ${phaseLabels[call.phase]} · ${callStateLabels[call.state]}`,
    `RunId: ${call.runId ?? 'não persistido na execução existente'}`,
    `StageId: ${call.stageId ?? 'não confirmado'}`,
    `SessionId: ${call.sessionId}`,
    `OperationId: ${call.operationId}`,
    `RequestId: ${call.requestId ?? 'não confirmado pelo OpenCode'}`,
    `AssistantMessageId: ${call.assistantMessageId ?? 'não recebido'}`,
    `Operação nativa iniciada: ${call.nativeStarted ? 'sim' : 'não'}`,
    `Envio tentado ao OpenCode: ${call.sendAttempted ? 'sim' : 'não'}`,
    `Ponto da falha: ${call.failurePoint ?? 'nenhum'}`,
    ...(call.error ? [`Erro original: ${call.error}`] : []),
  ].join('\n')).join('\n\n');
  return [
    `${item.stageId} · ${item.status}`,
    `RunId: ${item.runId ?? 'não persistido na execução existente'}`,
    `StageId: ${item.stageId}`,
    `Sessão Executora: ${item.executorSessionId ?? 'não confirmada'}`,
    `Sessão Supervisor: ${item.supervisorSessionId ?? 'não confirmada'}`,
    `Fase: ${item.failedPhase ? phaseLabels[item.failedPhase] : '—'}`,
    `Chamadas: ${item.callsStarted} operação(ões) nativa(s) iniciada(s), ${item.callsAccepted} aceita(s) pelo OpenCode; ${item.calls} tentativa(s) de chamada.`,
    item.error ? `Erro original: ${item.error}` : '',
    `\nRelatório Normandy:\n${item.executorReport || 'Nenhum relatório da Executora foi recebido.'}`,
    `\nAvaliação GPT:\n${item.supervisorEvaluation || 'Nenhuma avaliação foi recebida.'}`,
    item.pending.length ? `\nPendências:\n- ${item.pending.join('\n- ')}` : '',
    correlatedReports ? `\nRelatórios correlacionados pelo Orchestrator:\n${correlatedReports}` : '',
    calls ? `\nDiagnóstico por operação:\n${calls}` : '\nNenhuma operação OpenCode foi iniciada nesta etapa.',
  ].filter(Boolean).join('\n');
}

function recoverableHistoryTurn(report: string): { role: 'supervisor' | 'executor'; operationId: string; requestId: string } | null {
  const diagnostic = report.split('\n\n').find((block) => block.includes('Ponto da falha: historyRecovery'));
  if (!diagnostic) return null;
  const callLine = diagnostic.split('\n').find((line) => line.startsWith('Supervisor ·') || line.startsWith('Executora ·'));
  const role = callLine?.startsWith('Supervisor ·') ? 'supervisor'
    : callLine?.startsWith('Executora ·') ? 'executor' : null;
  const operationId = diagnostic.match(/OperationId: ([A-Za-z0-9_-]{1,256})/)?.[1];
  const requestId = diagnostic.match(/RequestId: ([A-Za-z0-9_-]{1,256})/)?.[1];
  return role && operationId && requestId ? { role, operationId, requestId } : null;
}

interface Props {
  context: WorkspaceContext;
  sessionId: string | null;
  executorAgentId: string | null;
  providers: Provider[];
  connectedProviderIds: string[];
  currentModel: ModelSelection | null;
  enabled: boolean;
}

export function AIOrchestratorControl(props: Props) {
  const { context, sessionId, executorAgentId, providers, connectedProviderIds, currentModel, enabled } = props;
  const [open, setOpen] = useState(false);
  const [assignments, setAssignments] = useState<OrchestratorModelAssignments>({ supervisor: null, executor: null, supervisorSessionId: null });
  const [history, setHistory] = useState<Array<{ role: 'user' | 'supervisor'; text: string }>>([]);
  const [requirements, setRequirements] = useState('');
  const [stages, setStages] = useState<OrchestratorStage[]>([]);
  const [planSummary, setPlanSummary] = useState('');
  const [bridgeReady, setBridgeReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const userActionRevision = useRef(0);
  const [runStarted, setRunStarted] = useState(false);
  const [status, setStatus] = useState('');
  const [report, setReport] = useState('');
  const [persistedRuns, setPersistedRuns] = useState<OrchestratorRunRecord[]>([]);
  const [selectedPersistedRunId, setSelectedPersistedRunId] = useState<string | null>(null);
  const [resumeNeedsRefresh, setResumeNeedsRefresh] = useState(false);
  const [qaApprovalDisplayActive, setQaApprovalDisplayActive] = useState(false);
  const selectedPersistedRun = persistedRuns.find((run) => run.runId === selectedPersistedRunId) ?? null;
  const selectedRunMatchesPlan = Boolean(selectedPersistedRun
    && selectedPersistedRun.stages.some((runStage) => stages.some((stage) => stage.stageId === runStage.stageId)));
  const selectedRunBlocksNewAuthorization = Boolean(selectedRunMatchesPlan
    && selectedPersistedRun && selectedPersistedRun.status !== 'completed');
  const selectedRunCanResumeFinalReview = Boolean(!resumeNeedsRefresh && selectedRunMatchesPlan && selectedPersistedRun
    && (canResumePausedFinalReview(selectedPersistedRun)
      || ['awaitingApproval', 'authorized', 'awaitingStageApproval'].includes(selectedPersistedRun.finalReviewResume?.state ?? '')));
  const supervisorOptions = useMemo(() => providers.filter((provider) => connectedProviderIds.includes(provider.id)
    && Object.values(provider.models ?? {}).some((model) => model.capabilities?.input?.text === true && model.capabilities?.output?.text === true)), [providers, connectedProviderIds]);
  const executorOptions = supervisorOptions;

  useEffect(() => {
    userActionRevision.current += 1;
    if (!sessionId || context.instance !== 'project') {
      setAssignments({ supervisor: null, executor: null, supervisorSessionId: null });
      return;
    }
    const saved = loadOrchestratorModelAssignments(context, sessionId);
    setAssignments({ ...saved, executor: saved.executor ?? currentModel });
    setHistory([]);
    setStages([]);
    setPlanSummary('');
    setRunStarted(false);
  }, [context.projectId, context.worktreeId, context.instance, sessionId]);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    void mobileBridge.status().then((value) => {
      if (alive) setBridgeReady(value.running && value.pairedDevices.length > 0);
    }).catch(() => { if (alive) setBridgeReady(false); });
    return () => { alive = false; };
  }, [open]);

  useEffect(() => {
    if (!open || context.instance !== 'project' || !context.projectId || !context.worktreeId || !context.directory) return;
    let alive = true;
    void orchestratorRuns.list(context).then((runs) => {
      if (!alive) return;
      setResumeNeedsRefresh(false);
      setPersistedRuns(runs);
      setSelectedPersistedRunId((current) => current && runs.some((run) => run.runId === current) ? current : runs.at(-1)?.runId ?? null);
    }).catch((reason: unknown) => {
      if (alive) setStatus(`Não foi possível recuperar os runs persistidos: ${reason instanceof Error ? reason.message : String(reason)}.`);
    });
    return () => { alive = false; };
  }, [open, context.projectId, context.worktreeId, context.directory, context.instance]);

  useEffect(() => {
    if (!open || !sessionId || !assignments.supervisor || history.length > 0) return;
    const supervisorModel = assignments.supervisor;
    const supervisorSessionId = assignments.supervisorSessionId ?? sessionId;
    const revision = userActionRevision.current;
    let alive = true;
    void recoverLatestOrchestratorAlignment({ context, sessionId: supervisorSessionId, supervisorModel })
      .then((recovered) => {
        if (!alive || revision !== userActionRevision.current || !recovered) return;
        setHistory([
          { role: 'user', text: recovered.userText.split('Nova mensagem do usuário:\n').at(-1) ?? recovered.userText },
          { role: 'supervisor', text: recovered.supervisorText },
        ]);
        if (recovered.alignment?.status === 'plan_ready') {
          const preserved = preserveQaArtifactAcceptanceLiteral(recovered.userText, recovered.alignment);
          if (preserved.alignment.status === 'plan_ready') {
            setStages(preserved.alignment.stages);
            setPlanSummary(preserved.alignment.response);
            setRunStarted(false);
            setStatus(preserved.corrected
              ? 'Plano recuperado; o ponto final do critério foi preservado do requisito original. A resposta GPT original permanece no histórico; nenhuma etapa foi iniciada.'
              : 'Plano recuperado do histórico para sua revisão; nenhuma etapa foi iniciada.');
          } else {
            setRunStarted(false);
            setStatus('A resposta foi recuperada, mas o contrato do plano precisa de revisão. Nenhuma etapa foi iniciada.');
          }
        } else {
          setStatus('Resposta recuperada do histórico OpenCode; nenhum novo prompt foi enviado.');
        }
      }).catch(() => undefined);
    return () => { alive = false; };
  }, [open, sessionId, assignments.supervisor, assignments.supervisorSessionId, context]);

  useEffect(() => {
    if (!open || !sessionId || !assignments.supervisor || !assignments.supervisorSessionId
      || history.length === 0 || stages.length === 0 || report.length > 0) return;
    const supervisorModel = assignments.supervisor;
    const revision = userActionRevision.current;
    let alive = true;
    void recoverLatestOrchestratorHistoryFailure({
      context,
      sessionId: assignments.supervisorSessionId,
      executorSessionId: sessionId,
      supervisorModel,
      stages,
    }).then((failedTurn) => {
      if (!alive || revision !== userActionRevision.current) return;
      if (!failedTurn) {
        return;
      }
      const previousFailure: OrchestratorStageResult = {
        runId: failedTurn.runId,
        stageId: failedTurn.stage.stageId,
        executorSessionId: failedTurn.executorSessionId,
        supervisorSessionId: failedTurn.supervisorSessionId,
        status: 'failed',
        summary: '',
        executorReport: '',
        supervisorEvaluation: '',
        pending: [],
        calls: 1,
        callsStarted: 1,
        callsAccepted: 1,
        corrections: 0,
        failedPhase: 'supervisorPlanning',
        error: failedTurn.error,
        correlatedReports: [],
        callDiagnostics: [{
          runId: failedTurn.runId,
          stageId: failedTurn.stage.stageId,
          sessionId: failedTurn.supervisorSessionId,
          operationId: failedTurn.operationId,
          requestId: failedTurn.requestId,
          assistantMessageId: failedTurn.assistantMessageId,
          role: 'supervisor',
          phase: 'supervisorPlanning',
          failurePoint: 'historyRecovery',
          state: 'unconfirmed',
          nativeStarted: true,
          sendAttempted: true,
          error: failedTurn.error,
        }],
      };
      setRunStarted(true);
      setReport(`${stageReportText(previousFailure)}\n\nResposta pública do Supervisor confirmada no histórico OpenCode:\n${failedTurn.text}\n\nA operação ainda precisa de reconciliação nativa. Nenhuma chamada da Executora foi iniciada.`);
      setStatus(`Orquestração parada: ${failedTurn.error}`);
    }).catch((reason: unknown) => {
      if (alive && revision === userActionRevision.current) {
        setStatus(`A verificação de recuperação do Supervisor falhou sem iniciar qualquer turno: ${reason instanceof Error ? reason.message : String(reason)}.`);
      }
    });
    return () => { alive = false; };
  }, [open, sessionId, assignments.supervisor, assignments.supervisorSessionId, history.length, stages, report, context]);

  const setRoleModel = (role: keyof OrchestratorModelAssignments, value: string) => {
    userActionRevision.current += 1;
    const [providerID, modelID] = value.split('::');
    const selection = providerID && modelID ? { providerID, modelID } : null;
    const next = { ...assignments, [role]: selection };
    setAssignments(next);
    if (sessionId) {
      try { saveOrchestratorModelAssignments(context, sessionId, next); }
      catch (reason) { setStatus(reason instanceof Error ? reason.message : 'Não foi possível salvar as seleções do Orchestrator.'); }
    }
  };

  const modelOptions = (source: Provider[]) => source.flatMap((provider) => Object.values(provider.models ?? {})
    .filter((model) => model.capabilities?.input?.text === true && model.capabilities?.output?.text === true)
    .map((model) => ({ key: `${provider.id}::${model.id}`, label: `${provider.name ?? provider.id} · ${model.name ?? model.id}`, providerId: provider.id, modelId: model.id })));

  async function supervisorSession(): Promise<string> {
    if (!sessionId) throw new Error('Selecione uma sessão Executora antes de alinhar com o Supervisor.');
    if (assignments.supervisorSessionId) return assignments.supervisorSessionId;
    const created = await openCode.createSession(context.directory);
    try { await openCode.renameSession(context.directory, created.id, 'AI Orchestrator Supervisor'); } catch { /* a sessão continua isolada mesmo se renomear não estiver disponível */ }
    const next = { ...assignments, supervisorSessionId: created.id };
    saveOrchestratorModelAssignments(context, sessionId, next);
    setAssignments(next);
    return created.id;
  }

  async function align() {
    if (!sessionId || !requirements.trim() || !assignments.supervisor || !currentModel || !executorAgentId) return;
    userActionRevision.current += 1;
    setStages([]);
    setPlanSummary('');
    setRunStarted(false);
    setBusy(true); setStatus('GPT Supervisor está alinhando escopo e critérios na sessão autorizada…');
    try {
      const model = validateOrchestratorModelSelection(assignments.supervisor, providers, connectedProviderIds, 'supervisor');
      const runner = createOpenCodeTurnRunner(context);
      const supervisorSessionId = await supervisorSession();
      const userEntry = { role: 'user' as const, text: requirements.trim() };
      const result = await alignOrchestratorRequirements({
        sessionId: supervisorSessionId, requirements: userEntry.text, history, supervisorModel: model,
      }, runner);
      const preserved = preserveQaArtifactAcceptanceLiteral(userEntry.text, result);
      setHistory((current) => [...current, userEntry, { role: 'supervisor', text: result.response }]);
      setRequirements('');
      if (preserved.alignment.status === 'plan_ready') {
        setStages(preserved.alignment.stages);
        setPlanSummary(preserved.alignment.response);
        setRunStarted(false);
        setStatus(preserved.corrected
          ? 'Plano pronto para sua revisão; o ponto final foi preservado do requisito original. A resposta GPT permanece no histórico. Nenhuma etapa começa antes da sua autorização.'
          : 'Plano pronto. Nenhuma etapa começa até você autorizar abaixo.');
      } else setStatus('O Supervisor precisa de mais informações; responda para continuar o alinhamento.');
    } catch (reason) {
      setStatus(reason instanceof Error ? reason.message : 'O alinhamento não pôde ser concluído.');
    } finally {
      if (currentModel && executorAgentId) {
        try { await openCode.restoreProjectSessionSelection(context.directory, sessionId, currentModel, executorAgentId); }
        catch (reason) { setStatus((current) => `${current} A seleção normal da sessão não foi restaurada: ${reason instanceof Error ? reason.message : 'erro nativo'}`); }
      }
      setBusy(false);
    }
  }

  async function authorizeAndStart() {
    if (busy) {
      userActionRevision.current += 1;
      setStatus('O Orchestrator já está ocupado; nenhuma segunda autorização ou chamada foi iniciada. Aguarde a operação atual.');
      return;
    }
    userActionRevision.current += 1;
    if (selectedRunBlocksNewAuthorization) {
      setStatus('Já existe um run não concluído para esta etapa; use a retomada correlacionada ou mantenha o bloqueio. Nenhum RunId novo será criado.');
      return;
    }
    if (!sessionId) { setStatus('Plano não iniciado: selecione uma sessão de projeto.'); return; }
    if (stages.length === 0) { setStatus('Plano não iniciado: não há etapas recuperadas para autorizar.'); return; }
    if (!assignments.supervisor) { setStatus('Plano não iniciado: selecione o modelo do GPT Supervisor.'); return; }
    if (!assignments.executor) { setStatus('Plano não iniciado: selecione o modelo da Normandy Executora.'); return; }
    if (!currentModel) { setStatus('Plano não iniciado: selecione um modelo para restaurar a sessão do projeto após a execução.'); return; }

    const runId = crypto.randomUUID();
    let executionStarted = false;
    let runPersisted = false;
    setBusy(true);
    setStatus('Conferindo Mobile Bridge e seleções; nenhuma chamada foi iniciada.');
    try {
      let bridge;
      try { bridge = await mobileBridge.status(); }
      catch (reason) {
        const message = reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : 'estado indisponível';
        setBridgeReady(false);
        setStatus(`Plano não iniciado: não foi possível confirmar o Mobile Bridge (${message}). Verifique o Gateway local e tente novamente.`);
        return;
      }
      const bridgeReadyNow = bridge.running && bridge.pairedDevices.length > 0;
      setBridgeReady(bridgeReadyNow);
      if (!bridge.running) {
        setStatus('Plano não iniciado: o Mobile Bridge está desligado. Inicie o Gateway local e pareie um celular para receber a aprovação da etapa.');
        return;
      }
      if (bridge.pairedDevices.length === 0) {
        setStatus('Plano não iniciado: o Gateway local está ativo, mas não há celular pareado. Abra Pareamento do gateway móvel e pareie um dispositivo.');
        return;
      }

      const supervisorModel = validateOrchestratorModelSelection(assignments.supervisor, providers, connectedProviderIds, 'supervisor');
      const executorModel = validateOrchestratorModelSelection(assignments.executor, providers, connectedProviderIds, 'executor');
      const supervisorSessionId = await supervisorSession();
      const savedRun = await orchestratorRuns.begin(context, {
        runId,
        executorSessionId: sessionId,
        supervisorSessionId,
        executorAgentId: executorAgentId ?? 'build',
        executorModel,
        supervisorModel,
        stages: stages.map(({ stageId, title }) => ({ stageId, title })),
      });
      setPersistedRuns((current) => [...current.filter((run) => run.runId !== savedRun.runId), savedRun]);
      setSelectedPersistedRunId(savedRun.runId);
      runPersisted = true;
      setRunStarted(true);
      setReport(''); setStatus('Executando plano autorizado; decisões entre etapas serão solicitadas no celular.');
      executionStarted = true;
      const result = await runAuthorizedOrchestratorPlan({
        runId, sessionId, supervisorSessionId, approvedPlanSummary: planSummary, stages, supervisorModel, executorModel,
        executorAgentId: executorAgentId ?? 'build', startAuthorized: true,
      }, {
        ...createMobileOrchestratorDependencies(createOpenCodeTurnRunner(context)),
        onReport: async (report) => {
          const saved = await orchestratorRuns.report(context, { runId, ...report });
          setPersistedRuns((current) => current.map((run) => run.runId === saved.runId ? saved : run));
        },
        onDecision: async (decision) => {
          if (decision.source === 'user' && decision.confirmed === false) return;
          const saved = await orchestratorRuns.decide(context, { runId, ...decision, approvalId: decision.approvalId ?? null });
          setPersistedRuns((current) => current.map((run) => run.runId === saved.runId ? saved : run));
        },
      });
      const finishedRun = await orchestratorRuns.finish(context, runId, result.status);
      setPersistedRuns((current) => current.map((run) => run.runId === finishedRun.runId ? finishedRun : run));
      const stageReports = [...result.completedStages, ...(result.currentStageResult ? [result.currentStageResult] : [])];
      const text = stageReports.map(stageReportText).join('\n\n---\n\n');
      setReport(text || result.recommendation);
      setStatus(result.status === 'completed' ? 'Plano concluído após aprovações móveis.' : `Orquestração parada: ${result.recommendation}`);
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : 'O plano autorizado falhou sem uma mensagem textual.';
      if (runPersisted) {
        try {
          const failedRun = await orchestratorRuns.finish(context, runId, 'failed');
          setPersistedRuns((current) => current.map((run) => run.runId === failedRun.runId ? failedRun : run));
        }
        catch (persistReason) {
          setStatus(`O estado final do run não pôde ser persistido: ${persistReason instanceof Error ? persistReason.message : String(persistReason)}.`);
        }
      }
      if (executionStarted) {
        setReport(`RunId: ${runId}\nEtapa: ${stages[0]?.stageId ?? '—'}\nFase: execução autorizada; consulte a mensagem original abaixo.\nErro original: ${message}`);
      }
      setStatus(`${executionStarted ? 'Orquestração parada' : 'Plano não iniciado'}: ${message}`);
    } finally {
      if (executionStarted) {
        try { await openCode.restoreProjectSessionSelection(context.directory, sessionId, currentModel, executorAgentId ?? 'build'); }
        catch (reason) {
          setStatus((current) => `${current} A seleção normal da sessão não foi restaurada: ${reason instanceof Error ? reason.message : 'erro nativo'}`);
        }
      }
      setBusy(false);
    }
  }

  async function resumeFinalReview() {
    if (busy) return;
    const selectedRun = selectedPersistedRun;
    if (!selectedRun || selectedRun.projectId !== context.projectId || selectedRun.worktreeId !== context.worktreeId
      || selectedRun.executorSessionId !== sessionId) {
      setStatus('Retomada bloqueada: selecione o mesmo projeto, worktree, sessão Executora e run persistido.');
      return;
    }
    const existingResume = selectedRun.finalReviewResume ?? null;
    const canStartFromCheckpoint = canResumePausedFinalReview(selectedRun);
    if (!canStartFromCheckpoint && !existingResume) {
      setStatus('Retomada bloqueada: não há evidência completa de cinco operações concluídas e da última resposta da Executora.');
      return;
    }
    if (existingResume && !['awaitingApproval', 'authorized', 'awaitingStageApproval'].includes(existingResume.state)) {
      setStatus(`Retomada bloqueada: checkpoint em estado ${existingResume.state}; não será repetida nenhuma operação potencialmente iniciada.`);
      return;
    }

    setBusy(true);
    userActionRevision.current += 1;
    setStatus('Validando o run, as sessões e as evidências persistidas antes de qualquer chamada…');
    const updateRun = (run: OrchestratorRunRecord) => {
      setPersistedRuns((current) => current.map((item) => item.runId === run.runId ? run : item));
      setSelectedPersistedRunId(run.runId);
    };
    try {
      setStatus('Verificando o modelo Supervisor salvo no run…');
      const savedSupervisorModel: ModelSelection = {
        providerID: selectedRun.supervisorModel.providerId,
        modelID: selectedRun.supervisorModel.modelId,
        ...(selectedRun.supervisorModel.variant ? { variant: selectedRun.supervisorModel.variant } : {}),
      };
      const supervisorModel = validateOrchestratorModelSelection(savedSupervisorModel, providers, connectedProviderIds, 'supervisor');
      setStatus('Consultando o histórico existente do Supervisor (sem enviar prompt)…');
      const recovered = await withTimeout(recoverLatestOrchestratorAlignment({
        context,
        sessionId: selectedRun.supervisorSessionId,
        supervisorModel,
      }), RESUME_PREFLIGHT_TIMEOUT_MS, 'A consulta do histórico do Supervisor excedeu 15 segundos.');
      if (!recovered?.alignment || recovered.alignment.status !== 'plan_ready') {
        throw new Error('O plano aprovado não pôde ser reconstruído do histórico existente do Supervisor.');
      }
      const resumeStageId = existingResume?.stageId
        ?? selectedRun.stages.find((stage) => stage.status === 'running')?.stageId;
      const stage = recovered.alignment.stages.find((item) => item.stageId === resumeStageId);
      const persistedStage = selectedRun.stages.find((item) => item.stageId === resumeStageId);
      if (!stage || !persistedStage || stage.title !== persistedStage.title) {
        throw new Error('A etapa pendente não corresponde ao plano recuperado; nenhuma chamada foi iniciada.');
      }

      setStatus('Verificando Mobile Bridge e dispositivo pareado…');
      const bridge = await withTimeout(mobileBridge.status(), RESUME_PREFLIGHT_TIMEOUT_MS,
        'A consulta do Mobile Bridge excedeu 15 segundos.');
      const bridgeReadyNow = bridge.running && bridge.pairedDevices.length > 0;
      setBridgeReady(bridgeReadyNow);
      if (!bridgeReadyNow) throw new Error('O Mobile Bridge precisa estar ativo e ter um celular pareado para confirmar cada decisão.');

      let run = selectedRun;
      let resume = existingResume;
      if (!resume) {
        setStatus('Verificando se há outra aprovação móvel pendente…');
        const pendingApproval = await withTimeout(mobileBridge.currentOrchestratorApproval(), RESUME_PREFLIGHT_TIMEOUT_MS,
          'A consulta de aprovações móveis excedeu 15 segundos.');
        if (pendingApproval) throw new Error('Já existe outra aprovação móvel pendente; ela não será substituída.');
        setStatus('Gravando o checkpoint de retomada no armazenamento nativo…');
        run = await orchestratorRuns.prepareFinalReviewResume(context, {
          runId: selectedRun.runId,
          stageId: stage.stageId,
          approvalId: crypto.randomUUID(),
          operationId: crypto.randomUUID(),
          finalApprovalId: crypto.randomUUID(),
        });
        resume = run.finalReviewResume ?? null;
        if (!resume) throw new Error('O checkpoint de retomada não foi confirmado pelo armazenamento nativo.');
        updateRun(run);
      }

      const mobileDependencies = createMobileOrchestratorDependencies(createOpenCodeTurnRunner(context));
      if (!resume) throw new Error('O checkpoint de retomada desapareceu antes da decisão móvel.');

      if (resume.state === 'awaitingStageApproval') {
        const finalReport = run.reports.find((item) => item.operationId === resume?.operationId && item.role === 'supervisor');
        if (!finalReport) throw new Error('A decisão final do Supervisor não tem relatório persistido correlacionado.');
        let evaluation: unknown;
        try { evaluation = JSON.parse(finalReport.text); } catch { evaluation = null; }
        if (typeof evaluation !== 'object' || evaluation === null || !('decision' in evaluation)
          || evaluation.decision !== 'approved' || !('summary' in evaluation) || typeof evaluation.summary !== 'string'
          || !('criteria' in evaluation) || !Array.isArray(evaluation.criteria)) {
          throw new Error('O relatório final persistido não contém uma aprovação estruturada válida.');
        }
        const summary = `Relatório da etapa: ${evaluation.summary}\n\nAvaliação do GPT Supervisor: critérios e evidências abaixo.\n- ${evaluation.criteria.map((item) => {
          if (typeof item !== 'object' || item === null || !('criterion' in item) || !('evidence' in item)
            || typeof item.criterion !== 'string' || typeof item.evidence !== 'string') return '';
          return `${item.criterion}: ${item.evidence}`;
        }).filter(Boolean).join('\n- ')}\n\nEtapa atual: ${stage.title}\nPróxima etapa: plano concluído após sua aprovação`;
        setStatus(`Aguardando aprovação móvel final da etapa (limite: ${RESUME_APPROVAL_TIMEOUT_MINUTES} min)…`);
        const approvalSignal = AbortSignal.timeout(RESUME_APPROVAL_TIMEOUT_MS);
        const approval = await mobileDependencies.waitForApproval({
          runId: run.runId,
          stage,
          approvalId: resume.finalApprovalId,
          summary,
          calls: resume.callsUsed + 1,
          elapsedMs: resume.elapsedMs,
          signal: approvalSignal,
        });
        if (approval.confirmed === false) {
          setStatus(approvalSignal.aborted
            ? `A aprovação móvel final excedeu ${RESUME_APPROVAL_TIMEOUT_MINUTES} min; nenhuma nova chamada foi enviada. O run permanece pendente.`
            : 'A avaliação do Supervisor está concluída; a aprovação móvel final segue pendente. Nenhuma chamada foi repetida.');
          const awaitingRun = await orchestratorRuns.finish(context, run.runId, 'awaitingDecision');
          updateRun(awaitingRun);
          return;
        }
        run = await orchestratorRuns.decide(context, {
          runId: run.runId,
          stageId: stage.stageId,
          source: 'user',
          decision: approval.decision === 'approve' ? 'approve' : approval.decision,
          approvalId: approval.approvalId ?? resume.finalApprovalId,
          instruction: approval.decision === 'revise' ? approval.instruction : null,
        });
        run = await orchestratorRuns.finish(context, run.runId, approval.decision === 'approve' ? 'completed' : 'paused');
        updateRun(run);
        setStatus(approval.decision === 'approve'
          ? 'Etapa concluída após a aprovação móvel final. Nenhuma nova chamada ao modelo foi enviada.'
          : 'A etapa permanece pausada conforme a decisão móvel final. Nenhuma nova chamada ao modelo foi enviada.');
        setReport(`RunId: ${run.runId}\nStageId: ${stage.stageId}\nAvaliação do Supervisor: ${evaluation.summary}\nAprovação móvel final: ${approval.decision}`);
        return;
      }

      if (resume.state === 'awaitingApproval') {
        setStatus(`Aguardando autorização móvel de +5 chamadas (limite: ${RESUME_APPROVAL_TIMEOUT_MINUTES} min)…`);
        const approvalSignal = AbortSignal.timeout(RESUME_APPROVAL_TIMEOUT_MS);
        const resolution = await mobileDependencies.resolveCallLimit?.({
          runId: run.runId,
          stage,
          approvalId: resume.approvalId,
          calls: resume.callsUsed,
          elapsedMs: resume.elapsedMs,
          pendingCorrection: run.reports.filter((item) => item.stageId === stage.stageId && item.role === 'supervisor').at(-1)?.text ?? '',
          executorReport: run.reports.filter((item) => item.stageId === stage.stageId && item.role === 'executor').at(-1)?.text ?? '',
          supervisorEvaluation: run.reports.filter((item) => item.stageId === stage.stageId && item.role === 'supervisor').at(-1)?.text ?? '',
          signal: approvalSignal,
        });
        if (!resolution || resolution.confirmed !== true || resolution.approvalId !== resume.approvalId) {
          setStatus(approvalSignal.aborted
            ? `A autorização móvel de +5 chamadas excedeu ${RESUME_APPROVAL_TIMEOUT_MINUTES} min; nenhuma avaliação foi enviada. O run continua pendente.`
            : 'A autorização móvel de +5 chamadas ainda não foi confirmada; nenhuma avaliação foi enviada.');
          const awaitingRun = await orchestratorRuns.finish(context, run.runId, 'awaitingDecision');
          updateRun(awaitingRun);
          return;
        }
        const decision = resolution.decision === 'review' ? 'revise' : resolution.decision;
        setStatus('Persistindo a decisão móvel de +5 antes de liberar qualquer chamada…');
        run = await orchestratorRuns.decideFinalReviewCallLimit(context, {
          runId: run.runId,
          stageId: stage.stageId,
          approvalId: resume.approvalId,
          decision,
          instruction: resolution.decision === 'review' ? resolution.instruction : null,
        });
        updateRun(run);
        resume = run.finalReviewResume ?? null;
        if (decision !== 'continue') {
          const stoppedRun = await orchestratorRuns.finish(context, run.runId, 'paused');
          updateRun(stoppedRun);
          setStatus(decision === 'revise'
            ? 'A decisão móvel pediu revisão; nenhuma chamada foi iniciada e o run permanece pausado.'
            : 'A autorização de +5 chamadas foi recusada; o run permanece pausado sem iniciar operações.');
          return;
        }
      }

      if (!resume || resume.state !== 'authorized') {
        throw new Error(`Checkpoint em estado ${resume?.state ?? 'ausente'}; retomada não elegível e nenhuma chamada foi enviada.`);
      }
      setStatus('Reivindicando o checkpoint de uso único; a Executora não será chamada…');
      run = await orchestratorRuns.claimFinalReviewResume(context, {
        runId: run.runId,
        stageId: stage.stageId,
        approvalId: resume.approvalId,
      });
      updateRun(run);
      setStatus('Executando somente a avaliação final do Supervisor…');
      const result = await resumePausedFinalSupervisorReview({
        run,
        stage,
        approvedPlanSummary: recovered.alignment.response,
        supervisorModel,
      }, {
        ...mobileDependencies,
        onReport: async (savedReport) => {
          run = await orchestratorRuns.report(context, { runId: run.runId, ...savedReport });
          updateRun(run);
        },
        onDecision: async (decision) => {
          if (decision.source === 'user' && decision.confirmed === false) return;
          run = await orchestratorRuns.decide(context, {
            runId: run.runId,
            ...decision,
            approvalId: decision.approvalId ?? null,
          });
          updateRun(run);
        },
      });
      run = await orchestratorRuns.finish(context, run.runId, result.status === 'approved' ? 'completed' : result.status);
      updateRun(run);
      setReport(stageReportText(result));
      setStatus(result.status === 'approved'
        ? 'Plano concluído após avaliação do Supervisor e aprovação móvel final.'
        : result.status === 'awaitingDecision'
          ? 'A avaliação do Supervisor foi persistida; aguardando aprovação móvel final.'
          : `Retomada parada: ${result.summary}`);
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      const nativeOutcomeUnknown = message.includes('resultado ainda não foi confirmado');
      if (nativeOutcomeUnknown) setResumeNeedsRefresh(true);
      setStatus(`Retomada bloqueada ou interrompida: ${message}${nativeOutcomeUnknown
        ? ' O estado nativo pode ter sido gravado; nenhuma nova tentativa será liberada até recarregar os runs ao reabrir o painel.'
        : ''}`);
    } finally {
      setBusy(false);
    }
  }

  async function displayQaApprovalRequest() {
    if (busy || !import.meta.env.DEV) return;
    const run = selectedPersistedRun;
    const checkpoint = run?.finalReviewResume;
    if (!run || !checkpoint || checkpoint.state !== 'awaitingApproval'
      || run.projectId !== context.projectId || run.worktreeId !== context.worktreeId
      || run.executorSessionId !== sessionId) {
      setStatus('Solicitação QA indisponível: selecione o run S1 pausado no mesmo projeto, worktree e sessão.');
      return;
    }
    const stage = stages.find((item) => item.stageId === checkpoint.stageId);
    if (!stage) {
      setStatus('Solicitação QA bloqueada: a etapa não foi reconstruída do plano aprovado.');
      return;
    }
    setBusy(true);
    setQaApprovalDisplayActive(true);
    userActionRevision.current += 1;
    let approvalPublished = false;
    try {
      setStatus('Verificando o Mobile Bridge para exibir a solicitação QA…');
      const bridge = await withTimeout(mobileBridge.status(), RESUME_PREFLIGHT_TIMEOUT_MS,
        'A consulta do Mobile Bridge excedeu 15 segundos.');
      const ready = bridge.running && bridge.pairedDevices.length > 0;
      setBridgeReady(ready);
      if (!ready) throw new Error('O Mobile Bridge precisa estar ativo e ter um celular pareado.');

      await publishQaCallLimitApprovalForDisplay({
        runId: run.runId,
        stage,
        approvalId: checkpoint.approvalId,
        calls: checkpoint.callsUsed,
        elapsedMs: checkpoint.elapsedMs,
      });
      approvalPublished = true;
      setStatus('Aguardando aprovação móvel +5 (teste QA, limite de 2 minutos). A resposta não será consumida; nenhuma retomada ou inferência será iniciada.');
      await new Promise<void>((resolve) => window.setTimeout(resolve, QA_MOBILE_APPROVAL_TIMEOUT_MS));
      const cancelled = await withTimeout(
        mobileBridge.cancelOrchestratorApproval(checkpoint.approvalId, run.runId, stage.stageId),
        10_000,
        'O cancelamento da solicitação QA excedeu 10 segundos.',
      );
      if (cancelled) {
        setStatus('A solicitação móvel QA expirou e foi cancelada. Nenhuma decisão foi consumida, gravada no run ou usada para retomar.');
      } else {
        setResumeNeedsRefresh(true);
        setStatus('O timeout QA terminou, mas o cancelamento do cartão não foi confirmado. O checkpoint não foi alterado; recarregue a QA antes de qualquer retomada.');
      }
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      if (approvalPublished) setResumeNeedsRefresh(true);
      setStatus(`Não foi possível exibir/encerrar a solicitação móvel QA: ${message}`);
    } finally {
      setQaApprovalDisplayActive(false);
      setBusy(false);
    }
  }

  async function reconcileFailedTurnFromHistory() {
    const failedTurn = recoverableHistoryTurn(report);
    const model = failedTurn?.role === 'supervisor' ? assignments.supervisor : assignments.executor;
    const targetSessionId = failedTurn?.role === 'supervisor' ? assignments.supervisorSessionId : sessionId;
    if (!failedTurn || !model || !targetSessionId) return;
    userActionRevision.current += 1;
    setBusy(true);
    setStatus('Conferindo a mesma sessão, RequestId e modelo no histórico OpenCode; nenhuma nova chamada será enviada.');
    try {
      const recovered = await reconcileOrchestratorTurnFromHistory({
        context, operationId: failedTurn.operationId, sessionId: targetSessionId,
        requestId: failedTurn.requestId, model,
        ...(failedTurn.role === 'supervisor' ? { expectedAgentId: 'plan' } : {}),
      });
      setReport((current) => `${current}\n\nReconciliação confirmada: OperationId ${failedTurn.operationId} foi associado ao RequestId ${failedTurn.requestId} na sessão ${targetSessionId}. AssistantMessageId: ${recovered.assistantMessageId}. Resposta pública recuperada do histórico:\n${recovered.text}\n\nA etapa não foi reiniciada; a Executora não recebeu uma chamada.`);
      setStatus('Resposta do histórico confirmada e operação reconciliada. A S1 continua parada; nenhuma chamada ou etapa foi iniciada.');
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : 'A reconciliação falhou sem uma mensagem textual.';
      setStatus(`A reconciliação foi bloqueada sem alterar o histórico: ${message}`);
    } finally {
      setBusy(false);
    }
  }

  return <>
    <button type="button" className="ai-orchestrator-trigger" disabled={!enabled} onClick={() => setOpen(true)} aria-label="Abrir AI Orchestrator"><Bot size={15} /><span>Orchestrator</span></button>
    {open && createPortal(<div className="ai-orchestrator-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setOpen(false); }}>
      <section className="ai-orchestrator-dialog" role="dialog" aria-modal="true" aria-labelledby="ai-orchestrator-title">
        <header><div><span className="eyebrow">SUPERVISÃO ISOLADA · EXECUÇÃO AUTORIZADA</span><h2 id="ai-orchestrator-title">AI Orchestrator</h2></div><button className="icon-button" aria-label={busy ? 'Ocultar Orchestrator; execução continua' : 'Fechar Orchestrator'} onClick={() => setOpen(false)}><X size={16} /></button></header>
        <p className="ai-orchestrator-notice">GPT Supervisor usa uma sessão OpenCode isolada, sem ferramentas; recebe apenas requisitos e relatórios da Normandy. A Executora permanece na sessão de projeto autorizada.</p>
        <section className="ai-orchestrator-runs" aria-label="Execuções persistidas">
          <strong>Runs salvos neste projeto/worktree</strong>
          <p>Recuperação somente para consulta. Reiniciar ou selecionar um run não reenvia prompts nem aprova etapas.</p>
          <p>Os registros ficam protegidos por DPAPI no perfil Windows; padrões reconhecidos de credenciais são redigidos antes de salvar.</p>
          {persistedRuns.length === 0 ? <small>Nenhum run persistido nesta worktree.</small> : <div className="ai-orchestrator-run-list">
            {persistedRuns.slice().reverse().map((run) => <button key={run.runId} type="button" aria-pressed={selectedPersistedRunId === run.runId}
              onClick={() => setSelectedPersistedRunId(run.runId)}>
              <span>{run.runId}</span><small>{run.status} · {run.operations.length} operação(ões) · {run.decisions.length} decisão(ões)</small>
            </button>)}
          </div>}
          {selectedPersistedRun && <div className="ai-orchestrator-run-details">
            <strong>Estado recuperado: {selectedPersistedRun.status}</strong>
            <dl className="ai-orchestrator-run-fields">
              <div><dt>Executor</dt><dd>{selectedPersistedRun.executorSessionId}</dd></div>
              <div><dt>Supervisor</dt><dd>{selectedPersistedRun.supervisorSessionId}</dd></div>
            </dl>
            {selectedPersistedRun.stages.length > 0 && <div className="ai-orchestrator-run-stages">
              {selectedPersistedRun.stages.map((stage) => <div key={stage.stageId}>
                <strong>{stage.title}</strong><span>{stage.stageId} · {stage.status}</span>
              </div>)}
            </div>}
            {selectedPersistedRun.operations.length > 0 && <details className="ai-orchestrator-run-section">
              <summary>Operações ({selectedPersistedRun.operations.length})</summary>
              <div className="ai-orchestrator-run-section__items">
                {selectedPersistedRun.operations.map((operation) => <details className="ai-orchestrator-run-item" key={operation.operationId}>
                  <summary>{operation.role} · {operation.phase} · {operation.status} · {operation.stageId}</summary>
                  <dl className="ai-orchestrator-run-fields">
                    <div><dt>StageId</dt><dd>{operation.stageId}</dd></div>
                    <div><dt>SessionId</dt><dd>{operation.sessionId}</dd></div>
                    <div><dt>OperationId</dt><dd>{operation.operationId}</dd></div>
                    <div><dt>Agente</dt><dd>{operation.agentId ?? '—'}</dd></div>
                    <div><dt>Modelo</dt><dd>{operation.providerId ?? '—'} / {operation.modelId ?? '—'}</dd></div>
                    <div><dt>Variante</dt><dd>{operation.variant ?? 'padrão'}</dd></div>
                    <div><dt>RequestId</dt><dd>{operation.requestId ?? 'não confirmado'}</dd></div>
                    <div><dt>AssistantMessageId</dt><dd>{operation.assistantMessageId ?? 'não recebido'}</dd></div>
                    <div><dt>Iniciada</dt><dd>{new Date(operation.startedAt).toLocaleString('pt-BR')}</dd></div>
                    <div><dt>Finalizada</dt><dd>{operation.finishedAt === null ? 'não confirmada' : new Date(operation.finishedAt).toLocaleString('pt-BR')}</dd></div>
                  </dl>
                </details>)}
              </div>
            </details>}
            {selectedPersistedRun.reports.length > 0 && <details className="ai-orchestrator-run-section">
              <summary>Relatórios ({selectedPersistedRun.reports.length})</summary>
              <div className="ai-orchestrator-run-section__items">
                {selectedPersistedRun.reports.map((savedReport) => <details className="ai-orchestrator-run-item" key={savedReport.operationId}>
                  <summary>{savedReport.role} · {savedReport.phase} · {savedReport.stageId}</summary>
                  <dl className="ai-orchestrator-run-fields">
                    <div><dt>RunId</dt><dd>{selectedPersistedRun.runId}</dd></div>
                    <div><dt>StageId</dt><dd>{savedReport.stageId}</dd></div>
                    <div><dt>SessionId</dt><dd>{savedReport.sessionId}</dd></div>
                    <div><dt>OperationId</dt><dd>{savedReport.operationId}</dd></div>
                    <div><dt>RequestId</dt><dd>{savedReport.requestId}</dd></div>
                    <div><dt>AssistantMessageId</dt><dd>{savedReport.assistantMessageId}</dd></div>
                    <div><dt>Registrado</dt><dd>{new Date(savedReport.recordedAt).toLocaleString('pt-BR')}</dd></div>
                  </dl>
                  <pre aria-label={`Relatório ${savedReport.role} ${savedReport.operationId}`}>{savedReport.text}</pre>
                </details>)}
              </div>
            </details>}
            {selectedPersistedRun.decisions.length > 0 && <details className="ai-orchestrator-run-section">
              <summary>Decisões ({selectedPersistedRun.decisions.length})</summary>
              <div className="ai-orchestrator-run-section__items">
                {selectedPersistedRun.decisions.map((decision) => <details className="ai-orchestrator-run-item" key={decision.sequence}>
                  <summary>Decisão {decision.sequence} · {decision.source} · {decision.decision} · {decision.stageId}</summary>
                  <dl className="ai-orchestrator-run-fields">
                    <div><dt>StageId</dt><dd>{decision.stageId}</dd></div>
                    <div><dt>Origem</dt><dd>{decision.source}</dd></div>
                    <div><dt>Decisão</dt><dd>{decision.decision}</dd></div>
                    <div><dt>OperationId</dt><dd>{decision.operationId ?? '—'}</dd></div>
                    <div><dt>RequestId</dt><dd>{decision.requestId ?? '—'}</dd></div>
                    <div><dt>AssistantMessageId</dt><dd>{decision.assistantMessageId ?? '—'}</dd></div>
                    <div><dt>ApprovalId</dt><dd>{decision.approvalId ?? '—'}</dd></div>
                    <div><dt>Registrada</dt><dd>{new Date(decision.recordedAt).toLocaleString('pt-BR')}</dd></div>
                  </dl>
                </details>)}
              </div>
            </details>}
          </div>}
        </section>
        {!sessionId && <p role="alert">Selecione uma sessão de projeto antes de iniciar.</p>}
        <label>GPT Supervisor<select value={assignments.supervisor ? `${assignments.supervisor.providerID}::${assignments.supervisor.modelID}` : ''} disabled={busy} onChange={(event) => setRoleModel('supervisor', event.target.value)}><option value="">Escolha provedor/modelo</option>{modelOptions(supervisorOptions).map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}</select></label>
        <label>Normandy Executora<select value={assignments.executor ? `${assignments.executor.providerID}::${assignments.executor.modelID}` : ''} disabled={busy} onChange={(event) => setRoleModel('executor', event.target.value)}><option value="">Escolha provedor/modelo</option>{modelOptions(executorOptions).map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}</select></label>
        <p className="ai-orchestrator-notice"><ShieldCheck size={14} />Limite: 5 chamadas e 30 min por etapa. Continuar adiciona somente 5 chamadas após sua confirmação móvel.</p>
        <div className="ai-orchestrator-history" role="log" aria-live="polite">{history.map((entry, index) => <article key={`${index}-${entry.role}`}><strong>{entry.role === 'user' ? 'Você' : 'GPT Supervisor'}</strong><p>{entry.text}</p></article>)}</div>
        <label>Requisitos<textarea value={requirements} maxLength={12_000} disabled={busy} onChange={(event) => setRequirements(event.target.value)} placeholder="Descreva objetivo, limites e critérios. O alinhamento não executa desenvolvimento." /></label>
         <div className="ai-orchestrator-actions"><button type="button" className="secondary-button" disabled={busy || !requirements.trim() || !assignments.supervisor || !sessionId || !currentModel || !executorAgentId} onClick={() => void align()}>{busy ? <><LoaderCircle className="spin" size={14} /> Trabalhando…</> : 'Conversar com Supervisor'}</button>{recoverableHistoryTurn(report) && !report.includes('Reconciliação confirmada:') && <button type="button" className="secondary-button" disabled={busy} onClick={() => void reconcileFailedTurnFromHistory()}>Reconciliar resposta final pelo histórico</button>}{import.meta.env.DEV && selectedRunMatchesPlan && selectedPersistedRun?.finalReviewResume?.state === 'awaitingApproval' && <button type="button" className="secondary-button" disabled={busy || resumeNeedsRefresh} onClick={() => void displayQaApprovalRequest()}>{qaApprovalDisplayActive ? <><LoaderCircle className="spin" size={14} /> Aguardando aprovação móvel…</> : 'Exibir solicitação +5 no Mobile Bridge (QA)'}</button>}{selectedRunCanResumeFinalReview && <button type="button" className="primary-button" disabled={busy || !sessionId} onClick={() => void resumeFinalReview()}>{busy ? <><LoaderCircle className="spin" size={14} /> {qaApprovalDisplayActive ? 'Solicitação móvel QA…' : 'Retomada em andamento…'}</> : 'Retomar avaliação final do Supervisor'}</button>}{stages.length > 0 && runStarted && !busy && status.startsWith('Orquestração parada:') && <button type="button" className="secondary-button" onClick={() => { setRunStarted(false); setStatus('Reteste preparado; o plano e o relatório anterior foram preservados. Nenhuma execução começou. Use “Autorizar plano e iniciar” somente quando decidir autorizar.'); }}>Preparar reteste (não iniciar)</button>}{stages.length > 0 && !runStarted && <button type="button" className="primary-button" disabled={busy || selectedRunBlocksNewAuthorization} onClick={() => void authorizeAndStart()}><Check size={14} /> Autorizar plano e iniciar</button>}</div>
        {stages.length > 0 && <section className="ai-orchestrator-plan"><strong>{planSummary}</strong>{stages.map((stage) => <article key={stage.stageId}><b>{stage.title}</b><p>{stage.task}</p><small>Critérios: {stage.acceptanceCriteria.join(' · ')}</small></article>)}{!bridgeReady && <p role="alert">O envio exige Mobile Bridge ativo e pelo menos um celular pareado para receber decisões. “Autorizar plano e iniciar” verificará ambos; se faltar algo, explicará o bloqueio sem iniciar chamadas.</p>}</section>}
        {status && <p className="ai-orchestrator-status" role="status">{status}</p>}{report && <pre className="ai-orchestrator-report" aria-label="Relatório completo da orquestração">{report}</pre>}
      </section>
    </div>, document.body)}
  </>;
}
