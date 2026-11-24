import type { ManualTaskCompletion, OpenCodeRuntimeEvent, SessionActivity, TaskChangeCapture, TaskChangeRecord, TaskConclusion, TaskConclusionOperation, TaskProgressStep } from '../types';
import { settleTaskProgress, taskProgressFromEvents } from './task-progress';

const outcomes = new Set(['succeeded', 'failed', 'interrupted', 'cancelled']);
const visualFilePattern = /\.(?:css|scss|sass|less|styl|html?|vue|svelte|astro|mdx|svg|png|jpe?g|webp|gif|avif|bmp|tiff?|tga|dds|exr|hdr|ktx2?|basis|psd|ase(?:prite)?|woff2?|ttf|otf|qml|xaml|axaml|razor|glb|gltf|obj|fbx|blend|dae|stl|3ds|ply|usd|usdz|abc|mtl|ma|mb|unity|unitypackage|tscn|scn|scene|prefab|rbxlx?|rbxmx?|map|world|level|umap|bvh|anim|anims|vmd|vpd|smd|vta|dmx|anm|xaf|xsm|shader|glsl|vert|frag|hlsl|usf|ush|cginc)$/i;
const appearanceCodePattern = /\.(?:ts|tsx|js|jsx|mjs|cjs|lua|cs|gd|py|rs|java|kt|swift|c|cc|cpp|h|hh|hpp|go)$/i;
const appearanceCodeDirectory = /(?:^|\/)(?:app|ui|interface|hud|menus?|components?|pages?|routes?|views?|screens?|widgets?|layouts?|frontend|front-end|presentation|visuals?|appearance|renderers?)(?:\/|$)/i;
const technicalCodeDirectory = /(?:^|\/)(?:api|services?|server|scripts?|infrastructure|generated|types?|config)(?:\/|$)/i;
const uiEntryPoint = /(?:^|\/)(?:app|index|main|layout|page|routes?)\.(?:tsx|jsx|vue|svelte|astro)$/i;
const visualConfigPattern = /(?:^|\/)(?:theme|tokens|design-tokens|tailwind\.config)\.(?:json|js|ts|cjs|mjs)$/i;
const scenarioDataPathPattern = /(?:^|\/)(?:scenes?|levels?|maps?|worlds?|environments?|scenarios?|stages?)\/.*\.(?:json|ya?ml|xml|toml)$/i;
const visualResourcePathPattern = /(?:^|\/)(?:materials?|meshes?|models?|textures?|animations?|scenes?)\/.*\.(?:mat|tres|uasset)$/i;

export function taskChangeRequiresVisualCapture(value: unknown): boolean {
  if (!isRecord(value) || !Array.isArray(value['changes'])
    || (value['captureStatus'] !== undefined && value['captureStatus'] !== 'captured')) return false;
  return (value['changes'] as unknown[]).some((item) => {
    if (!isRecord(item)) return false;
    const paths = [item['path'], item['previousPath']].filter((path): path is string => typeof path === 'string');
    return paths.some((path) => {
      const normalized = path.replaceAll('\\', '/');
      const filename = normalized.split('/').at(-1) ?? '';
      if (/\.(?:test|spec)\.[^.]+$/i.test(filename) || /(?:^|\/)(?:__tests__|test|tests)(?:\/|$)/i.test(normalized)) return false;
      if (/\.(?:js|jsx|ts|tsx|mjs|cjs|css|scss)\.map$/i.test(filename)) return false;
      if (visualFilePattern.test(filename)) return true;
      if (scenarioDataPathPattern.test(normalized)) return true;
      if (visualResourcePathPattern.test(normalized)) return true;
      if (visualConfigPattern.test(normalized)) return true;
      return appearanceCodePattern.test(filename) && !technicalCodeDirectory.test(normalized)
        && (appearanceCodeDirectory.test(normalized) || uiEntryPoint.test(normalized));
    });
  });
}

export function taskConclusionsFromHistory(
  messages: readonly unknown[],
  activities: readonly SessionActivity[],
  expectedSessionId: string,
  changeRecords: readonly TaskChangeRecord[] = [],
  progressEvents: readonly OpenCodeRuntimeEvent[] = [],
  manualCompletions: readonly ManualTaskCompletion[] = [],
  captureLoadError?: string,
): TaskConclusion[] {
  const conclusions: TaskConclusion[] = [];
  const seen = new Set<string>();
  for (const entry of messages) {
    if (!isRecord(entry) || !isRecord(entry.info) || entry.info.role !== 'idle') continue;
    const info = entry.info;
    if (info.sessionID !== expectedSessionId || typeof info.id !== 'string' || seen.has(info.id)) continue;
    if (typeof info.outcome !== 'string' || !outcomes.has(info.outcome)) continue;
    const requestIds = stringArray(info.requestIDs);
    if (requestIds.length === 0 && typeof info.parentID === 'string') requestIds.push(info.parentID);
    if (requestIds.length === 0) continue;
    seen.add(info.id);

    const requestIdSet = new Set(requestIds);
    const parentRequestId = typeof info.parentID === 'string' ? info.parentID : undefined;
    const userRequestIds = requestIds.filter((id) => messages.some((message) => isRecord(message)
      && isRecord(message.info) && message.info.role === 'user'
      && message.info.sessionID === expectedSessionId && message.info.id === id));
    const requestId = parentRequestId && userRequestIds.includes(parentRequestId)
      ? parentRequestId
      : userRequestIds[userRequestIds.length - 1] ?? (parentRequestId && requestIds.includes(parentRequestId) ? parentRequestId : requestIds[requestIds.length - 1]!);
    const requestUser = messages.find((message) => isRecord(message)
      && isRecord(message.info) && message.info.id === requestId && message.info.sessionID === expectedSessionId);
    const requestInfo = isRecord(requestUser) && isRecord(requestUser.info) ? requestUser.info : undefined;
    const requestTime = requestInfo && isRecord(requestInfo.time) && typeof requestInfo.time.created === 'number'
      ? requestInfo.time.created
      : 0;
    const requestText = isRecord(requestUser) ? extractText(requestUser) : '';
    const changes = changeRecords
      .filter((record) => record.sessionId === expectedSessionId && requestIdSet.has(record.requestId))
      .flatMap((record) => record.changes);
    const assistantMessages = messages.filter((message): message is Record<string, unknown> => {
      if (!isRecord(message) || !isRecord(message.info)) return false;
      return message.info.role === 'assistant'
        && typeof message.info.parentID === 'string'
        && requestIdSet.has(message.info.parentID);
    });
    const assistantIds = new Set(assistantMessages.flatMap((message) => {
      const messageId = isRecord(message.info) ? message.info.id : undefined;
      return typeof messageId === 'string' ? [messageId] : [];
    }));
    const requestAssistantMessages = assistantMessages.filter((message) => isRecord(message.info) && message.info.parentID === requestId);
    const finalAssistant = [...(requestAssistantMessages.length > 0 ? requestAssistantMessages : assistantMessages)]
      .reverse().find((message) => extractText(message).trim().length > 0);
    const responseOriginal = finalAssistant ? extractText(finalAssistant) : '';
    const responseMessageId = finalAssistant && isRecord(finalAssistant.info) && typeof finalAssistant.info.id === 'string'
      ? finalAssistant.info.id
      : undefined;

    const operations = uniqueOperations(activities
      .filter((activity) => activity.sessionId === expectedSessionId && activity.assistantMessageId && assistantIds.has(activity.assistantMessageId))
      .map(toConclusionOperation));
    const outcome = info.outcome as TaskConclusion['outcome'];
    const hasCompletedOperation = operations.some((operation) => operation.status === 'completed');
    const timestamp = isRecord(info.time) && typeof info.time.created === 'number' && Number.isFinite(info.time.created)
      ? info.time.created
      : 0;
    const requestProgressEvents = progressEvents.filter((event) => event.sessionId === expectedSessionId
      && event.taskProgressRequestId === requestId && event.taskProgress !== undefined);
    const taskProgress = settleTaskProgress(
      taskProgressFromEvents(requestProgressEvents, expectedSessionId, requestTime, requestText, requestId),
      outcome,
      '',
      timestamp || undefined,
    );
    const requestManualCompletions = manualCompletions.filter((record) => record.sessionId === expectedSessionId && record.requestId === requestId);
    const captureRecord = changeRecords.find((record) => record.sessionId === expectedSessionId && record.requestId === requestId)
      ?? changeRecords.find((record) => record.sessionId === expectedSessionId && requestIdSet.has(record.requestId));
    const changesCapture: TaskChangeCapture = captureRecord
      ? {
        status: captureRecord.captureStatus ?? (captureRecord.changes.length ? 'captured' : 'noChanges'),
        ...(captureRecord.captureReason ? { reason: captureRecord.captureReason } : {}),
      }
      : {
        status: 'unavailable',
        reason: captureLoadError ?? 'Não existe um registro de captura de alterações associado a esta requisição. Tarefas anteriores à captura ou falhas no snapshot podem não ter diffs recuperáveis.',
      };
    const status = taskConclusionStatus(outcome, taskProgress, requestManualCompletions, hasCompletedOperation);
    const executionError = isRecord(info.error) && typeof info.error.message === 'string'
      ? info.error.message.slice(0, 2_000)
      : undefined;

    conclusions.push({
      id: info.id,
      sessionId: expectedSessionId,
      requestId,
      requestIds,
      timestamp,
      status,
      outcome,
      title: reportTitle(responseOriginal, operations, outcome),
      ...(responseMessageId ? { responseMessageId } : {}),
      responseOriginal,
      taskProgress,
      ...(requestManualCompletions.length ? { manualCompletions: requestManualCompletions } : {}),
      ...(requestTime > 0 && timestamp >= requestTime ? { durationMs: timestamp - requestTime } : {}),
      ...(executionError ? { executionError } : {}),
      operations,
      ...(changes.length ? { changes } : {}),
      changesCapture,
    });
  }
  return conclusions.sort((left, right) => right.timestamp - left.timestamp);
}

export function taskConclusionStatus(
  outcome: TaskConclusion['outcome'],
  progress: TaskConclusion['taskProgress'],
  manualCompletions: readonly ManualTaskCompletion[] = [],
  hasCompletedOperation = false,
): TaskConclusion['status'] {
  if (outcome === 'cancelled') return 'paused';
  if (progress?.steps.length) {
    const isStepCompleted = (step: TaskProgressStep, index: number) => step.status === 'completed'
      || manualCompletions.some((completion) => completion.stepIndex === index && completion.stepContent === step.content);
    const completedCount = progress.steps.filter(isStepCompleted).length;
    if (outcome === 'failed' || outcome === 'interrupted') {
      return completedCount > 0 ? 'partially_completed' : outcome;
    }
    if (completedCount === progress.steps.length) return 'completed';
    return outcome === 'succeeded' ? 'incomplete' : 'pending';
  }
  if (outcome === 'succeeded') return 'completed';
  return hasCompletedOperation ? 'partially_completed' : outcome;
}

export function taskChangeRequestIdsFromHistory(messages: readonly unknown[], expectedSessionId: string): string[] {
  const ids = new Set<string>();
  for (const entry of messages) {
    if (!isRecord(entry) || !isRecord(entry.info) || entry.info.role !== 'idle' || entry.info.sessionID !== expectedSessionId) continue;
    const requestIds = stringArray(entry.info.requestIDs);
    if (requestIds.length === 0 && typeof entry.info.parentID === 'string') requestIds.push(entry.info.parentID);
    requestIds.forEach((id) => ids.add(id));
  }
  return [...ids];
}

export function preserveCapturedTaskChanges(
  refreshed: readonly TaskConclusion[],
  previous: readonly TaskConclusion[],
  projectScope: string,
): TaskConclusion[] {
  const previousByRequest = new Map(previous
    .filter((conclusion) => conclusion.projectScope === projectScope && (conclusion.changes?.length ?? 0) > 0)
    .map((conclusion) => [`${conclusion.sessionId}\0${conclusion.requestId}`, conclusion]));
  return refreshed.map((conclusion) => {
    const prior = previousByRequest.get(`${conclusion.sessionId}\0${conclusion.requestId}`);
    if (!prior || (conclusion.changes?.length ?? 0) > 0) return { ...conclusion, projectScope };
    return {
      ...conclusion,
      projectScope,
      changes: prior.changes,
      changesCapture: prior.changesCapture,
    };
  });
}

const developmentTools = new Set(['read', 'write', 'edit', 'apply_patch', 'multiedit', 'bash', 'shell', 'glob', 'grep', 'ripgrep', 'lsp', 'git']);
const sourceFilePattern = /\.(?:c|cc|cpp|h|hpp|cs|css|go|html|java|js|jsx|json|md|mjs|php|py|rs|scss|sh|sql|swift|toml|ts|tsx|vue|xml|yaml|yml)$/i;

export function isProgrammingConclusion(conclusion: TaskConclusion): boolean {
  if (!conclusion.taskProgress?.source || !['todowrite', 'todowrite_draft', 'combined'].includes(conclusion.taskProgress.source)) return false;
  if (conclusion.changes?.some((change) => sourceFilePattern.test(change.path))) return true;
  return conclusion.operations.some((operation) => developmentTools.has((operation.tool ?? '').toLowerCase())
    || Boolean(operation.filePath && sourceFilePattern.test(operation.filePath))
    || Boolean(operation.command && /\b(?:npm|pnpm|yarn|bun|cargo|rustc|pytest|vitest|jest|tsc|eslint|prettier|dotnet|go test|mvn|gradle)\b/i.test(operation.command)));
}

function toConclusionOperation(activity: SessionActivity): TaskConclusionOperation {
  return {
    id: activity.id,
    title: activity.title,
    status: activity.status,
    timestamp: activity.timestamp,
    ...(activity.tool ? { tool: activity.tool } : {}),
    ...(activity.command ? { command: activity.command } : {}),
    ...(activity.filePath ? { filePath: activity.filePath } : {}),
    ...(activity.detail ? { detail: activity.detail } : {}),
  };
}

function uniqueOperations(operations: TaskConclusionOperation[]): TaskConclusionOperation[] {
  const seen = new Set<string>();
  const result: TaskConclusionOperation[] = [];
  for (const operation of operations) {
    if (seen.has(operation.id)) continue;
    seen.add(operation.id);
    result.push(operation);
  }
  return result.sort((left, right) => left.timestamp - right.timestamp);
}

function reportTitle(report: string, operations: TaskConclusionOperation[], outcome: TaskConclusion['outcome']): string {
  const title = report.split(/\r?\n/)
    .map((line) => line.trim().replace(/^#{1,6}\s*|^[-*•]\s*|^\d+[.)]\s*/, ''))
    .find((line) => line && !/^(relatório|resumo|resultado|conclusão)$/i.test(line));
  if (title) return title.slice(0, 80);
  return operations[0]?.title.slice(0, 80)
    ?? (outcome === 'failed' ? 'Execução falhou' : outcome === 'interrupted' ? 'Execução interrompida' : 'Execução concluída');
}

function extractText(message: Record<string, unknown>): string {
  if (!Array.isArray(message.parts)) return '';
  return message.parts.flatMap((part) => isRecord(part) && part.type === 'text' && typeof part.text === 'string' ? [part.text] : []).join('\n');
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
