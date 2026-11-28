import { invoke } from '@tauri-apps/api/core';
import { withTimeout } from './async-timeout';
import type { ModelSelection } from './opencode';
import type { WorkspaceContext } from './workspace-state';

const ORCHESTRATOR_IPC_TIMEOUT_MS = 15_000;

function invokeRun(command: string, arguments_: Record<string, unknown>): Promise<unknown> {
  return withTimeout(
    invoke<unknown>(command, arguments_),
    ORCHESTRATOR_IPC_TIMEOUT_MS,
    `A chamada nativa ${command} excedeu 15 segundos; o resultado ainda não foi confirmado.`,
  );
}

export interface OrchestratorRunStageRecord {
  stageId: string;
  title: string;
  status: string;
}

export interface OrchestratorFinalReviewResumeRecord {
  stageId: string;
  approvalId: string;
  operationId: string;
  lastExecutorReportOperationId: string;
  finalApprovalId: string;
  state: 'awaitingApproval' | 'authorized' | 'started' | 'running' | 'awaitingStageApproval'
    | 'paused' | 'blocked' | 'interrupted' | 'completed';
  callsUsed: number;
  elapsedMs: number;
  userInstruction: string | null;
}

export interface OrchestratorRunRecord {
  schemaVersion: number;
  projectId: string;
  worktreeId: string;
  runId: string;
  executorSessionId: string;
  supervisorSessionId: string;
  executorAgentId: string;
  executorModel: { providerId: string; modelId: string; variant: string | null };
  supervisorModel: { providerId: string; modelId: string; variant: string | null };
  status: string;
  stages: OrchestratorRunStageRecord[];
  operations: Array<{
    operationId: string;
    stageId: string;
    sessionId: string;
    role: string;
    phase: string;
    agentId: string | null;
    providerId: string | null;
    modelId: string | null;
    variant: string | null;
    requestId: string | null;
    assistantMessageId: string | null;
    status: string;
    startedAt: number;
    finishedAt: number | null;
  }>;
  reports: Array<{
    stageId: string;
    role: string;
    phase: string;
    sessionId: string;
    operationId: string;
    requestId: string;
    assistantMessageId: string;
    text: string;
    recordedAt: number;
  }>;
  decisions: Array<{
    sequence: number;
    stageId: string;
    source: string;
    decision: string;
    operationId: string | null;
    requestId: string | null;
    assistantMessageId: string | null;
    approvalId: string | null;
    userInstruction?: string | null;
    recordedAt: number;
  }>;
  finalReviewResume?: OrchestratorFinalReviewResumeRecord | null;
  authorizedAt: number;
  updatedAt: number;
  finishedAt: number | null;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function identifier(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max && /^[A-Za-z0-9_-]+$/.test(value);
}

function parseModel(value: unknown): OrchestratorRunRecord['executorModel'] {
  if (!record(value) || typeof value.providerId !== 'string' || value.providerId.length === 0
    || value.providerId.length > 160 || typeof value.modelId !== 'string' || value.modelId.length === 0
    || value.modelId.length > 200 || !nullableString(value.variant)
    || (value.variant !== null && value.variant.length > 160)) {
    throw new Error('A seleção de modelo persistida do Orchestrator é inválida.');
  }
  return { providerId: value.providerId, modelId: value.modelId, variant: value.variant };
}

function parseRun(value: unknown): OrchestratorRunRecord {
  if (!record(value) || (value.schemaVersion !== 1 && value.schemaVersion !== 2) || !identifier(value.projectId, 256)
    || !identifier(value.worktreeId, 256) || !identifier(value.runId, 128)
    || !identifier(value.executorSessionId, 256) || !identifier(value.supervisorSessionId, 256)
    || !identifier(value.executorAgentId, 160) || !record(value.executorModel) || !record(value.supervisorModel)
    || !Array.isArray(value.stages) || !Array.isArray(value.operations) || !Array.isArray(value.reports)
    || !Array.isArray(value.decisions) || !Number.isSafeInteger(value.authorizedAt)
    || !Number.isSafeInteger(value.updatedAt) || !nullableNumber(value.finishedAt)) {
    throw new Error('O registro durável do Orchestrator retornado pelo processo nativo é inválido.');
  }
  const executorModel = parseModel(value.executorModel);
  const supervisorModel = parseModel(value.supervisorModel);
  if (value.stages.length === 0 || value.stages.length > 20) throw new Error('O run persistido não contém uma quantidade válida de etapas.');
  const stages = value.stages.map((stage) => {
    if (!record(stage) || !identifier(stage.stageId, 64) || typeof stage.title !== 'string'
      || stage.title.length === 0 || stage.title.length > 160
      || !['pending', 'running', 'awaitingDecision', 'completed', 'paused', 'blocked', 'failed', 'interrupted'].includes(String(stage.status))) {
      throw new Error('Um estágio persistido do Orchestrator é inválido.');
    }
    return { stageId: stage.stageId, title: stage.title, status: String(stage.status) };
  });
  const stageIds = new Set(stages.map((stage) => stage.stageId));
  if (stageIds.size !== stages.length) throw new Error('O run persistido contém StageIds duplicados.');
  const operations = value.operations.map((operation) => {
    if (!record(operation) || !identifier(operation.operationId, 128) || !identifier(operation.stageId, 64)
      || !identifier(operation.sessionId, 256) || typeof operation.role !== 'string' || typeof operation.phase !== 'string'
      || !nullableString(operation.agentId) || !nullableString(operation.providerId) || !nullableString(operation.modelId)
      || !nullableString(operation.variant) || !nullableString(operation.requestId) || !nullableString(operation.assistantMessageId)
      || (operation.requestId !== null && !identifier(operation.requestId, 256))
      || (operation.assistantMessageId !== null && !identifier(operation.assistantMessageId, 256))
      || !['executor', 'supervisor'].includes(operation.role)
      || !['supervisorPlanning', 'executorExecution', 'supervisorReview', 'executorCorrection'].includes(operation.phase)
      || !['preparing', 'running', 'unconfirmed', 'cancelling', 'completed', 'failed', 'interrupted', 'cancelled'].includes(String(operation.status))
      || !Number.isSafeInteger(operation.startedAt) || !nullableNumber(operation.finishedAt)) {
      throw new Error('Uma operação persistida do Orchestrator é inválida.');
    }
    const expectedSession = operation.role === 'executor' ? value.executorSessionId : value.supervisorSessionId;
    const expectedModel = operation.role === 'executor' ? executorModel : supervisorModel;
    const expectedAgent = operation.role === 'executor' ? value.executorAgentId : 'plan';
    const validPhase = operation.role === 'executor'
      ? ['executorExecution', 'executorCorrection'].includes(operation.phase)
      : ['supervisorPlanning', 'supervisorReview'].includes(operation.phase);
    if (!stageIds.has(operation.stageId) || operation.sessionId !== expectedSession || !validPhase
      || operation.agentId !== expectedAgent || operation.providerId !== expectedModel.providerId
      || operation.modelId !== expectedModel.modelId || operation.variant !== expectedModel.variant) {
      throw new Error('A correlação da operação persistida não corresponde ao contexto do run.');
    }
    return {
      operationId: operation.operationId, stageId: operation.stageId, sessionId: operation.sessionId,
      role: operation.role, phase: operation.phase, agentId: operation.agentId, providerId: operation.providerId,
      modelId: operation.modelId, variant: operation.variant, requestId: operation.requestId,
      assistantMessageId: operation.assistantMessageId, status: String(operation.status),
      startedAt: Number(operation.startedAt), finishedAt: operation.finishedAt as number | null,
    };
  });
  const operationIds = new Set(operations.map((operation) => operation.operationId));
  if (operationIds.size !== operations.length || operations.length > 128) throw new Error('O run contém OperationIds duplicados ou excede o limite.');
  const reports = value.reports.map((report) => {
    if (!record(report) || !identifier(report.stageId, 64) || typeof report.role !== 'string'
      || typeof report.phase !== 'string' || !identifier(report.sessionId, 256)
      || !identifier(report.operationId, 128) || !identifier(report.requestId, 256)
      || !identifier(report.assistantMessageId, 256) || typeof report.text !== 'string'
      || !Number.isSafeInteger(report.recordedAt)) throw new Error('Um relatório persistido do Orchestrator é inválido.');
    return { stageId: report.stageId, role: report.role, phase: report.phase, sessionId: report.sessionId,
      operationId: report.operationId, requestId: report.requestId, assistantMessageId: report.assistantMessageId,
      text: report.text, recordedAt: Number(report.recordedAt) };
  });
  const reportOperationIds = new Set<string>();
  for (const report of reports) {
    const operation = operations.find((candidate) => candidate.operationId === report.operationId);
    if (!operation || operation.status !== 'completed' || operation.stageId !== report.stageId
      || operation.role !== report.role || operation.phase !== report.phase || operation.sessionId !== report.sessionId
      || operation.requestId !== report.requestId || operation.assistantMessageId !== report.assistantMessageId
      || reportOperationIds.has(report.operationId)) {
      throw new Error('Um relatório persistido não corresponde a uma operação terminal única.');
    }
    reportOperationIds.add(report.operationId);
  }
  const decisions = value.decisions.map((decision) => {
    if (!record(decision) || !Number.isSafeInteger(decision.sequence) || !identifier(decision.stageId, 64)
      || typeof decision.source !== 'string' || typeof decision.decision !== 'string'
      || !nullableString(decision.operationId) || !nullableString(decision.requestId)
      || !nullableString(decision.assistantMessageId) || !nullableString(decision.approvalId)
      || !(decision.userInstruction === undefined || nullableString(decision.userInstruction))
      || (decision.approvalId !== null && !identifier(decision.approvalId, 128))
      || !Number.isSafeInteger(decision.recordedAt)
      || !stageIds.has(decision.stageId) || !['user', 'supervisor'].includes(decision.source)) {
      throw new Error('Uma decisão persistida do Orchestrator é inválida.');
    }
    return { sequence: Number(decision.sequence), stageId: decision.stageId, source: decision.source,
      decision: decision.decision, operationId: decision.operationId, requestId: decision.requestId,
      assistantMessageId: decision.assistantMessageId, approvalId: decision.approvalId,
      userInstruction: typeof decision.userInstruction === 'string' ? decision.userInstruction : null,
      recordedAt: Number(decision.recordedAt) };
  });
  for (const [index, decision] of decisions.entries()) {
    if (decision.sequence !== index + 1) throw new Error('A sequência de decisões persistidas não é contínua.');
    if ((decision.source === 'user' && decision.decision !== 'authorize' && !decision.approvalId)
      || (decision.source === 'user' && decision.decision === 'authorize' && decision.approvalId !== null)
      || (decision.source === 'supervisor' && decision.approvalId !== null)) {
      throw new Error('A decisão persistida não possui a origem/ApprovalId esperado.');
    }
    if (decision.source === 'supervisor') {
      const operation = decision.operationId ? operations.find((candidate) => candidate.operationId === decision.operationId) : null;
      const report = decision.operationId ? reports.find((candidate) => candidate.operationId === decision.operationId) : null;
      let reportDecision: unknown = null;
      try { reportDecision = report ? JSON.parse(report.text).decision : null; } catch { /* rejeita abaixo sem confiar no JSON */ }
      if (!operation || !report || operation.role !== 'supervisor' || operation.phase !== 'supervisorReview'
        || operation.requestId !== decision.requestId || operation.assistantMessageId !== decision.assistantMessageId
        || reportDecision !== decision.decision) throw new Error('A decisão do Supervisor não corresponde ao relatório correlacionado.');
    } else if (decision.operationId !== null && !operationIds.has(decision.operationId)) {
      throw new Error('Uma decisão de usuário referencia um OperationId ausente.');
    }
  }
  let finalReviewResume: OrchestratorFinalReviewResumeRecord | null = null;
  if (value.finalReviewResume !== undefined && value.finalReviewResume !== null) {
    const resume = value.finalReviewResume;
    const resumeStates: OrchestratorFinalReviewResumeRecord['state'][] = [
      'awaitingApproval', 'authorized', 'started', 'running', 'awaitingStageApproval',
      'paused', 'blocked', 'interrupted', 'completed',
    ];
    if (!record(resume) || !identifier(resume.stageId, 64) || !identifier(resume.approvalId, 128)
      || !identifier(resume.operationId, 128) || !identifier(resume.lastExecutorReportOperationId, 128)
      || !identifier(resume.finalApprovalId, 128) || resume.approvalId === resume.finalApprovalId
      || !resumeStates.includes(resume.state as OrchestratorFinalReviewResumeRecord['state'])
      || !Number.isSafeInteger(resume.callsUsed) || resume.callsUsed !== 5
      || !Number.isSafeInteger(resume.elapsedMs) || Number(resume.elapsedMs) < 0
      || (resume.userInstruction !== null && typeof resume.userInstruction !== 'string')
      || !stageIds.has(resume.stageId)) {
      throw new Error('O checkpoint da avaliação final do Orchestrator é inválido.');
    }
    const finalExecutorReport = reports.find((report) => report.operationId === resume.lastExecutorReportOperationId);
    const resumeOperation = operations.find((operation) => operation.operationId === resume.operationId);
    if (!finalExecutorReport || finalExecutorReport.stageId !== resume.stageId || finalExecutorReport.role !== 'executor'
      || finalExecutorReport.phase !== 'executorCorrection'
      || (resumeOperation && (resumeOperation.stageId !== resume.stageId || resumeOperation.sessionId !== value.supervisorSessionId
        || resumeOperation.role !== 'supervisor' || resumeOperation.phase !== 'supervisorReview'
        || resumeOperation.agentId !== 'plan' || resumeOperation.providerId !== supervisorModel.providerId
        || resumeOperation.modelId !== supervisorModel.modelId || resumeOperation.variant !== supervisorModel.variant))
      || (['awaitingApproval', 'authorized'].includes(String(resume.state)) && resumeOperation !== undefined)
      || (['running', 'awaitingStageApproval', 'completed'].includes(String(resume.state)) && !resumeOperation)) {
      throw new Error('O checkpoint da avaliação final não corresponde às sessões e relatórios correlacionados.');
    }
    finalReviewResume = {
      stageId: resume.stageId,
      approvalId: resume.approvalId,
      operationId: resume.operationId,
      lastExecutorReportOperationId: resume.lastExecutorReportOperationId,
      finalApprovalId: resume.finalApprovalId,
      state: resume.state as OrchestratorFinalReviewResumeRecord['state'],
      callsUsed: Number(resume.callsUsed),
      elapsedMs: Number(resume.elapsedMs),
      userInstruction: resume.userInstruction as string | null,
    };
  }
  if (typeof value.status !== 'string' || !['authorized', 'running', 'awaitingDecision', 'completed', 'paused', 'blocked', 'failed', 'interrupted'].includes(value.status)) {
    throw new Error('O estado persistido do Orchestrator é inválido.');
  }
  return {
    schemaVersion: Number(value.schemaVersion), projectId: value.projectId, worktreeId: value.worktreeId, runId: value.runId,
    executorSessionId: value.executorSessionId, supervisorSessionId: value.supervisorSessionId,
    executorAgentId: value.executorAgentId,
    executorModel,
    supervisorModel,
    status: value.status, stages, operations, reports, decisions, finalReviewResume,
    authorizedAt: Number(value.authorizedAt), updatedAt: Number(value.updatedAt),
    finishedAt: value.finishedAt as number | null,
  };
}

function nullableNumber(value: unknown): value is number | null {
  return value === null || Number.isSafeInteger(value);
}

export function canResumePausedFinalReview(run: OrchestratorRunRecord): boolean {
  if (run.status !== 'paused' || run.finalReviewResume != null) return false;
  const stage = run.stages.find((candidate) => candidate.status === 'running');
  if (!stage) return false;
  const operations = run.operations.filter((operation) => operation.stageId === stage.stageId)
    .slice().sort((left, right) => left.startedAt - right.startedAt);
  if (operations.length !== 5 || operations.some((operation) => operation.status !== 'completed')) return false;
  const lastOperation = operations.at(-1);
  if (!lastOperation || lastOperation.role !== 'executor' || lastOperation.phase !== 'executorCorrection'
    || !lastOperation.requestId || !lastOperation.assistantMessageId) return false;
  const lastReport = run.reports.find((report) => report.operationId === lastOperation.operationId);
  if (!lastReport || lastReport.role !== 'executor' || lastReport.phase !== 'executorCorrection') return false;
  const lastSupervisorOperation = operations.slice().reverse().find((operation) => operation.role === 'supervisor' && operation.phase === 'supervisorReview');
  if (!lastSupervisorOperation) return false;
  const supervisorReport = run.reports.find((report) => report.operationId === lastSupervisorOperation.operationId);
  const supervisorDecision = run.decisions.filter((decision) => decision.stageId === stage.stageId && decision.source === 'supervisor').at(-1);
  let reportedDecision: unknown;
  try { reportedDecision = supervisorReport ? JSON.parse(supervisorReport.text).decision : null; } catch { return false; }
  return lastReport.recordedAt > (supervisorReport?.recordedAt ?? Number.MAX_SAFE_INTEGER)
    && supervisorDecision?.decision === 'revise'
    && supervisorDecision.operationId === lastSupervisorOperation.operationId
    && reportedDecision === 'revise'
    && lastOperation.operationId === lastReport.operationId
    && run.decisions.at(-1)?.sequence === supervisorDecision.sequence
    && !run.decisions.some((decision) => decision.source === 'user'
      && ['continue', 'pause', 'revise'].includes(decision.decision) && decision.stageId === stage.stageId);
}

function projectContext(context: WorkspaceContext) {
  if (context.instance !== 'project' || !context.projectId || !context.worktreeId || !context.directory) {
    throw new Error('Os runs do Orchestrator exigem contexto de projeto e worktree registrados.');
  }
  return { directory: context.directory, projectId: context.projectId, worktreeId: context.worktreeId };
}

function modelSelection(model: ModelSelection) {
  return { providerId: model.providerID, modelId: model.modelID, variant: model.variant ?? null };
}

function redactPersistedReport(text: string): string {
  return text.trim()
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [credencial redigida]')
    .replace(/\b(?:sk|rk|pk)-[A-Za-z0-9_-]{16,}\b/g, '[credencial redigida]')
    .replace(/\b(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|client[_ -]?secret|password)\s*[:=]\s*[^\s,;]+/gi, '[credencial redigida]');
}

export const orchestratorRuns = {
  async begin(context: WorkspaceContext, input: {
    runId: string;
    executorSessionId: string;
    supervisorSessionId: string;
    executorAgentId: string;
    executorModel: ModelSelection;
    supervisorModel: ModelSelection;
    stages: Array<{ stageId: string; title: string }>;
  }): Promise<OrchestratorRunRecord> {
    const { directory, projectId, worktreeId } = projectContext(context);
    return parseRun(await invokeRun('opencode_orchestrator_run_begin', {
      directory,
      input: {
        projectId,
        worktreeId,
        runId: input.runId,
        executorSessionId: input.executorSessionId,
        supervisorSessionId: input.supervisorSessionId,
        executorAgentId: input.executorAgentId,
        executorModel: modelSelection(input.executorModel), supervisorModel: modelSelection(input.supervisorModel),
        stages: input.stages.map(({ stageId, title }) => ({ stageId, title, status: 'pending' })) },
    }));
  },
  async list(context: WorkspaceContext): Promise<OrchestratorRunRecord[]> {
    const value = await invokeRun('opencode_orchestrator_runs_list', projectContext(context));
    if (!Array.isArray(value)) throw new Error('A lista persistida de runs do Orchestrator é inválida.');
    return value.map(parseRun);
  },
  async prepareFinalReviewResume(context: WorkspaceContext, input: {
    runId: string; stageId: string; approvalId: string; operationId: string; finalApprovalId: string;
  }): Promise<OrchestratorRunRecord> {
    const { directory, projectId, worktreeId } = projectContext(context);
    return parseRun(await invokeRun('opencode_orchestrator_run_final_review_prepare', {
      directory, input: { projectId, worktreeId, ...input },
    }));
  },
  async decideFinalReviewCallLimit(context: WorkspaceContext, input: {
    runId: string; stageId: string; approvalId: string; decision: 'continue' | 'pause' | 'revise'; instruction?: string | null;
  }): Promise<OrchestratorRunRecord> {
    const { directory, projectId, worktreeId } = projectContext(context);
    return parseRun(await invokeRun('opencode_orchestrator_run_final_review_call_limit_decision', {
      directory, input: { projectId, worktreeId, ...input, instruction: input.instruction ?? null },
    }));
  },
  async claimFinalReviewResume(context: WorkspaceContext, input: {
    runId: string; stageId: string; approvalId: string;
  }): Promise<OrchestratorRunRecord> {
    const { directory, projectId, worktreeId } = projectContext(context);
    return parseRun(await invokeRun('opencode_orchestrator_run_final_review_claim', {
      directory, input: { projectId, worktreeId, ...input },
    }));
  },
  async decide(context: WorkspaceContext, input: {
    runId: string; stageId: string; source: 'user' | 'supervisor'; decision: string;
    operationId?: string | null; requestId?: string | null; assistantMessageId?: string | null;
    approvalId?: string | null; instruction?: string | null;
  }): Promise<OrchestratorRunRecord> {
    return parseRun(await invokeRun('opencode_orchestrator_run_decision', {
      directory: projectContext(context).directory,
      input: { ...projectContext(context), ...input,
        operationId: input.operationId ?? null, requestId: input.requestId ?? null,
        assistantMessageId: input.assistantMessageId ?? null, approvalId: input.approvalId ?? null,
        userInstruction: input.instruction ?? null },
    }));
  },
  async report(context: WorkspaceContext, input: {
    runId: string; stageId: string; role: 'executor' | 'supervisor';
    phase: 'executorExecution' | 'executorCorrection' | 'supervisorReview';
    sessionId: string; operationId: string; requestId: string; assistantMessageId: string; text: string;
  }): Promise<OrchestratorRunRecord> {
    return parseRun(await invokeRun('opencode_orchestrator_run_report', {
      directory: projectContext(context).directory,
      input: { ...projectContext(context), ...input, text: redactPersistedReport(input.text) },
    }));
  },
  async finish(context: WorkspaceContext, runId: string, status: 'completed' | 'paused' | 'blocked' | 'failed' | 'interrupted' | 'awaitingDecision'): Promise<OrchestratorRunRecord> {
    return parseRun(await invokeRun('opencode_orchestrator_run_finish', {
      ...projectContext(context), runId, status,
    }));
  },
};
