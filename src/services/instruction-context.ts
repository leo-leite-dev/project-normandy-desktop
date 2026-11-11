import type { InstructionAgentEvidence, InstructionContextStatus, InstructionFileEvidence } from '../types';

const states = new Set<InstructionContextStatus['state']>(['confirmed', 'unconfirmed', 'error', 'none']);
export const INSTRUCTION_STATUS_TIMEOUT_MS = 12_000;

export function withInstructionStatusTimeout<T>(operation: Promise<T>, timeoutMs = INSTRUCTION_STATUS_TIMEOUT_MS): Promise<T> {
  let timer: number | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = globalThis.setTimeout(() => reject(new Error('A verificação das instruções excedeu o tempo limite.')), timeoutMs);
  });
  return Promise.race([operation, timeout]).finally(() => { if (timer !== undefined) globalThis.clearTimeout(timer); });
}

export function instructionAgentEvidenceFromHistory(messages: readonly unknown[], sessionId: string): InstructionAgentEvidence {
  const history = messages.filter(isRecord);
  const userMessages = history.filter((message) => isRecord(message.info)
    && message.info.sessionID === sessionId && message.info.role === 'user');
  const user = userMessages.reduce<Record<string, unknown> | null>((latest, message) => {
    if (!isRecord(message.info)) return latest;
    const timestamp = isRecord(message.info.time) && finiteTimestamp(message.info.time.created) ? message.info.time.created : 0;
    const previous = latest && isRecord(latest.info) && isRecord(latest.info.time) && finiteTimestamp(latest.info.time.created) ? latest.info.time.created : -1;
    return timestamp >= previous ? message : latest;
  }, null);
  const userInfo = user && isRecord(user.info) ? user.info : null;
  const requestId = userInfo && typeof userInfo.id === 'string' ? userInfo.id : null;
  const lastRequestAt = userInfo && isRecord(userInfo.time) && finiteTimestamp(userInfo.time.created) ? userInfo.time.created : null;
  const assistant = [...history].reverse().find((message) => isRecord(message.info)
    && message.info.sessionID === sessionId && message.info.role === 'assistant'
    && typeof message.info.agent === 'string' && typeof message.info.parentID === 'string');
  const assistantInfo = assistant && isRecord(assistant.info) ? assistant.info : null;
  return {
    sessionId,
    agentId: assistantInfo && typeof assistantInfo.agent === 'string' ? assistantInfo.agent : null,
    agentMessageId: assistantInfo && typeof assistantInfo.id === 'string' ? assistantInfo.id : null,
    agentRequestId: assistantInfo && typeof assistantInfo.parentID === 'string' ? assistantInfo.parentID : requestId,
    lastRequestAt,
  };
}

export function parseInstructionContextStatus(value: unknown): InstructionContextStatus {
  if (!isRecord(value) || typeof value.state !== 'string' || !states.has(value.state as InstructionContextStatus['state'])
    || typeof value.personal !== 'boolean' || typeof value.selectedDirectory !== 'string'
    || !(value.workingDirectory === null || typeof value.workingDirectory === 'string')
    || !(value.sessionId === null || typeof value.sessionId === 'string')
    || !(value.agentId === null || typeof value.agentId === 'string')
    || !(value.agentSource === null || typeof value.agentSource === 'string')
    || !(value.agentMessageId === null || typeof value.agentMessageId === 'string')
    || !(value.agentRequestId === null || typeof value.agentRequestId === 'string')
    || !nullableTimestamp(value.lastRequestAt) || !finiteTimestamp(value.checkedAt)
    || !Array.isArray(value.files) || value.files.length > 4_200 || !Array.isArray(value.problems) || value.problems.length > 64 || !value.problems.every((item) => typeof item === 'string')
    || typeof value.confirmationSource !== 'string') {
    throw new Error('O estado de instruções retornado pelo OpenCode não é válido.');
  }
  return {
    state: value.state as InstructionContextStatus['state'],
    personal: value.personal,
    selectedDirectory: value.selectedDirectory,
    workingDirectory: value.workingDirectory,
    sessionId: value.sessionId,
    agentId: value.agentId,
    agentSource: value.agentSource,
    agentMessageId: value.agentMessageId,
    agentRequestId: value.agentRequestId,
    lastRequestAt: value.lastRequestAt,
    checkedAt: value.checkedAt,
    files: value.files.map(parseInstructionFile),
    confirmationSource: value.confirmationSource,
    problems: value.problems as string[],
  };
}

function parseInstructionFile(value: unknown): InstructionFileEvidence {
  if (!isRecord(value) || typeof value.path !== 'string' || value.path.length > 32_768
    || typeof value.origin !== 'string' || typeof value.appliesToSessionDirectory !== 'boolean'
    || typeof value.sizeBytes !== 'number' || !Number.isSafeInteger(value.sizeBytes) || value.sizeBytes < 0
    || !nullableTimestamp(value.modifiedAt) || typeof value.changedAfterLastRequest !== 'boolean') {
    throw new Error('Um arquivo de instruções retornado pelo OpenCode não é válido.');
  }
  return {
    path: value.path,
    origin: value.origin,
    appliesToSessionDirectory: value.appliesToSessionDirectory,
    sizeBytes: value.sizeBytes,
    modifiedAt: value.modifiedAt,
    changedAfterLastRequest: value.changedAfterLastRequest,
  };
}

function finiteTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function nullableTimestamp(value: unknown): value is number | null {
  return value === null || finiteTimestamp(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
