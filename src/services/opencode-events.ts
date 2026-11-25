import type { OpenCodeRuntimeEvent, SessionActivity, SessionExecutionStatus } from '../types';

const ACTIVITY_LIMIT = 250;
const ACTIVITY_DETAIL_LIMIT = 16_000;
export const CONTINUATION_PROMPT = [
  'Continue a tarefa anterior a partir do estado atual desta sessão.',
  'Antes de agir, revise o histórico e os resultados das ferramentas já concluídas.',
  'Não repita comandos ou operações com efeitos colaterais que possam já ter ocorrido. Se o resultado de uma operação for incerto, explique a incerteza e peça confirmação antes de repeti-la.',
  'Informe brevemente o estado observado e prossiga apenas com o que ainda falta.',
].join('\n\n');

export function mergeSessionActivity(
  current: SessionActivity[],
  event: OpenCodeRuntimeEvent,
  expectedSessionId?: string,
): SessionActivity[] {
  if (!event.activityId || !event.activityKind || !event.activityStatus) return current;
  if (expectedSessionId && event.sessionId !== expectedSessionId) return current;
  if (current.some((activity) => activity.sessionId !== event.sessionId)) return current;
  const index = current.findIndex((activity) => activity.id === event.activityId);
  const previous = index >= 0 ? current[index] : undefined;
  const terminal = previous?.status === 'completed' || previous?.status === 'failed' || previous?.status === 'cancelled' || previous?.status === 'interrupted';
  const staleTimestamp = previous?.updatedAt !== undefined && event.eventTimestamp !== undefined && event.eventTimestamp < previous.updatedAt;
  const staleWaiting = previous?.status === 'running' && event.activityStatus === 'waiting';
  const preservePrevious = terminal || staleWaiting || staleTimestamp;
  const receivedAt = event.eventTimestamp && Number.isFinite(event.eventTimestamp) ? event.eventTimestamp : Date.now();
  const startedAt = event.activityStatus === 'running' || event.activityStatus === 'waiting' || event.activityStatus === 'awaiting_authorization';
  const detail = event.detailDelta !== undefined
    ? appendActivityDetail(previous?.detail ?? '', event.detailDelta)
    : event.detail ?? previous?.detail;
  const resolvedFormEvent = event.eventType === 'session.form.replied' || event.eventType === 'session.form.cancelled';
  const form = preservePrevious ? previous?.form : resolvedFormEvent ? undefined : event.form ?? previous?.form;
  const next: SessionActivity = {
    id: event.activityId,
    sessionId: event.sessionId,
    ...(event.requestId ?? previous?.requestId ? { requestId: event.requestId ?? previous?.requestId } : {}),
    ...(event.assistantMessageId ?? previous?.assistantMessageId ? { assistantMessageId: event.assistantMessageId ?? previous?.assistantMessageId } : {}),
    kind: event.activityKind,
    title: preservePrevious ? previous!.title : event.title ?? previous?.title ?? 'Operação OpenCode',
    status: preservePrevious ? previous!.status : event.activityStatus,
    timestamp: previous?.timestamp ?? receivedAt,
    updatedAt: preservePrevious ? previous?.updatedAt : previous || startedAt ? receivedAt : undefined,
    ...(event.tool ?? previous?.tool ? { tool: preservePrevious ? previous?.tool ?? event.tool : event.tool ?? previous?.tool } : {}),
    ...(event.filePath ?? previous?.filePath ? { filePath: preservePrevious ? previous?.filePath ?? event.filePath : event.filePath ?? previous?.filePath } : {}),
    ...(event.command ?? previous?.command ? { command: preservePrevious ? previous?.command ?? event.command : event.command ?? previous?.command } : {}),
    ...(detail ? { detail: preservePrevious ? previous?.detail ?? detail : detail } : {}),
    ...(event.permissionId ?? previous?.permissionId ? { permissionId: preservePrevious ? previous?.permissionId ?? event.permissionId : event.permissionId ?? previous?.permissionId } : {}),
    ...(event.permission ?? previous?.permission ? { permission: preservePrevious ? previous?.permission ?? event.permission : event.permission ?? previous?.permission } : {}),
    ...(event.patterns ?? previous?.patterns ? { patterns: preservePrevious ? previous?.patterns ?? event.patterns : event.patterns ?? previous?.patterns } : {}),
    ...(event.formId ?? previous?.formId ? { formId: preservePrevious ? previous?.formId ?? event.formId : event.formId ?? previous?.formId } : {}),
    ...(form ? { form } : {}),
  };
  if (index >= 0) {
    const updated = [...current];
    updated[index] = next;
    return updated;
  }
  return [...current, next].slice(-ACTIVITY_LIMIT);
}

function appendActivityDetail(previous: string, delta: string): string {
  const combined = previous + delta;
  return combined.length > ACTIVITY_DETAIL_LIMIT ? combined.slice(-ACTIVITY_DETAIL_LIMIT) : combined;
}

export function activityDurationMs(activity: SessionActivity, now = Date.now()): number | null {
  const active = activity.status === 'running' || activity.status === 'waiting' || activity.status === 'awaiting_authorization';
  const end = active ? now : activity.updatedAt;
  if (end === undefined) return null;
  return Math.max(0, end - activity.timestamp);
}

const QUESTION_SESSION_STATUS_MARKER = '\n\nEstado da sessão OpenCode: ';
export const UNSUPPORTED_QUESTION_ABORT_DELAY_MS = 120_000;

export function unsupportedQuestionExpired(observedAt: number, now = Date.now()): boolean {
  return Number.isFinite(observedAt) && Number.isFinite(now) && now - observedAt >= UNSUPPORTED_QUESTION_ABORT_DELAY_MS;
}

export function reconcileQuestionActivity(
  activity: SessionActivity,
  sessionActive: boolean | null,
  observedAt = Date.now(),
): SessionActivity {
  if (activity.tool !== 'question' || !['running', 'waiting'].includes(activity.status) || sessionActive === null) return activity;
  const originalDetail = activity.detail?.split(QUESTION_SESSION_STATUS_MARKER)[0];
  const sessionStatus = sessionActive
    ? 'a sessão permanece ativa; o resultado da ferramenta ainda não está registrado'
    : 'a sessão está inativa, mas o histórico não contém resultado terminal desta ferramenta';
  return {
    ...activity,
    status: sessionActive ? activity.status : 'interrupted',
    title: sessionActive ? 'Pergunta do agente · sessão ativa' : 'Pergunta do agente · sessão encerrou sem resultado',
    updatedAt: observedAt,
    ...(originalDetail || sessionStatus ? { detail: `${originalDetail ?? ''}${QUESTION_SESSION_STATUS_MARKER}${sessionStatus}` } : {}),
  };
}

export function executionStatusFromRuntimeEvent(event: OpenCodeRuntimeEvent): SessionExecutionStatus | null {
  switch (event.eventType) {
    case 'session.status':
      if (event.activityStatus === 'running') return 'running';
      if (event.activityStatus === 'waiting') return 'waiting_model';
      if (event.activityStatus === 'awaiting_authorization') return 'awaiting_authorization';
      if (event.activityStatus === 'completed') return 'completed';
      return null;
    case 'session.idle': return 'completed';
    case 'session.error':
      if (event.activityStatus === 'cancelled') return 'cancelled';
      if (event.activityStatus === 'interrupted') return 'interrupted';
      return 'failed';
    case 'session.next.text.started': return 'waiting_model';
    case 'session.next.step.started': return 'processing';
    case 'session.next.step.ended': return 'processing';
    case 'session.next.step.failed': return 'processing';
    case 'session.next.tool.called': return 'running_tool';
    case 'session.next.tool.failed': return 'processing';
    case 'session.next.tool.success': return 'processing';
    case 'session.next.shell.started': return 'testing';
    case 'session.next.shell.ended': return 'processing';
    case 'permission.asked': return 'awaiting_authorization';
    case 'permission.replied': return 'processing';
    case 'session.form.created': return 'awaiting_input';
    case 'session.form.replied':
    case 'session.form.cancelled': return 'processing';
    case 'transport.reconnecting': return null;
    case 'transport.connected': return null;
    default: return null;
  }
}

export function executionStatusLabel(status: SessionExecutionStatus): string {
  switch (status) {
    case 'idle': return 'Normandy pronta';
    case 'queued': return 'Na fila de execução';
    case 'preparing': return 'Preparando solicitação';
    case 'checking_session': return 'Verificando estado da sessão';
    case 'waiting_model': return 'Aguardando resposta do modelo';
    case 'running_tool': return 'Executando ferramenta';
    case 'testing': return 'Executando comando ou teste';
    case 'awaiting_authorization': return 'Aguardando autorização';
    case 'awaiting_input': return 'Aguardando resposta no Chat';
    case 'processing': return 'Processando resultados';
    case 'cancelling': return 'Solicitando interrupção';
    case 'completed': return 'Tarefa concluída';
    case 'failed': return 'Falha na execução';
    case 'cancelled': return 'Execução cancelada';
    case 'interrupted': return 'Interrompida pelo OpenCode';
    case 'running': return 'Execução ativa';
    case 'reconnecting': return 'Reconectando ao OpenCode';
  }
}
