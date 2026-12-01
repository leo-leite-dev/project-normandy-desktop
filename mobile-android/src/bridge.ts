export interface MobileCatalogTarget {
  projectId: string;
  worktreeId: string;
  sessionId: string | null;
  projectLabel: string;
  worktreeLabel: string | null;
  sessionTitle: string | null;
  modelProviderId: string | null;
  modelId: string | null;
  modelVariant: string | null;
  modelLabel: string | null;
}

export interface MobileModelOption {
  projectId: string;
  worktreeId: string;
  providerId: string;
  providerLabel: string;
  modelId: string;
  modelLabel: string;
  variants: string[];
}

export interface MobileModelSelection {
  providerId: string;
  modelId: string;
  variant: string | null;
}

export interface MobileDefaultModelResolution {
  selection: MobileModelSelection | null;
  warning: 'unavailable' | 'ambiguous' | null;
}

export interface MobileCatalog {
  targets: MobileCatalogTarget[];
  models: MobileModelOption[];
}

export interface MobileChatMessage {
  id: string;
  sessionId: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: number | null;
  deliveryStatus: 'executing' | 'completed' | 'failed' | 'unknown' | null;
  deliveryError: string | null;
}

export interface MobileChatHistory {
  sessionId: string;
  messages: MobileChatMessage[];
  hasMore: boolean;
  sessionActive: boolean | null;
}

export interface MobileMessageReceipt {
  requestId: string;
  status: 'queued' | 'dispatched' | 'completed' | 'noResponse' | 'failed' | 'unconfirmed';
  error: string | null;
  contextRevision: number;
  sessionId: string;
  openCodeRequestId: string | null;
  target: PersistedMobileRequest['target'];
}

export interface PersistedMobileRequest {
  requestId: string;
  contextRevision: number;
  target: Pick<MobileContext, 'instance' | 'projectId' | 'worktreeId' | 'sessionId' | 'modelProviderId' | 'modelId' | 'modelVariant'>;
}

export interface MobileContext {
  contextRevision: number;
  instance: 'project' | 'personal';
  projectId: string | null;
  worktreeId: string | null;
  sessionId: string | null;
  projectLabel: string;
  worktreeLabel: string | null;
  sessionTitle: string | null;
  modelProviderId: string | null;
  modelId: string | null;
  modelVariant: string | null;
  modelLabel: string | null;
  canSubmit: boolean;
  blockedReason: string | null;
}

export interface NativeBridge {
  pair(input: { invitationUrl: string }): Promise<unknown>;
  health(): Promise<unknown>;
  catalog(): Promise<unknown>;
  context(): Promise<unknown>;
  history(): Promise<unknown>;
  select(input: Pick<MobileCatalogTarget, 'projectId' | 'worktreeId' | 'sessionId'> & { model: MobileModelSelection | null }): Promise<unknown>;
  createSession(input: { projectId: string; worktreeId: string; title: string; model: MobileModelSelection }): Promise<unknown>;
  deleteSession(input: { projectId: string; worktreeId: string; sessionId: string }): Promise<unknown>;
  submitMessage(input: { requestId: string; contextRevision: number; text: string }): Promise<unknown>;
  messageStatus(input: { requestId: string }): Promise<unknown>;
  savePendingRequest(input: PersistedMobileRequest): Promise<unknown>;
  pendingRequests(): Promise<unknown>;
  clearPendingRequest(input: { requestId: string }): Promise<unknown>;
  disconnect(): Promise<unknown>;
}

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const DEVICE_ID = /^[A-Za-z0-9_-]{22}$/;
const BOOTSTRAP = /^[A-Za-z0-9_-]{43}$/;

export function pairingFailureMessage(reason: unknown, invitationHost?: string): string {
  const code = typeof reason === 'object' && reason !== null && 'code' in reason
    ? String(reason.code)
    : '';
  if (code === 'PAIR_HTTP_401') return 'O convite expirou, já foi usado ou é inválido. Gere um QR novo no Desktop.';
  if (code === 'PAIR_HTTP_403') return 'A origem HTTPS do convite não corresponde ao Tailscale Serve da Normandy.';
  if (code === 'PAIR_HTTP_400') return 'O Mobile Bridge rejeitou o formato do convite. Gere um QR novo no Desktop.';
  if (code === 'PAIR_HTTP_409') return 'O limite de celulares pareados foi atingido. Revogue um dispositivo antigo no Desktop e gere outro QR.';
  if (code === 'PAIR_HTTP_429') return 'Muitas tentativas de pareamento. Aguarde e gere outro QR.';
  if (code === 'PAIR_HTTP_404' || code === 'PAIR_HTTP_405') return 'O endpoint de pareamento não existe nesta versão do Mobile Bridge. Atualize a Normandy Desktop.';
  if (code === 'PAIR_HTTP_413' || code === 'PAIR_HTTP_415') return 'O Mobile Bridge rejeitou o formato ou tamanho do convite.';
  if (code === 'PAIR_HTTP_5XX') return 'O Mobile Bridge falhou ao processar o pareamento. Confira o Desktop antes de tentar novamente.';
  const responseStatus = /^PAIR_HTTP_([1-5]\d\d)$/.exec(code)?.[1];
  if (responseStatus) return `O endpoint de pareamento respondeu HTTP ${responseStatus}. Confira a versão e o estado do Mobile Bridge.`;
  if (code === 'PAIR_RESPONSE_INVALID') return 'O Desktop aceitou o convite, mas a resposta segura de pareamento não passou na validação. Confira os dispositivos no Desktop.';
  if (code === 'PAIR_SESSION_STORE') return 'O Desktop pareou o dispositivo, mas o Android não conseguiu guardar a sessão segura. Revogue-o no Desktop antes de tentar novamente.';
  if (code === 'PAIR_TLS') return 'O certificado HTTPS do host Tailscale não pôde ser validado. O convite não foi enviado.';
  if (code === 'PAIR_HOST') return invitationHost
    ? `O DNS Android não resolveu ${invitationHost}, host extraído do convite QR. Confira a rota DNS/VPN Tailscale.`
    : 'O DNS Android não resolveu o host Tailscale do convite. Confira a rota DNS/VPN Tailscale.';
  if (code === 'PAIR_TIMEOUT') return 'O Mobile Bridge excedeu o tempo de resposta. Confira o Tailscale e gere um QR novo.';
  if (code === 'PAIR_CONNECT') return 'Não foi possível conectar ao Mobile Bridge HTTPS. Confira se o Tailscale Serve está ativo.';
  if (code === 'PAIR_INVITE_INVALID') return 'O convite escaneado não é válido. Use o link /pair HTTPS completo da Normandy Desktop.';
  return 'Não foi possível concluir o pareamento HTTPS. Confira o convite e a conexão Tailscale.';
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Resposta inválida do Mobile Bridge.');
  }
  return value as Record<string, unknown>;
}

function label(value: unknown): value is string;
function label(value: unknown, allowNull: true): value is string | null;
function label(value: unknown, allowNull = false): value is string | null {
  return (allowNull && value === null)
    || (typeof value === 'string' && value.trim().length > 0 && value.length <= 160 && !/[\u0000-\u001f\u007f]/.test(value));
}

export function parseInvitationUrl(value: string): { origin: string; bootstrap: string } {
  if (value.length > 2_048) throw new Error('O link do convite excede o limite aceito.');
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error('Cole o endereço HTTPS completo do convite QR.');
  }
  if (url.protocol !== 'https:' || !url.hostname.toLowerCase().endsWith('.ts.net')
    || url.username || url.password || url.pathname !== '/pair' || url.search) {
    throw new Error('O convite precisa apontar para /pair em um domínio Tailscale HTTPS e sem credenciais ou parâmetros.');
  }
  const fragment = new URLSearchParams(url.hash.slice(1));
  const bootstrap = fragment.get('bootstrap') ?? '';
  if (fragment.getAll('bootstrap').length !== 1 || !BOOTSTRAP.test(bootstrap)
    || [...fragment.keys()].some((key) => key !== 'bootstrap')) {
    throw new Error('O convite não contém um código temporário válido. Gere um novo QR no Desktop.');
  }
  return { origin: url.origin, bootstrap };
}

export function parseHealth(value: unknown): { authState: 'unpaired' | 'expired' | 'authenticated'; authenticated: boolean; healthy: boolean } {
  const health = record(value);
  if (!['unpaired', 'expired', 'authenticated'].includes(String(health.authState))
    || typeof health.authenticated !== 'boolean' || typeof health.healthy !== 'boolean' || health.apiVersion !== 1
    || (health.authState === 'authenticated') !== health.authenticated) {
    throw new Error('O estado de conexão não passou na validação.');
  }
  return { authState: health.authState as 'unpaired' | 'expired' | 'authenticated', authenticated: health.authenticated, healthy: health.healthy };
}

export function parseCatalog(value: unknown): MobileCatalogTarget[] {
  const response = record(value);
  if (!Array.isArray(response.targets) || response.targets.length > 2_000) {
    throw new Error('O catálogo de conversas retornado pelo Desktop não é válido.');
  }
  const seen = new Set<string>();
  return response.targets.map((entry): MobileCatalogTarget => {
    const target = record(entry);
    if (typeof target.projectId !== 'string' || !ID.test(target.projectId)
      || typeof target.worktreeId !== 'string' || !ID.test(target.worktreeId)
      || !label(target.projectLabel) || !label(target.worktreeLabel, true)) {
      throw new Error('Uma conversa do catálogo não passou na validação; nenhuma seleção foi alterada.');
    }
    let sessionId: string | null;
    let sessionTitle: string | null;
    const nullableModelId = (value: unknown): string | null | undefined =>
      value === undefined || value === null ? null : label(value) ? value : undefined;
    const modelProviderId = nullableModelId(target.modelProviderId);
    const modelId = nullableModelId(target.modelId);
    const modelVariant = nullableModelId(target.modelVariant);
    if (modelProviderId === undefined || modelId === undefined || modelVariant === undefined
      || (modelProviderId === null) !== (modelId === null)
      || (modelVariant !== null && modelId === null)) {
      throw new Error('O modelo associado à conversa não passou na validação do catálogo.');
    }
    let modelLabel: string | null;
    if (target.sessionId === null) {
      if (target.sessionTitle !== null || target.modelLabel !== null || modelProviderId !== null || modelId !== null || modelVariant !== null) {
        throw new Error('Uma worktree sem conversa não passou na validação do catálogo.');
      }
      sessionId = null;
      sessionTitle = null;
      modelLabel = null;
    } else {
      if (typeof target.sessionId !== 'string' || !ID.test(target.sessionId)
        || !label(target.sessionTitle) || !label(target.modelLabel, true)) {
        throw new Error('Uma conversa do catálogo não passou na validação; nenhuma seleção foi alterada.');
      }
      sessionId = target.sessionId;
      sessionTitle = target.sessionTitle;
      modelLabel = target.modelLabel;
    }
    const key = JSON.stringify([target.projectId, target.worktreeId, target.sessionId]);
    if (seen.has(key)) throw new Error('O catálogo contém destinos repetidos; nenhuma seleção foi alterada.');
    seen.add(key);
    return {
      projectId: target.projectId,
      worktreeId: target.worktreeId,
      sessionId,
      projectLabel: target.projectLabel,
      worktreeLabel: target.worktreeLabel,
      sessionTitle,
      modelProviderId,
      modelId,
      modelVariant,
      modelLabel,
    };
  });
}

export function parseMobileModelOptions(value: unknown): MobileModelOption[] {
  if (!Array.isArray(value) || value.length > 5_000) throw new Error('O catálogo de modelos móveis é inválido.');
  const seen = new Set<string>();
  return value.map((entry): MobileModelOption => {
    const model = record(entry);
    if (typeof model.projectId !== 'string' || !ID.test(model.projectId)
      || typeof model.worktreeId !== 'string' || !ID.test(model.worktreeId)
      || !label(model.providerId) || !label(model.providerLabel) || !label(model.modelId)
      || !label(model.modelLabel) || !Array.isArray(model.variants) || model.variants.length > 100
      || !model.variants.every((variant) => label(variant))) {
      throw new Error('Um modelo móvel não passou na validação do catálogo.');
    }
    const key = JSON.stringify([model.projectId, model.worktreeId, model.providerId, model.modelId]);
    if (seen.has(key) || new Set(model.variants).size !== model.variants.length) {
      throw new Error('O catálogo móvel contém modelos ou variantes duplicados.');
    }
    seen.add(key);
    return {
      projectId: model.projectId, worktreeId: model.worktreeId,
      providerId: model.providerId, providerLabel: model.providerLabel,
      modelId: model.modelId, modelLabel: model.modelLabel,
      variants: model.variants as string[],
    };
  });
}

export function parseMobileCatalog(value: unknown): MobileCatalog {
  const response = record(value);
  return {
    targets: parseCatalog(response),
    models: parseMobileModelOptions(response.models ?? []),
  };
}

export function parseContext(value: unknown): MobileContext {
  const context = record(value);
  const nullableId = (item: unknown): item is string | null => item === null || (typeof item === 'string' && ID.test(item));
  if (!Number.isSafeInteger(context.contextRevision) || (context.contextRevision as number) < 1
    || !['project', 'personal'].includes(String(context.instance))
    || !nullableId(context.projectId) || !nullableId(context.worktreeId) || !nullableId(context.sessionId)
    || !label(context.modelProviderId, true) || !label(context.modelId, true) || !label(context.modelVariant, true)
    || !label(context.projectLabel) || !label(context.worktreeLabel, true) || !label(context.sessionTitle, true)
    || !label(context.modelLabel, true) || typeof context.canSubmit !== 'boolean'
    || !label(context.blockedReason, true)) {
    throw new Error('O contexto ativo não passou na validação.');
  }
  if ((context.instance === 'project' && context.canSubmit && (!context.projectId || !context.worktreeId || !context.sessionId))
    || (context.instance === 'personal' && (context.projectId !== null || context.worktreeId !== null))) {
    throw new Error('A identidade do contexto ativo está inconsistente.');
  }
  return context as unknown as MobileContext;
}

export function parseChatHistory(value: unknown, expectedSessionId: string): MobileChatHistory {
  const history = record(value);
  if (history.sessionId !== expectedSessionId || !Array.isArray(history.messages)
    || history.messages.length > 80 || typeof history.hasMore !== 'boolean'
    || !(history.sessionActive === undefined || history.sessionActive === null || typeof history.sessionActive === 'boolean')) {
    throw new Error('O histórico retornado não corresponde à conversa selecionada.');
  }
  const seen = new Set<string>();
  const messages = history.messages.map((entry): MobileChatMessage => {
    const message = record(entry);
    if (typeof message.id !== 'string' || !ID.test(message.id) || seen.has(message.id)
      || message.sessionId !== expectedSessionId || !['user', 'assistant'].includes(String(message.role))
      || typeof message.text !== 'string' || message.text.length > 8_000
      || !(message.deliveryStatus === undefined || message.deliveryStatus === null
        || ['executing', 'completed', 'failed', 'unknown'].includes(String(message.deliveryStatus)))
      || !(message.deliveryError === undefined || message.deliveryError === null
        || (typeof message.deliveryError === 'string' && message.deliveryError.length <= 2_000))
      || !(message.createdAt === null || (Number.isSafeInteger(message.createdAt) && (message.createdAt as number) >= 0))) {
      throw new Error('Uma mensagem do histórico não passou na validação; nenhuma seleção foi alterada.');
    }
    seen.add(message.id);
    return {
      id: message.id,
      sessionId: message.sessionId,
      role: message.role as 'user' | 'assistant',
      text: message.text,
      createdAt: message.createdAt as number | null,
      deliveryStatus: (message.deliveryStatus ?? null) as MobileChatMessage['deliveryStatus'],
      deliveryError: (message.deliveryError ?? null) as string | null,
    };
  });
  return {
    sessionId: expectedSessionId,
    messages,
    hasMore: history.hasMore,
    sessionActive: typeof history.sessionActive === 'boolean' ? history.sessionActive : null,
  };
}

export function reconcileChatDelivery(messages: MobileChatMessage[], sessionActive: boolean | null): MobileChatMessage[] {
  let lastAssistant = -1;
  messages.forEach((message, index) => {
    if (message.role === 'assistant') lastAssistant = index;
  });
  return messages.map((message, index) => {
    if (message.role !== 'user' || index <= lastAssistant || message.deliveryStatus !== null) return message;
    return { ...message, deliveryStatus: sessionActive === true ? 'executing' : 'unknown', deliveryError: null };
  });
}

function parsePersistedMobileRequests(value: unknown): PersistedMobileRequest[] {
  const result = record(value);
  if (!Array.isArray(result.requests) || result.requests.length > 16) {
    throw new Error('Os recibos locais do Mobile Bridge não passaram na validação.');
  }
  const seen = new Set<string>();
  return result.requests.map((entry): PersistedMobileRequest => {
    const persisted = record(entry);
    const target = record(persisted.target);
    const requestId = persisted.requestId;
    const contextRevision = persisted.contextRevision;
    const projectId = target.projectId;
    const worktreeId = target.worktreeId;
    const sessionId = target.sessionId;
    const modelProviderId = target.modelProviderId;
    const modelId = target.modelId;
    const modelVariant = target.modelVariant;
    if (typeof requestId !== 'string' || !REQUEST_ID.test(requestId) || seen.has(requestId.toLowerCase())
      || !Number.isSafeInteger(contextRevision) || (contextRevision as number) < 1
      || target.instance !== 'project' || typeof projectId !== 'string' || !ID.test(projectId)
      || typeof worktreeId !== 'string' || !ID.test(worktreeId)
      || typeof sessionId !== 'string' || !ID.test(sessionId)
      || !label(modelProviderId) || !label(modelId)
      || !(modelVariant === null || label(modelVariant))) {
      throw new Error('Um recibo local do Mobile Bridge não passou na validação.');
    }
    seen.add(requestId.toLowerCase());
    return {
      requestId,
      contextRevision: contextRevision as number,
      target: {
        instance: 'project', projectId, worktreeId, sessionId,
        modelProviderId, modelId, modelVariant: modelVariant as string | null,
      },
    };
  });
}

const REQUEST_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

function parseMessageReceipt(value: unknown, expected?: MobileContext): MobileMessageReceipt {
  const receipt = record(value);
  const target = record(receipt.target);
  const projectId = target.projectId;
  const worktreeId = target.worktreeId;
  const modelProviderId = target.modelProviderId;
  const modelId = target.modelId;
  const modelVariant = target.modelVariant;
  if (typeof receipt.requestId !== 'string' || !REQUEST_ID.test(receipt.requestId)
    || !['queued', 'dispatched', 'completed', 'noResponse', 'failed', 'unconfirmed'].includes(String(receipt.status))
    || !(receipt.error === null || (typeof receipt.error === 'string' && receipt.error.length <= 2_000))
    || !Number.isSafeInteger(receipt.contextRevision) || (receipt.contextRevision as number) < 1
    || target.instance !== 'project' || typeof projectId !== 'string' || !ID.test(projectId)
    || typeof worktreeId !== 'string' || !ID.test(worktreeId)
    || typeof target.sessionId !== 'string' || !ID.test(target.sessionId)
    || !label(modelProviderId) || !label(modelId)
    || !(modelVariant === null || label(modelVariant))
    || !(receipt.openCodeRequestId === null || (typeof receipt.openCodeRequestId === 'string' && ID.test(receipt.openCodeRequestId)))) {
    throw new Error('O recibo do envio móvel não passou na validação.');
  }
  if (expected && (receipt.contextRevision !== expected.contextRevision
    || target.projectId !== expected.projectId || target.worktreeId !== expected.worktreeId
    || target.sessionId !== expected.sessionId || target.modelProviderId !== expected.modelProviderId
    || target.modelId !== expected.modelId || target.modelVariant !== expected.modelVariant)) {
    throw new Error('O recibo retornado pertence a outro projeto, worktree, sessão, modelo ou contexto.');
  }
  return {
    requestId: receipt.requestId,
    status: receipt.status as MobileMessageReceipt['status'],
    error: receipt.error as string | null,
    contextRevision: receipt.contextRevision as number,
    sessionId: target.sessionId,
    openCodeRequestId: receipt.openCodeRequestId as string | null,
    target: {
      instance: 'project', projectId, worktreeId, sessionId: target.sessionId,
      modelProviderId, modelId, modelVariant: modelVariant as string | null,
    },
  };
}

export function groupCatalogTargets(targets: readonly MobileCatalogTarget[]): Array<{ projectId: string; label: string; targets: MobileCatalogTarget[] }> {
  const projects = new Map<string, { projectId: string; label: string; targets: MobileCatalogTarget[] }>();
  for (const target of targets) {
    let project = projects.get(target.projectId);
    if (!project) {
      project = { projectId: target.projectId, label: target.projectLabel, targets: [] };
      projects.set(target.projectId, project);
    }
    project.targets.push(target);
  }
  return [...projects.values()];
}

export function resolveGpt6LunaDefaultModel(
  options: readonly MobileModelOption[],
  projectId: string,
  worktreeId: string,
): MobileDefaultModelResolution {
  const matches = options.filter((option) => option.projectId === projectId && option.worktreeId === worktreeId
    && option.modelLabel.trim().toLocaleLowerCase('en-US') === 'gpt-6 luna'
    && option.variants.includes('medium'));
  if (matches.length === 1) {
    const [model] = matches;
    return {
      selection: { providerId: model.providerId, modelId: model.modelId, variant: 'medium' },
      warning: null,
    };
  }
  return { selection: null, warning: matches.length > 1 ? 'ambiguous' : 'unavailable' };
}

export function modelSelectionForExistingConversation(
  target: Pick<MobileCatalogTarget, 'modelProviderId' | 'modelId' | 'modelVariant'>,
  pickerSelectionIsManual: boolean,
  pickerModel: MobileModelSelection | null,
  hasSavedManualChoice: boolean,
  savedManualChoice: MobileModelSelection | null,
): MobileModelSelection | null {
  if (pickerSelectionIsManual) return pickerModel;
  if (hasSavedManualChoice) return savedManualChoice;
  return target.modelProviderId && target.modelId
    ? { providerId: target.modelProviderId, modelId: target.modelId, variant: target.modelVariant }
    : null;
}

export interface MobileCatalogWorktreeGroup {
  worktreeId: string;
  label: string;
  selectionTarget: MobileCatalogTarget | null;
  conversations: MobileCatalogTarget[];
}

export interface MobileCatalogProjectGroup {
  projectId: string;
  label: string;
  worktrees: MobileCatalogWorktreeGroup[];
}

export function groupCatalogWorktrees(targets: readonly MobileCatalogTarget[]): MobileCatalogProjectGroup[] {
  return groupCatalogTargets(targets).map((project) => {
    const worktrees = new Map<string, MobileCatalogTarget[]>();
    for (const target of project.targets) {
      const entries = worktrees.get(target.worktreeId) ?? [];
      entries.push(target);
      worktrees.set(target.worktreeId, entries);
    }
    return {
      projectId: project.projectId,
      label: project.label,
      worktrees: [...worktrees].map(([worktreeId, entries]) => ({
        worktreeId,
        label: entries.find((entry) => entry.worktreeLabel)?.worktreeLabel ?? 'Worktree sem rótulo',
        selectionTarget: entries.find((entry) => entry.sessionId === null) ?? null,
        conversations: entries.filter((entry) => entry.sessionId !== null),
      })),
    };
  });
}

export function createBridgeClient(native: NativeBridge) {
  return {
    async pair(invitationUrl: string) {
      const parsedInvitation = parseInvitationUrl(invitationUrl);
      const invitationHost = new URL(parsedInvitation.origin).hostname;
      let nativeResult: unknown;
      try {
        nativeResult = await native.pair({ invitationUrl: invitationUrl.trim() });
      } catch (reason) {
        throw new Error(pairingFailureMessage(reason, invitationHost));
      }
      const value = record(nativeResult);
      if (value.paired !== true || typeof value.deviceId !== 'string' || !DEVICE_ID.test(value.deviceId)
        || !Number.isSafeInteger(value.expiresAtUnixMs) || (value.expiresAtUnixMs as number) <= Date.now()) {
        throw new Error('A Normandy não confirmou o pareamento deste dispositivo.');
      }
      return value as { paired: true; deviceId: string; expiresAtUnixMs: number };
    },
    async health() {
      return parseHealth(await native.health());
    },
    async catalog() {
      return parseMobileCatalog(await native.catalog());
    },
    async context() {
      const value = record(await native.context());
      return value.available === false ? null : parseContext(value);
    },
    async history(sessionId: string) {
      if (!ID.test(sessionId)) throw new Error('A sessão selecionada é inválida.');
      return parseChatHistory(await native.history(), sessionId);
    },
    async select(target: MobileCatalogTarget, model: MobileModelSelection | null = null) {
      if (!ID.test(target.projectId) || !ID.test(target.worktreeId)
        || (target.sessionId !== null && !ID.test(target.sessionId))
        || (model && (!label(model.providerId) || !label(model.modelId)
          || (model.variant !== null && !label(model.variant))))) {
        throw new Error('Projeto, worktree e sessão (se houver) precisam identificar um destino válido.');
      }
      const selected = parseContext(await native.select({
        projectId: target.projectId,
        worktreeId: target.worktreeId,
        sessionId: target.sessionId,
        model,
      }));
      if (selected.instance !== 'project' || selected.projectId !== target.projectId
        || selected.worktreeId !== target.worktreeId || selected.sessionId !== target.sessionId) {
        throw new Error('O Bridge retornou outro destino; a conversa não foi selecionada.');
      }
      return selected;
    },
    async createSession(projectId: string, worktreeId: string, title: string, model: MobileModelSelection) {
      const normalizedTitle = title.trim();
      if (!ID.test(projectId) || !ID.test(worktreeId) || !normalizedTitle || new TextEncoder().encode(normalizedTitle).length > 160
        || /[\u0000-\u001f\u007f]/.test(normalizedTitle)
        || !label(model.providerId) || !label(model.modelId)
        || (model.variant !== null && !label(model.variant))) {
        throw new Error('O título, destino ou modelo da nova conversa não passou na validação.');
      }
      const selected = parseContext(await native.createSession({ projectId, worktreeId, title: normalizedTitle, model }));
      if (selected.instance !== 'project' || selected.projectId !== projectId
        || selected.worktreeId !== worktreeId || !selected.sessionId
        || selected.modelProviderId !== model.providerId || selected.modelId !== model.modelId
        || selected.modelVariant !== model.variant) {
        throw new Error('O Desktop criou outra conversa ou não confirmou o modelo selecionado.');
      }
      return selected;
    },
    async deleteSession(target: MobileCatalogTarget) {
      if (!ID.test(target.projectId) || !ID.test(target.worktreeId)
        || !target.sessionId || !ID.test(target.sessionId)) {
        throw new Error('A exclusão exige a identidade exata de projeto, worktree e sessão.');
      }
      const result = record(await native.deleteSession({
        projectId: target.projectId,
        worktreeId: target.worktreeId,
        sessionId: target.sessionId,
      }));
      if (result.deleted !== true || result.projectId !== target.projectId
        || result.worktreeId !== target.worktreeId || result.sessionId !== target.sessionId) {
        throw new Error('O Desktop não confirmou a exclusão da sessão solicitada.');
      }
    },
    async submitMessage(requestId: string, text: string, context: MobileContext) {
      if (!context.canSubmit || context.instance !== 'project' || !context.projectId || !context.worktreeId
        || !context.sessionId || !context.modelProviderId || !context.modelId || !REQUEST_ID.test(requestId)) {
        throw new Error(context.blockedReason ?? 'Selecione uma conversa e um modelo disponível antes de enviar.');
      }
      if (!text.trim() || new TextEncoder().encode(text).length > 12 * 1024 || text.includes('\0')) {
        throw new Error('A mensagem precisa ter texto e respeitar o limite de 12 KiB.');
      }
      await this.savePendingRequest(requestId, context);
      const receipt = parseMessageReceipt(await native.submitMessage({
        requestId,
        contextRevision: context.contextRevision,
        text,
      }), context);
      if (receipt.requestId !== requestId || receipt.contextRevision !== context.contextRevision
        || receipt.sessionId !== context.sessionId) {
        throw new Error('O Desktop associou o envio a outro RequestId, revisão ou sessão.');
      }
      return receipt;
    },
    async messageStatus(requestId: string, expected: MobileContext | PersistedMobileRequest) {
      const expectedRevision = expected.contextRevision;
      const expectedTarget = 'target' in expected ? expected.target : expected;
      if (!REQUEST_ID.test(requestId) || !expectedTarget.sessionId || !ID.test(expectedTarget.sessionId)) {
        throw new Error('O recibo solicitado não corresponde a uma requisição válida.');
      }
      const receipt = parseMessageReceipt(await native.messageStatus({ requestId }));
      if (receipt.requestId !== requestId || receipt.contextRevision !== expectedRevision
        || receipt.target.instance !== expectedTarget.instance
        || receipt.target.projectId !== expectedTarget.projectId
        || receipt.target.worktreeId !== expectedTarget.worktreeId
        || receipt.target.sessionId !== expectedTarget.sessionId
        || receipt.target.modelProviderId !== expectedTarget.modelProviderId
        || receipt.target.modelId !== expectedTarget.modelId
        || receipt.target.modelVariant !== expectedTarget.modelVariant) {
        throw new Error('O recibo retornado pertence a outra requisição ou conversa.');
      }
      return receipt;
    },
    async savePendingRequest(requestId: string, context: MobileContext) {
      if (!REQUEST_ID.test(requestId) || !context.canSubmit || context.instance !== 'project'
        || !context.projectId || !context.worktreeId || !context.sessionId
        || !context.modelProviderId || !context.modelId) {
        throw new Error('Não é possível persistir um envio sem sua identidade completa de projeto, conversa e modelo.');
      }
      const pending: PersistedMobileRequest = {
        requestId,
        contextRevision: context.contextRevision,
        target: {
          instance: 'project', projectId: context.projectId, worktreeId: context.worktreeId,
          sessionId: context.sessionId, modelProviderId: context.modelProviderId,
          modelId: context.modelId, modelVariant: context.modelVariant,
        },
      };
      const result = record(await native.savePendingRequest(pending));
      if (result.saved !== true) throw new Error('O Android não confirmou a persistência segura da identidade do envio.');
    },
    async pendingRequests() {
      return parsePersistedMobileRequests(await native.pendingRequests());
    },
    async clearPendingRequest(requestId: string) {
      if (!REQUEST_ID.test(requestId)) throw new Error('O identificador do recibo local é inválido.');
      const result = record(await native.clearPendingRequest({ requestId }));
      if (result.cleared !== true) throw new Error('O Android não confirmou a remoção do recibo terminal.');
    },
    disconnect: () => native.disconnect(),
  };
}
