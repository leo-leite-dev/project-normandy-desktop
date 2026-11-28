import type { ModelSelection } from './opencode';
import { openCode } from './opencode';
import { taskCoordinator } from './task-coordinator';
import { mobileBridge } from './mobile-bridge';
import { withTimeout } from './async-timeout';
import type { OrchestratorRunRecord } from './orchestrator-runs';
import type { OrchestratorOperationContext, WorkspaceContext } from './workspace-state';

export const ORCHESTRATOR_LIMITS = {
  maxCallsPerStage: 5,
  maxRunDurationMs: 30 * 60 * 1_000,
  maxTurnTextBytes: 24 * 1024,
} as const;

const MOBILE_BRIDGE_IPC_TIMEOUT_MS = 10_000;
export const QA_MOBILE_APPROVAL_TIMEOUT_MS = 2 * 60 * 1_000;

export function orchestratorMobileApprovalTimeoutMs(devMode = import.meta.env.DEV): number {
  return devMode ? QA_MOBILE_APPROVAL_TIMEOUT_MS : ORCHESTRATOR_LIMITS.maxRunDurationMs;
}

export type OrchestratorRole = 'supervisor' | 'executor';
export type OrchestratorPhase = 'supervisorPlanning' | 'executorExecution' | 'supervisorReview' | 'executorCorrection' | 'userApproval';
export type OrchestratorCallState = 'notStarted' | 'registered' | 'submitted' | 'accepted' | 'completed' | 'unconfirmed' | 'failed';
export type OrchestratorFailurePoint = 'beforeStart' | 'nativeRegistration' | 'openCodeSubmission' | 'responseValidation' | 'historyRecovery' | 'unknown';
export interface OrchestratorCallDiagnostic {
  runId: string | null;
  stageId: string | null;
  sessionId: string;
  operationId: string;
  requestId: string | null;
  assistantMessageId: string | null;
  role: OrchestratorRole;
  phase: OrchestratorPhase;
  failurePoint: OrchestratorFailurePoint | null;
  state: OrchestratorCallState;
  nativeStarted: boolean;
  sendAttempted: boolean;
  error: string | null;
}
export interface OrchestratorReportEvidence {
  runId: string | null;
  stageId: string;
  attempt: number;
  phase: 'executorExecution' | 'executorCorrection';
  sessionId: string;
  operationId: string;
  requestId: string | null;
  assistantMessageId: string | null;
  correlationConfirmed: boolean;
  report: string;
}
export type OrchestratorReview =
  | { decision: 'approved'; summary: string; criteria: Array<{ criterion: string; evidence: string }> }
  | { decision: 'revise'; correction: string }
  | { decision: 'blocked'; reason: string };
export type OrchestratorApproval =
  | { decision: 'approve'; approvalId?: string; confirmed?: boolean }
  | { decision: 'revise'; instruction: string; approvalId?: string; confirmed?: boolean }
  | { decision: 'pause'; approvalId?: string; confirmed?: boolean };

export interface OrchestratorStage {
  stageId: string;
  title: string;
  task: string;
  executorAction?: string;
  acceptanceCriteria: string[];
}

export type OrchestratorAlignment =
  | { status: 'clarifying'; response: string }
  | { status: 'plan_ready'; response: string; stages: OrchestratorStage[] };

export interface OrchestratorTurn {
  role: OrchestratorRole;
  phase?: OrchestratorPhase;
  operationId?: string;
  orchestrationContext?: OrchestratorOperationContext;
  onCallState?: (state: OrchestratorCallState, requestId?: string | null, error?: string | null, failurePoint?: OrchestratorFailurePoint | null, nativeStarted?: boolean, sendAttempted?: boolean, assistantMessageId?: string | null) => void;
  agentId?: string;
  sessionId: string;
  text: string;
  model: ModelSelection;
  signal: AbortSignal;
}

export interface OrchestratorStageResult {
  runId: string | null;
  stageId: string;
  executorSessionId: string | null;
  supervisorSessionId: string | null;
  status: 'approved' | 'awaitingDecision' | 'paused' | 'blocked' | 'failed';
  summary: string;
  executorReport: string;
  supervisorEvaluation: string;
  supervisorReport?: string;
  pending: string[];
  calls: number;
  callsStarted: number;
  callsAccepted: number;
  corrections: number;
  failedPhase: OrchestratorPhase | null;
  callDiagnostics: OrchestratorCallDiagnostic[];
  correlatedReports: OrchestratorReportEvidence[];
  error?: string;
}

export interface OrchestratorPlanResult {
  status: 'completed' | 'paused' | 'blocked' | 'failed' | 'awaitingDecision';
  completedStages: OrchestratorStageResult[];
  currentStageResult: OrchestratorStageResult | null;
  currentStageId: string | null;
  nextStageId: string | null;
  recommendation: string;
}

export interface OrchestratorDependencies {
  runTurn: (turn: OrchestratorTurn) => Promise<string>;
  waitForApproval: (input: {
    runId: string;
    stage: OrchestratorStage;
    approvalId?: string;
    nextStage?: OrchestratorStage;
    summary: string;
    calls: number;
    elapsedMs: number;
    signal: AbortSignal;
  }) => Promise<OrchestratorApproval>;
  resolveCallLimit?: (input: {
    runId: string;
    stage: OrchestratorStage;
    approvalId?: string;
    calls: number;
    elapsedMs: number;
    pendingCorrection: string;
    executorReport: string;
    supervisorEvaluation: string;
    signal: AbortSignal;
  }) => Promise<
    | { decision: 'continue' | 'pause'; approvalId?: string; confirmed?: boolean }
    | { decision: 'review'; instruction: string; approvalId?: string; confirmed?: boolean }
  >;
  onStatus?: (status: OrchestratorStageResult) => void;
  onDecision?: (decision: {
    stageId: string;
    source: 'user' | 'supervisor';
    decision: string;
    operationId?: string | null;
    requestId?: string | null;
    assistantMessageId?: string | null;
    approvalId?: string | null;
    instruction?: string | null;
    confirmed?: boolean;
  }) => Promise<void>;
  onReport?: (report: {
    stageId: string;
    role: OrchestratorRole;
    phase: 'executorExecution' | 'executorCorrection' | 'supervisorReview';
    sessionId: string;
    operationId: string;
    requestId: string;
    assistantMessageId: string;
    text: string;
  }) => Promise<void>;
  now?: () => number;
}

function errorMessage(reason: unknown): string {
  if (reason instanceof Error) return reason.message;
  if (typeof reason === 'string') return reason;
  if (typeof reason === 'object' && reason !== null && 'message' in reason && typeof reason.message === 'string') return reason.message;
  try { return JSON.stringify(reason) ?? String(reason); } catch { return String(reason); }
}

function effectiveVariant(variant: string | null | undefined): string | null {
  return variant && variant !== 'default' ? variant : null;
}

function matchesAgent(actual: unknown, expected: string): boolean {
  return typeof actual === 'string' && actual.trim().toLowerCase() === expected.trim().toLowerCase();
}

export class OrchestratorTurnError extends Error {
  constructor(
    message: string,
    readonly diagnostic: OrchestratorCallDiagnostic,
  ) {
    super(message);
    this.name = 'OrchestratorTurnError';
  }
}

async function awaitMobileApproval(input: {
  runId: string;
  stage: OrchestratorStage;
  kind: 'stageReview' | 'callLimit';
  approvalId?: string;
  summary: string;
  calls: number;
  elapsedMs: number;
  signal: AbortSignal;
}) {
  const approvalId = input.approvalId ?? crypto.randomUUID();
  if (input.signal.aborted) return null;
  const alreadyAnswered = await withTimeout(
    mobileBridge.takeOrchestratorApproval(approvalId, input.runId, input.stage.stageId),
    MOBILE_BRIDGE_IPC_TIMEOUT_MS,
    'A consulta da decisão móvel excedeu 10 segundos.',
  );
  if (alreadyAnswered) return alreadyAnswered;
  const current = await withTimeout(
    mobileBridge.currentOrchestratorApproval(),
    MOBILE_BRIDGE_IPC_TIMEOUT_MS,
    'A consulta da aprovação móvel pendente excedeu 10 segundos.',
  );
  if (current && (current.approvalId !== approvalId || current.runId !== input.runId || current.stageId !== input.stage.stageId)) {
    throw new Error('Outra aprovação móvel está pendente; nenhuma aprovação foi substituída.');
  }
  if (!current) {
    await withTimeout(mobileBridge.publishOrchestratorApproval({
      approvalId,
      runId: input.runId,
      stageId: input.stage.stageId,
      stageTitle: input.stage.title,
      kind: input.kind,
      summary: boundedApprovalSummary(boundedText(input.summary)),
      callsUsed: input.calls,
      elapsedMs: input.elapsedMs,
    }), MOBILE_BRIDGE_IPC_TIMEOUT_MS, 'A publicação da aprovação móvel excedeu 10 segundos.');
  }
  while (!input.signal.aborted) {
    const bridge = await withTimeout(mobileBridge.status(), MOBILE_BRIDGE_IPC_TIMEOUT_MS,
      'A consulta do Mobile Bridge excedeu 10 segundos durante a aprovação.');
    if (!bridge.running || bridge.pairedDevices.length === 0) break;
    const decision = await withTimeout(
      mobileBridge.takeOrchestratorApproval(approvalId, input.runId, input.stage.stageId),
      MOBILE_BRIDGE_IPC_TIMEOUT_MS,
      'A consulta da decisão móvel excedeu 10 segundos.',
    );
    if (decision) return decision;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  await withTimeout(mobileBridge.cancelOrchestratorApproval(approvalId, input.runId, input.stage.stageId),
    MOBILE_BRIDGE_IPC_TIMEOUT_MS, 'O cancelamento da aprovação móvel excedeu 10 segundos.')
    .catch(() => undefined);
  return null;
}

export function createMobileOrchestratorDependencies(runTurn: OrchestratorDependencies['runTurn']): OrchestratorDependencies {
  return {
    runTurn,
    waitForApproval: async (input) => {
      const decision = await awaitMobileApproval({ ...input, kind: 'stageReview' });
      if (!decision) return { decision: 'pause', confirmed: false };
      if (decision.action === 'pause') return { decision: 'pause', approvalId: decision.approvalId, confirmed: true };
      if (decision.action === 'revise') return { decision: 'revise', instruction: decision.instruction ?? '', approvalId: decision.approvalId, confirmed: true };
      return { decision: 'approve', approvalId: decision.approvalId, confirmed: true };
    },
    resolveCallLimit: async (input) => {
      const decision = await awaitMobileApproval({
        ...input,
        kind: 'callLimit',
        summary: `Limite de chamadas atingido (${input.calls}). Avaliação do Supervisor: ${input.supervisorEvaluation || 'revisão incompleta'}. Pendente/recomendação: ${input.pendingCorrection || 'revise o progresso e decida se autoriza +5 chamadas.'}`,
      });
      if (!decision) return { decision: 'pause', confirmed: false };
      if (decision.action === 'pause') return { decision: 'pause', approvalId: decision.approvalId, confirmed: true };
      if (decision.action === 'continue') return { decision: 'continue', approvalId: decision.approvalId, confirmed: true };
      return { decision: 'review', instruction: decision.instruction ?? 'O usuário pediu revisão manual do progresso.', approvalId: decision.approvalId, confirmed: true };
    },
  };
}

export async function publishQaCallLimitApprovalForDisplay(input: {
  runId: string;
  stage: OrchestratorStage;
  approvalId: string;
  calls: number;
  elapsedMs: number;
}): Promise<void> {
  if (!import.meta.env.DEV) throw new Error('A solicitação de exibição QA só pode ser publicada em modo de desenvolvimento.');
  const summary = boundedApprovalSummary(boundedText([
    'TESTE DE QA — solicitação visual da autorização móvel de +5 chamadas.',
    'Esta solicitação será cancelada após 2 minutos. A resposta móvel não será consumida nem gravada como grant.',
    'Nenhuma retomada, avaliação do Supervisor ou inferência será iniciada por esta ação.',
  ].join('\n')));
  await withTimeout(mobileBridge.publishOrchestratorApproval({
    approvalId: input.approvalId,
    runId: input.runId,
    stageId: input.stage.stageId,
    stageTitle: input.stage.title,
    kind: 'callLimit',
    summary,
    callsUsed: input.calls,
    elapsedMs: input.elapsedMs,
  }), MOBILE_BRIDGE_IPC_TIMEOUT_MS, 'A publicação da solicitação móvel de QA excedeu 10 segundos.');
}

class CallBudgetStop extends Error {
  constructor(readonly decision: 'review' | 'pause', readonly correction: string) {
    super('O Orchestrator aguardará uma decisão sobre o limite de chamadas.');
  }
}

function responseRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('O OpenCode não retornou uma resposta estruturada para o turno do Orchestrator.');
  }
  return value as Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function publicTextParts(value: unknown): string {
  if (!Array.isArray(value)) return '';
  return value.flatMap((part) => isRecord(part) && part.type === 'text' && typeof part.text === 'string' ? [part.text] : []).join('\n').trim();
}

export function createOpenCodeTurnRunner(context: WorkspaceContext) {
  if (context.instance !== 'project' || !context.projectId || !context.worktreeId || !context.directory) {
    throw new Error('O Orchestrator exige uma sessão vinculada a projeto e worktree registrados.');
  }

  return async (turn: OrchestratorTurn): Promise<string> => {
    const operationId = turn.operationId ?? crypto.randomUUID();
    const phase = turn.phase ?? (turn.role === 'executor' ? 'executorExecution' : 'supervisorPlanning');
    let state: OrchestratorCallState = 'notStarted';
    let failurePoint: OrchestratorFailurePoint | null = null;
    let requestId: string | null = null;
    let assistantMessageId: string | null = null;
    let nativeStarted = false;
    let sendAttempted = false;
    const update = (next: OrchestratorCallState, nextRequestId?: string | null, error?: string | null, nextAssistantMessageId?: string | null) => {
      state = next;
      if (nextRequestId !== undefined) requestId = nextRequestId;
      if (nextAssistantMessageId !== undefined) assistantMessageId = nextAssistantMessageId;
      turn.onCallState?.(state, requestId, error, failurePoint, nativeStarted, sendAttempted, assistantMessageId);
    };
    const fail = (reason: unknown): OrchestratorTurnError => {
      const message = errorMessage(reason);
      update(state === 'notStarted' ? 'failed' : requestId ? 'unconfirmed' : 'failed', requestId, message);
      return new OrchestratorTurnError(message, {
        runId: turn.orchestrationContext?.runId ?? null,
        stageId: turn.orchestrationContext?.stageId ?? null,
        sessionId: turn.sessionId,
        operationId,
        requestId,
        assistantMessageId,
        role: turn.role,
        phase,
        failurePoint,
        state,
        nativeStarted,
        sendAttempted,
        error: message,
      });
    };
    if (turn.signal.aborted) {
      failurePoint = 'beforeStart';
      throw fail(new Error('O turno foi cancelado antes do envio.'));
    }
    const agentId = turn.role === 'supervisor' ? 'plan' : turn.agentId ?? null;
    try {
      failurePoint = 'nativeRegistration';
      const nativeOperation = await taskCoordinator.beginNative(context, {
        operationId,
        sessionId: turn.sessionId,
        kind: 'chat',
        providerId: turn.model.providerID,
        modelId: turn.model.modelID,
        variant: turn.model.variant ?? null,
        agentId,
        requestId: null,
        ...(turn.orchestrationContext ? { orchestratorContext: turn.orchestrationContext } : {}),
      });
      nativeStarted = true;
      update('registered');
      if (turn.orchestrationContext) {
        const persisted = nativeOperation.orchestratorContext;
        const expected = turn.orchestrationContext;
        if (nativeOperation.operationId !== operationId || nativeOperation.sessionId !== turn.sessionId
          || nativeOperation.agentId !== agentId || !persisted
          || persisted.runId !== expected.runId || persisted.stageId !== expected.stageId
          || persisted.role !== expected.role || persisted.phase !== expected.phase) {
          throw new Error('O TaskCoordinator não confirmou a correlação RunId/StageId/operação/sessão/agente; nenhum prompt foi enviado.');
        }
      }
      failurePoint = 'openCodeSubmission';
      sendAttempted = true;
      update('submitted');
      const raw = await openCode.send(
        context.directory,
        turn.sessionId,
        turn.text,
        turn.model,
        [],
        null,
        context.directory,
        operationId,
        taskCoordinator.instanceId,
        agentId,
      );
      failurePoint = 'responseValidation';
      const response = responseRecord(raw);
      const info = responseRecord(response.info);
      if (info.sessionID !== turn.sessionId || typeof info.parentID !== 'string' || typeof info.id !== 'string') {
        throw new Error('A resposta do OpenCode não confirmou a sessão e os IDs de mensagem deste turno.');
      }
      const confirmedRequestId = info.parentID;
      const confirmedAssistantMessageId = info.id;
      requestId = confirmedRequestId;
      assistantMessageId = confirmedAssistantMessageId;
      const expectedResponseAgent = turn.role === 'supervisor' ? 'plan' : null;
      if (expectedResponseAgent && !matchesAgent(info.agent, expectedResponseAgent)) {
        const reportedAgent = typeof info.agent === 'string' ? info.agent : 'ausente';
        throw new Error(`O OpenCode identificou a resposta como agente ${reportedAgent}; o turno Supervisor solicitou plan. A resposta foi recusada.`);
      }
      update('accepted', requestId, null, assistantMessageId);
      const parts = Array.isArray(response.parts) ? response.parts : [];
      const text = parts.flatMap((part) => {
        if (typeof part !== 'object' || part === null || Array.isArray(part)) return [];
        const item = part as Record<string, unknown>;
        return item.type === 'text' && typeof item.text === 'string' ? [item.text] : [];
      }).join('\n');
      const result = boundedText(text);
      await taskCoordinator.confirmCompletedResponse(context, operationId, confirmedRequestId, confirmedAssistantMessageId);
      update('completed', requestId, null, assistantMessageId);
      return result;
    } catch (reason) {
      await taskCoordinator.refreshNativeSnapshot().catch(() => undefined);
      const operation = taskCoordinator.getOperation(context, operationId);
      nativeStarted = nativeStarted || operation !== null;
      requestId = operation?.requestId ?? requestId;
      assistantMessageId = operation?.result?.assistantMessageId ?? assistantMessageId;
      if (operation?.requestId) {
        try {
          const history = await openCode.messages(context.directory, turn.sessionId);
          const recovered = recoverTurnFromHistory(history, turn.sessionId, operation.requestId, turn.model,
            turn.role === 'supervisor' ? 'plan' : undefined);
          if (recovered) {
            await taskCoordinator.reconcileNativeResponse(context, operationId, operation.requestId);
            update('completed', operation.requestId, null, recovered.assistantMessageId);
            return recovered.text;
          }
        } catch { /* mantém o erro original se o histórico também não puder ser reconciliado */ }
      }
      if (operation) {
        failurePoint = operation.requestId ? 'historyRecovery' : failurePoint;
        taskCoordinator.markStatus(context, operationId, 'failed', errorMessage(reason));
      }
      throw fail(reason);
    }
  };
}

export function recoverTurnFromHistory(history: readonly unknown[], sessionId: string, requestId: string, model: ModelSelection, expectedAgentId?: string): { assistantMessageId: string; text: string } | null {
  const responses = history.flatMap((entry) => {
    if (!isRecord(entry) || !isRecord(entry.info)) return [];
    const info = entry.info;
    const actualModel = isRecord(info.model) ? info.model : null;
    if (info.role !== 'assistant' || info.parentID !== requestId || info.sessionID !== sessionId
      || (expectedAgentId !== undefined && !matchesAgent(info.agent, expectedAgentId))
      || actualModel?.providerID !== model.providerID
      || (actualModel?.modelID ?? actualModel?.id) !== model.modelID
      || (model.variant !== undefined && actualModel?.variant !== model.variant)) return [];
    const text = publicTextParts(entry.parts);
    return text && typeof info.id === 'string' ? [{ assistantMessageId: info.id, text }] : [];
  });
  const response = responses.at(-1);
  return response ? { assistantMessageId: response.assistantMessageId, text: boundedText(response.text) } : null;
}

export async function reconcileOrchestratorTurnFromHistory(input: {
  context: WorkspaceContext;
  operationId: string;
  sessionId: string;
  requestId: string;
  model: ModelSelection;
  expectedAgentId?: string;
}): Promise<{ assistantMessageId: string; text: string }> {
  const validIdentifier = (value: string) => /^[A-Za-z0-9_-]{1,256}$/.test(value);
  if (input.context.instance !== 'project' || !input.context.projectId || !input.context.worktreeId
    || !input.context.directory || !validIdentifier(input.operationId) || !validIdentifier(input.sessionId)
    || !validIdentifier(input.requestId) || !input.model.providerID.trim() || !input.model.modelID.trim()) {
    throw new Error('A correlação para recuperar o turno OpenCode está incompleta ou inválida.');
  }

  await taskCoordinator.refreshNativeSnapshot();
  const operation = taskCoordinator.getOperation(input.context, input.operationId);
  if (!operation || operation.kind !== 'chat' || operation.sessionId !== input.sessionId || !operation.agentId
    || (input.expectedAgentId !== undefined && !matchesAgent(operation.agentId, input.expectedAgentId))
    || operation.requestId !== input.requestId || operation.providerId !== input.model.providerID
    || operation.modelId !== input.model.modelID || effectiveVariant(operation.variant) !== effectiveVariant(input.model.variant)
    || !['failed', 'unconfirmed', 'completed'].includes(operation.status)) {
    throw new Error('O OperationId não corresponde à sessão, RequestId, modelo e estado desta tentativa.');
  }

  const history = await openCode.messages(input.context.directory, input.sessionId);
  const recovered = recoverTurnFromHistory(history, input.sessionId, input.requestId, input.model, input.expectedAgentId);
  if (!recovered) {
    throw new Error('O histórico não contém uma resposta pública da mesma sessão, RequestId e modelo.');
  }
  await taskCoordinator.reconcileNativeResponse(input.context, input.operationId, input.requestId);
  return recovered;
}

export async function recoverLatestOrchestratorHistoryFailure(input: {
  context: WorkspaceContext;
  sessionId: string;
  executorSessionId?: string;
  supervisorModel: ModelSelection;
  stages: readonly OrchestratorStage[];
}): Promise<{ runId: string | null; stage: OrchestratorStage; executorSessionId: string | null; supervisorSessionId: string; operationId: string; requestId: string; assistantMessageId: string; text: string; error: string } | null> {
  if (input.context.instance !== 'project' || !input.context.projectId || !input.context.worktreeId
    || !input.context.directory || !input.sessionId || input.stages.length === 0) return null;
  await taskCoordinator.refreshNativeSnapshot();
  const sessionOperations = taskCoordinator.snapshot().operations.filter((operation) =>
    operation.instance === 'project'
      && operation.projectId === input.context.projectId
      && operation.worktreeId === input.context.worktreeId
      && operation.sessionId === input.sessionId
  );
  const operations = sessionOperations
    .filter((operation) => operation.kind === 'chat'
      && operation.agentId?.toLowerCase() === 'plan'
      && operation.providerId === input.supervisorModel.providerID
      && operation.modelId === input.supervisorModel.modelID
      && effectiveVariant(operation.variant) === effectiveVariant(input.supervisorModel.variant)
      && operation.requestId !== null
      && (operation.status === 'failed' || operation.status === 'unconfirmed'
        || (operation.status === 'completed' && operation.result?.assistantMessageId == null)))
    .sort((left, right) => right.startedAt - left.startedAt);
  if (operations.length === 0) {
    const unresolved = sessionOperations.filter((operation) => operation.kind === 'chat'
      && operation.requestId !== null
      && (operation.status === 'failed' || operation.status === 'unconfirmed'
        || (operation.status === 'completed' && operation.result?.assistantMessageId == null)));
    if (unresolved.length === 0) return null;
    const summary = unresolved.map((operation) =>
      `${operation.operationId}:${operation.status}:${operation.agentId ?? 'sem-agent'}:${operation.providerId ?? 'sem-provider'}/${operation.modelId ?? 'sem-model'}:${operation.requestId ?? 'sem-request'}`,
    ).join(', ');
    throw new Error(`Nenhuma operação corresponde ao modelo do Supervisor nesta sessão. Operações encontradas: ${summary}`);
  }

  const history = await openCode.messages(input.context.directory, input.sessionId);
  for (const operation of operations) {
    const requestId = operation.requestId;
    const expectedAgentId = operation.agentId;
    if (!requestId || !expectedAgentId || !matchesAgent(expectedAgentId, 'plan')) continue;
    const user = history.find((entry) => isRecord(entry) && isRecord(entry.info)
      && entry.info.role === 'user' && entry.info.sessionID === input.sessionId
      && entry.info.id === requestId);
    if (!isRecord(user)) continue;
    const userText = publicTextParts(user.parts);
    if (!userText.startsWith('Planeje somente a etapa a seguir para a Normandy executar.')) continue;
    const stage = input.stages.find((candidate) => userText.includes(`Etapa: ${candidate.title}`)
      && userText.includes(`Tarefa autorizada: ${candidate.task}`));
    if (!stage) continue;

    const assistant = history.find((entry) => {
      if (!isRecord(entry) || !isRecord(entry.info)) return false;
      const info = entry.info;
      const model = isRecord(info.model) ? info.model : null;
      const time = isRecord(info.time) ? info.time : null;
      return info.role === 'assistant' && info.sessionID === input.sessionId
        && matchesAgent(info.agent, expectedAgentId)
        && info.parentID === requestId
        && model?.providerID === input.supervisorModel.providerID
        && (model?.modelID ?? model?.id) === input.supervisorModel.modelID
        && (input.supervisorModel.variant === undefined || model?.variant === input.supervisorModel.variant)
        && typeof info.id === 'string' && Number.isSafeInteger(time?.completed)
        && publicTextParts(entry.parts).length > 0;
    });
    if (!isRecord(assistant) || !isRecord(assistant.info) || typeof assistant.info.id !== 'string') continue;
    const text = boundedText(publicTextParts(assistant.parts));
    return {
      runId: operation.orchestratorContext?.runId ?? null,
      stage,
      executorSessionId: input.executorSessionId ?? null,
      supervisorSessionId: input.sessionId,
      operationId: operation.operationId,
      requestId,
      assistantMessageId: assistant.info.id,
      text,
      error: operation.error ?? 'A resposta foi persistida, mas o TaskCoordinator não confirmou o resultado.',
    };
  }
  return null;
}

export async function recoverLatestOrchestratorAlignment(input: {
  context: WorkspaceContext;
  sessionId: string;
  supervisorModel: ModelSelection;
}): Promise<{ userText: string; supervisorText: string; alignment: OrchestratorAlignment | null } | null> {
  if (input.context.instance !== 'project' || !input.context.directory) return null;
  const history = await openCode.messages(input.context.directory, input.sessionId);
  const userEntries = history.flatMap((entry) => {
    if (!isRecord(entry) || !isRecord(entry.info) || entry.info.role !== 'user' || entry.info.sessionID !== input.sessionId
      || typeof entry.info.id !== 'string') return [];
    const text = publicTextParts(entry.parts);
    return text.includes('Você é o GPT Supervisor da Normandy. Converse para alinhar escopo')
      ? [{ id: entry.info.id, text }] : [];
  });
  const latest = userEntries.at(-1);
  if (!latest) return null;
  const response = recoverTurnFromHistory(history, input.sessionId, latest.id, input.supervisorModel, 'plan');
  if (!response) return null;
  let alignment: OrchestratorAlignment | null = null;
  try { alignment = parseOrchestratorAlignmentResponse(response.text); } catch { /* keep the public text available for review */ }
  return { userText: latest.text, supervisorText: response.text, alignment };
}

function boundedText(value: string): string {
  const text = value.trim();
  if (!text || new TextEncoder().encode(text).byteLength > ORCHESTRATOR_LIMITS.maxTurnTextBytes) {
    throw new Error('A resposta do Orchestrator está vazia ou excede o limite de 24 KiB.');
  }
  return text;
}

function boundedApprovalSummary(value: string): string {
  const redacted = value.trim()
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redigido]')
    .replace(/\b(?:sk|rk|pk)-[A-Za-z0-9_-]{16,}\b/g, '[credencial redigida]')
    .replace(/\b(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|password)\s*[:=]\s*[^\s,;]+/gi, '[credencial redigida]')
    .replace(/[A-Za-z]:\\[^\s\r\n]+/g, '[caminho local ocultado]');
  const encoder = new TextEncoder();
  const bytes = encoder.encode(redacted);
  if (bytes.byteLength <= 7_500) return redacted;
  const prefix = new TextDecoder().decode(bytes.slice(0, 7_400));
  return `${prefix}\n[Relatório abreviado para caber na central móvel; o relatório completo permanece no Desktop.]`;
}

function parseReview(value: string, acceptanceCriteria: readonly string[]): OrchestratorReview {
  let decoded: unknown;
  try {
    decoded = JSON.parse(value);
  } catch {
    throw new Error('O supervisor não retornou uma revisão estruturada válida; a etapa foi pausada.');
  }
  if (typeof decoded !== 'object' || decoded === null || Array.isArray(decoded)) {
    throw new Error('A revisão do supervisor não corresponde ao contrato esperado.');
  }
  const review = decoded as Record<string, unknown>;
  if (review.decision === 'approved' && typeof review.summary === 'string' && Array.isArray(review.criteria)
    && review.criteria.length === acceptanceCriteria.length) {
    const criteria = review.criteria.map((item, index) => {
      if (!isRecord(item) || item.criterion !== acceptanceCriteria[index] || item.passed !== true
        || typeof item.evidence !== 'string' || !item.evidence.trim() || item.evidence.length > 2_000) {
        throw new Error(`O GPT Supervisor não confirmou com evidência o critério obrigatório ${index + 1}; a etapa não será concluída.`);
      }
      return { criterion: acceptanceCriteria[index]!, evidence: item.evidence };
    });
    return { decision: 'approved', summary: boundedText(review.summary), criteria };
  }
  if (review.decision === 'revise' && typeof review.correction === 'string') {
    return { decision: 'revise', correction: boundedText(review.correction) };
  }
  if (review.decision === 'blocked' && typeof review.reason === 'string') {
    return { decision: 'blocked', reason: boundedText(review.reason) };
  }
  throw new Error('A revisão do supervisor não corresponde ao contrato esperado.');
}

function buildReviewPrompt(
  stage: OrchestratorStage,
  approvedPlanSummary: string,
  reports: readonly OrchestratorReportEvidence[],
  operations: readonly OrchestratorCallDiagnostic[],
  correction?: string,
): string {
  const correlation = {
    runId: reports[0]?.runId ?? null,
    stageId: stage.stageId,
    reports: reports.map((report) => ({
      attempt: report.attempt,
      phase: report.phase,
      sessionId: report.sessionId,
      operationId: report.operationId,
      requestId: report.requestId,
      assistantMessageId: report.assistantMessageId,
      correlationConfirmed: report.correlationConfirmed,
      text: report.report,
    })),
    operations: operations.map((operation) => ({
      runId: operation.runId,
      stageId: operation.stageId,
      role: operation.role,
      phase: operation.phase,
      sessionId: operation.sessionId,
      operationId: operation.operationId,
      requestId: operation.requestId,
      assistantMessageId: operation.assistantMessageId,
      state: operation.state,
    })),
  };
  return boundedText([
    'Você é o GPT Supervisor da Normandy. Não leia nem inspecione código, arquivos ou ferramentas; considere somente o relatório textual da Normandy e os critérios fornecidos nesta mensagem.',
    'Retorne somente JSON válido: {"decision":"approved","summary":"relato curto do que foi feito e dos testes, sem código, caminhos locais ou segredos","criteria":[{"criterion":"critério literal","passed":true,"evidence":"evidência observável sem caminhos locais ou segredos"}]}, {"decision":"revise","correction":"..."} ou {"decision":"blocked","reason":"..."}.',
    'Só aprove se retornar exatamente um item para cada critério literal, todos com passed=true e evidência observável. Sem evidência ou critério falho, solicite revise ou blocked. O resumo/evidências serão mostrados no celular pareado: não inclua código, caminhos absolutos, tokens ou credenciais. Não peça ações destrutivas, publicação, alteração de credenciais ou ampliação de escopo.',
    `Resumo do plano aprovado: ${boundedText(approvedPlanSummary)}`,
    `Etapa: ${stage.title}`,
    `Objetivo autorizado: ${stage.task}`,
    stage.executorAction ? `Ação inicial delegada à Executora: ${stage.executorAction}` : '',
    `Critérios de aceite obrigatórios: ${stage.acceptanceCriteria.join('; ')}`,
    correction ? `Correção solicitada anteriormente: ${correction}` : '',
    'A estrutura de correlação a seguir foi montada pelo Orchestrator a partir dos OperationIds, RequestIds, AssistantMessageIds, sessões e estados confirmados pelo TaskCoordinator/OpenCode. Esses IDs são autoritativos; não exija que a Executora os repita no texto. Não invente IDs nem considere correlação confirmada quando correlationConfirmed for false.',
    `Relatórios e correlação do Orchestrator:\n${boundedText(JSON.stringify(correlation))}`,
  ].filter(Boolean).join('\n\n'));
}

function buildExecutionPrompt(attemptAction: string): string {
  return [
    'Você é a Normandy Executora. Execute somente a ação única desta tentativa na sessão de projeto autorizada.',
    'Não avalie o plano ou os critérios, não declare aprovação da etapa, não decida se uma correção é necessária e não execute ações futuras ou corretivas por iniciativa própria. Após esta ação, pare e envie um relatório factual ao Orchestrator.',
    'O Orchestrator controla RunId, OperationId, RequestId, correlação, estado da tentativa e encaminhamento dos relatórios. Não invente, altere ou reutilize IDs, não reenvie prompts e não contate o Supervisor diretamente.',
    'Respeite as permissões efetivamente concedidas pelo OpenCode. Se uma ferramenta estiver indisponível, negada ou exigir autorização, pare e relate o bloqueio; não aprove permissões automaticamente.',
    'Relate apenas ações observadas, resultado da tentativa, leituras/verificações realmente realizadas e bloqueios. Não copie código, dumps, paths absolutos, tokens ou credenciais. Não declare verificações que não executou.',
    `Ação desta tentativa (somente):\n${boundedText(attemptAction)}`,
  ].filter(Boolean).join('\n\n');
}

export async function alignOrchestratorRequirements(input: {
  sessionId: string;
  requirements: string;
  history: readonly { role: 'user' | 'supervisor'; text: string }[];
  supervisorModel: ModelSelection;
  signal?: AbortSignal;
}, runTurn: OrchestratorDependencies['runTurn']): Promise<OrchestratorAlignment> {
  const requirements = boundedText(input.requirements);
  const conversation = input.history.slice(-12).map((entry) => `${entry.role}: ${boundedText(entry.text)}`).join('\n\n');
  const response = boundedText(await runTurn({
    role: 'supervisor',
    sessionId: input.sessionId,
    model: input.supervisorModel,
    signal: input.signal ?? AbortSignal.timeout(ORCHESTRATOR_LIMITS.maxRunDurationMs),
    text: [
      'Você é o GPT Supervisor da Normandy. Converse para alinhar escopo, limites e critérios antes de qualquer execução.',
      'Retorne somente JSON: {"status":"clarifying","response":"pergunta/resumo"} ou {"status":"plan_ready","response":"resumo do plano","stages":[{"stageId":"s1","title":"...","task":"objetivo geral para revisão do Supervisor","executorAction":"uma única ação delimitada para a primeira tentativa da Executora","acceptanceCriteria":["..."]}]}.',
      'Não autorize nem inicie desenvolvimento. O usuário deverá aprovar explicitamente o plano depois desta conversa.',
      'Separe a ação inicial da Executora (`executorAction`) do objetivo/escopo geral (`task`), dos critérios de avaliação e das correções futuras. Cada Executor recebe uma única ação da tentativa atual; o Orchestrator mantém RunId/correlação e o Supervisor avalia relatórios e solicita correções em turnos posteriores.',
      'Não inclua ações sensíveis como se já estivessem autorizadas.',
      conversation ? `Histórico de alinhamento:\n${conversation}` : '',
      `Nova mensagem do usuário:\n${requirements}`,
    ].filter(Boolean).join('\n\n'),
  }));
  return parseOrchestratorAlignmentResponse(response, true);
}

export function parseOrchestratorAlignmentResponse(response: string, requireExecutorAction = false): OrchestratorAlignment {
  let decoded: unknown;
  try { decoded = JSON.parse(response); } catch { throw new Error('O GPT Supervisor não retornou alinhamento estruturado válido.'); }
  if (typeof decoded !== 'object' || decoded === null || Array.isArray(decoded)) throw new Error('A resposta de alinhamento do Supervisor está inválida.');
  const value = decoded as Record<string, unknown>;
  if (typeof value.response !== 'string' || !value.response.trim() || value.response.length > 12_000) throw new Error('A resposta pública do Supervisor está vazia ou excede o limite.');
  if (value.status === 'clarifying') return { status: 'clarifying', response: value.response };
  if (value.status !== 'plan_ready' || !Array.isArray(value.stages) || value.stages.length < 1 || value.stages.length > 20) {
    throw new Error('O plano do Supervisor não corresponde ao contrato esperado.');
  }
  const stages = value.stages.map((item, index): OrchestratorStage => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new Error('Uma etapa do plano está inválida.');
    const stage = item as Record<string, unknown>;
    if (typeof stage.stageId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(stage.stageId)
      || typeof stage.title !== 'string' || !stage.title.trim() || stage.title.length > 160
      || typeof stage.task !== 'string' || !stage.task.trim() || stage.task.length > 4_000
      || !Array.isArray(stage.acceptanceCriteria) || stage.acceptanceCriteria.length < 1 || stage.acceptanceCriteria.length > 12
      || stage.acceptanceCriteria.some((criterion) => typeof criterion !== 'string' || !criterion.trim() || criterion.length > 500)) {
      throw new Error(`A etapa ${index + 1} do plano não passou na validação.`);
    }
    if (stage.executorAction !== undefined
      && (typeof stage.executorAction !== 'string' || !stage.executorAction.trim() || stage.executorAction.length > 4_000)) {
      throw new Error(`A ação inicial da Executora na etapa ${index + 1} não passou na validação.`);
    }
    if (requireExecutorAction && typeof stage.executorAction !== 'string') {
      throw new Error(`A etapa ${index + 1} não define uma ação única para a tentativa inicial da Executora.`);
    }
    return {
      stageId: stage.stageId,
      title: stage.title,
      task: stage.task,
      ...(typeof stage.executorAction === 'string' ? { executorAction: stage.executorAction } : {}),
      acceptanceCriteria: stage.acceptanceCriteria as string[],
    };
  });
  if (new Set(stages.map((stage) => stage.stageId)).size !== stages.length) throw new Error('O plano contém IDs de etapa duplicados.');
  return { status: 'plan_ready', response: value.response, stages };
}

export function preserveQaArtifactAcceptanceLiteral(
  originalRequirements: string,
  alignment: OrchestratorAlignment,
): { alignment: OrchestratorAlignment; corrected: boolean } {
  const requiredLiteral = 'Normandy AI Orchestrator QA passed.';
  const missingFinalPeriod = '`Normandy AI Orchestrator QA passed`';
  const exactLiteral = '`Normandy AI Orchestrator QA passed.`';
  if (alignment.status !== 'plan_ready' || !originalRequirements.includes('orchestrator-result.txt')
    || !originalRequirements.includes(requiredLiteral)) {
    return { alignment, corrected: false };
  }
  const replace = (value: string) => value
    .replaceAll(missingFinalPeriod, exactLiteral)
    .replaceAll('`DRAFT: Normandy AI Orchestrator QA passed`', '`DRAFT: Normandy AI Orchestrator QA passed.`');
  const stages = alignment.stages.map((stage) => {
    const task = replace(stage.task);
    const executorAction = stage.executorAction ? replace(stage.executorAction) : undefined;
    const acceptanceCriteria = stage.acceptanceCriteria.map(replace);
    return { ...stage, task, ...(executorAction ? { executorAction } : {}), acceptanceCriteria };
  });
  const response = replace(alignment.response);
  const corrected = response !== alignment.response || stages.some((stage, index) =>
    stage.task !== alignment.stages[index]?.task
      || stage.executorAction !== alignment.stages[index]?.executorAction
      || stage.acceptanceCriteria.some((criterion, criterionIndex) => criterion !== alignment.stages[index]?.acceptanceCriteria[criterionIndex]));
  return { alignment: { ...alignment, response, stages }, corrected };
}

export async function runOrchestratorStage(input: {
  runId: string;
  sessionId: string;
  supervisorSessionId: string;
  stage: OrchestratorStage;
  approvedPlanSummary: string;
  nextStage?: OrchestratorStage;
  supervisorModel: ModelSelection;
  executorModel: ModelSelection;
  executorAgentId: string;
  signal?: AbortSignal;
}, dependencies: OrchestratorDependencies): Promise<OrchestratorStageResult> {
  const now = dependencies.now ?? Date.now;
  const startedAt = now();
  const timeout = AbortSignal.timeout(ORCHESTRATOR_LIMITS.maxRunDurationMs);
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
  let calls = 0;
  let corrections = 0;
  let callAllowance = ORCHESTRATOR_LIMITS.maxCallsPerStage;
  let summary = '';
  let executorReport = '';
  let supervisorEvaluation = '';
  let supervisorReport = '';
  let currentPhase: OrchestratorPhase | null = null;
  let callDiagnostics: OrchestratorCallDiagnostic[] = [];
  const pending: string[] = [];
  const correlatedReports: OrchestratorReportEvidence[] = [];
  const result = (status: OrchestratorStageResult['status'], error?: string): OrchestratorStageResult => {
    const failedCall = [...callDiagnostics].reverse().find((call) => call.error !== null);
    const value: OrchestratorStageResult = {
      runId: input.runId,
      stageId: input.stage.stageId,
      executorSessionId: input.sessionId,
      supervisorSessionId: input.supervisorSessionId,
      status,
      summary,
      executorReport,
      supervisorEvaluation,
      supervisorReport,
      pending: [...pending],
      calls,
      callsStarted: callDiagnostics.filter((call) => call.nativeStarted).length,
      callsAccepted: callDiagnostics.filter((call) => call.requestId !== null).length,
      corrections,
      failedPhase: failedCall?.phase ?? (status === 'failed' ? currentPhase : null),
      callDiagnostics: callDiagnostics.map((call) => ({ ...call })),
      correlatedReports: correlatedReports.map((report) => ({ ...report })),
      ...(error ? { error } : {}),
    };
    dependencies.onStatus?.(value);
    return value;
  };
  let pendingCorrection = '';
  const turn = async (phase: OrchestratorOperationContext['phase'], role: OrchestratorRole, model: ModelSelection, text: string, targetSessionId = input.sessionId): Promise<{ text: string; diagnostic: OrchestratorCallDiagnostic }> => {
    currentPhase = phase;
    if (signal.aborted || now() - startedAt >= ORCHESTRATOR_LIMITS.maxRunDurationMs) {
      throw new Error('O limite de tempo do Orchestrator foi atingido; nenhuma nova chamada será iniciada.');
    }
    if (calls >= callAllowance) {
      const resolution = await dependencies.resolveCallLimit?.({
        runId: input.runId,
        stage: input.stage,
        calls,
        elapsedMs: Math.max(0, now() - startedAt),
        pendingCorrection,
        executorReport,
        supervisorEvaluation,
        signal,
      }) ?? { decision: 'pause' as const };
      if (resolution.decision === 'continue') {
        await dependencies.onDecision?.({ stageId: input.stage.stageId, source: 'user', decision: 'continue', approvalId: resolution.approvalId, confirmed: resolution.confirmed !== false });
        callAllowance += ORCHESTRATOR_LIMITS.maxCallsPerStage;
      } else {
        await dependencies.onDecision?.({ stageId: input.stage.stageId, source: 'user', decision: resolution.decision === 'review' ? 'revise' : 'pause', approvalId: resolution.approvalId, confirmed: resolution.confirmed !== false });
        throw new CallBudgetStop(resolution.decision, resolution.decision === 'review' ? boundedText(resolution.instruction) : pendingCorrection);
      }
    }
    calls += 1;
    const diagnostic: OrchestratorCallDiagnostic = {
      runId: input.runId,
      stageId: input.stage.stageId,
      sessionId: targetSessionId,
      operationId: crypto.randomUUID(), requestId: null, role, phase,
      assistantMessageId: null,
      failurePoint: null, state: 'notStarted', nativeStarted: false, sendAttempted: false, error: null,
    };
    callDiagnostics.push(diagnostic);
    const onCallState: NonNullable<OrchestratorTurn['onCallState']> = (state, requestId, error, failurePoint, nativeStarted, sendAttempted, assistantMessageId) => {
      diagnostic.state = state;
      if (requestId !== undefined) diagnostic.requestId = requestId;
      if (assistantMessageId !== undefined) diagnostic.assistantMessageId = assistantMessageId;
      if (error !== undefined) diagnostic.error = error;
      if (failurePoint !== undefined) diagnostic.failurePoint = failurePoint;
      if (nativeStarted !== undefined) diagnostic.nativeStarted = nativeStarted;
      if (sendAttempted !== undefined) diagnostic.sendAttempted = sendAttempted;
    };
    try {
      const response = await dependencies.runTurn({
        role,
        phase,
        operationId: diagnostic.operationId,
        onCallState,
        ...(role === 'executor' ? { agentId: input.executorAgentId } : {}),
        orchestrationContext: { runId: input.runId, stageId: input.stage.stageId, role, phase },
        sessionId: targetSessionId,
        text,
        model,
        signal,
      });
      if (diagnostic.state === 'notStarted') diagnostic.state = 'completed';
      return { text: boundedText(response), diagnostic };
    } catch (reason) {
      if (reason instanceof OrchestratorTurnError) Object.assign(diagnostic, reason.diagnostic);
      else {
        diagnostic.error = errorMessage(reason);
        diagnostic.failurePoint = 'unknown';
        if (diagnostic.state === 'notStarted') diagnostic.state = 'failed';
      }
      throw reason;
    }
  };

  const correlateExecutorReport = (turnResult: { text: string; diagnostic: OrchestratorCallDiagnostic }, attempt: number): OrchestratorReportEvidence => {
    const diagnostic = turnResult.diagnostic;
    const phase = diagnostic.phase;
    const correlationConfirmed = diagnostic.role === 'executor'
      && (phase === 'executorExecution' || phase === 'executorCorrection')
      && diagnostic.runId === input.runId
      && diagnostic.stageId === input.stage.stageId
      && diagnostic.sessionId === input.sessionId
      && diagnostic.state === 'completed'
      && diagnostic.nativeStarted && diagnostic.sendAttempted
      && typeof diagnostic.operationId === 'string' && diagnostic.operationId.trim().length > 0
      && typeof diagnostic.requestId === 'string' && diagnostic.requestId.trim().length > 0
      && typeof diagnostic.assistantMessageId === 'string' && diagnostic.assistantMessageId.trim().length > 0
      && !correlatedReports.some((existing) => existing.operationId === diagnostic.operationId
        || existing.requestId === diagnostic.requestId
        || existing.assistantMessageId === diagnostic.assistantMessageId);
    return {
      runId: diagnostic.runId,
      stageId: diagnostic.stageId ?? '',
      attempt,
      phase: phase === 'executorCorrection' ? 'executorCorrection' : 'executorExecution',
      sessionId: diagnostic.sessionId,
      operationId: diagnostic.operationId,
      requestId: diagnostic.requestId,
      assistantMessageId: diagnostic.assistantMessageId,
      correlationConfirmed,
      report: turnResult.text,
    };
  };
  const persistExecutorReport = (evidence: OrchestratorReportEvidence) => {
    if (!evidence.correlationConfirmed || !evidence.requestId || !evidence.assistantMessageId) {
      throw new Error('O relatório não tem uma correlação completa para persistência.');
    }
    return {
      stageId: evidence.stageId,
      role: 'executor' as const,
      phase: evidence.phase,
      sessionId: evidence.sessionId,
      operationId: evidence.operationId,
      requestId: evidence.requestId,
      assistantMessageId: evidence.assistantMessageId,
      text: evidence.report,
    };
  };

  try {
    if (!input.runId.trim() || !input.sessionId.trim() || !input.supervisorSessionId.trim() || !input.approvedPlanSummary.trim() || !input.stage.stageId.trim()
      || !input.stage.title.trim() || !input.stage.task.trim() || !input.stage.executorAction?.trim() || !input.executorAgentId.trim()) {
      throw new Error('A etapa não tem uma ação única de tentativa vinculada ao plano, sessão e agente executor; nenhum turno foi iniciado.');
    }
    const executionTurn = await turn('executorExecution', 'executor', input.executorModel,
      buildExecutionPrompt(input.stage.executorAction));
    executorReport = executionTurn.text;
    const initialEvidence = correlateExecutorReport(executionTurn, 1);
    correlatedReports.push(initialEvidence);
    if (!initialEvidence.correlationConfirmed) {
      throw new Error('O relatório inicial não pôde ser correlacionado pelo Orchestrator à operação nativa, sessão, RunId e StageId. Nenhuma revisão será aceita.');
    }
    await dependencies.onReport?.(persistExecutorReport(initialEvidence));
    while (true) {
      let review: OrchestratorReview;
      while (true) {
        const reviewTurn = await turn('supervisorReview', 'supervisor', input.supervisorModel,
          buildReviewPrompt(input.stage, input.approvedPlanSummary, correlatedReports, callDiagnostics, pendingCorrection || undefined), input.supervisorSessionId);
        supervisorReport = reviewTurn.text;
        if (reviewTurn.diagnostic.state === 'completed' && reviewTurn.diagnostic.requestId && reviewTurn.diagnostic.assistantMessageId) {
          await dependencies.onReport?.({
            stageId: input.stage.stageId,
            phase: 'supervisorReview',
            sessionId: reviewTurn.diagnostic.sessionId,
            operationId: reviewTurn.diagnostic.operationId,
            requestId: reviewTurn.diagnostic.requestId,
            assistantMessageId: reviewTurn.diagnostic.assistantMessageId,
            text: reviewTurn.text,
            role: 'supervisor',
          });
        }
        review = parseReview(reviewTurn.text, input.stage.acceptanceCriteria);
        await dependencies.onDecision?.({
          stageId: input.stage.stageId,
          source: 'supervisor',
          decision: review.decision,
          operationId: reviewTurn.diagnostic.operationId,
          requestId: reviewTurn.diagnostic.requestId,
          assistantMessageId: reviewTurn.diagnostic.assistantMessageId,
        });
        if (review.decision === 'approved') break;
        if (review.decision === 'blocked') {
          supervisorEvaluation = review.reason;
          pending.push(review.reason);
          return result('blocked', review.reason);
        }
        corrections += 1;
        pendingCorrection = review.correction;
        const correctionTurn = await turn('executorCorrection', 'executor', input.executorModel,
          buildExecutionPrompt(pendingCorrection));
        executorReport = correctionTurn.text;
        const correctionEvidence = correlateExecutorReport(correctionTurn, correlatedReports.length + 1);
        correlatedReports.push(correctionEvidence);
        if (!correctionEvidence.correlationConfirmed) {
          throw new Error('O relatório da correção não pôde ser correlacionado pelo Orchestrator à operação nativa, sessão, RunId e StageId. Nenhuma avaliação final será aceita.');
        }
        await dependencies.onReport?.(persistExecutorReport(correctionEvidence));
      }

      summary = review.summary;
      supervisorEvaluation = review.summary;
      currentPhase = 'userApproval';
      const approval = await dependencies.waitForApproval({
        runId: input.runId,
        stage: input.stage,
        ...(input.nextStage ? { nextStage: input.nextStage } : {}),
        summary: `Relatório da etapa: ${summary}\n\nAvaliação independente do GPT Supervisor: critérios e evidências abaixo.\n- ${review.criteria.map((item) => `${item.criterion}: ${item.evidence}`).join('\n- ')}\n\nEtapa atual: ${input.stage.title}${input.nextStage ? `\nPróxima etapa após sua aprovação: ${input.nextStage.title}` : '\nPróxima etapa: plano concluído após sua aprovação'}`,
        calls,
        elapsedMs: Math.max(0, now() - startedAt),
        signal,
      });
      await dependencies.onDecision?.({
        stageId: input.stage.stageId,
        source: 'user',
        decision: approval.decision === 'revise' ? 'revise' : approval.decision,
        approvalId: approval.approvalId,
        confirmed: approval.confirmed !== false,
      });
      if (approval.decision === 'pause') return result('paused');
      if (approval.decision === 'revise') {
        pendingCorrection = boundedText(approval.instruction);
        corrections += 1;
        const correctionTurn = await turn('executorCorrection', 'executor', input.executorModel,
          buildExecutionPrompt(pendingCorrection));
        executorReport = correctionTurn.text;
        const correctionEvidence = correlateExecutorReport(correctionTurn, correlatedReports.length + 1);
        correlatedReports.push(correctionEvidence);
        if (!correctionEvidence.correlationConfirmed) {
          throw new Error('O relatório da correção não pôde ser correlacionado pelo Orchestrator à operação nativa, sessão, RunId e StageId. Nenhuma avaliação final será aceita.');
        }
        await dependencies.onReport?.(persistExecutorReport(correctionEvidence));
        continue;
      }
      if (signal.aborted || now() - startedAt >= ORCHESTRATOR_LIMITS.maxRunDurationMs) {
        return result('paused', 'A aprovação expirou ou o limite de tempo foi atingido; a etapa seguinte não foi iniciada.');
      }
      return result('approved');
    }
  } catch (reason) {
    if (reason instanceof CallBudgetStop) {
      return result(reason.decision === 'review' ? 'awaitingDecision' : 'paused', reason.correction || reason.message);
    }
    return result(signal.aborted ? 'paused' : 'failed', errorMessage(reason));
  }
}

export async function resumePausedFinalSupervisorReview(input: {
  run: OrchestratorRunRecord;
  stage: OrchestratorStage;
  approvedPlanSummary: string;
  supervisorModel: ModelSelection;
  signal?: AbortSignal;
}, dependencies: OrchestratorDependencies): Promise<OrchestratorStageResult> {
  const resume = input.run.finalReviewResume;
  const stageOperations = input.run.operations.filter((operation) => operation.stageId === input.stage.stageId)
    .slice().sort((left, right) => left.startedAt - right.startedAt);
  const lastExecutorOperation = stageOperations.at(-1);
  const executorReports = input.run.reports.filter((report) => report.stageId === input.stage.stageId && report.role === 'executor');
  const lastExecutorReport = executorReports.at(-1);
  const resumeOperationAlreadyStarted = stageOperations.some((operation) => operation.operationId === resume?.operationId);
  if (!resume || resume.stageId !== input.stage.stageId || resume.state !== 'started'
    || input.run.status !== 'running' || stageOperations.length !== resume.callsUsed
    || stageOperations.length !== ORCHESTRATOR_LIMITS.maxCallsPerStage || stageOperations.some((operation) => operation.status !== 'completed')
    || resumeOperationAlreadyStarted || lastExecutorOperation?.operationId !== resume.lastExecutorReportOperationId
    || lastExecutorOperation.role !== 'executor' || lastExecutorOperation.phase !== 'executorCorrection'
    || !lastExecutorReport || lastExecutorReport.operationId !== resume.lastExecutorReportOperationId) {
    throw new Error('A retomada final não corresponde ao checkpoint pausado; nenhuma chamada foi iniciada.');
  }
  const supervisorReports = input.run.reports.filter((report) => report.stageId === input.stage.stageId && report.role === 'supervisor');
  const lastSupervisorReport = supervisorReports.at(-1);
  const lastSupervisorDecision = input.run.decisions.filter((decision) => decision.stageId === input.stage.stageId && decision.source === 'supervisor').at(-1);
  let previousReview: unknown;
  try { previousReview = lastSupervisorReport ? JSON.parse(lastSupervisorReport.text) : null; }
  catch { previousReview = null; }
  if (!lastSupervisorReport || !lastSupervisorDecision || !isRecord(previousReview)
    || previousReview.decision !== 'revise' || typeof previousReview.correction !== 'string'
    || lastSupervisorDecision.decision !== 'revise' || lastSupervisorDecision.operationId !== lastSupervisorReport.operationId
    || lastSupervisorDecision.requestId !== lastSupervisorReport.requestId
    || lastSupervisorDecision.assistantMessageId !== lastSupervisorReport.assistantMessageId) {
    throw new Error('O último esclarecimento não corresponde a uma revisão persistida do Supervisor; nenhuma chamada foi iniciada.');
  }
  const correlatedReports = executorReports.map((report, index): OrchestratorReportEvidence => ({
    runId: input.run.runId,
    stageId: report.stageId,
    attempt: index + 1,
    phase: report.phase as OrchestratorReportEvidence['phase'],
    sessionId: report.sessionId,
    operationId: report.operationId,
    requestId: report.requestId,
    assistantMessageId: report.assistantMessageId,
    correlationConfirmed: true,
    report: report.text,
  }));
  const previousDiagnostics: OrchestratorCallDiagnostic[] = stageOperations.map((operation) => ({
    runId: input.run.runId,
    stageId: operation.stageId,
    sessionId: operation.sessionId,
    operationId: operation.operationId,
    requestId: operation.requestId,
    assistantMessageId: operation.assistantMessageId,
    role: operation.role as OrchestratorRole,
    phase: operation.phase as OrchestratorPhase,
    failurePoint: null,
    state: 'completed',
    nativeStarted: true,
    sendAttempted: operation.requestId !== null,
    error: null,
  }));
  const startedAt = (dependencies.now ?? Date.now)();
  const timeout = AbortSignal.timeout(ORCHESTRATOR_LIMITS.maxRunDurationMs);
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
  const diagnostic: OrchestratorCallDiagnostic = {
    runId: input.run.runId,
    stageId: input.stage.stageId,
    sessionId: input.run.supervisorSessionId,
    operationId: resume.operationId,
    requestId: null,
    assistantMessageId: null,
    role: 'supervisor',
    phase: 'supervisorReview',
    failurePoint: null,
    state: 'notStarted',
    nativeStarted: false,
    sendAttempted: false,
    error: null,
  };
  const updateCallState: NonNullable<OrchestratorTurn['onCallState']> = (
    state, requestId, error, failurePoint, nativeStarted, sendAttempted, assistantMessageId,
  ) => {
    diagnostic.state = state;
    if (requestId !== undefined) diagnostic.requestId = requestId;
    if (assistantMessageId !== undefined) diagnostic.assistantMessageId = assistantMessageId;
    if (error !== undefined) diagnostic.error = error;
    if (failurePoint !== undefined) diagnostic.failurePoint = failurePoint;
    if (nativeStarted !== undefined) diagnostic.nativeStarted = nativeStarted;
    if (sendAttempted !== undefined) diagnostic.sendAttempted = sendAttempted;
  };
  const calls = stageOperations.length + 1;
  const elapsedMs = resume.elapsedMs;
  let supervisorReport = '';
  let supervisorEvaluation = '';
  const result = (status: OrchestratorStageResult['status'], summary: string, error?: string): OrchestratorStageResult => ({
    runId: input.run.runId,
    stageId: input.stage.stageId,
    executorSessionId: input.run.executorSessionId,
    supervisorSessionId: input.run.supervisorSessionId,
    status,
    summary,
    executorReport: lastExecutorReport.text,
    supervisorEvaluation,
    supervisorReport,
    pending: status === 'paused' || status === 'blocked' || status === 'awaitingDecision' ? [summary] : [],
    calls,
    callsStarted: stageOperations.length + (diagnostic.nativeStarted ? 1 : 0),
    callsAccepted: stageOperations.filter((operation) => operation.requestId !== null).length + (diagnostic.requestId ? 1 : 0),
    corrections: stageOperations.filter((operation) => operation.role === 'executor' && operation.phase === 'executorCorrection').length,
    failedPhase: status === 'failed' ? 'supervisorReview' : null,
    callDiagnostics: [...previousDiagnostics, { ...diagnostic }],
    correlatedReports,
    ...(error ? { error } : {}),
  });
  try {
    if (signal.aborted || !input.run.runId.trim() || !input.stage.title.trim() || !input.stage.task.trim()
      || !input.stage.executorAction?.trim() || !input.approvedPlanSummary.trim()) {
      throw new Error('O checkpoint da avaliação final está incompleto ou expirado; nenhuma nova tentativa será enviada.');
    }
    const turnText = buildReviewPrompt(
      input.stage,
      input.approvedPlanSummary,
      correlatedReports,
      previousDiagnostics,
      previousReview.correction,
    );
    const text = boundedText(await withTimeout(dependencies.runTurn({
      role: 'supervisor',
      phase: 'supervisorReview',
      operationId: resume.operationId,
      onCallState: updateCallState,
      orchestrationContext: { runId: input.run.runId, stageId: input.stage.stageId, role: 'supervisor', phase: 'supervisorReview' },
      sessionId: input.run.supervisorSessionId,
      text: turnText,
      model: input.supervisorModel,
      signal,
    }), ORCHESTRATOR_LIMITS.maxRunDurationMs, 'A avaliação final do Supervisor excedeu o limite de 30 minutos.'));
    supervisorReport = text;
    if (diagnostic.state === 'notStarted') diagnostic.state = 'completed';
    if (diagnostic.state !== 'completed' || !diagnostic.nativeStarted || !diagnostic.sendAttempted
      || !diagnostic.requestId || !diagnostic.assistantMessageId) {
      throw new Error('A avaliação final do Supervisor não foi correlacionada a uma resposta confirmada.');
    }
    await dependencies.onReport?.({
      stageId: input.stage.stageId,
      role: 'supervisor',
      phase: 'supervisorReview',
      sessionId: input.run.supervisorSessionId,
      operationId: resume.operationId,
      requestId: diagnostic.requestId,
      assistantMessageId: diagnostic.assistantMessageId,
      text,
    });
    const review = parseReview(text, input.stage.acceptanceCriteria);
    supervisorEvaluation = review.decision === 'approved' ? review.summary
      : review.decision === 'revise' ? review.correction : review.reason;
    await dependencies.onDecision?.({
      stageId: input.stage.stageId,
      source: 'supervisor',
      decision: review.decision,
      operationId: resume.operationId,
      requestId: diagnostic.requestId,
      assistantMessageId: diagnostic.assistantMessageId,
    });
    if (review.decision === 'blocked') return result('blocked', review.reason);
    if (review.decision === 'revise') return result('paused', review.correction);

    const summary = `Relatório da etapa: ${review.summary}\n\nAvaliação do GPT Supervisor: critérios e evidências abaixo.\n- ${review.criteria.map((item) => `${item.criterion}: ${item.evidence}`).join('\n- ')}\n\nEtapa atual: ${input.stage.title}\nPróxima etapa: plano concluído após sua aprovação`;
    const finalApproval = await dependencies.waitForApproval({
      runId: input.run.runId,
      stage: input.stage,
      approvalId: resume.finalApprovalId,
      summary,
      calls,
      elapsedMs: elapsedMs + Math.max(0, (dependencies.now ?? Date.now)() - startedAt),
      signal,
    });
    if (finalApproval.confirmed === false) return result('awaitingDecision', 'A avaliação do Supervisor terminou; a aprovação final do usuário permanece pendente.');
    await dependencies.onDecision?.({
      stageId: input.stage.stageId,
      source: 'user',
      decision: finalApproval.decision === 'revise' ? 'revise' : finalApproval.decision,
      approvalId: finalApproval.approvalId ?? resume.finalApprovalId,
      ...(finalApproval.decision === 'revise' ? { instruction: finalApproval.instruction } : {}),
      confirmed: true,
    });
    if (finalApproval.decision === 'approve') return result('approved', review.summary);
    return result('paused', finalApproval.decision === 'revise' ? finalApproval.instruction : 'A etapa foi pausada por decisão móvel.');
  } catch (reason) {
    const message = errorMessage(reason);
    if (!diagnostic.error) diagnostic.error = message;
    if (diagnostic.state === 'notStarted') diagnostic.state = 'failed';
    return result(signal.aborted ? 'paused' : 'failed', message, message);
  }
}

export async function runAuthorizedOrchestratorPlan(input: {
  runId: string;
  sessionId: string;
  supervisorSessionId: string;
  approvedPlanSummary: string;
  stages: readonly OrchestratorStage[];
  supervisorModel: ModelSelection;
  executorModel: ModelSelection;
  executorAgentId: string;
  startAuthorized: boolean;
  signal?: AbortSignal;
}, dependencies: OrchestratorDependencies): Promise<OrchestratorPlanResult> {
  if (!input.startAuthorized) {
    return {
      status: 'paused', completedStages: [], currentStageId: input.stages[0]?.stageId ?? null,
      currentStageResult: null,
      nextStageId: null, recommendation: 'O desenvolvimento não começou: falta sua autorização explícita para este plano.',
    };
  }
  if (input.stages.length === 0) throw new Error('O plano autorizado não contém etapas.');
  const approvedPlanSummary = boundedText(input.approvedPlanSummary);
  const completedStages: OrchestratorStageResult[] = [];
  for (const [index, stage] of input.stages.entries()) {
    if (input.signal?.aborted) {
      return { status: 'paused', completedStages, currentStageResult: null, currentStageId: stage.stageId, nextStageId: null, recommendation: 'Execução pausada; o estado das etapas concluídas foi preservado.' };
    }
    const result = await runOrchestratorStage({
      runId: input.runId,
      sessionId: input.sessionId,
      supervisorSessionId: input.supervisorSessionId,
      approvedPlanSummary,
      stage,
      ...(input.stages[index + 1] ? { nextStage: input.stages[index + 1] } : {}),
      supervisorModel: input.supervisorModel,
      executorModel: input.executorModel,
      executorAgentId: input.executorAgentId,
      ...(input.signal ? { signal: input.signal } : {}),
    }, dependencies);
    if (result.status === 'approved') {
      completedStages.push(result);
      continue;
    }
    return {
      status: result.status,
      completedStages,
      currentStageResult: result,
      currentStageId: stage.stageId,
      nextStageId: null,
      recommendation: result.error ?? (result.status === 'awaitingDecision'
        ? 'Revise o progresso e decida se o Orchestrator pode continuar.'
        : 'Resolva o bloqueio ou revise esta etapa antes de avançar.'),
    };
  }
  return {
    status: 'completed',
    completedStages,
    currentStageResult: null,
    currentStageId: input.stages.at(-1)?.stageId ?? null,
    nextStageId: null,
    recommendation: 'Todas as etapas do plano autorizado concluíram seus critérios e receberam aprovação explícita.',
  };
}
