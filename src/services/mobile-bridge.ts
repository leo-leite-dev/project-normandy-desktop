import { invoke } from '@tauri-apps/api/core';
import type { ModelSelection } from './opencode';
import type { MobileCatalogModelOptionInput } from './mobile-catalog';

export const MOBILE_BRIDGE_PAIRED_EVENT = 'normandy:mobile-bridge-paired';
export const MOBILE_BRIDGE_MESSAGE_EVENT = 'normandy:mobile-bridge-message';
export const MOBILE_BRIDGE_SESSION_DELETED_EVENT = 'normandy:mobile-bridge-session-deleted';

export interface MobileBridgeSessionDeletedEvent {
  projectId: string;
  worktreeId: string;
  sessionId: string;
}

export function parseMobileBridgeSessionDeletedEvent(value: unknown): MobileBridgeSessionDeletedEvent {
  const event = objectValue(value);
  const validId = (item: unknown): item is string => typeof item === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(item);
  if (!validId(event.projectId) || !validId(event.worktreeId) || !validId(event.sessionId)) {
    throw new Error('O aviso de exclusão de sessão móvel não passou na validação.');
  }
  return { projectId: event.projectId, worktreeId: event.worktreeId, sessionId: event.sessionId };
}

export interface MobileBridgeStatus {
  running: boolean;
  endpoint: string | null;
  pairingExpiresAtUnixMs: number | null;
  pairedDevices: PairedMobileDevice[];
  startupError?: string | null;
}

export interface PairedMobileDevice {
  deviceId: string;
  expiresAtUnixMs: number;
}

export interface MobileBridgeStarted extends MobileBridgeStatus {
  running: true;
  endpoint: string;
  pairingQrDataUrl: string | null;
  pairingExpiresAtUnixMs: number | null;
}

export interface MobilePairingInvitation {
  pairingQrDataUrl: string;
  pairingExpiresAtUnixMs: number;
}

export interface MobileBridgeContextInput {
  instance: 'project' | 'personal';
  projectId: string | null;
  worktreeId: string | null;
  sessionId: string | null;
  directory: string;
  projectLabel: string;
  worktreeLabel: string | null;
  sessionTitle: string | null;
  modelProviderId: string | null;
  modelId: string | null;
  modelVariant: string | null;
  modelLabel: string | null;
  connected: boolean;
  sending: boolean;
  targetReady: boolean;
  providerReady: boolean;
  blockedReason: string | null;
}

export interface MobileBridgeCatalogTargetInput {
  instance: 'project';
  projectId: string;
  worktreeId: string;
  sessionId: string | null;
  projectLabel: string;
  worktreeLabel: string;
  sessionTitle: string | null;
  modelProviderId: string | null;
  modelId: string | null;
  modelVariant: string | null;
  modelLabel: string | null;
  directory: string;
  providerReady: boolean;
}

export interface MobileBridgeCatalogEntry extends Omit<MobileBridgeCatalogTargetInput, 'directory' | 'providerReady' | 'instance'> {}

export interface MobileBridgeContextSnapshot extends Omit<MobileBridgeContextInput, 'connected' | 'sending' | 'targetReady' | 'providerReady' | 'directory'> {
  contextRevision: number;
  canSubmit: boolean;
}

export interface MobileBridgeDesktopMessage {
  requestId: string;
  contextRevision: number;
  text: string;
  target: MobileBridgeContextSnapshot;
}

export type MobileRequestCompletion = 'completed' | 'failed' | 'noResponse' | 'unconfirmed';
export type MobileRequestErrorCode = 'noCredits' | 'providerAuth' | 'modelMismatch' | 'contextChanged' | 'operationBusy' | 'sessionBusy' | 'modelUnavailable' | 'desktopBlocked' | 'generationFailed';

export interface MobileBridgeSendOutcome {
  status: MobileRequestCompletion;
  errorCode?: MobileRequestErrorCode;
  openCodeRequestId?: string | null;
}

export interface MobileBridgeRequestTarget {
  instance: 'project' | 'personal';
  projectId: string | null;
  worktreeId: string | null;
  sessionId: string;
  modelProviderId: string;
  modelId: string;
  modelVariant: string | null;
}

export interface MobileBridgeRequestReceipt {
  requestId: string;
  status: 'queued' | 'dispatched' | 'completed' | 'noResponse' | 'failed' | 'unconfirmed';
  error: string | null;
  contextRevision: number;
  target: MobileBridgeRequestTarget;
  openCodeRequestId: string | null;
}

export type MobileOrchestratorApprovalKind = 'stageReview' | 'callLimit';
export type MobileOrchestratorApprovalAction = 'approve' | 'revise' | 'pause' | 'continue';
export interface MobileOrchestratorApprovalCard {
  approvalId: string;
  runId: string;
  stageId: string;
  stageTitle: string;
  kind: MobileOrchestratorApprovalKind;
  summary: string;
  callsUsed: number;
  elapsedMs: number;
}
export interface MobileOrchestratorApprovalDecision extends Omit<MobileOrchestratorApprovalCard, 'stageTitle' | 'kind' | 'summary' | 'callsUsed' | 'elapsedMs'> {
  action: MobileOrchestratorApprovalAction;
  instruction: string | null;
}

export const MAX_MOBILE_PROMPT_BYTES = 12 * 1024;
const UUID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

function loopbackEndpoint(value: unknown): string {
  if (typeof value !== 'string') throw new Error('O gateway retornou um endpoint inválido.');
  let endpoint: URL;
  try {
    endpoint = new URL(value);
  } catch {
    throw new Error('O gateway retornou um endpoint inválido.');
  }
  if (endpoint.protocol !== 'http:'
    || endpoint.hostname !== '127.0.0.1'
    || !endpoint.port
    || endpoint.username
    || endpoint.password
    || endpoint.pathname !== '/'
    || endpoint.search
    || endpoint.hash) {
    throw new Error('O gateway recusou um endpoint fora do loopback local.');
  }
  return endpoint.origin;
}

function objectValue(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('O estado do gateway retornado pelo sistema não é válido.');
  }
  return value as Record<string, unknown>;
}

function parseStatus(value: unknown): MobileBridgeStatus {
  const result = objectValue(value);
  if (typeof result.running !== 'boolean') {
    throw new Error('O estado do gateway retornado pelo sistema não é válido.');
  }
  const endpoint = result.running ? loopbackEndpoint(result.endpoint) : null;
  const pairingExpiry = result.pairingExpiresAtUnixMs;
  if (pairingExpiry !== null && (typeof pairingExpiry !== 'number' || !Number.isFinite(pairingExpiry))) {
    throw new Error('A validade do pareamento retornada pelo sistema não é válida.');
  }
  const startupError = result.startupError;
  if (startupError !== undefined && startupError !== null
    && (typeof startupError !== 'string' || startupError.length > 2_000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(startupError))) {
    throw new Error('O diagnóstico de inicialização do Mobile Bridge não é válido.');
  }
  const pairedDevices = parsePairedDevices(result.pairedDevices);
  return {
    running: result.running,
    endpoint,
    pairingExpiresAtUnixMs: pairingExpiry as number | null,
    pairedDevices,
    ...(startupError !== undefined ? { startupError: typeof startupError === 'string' ? startupError : null } : {}),
  };
}

function parsePairedDevices(value: unknown): PairedMobileDevice[] {
  if (!Array.isArray(value) || value.length > 2) {
    throw new Error('A lista de celulares pareados retornada pelo sistema não é válida.');
  }
  return value.map(parsePairedMobileDevice);
}

export function parsePairedMobileDevice(value: unknown): PairedMobileDevice {
  const device = objectValue(value);
  if (typeof device.deviceId !== 'string'
    || !/^[A-Za-z0-9_-]{22}$/.test(device.deviceId)
    || typeof device.expiresAtUnixMs !== 'number'
    || !Number.isFinite(device.expiresAtUnixMs)) {
    throw new Error('Um dispositivo pareado retornado pelo sistema não é válido.');
  }
  return { deviceId: device.deviceId, expiresAtUnixMs: device.expiresAtUnixMs };
}

function nullableString(value: unknown, maxLength: number): value is string | null {
  return value === null || (typeof value === 'string' && value.length <= maxLength);
}

export function parseMobileBridgeContext(value: unknown): MobileBridgeContextSnapshot {
  const context = objectValue(value);
  if (typeof context.contextRevision !== 'number'
    || !Number.isSafeInteger(context.contextRevision)
    || context.contextRevision < 1
    || (context.instance !== 'project' && context.instance !== 'personal')
    || !nullableString(context.projectId, 128)
    || !nullableString(context.worktreeId, 128)
    || !nullableString(context.sessionId, 128)
    || typeof context.projectLabel !== 'string'
    || context.projectLabel.length > 160
    || !nullableString(context.worktreeLabel, 160)
    || !nullableString(context.sessionTitle, 160)
    || !nullableString(context.modelProviderId, 160)
    || !nullableString(context.modelId, 160)
    || !nullableString(context.modelVariant, 160)
    || !nullableString(context.modelLabel, 160)
    || typeof context.canSubmit !== 'boolean'
    || !nullableString(context.blockedReason, 240)) {
    throw new Error('O destino ativo da conversa móvel retornado pelo sistema não é válido.');
  }
  if (context.instance === 'project' && context.canSubmit && (!context.projectId || !context.worktreeId)) {
    throw new Error('O destino ativo não contém o projeto e a worktree esperados.');
  }
  if (!context.sessionId && context.canSubmit) {
    throw new Error('O sistema marcou como enviável um destino sem sessão.');
  }
  return {
    contextRevision: context.contextRevision,
    instance: context.instance,
    projectId: context.projectId,
    worktreeId: context.worktreeId,
    sessionId: context.sessionId,
    projectLabel: context.projectLabel,
    worktreeLabel: context.worktreeLabel,
    sessionTitle: context.sessionTitle,
    modelProviderId: context.modelProviderId,
    modelId: context.modelId,
    modelVariant: context.modelVariant,
    modelLabel: context.modelLabel,
    canSubmit: context.canSubmit,
    blockedReason: context.blockedReason,
  };
}

export function parseMobileBridgeDesktopMessage(value: unknown): MobileBridgeDesktopMessage {
  const request = objectValue(value);
  if (typeof request.requestId !== 'string'
    || !UUID_PATTERN.test(request.requestId)
    || typeof request.contextRevision !== 'number'
    || !Number.isSafeInteger(request.contextRevision)
    || request.contextRevision < 1
    || typeof request.text !== 'string'
    || new TextEncoder().encode(request.text).byteLength > MAX_MOBILE_PROMPT_BYTES) {
    throw new Error('A solicitação móvel não passou na validação nativa.');
  }
  const target = parseMobileBridgeContext(request.target);
  if (target.contextRevision !== request.contextRevision || !target.canSubmit || !request.text.trim()) {
    throw new Error('A solicitação móvel não corresponde ao contexto ativo.');
  }
  return {
    requestId: request.requestId,
    contextRevision: request.contextRevision,
    text: request.text,
    target,
  };
}

export function parseMobileBridgeMessageEvent(value: unknown): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new Error('A notificação do gateway móvel contém um identificador inválido.');
  }
  return value;
}

export function mobileReceiptTarget(target: MobileBridgeContextSnapshot): MobileBridgeRequestTarget {
  if (!target.canSubmit || !target.sessionId || !target.modelProviderId || !target.modelId) {
    throw new Error('O destino do recibo não contém sessão e modelo válidos.');
  }
  if (target.instance === 'project' && (!target.projectId || !target.worktreeId)) {
    throw new Error('O destino do recibo não contém o projeto e a worktree esperados.');
  }
  return {
    instance: target.instance,
    projectId: target.projectId,
    worktreeId: target.worktreeId,
    sessionId: target.sessionId,
    modelProviderId: target.modelProviderId,
    modelId: target.modelId,
    modelVariant: target.modelVariant,
  };
}

export function parseMobileBridgeRequestReceipt(value: unknown): MobileBridgeRequestReceipt {
  const receipt = objectValue(value);
  const target = objectValue(receipt.target);
  const validId = (item: unknown, maximum: number): item is string => typeof item === 'string'
    && item.length > 0 && item.length <= maximum && !/[\u0000-\u001f\u007f]/.test(item);
  const nullableId = (item: unknown, maximum: number): item is string | null => item === null
    || (typeof item === 'string' && item.length <= maximum && !/[\u0000-\u001f\u007f]/.test(item));
  if (typeof receipt.requestId !== 'string' || !UUID_PATTERN.test(receipt.requestId)
    || !['queued', 'dispatched', 'completed', 'noResponse', 'failed', 'unconfirmed'].includes(String(receipt.status))
    || !(receipt.error === null || (typeof receipt.error === 'string' && receipt.error.length <= 240 && !/[\u0000-\u001f\u007f]/.test(receipt.error)))
    || !Number.isSafeInteger(receipt.contextRevision) || (receipt.contextRevision as number) < 1
    || (target.instance !== 'project' && target.instance !== 'personal')
    || !nullableId(target.projectId, 128) || !nullableId(target.worktreeId, 128)
    || !validId(target.sessionId, 128) || !validId(target.modelProviderId, 160)
    || !validId(target.modelId, 160)
    || !nullableId(target.modelVariant, 160)
    || !(receipt.openCodeRequestId === null || (typeof receipt.openCodeRequestId === 'string'
      && receipt.openCodeRequestId.length > 0 && receipt.openCodeRequestId.length <= 256
      && !/[\u0000-\u001f\u007f]/.test(receipt.openCodeRequestId)))
    || (target.instance === 'project' && (!target.projectId || !target.worktreeId))
    || (target.instance === 'personal' && (target.projectId !== null || target.worktreeId !== null))) {
    throw new Error('O recibo móvel retornado pelo Desktop não passou na validação.');
  }
  return {
    requestId: receipt.requestId,
    status: receipt.status as MobileBridgeRequestReceipt['status'],
    error: receipt.error as string | null,
    contextRevision: receipt.contextRevision as number,
    target: {
      instance: target.instance,
      projectId: target.projectId,
      worktreeId: target.worktreeId,
      sessionId: target.sessionId,
      modelProviderId: target.modelProviderId,
      modelId: target.modelId,
      modelVariant: target.modelVariant,
    },
    openCodeRequestId: receipt.openCodeRequestId as string | null,
  };
}

export function mobileModelSelectionFromTarget(
  target: Pick<MobileBridgeContextInput, 'modelProviderId' | 'modelId' | 'modelVariant'>,
): ModelSelection | null {
  if (!target.modelProviderId?.trim() || !target.modelId?.trim()) return null;
  return {
    providerID: target.modelProviderId,
    modelID: target.modelId,
    ...(target.modelVariant !== null ? { variant: target.modelVariant } : {}),
  };
}

export function mobileResponseMatchesModel(
  actual: { providerID?: unknown; modelID?: unknown; variant?: unknown } | null | undefined,
  requested: ModelSelection,
): boolean {
  if (actual?.providerID !== requested.providerID || actual.modelID !== requested.modelID) return false;
  return requested.variant === undefined || actual.variant === requested.variant;
}

export function mobileOpenCodeOutcome(input: {
  publicText: string;
  hasAttachments: boolean;
  model: { providerID?: unknown; modelID?: unknown; variant?: unknown } | null | undefined;
  openCodeRequestId: string | null;
}, requested: ModelSelection): MobileBridgeSendOutcome {
  if (!input.publicText.trim() && !input.hasAttachments) {
    return { status: 'noResponse', openCodeRequestId: input.openCodeRequestId };
  }
  if (!mobileResponseMatchesModel(input.model, requested)) {
    return { status: 'failed', errorCode: 'modelMismatch', openCodeRequestId: input.openCodeRequestId };
  }
  return { status: 'completed', openCodeRequestId: input.openCodeRequestId };
}

export function mobileOpenCodeOutcomeFromHistory(
  history: readonly unknown[],
  requestId: string,
  requested: ModelSelection,
): MobileBridgeSendOutcome | null {
  type HistoryAssistant = {
    publicText: string;
    hasAttachments: boolean;
    model: { providerID?: unknown; modelID?: unknown; variant?: unknown } | null;
  };
  let latestAssistant: HistoryAssistant | null = null;
  let latestPublicAssistant: HistoryAssistant | null = null;
  for (const entry of history) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue;
    const message = entry as Record<string, unknown>;
    const info = message.info;
    if (typeof info !== 'object' || info === null || Array.isArray(info)) continue;
    const metadata = info as Record<string, unknown>;
    if (metadata.role !== 'assistant' || metadata.parentID !== requestId) continue;
    const parts = Array.isArray(message.parts) ? message.parts : [];
    const publicText = parts.flatMap((part) => {
      if (typeof part !== 'object' || part === null || Array.isArray(part)) return [];
      const textPart = part as Record<string, unknown>;
      return textPart.type === 'text' && typeof textPart.text === 'string' ? [textPart.text] : [];
    }).join('\n');
    const hasAttachments = Array.isArray(message.attachments) && message.attachments.length > 0;
    const response = {
      publicText,
      hasAttachments,
      model: typeof metadata.model === 'object' && metadata.model !== null && !Array.isArray(metadata.model)
        ? metadata.model as { providerID?: unknown; modelID?: unknown; variant?: unknown }
        : null,
    };
    latestAssistant = response;
    if (publicText.trim() || hasAttachments) latestPublicAssistant = response;
  }
  const response = latestPublicAssistant ?? latestAssistant;
  return response
    ? mobileOpenCodeOutcome({ ...response, openCodeRequestId: requestId }, requested)
    : null;
}

export function mobileOutcomeAfterSendError(input: {
  noPublicResponse: boolean;
  historyOutcome: 'succeeded' | 'failed' | 'interrupted' | undefined;
  historyResponse: MobileBridgeSendOutcome | null;
  requestAccepted: boolean;
  backendSessionStillActive: boolean | null;
  errorCode: MobileRequestErrorCode;
  openCodeRequestId: string | null;
}): MobileBridgeSendOutcome {
  if (input.historyOutcome === 'succeeded') {
    return input.historyResponse ?? { status: 'unconfirmed', openCodeRequestId: input.openCodeRequestId };
  }
  if (input.noPublicResponse) {
    return { status: 'noResponse', openCodeRequestId: input.openCodeRequestId };
  }
  if (input.requestAccepted
    && (input.backendSessionStillActive !== false || input.historyOutcome === undefined)) {
    return { status: 'unconfirmed', openCodeRequestId: input.openCodeRequestId };
  }
  return {
    status: 'failed',
    errorCode: input.errorCode,
    openCodeRequestId: input.openCodeRequestId,
  };
}

export function mobileRequestErrorCode(reason: unknown): MobileRequestErrorCode {
  const detail = typeof reason === 'string' ? reason : reason instanceof Error ? reason.message : '';
  const normalized = detail.toLocaleLowerCase();
  if (/credit|cr[eé]dito|quota|cota|billing|payment required|insufficient funds|\b402\b/.test(normalized)) {
    return 'noCredits';
  }
  if (/unauthori[sz]ed|authentication|autentica[cç][aã]o|api key|api-key|\b401\b/.test(normalized)) {
    return 'providerAuth';
  }
  if (/model.*mismatch|modelo.*diferente|modelo.*mudou/.test(normalized)) return 'modelMismatch';
  if (/session.*active|session.*executing|sess[aã]o.*executando|sess[aã]o.*ativa/.test(normalized)) return 'sessionBusy';
  if (/operation.*active|operation.*running|opera[cç][aã]o.*ativa|opera[cç][aã]o.*andamento/.test(normalized)) return 'operationBusy';
  if (/context|contexto|sess[aã]o mudou|session changed|projeto mudou|worktree mudou/.test(normalized)) return 'contextChanged';
  if (/model.*not available|modelo.*n[aã]o.*dispon[ií]vel|sem modelo|provider.*not ready/.test(normalized)) {
    return 'modelUnavailable';
  }
  if (/sess[aã]o|session|projeto|worktree|provider/.test(normalized)) {
    return 'desktopBlocked';
  }
  return 'generationFailed';
}

function parseInvitation(value: unknown): MobilePairingInvitation {
  const result = objectValue(value);
  if (typeof result.pairingQrDataUrl !== 'string'
    || result.pairingQrDataUrl.length > 64 * 1024
    || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(result.pairingQrDataUrl)
    || typeof result.pairingExpiresAtUnixMs !== 'number'
    || !Number.isFinite(result.pairingExpiresAtUnixMs)) {
    throw new Error('O convite QR temporário retornado pelo sistema não é válido.');
  }
  return {
    pairingQrDataUrl: result.pairingQrDataUrl,
    pairingExpiresAtUnixMs: result.pairingExpiresAtUnixMs,
  };
}

export const mobileBridge = {
  status: async (): Promise<MobileBridgeStatus> => parseStatus(await invoke<unknown>('mobile_bridge_status')),
  start: async (): Promise<MobileBridgeStarted> => {
    const result = objectValue(await invoke<unknown>('mobile_bridge_start'));
    const pairingQrDataUrl = result.pairingQrDataUrl;
    const pairingExpiresAtUnixMs = result.pairingExpiresAtUnixMs;
    if (pairingQrDataUrl === null && pairingExpiresAtUnixMs === null) {
      return {
        running: true,
        endpoint: loopbackEndpoint(result.endpoint),
        pairingExpiresAtUnixMs: null,
        pairingQrDataUrl: null,
        pairedDevices: parsePairedDevices(result.pairedDevices),
      };
    }
    const invitation = parseInvitation(result);
    return {
      running: true,
      endpoint: loopbackEndpoint(result.endpoint),
      pairingExpiresAtUnixMs: invitation.pairingExpiresAtUnixMs,
      pairingQrDataUrl: invitation.pairingQrDataUrl,
      pairedDevices: parsePairedDevices(result.pairedDevices),
    };
  },
  refreshPairing: async (): Promise<MobilePairingInvitation> => parseInvitation(await invoke<unknown>('mobile_bridge_pairing_refresh')),
  cancelPairing: (): Promise<boolean> => invoke<boolean>('mobile_bridge_pairing_cancel'),
  stop: (): Promise<void> => invoke<void>('mobile_bridge_stop'),
  revokeDevice: (deviceId: string): Promise<boolean> => invoke<boolean>('mobile_bridge_device_revoke', { deviceId }),
  setContext: async (context: MobileBridgeContextInput): Promise<number> => {
    const result = await invoke<unknown>('mobile_bridge_context_set', { context });
    if (typeof result !== 'number' || !Number.isSafeInteger(result) || result < 1) {
      throw new Error('A Normandy retornou uma revisão de contexto móvel inválida.');
    }
    return result;
  },
  setCatalog: async (targets: MobileBridgeCatalogTargetInput[], models: MobileCatalogModelOptionInput[]): Promise<number> =>
    invoke<number>('mobile_bridge_catalog_set', { targets, models }),
  publishOrchestratorApproval: async (card: MobileOrchestratorApprovalCard): Promise<void> => {
    await invoke<void>('mobile_bridge_orchestrator_approval_publish', { card });
  },
  currentOrchestratorApproval: async (): Promise<MobileOrchestratorApprovalCard | null> => {
    const value = await invoke<unknown>('mobile_bridge_orchestrator_approval_current');
    return value === null ? null : parseOrchestratorApprovalCard(value);
  },
  takeOrchestratorApproval: async (approvalId: string, runId: string, stageId: string): Promise<MobileOrchestratorApprovalDecision | null> => {
    const value = await invoke<unknown>('mobile_bridge_orchestrator_approval_take', { approvalId, runId, stageId });
    if (value === null) return null;
    const decision = parseOrchestratorApprovalDecision(value);
    if (decision.approvalId !== approvalId || decision.runId !== runId || decision.stageId !== stageId) {
      throw new Error('A decisão móvel não corresponde à execução e etapa aguardadas.');
    }
    return decision;
  },
  cancelOrchestratorApproval: (approvalId: string, runId: string, stageId: string): Promise<boolean> =>
    invoke<boolean>('mobile_bridge_orchestrator_approval_cancel', { approvalId, runId, stageId }),
  claimPendingMessage: async (): Promise<MobileBridgeDesktopMessage | null> => {
    const result = await invoke<unknown>('mobile_bridge_message_claim');
    return result === null ? null : parseMobileBridgeDesktopMessage(result);
  },
  completeMessage: async (
    requestId: string,
    status: MobileRequestCompletion,
    errorCode: MobileRequestErrorCode | null = null,
    openCodeRequestId: string | null = null,
  ): Promise<boolean> => {
    if (!UUID_PATTERN.test(requestId)) {
      throw new Error('O identificador do envio móvel é inválido.');
    }
    return invoke<boolean>('mobile_bridge_message_complete', { requestId, status, errorCode, openCodeRequestId });
  },
  messageStatus: async (
    requestId: string,
    target: MobileBridgeRequestTarget,
  ): Promise<MobileBridgeRequestReceipt | null> => {
    if (!UUID_PATTERN.test(requestId)) {
      throw new Error('O identificador do envio móvel é inválido.');
    }
    const result = await invoke<unknown>('mobile_bridge_message_status', { requestId, target });
    if (result === null) return null;
    const receipt = parseMobileBridgeRequestReceipt(result);
    if (receipt.requestId !== requestId
      || receipt.target.instance !== target.instance
      || receipt.target.projectId !== target.projectId
      || receipt.target.worktreeId !== target.worktreeId
      || receipt.target.sessionId !== target.sessionId
      || receipt.target.modelProviderId !== target.modelProviderId
      || receipt.target.modelId !== target.modelId
      || receipt.target.modelVariant !== target.modelVariant) {
      throw new Error('O recibo retornado pertence a outro envio ou contexto.');
    }
    return receipt;
  },
};

export function parseOrchestratorApprovalCard(value: unknown): MobileOrchestratorApprovalCard {
  const card = objectValue(value);
  if (typeof card.approvalId !== 'string' || !UUID_PATTERN.test(card.approvalId)
    || typeof card.runId !== 'string' || !UUID_PATTERN.test(card.runId)
    || typeof card.stageId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(card.stageId)
    || typeof card.stageTitle !== 'string' || !card.stageTitle.trim() || card.stageTitle.length > 160
    || !['stageReview', 'callLimit'].includes(String(card.kind))
    || typeof card.summary !== 'string' || !card.summary.trim() || new TextEncoder().encode(card.summary).byteLength > 8 * 1024
    || !Number.isSafeInteger(card.callsUsed) || (card.callsUsed as number) < 0 || (card.callsUsed as number) > 100
    || !Number.isSafeInteger(card.elapsedMs) || (card.elapsedMs as number) < 0) {
    throw new Error('O cartão de aprovação do Orchestrator não passou na validação.');
  }
  return card as unknown as MobileOrchestratorApprovalCard;
}

function parseOrchestratorApprovalDecision(value: unknown): MobileOrchestratorApprovalDecision {
  const decision = objectValue(value);
  if (typeof decision.approvalId !== 'string' || !UUID_PATTERN.test(decision.approvalId)
    || typeof decision.runId !== 'string' || !UUID_PATTERN.test(decision.runId)
    || typeof decision.stageId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(decision.stageId)
    || !['approve', 'revise', 'pause', 'continue'].includes(String(decision.action))
    || !(decision.instruction === null || (typeof decision.instruction === 'string' && decision.instruction.length <= 2_000))) {
    throw new Error('A decisão de aprovação do Orchestrator não passou na validação.');
  }
  return decision as unknown as MobileOrchestratorApprovalDecision;
}

export function mobileBridgeErrorMessage(reason: unknown): string {
  if (typeof reason === 'string' && reason.trim()) return reason;
  if (reason instanceof Error && reason.message.trim()) return reason.message;
  return 'Não foi possível controlar o gateway móvel. Tente novamente.';
}
