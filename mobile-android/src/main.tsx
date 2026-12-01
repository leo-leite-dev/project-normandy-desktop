import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { Capacitor } from '@capacitor/core';
import { createBridgeClient, groupCatalogWorktrees, modelSelectionForExistingConversation, reconcileChatDelivery, resolveGpt6LunaDefaultModel, type MobileCatalogTarget, type MobileChatMessage, type MobileContext, type MobileModelOption, type MobileModelSelection, type PersistedMobileRequest } from './bridge';
import { healthRetryAfterMs, healthRetryDelayMs, MIN_HEALTH_REQUEST_INTERVAL_MS } from './health-retry';
import { qrScanFailureMessage, validateScannedInvitation } from './qr-pairing';
import { nativeBridge } from './native-bridge';
import { ChatScreen, ConversationListScreen, ProjectsScreen } from './screens';
import './style.css';

type ConnectionState = 'checking' | 'unpaired' | 'pair-failed' | 'connected' | 'disconnected' | 'expired';
type ModelSelectionSource = 'automatic' | 'manual' | 'conversation';
type ManualConversationModels = Record<string, MobileModelSelection | null>;
interface ManualModelStore {
  choices: ManualConversationModels;
  healthy: boolean;
}
const MANUAL_CONVERSATION_MODELS_KEY = 'normandy.mobile.manual-models.v1';
const MOBILE_MODEL_VALUE = /^[A-Za-z0-9_.:/+-]{1,160}$/;

function readManualConversationModels(): ManualModelStore {
  if (typeof window === 'undefined') return { choices: {}, healthy: true };
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(MANUAL_CONVERSATION_MODELS_KEY) ?? '{}');
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return { choices: {}, healthy: false };
    if (Object.keys(value).length > 2_000) return { choices: {}, healthy: false };
    const choices: ManualConversationModels = {};
    for (const [key, selection] of Object.entries(value)) {
      let identity: unknown;
      try { identity = JSON.parse(key); } catch { return { choices: {}, healthy: false }; }
      if (!Array.isArray(identity) || identity.length !== 3
        || identity.some((part) => typeof part !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(part))) {
        return { choices: {}, healthy: false };
      }
      if (selection === null) {
        choices[key] = null;
        continue;
      }
      if (typeof selection !== 'object' || selection === null || Array.isArray(selection)) return { choices: {}, healthy: false };
      const model = selection as Record<string, unknown>;
      if (typeof model.providerId !== 'string' || !MOBILE_MODEL_VALUE.test(model.providerId)
        || typeof model.modelId !== 'string' || !MOBILE_MODEL_VALUE.test(model.modelId)
        || !(model.variant === null || (typeof model.variant === 'string' && MOBILE_MODEL_VALUE.test(model.variant)))) {
        return { choices: {}, healthy: false };
      }
      choices[key] = {
        providerId: model.providerId,
        modelId: model.modelId,
        variant: model.variant as string | null,
      };
    }
    return { choices, healthy: true };
  } catch {
    return { choices: {}, healthy: false };
  }
}

interface MobileChatState {
  messages: MobileChatMessage[];
  historyHasMore: boolean;
  historyLoading: boolean;
  error: string | null;
  status: string | null;
  draft: string;
  requestIdForDraft: string | null;
  draftContext: MobileContext | null;
  pendingContext: MobileContext | null;
  pendingRequestId: string | null;
  pendingRequestIdentity: PersistedMobileRequest | null;
  unknownSend: boolean;
  sessionExecuting: boolean;
  sessionActivity: boolean | null;
  retryAfterUntil: number | null;
  sending: boolean;
}
interface MobileWorktreeActionState {
  error: string | null;
  status: string | null;
}

const EMPTY_CHAT_STATE: MobileChatState = {
  messages: [], historyHasMore: false, historyLoading: false,
  error: null, status: null, draft: '', requestIdForDraft: null, draftContext: null, pendingContext: null,
  pendingRequestId: null, pendingRequestIdentity: null, unknownSend: false, sessionExecuting: false, sessionActivity: null,
  retryAfterUntil: null, sending: false,
};
const EMPTY_WORKTREE_ACTION_STATE: MobileWorktreeActionState = { error: null, status: null };
const client = createBridgeClient(nativeBridge);
type WorkspaceScreen = 'projects' | 'conversations' | 'chat';
const keyOf = (target: Pick<MobileCatalogTarget, 'projectId' | 'worktreeId' | 'sessionId'>) =>
  JSON.stringify([target.projectId, target.worktreeId, target.sessionId]);

function nativeErrorCode(reason: unknown): string {
  return typeof reason === 'object' && reason !== null && 'code' in reason
    ? String((reason as { code?: unknown }).code ?? '')
    : '';
}

function App() {
  const [connection, setConnection] = useState<ConnectionState>('checking');
  const [catalog, setCatalog] = useState<MobileCatalogTarget[]>([]);
  const [modelOptions, setModelOptions] = useState<MobileModelOption[]>([]);
  const [context, setContext] = useState<MobileContext | null>(null);
  const [selectedModel, setSelectedModel] = useState<MobileModelSelection | null>(null);
  const [modelSelectionSource, setModelSelectionSource] = useState<ModelSelectionSource>('automatic');
  const [manualModelStore, setManualModelStore] = useState<ManualModelStore>(readManualConversationModels);
  const manualConversationModelsRef = useRef(manualModelStore.choices);
  manualConversationModelsRef.current = manualModelStore.choices;
  const [selectedKey, setSelectedKey] = useState('');
  const [workspaceScreen, setWorkspaceScreen] = useState<WorkspaceScreen>('projects');
  const [selectedWorktree, setSelectedWorktree] = useState<{ projectId: string; worktreeId: string } | null>(null);
  const [chatStates, setChatStates] = useState<Record<string, MobileChatState>>({});
  const chatStatesRef = useRef(chatStates);
  chatStatesRef.current = chatStates;
  const retryTimersRef = useRef(new Map<string, number>());
  const [worktreeActionStates, setWorktreeActionStates] = useState<Record<string, MobileWorktreeActionState>>({});
  const [creatingSession, setCreatingSession] = useState(false);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [confirmForgetOpen, setConfirmForgetOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const chatStateEpochRef = useRef(0);
  const sendingChatKeysRef = useRef(new Set<string>());
  const checkingRequestIdsRef = useRef(new Set<string>());
  const [statusMessage, setStatusMessage] = useState('Verificando autenticação e conexão HTTPS…');
  const autoHealthSuppressedRef = useRef(false);
  const lastHealthRequestAtRef = useRef(0);
  const healthRetryAttemptRef = useRef(0);
  const healthRetryAtRef = useRef(0);
  const healthRetryTimerRef = useRef<number | null>(null);
  const refreshRef = useRef<((force?: boolean) => Promise<void>) | null>(null);
  const currentChatKey = context?.instance === 'project' && context.projectId && context.worktreeId && context.sessionId
    ? keyOf({ projectId: context.projectId, worktreeId: context.worktreeId, sessionId: context.sessionId })
    : '';
  const currentChatState = currentChatKey ? chatStates[currentChatKey] ?? EMPTY_CHAT_STATE : EMPTY_CHAT_STATE;
  const currentWorktreeKey = selectedWorktree ? JSON.stringify([selectedWorktree.projectId, selectedWorktree.worktreeId]) : '';
  const currentWorktreeActionState = currentWorktreeKey
    ? worktreeActionStates[currentWorktreeKey] ?? EMPTY_WORKTREE_ACTION_STATE
    : EMPTY_WORKTREE_ACTION_STATE;

  useEffect(() => {
    if (!selectedWorktree || workspaceScreen !== 'conversations' || modelSelectionSource !== 'automatic') return;
    const worktreeOptions = modelOptions.filter((option) => option.projectId === selectedWorktree.projectId
      && option.worktreeId === selectedWorktree.worktreeId);
    const resolution = manualModelStore.healthy
      ? resolveGpt6LunaDefaultModel(modelOptions, selectedWorktree.projectId, selectedWorktree.worktreeId)
      : { selection: null, warning: 'unavailable' as const };
    const warning = !manualModelStore.healthy
      ? 'As escolhas manuais locais não passaram na validação; selecione novamente. O padrão automático foi suspenso.'
      : resolution.selection
        ? null
        : worktreeOptions.length === 0
          ? 'Nenhum modelo conectado de texto foi publicado para este worktree QA. GPT-6 Luna · Medium não foi aplicado; conecte um modelo QA ou escolha uma opção publicada.'
          : resolution.warning === 'ambiguous'
            ? 'Há várias opções GPT-6 Luna · Medium no catálogo; selecione manualmente o provider desejado.'
            : 'GPT-6 Luna · Medium não está disponível neste worktree; selecione manualmente um modelo conectado.';
    setSelectedModel((current) => current && current.providerId === resolution.selection?.providerId
      && current.modelId === resolution.selection?.modelId
      && current.variant === resolution.selection?.variant ? current : resolution.selection);
    updateWorktreeActionState(JSON.stringify([selectedWorktree.projectId, selectedWorktree.worktreeId]), {
      error: null,
      status: warning,
    });
  }, [selectedWorktree, modelOptions, modelSelectionSource, manualModelStore.healthy, workspaceScreen]);

  const updateChatState = (chatKey: string, patch: Partial<MobileChatState>, epoch = chatStateEpochRef.current) => {
    if (!chatKey || epoch !== chatStateEpochRef.current) return;
    const next = {
      ...chatStatesRef.current,
      [chatKey]: { ...(chatStatesRef.current[chatKey] ?? EMPTY_CHAT_STATE), ...patch },
    };
    chatStatesRef.current = next;
    setChatStates(next);
  };

  const deferChatRetry = (chatKey: string, retryAfterMs: number, errorMessage: string, epoch = chatStateEpochRef.current) => {
    const retryAfterUntil = Date.now() + retryAfterMs;
    updateChatState(chatKey, {
      retryAfterUntil,
      error: `${errorMessage} Aguarde ${Math.ceil(retryAfterMs / 1_000)} s; o rascunho e o RequestId foram preservados.`,
    }, epoch);
    const previousTimer = retryTimersRef.current.get(chatKey);
    if (previousTimer !== undefined) window.clearTimeout(previousTimer);
    const retryTimer = window.setTimeout(() => {
      if (epoch === chatStateEpochRef.current && chatStatesRef.current[chatKey]?.retryAfterUntil === retryAfterUntil) {
        updateChatState(chatKey, { retryAfterUntil: null }, epoch);
      }
      if (retryTimersRef.current.get(chatKey) === retryTimer) retryTimersRef.current.delete(chatKey);
    }, retryAfterMs);
    retryTimersRef.current.set(chatKey, retryTimer);
  };

  const updateWorktreeActionState = (worktreeKey: string, patch: Partial<MobileWorktreeActionState>) => {
    if (!worktreeKey) return;
    setWorktreeActionStates((current) => ({
      ...current,
      [worktreeKey]: { ...(current[worktreeKey] ?? EMPTY_WORKTREE_ACTION_STATE), ...patch },
    }));
  };

  function rememberManualConversationModel(chatKey: string, model: MobileModelSelection | null): boolean {
    const choices = { ...manualConversationModelsRef.current, [chatKey]: model };
    manualConversationModelsRef.current = choices;
    let persisted = false;
    try {
      window.localStorage.setItem(MANUAL_CONVERSATION_MODELS_KEY, JSON.stringify(choices));
      persisted = true;
    } catch {
      persisted = false;
    }
    setManualModelStore({ choices, healthy: persisted });
    return persisted;
  }

  function clearLocalWorkspaceState() {
    chatStateEpochRef.current += 1;
    setCatalog([]);
    setModelOptions([]);
    setContext(null);
    setSelectedModel(null);
    setSelectedKey('');
    setSelectedWorktree(null);
    setWorkspaceScreen('projects');
    setChatStates((current) => Object.fromEntries(Object.entries(current).map(([chatKey, state]) => {
      const uncertainRequestId = state.sending ? state.requestIdForDraft : null;
      return [chatKey, {
        ...state,
        messages: [], historyHasMore: false, historyLoading: false,
        error: null, status: null, sending: false,
        ...(uncertainRequestId ? {
          pendingRequestId: uncertainRequestId,
          pendingContext: state.draftContext,
          pendingRequestIdentity: state.draftContext?.projectId && state.draftContext.worktreeId
            && state.draftContext.sessionId && state.draftContext.modelProviderId && state.draftContext.modelId
            ? {
              requestId: uncertainRequestId,
              contextRevision: state.draftContext.contextRevision,
              target: {
                instance: 'project' as const,
                projectId: state.draftContext.projectId,
                worktreeId: state.draftContext.worktreeId,
                sessionId: state.draftContext.sessionId,
                modelProviderId: state.draftContext.modelProviderId,
                modelId: state.draftContext.modelId,
                modelVariant: state.draftContext.modelVariant,
              },
            }
            : null,
          requestIdForDraft: null,
        } : {}),
      } satisfies MobileChatState];
    })));
    setWorktreeActionStates({});
    setCreatingSession(false);
  }

  const clearHealthRetry = () => {
    if (healthRetryTimerRef.current !== null) window.clearTimeout(healthRetryTimerRef.current);
    healthRetryTimerRef.current = null;
  };

  const scheduleHealthRetry = (delayMs: number) => {
    if (healthRetryTimerRef.current !== null) return;
    healthRetryTimerRef.current = window.setTimeout(() => {
      healthRetryTimerRef.current = null;
      void refreshRef.current?.();
    }, Math.max(0, delayMs));
  };

  const refresh = useCallback(async (force = false) => {
    if (autoHealthSuppressedRef.current && !force) return;
    if (busyRef.current) return;
    const now = Date.now();
    const retryRemainingMs = healthRetryAtRef.current - now;
    if (retryRemainingMs > 0) {
      setStatusMessage(`Aguardando o Mobile Bridge; nova consulta em ${Math.ceil(retryRemainingMs / 1_000)} s.`);
      scheduleHealthRetry(retryRemainingMs);
      return;
    }
    const minIntervalRemainingMs = lastHealthRequestAtRef.current + MIN_HEALTH_REQUEST_INTERVAL_MS - now;
    if (minIntervalRemainingMs > 0) {
      if (force) scheduleHealthRetry(minIntervalRemainingMs);
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setConnection('checking');
    setStatusMessage('Verificando autenticação e consultando catálogo real…');
    lastHealthRequestAtRef.current = now;
    try {
      const health = await client.health();
      if (!health.authenticated) {
        autoHealthSuppressedRef.current = true;
        clearHealthRetry();
        healthRetryAtRef.current = 0;
        healthRetryAttemptRef.current = 0;
        clearLocalWorkspaceState();
        setConnection(health.authState === 'expired' ? 'expired' : 'unpaired');
        setStatusMessage(health.authState === 'expired'
          ? 'A sessão expirou ou foi revogada. Pareie novamente com um convite novo.'
          : 'Este dispositivo ainda não está pareado.');
        return;
      }
      if (!health.healthy) throw new Error('A resposta de saúde do Mobile Bridge não passou na validação.');
      const mobileCatalog = await client.catalog();
      let activeContext: MobileContext | null = null;
      try {
        activeContext = await client.context();
      } catch (error) {
        if (mobileCatalog.targets.length > 0) throw error;
      }
      setCatalog(mobileCatalog.targets);
      setModelOptions(mobileCatalog.models);
      setContext(activeContext);
      setSelectedModel(activeContext?.modelProviderId && activeContext.modelId
        ? { providerId: activeContext.modelProviderId, modelId: activeContext.modelId, variant: activeContext.modelVariant }
        : null);
      autoHealthSuppressedRef.current = false;
      clearHealthRetry();
      healthRetryAtRef.current = 0;
      healthRetryAttemptRef.current = 0;
      setSelectedKey(activeContext?.instance === 'project' && activeContext.projectId && activeContext.worktreeId
        ? keyOf({ projectId: activeContext.projectId, worktreeId: activeContext.worktreeId, sessionId: activeContext.sessionId })
        : '');
      setConnection('connected');
      setStatusMessage('Autenticação confirmada pelo Mobile Bridge HTTPS.');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Sem resposta HTTPS do Mobile Bridge.';
      if (/sess[aã]o m[oó]vel expirou|revogada/i.test(message)) {
        clearHealthRetry();
        healthRetryAtRef.current = 0;
        healthRetryAttemptRef.current = 0;
        clearLocalWorkspaceState();
        setConnection('expired');
        setStatusMessage('A sessão expirou ou foi revogada. Pareie novamente com um convite novo.');
      } else {
        setConnection('disconnected');
        healthRetryAttemptRef.current += 1;
        const retryAfterMs = healthRetryAfterMs(error);
        const retryDelayMs = healthRetryDelayMs(healthRetryAttemptRef.current, retryAfterMs);
        healthRetryAtRef.current = Date.now() + retryDelayMs;
        setStatusMessage(retryAfterMs !== null
          ? `O Mobile Bridge limitou as consultas. Nova tentativa em ${Math.ceil(retryDelayMs / 1_000)} s; a sessão local foi preservada.`
          : `${message} Nova tentativa em ${Math.ceil(retryDelayMs / 1_000)} s.`);
        clearHealthRetry();
        scheduleHealthRetry(retryDelayMs);
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, []);

  refreshRef.current = refresh;

  useEffect(() => {
    void refresh();
    const onOnline = () => void refresh();
    const onOffline = () => {
      clearHealthRetry();
      setConnection('disconnected');
      setStatusMessage('Sem conexão de rede. O destino selecionado no Desktop não foi alterado.');
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisibility);
      clearHealthRetry();
    };
  }, [refresh]);

  async function pairInvitation(invitationUrl: string, source: 'qr' | 'manual') {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setConnection('checking');
    setStatusMessage(source === 'qr'
      ? 'QR validado. Enviando POST /v1/pair/complete ao Mobile Bridge HTTPS…'
      : 'Link validado. Enviando POST /v1/pair/complete ao Mobile Bridge HTTPS…');
    try {
      await client.pair(invitationUrl);
      autoHealthSuppressedRef.current = false;
      setStatusMessage('O Mobile Bridge respondeu HTTP 201 e a sessão foi guardada no Android Keystore. Confirmando GET /v1/health…');
      busyRef.current = false;
      setBusy(false);
      await refresh();
    } catch (error) {
      autoHealthSuppressedRef.current = true;
      clearHealthRetry();
      setConnection('pair-failed');
      setStatusMessage(error instanceof Error ? error.message : 'O pareamento não foi confirmado.');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function pair(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const invitationUrl = String(data.get('invitation-url') ?? '');
    event.currentTarget.reset();
    await pairInvitation(invitationUrl, 'manual');
  }

  async function scanQrCode() {
    if (busyRef.current) return;
    if (Capacitor.getPlatform() !== 'android') {
      setStatusMessage('A leitura por câmera está disponível no aplicativo Android. Você ainda pode colar o link do convite.');
      return;
    }

    busyRef.current = true;
    setBusy(true);
    setStatusMessage('Aguardando permissão da câmera e leitura do QR Code…');
    let scannedValue: unknown;
    try {
      const {
        CapacitorBarcodeScanner,
        CapacitorBarcodeScannerAndroidScanningLibrary,
        CapacitorBarcodeScannerCameraDirection,
        CapacitorBarcodeScannerScanOrientation,
        CapacitorBarcodeScannerTypeHint,
      } = await import('@capacitor/barcode-scanner');
      const scan = await CapacitorBarcodeScanner.scanBarcode({
        hint: CapacitorBarcodeScannerTypeHint.QR_CODE,
        scanInstructions: 'Aponte a câmera para o convite QR da Normandy Desktop',
        scanButton: false,
        cameraDirection: CapacitorBarcodeScannerCameraDirection.BACK,
        scanOrientation: CapacitorBarcodeScannerScanOrientation.PORTRAIT,
        android: { scanningLibrary: CapacitorBarcodeScannerAndroidScanningLibrary.MLKIT },
      });
      scannedValue = scan.ScanResult;
    } catch (error) {
      const message = qrScanFailureMessage(error);
      if (!/leitura cancelada/i.test(message)) setConnection('pair-failed');
      setStatusMessage(message);
      return;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }

    let invitationUrl: string;
    try {
      invitationUrl = validateScannedInvitation(scannedValue);
    } catch {
      setConnection('pair-failed');
      setStatusMessage('QR inválido: use o convite /pair HTTPS da Normandy Desktop e confira o domínio Tailscale.');
      return;
    }
    await pairInvitation(invitationUrl, 'qr');
  }

  function openWorktree(target: MobileCatalogTarget) {
    const worktreeOptions = modelOptions.filter((option) => option.projectId === target.projectId && option.worktreeId === target.worktreeId);
    const resolution = manualModelStore.healthy
      ? resolveGpt6LunaDefaultModel(modelOptions, target.projectId, target.worktreeId)
      : { selection: null, warning: 'unavailable' as const };
    const warning = !manualModelStore.healthy
      ? 'As escolhas manuais locais não passaram na validação; selecione novamente. O padrão automático foi suspenso.'
      : resolution.selection
        ? null
        : worktreeOptions.length === 0
          ? 'Nenhum modelo conectado de texto foi publicado para este worktree QA. GPT-6 Luna · Medium não foi aplicado; conecte um modelo QA ou escolha uma opção publicada.'
          : resolution.warning === 'ambiguous'
            ? 'Há várias opções GPT-6 Luna · Medium no catálogo; selecione manualmente o provider desejado.'
            : 'GPT-6 Luna · Medium não está disponível neste worktree; selecione manualmente um modelo conectado.';
    updateWorktreeActionState(JSON.stringify([target.projectId, target.worktreeId]), { error: null, status: warning });
    setSelectedWorktree({ projectId: target.projectId, worktreeId: target.worktreeId });
    setSelectedModel(resolution.selection);
    setModelSelectionSource('automatic');
    setWorkspaceScreen('conversations');
  }

  function changeModelFromPicker(model: MobileModelSelection | null) {
    setSelectedModel(model);
    setModelSelectionSource('manual');
    if (!selectedWorktree) return;
    updateWorktreeActionState(JSON.stringify([selectedWorktree.projectId, selectedWorktree.worktreeId]), {
      error: null,
      status: model ? 'Seleção manual para esta conversa/novas conversas deste worktree.'
        : 'Modelo desmarcado manualmente; selecione uma opção conectada antes de criar ou enviar.',
    });
  }

  function backToConversations() {
    setSelectedModel(null);
    setModelSelectionSource('automatic');
    setWorkspaceScreen('conversations');
  }

  async function selectConversation(
    target: MobileCatalogTarget,
    pickerModel: MobileModelSelection | null,
    pickerSelectionIsManual: boolean,
  ) {
    if (busyRef.current || !target.sessionId) return;
    const chatKey = keyOf(target);
    const worktreeKey = JSON.stringify([target.projectId, target.worktreeId]);
    const savedManualChoice = manualConversationModelsRef.current[chatKey];
    const hasSavedManualChoice = Object.prototype.hasOwnProperty.call(manualConversationModelsRef.current, chatKey);
    const model = modelSelectionForExistingConversation(
      target,
      pickerSelectionIsManual,
      pickerModel,
      hasSavedManualChoice,
      savedManualChoice ?? null,
    );
    if (pickerSelectionIsManual) rememberManualConversationModel(chatKey, pickerModel);
    const pending = chatStatesRef.current[chatKey]?.pendingRequestId ?? null;
    busyRef.current = true;
    setBusy(true);
    updateChatState(chatKey, { historyLoading: true, error: null, ...(pending ? {} : { status: null }) });
    setStatusMessage('Selecionando a conversa publicada pelo OpenCode neste dispositivo…');
    try {
      const selected = await client.select(target, model);
      setContext(selected);
      setSelectedModel(selected.modelProviderId && selected.modelId
        ? { providerId: selected.modelProviderId, modelId: selected.modelId, variant: selected.modelVariant }
        : null);
      setModelSelectionSource('conversation');
      setSelectedKey(keyOf(target));
      setWorkspaceScreen('chat');
      try {
        const history = await client.history(target.sessionId);
        let persisted: PersistedMobileRequest[] = [];
        let pendingStoreUnavailable = false;
        try {
          persisted = await client.pendingRequests();
        } catch {
          pendingStoreUnavailable = true;
        }
        const storedForSession = persisted.filter((item) => item.target.projectId === target.projectId
          && item.target.worktreeId === target.worktreeId && item.target.sessionId === target.sessionId);
        let messages = reconcileChatDelivery(history.messages, history.sessionActive);
        const historyUnknown = messages.some((message) => message.role === 'user' && message.deliveryStatus === 'unknown');
        const historyExecuting = history.sessionActive === true
          || messages.some((message) => message.role === 'user' && message.deliveryStatus === 'executing');
        const currentState = chatStatesRef.current[chatKey] ?? EMPTY_CHAT_STATE;
        if (!currentState.pendingRequestId && storedForSession.length === 1) {
          const pending = storedForSession[0];
          updateChatState(chatKey, {
            pendingRequestId: pending.requestId,
            pendingRequestIdentity: pending,
            pendingContext: selected,
            unknownSend: false,
            sessionExecuting: false,
            status: 'Recuperando o estado persistido do envio…',
          });
          try {
            const receipt = await client.messageStatus(pending.requestId, pending);
            if (receipt.status === 'queued' || receipt.status === 'dispatched' || receipt.status === 'unconfirmed') {
              updateChatState(chatKey, {
                pendingRequestId: pending.requestId,
                pendingRequestIdentity: pending,
                pendingContext: selected,
                sessionExecuting: receipt.status === 'dispatched',
                status: receipt.status === 'queued' ? 'Envio recuperado; aguardando processamento no Desktop…'
                  : receipt.status === 'dispatched' ? 'OpenCode está processando a mensagem…'
                    : 'Estado do envio desconhecido; aguardando reconciliação sem reenviar.',
              });
            } else {
              await client.clearPendingRequest(pending.requestId);
              if (receipt.openCodeRequestId) {
                messages = messages.map((message) => message.id === receipt.openCodeRequestId && message.role === 'user'
                  ? {
                    ...message,
                    deliveryStatus: receipt.status === 'completed' ? 'completed' : 'failed',
                    deliveryError: receipt.error,
                  }
                  : message);
              }
              updateChatState(chatKey, {
                pendingRequestId: null,
                pendingRequestIdentity: null,
                pendingContext: null,
                unknownSend: false,
                sessionExecuting: false,
                status: receipt.status === 'completed' ? 'Resposta OpenCode concluída.'
                  : receipt.error ?? 'Falha no envio OpenCode.',
              });
            }
          } catch (reason) {
            if (nativeErrorCode(reason) === 'MESSAGE_STATUS_NOT_FOUND') {
              updateChatState(chatKey, {
                pendingRequestId: null,
                pendingContext: null,
                pendingRequestIdentity: pending,
                unknownSend: history.sessionActive !== true,
                sessionExecuting: history.sessionActive === true,
                sessionActivity: history.sessionActive,
                status: history.sessionActive === true ? 'OpenCode confirma execução ativa; aguarde sem reenviar.'
                  : history.sessionActive === false
                    ? 'Estado do envio desconhecido. OpenCode informa sessão inativa, mas o recibo e resultado terminal não estão disponíveis.'
                    : 'Estado do envio desconhecido. O recibo e atividade OpenCode não puderam ser confirmados.',
              });
            } else {
              updateChatState(chatKey, {
                pendingRequestId: pending.requestId,
                pendingRequestIdentity: pending,
                pendingContext: selected,
                sessionExecuting: false,
                status: 'Não foi possível consultar o recibo persistido. O envio não será repetido.',
                error: reason instanceof Error ? reason.message : 'O recibo ainda não pôde ser consultado.',
              });
            }
          }
        } else if (storedForSession.length > 1) {
          updateChatState(chatKey, {
            unknownSend: history.sessionActive !== true,
            sessionExecuting: history.sessionActive === true,
            sessionActivity: history.sessionActive,
            status: history.sessionActive === true ? 'OpenCode confirma execução ativa; os recibos locais são ambíguos, não reenviamos.'
              : history.sessionActive === false
                ? 'Estado do envio desconhecido. OpenCode informa sessão inativa; há mais de um recibo local.'
                : 'Estado do envio desconhecido. Há mais de um recibo local e a atividade OpenCode não foi confirmada.',
          });
        } else if (pendingStoreUnavailable && !currentState.pendingRequestId) {
          updateChatState(chatKey, {
            unknownSend: history.sessionActive !== true,
            sessionExecuting: history.sessionActive === true,
            sessionActivity: history.sessionActive,
            status: history.sessionActive === true ? 'OpenCode confirma execução ativa; o armazenamento local de recibos não pôde ser lido.'
              : history.sessionActive === false
              ? 'Estado do envio desconhecido. OpenCode informa sessão inativa, mas o armazenamento de recibos não pôde ser lido.'
              : 'Estado do envio desconhecido. A atividade OpenCode/recibos não pôde ser confirmada.',
          });
        } else if (!currentState.pendingRequestId) {
          updateChatState(chatKey, {
            unknownSend: historyUnknown,
            sessionExecuting: !historyUnknown && historyExecuting,
            sessionActivity: history.sessionActive,
            status: historyUnknown ? history.sessionActive === false
              ? 'Estado do envio desconhecido. OpenCode informa sessão inativa, mas não há resultado terminal no histórico.'
              : 'Estado do envio desconhecido. Não foi possível confirmar a atividade OpenCode.'
              : historyExecuting ? 'OpenCode está processando a mensagem…' : null,
          });
        }
        updateChatState(chatKey, {
          messages,
          historyHasMore: history.hasMore,
          historyLoading: false,
          status: (chatStatesRef.current[chatKey] ?? EMPTY_CHAT_STATE).status
            ?? (history.sessionActive === true ? 'OpenCode está processando a mensagem…' : null)
            ?? (history.hasMore ? 'Exibindo as 80 mensagens mais recentes disponíveis.' : null),
        });
      } catch (error) {
        updateChatState(chatKey, {
          error: error instanceof Error ? error.message : 'Não foi possível carregar o histórico OpenCode.',
          historyLoading: false,
        });
      }
    } catch (error) {
      updateWorktreeActionState(JSON.stringify([target.projectId, target.worktreeId]), {
        error: error instanceof Error ? error.message : 'A conversa não foi selecionada.',
      });
      updateChatState(chatKey, { historyLoading: false });
    } finally {
      busyRef.current = false;
      setBusy(false);
      updateChatState(chatKey, { historyLoading: false });
    }
  }

  async function createConversation(title: string) {
    if (!activeProject || !activeWorktree || !selectedModel || busyRef.current) return;
    const worktreeKey = JSON.stringify([activeProject.projectId, activeWorktree.worktreeId]);
    busyRef.current = true;
    setBusy(true);
    setCreatingSession(true);
    updateWorktreeActionState(worktreeKey, { error: null, status: 'Criando uma conversa persistente no OpenCode…' });
    try {
      const selected = await client.createSession(activeProject.projectId, activeWorktree.worktreeId, title, selectedModel);
      const createdSessionId = selected.sessionId;
      if (!createdSessionId) throw new Error('O OpenCode não confirmou o identificador da conversa criada.');
      const newTarget: MobileCatalogTarget = {
        projectId: activeProject.projectId,
        worktreeId: activeWorktree.worktreeId,
        sessionId: createdSessionId,
        projectLabel: activeProject.label,
        worktreeLabel: activeWorktree.label,
        sessionTitle: selected.sessionTitle ?? title,
        modelProviderId: selected.modelProviderId,
        modelId: selected.modelId,
        modelVariant: selected.modelVariant,
        modelLabel: selected.modelLabel,
      };
      setCatalog((current) => current.some((target) => keyOf(target) === keyOf(newTarget)) ? current : [...current, newTarget]);
      setContext(selected);
      setSelectedKey(keyOf(newTarget));
      setSelectedModel({ providerId: selectedModel.providerId, modelId: selectedModel.modelId, variant: selectedModel.variant });
      setModelSelectionSource('conversation');
      setWorkspaceScreen('chat');
      const chatKey = keyOf(newTarget);
      updateWorktreeActionState(worktreeKey, { error: null, status: null });
      updateChatState(chatKey, { historyLoading: true, error: null, status: null });
      const history = await client.history(createdSessionId);
      updateChatState(chatKey, {
        messages: history.messages,
        historyHasMore: history.hasMore,
        historyLoading: false,
        status: history.messages.length === 0 ? 'Conversa criada no OpenCode. Ela será recuperada pelo histórico persistente.' : null,
      });
    } catch (error) {
      updateWorktreeActionState(worktreeKey, {
        error: error instanceof Error ? error.message : 'Não foi possível criar a conversa no OpenCode.',
        status: null,
      });
    } finally {
      busyRef.current = false;
      setCreatingSession(false);
      setBusy(false);
    }
  }

  async function deleteConversation(target: MobileCatalogTarget): Promise<boolean> {
    if (!target.sessionId || busyRef.current) return false;
    const targetKey = keyOf(target);
    const worktreeKey = JSON.stringify([target.projectId, target.worktreeId]);
    const priorChatState = chatStatesRef.current[targetKey] ?? EMPTY_CHAT_STATE;
    if (priorChatState.sending || priorChatState.pendingRequestId || sendingChatKeysRef.current.has(targetKey)) {
      updateWorktreeActionState(worktreeKey, {
        error: 'Esta conversa tem um envio ainda não confirmado. Aguarde o estado terminal no OpenCode antes de excluí-la; excluir não cancela a execução.',
        status: null,
      });
      return false;
    }
    busyRef.current = true;
    setBusy(true);
    setDeletingKey(targetKey);
    updateWorktreeActionState(worktreeKey, { error: null, status: 'Excluindo conversa no OpenCode…' });
    try {
      await client.deleteSession(target);
      setCatalog((current) => current.filter((entry) => keyOf(entry) !== targetKey));
      const retryTimer = retryTimersRef.current.get(targetKey);
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      retryTimersRef.current.delete(targetKey);
      setChatStates((current) => {
        const next = { ...current };
        delete next[targetKey];
        return next;
      });
      if (context?.sessionId === target.sessionId) {
        setWorkspaceScreen('conversations');
      }
      let catalogRefreshed = true;
      try {
        const [mobileCatalog, refreshedContext] = await Promise.all([client.catalog(), client.context()]);
        setCatalog(mobileCatalog.targets);
        setModelOptions(mobileCatalog.models);
        setContext(refreshedContext);
        setSelectedKey(refreshedContext?.instance === 'project' && refreshedContext.projectId && refreshedContext.worktreeId
          ? keyOf({ projectId: refreshedContext.projectId, worktreeId: refreshedContext.worktreeId, sessionId: refreshedContext.sessionId })
          : '');
        setSelectedModel(refreshedContext?.modelProviderId && refreshedContext.modelId
          ? { providerId: refreshedContext.modelProviderId, modelId: refreshedContext.modelId, variant: refreshedContext.modelVariant }
          : null);
      } catch {
        catalogRefreshed = false;
      }
      updateWorktreeActionState(worktreeKey, {
        error: null,
        status: catalogRefreshed
          ? 'A conversa foi excluída do OpenCode e o catálogo foi atualizado.'
          : 'Conversa excluída no OpenCode. O catálogo será atualizado ao reconectar.',
      });
      return true;
    } catch (error) {
      updateWorktreeActionState(worktreeKey, {
        error: error instanceof Error ? error.message : 'Não foi possível excluir esta conversa do OpenCode.',
        status: null,
      });
      return false;
    } finally {
      busyRef.current = false;
      setDeletingKey(null);
      setBusy(false);
    }
  }

  async function refreshHistoryFor(chatContext: MobileContext, chatKey: string, epoch = chatStateEpochRef.current): Promise<void> {
    if (!chatContext.sessionId || chatStatesRef.current[chatKey]?.historyLoading) return;
    updateChatState(chatKey, { historyLoading: true, error: null }, epoch);
    try {
      const history = await client.history(chatContext.sessionId);
      const messages = reconcileChatDelivery(history.messages, history.sessionActive);
      const unknownSend = messages.some((message) => message.role === 'user' && message.deliveryStatus === 'unknown');
      const sessionExecuting = history.sessionActive === true
        || messages.some((message) => message.role === 'user' && message.deliveryStatus === 'executing');
      updateChatState(chatKey, {
        messages,
        historyHasMore: history.hasMore,
        unknownSend,
        sessionExecuting,
        sessionActivity: history.sessionActive,
        status: unknownSend ? history.sessionActive === false
          ? 'Estado do envio desconhecido. OpenCode informa sessão inativa, mas não há resultado terminal no histórico.'
          : 'Estado do envio desconhecido. Não foi possível confirmar se a sessão continua ativa.'
          : sessionExecuting ? 'OpenCode está processando a mensagem…'
            : history.hasMore ? 'Exibindo as 80 mensagens mais recentes disponíveis.' : null,
      }, epoch);
    } catch (error) {
      updateChatState(chatKey, { error: error instanceof Error ? error.message : 'Não foi possível atualizar o histórico OpenCode.' }, epoch);
    } finally {
      updateChatState(chatKey, { historyLoading: false }, epoch);
    }
  }

  async function refreshHistory(): Promise<void> {
    if (!context?.sessionId || !currentChatKey) return;
    const epoch = chatStateEpochRef.current;
    await refreshHistoryFor(context, currentChatKey, epoch);
  }

  async function sendChatMessage(text: string): Promise<boolean> {
    if (!context?.sessionId || !currentChatKey) return false;
    const chatKey = currentChatKey;
    const sessionContext = context;
    const epoch = chatStateEpochRef.current;
    const state = chatStatesRef.current[chatKey] ?? EMPTY_CHAT_STATE;
    if (state.sending || state.pendingRequestId || state.unknownSend || state.sessionExecuting
      || sendingChatKeysRef.current.has(chatKey)
      || (state.retryAfterUntil !== null && state.retryAfterUntil > Date.now())) return false;
    const requestId = state.requestIdForDraft ?? crypto.randomUUID();
    sendingChatKeysRef.current.add(chatKey);
    updateChatState(chatKey, { sending: true, requestIdForDraft: requestId, draftContext: sessionContext, error: null, status: 'Enviando pelo Mobile Bridge autenticado…' }, epoch);
    try {
      const receipt = await client.submitMessage(requestId, text, sessionContext);
      if (receipt.status === 'queued' || receipt.status === 'dispatched' || receipt.status === 'unconfirmed') {
        const identity: PersistedMobileRequest = {
          requestId,
          contextRevision: sessionContext.contextRevision,
          target: {
            instance: 'project', projectId: sessionContext.projectId!, worktreeId: sessionContext.worktreeId!,
            sessionId: sessionContext.sessionId!, modelProviderId: sessionContext.modelProviderId!,
            modelId: sessionContext.modelId!, modelVariant: sessionContext.modelVariant,
          },
        };
        updateChatState(chatKey, {
          pendingRequestId: requestId,
          pendingRequestIdentity: identity,
          pendingContext: sessionContext,
          requestIdForDraft: null,
          draftContext: null,
          unknownSend: false,
          sessionExecuting: receipt.status === 'dispatched',
          status: receipt.status === 'queued' ? 'Envio aceito; aguardando processamento OpenCode…'
            : receipt.status === 'dispatched' ? 'OpenCode está processando a mensagem…'
              : 'Estado do envio desconhecido; consulte o mesmo recibo sem reenviar.',
        }, epoch);
      } else {
        await client.clearPendingRequest(requestId);
        updateChatState(chatKey, {
          pendingRequestId: null,
          pendingRequestIdentity: null,
          pendingContext: null,
          unknownSend: false,
          sessionExecuting: false,
          requestIdForDraft: null,
          draftContext: null,
          status: receipt.status === 'completed' ? 'Resposta OpenCode concluída.' : `Envio ${receipt.status}.`,
        }, epoch);
        await refreshHistoryFor(sessionContext, chatKey, epoch);
      }
      return true;
    } catch (error) {
      const retryAfterMs = healthRetryAfterMs(error);
      if (retryAfterMs !== null) {
        await client.clearPendingRequest(requestId).catch(() => undefined);
        updateChatState(chatKey, { requestIdForDraft: requestId, draftContext: sessionContext, status: null }, epoch);
        deferChatRetry(chatKey, retryAfterMs, 'O Mobile Bridge limitou os envios.', epoch);
      } else if (nativeErrorCode(error) === 'MESSAGE_SESSION_BUSY') {
        await client.clearPendingRequest(requestId).catch(() => undefined);
        updateChatState(chatKey, {
          requestIdForDraft: requestId,
          draftContext: sessionContext,
          error: 'Esta conversa já tem um envio pendente. O prompt atual não foi aceito; aguarde e tente novamente com o mesmo rascunho.',
          status: null,
        }, epoch);
      } else if (['MESSAGE_REQUEST_ID_INVALID', 'MESSAGE_REVISION_INVALID', 'MESSAGE_TEXT_INVALID', 'MESSAGE_TEXT_TOO_LARGE',
        'MESSAGE_CONTEXT_CHANGED', 'MESSAGE_MODEL_UNAVAILABLE'].includes(nativeErrorCode(error))) {
        await client.clearPendingRequest(requestId).catch(() => undefined);
        updateChatState(chatKey, {
          requestIdForDraft: requestId,
          draftContext: sessionContext,
          error: error instanceof Error ? error.message : 'A validação local recusou a mensagem; o rascunho foi preservado.',
          status: null,
        }, epoch);
      } else if (nativeErrorCode(error) === 'MESSAGE_IDEMPOTENCY_CONFLICT') {
        updateChatState(chatKey, {
          pendingRequestId: requestId,
          pendingRequestIdentity: {
            requestId, contextRevision: sessionContext.contextRevision,
            target: {
              instance: 'project', projectId: sessionContext.projectId!, worktreeId: sessionContext.worktreeId!,
              sessionId: sessionContext.sessionId!, modelProviderId: sessionContext.modelProviderId!,
              modelId: sessionContext.modelId!, modelVariant: sessionContext.modelVariant,
            },
          },
          pendingContext: sessionContext,
          requestIdForDraft: null,
          draftContext: null,
          unknownSend: false,
          sessionExecuting: false,
          error: error instanceof Error ? error.message : 'O RequestId já está associado a outro envio; não reenviamos.',
          status: 'Verifique o histórico antes de iniciar outra tentativa.',
        }, epoch);
      } else {
        updateChatState(chatKey, {
          pendingRequestId: requestId,
          pendingRequestIdentity: {
            requestId, contextRevision: sessionContext.contextRevision,
            target: {
              instance: 'project', projectId: sessionContext.projectId!, worktreeId: sessionContext.worktreeId!,
              sessionId: sessionContext.sessionId!, modelProviderId: sessionContext.modelProviderId!,
              modelId: sessionContext.modelId!, modelVariant: sessionContext.modelVariant,
            },
          },
          pendingContext: sessionContext,
          requestIdForDraft: null,
          draftContext: null,
          unknownSend: false,
          sessionExecuting: false,
          error: error instanceof Error ? error.message : 'O estado do envio é incerto; verifique o recibo antes de tentar novamente.',
          status: 'O rascunho foi preservado. Verifique o recibo para evitar reenvio duplicado.',
        }, epoch);
      }
      return false;
    } finally {
      sendingChatKeysRef.current.delete(chatKey);
      updateChatState(chatKey, { sending: false }, epoch);
    }
  }

  async function checkPendingMessage(): Promise<void> {
    const chatKey = currentChatKey;
    const state = chatKey ? chatStatesRef.current[chatKey] : null;
    const sessionContext = state?.pendingContext ?? context;
    const requestId = state?.pendingRequestId ?? null;
    const requestIdentity = state?.pendingRequestIdentity ?? sessionContext;
    const epoch = chatStateEpochRef.current;
    const receiptKey = requestId ? JSON.stringify([chatKey, requestId]) : '';
    if (!chatKey || !sessionContext?.sessionId || !requestId || !requestIdentity || checkingRequestIdsRef.current.has(receiptKey)) return;
    checkingRequestIdsRef.current.add(receiptKey);
    updateChatState(chatKey, { sending: true, error: null }, epoch);
    try {
      const receipt = await client.messageStatus(requestId, requestIdentity);
      if (receipt.status === 'queued' || receipt.status === 'dispatched') {
        updateChatState(chatKey, {
          sessionExecuting: receipt.status === 'dispatched',
          status: receipt.status === 'queued' ? 'Mensagem aguardando processamento no Desktop…' : 'OpenCode está processando a mensagem…',
        }, epoch);
      } else if (receipt.status === 'unconfirmed') {
        updateChatState(chatKey, {
          unknownSend: true,
          sessionExecuting: false,
          status: 'Estado do envio desconhecido. Não reenviaremos automaticamente; verifique no Desktop.',
        }, epoch);
      } else {
        updateChatState(chatKey, {
          pendingRequestId: null,
          pendingRequestIdentity: null,
          pendingContext: null,
          unknownSend: false,
          sessionExecuting: false,
          status: receipt.status === 'completed' ? 'Resposta OpenCode concluída.' : `Envio ${receipt.status}${receipt.error ? `: ${receipt.error}` : '.'}`,
        }, epoch);
        await client.clearPendingRequest(requestId).catch(() => undefined);
        await refreshHistoryFor(sessionContext, chatKey, epoch);
      }
    } catch (error) {
      if (nativeErrorCode(error) === 'MESSAGE_STATUS_NOT_FOUND') {
        updateChatState(chatKey, {
          pendingRequestId: null,
          pendingContext: null,
          pendingRequestIdentity: state?.pendingRequestIdentity ?? null,
          unknownSend: true,
          sessionExecuting: false,
          status: 'Estado do envio desconhecido. O recibo não está disponível; não reenviamos automaticamente.',
        }, epoch);
        return;
      }
      const retryAfterMs = healthRetryAfterMs(error);
      if (retryAfterMs !== null) deferChatRetry(chatKey, retryAfterMs, 'O Mobile Bridge limitou a consulta do recibo.', epoch);
      else updateChatState(chatKey, { error: error instanceof Error ? error.message : 'O recibo do envio ainda não pôde ser consultado.' }, epoch);
    } finally {
      checkingRequestIdsRef.current.delete(receiptKey);
      updateChatState(chatKey, { sending: false }, epoch);
    }
  }

  useEffect(() => {
    const chatKey = currentChatKey;
    const state = chatKey ? chatStatesRef.current[chatKey] : null;
    const sessionContext = state?.pendingContext ?? context;
    const requestId = state?.pendingRequestId ?? null;
    const requestIdentity = state?.pendingRequestIdentity ?? sessionContext;
    const epoch = chatStateEpochRef.current;
    if (workspaceScreen !== 'chat' || !requestId || !sessionContext?.sessionId || !requestIdentity) return;
    const receiptKey = JSON.stringify([chatKey, requestId]);
    let cancelled = false;
    let timer: number | null = null;
    const poll = async () => {
      if (checkingRequestIdsRef.current.has(receiptKey)) {
        timer = window.setTimeout(() => void poll(), 1_000);
        return;
      }
      checkingRequestIdsRef.current.add(receiptKey);
      try {
        const receipt = await client.messageStatus(requestId, requestIdentity);
        if (cancelled) return;
        if (receipt.status === 'queued' || receipt.status === 'dispatched') {
          updateChatState(chatKey, {
            sessionExecuting: receipt.status === 'dispatched',
            status: receipt.status === 'queued' ? 'Mensagem aguardando processamento no Desktop…' : 'OpenCode está processando a mensagem…',
          }, epoch);
          timer = window.setTimeout(() => void poll(), 1_500);
          return;
        }
        if (receipt.status === 'unconfirmed') {
          updateChatState(chatKey, {
            unknownSend: true,
            sessionExecuting: false,
            status: 'Estado do envio desconhecido. Não reenviaremos automaticamente; verifique no Desktop.',
          }, epoch);
          timer = window.setTimeout(() => void poll(), 5_000);
          return;
        }
        updateChatState(chatKey, {
          pendingRequestId: null,
          pendingRequestIdentity: null,
          pendingContext: null,
          unknownSend: false,
          sessionExecuting: false,
          status: receipt.status === 'completed' ? 'Resposta OpenCode concluída.' : `Envio ${receipt.status}${receipt.error ? `: ${receipt.error}` : '.'}`,
        }, epoch);
        await client.clearPendingRequest(requestId).catch(() => undefined);
        await refreshHistoryFor(sessionContext, chatKey, epoch);
      } catch (error) {
        if (cancelled) return;
        if (nativeErrorCode(error) === 'MESSAGE_STATUS_NOT_FOUND') {
          updateChatState(chatKey, {
            pendingRequestId: null,
            pendingContext: null,
            unknownSend: true,
            sessionExecuting: false,
            status: 'Estado do envio desconhecido. O recibo não está disponível; não reenviamos automaticamente.',
          }, epoch);
          return;
        }
        const retryAfterMs = healthRetryAfterMs(error) ?? 3_000;
        updateChatState(chatKey, { error: error instanceof Error ? error.message : 'O recibo do envio ainda não pôde ser consultado.' }, epoch);
        timer = window.setTimeout(() => void poll(), retryAfterMs);
      } finally {
        checkingRequestIdsRef.current.delete(receiptKey);
      }
    };
    timer = window.setTimeout(() => void poll(), 1_500);
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [currentChatKey, currentChatState.pendingRequestId, context, workspaceScreen]);

  async function forgetLocalSession() {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    autoHealthSuppressedRef.current = true;
    clearHealthRetry();
    healthRetryAtRef.current = 0;
    healthRetryAttemptRef.current = 0;
    try {
      await client.disconnect();
      clearLocalWorkspaceState();
      setConnection('unpaired');
      setStatusMessage('A sessão local foi removida. A revogação do dispositivo no Desktop é separada.');
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : 'Não foi possível remover a sessão local.');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const statusLabel: Record<ConnectionState, string> = {
    checking: 'Verificando', unpaired: 'Desconectado', 'pair-failed': 'Desconectado', connected: 'Conectado', disconnected: 'Desconectado', expired: 'Desconectado',
  };
  const showPairing = connection === 'unpaired' || connection === 'pair-failed' || connection === 'expired';
  const showWorkspace = connection === 'connected' || connection === 'disconnected';
  const projects = groupCatalogWorktrees(catalog);
  const activeProject = projects.find((project) => project.projectId === selectedWorktree?.projectId);
  const activeWorktree = activeProject?.worktrees.find((worktree) => worktree.worktreeId === selectedWorktree?.worktreeId);
  const activeModelOptions = modelOptions.filter((option) => option.projectId === activeProject?.projectId && option.worktreeId === activeWorktree?.worktreeId);

  return <main className="app-shell">
    <header className="app-header">
      <div className="brand"><span className="brand-mark" aria-hidden="true">N</span><span>NORMANDY</span><span className="brand-subtitle">MOBILE</span></div>
      <div className="header-status-group">
        {showWorkspace && <>
          <button className="header-icon-button" type="button" aria-label="Atualizar projetos e conversas" title="Reconectar e atualizar" disabled={busy} onClick={() => void refresh(true)}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 7v5h-5M4 17v-5h5"/><path d="M5.6 9a7 7 0 0 1 11.8-2L20 12M4 12l2.6 5a7 7 0 0 0 11.8-2"/></svg>
          </button>
          <button className="header-icon-button header-icon-button--exit" type="button" aria-label="Encerrar sessão neste Android" title="Encerrar sessão local" disabled={busy} onClick={() => setConfirmForgetOpen(true)}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 17l5-5-5-5M15 12H3"/><path d="M12 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-6"/></svg>
          </button>
        </>}
        <div className={`status-pill status-pill--${connection}`} role="status" aria-live="polite">{statusLabel[connection]}</div>
      </div>
    </header>

    {showPairing && <section className="panel pairing-panel" aria-labelledby="pairing-title">
      <p className="eyebrow">PAREAMENTO SEGURO</p>
      <h2 id="pairing-title">Conectar à Normandy Desktop</h2>
      <p className="pairing-status" role="status" aria-live="polite">{statusMessage}</p>
      <p className="muted">Escaneie o convite QR temporário da Normandy Desktop ou cole o link HTTPS completo. O convite é de uso único e expira em 60 segundos.</p>
      <button className="button button--primary scan-button" type="button" disabled={busy} onClick={() => void scanQrCode()}>
        {busy ? 'Aguarde…' : 'Escanear QR Code'}
      </button>
      <p className="privacy-note">O Android solicitará permissão para usar a câmera. Nenhum QR será enviado até validar o link HTTPS Tailscale.</p>
      <p className="pair-divider">ou cole o link manualmente</p>
      <form className="pair-form" onSubmit={(event) => void pair(event)}>
        <label htmlFor="invitation-url">Link do convite QR</label>
        <input id="invitation-url" className="text-input" name="invitation-url" type="url" autoComplete="off" spellCheck={false} placeholder="https://…/pair#bootstrap=…" required />
        <button className="button button--primary" type="submit" disabled={busy}>{busy ? 'Pareando…' : 'Parear este dispositivo'}</button>
      </form>
      <p className="privacy-note">O token de sessão é guardado somente no Android Keystore e nunca é devolvido à interface web.</p>
    </section>}

    {showWorkspace && <>
      {workspaceScreen === 'projects' && <ProjectsScreen
        projects={projects}
        selectedKey={selectedKey}
        busy={busy || connection !== 'connected'}
        onOpenWorktree={openWorktree}
      />}
      {workspaceScreen === 'conversations' && activeProject && activeWorktree && <ConversationListScreen
        projectLabel={activeProject.label}
        worktreeLabel={activeWorktree.label}
        conversations={activeWorktree.conversations}
        modelOptions={activeModelOptions}
        selectedModel={selectedModel}
        modelSelectionIsManual={modelSelectionSource === 'manual'}
        selectedKey={selectedKey}
        busy={busy || connection !== 'connected'}
        creating={creatingSession}
        deletingKey={deletingKey}
        error={currentWorktreeActionState.error}
        status={currentWorktreeActionState.status}
        onBack={() => setWorkspaceScreen('projects')}
        onModelChange={changeModelFromPicker}
        onCreateConversation={(title) => void createConversation(title)}
        onDeleteConversation={deleteConversation}
        onSelectConversation={(target, model, isManual) => void selectConversation(target, model, isManual)}
      />}
      {workspaceScreen === 'conversations' && (!activeProject || !activeWorktree) && <ProjectsScreen
        projects={projects}
        selectedKey={selectedKey}
        busy={busy || connection !== 'connected'}
        onOpenWorktree={openWorktree}
      />}
      {workspaceScreen === 'chat' && context?.sessionId && <ChatScreen
        context={context}
        messages={currentChatState.messages}
        hasMore={currentChatState.historyHasMore}
        loading={currentChatState.historyLoading}
        sending={currentChatState.sending}
        error={currentChatState.error}
        pendingStatus={currentChatState.status}
        unknownSend={currentChatState.unknownSend}
        sessionExecuting={currentChatState.sessionExecuting}
        sessionActivity={currentChatState.sessionActivity}
        draft={currentChatState.draft}
        pendingRequestId={currentChatState.pendingRequestId}
        onBack={backToConversations}
        retryAfterUntil={currentChatState.retryAfterUntil}
        onRefresh={() => void refreshHistory()}
        onDraftChange={(draftText) => updateChatState(currentChatKey, { draft: draftText })}
        onSend={sendChatMessage}
        onRetryPending={checkPendingMessage}
      />}
      {workspaceScreen === 'chat' && !context?.sessionId && <p className="empty-state">Nenhuma conversa real foi selecionada.</p>}
    </>}

    {confirmForgetOpen && <div className="confirm-backdrop" role="presentation">
      <section className="confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="forget-title" aria-describedby="forget-description">
        <p className="eyebrow">SESSÃO LOCAL</p>
        <h2 id="forget-title">Encerrar sessão neste Android?</h2>
        <p id="forget-description">Isso remove somente a credencial guardada neste aparelho. O dispositivo continuará pareado no Desktop até ser revogado lá.</p>
        <div className="button-row">
          <button className="button button--quiet" type="button" disabled={busy} onClick={() => setConfirmForgetOpen(false)}>Cancelar</button>
          <button className="button button--danger" type="button" disabled={busy} onClick={() => { setConfirmForgetOpen(false); void forgetLocalSession(); }}>Encerrar sessão</button>
        </div>
      </section>
    </div>}

    <footer className="app-footer">O Mobile Bridge mantém o Desktop como autoridade. Projeto, worktree e conversa são selecionados independentemente neste dispositivo; destinos sem sessão não criam conversas.</footer>
  </main>;
}

const root = document.querySelector<HTMLDivElement>('#app');
if (!root) throw new Error('Raiz do Normandy Mobile ausente.');
createRoot(root).render(<App />);
