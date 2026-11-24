import type { TaskProgressSnapshot, TaskProgressStep } from '../types';

export const MAX_AUTOMATIC_CONTINUATION_TURNS = 3;
const STORAGE_KEY = 'normandy.task-continuation.v1';
const MAX_RECORDS = 128;
const MAX_STORAGE_CHARS = 256 * 1024;
const revokedScopes = new Set<string>();
export const TASK_CONTINUATION_AUTHORIZATION_EVENT = 'normandy:task-continuation-authorization';

export interface TaskContinuationAuthorizationRequest {
  sessionId: string;
  taskId: string;
  enabled: boolean;
}

export interface TaskContinuationScope {
  instance: 'project' | 'personal';
  projectId: string | null;
  worktreeId: string | null;
  sessionId: string;
  taskId: string;
}

export interface TaskContinuationAuthorization {
  scope: TaskContinuationScope;
  authorizedAt: number;
  maxTurns: number;
  terminalRequestIds: string[];
}

export type AutomaticContinuationDecision =
  | { kind: 'continue'; authorization: TaskContinuationAuthorization }
  | { kind: 'unauthorized' | 'complete' | 'blocked' | 'limit' | 'duplicate' };

export function taskNeedsContinuation(steps: readonly TaskProgressStep[]): boolean {
  return steps.some((step) => stepNeedsContinuation(step));
}

export function taskContinuationBlocked(steps: readonly TaskProgressStep[]): boolean {
  return steps.some((step) => stepBlocksAutomaticContinuation(step));
}

export function readTaskContinuationAuthorization(scope: TaskContinuationScope): TaskContinuationAuthorization | null {
  if (!isScope(scope) || revokedScopes.has(scopeKey(scope))) return null;
  return readRecords().find((record) => sameScope(record.scope, scope)) ?? null;
}

export function setTaskContinuationAuthorization(
  scope: TaskContinuationScope,
  enabled: boolean,
  now = Date.now(),
): TaskContinuationAuthorization | null {
  if (!isScope(scope)) return null;
  const records = readRecords().filter((record) => !sameScope(record.scope, scope));
  if (!enabled) {
    rememberRevocation(scope);
    if (writeRecords(records)) revokedScopes.delete(scopeKey(scope));
    return null;
  }
  const authorization: TaskContinuationAuthorization = {
    scope,
    authorizedAt: now,
    maxTurns: MAX_AUTOMATIC_CONTINUATION_TURNS,
    terminalRequestIds: [],
  };
  if (!writeRecords([...records, authorization].slice(-MAX_RECORDS))) return null;
  revokedScopes.delete(scopeKey(scope));
  return authorization;
}

/** Reserves each terminal turn before dispatch so duplicate events never send a second continuation. */
export function reserveAutomaticContinuation(
  scope: TaskContinuationScope,
  progress: TaskProgressSnapshot,
  terminalRequestId: string,
): AutomaticContinuationDecision {
  if (!isScope(scope) || !terminalRequestId || terminalRequestId.length > 256) return { kind: 'blocked' };
  if (revokedScopes.has(scopeKey(scope))) return { kind: 'unauthorized' };
  const records = readRecords();
  const index = records.findIndex((record) => sameScope(record.scope, scope));
  if (index < 0) return { kind: 'unauthorized' };
  if (progress.terminalOutcome !== 'succeeded' && progress.terminalOutcome !== 'failed') return { kind: 'blocked' };
  if (!taskNeedsContinuation(progress.steps)) return { kind: 'complete' };
  if (taskContinuationBlocked(progress.steps)) return { kind: 'blocked' };
  const authorization = records[index]!;
  if (authorization.terminalRequestIds.includes(terminalRequestId)) return { kind: 'duplicate' };
  if (authorization.terminalRequestIds.length >= authorization.maxTurns) return { kind: 'limit' };
  const reserved = { ...authorization, terminalRequestIds: [...authorization.terminalRequestIds, terminalRequestId] };
  records[index] = reserved;
  if (!writeRecords(records)) return { kind: 'blocked' };
  return { kind: 'continue', authorization: reserved };
}

function stepNeedsContinuation(step: TaskProgressStep): boolean {
  if (step.status !== 'completed') return true;
  return Boolean(step.subtasks?.some((subtask) => subtask.status !== 'completed'));
}

function stepBlocksAutomaticContinuation(step: TaskProgressStep): boolean {
  if (['interrupted', 'cancelled', 'unconfirmed', 'executing'].includes(step.status)) return true;
  return Boolean(step.subtasks?.some((subtask) => ['interrupted', 'cancelled', 'unconfirmed', 'executing'].includes(subtask.status)));
}

function readRecords(): TaskContinuationAuthorization[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const serialized = localStorage.getItem(STORAGE_KEY) ?? '[]';
    if (serialized.length > MAX_STORAGE_CHARS) return [];
    const value: unknown = JSON.parse(serialized);
    if (!Array.isArray(value)) return [];
    return value.filter(isAuthorization).slice(-MAX_RECORDS);
  } catch { return []; }
}

function writeRecords(records: readonly TaskContinuationAuthorization[]): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    const serialized = JSON.stringify(records.slice(-MAX_RECORDS));
    if (serialized.length > MAX_STORAGE_CHARS) return false;
    localStorage.setItem(STORAGE_KEY, serialized);
    return true;
  } catch { /* Fail closed: automatic continuation remains disabled. */ return false; }
}

function isAuthorization(value: unknown): value is TaskContinuationAuthorization {
  if (!isRecord(value) || !isRecord(value.scope) || !Array.isArray(value.terminalRequestIds)) return false;
  return isScope(value.scope)
    && Number.isSafeInteger(value.authorizedAt)
    && value.maxTurns === MAX_AUTOMATIC_CONTINUATION_TURNS
    && value.terminalRequestIds.length <= MAX_AUTOMATIC_CONTINUATION_TURNS
    && value.terminalRequestIds.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 256);
}

function isScope(value: unknown): value is TaskContinuationScope {
  if (!isRecord(value)) return false;
  return (value.instance === 'project' || value.instance === 'personal')
    && (value.projectId === null || (typeof value.projectId === 'string' && value.projectId.length <= 256))
    && (value.worktreeId === null || (typeof value.worktreeId === 'string' && value.worktreeId.length <= 256))
    && typeof value.sessionId === 'string' && value.sessionId.length > 0 && value.sessionId.length <= 256
    && typeof value.taskId === 'string' && value.taskId.length > 0 && value.taskId.length <= 256
    && (value.instance !== 'project' || (typeof value.projectId === 'string' && typeof value.worktreeId === 'string'))
    && (value.instance !== 'personal' || (value.projectId === null && value.worktreeId === null));
}

function sameScope(left: TaskContinuationScope, right: TaskContinuationScope): boolean {
  return left.instance === right.instance && left.projectId === right.projectId
    && left.worktreeId === right.worktreeId && left.sessionId === right.sessionId && left.taskId === right.taskId;
}

function scopeKey(scope: TaskContinuationScope): string {
  return [scope.instance, scope.projectId ?? '', scope.worktreeId ?? '', scope.sessionId, scope.taskId].join('\0');
}

function rememberRevocation(scope: TaskContinuationScope): void {
  if (revokedScopes.size >= MAX_RECORDS) {
    const oldest = revokedScopes.values().next().value as string | undefined;
    if (oldest) revokedScopes.delete(oldest);
  }
  revokedScopes.add(scopeKey(scope));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
