import type { OpenCodeRuntimeEvent, OpenCodeSession, OpenCodeSessionDisplayState, SessionExecutionStatus } from '../types';

const activeStates = new Set<SessionExecutionStatus>([
  'preparing', 'checking_session', 'waiting_model', 'running', 'running_tool', 'testing',
  'awaiting_authorization', 'awaiting_input', 'processing', 'cancelling', 'reconnecting',
]);

function terminalOutcome(status: SessionExecutionStatus): OpenCodeSession['outcome'] | undefined {
  if (status === 'completed') return 'succeeded';
  if (status === 'failed') return 'failed';
  if (status === 'interrupted' || status === 'cancelled') return 'interrupted';
  return undefined;
}

export function openCodeSessionDisplayState(session: OpenCodeSession): OpenCodeSessionDisplayState {
  if (session.active === undefined) return 'unknown';
  if (session.active) {
    return session.executionStatus && activeStates.has(session.executionStatus)
      ? session.executionStatus as OpenCodeSessionDisplayState
      : 'running';
  }
  if (session.executionStatus === 'failed') return 'failed';
  if (session.executionStatus === 'cancelled') return 'cancelled';
  if (session.executionStatus === 'interrupted') return 'interrupted';
  if (session.executionStatus === 'completed' || session.outcome === 'succeeded') return 'completed';
  if (session.outcome === 'failed') return 'failed';
  if (session.outcome === 'interrupted') return 'interrupted';
  return 'idle';
}

export function updateSessionExecutionFromEvent(
  sessions: readonly OpenCodeSession[],
  event: OpenCodeRuntimeEvent,
  status: SessionExecutionStatus,
  observedAt = Date.now(),
  contextKey?: string,
): OpenCodeSession[] {
  return sessions.map((session) => {
    if (session.id !== event.sessionId || (contextKey && session.contextKey !== contextKey)) return session;
    const eventTimestamp = event.eventTimestamp ?? observedAt;
    if (session.executionEventTimestamp !== undefined && eventTimestamp < session.executionEventTimestamp) return session;
    const active = activeStates.has(status);
    const outcome = terminalOutcome(status);
    const { outcome: _previousOutcome, ...withoutPreviousOutcome } = session;
    return {
      ...withoutPreviousOutcome,
      active,
      executionStatus: status,
      executionObservedAt: observedAt,
      executionEventTimestamp: eventTimestamp,
      ...(outcome ? { outcome } : {}),
    };
  });
}

export function updateSessionActiveFromQuery(
  sessions: readonly OpenCodeSession[],
  sessionId: string,
  active: boolean | null,
  observedAt = Date.now(),
): OpenCodeSession[] {
  return sessions.map((session) => {
    if (session.id !== sessionId) return session;
    if (session.executionObservedAt !== undefined && session.executionObservedAt > observedAt) return session;
    const { executionStatus: _oldStatus, executionObservedAt: _oldObservedAt, executionEventTimestamp: _oldEventTimestamp, ...base } = session;
    if (active === null) {
      const { active: _oldActive, ...unknown } = base;
      return unknown;
    }
    if (active) {
      const { outcome: _oldOutcome, ...running } = base;
      return { ...running, active: true, executionStatus: 'running', executionObservedAt: observedAt, executionEventTimestamp: observedAt };
    }
    const terminal: SessionExecutionStatus | undefined = session.outcome === 'succeeded' ? 'completed'
      : session.outcome === 'failed' ? 'failed' : session.outcome === 'interrupted' ? 'interrupted' : undefined;
    return { ...base, active: false, ...(terminal ? { executionStatus: terminal } : {}), executionObservedAt: observedAt, executionEventTimestamp: observedAt };
  });
}

export function reconcileSessionsFromServer(
  fetched: readonly OpenCodeSession[],
  previous: readonly OpenCodeSession[],
  requestStartedAt: number,
  contextKey?: string,
): OpenCodeSession[] {
  const previousById = new Map(previous.map((session) => [session.id, session]));
  return fetched.map((session) => {
    const recentEvent = previousById.get(session.id);
    const scopedSession = contextKey ? { ...session, contextKey } : session;
    if (recentEvent?.executionObservedAt !== undefined && recentEvent.executionObservedAt > requestStartedAt
      && (!contextKey || recentEvent.contextKey === contextKey)) {
      return { ...scopedSession, ...recentEvent };
    }
    const refreshedAt = Date.now();
    const { executionStatus: _oldStatus, executionObservedAt: _oldObservedAt, executionEventTimestamp: _oldEventAt, ...fresh } = session;
    const executionStatus: SessionExecutionStatus | undefined = session.active === true
      ? 'running'
      : session.active === false
        ? session.outcome === 'succeeded' ? 'completed' : session.outcome === 'failed' ? 'failed' : session.outcome === 'interrupted' ? 'interrupted' : undefined
        : undefined;
    return {
      ...fresh,
      ...(contextKey ? { contextKey } : {}),
      ...(executionStatus ? { executionStatus } : {}),
      executionObservedAt: refreshedAt,
      executionEventTimestamp: refreshedAt,
    };
  });
}

export function isSessionExecutionMutationLocked(session: OpenCodeSession | undefined): boolean {
  return session?.active !== false;
}
