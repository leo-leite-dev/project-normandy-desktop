import type {
  OpenCodeRuntimeEvent,
  TaskProgressSnapshot,
  TaskProgressStep,
  TaskProgressStatus,
} from '../types';

const statuses = new Set<TaskProgressStatus>(['pending', 'executing', 'completed', 'failed', 'interrupted', 'cancelled', 'unconfirmed']);
const maxSteps = 100;

export type TaskProgressBySession = Record<string, TaskProgressSnapshot>;

export function acceptTaskProgressRequest(
  current: TaskProgressBySession,
  sessionKey: string,
  requestId: string,
  requestStartedAt: number,
  source: 'opencode_user_message' | 'desktop_request_start',
): TaskProgressBySession {
  const progress = current[sessionKey];
  if (!progress || !requestId || !Number.isSafeInteger(requestStartedAt) || requestStartedAt <= 0) return current;
  const continuingTask = progress.continuation === true;
  const taskStartedAt = continuingTask ? progress.taskStartedAt ?? requestStartedAt : requestStartedAt;
  const taskStartedAtSource = continuingTask
    ? progress.taskStartedAtSource ?? 'desktop_task_start'
    : source === 'opencode_user_message' ? 'opencode_history' as const : 'desktop_task_start' as const;
  if (progress.requestId === requestId) {
    return {
      ...current,
      [sessionKey]: {
        ...progress,
        since: requestStartedAt,
        requestStartedAt,
        requestStartedAtSource: source,
        taskStartedAt,
        taskStartedAtSource,
      },
    };
  }
  return {
    ...current,
    [sessionKey]: {
      ...progress,
      steps: continuingTask ? progress.steps : [],
      since: requestStartedAt,
      updatedAt: null,
      taskProgressUpdatedAt: null,
      terminalUpdatedAt: null,
      terminalOutcome: undefined,
      source: undefined,
      activeToolSteps: {},
      requestId,
      requestStartedAt,
      requestStartedAtSource: source,
      taskStartedAt,
      taskStartedAtSource,
      taskId: continuingTask ? progress.taskId ?? progress.requestId ?? requestId : requestId,
      activeStepStartedAt: {},
      durationSamplesMs: continuingTask ? progress.durationSamplesMs?.slice(-32) ?? [] : [],
      lastActivityAt: requestStartedAt,
      diagnostics: { received: 0, applied: 0, discarded: 0 },
      continuation: continuingTask,
    },
  };
}

export function taskStepTimingKey(index: number, content: string): string {
  return `${index}:${content}`;
}

export function taskStepPercentage(step: TaskProgressStep): number | null {
  if (step.status === 'pending') return 0;
  if (step.status === 'completed') return 100;
  const subtasks = step.subtasks;
  if (!subtasks || subtasks.length === 0) return null;
  return Math.round((subtasks.filter((subtask) => subtask.status === 'completed').length / subtasks.length) * 100);
}

export function taskOverallPercentage(steps: readonly TaskProgressStep[]): number | null {
  if (steps.length === 0) return null;
  return Math.round((steps.filter((step) => step.status === 'completed').length / steps.length) * 100);
}

export function taskProgressKnownBasePercentage(steps: readonly TaskProgressStep[]): number {
  return taskOverallPercentage(steps) ?? 0;
}

export interface TaskProgressEstimate {
  percentage: number | null;
  estimated: boolean;
}

export interface TaskProgressPresentation {
  steps: TaskProgressEstimate[];
  overallPercentage: number | null;
  overallEstimated: boolean;
  elapsedMs: number;
  requestElapsedMs: number;
  taskElapsedMs: number;
  remainingMs: number | null;
  sampleCount: number;
}

export function taskProgressPresentation(progress: TaskProgressSnapshot, now = Date.now()): TaskProgressPresentation {
  const steps = progress.steps.map((): TaskProgressEstimate => ({ percentage: null, estimated: false }));
  const overallPercentage = taskOverallPercentage(progress.steps);
  const requestStartedAt = progress.requestStartedAt ?? progress.since;
  const taskStartedAt = progress.taskStartedAt ?? requestStartedAt;
  const elapsedAt = progress.terminalOutcome ? progress.terminalUpdatedAt ?? progress.updatedAt ?? now : now;
  const requestElapsedMs = Math.max(0, elapsedAt - requestStartedAt);
  const taskElapsedMs = Math.max(0, elapsedAt - taskStartedAt);
  return {
    steps,
    overallPercentage,
    overallEstimated: overallPercentage !== null && steps.some((step) => step.estimated),
    elapsedMs: taskElapsedMs,
    requestElapsedMs,
    taskElapsedMs,
    remainingMs: null,
    sampleCount: 0,
  };
}

export function extractTaskPlan(message: string): Pick<TaskProgressSnapshot, 'steps' | 'source'> {
  void message;
  return { steps: [] };
}

export function resetTaskProgressForSession(
  current: TaskProgressBySession,
  sessionKey: string,
  message: string,
  since: number,
): TaskProgressBySession {
  return {
    ...current,
    [sessionKey]: {
      ...extractTaskPlan(message),
      since,
      updatedAt: null,
      source: undefined,
      activeToolSteps: {},
      taskStartedAt: since,
      taskId: undefined,
      taskStartedAtSource: 'desktop_task_start',
      requestStartedAt: since,
      requestStartedAtSource: 'desktop_request_start',
      continuation: false,
      activeStepStartedAt: {},
      durationSamplesMs: [],
      lastActivityAt: null,
      diagnostics: { received: 0, applied: 0, discarded: 0 },
    },
  };
}

export function continueTaskProgressForSession(
  current: TaskProgressBySession,
  sessionKey: string,
  since: number,
): TaskProgressBySession {
  const progress = current[sessionKey];
  if (!progress || progress.steps.length === 0) return current;
  const { terminalOutcome: _outcome, terminalUpdatedAt: _terminalAt, requestId: _requestId, ...resumable } = progress;
  return {
    ...current,
    [sessionKey]: {
      ...resumable,
      steps: progress.steps.map((step) => step.status === 'completed' ? step : { ...step, status: 'pending' }),
      source: undefined,
      since,
      requestStartedAt: since,
      requestStartedAtSource: 'desktop_request_start',
      updatedAt: null,
      taskProgressUpdatedAt: null,
      activeToolSteps: {},
      activeStepStartedAt: {},
      durationSamplesMs: [],
      diagnostics: { received: 0, applied: 0, discarded: 0 },
      continuation: true,
      lastActivityAt: since,
    },
  };
}

export function latestUserMessage(messages: readonly unknown[]): { id?: string; timestamp: number; text: string } {
  let latest: { id?: string; timestamp: number; text: string } = { timestamp: 0, text: '' };
  for (const message of messages) {
    if (!isRecord(message) || !isRecord(message.info) || message.info.role !== 'user') continue;
    const time = isRecord(message.info.time) ? message.info.time.created : undefined;
    const timestamp = typeof time === 'number' && Number.isFinite(time) ? time : 0;
    const parts = Array.isArray(message.parts) ? message.parts : [];
    const text = parts.flatMap((part) => isRecord(part) && part.type === 'text' && typeof part.text === 'string' ? [part.text] : []).join('\n');
    if (timestamp >= latest.timestamp) {
      latest = {
        ...(typeof message.info.id === 'string' ? { id: message.info.id } : {}),
        timestamp,
        text,
      };
    }
  }
  return latest;
}

export function latestAssistantMessage(messages: readonly unknown[], afterTimestamp = 0, parentUserId?: string): string {
  let latestTimestamp = -1;
  let latestText = '';
  for (const message of messages) {
    if (!isRecord(message) || !isRecord(message.info) || message.info.role !== 'assistant') continue;
    if (parentUserId && message.info.parentID !== parentUserId) continue;
    const time = isRecord(message.info.time) ? message.info.time.created : undefined;
    const timestamp = typeof time === 'number' && Number.isFinite(time) ? time : 0;
    if (timestamp < afterTimestamp || timestamp < latestTimestamp) continue;
    const parts = Array.isArray(message.parts) ? message.parts : [];
    const text = parts.flatMap((part) => isRecord(part) && part.type === 'text' && typeof part.text === 'string' ? [part.text] : []).join('\n');
    latestTimestamp = timestamp;
    latestText = text;
  }
  return latestText;
}

export function latestUserMessageTimestamp(messages: readonly unknown[]): number {
  return latestUserMessage(messages).timestamp;
}

export function taskProgressOutcomeFromHistory(
  messages: readonly unknown[],
  sessionId: string,
  requestId: string,
): 'succeeded' | 'failed' | 'interrupted' | 'cancelled' | undefined {
  for (const entry of messages) {
    if (!isRecord(entry) || !isRecord(entry.info) || entry.info.role !== 'idle' || entry.info.sessionID !== sessionId) continue;
    if (entry.info.outcome !== 'succeeded' && entry.info.outcome !== 'failed' && entry.info.outcome !== 'interrupted' && entry.info.outcome !== 'cancelled') continue;
    const requestIds = Array.isArray(entry.info.requestIDs)
      ? entry.info.requestIDs.filter((id): id is string => typeof id === 'string')
      : [];
    const parentId = typeof entry.info.parentID === 'string' ? entry.info.parentID : undefined;
    if (!requestIds.includes(requestId) && parentId !== requestId) continue;
    const outcome = entry.info.outcome;
    if (outcome === 'succeeded' || outcome === 'failed' || outcome === 'interrupted' || outcome === 'cancelled') return outcome;
  }
  return undefined;
}

export function taskProgressTerminalTimestampFromHistory(
  messages: readonly unknown[],
  sessionId: string,
  requestId: string,
): number | undefined {
  for (const entry of messages) {
    if (!isRecord(entry) || !isRecord(entry.info) || entry.info.role !== 'idle' || entry.info.sessionID !== sessionId) continue;
    if (entry.info.outcome !== 'succeeded' && entry.info.outcome !== 'failed' && entry.info.outcome !== 'interrupted' && entry.info.outcome !== 'cancelled') continue;
    const requestIds = Array.isArray(entry.info.requestIDs)
      ? entry.info.requestIDs.filter((id): id is string => typeof id === 'string')
      : [];
    if (!requestIds.includes(requestId) && entry.info.parentID !== requestId) continue;
    const timestamp = isRecord(entry.info.time) ? entry.info.time.created : undefined;
    if (typeof timestamp === 'number' && Number.isSafeInteger(timestamp) && timestamp > 0) return timestamp;
  }
  return undefined;
}

export function taskProgressFromEvents(
  events: readonly OpenCodeRuntimeEvent[],
  sessionId: string,
  since = 0,
  message = '',
  requestId?: string,
): TaskProgressSnapshot {
  const initial = extractTaskPlan(message);
  const snapshot = events.reduce<TaskProgressSnapshot>(
    (snapshot, event) => mergeTaskProgress(snapshot, event, sessionId),
    {
      ...initial,
      since,
      updatedAt: null,
      activeToolSteps: {},
      taskStartedAt: since,
      requestStartedAt: since,
      requestStartedAtSource: requestId ? 'opencode_user_message' : 'unknown',
      ...(requestId ? { taskStartedAtSource: 'opencode_history' as const, requestId } : {}),
      ...(requestId ? { taskId: requestId } : {}),
      activeStepStartedAt: {},
      lastActivityAt: null,
      diagnostics: { received: 0, applied: 0, discarded: 0 },
    },
  );
  snapshot.durationSamplesMs = snapshot.durationSamplesMs ?? [];
  return snapshot;
}

export function taskProgressTaskStartFromHistory(
  messages: readonly unknown[],
  sessionId: string,
  requestId: string,
  continuationPrompt: string,
): number | undefined {
  const userMessages = messages.filter((message): message is Record<string, unknown> => isRecord(message)
    && isRecord(message.info) && message.info.sessionID === sessionId && message.info.role === 'user');
  let requestIndex = userMessages.findIndex((message) => isRecord(message.info) && message.info.id === requestId);
  if (requestIndex < 0) return undefined;
  while (requestIndex > 0) {
    const current = userMessages[requestIndex];
    const text = current && Array.isArray(current.parts)
      ? current.parts.flatMap((part) => isRecord(part) && part.type === 'text' && typeof part.text === 'string' ? [part.text] : []).join('\n').trim()
      : '';
    if (text !== continuationPrompt.trim()) break;
    requestIndex -= 1;
  }
  const taskStart = userMessages[requestIndex];
  if (!taskStart || !isRecord(taskStart.info) || !isRecord(taskStart.info.time)) return undefined;
  const timestamp = taskStart.info.time.created;
  return typeof timestamp === 'number' && Number.isFinite(timestamp) ? timestamp : undefined;
}

export function taskProgressContinuationFromHistory(
  messages: readonly unknown[],
  events: readonly OpenCodeRuntimeEvent[],
  sessionId: string,
  requestId: string,
  continuationPrompt: string,
): TaskProgressSnapshot | undefined {
  const users = messages.filter((message): message is Record<string, unknown> => isRecord(message)
    && isRecord(message.info) && message.info.sessionID === sessionId && message.info.role === 'user');
  const latestIndex = users.findIndex((message) => isRecord(message.info) && message.info.id === requestId);
  if (latestIndex < 0) return undefined;
  const requestText = (message: Record<string, unknown>): string => Array.isArray(message.parts)
    ? message.parts.flatMap((part) => isRecord(part) && part.type === 'text' && typeof part.text === 'string' ? [part.text] : []).join('\n').trim()
    : '';
  let firstIndex = latestIndex;
  while (firstIndex > 0 && requestText(users[firstIndex]!) === continuationPrompt.trim()) firstIndex -= 1;
  if (firstIndex === latestIndex) return undefined;
  let accumulated: TaskProgressSnapshot | undefined;
  for (let index = firstIndex; index <= latestIndex; index += 1) {
    const user = users[index]!;
    if (!isRecord(user.info) || typeof user.info.id !== 'string') continue;
    const id = user.info.id;
    const timestampValue = isRecord(user.info.time) ? user.info.time.created : undefined;
    const timestamp = typeof timestampValue === 'number' ? timestampValue : 0;
    const turnEvents = events.filter((event) => event.taskProgressRequestId === id);
    const turn = taskProgressFromEvents(turnEvents, sessionId, timestamp, requestText(user), id);
    if (!turn.source && accumulated) {
      accumulated = { ...accumulated, requestId: id, since: timestamp, requestStartedAt: timestamp, continuation: true };
      continue;
    }
    if (turn.source && accumulated) turn.steps = preserveConfirmedSteps(accumulated.steps, turn.steps);
    if (turn.source) accumulated = turn;
  }
  if (accumulated) {
    accumulated.requestId = requestId;
    const firstUser = users[firstIndex];
    if (firstUser && isRecord(firstUser.info) && typeof firstUser.info.id === 'string') accumulated.taskId = firstUser.info.id;
  }
  return accumulated;
}

export function replayTaskProgressForRequest(
  current: TaskProgressSnapshot | undefined,
  events: readonly OpenCodeRuntimeEvent[],
  sessionId: string,
  requestId: string,
  since: number,
  message: string,
  outcome: 'succeeded' | 'failed' | 'interrupted' | 'cancelled' | 'inactive',
  taskStartedAtFromHistory?: number,
  terminalAtFromHistory?: number,
): TaskProgressSnapshot {
  const historical = taskProgressFromEvents(events, sessionId, since, message, requestId);
  const recovered = settleTaskProgress(historical, outcome, '', terminalAtFromHistory);
  if (current?.requestId && current.requestId !== requestId && current.since >= since) return current;
  if (current && !current.requestId && current.since > since) return current;
  const localStart = current?.requestStartedAt ?? current?.since;
  const sameRequest = Boolean(current?.requestId === requestId);
  const taskStartedAtSource = current?.taskStartedAtSource
    ?? (current?.requestStartedAtSource === 'opencode_user_message' ? 'opencode_history' : undefined)
    ?? recovered.taskStartedAtSource;
  const requestStartedAtSource = current?.requestStartedAtSource ?? recovered.requestStartedAtSource;
  const correlatedRecovery: TaskProgressSnapshot = sameRequest && current ? {
    ...recovered,
    taskStartedAt: current.taskStartedAt ?? localStart,
    requestStartedAt: current.requestStartedAt ?? localStart,
    ...(taskStartedAtSource ? { taskStartedAtSource } : {}),
    ...(requestStartedAtSource ? { requestStartedAtSource } : {}),
  } : {
    ...recovered,
    ...(taskStartedAtFromHistory !== undefined ? {
      taskStartedAt: taskStartedAtFromHistory,
      taskStartedAtSource: 'opencode_history' as const,
    } : {}),
  };
  const resolved = preferNewerTaskProgress(correlatedRecovery, sameRequest ? current : undefined);
  return settleTaskProgress(resolved, outcome, '', terminalAtFromHistory);
}

export function taskProgressDiagnostic(
  progress: TaskProgressSnapshot,
  reason: NonNullable<TaskProgressSnapshot['diagnostics']>['lastDiscardReason'],
  timestamp = Date.now(),
): TaskProgressSnapshot {
  const diagnostics = progress.diagnostics ?? { received: 0, applied: 0, discarded: 0 };
  return {
    ...progress,
    diagnostics: {
      ...diagnostics,
      received: diagnostics.received + 1,
      discarded: diagnostics.discarded + 1,
      lastDiscardReason: reason,
      lastUpdatedAt: timestamp,
    },
  };
}

export function settleTaskProgress(
  progress: TaskProgressSnapshot,
  outcome: 'succeeded' | 'failed' | 'interrupted' | 'cancelled' | 'inactive' | undefined,
  _finalReport = '',
  terminalAt = Date.now(),
): TaskProgressSnapshot {
  if (!outcome) return progress;
  const steps: TaskProgressStep[] = progress.steps.map((step) => {
    if (step.status === 'completed' || step.status === 'failed' || step.status === 'interrupted' || step.status === 'cancelled') return step.status === 'cancelled' ? { ...step, status: 'interrupted' } : step;
    if (outcome === 'failed' && step.status === 'executing') return { ...step, status: 'failed' };
    if (outcome === 'interrupted' && step.status === 'executing') return { ...step, status: 'interrupted' };
    if (outcome === 'cancelled' && step.status === 'executing') return { ...step, status: 'cancelled' };
    if ((outcome === 'inactive' || outcome === 'succeeded') && step.status === 'executing') return { ...step, status: 'unconfirmed' };
    return step;
  });
  const terminalOutcome = outcome === 'succeeded' || outcome === 'failed' || outcome === 'interrupted' || outcome === 'cancelled'
    ? outcome
    : progress.terminalOutcome;
  const terminalUpdatedAt = terminalOutcome ? progress.terminalUpdatedAt ?? terminalAt : progress.terminalUpdatedAt;
  if (steps.every((step, index) => step === progress.steps[index])
    && terminalOutcome === progress.terminalOutcome
    && terminalUpdatedAt === progress.terminalUpdatedAt) return progress;
  return { ...progress, steps, terminalOutcome, ...(terminalUpdatedAt !== undefined ? { terminalUpdatedAt } : {}) };
}

export function preferNewerTaskProgress(
  historical: TaskProgressSnapshot,
  inMemory: TaskProgressSnapshot | undefined,
): TaskProgressSnapshot {
  if (!inMemory) return historical;
  if (historical.since > inMemory.since) return historical;
  if (historical.since < inMemory.since) return inMemory;
  const historicalTodoTime = historical.taskProgressUpdatedAt ?? null;
  const inMemoryTodoTime = inMemory.taskProgressUpdatedAt ?? null;
  if (historicalTodoTime !== null || inMemoryTodoTime !== null) {
    if (historicalTodoTime === null) return inMemory;
    if (inMemoryTodoTime === null) return historical;
    if (historicalTodoTime !== inMemoryTodoTime) return historicalTodoTime > inMemoryTodoTime ? historical : inMemory;
    const historicalApplied = historical.diagnostics?.applied ?? 0;
    const inMemoryApplied = inMemory.diagnostics?.applied ?? 0;
    if (historicalApplied !== inMemoryApplied) return historicalApplied > inMemoryApplied ? historical : inMemory;
  }
  const historicalTerminalTime = historical.terminalUpdatedAt ?? null;
  const inMemoryTerminalTime = inMemory.terminalUpdatedAt ?? null;
  if (historicalTerminalTime !== null || inMemoryTerminalTime !== null) {
    if (historicalTerminalTime === null) return inMemory;
    if (inMemoryTerminalTime === null) return historical;
    if (historicalTerminalTime !== inMemoryTerminalTime) return historicalTerminalTime > inMemoryTerminalTime ? historical : inMemory;
  }
  if (historical.updatedAt !== null && (inMemory.updatedAt === null || historical.updatedAt > inMemory.updatedAt)) return historical;
  return inMemory;
}

export function mergeTaskProgressBySession(
  current: TaskProgressBySession,
  sessionKey: string,
  event: OpenCodeRuntimeEvent,
  expectedSessionId: string,
): TaskProgressBySession {
  const previous = current[sessionKey] ?? { steps: [], since: 0, updatedAt: null, activeToolSteps: {} };
  const next = mergeTaskProgress(previous, event, expectedSessionId);
  return next === previous ? current : { ...current, [sessionKey]: next };
}

function mergeTaskProgress(
  current: TaskProgressSnapshot,
  event: OpenCodeRuntimeEvent,
  expectedSessionId: string,
): TaskProgressSnapshot {
  if (event.sessionId !== expectedSessionId) return current;
  const timestamp = typeof event.eventTimestamp === 'number' && Number.isFinite(event.eventTimestamp)
    ? event.eventTimestamp
    : Date.now();
  if (timestamp < current.since) return event.taskProgress === undefined ? current : taskProgressDiagnostic(current, 'stale_snapshot', timestamp);
  if (current.since > 0 && event.eventTimestamp === undefined) return event.taskProgress === undefined ? current : taskProgressDiagnostic(current, 'invalid_snapshot', timestamp);

  if (event.taskProgress !== undefined) {
    const diagnostics = current.diagnostics ?? { received: 0, applied: 0, discarded: 0 };
    const receivedDiagnostics = { ...diagnostics, received: diagnostics.received + 1 };
    const discard = (reason: NonNullable<TaskProgressSnapshot['diagnostics']>['lastDiscardReason']) => ({
      ...current,
      diagnostics: { ...receivedDiagnostics, discarded: receivedDiagnostics.discarded + 1, lastDiscardReason: reason, lastUpdatedAt: timestamp },
    });
    if (current.requestId && event.taskProgressRequestId !== current.requestId) return discard('stale_turn');
    const committed = event.taskProgressMode !== 'proposal';
    if (current.terminalOutcome && !committed) return discard('proposal_after_terminal');
    if (committed && current.taskProgressUpdatedAt !== undefined
      && current.taskProgressUpdatedAt !== null
      && timestamp < current.taskProgressUpdatedAt) return discard('stale_snapshot');
    const parsedTodos = parseSteps(event.taskProgress);
    const todos = parsedTodos ? preserveConfirmedSteps(current.steps, parsedTodos) : null;
    if (!todos) return discard('invalid_snapshot');
    if (committed && current.taskProgressUpdatedAt === timestamp && JSON.stringify(current.steps) === JSON.stringify(todos)) return discard('duplicate');
    const settledSteps = current.terminalOutcome
      ? settleTaskProgress({ ...current, steps: todos }, current.terminalOutcome).steps
      : todos;
    const timing = committed ? updateActiveStepTiming(current, todos, timestamp) : {
      activeStepStartedAt: current.activeStepStartedAt ?? {},
      durationSamplesMs: current.durationSamplesMs ?? [],
    };
    const reconciled = { steps: settledSteps, source: event.taskProgressMode === 'proposal' ? 'todowrite_draft' as const : 'todowrite' as const };
    return {
      ...current,
      ...reconciled,
      updatedAt: Math.max(current.updatedAt ?? timestamp, timestamp),
      taskProgressUpdatedAt: timestamp,
      activeToolSteps: {},
      ...(current.requestId || !event.taskProgressRequestId ? {} : { requestId: event.taskProgressRequestId }),
      taskStartedAt: current.taskStartedAt ?? current.since,
      activeStepStartedAt: timing.activeStepStartedAt,
      durationSamplesMs: timing.durationSamplesMs,
      lastActivityAt: Math.max(current.lastActivityAt ?? timestamp, timestamp),
      diagnostics: { ...receivedDiagnostics, applied: receivedDiagnostics.applied + 1, lastUpdatedAt: timestamp },
    };
  }

  if (event.eventType === 'session.error' || event.eventType === 'session.idle') {
    const lastTerminalTime = current.terminalUpdatedAt ?? current.taskProgressUpdatedAt ?? current.updatedAt ?? null;
    if (lastTerminalTime !== null && timestamp < lastTerminalTime) return current;
    if (current.terminalOutcome && current.terminalUpdatedAt !== undefined && current.terminalUpdatedAt !== null && timestamp < current.terminalUpdatedAt) return current;
    if (event.eventType === 'session.idle') {
      const settled = settleTaskProgress(current, 'succeeded');
      return { ...settled, updatedAt: Math.max(current.updatedAt ?? timestamp, timestamp), terminalUpdatedAt: timestamp, lastActivityAt: Math.max(current.lastActivityAt ?? timestamp, timestamp) };
    }
    const terminal = event.activityStatus === 'cancelled'
      ? 'cancelled'
      : event.activityStatus === 'interrupted'
        ? 'interrupted'
        : event.activityStatus === 'failed' ? 'failed' : null;
    if (!terminal) return current;
    const terminalStatus: TaskProgressStatus = terminal === 'cancelled' ? 'interrupted' : terminal;
    const steps: TaskProgressStep[] = current.steps.map((step) => step.status === 'executing' ? { ...step, status: terminalStatus } : step);
    if (steps.every((step, index) => step === current.steps[index]) && current.terminalOutcome === terminal) return current;
    return { ...current, steps, updatedAt: Math.max(current.updatedAt ?? timestamp, timestamp), terminalUpdatedAt: timestamp, terminalOutcome: terminal, lastActivityAt: Math.max(current.lastActivityAt ?? timestamp, timestamp) };
  }
  if (current.terminalOutcome) return current;
  if (current.lastActivityAt !== undefined && current.lastActivityAt !== null && timestamp <= current.lastActivityAt) return current;
  return { ...current, lastActivityAt: timestamp };
}

function preserveConfirmedSteps(previous: readonly TaskProgressStep[], next: TaskProgressStep[]): TaskProgressStep[] {
  const completed = previous.filter((step) => step.status === 'completed');
  const completedByContent = new Map(completed.map((step) => [step.content, step]));
  const reconciled = next.map((step) => completedByContent.has(step.content) ? { ...step, status: 'completed' as const } : step);
  const nextContent = new Set(next.map((step) => step.content));
  return [...reconciled, ...completed.filter((step) => !nextContent.has(step.content))];
}

function updateActiveStepTiming(
  current: TaskProgressSnapshot,
  nextSteps: readonly TaskProgressStep[],
  timestamp: number,
): Pick<TaskProgressSnapshot, 'activeStepStartedAt' | 'durationSamplesMs'> {
  const activeStepStartedAt = { ...(current.activeStepStartedAt ?? {}) };
  const durationSamplesMs = [...(current.durationSamplesMs ?? [])];
  nextSteps.forEach((step, index) => {
    const key = taskStepTimingKey(index, step.content);
    const previousKey = Object.keys(activeStepStartedAt).find((candidate) => candidate.startsWith(`${index}:`) && candidate !== key);
    if (previousKey) delete activeStepStartedAt[previousKey];
    if (step.status === 'executing') {
      if (activeStepStartedAt[key] === undefined) activeStepStartedAt[key] = timestamp;
      return;
    }
    const startedAt = activeStepStartedAt[key];
    if (step.status === 'completed' && startedAt !== undefined && timestamp > startedAt) {
      durationSamplesMs.push(timestamp - startedAt);
      if (durationSamplesMs.length > 32) durationSamplesMs.splice(0, durationSamplesMs.length - 32);
    }
    delete activeStepStartedAt[key];
  });
  return { activeStepStartedAt, durationSamplesMs };
}

function parseSteps(value: unknown): TaskProgressStep[] | null {
  if (!Array.isArray(value) || value.length > maxSteps) return null;
  const steps = value.flatMap((step): TaskProgressStep[] => {
    if (!isRecord(step) || typeof step.content !== 'string' || step.content.trim().length === 0 || step.content.length > 500) return [];
    if (typeof step.status !== 'string' || !statuses.has(step.status as TaskProgressStatus)) return [];
    const subtasks = parseSubtasks(step.subtasks);
    if (subtasks === null) return [];
    return [{ content: step.content.trim(), status: step.status as TaskProgressStatus, ...(subtasks ? { subtasks } : {}) }];
  });
  return steps.length === value.length ? steps : null;
}

function parseSubtasks(value: unknown): TaskProgressStep['subtasks'] | null {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 100) return null;
  const subtasks = value.flatMap((subtask): NonNullable<TaskProgressStep['subtasks']> => {
    if (!isRecord(subtask) || typeof subtask.content !== 'string' || !subtask.content.trim() || subtask.content.length > 500
      || typeof subtask.status !== 'string' || !statuses.has(subtask.status as TaskProgressStatus)) return [];
    return [{ content: subtask.content.trim(), status: subtask.status as TaskProgressStatus }];
  });
  return subtasks.length === value.length ? subtasks : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
