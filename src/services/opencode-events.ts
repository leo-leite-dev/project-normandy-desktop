import type { OpenCodeRuntimeEvent, SessionActivity, SessionExecutionStatus } from '../types';

const ACTIVITY_LIMIT = 250;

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
  const terminal = previous?.status === 'completed' || previous?.status === 'failed' || previous?.status === 'cancelled';
  const staleWaiting = previous?.status === 'running' && event.activityStatus === 'waiting';
  const next: SessionActivity = {
    id: event.activityId,
    sessionId: event.sessionId,
    kind: event.activityKind,
    title: event.title ?? previous?.title ?? 'Operação OpenCode',
    status: terminal || staleWaiting ? previous!.status : event.activityStatus,
    timestamp: previous?.timestamp ?? event.eventTimestamp ?? Date.now(),
    ...(event.tool ?? previous?.tool ? { tool: event.tool ?? previous?.tool } : {}),
    ...(event.filePath ?? previous?.filePath ? { filePath: event.filePath ?? previous?.filePath } : {}),
    ...(event.command ?? previous?.command ? { command: event.command ?? previous?.command } : {}),
    ...(event.detail ?? previous?.detail ? { detail: event.detail ?? previous?.detail } : {}),
    ...(event.permissionId ?? previous?.permissionId ? { permissionId: event.permissionId ?? previous?.permissionId } : {}),
    ...(event.permission ?? previous?.permission ? { permission: event.permission ?? previous?.permission } : {}),
    ...(event.patterns ?? previous?.patterns ? { patterns: event.patterns ?? previous?.patterns } : {}),
  };
  if (index >= 0) {
    const updated = [...current];
    updated[index] = next;
    return updated;
  }
  return [...current, next].slice(-ACTIVITY_LIMIT);
}

export function executionStatusFromRuntimeEvent(event: OpenCodeRuntimeEvent): SessionExecutionStatus | null {
  switch (event.eventType) {
    case 'session.status':
      if (event.activityStatus === 'running') return 'processing';
      if (event.activityStatus === 'waiting') return 'waiting_model';
      if (event.activityStatus === 'awaiting_authorization') return 'awaiting_authorization';
      if (event.activityStatus === 'completed') return 'completed';
      return null;
    case 'session.idle': return 'completed';
    case 'session.error': return event.activityStatus === 'cancelled' ? 'cancelled' : 'failed';
    case 'session.next.text.started': return 'waiting_model';
    case 'session.next.step.started': return 'processing';
    case 'session.next.step.ended': return 'processing';
    case 'session.next.step.failed': return 'failed';
    case 'session.next.tool.called': return 'running_tool';
    case 'session.next.tool.failed': return 'failed';
    case 'session.next.tool.success': return 'processing';
    case 'session.next.shell.started': return 'testing';
    case 'session.next.shell.ended': return 'processing';
    case 'permission.asked': return 'awaiting_authorization';
    case 'permission.replied': return 'processing';
    case 'transport.reconnecting': return 'reconnecting';
    case 'transport.connected': return null;
    default: return null;
  }
}

export function executionStatusLabel(status: SessionExecutionStatus): string {
  switch (status) {
    case 'idle': return 'Normandy pronta';
    case 'preparing': return 'Preparando solicitação';
    case 'waiting_model': return 'Aguardando resposta do modelo';
    case 'running_tool': return 'Executando ferramenta';
    case 'testing': return 'Executando comando ou teste';
    case 'awaiting_authorization': return 'Aguardando autorização';
    case 'processing': return 'Processando resultados';
    case 'cancelling': return 'Solicitando interrupção';
    case 'completed': return 'Tarefa concluída';
    case 'failed': return 'Execução interrompida';
    case 'cancelled': return 'Execução cancelada';
    case 'reconnecting': return 'Reconectando ao OpenCode';
  }
}
