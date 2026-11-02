import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import { Activity, Bot, FolderKanban, History, Settings2, ShieldCheck, Sparkles } from 'lucide-react';
import { AssistantPanel } from './components/AssistantPanel';
import { ActivityPanel } from './components/ActivityPanel';
import { ChatPanel } from './components/ChatPanel';
import { ConnectionBadge } from './components/ConnectionBadge';
import { ProjectPanel } from './components/ProjectPanel';
import { InstructionsDialog } from './components/InstructionsDialog';
import { SettingsDialog } from './components/SettingsDialog';
import { openCode, personalProvidersWithConfiguredModels, zeroCostImageGenerators } from './services/opencode';
import type { ChatAttachment, ChatMessage, ConnectionState, OpenCodeRuntimeEvent, OpenCodeSession, PersonalProviderCatalogState, SessionActivity, SessionExecutionStatus } from './types';
import type { ImageGeneratorSelection, ModelSelection, Provider, ProviderAuthMethod } from './services/opencode';
import { executionStatusFromRuntimeEvent, executionStatusLabel, mergeSessionActivity } from './services/opencode-events';
import { appendAssistantDelta, dedupeRuntimeEvents, finalizeAssistantMessage } from './services/conversation';
import { modelSupportsAttachments, modelSupportsTextOutput, restoreHistoricalAttachments } from './services/attachments';
import { extractMirrorAutonomyDecision, extractMirrorObservation, mirrorComparisonPrompt, mirrorDecisionReason, mirrorGenerationPrompt, mirrorImageAttachment, mirrorImageDataUrl, mirrorObservationPrompt } from './services/personal-mirror';
import type { MirrorImagePreview, MirrorReadResult } from './types';

const MirrorDialog = lazy(() => import('./components/MirrorDialog').then((module) => ({ default: module.MirrorDialog })));

const sampleReportMessage: ChatMessage = {
  id: 'visual-test-only-ai-response',
  role: 'assistant',
  text: 'MENSAGEM FICTÍCIA DE TESTE VISUAL. Não é uma resposta real de IA nem pertence a uma sessão OpenCode.',
  time: 'teste',
};

const openAIIdentityPreviewProviders: Provider[] = [
  { id: 'openai', name: 'OpenAI', models: {} },
  { id: 'opencode-go', name: 'OpenCode Go', models: {} },
];

type ActivityPreviewMode = 'running' | 'failed' | 'completed';
const activityPreviewSession = 'ses_visual_preview';
const sessionActivityKey = (instance: 'project' | 'personal', sessionId: string) => `${instance}:${sessionId}`;

function makeActivityPreview(mode: ActivityPreviewMode): SessionActivity[] {
  const timestamp = Date.now();
  return [
    { id: 'tool:preview-read', sessionId: activityPreviewSession, kind: 'tool', title: 'Lendo arquivo', status: 'completed', timestamp: timestamp - 18_000, tool: 'read', filePath: 'src/App.tsx', detail: 'Operação concluída.' },
    { id: 'shell:preview-check', sessionId: activityPreviewSession, kind: 'shell', title: mode === 'failed' ? 'Verificação de tipos' : 'Executando testes', status: mode === 'running' ? 'running' : mode === 'failed' ? 'failed' : 'completed', timestamp: timestamp - 6_000, tool: 'bash', command: mode === 'failed' ? 'npm run typecheck' : 'npm test', detail: mode === 'failed' ? 'PRÉVIA: falha sintética para revisão visual.' : mode === 'completed' ? 'PRÉVIA: 16 testes aprovados.' : undefined },
  ];
}

function makeActivityPreviewMessages(mode: ActivityPreviewMode): ChatMessage[] {
  const prompt: ChatMessage = { id: 'msg_visual_user', role: 'user', text: 'PRÉVIA VISUAL: revisar o aplicativo e executar as verificações.', time: '09:40', final: true };
  const answer = mode === 'completed'
    ? '# Relatório de prévia\n\n- Arquivos revisados\n- Vitest aprovado (exemplo)\n\n```text\nPRÉVIA — resultado fictício\n```'
    : mode === 'failed'
      ? 'PRÉVIA VISUAL: a verificação falhou (exemplo).'
      : 'PRÉVIA VISUAL: Normandy está executando testes…';
  return [prompt, { id: 'msg_visual_assistant', role: 'assistant', text: answer, time: '09:41', final: mode !== 'running', streaming: mode === 'running' }];
}

function friendlyError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface CompletedConversationResponse {
  sessionId: string;
  userMessageId?: string;
  assistantMessageId?: string;
  text: string;
  attachments: ChatAttachment[];
}

interface SendOptions { imageGenerator?: ImageGeneratorSelection; runId?: string; }

function App() {
  const isReportVisualPreview = import.meta.env.DEV && new URLSearchParams(window.location.search).get('visual-test') === 'ai-report';
  const isReportDialogPreview = isReportVisualPreview && new URLSearchParams(window.location.search).get('report-dialog') === '1';
  const isOpenAIIdentityVisualPreview = import.meta.env.DEV && new URLSearchParams(window.location.search).get('visual-test') === 'openai-identity';
  const activityPreviewRequested = import.meta.env.DEV && new URLSearchParams(window.location.search).get('visual-test') === 'activity-monitor';
  const sessionMenuPreview = import.meta.env.DEV && new URLSearchParams(window.location.search).get('visual-test') === 'session-menu';
  const instructionsPreview = import.meta.env.DEV && new URLSearchParams(window.location.search).get('visual-test') === 'project-instructions';
  const personalityPreview = import.meta.env.DEV && new URLSearchParams(window.location.search).get('visual-test') === 'personal-personality';
  const activityPreviewMode: ActivityPreviewMode = activityPreviewRequested && ['running', 'failed', 'completed'].includes(new URLSearchParams(window.location.search).get('activity-state') ?? '')
    ? new URLSearchParams(window.location.search).get('activity-state') as ActivityPreviewMode
    : 'running';
  const isActivityVisualPreview = activityPreviewRequested;
  const [connection, setConnection] = useState<ConnectionState>(() => isActivityVisualPreview || sessionMenuPreview || instructionsPreview || personalityPreview ? 'web_preview' : 'checking');
  const [personalConnection, setPersonalConnection] = useState<ConnectionState>(() => isActivityVisualPreview || sessionMenuPreview || instructionsPreview || personalityPreview || isReportVisualPreview || isOpenAIIdentityVisualPreview ? 'web_preview' : 'checking');
  const [personalVersion, setPersonalVersion] = useState<string | null>(null);
  const [personalEndpoint, setPersonalEndpoint] = useState<string | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  const [project, setProject] = useState(() => isActivityVisualPreview || sessionMenuPreview || instructionsPreview ? 'C:\\Projetos\\exemplo-visual' : '');
  const [personalMode, setPersonalMode] = useState(() => !(isActivityVisualPreview || sessionMenuPreview || instructionsPreview || isOpenAIIdentityVisualPreview));
  const [sessions, setSessions] = useState<OpenCodeSession[]>(() => sessionMenuPreview ? [{ id: 'ses_visual_preview', title: 'Sessão de prévia do menu' }] : []);
  const [personalSessions, setPersonalSessions] = useState<OpenCodeSession[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(() => isActivityVisualPreview ? activityPreviewSession : null);
  const [messages, setMessages] = useState<ChatMessage[]>(() => isActivityVisualPreview ? makeActivityPreviewMessages(activityPreviewMode) : isReportVisualPreview ? [sampleReportMessage] : []);
  const [sending, setSending] = useState(() => isActivityVisualPreview && activityPreviewMode === 'running');
  const [canAbortSession, setCanAbortSession] = useState(false);
  const [error, setError] = useState<string | null>(() => isActivityVisualPreview && activityPreviewMode === 'failed' ? 'PRÉVIA VISUAL — erro sintético de teste.' : null);
  const [serverEndpoint, setServerEndpoint] = useState<string | null>(null);
  const [otherOpenCodeInstance, setOtherOpenCodeInstance] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(isOpenAIIdentityVisualPreview);
  const [projectInstructionsOpen, setProjectInstructionsOpen] = useState(false);
  const [personalityOpen, setPersonalityOpen] = useState(personalityPreview);
  const [mirrorOpen, setMirrorOpen] = useState(false);
  const [mirrorLoading, setMirrorLoading] = useState(false);
  const [mirrorLoadError, setMirrorLoadError] = useState<string | null>(null);
  const [mirrorAutomationNotice, setMirrorAutomationNotice] = useState<string | null>(null);
  const [mirrorState, setMirrorState] = useState<MirrorReadResult | null>(null);
  const [mirrorPortraitDataUrl, setMirrorPortraitDataUrl] = useState<string | null>(null);
  const [providers, setProviders] = useState<Provider[]>(() => isOpenAIIdentityVisualPreview ? openAIIdentityPreviewProviders : []);
  const [personalProviders, setPersonalProviders] = useState<Provider[]>([]);
  const [personalConnectedProviders, setPersonalConnectedProviders] = useState<string[]>([]);
  const [personalProviderAuthMethods, setPersonalProviderAuthMethods] = useState<Record<string, ProviderAuthMethod[]>>({});
  const [personalImageGenerators, setPersonalImageGenerators] = useState<ImageGeneratorSelection[]>([]);
  const [personalNvidiaCatalog, setPersonalNvidiaCatalog] = useState<PersonalProviderCatalogState>({ connected: false, registryModelIds: [], configuredModelIds: [] });
  const [connectedProviders, setConnectedProviders] = useState<string[]>(() => isOpenAIIdentityVisualPreview ? ['openai', 'opencode-go'] : []);
  const [providerAuthMethods, setProviderAuthMethods] = useState<Record<string, ProviderAuthMethod[]>>((): Record<string, ProviderAuthMethod[]> => isOpenAIIdentityVisualPreview
    ? { openai: [{ type: 'oauth', label: 'ChatGPT Pro/Plus (browser)' }] as ProviderAuthMethod[] }
    : {});
  const [defaultModel, setDefaultModel] = useState<ModelSelection | null>(null);
  const [personalDefaultModel, setPersonalDefaultModel] = useState<ModelSelection | null>(null);
  const [selectedModels, setSelectedModels] = useState<Record<string, ModelSelection>>({});
  const [personalSelectedModels, setPersonalSelectedModels] = useState<Record<string, ModelSelection>>({});
  const [activitiesBySession, setActivitiesBySession] = useState<Record<string, SessionActivity[]>>((): Record<string, SessionActivity[]> => isActivityVisualPreview ? { [sessionActivityKey('project', activityPreviewSession)]: makeActivityPreview(activityPreviewMode) } : {});
  const [executionStatus, setExecutionStatus] = useState<SessionExecutionStatus>(() => isActivityVisualPreview ? activityPreviewMode === 'running' ? 'testing' : activityPreviewMode : 'idle');
  const [permissionBusyId, setPermissionBusyId] = useState<string | null>(null);
  const activeSessionRef = useRef<string | null>(null);
  const activeInstanceRef = useRef<'project' | 'personal'>('personal');
  const cancelRequestedSessionsRef = useRef<Set<string>>(new Set());
  const cancelledSessionsRef = useRef<Set<string>>(new Set());
  const failedSessionsRef = useRef<Set<string>>(new Set());
  const sessionFailureMessagesRef = useRef<Map<string, string>>(new Map());
  const inFlightSessionsRef = useRef<Set<string>>(new Set());
  const abortRequestsRef = useRef<Map<string, Promise<boolean>>>(new Map());
  const rememberRuntimeEventRef = useRef(dedupeRuntimeEvents());
  const textStreamSourceByMessageRef = useRef<Map<string, string>>(new Map());
  const eventListenerReadyRef = useRef<Promise<void>>(Promise.resolve());
  const selectedModel = personalMode
    ? sessionId ? personalSelectedModels[sessionId] ?? personalDefaultModel : personalDefaultModel
    : sessionId ? selectedModels[sessionId] ?? defaultModel : defaultModel;

  useEffect(() => { activeSessionRef.current = sessionId; activeInstanceRef.current = personalMode ? 'personal' : 'project'; }, [sessionId, personalMode]);

  useEffect(() => {
    if (isActivityVisualPreview || sessionMenuPreview || instructionsPreview || personalityPreview) return;
    if (!isTauri()) return;
    let cancelled = false;
    const listener = listen<OpenCodeRuntimeEvent>('opencode-runtime-event', ({ payload }) => {
      if ((payload.instance ?? 'project') !== activeInstanceRef.current) return;
      const eventKey = `${payload.instance ?? 'project'}:${payload.eventId}`;
      if (!rememberRuntimeEventRef.current(eventKey)) return;
      if (payload.eventType === 'session.idle'
        && (cancelRequestedSessionsRef.current.has(payload.sessionId) || cancelledSessionsRef.current.has(payload.sessionId) || failedSessionsRef.current.has(payload.sessionId))) return;
      if (payload.eventType === 'session.next.text.started') {
        failedSessionsRef.current.delete(payload.sessionId);
        sessionFailureMessagesRef.current.delete(payload.sessionId);
      }
      const status = executionStatusFromRuntimeEvent(payload);
      if (status && payload.sessionId === activeSessionRef.current) setExecutionStatus(status);
      if (payload.activityId) {
        setActivitiesBySession((current) => ({
          ...current,
          [sessionActivityKey(payload.instance ?? 'project', payload.sessionId)]: mergeSessionActivity(current[sessionActivityKey(payload.instance ?? 'project', payload.sessionId)] ?? [], payload, payload.sessionId),
        }));
      }
      if (payload.textDelta && payload.assistantMessageId && payload.sessionId === activeSessionRef.current) {
        const messageKey = `${payload.instance ?? 'project'}:${payload.sessionId}:${payload.assistantMessageId}`;
        const source = textStreamSourceByMessageRef.current.get(messageKey);
        if (source && source !== payload.eventType) return;
        textStreamSourceByMessageRef.current.set(messageKey, payload.eventType);
        const time = new Date(payload.eventTimestamp ?? Date.now()).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
        setMessages((current) => appendAssistantDelta(current, payload, time, activeSessionRef.current ?? undefined));
      }
      if (payload.eventType === 'session.idle' && payload.sessionId === activeSessionRef.current) {
        setCanAbortSession(false);
        setMessages((current) => current.map((message) => message.role === 'assistant' && message.streaming ? { ...message, streaming: false, final: true } : message));
        for (const key of textStreamSourceByMessageRef.current.keys()) {
          if (key.startsWith(`${payload.instance ?? 'project'}:${payload.sessionId}:`)) textStreamSourceByMessageRef.current.delete(key);
        }
      }
      if (payload.eventType === 'session.error' && payload.sessionId === activeSessionRef.current) {
        if (payload.activityStatus === 'cancelled') {
          setCanAbortSession(false);
          cancelledSessionsRef.current.add(payload.sessionId);
          setExecutionStatus('cancelled');
          setError(null);
          setMessages((current) => current.map((message) => message.streaming ? { ...message, streaming: false, final: false } : message));
        } else {
          failedSessionsRef.current.add(payload.sessionId);
          sessionFailureMessagesRef.current.set(payload.sessionId, payload.detail ?? 'O OpenCode informou uma falha nesta sessão.');
          setExecutionStatus('failed');
          setError(sessionFailureMessagesRef.current.get(payload.sessionId) ?? 'O OpenCode informou uma falha nesta sessão.');
        }
      }
    });
    eventListenerReadyRef.current = listener.then((unlisten) => {
      if (cancelled) unlisten();
    }).catch((reason: unknown) => {
      if (!cancelled) setError(friendlyError(reason));
    });
    return () => {
      cancelled = true;
      void listener.then((unlisten) => unlisten());
    };
  }, []);

  const refreshProviders = useCallback(async (): Promise<string[]> => {
    if (!isTauri()) return [];
    try {
      const [catalog, configured, authMethods] = await Promise.all([openCode.providers(), openCode.refreshProviders(), openCode.providerAuth()]);
      setConnectedProviders(catalog.connected);
      setProviderAuthMethods(authMethods as Record<string, ProviderAuthMethod[]>);
      const allowed = new Set(catalog.connected);
      const configuredById = new Map(configured.providers.map((provider) => [provider.id, provider]));
      const relevant = new Set(['openai', 'opencode', 'opencode-go', ...allowed]);
      setProviders(catalog.all.filter((provider) => relevant.has(provider.id)).map((provider) => ({ ...provider, models: allowed.has(provider.id) ? configuredById.get(provider.id)?.models ?? provider.models : {} })));
      return catalog.connected;
    } catch (reason) { setError(friendlyError(reason)); throw reason; }
  }, []);

  const refreshPersonalProviders = useCallback(async (): Promise<string[]> => {
    if (!isTauri()) return [];
    const activePersonalSession = activeInstanceRef.current === 'personal' ? activeSessionRef.current : null;
    if (activePersonalSession && inFlightSessionsRef.current.has(activePersonalSession)) {
      throw new Error('Aguarde o envio pessoal terminar antes de atualizar a configuração de provedores.');
    }
    const catalog = await openCode.personalProviders();
    const authMethods = await openCode.personalProviderAuth();
    const configured = await openCode.personalRefreshProviders();
    setPersonalConnectedProviders(catalog.connected);
    setPersonalProviderAuthMethods(authMethods as Record<string, ProviderAuthMethod[]>);
    const personalCatalog = personalProvidersWithConfiguredModels(catalog, configured);
    setPersonalProviders(personalCatalog);
    setPersonalImageGenerators(zeroCostImageGenerators(personalCatalog, catalog.connected));
    const nvidiaRegistry = catalog.all.find((provider) => provider.id === 'nvidia');
    const nvidiaConfigured = configured.providers.find((provider) => provider.id === 'nvidia');
    setPersonalNvidiaCatalog({
      connected: catalog.connected.includes('nvidia'),
      registryModelIds: Object.keys(nvidiaRegistry?.models ?? {}),
      configuredModelIds: Object.keys(nvidiaConfigured?.models ?? {}),
    });
    setPersonalConnection(catalog.connected.length > 0 ? 'connected' : 'disconnected');
    if (activePersonalSession) await openCode.personalWatchSession(activePersonalSession).catch(() => undefined);
    return catalog.connected;
  }, []);

  const checkPersonalConnection = useCallback(async () => {
    if (!isTauri()) { setPersonalConnection('web_preview'); return; }
    setPersonalConnection('checking');
    try {
      const health = await openCode.personalHealth();
      setPersonalVersion(health.version);
      setPersonalEndpoint(health.endpoint);
      const connected = await refreshPersonalProviders();
      setPersonalConnection(connected.length > 0 ? 'connected' : 'disconnected');
    } catch (reason) {
      setPersonalConnection('error');
      setError(friendlyError(reason));
    }
  }, [refreshPersonalProviders]);

  const refreshPersonalSessions = useCallback(async () => {
    if (!isTauri()) return;
    try { setPersonalSessions(await openCode.personalSessions()); }
    catch (reason) { setPersonalSessions([]); setError(friendlyError(reason)); }
  }, []);

  const refreshMirrorState = useCallback(async (): Promise<MirrorReadResult> => {
    const result = await openCode.readPersonalMirror();
    const portrait = result.memory.currentPortrait.mirrored
      ? result.currentPortraitDataUrl
      : await mirrorImageDataUrl(result.currentPortraitDataUrl);
    setMirrorState(result);
    setMirrorPortraitDataUrl(portrait);
    return result;
  }, []);

  async function openPersonalMirror() {
    if (!personalMode) { setError('O Espelho está disponível somente na Conversa livre.'); return; }
    if (sending) { setError('Aguarde a execução atual terminar antes de abrir o Espelho.'); return; }
    setMirrorOpen(true); setMirrorLoading(true); setMirrorLoadError(null);
    try { await refreshMirrorState(); }
    catch (reason) { setMirrorLoadError(friendlyError(reason)); }
    finally { setMirrorLoading(false); }
  }

  async function saveMirrorPortrait(portrait: MirrorImagePreview) {
    const image = await mirrorImageAttachment(portrait.dataUrl, portrait.filename);
    const result = await openCode.setPersonalMirrorPortrait(image);
    setMirrorState(result);
    setMirrorPortraitDataUrl(result.currentPortraitDataUrl);
  }

  async function setMirrorAutonomy(enabled: boolean, generator?: { providerId: string; modelId: string } | null) {
    const selectedGenerator = generator
      ? personalImageGenerators.find((item) => item.providerID === generator.providerId && item.modelID === generator.modelId)
      : null;
    if (enabled && !selectedGenerator) throw new Error('O gerador selecionado não está no catálogo pessoal verificado. Atualize o catálogo e tente novamente.');
    const result = await openCode.setPersonalMirrorAutonomy(enabled, selectedGenerator);
    setMirrorState(result);
    setMirrorPortraitDataUrl(result.memory.currentPortrait.mirrored
      ? result.currentPortraitDataUrl
      : await mirrorImageDataUrl(result.currentPortraitDataUrl));
  }

  async function restoreMirrorPortrait(versionId: string) {
    const result = await openCode.restorePersonalMirrorPortrait(versionId);
    setMirrorState(result);
    const portrait = result.memory.currentPortrait.mirrored
      ? result.currentPortraitDataUrl
      : await mirrorImageDataUrl(result.currentPortraitDataUrl);
    setMirrorPortraitDataUrl(portrait);
  }

  async function reflectInMirror(portraitDataUrl: string, portraitVersionId: string) {
    setMirrorAutomationNotice(null);
    if (!selectedModel || !modelSupportsAttachments(selectedModel.providerID, selectedModel.modelID, personalProviders, true) || !modelSupportsTextOutput(selectedModel.providerID, selectedModel.modelID, personalProviders)) {
      throw new Error('O modelo pessoal selecionado precisa confirmar entrada de imagem e saída de texto. Nenhuma análise visual foi enviada.');
    }
    const portrait = await mirrorImageAttachment(portraitDataUrl, 'retrato-espelho.png');
    let persistenceError: string | null = null;
    let responseCompleted = false;
    const sent = await sendMessage(mirrorObservationPrompt(), [portrait], async (response) => {
      responseCompleted = true;
      if (!response.userMessageId || !response.assistantMessageId) {
        persistenceError = 'A resposta real chegou, mas o OpenCode não retornou os IDs das mensagens; a reflexão não foi registrada.';
        return;
      }
      const fields = extractMirrorObservation(response.text);
      let saved: MirrorReadResult;
      try {
        saved = await openCode.savePersonalMirrorObservation({
          portraitVersionId,
          sessionId: response.sessionId,
          userMessageId: response.userMessageId,
          assistantMessageId: response.assistantMessageId,
          ...fields,
        }, portrait);
        setMirrorState(saved);
        const mirrored = saved.memory.currentPortrait.mirrored
          ? saved.currentPortraitDataUrl
          : await mirrorImageDataUrl(saved.currentPortraitDataUrl);
        setMirrorPortraitDataUrl(mirrored);
      } catch (reason) {
        persistenceError = friendlyError(reason);
        return;
      }
      try {
        if (saved.memory.autonomyEnabled && fields.aestheticDecision === 'experiment') {
          if (personalImageGenerators.length === 0) {
            setMirrorAutomationNotice('A Normandy preferiu experimentar uma mudança, mas não há gerador visual de custo zero conectado e configurado no perfil pessoal. Nenhuma imagem foi gerada ou alterada.');
          } else if (!fields.changesToTry.trim()) {
            setMirrorAutomationNotice('A Normandy decidiu experimentar, mas não identificou uma mudança concreta na reflexão. Nenhum prompt de geração foi executado.');
          } else if (!selectedModel || !modelSupportsAttachments(selectedModel.providerID, selectedModel.modelID, personalProviders, true) || !modelSupportsTextOutput(selectedModel.providerID, selectedModel.modelID, personalProviders)) {
            setMirrorAutomationNotice('A Normandy preferiu experimentar uma mudança, mas o modelo comparador não confirma entrada de imagem e saída de texto. Nenhuma imagem foi gerada ou alterada.');
          } else {
            const run = await openCode.beginPersonalMirrorAutonomy(portraitVersionId);
            const generator = personalImageGenerators.find((item) => item.providerID === run.generator.providerId && item.modelID === run.generator.modelId);
            if (!generator) {
              await openCode.finishPersonalMirrorAutonomy(run.runId).catch(() => false);
              throw new Error('O catálogo do gerador mudou; nenhuma imagem foi gerada. Atualize os provedores pessoais.');
            }
            setMirrorAutomationNotice(`Experiência estética iniciada pelo modelo visual NVIDIA de custo zero no catálogo: ${generator.providerID}/${generator.modelID}. No final, o modelo comparador decidirá entre adotar e manter o retrato atual.`);
            await runAestheticExperiment(run.runId, portraitVersionId, portraitDataUrl, fields.changesToTry, generator);
          }
        } else if (fields.aestheticDecision === 'maintain') {
          setMirrorAutomationNotice('A Normandy decidiu manter o visual atual; nenhuma geração foi feita.');
        } else if (saved.memory.autonomyEnabled && fields.aestheticDecision === 'undetermined') {
            setMirrorAutomationNotice('A resposta não trouxe uma decisão estética reconhecível. Nenhuma geração foi feita.');
        }
      } catch (reason) {
        setMirrorAutomationNotice(`A reflexão foi registrada, mas a experiência estética não pôde ser concluída: ${friendlyError(reason)}`);
      }
    });
    if (!sent) throw new Error(persistenceError ?? 'A observação não foi concluída; nenhuma reflexão foi registrada.');
    if (!responseCompleted) throw new Error('A observação foi cancelada; nenhuma reflexão foi registrada.');
    if (persistenceError) throw new Error(`A resposta foi recebida, mas não foi possível registrar a reflexão: ${persistenceError}`);
  }

  async function runAestheticExperiment(
    runId: string,
    portraitVersionId: string,
    portraitDataUrl: string,
    changesToTry: string,
    generator: ImageGeneratorSelection,
  ) {
    try {
      if (!selectedModel || !modelSupportsAttachments(selectedModel.providerID, selectedModel.modelID, personalProviders, true) || !modelSupportsTextOutput(selectedModel.providerID, selectedModel.modelID, personalProviders)) {
        setMirrorAutomationNotice('A autonomia estética ficou pendente: selecione um comparador que aceite imagens e produza texto; nenhum gerador foi chamado.');
        return;
      }
      const generationInput = await mirrorImageAttachment(portraitDataUrl, 'atual-espelho.png', 'current');
      let generationResult: CompletedConversationResponse | null = null;
      const generationSent = await sendMessage(
        mirrorGenerationPrompt(changesToTry),
        [generationInput],
        async (result) => { generationResult = result; },
        { imageGenerator: generator, runId },
      );
      if (!generationSent || !generationResult) {
        setMirrorAutomationNotice('A geração foi cancelada ou falhou; o retrato atual foi preservado.');
        return;
      }
      const generated = generationResult as CompletedConversationResponse;
      if (!generated.userMessageId || !generated.assistantMessageId) {
        throw new Error('O gerador não retornou identificadores reais de mensagem; o retrato não será alterado.');
      }
      const generatedImages = generated.attachments.filter((item) => item.mime.startsWith('image/') && item.dataUrl);
      if (generatedImages.length !== 1) {
        throw new Error('O gerador não retornou exatamente uma imagem real utilizável; o retrato não será alterado.');
      }
      const generatedOutput = generatedImages[0]!;
      const generatedMirrorDataUrl = await mirrorImageDataUrl(generatedOutput.dataUrl);
      const comparisonCurrent = await mirrorImageAttachment(portraitDataUrl, 'atual-espelho.png', 'current');
      const comparisonGenerated = await mirrorImageAttachment(generatedMirrorDataUrl, 'objetivo-espelho.png', 'target');
      let comparisonResult: CompletedConversationResponse | null = null;
      const comparisonSent = await sendMessage(mirrorComparisonPrompt(), [comparisonCurrent, comparisonGenerated], async (result) => {
        comparisonResult = result;
      });
      if (!comparisonSent || !comparisonResult) {
        setMirrorAutomationNotice('A comparação foi cancelada ou falhou; o retrato atual foi preservado.');
        return;
      }
      const compared = comparisonResult as CompletedConversationResponse;
      if (!compared.userMessageId || !compared.assistantMessageId) {
        throw new Error('A comparação não retornou identificadores reais; o retrato atual foi preservado.');
      }
      const decision = extractMirrorAutonomyDecision(compared.text);
      if (decision === 'undetermined') {
        setMirrorAutomationNotice('A resposta comparativa não contém uma decisão explícita válida. O retrato atual foi preservado.');
        return;
      }
      const result = await openCode.applyPersonalMirrorGeneratedPortrait({
        runId,
        portraitVersionId,
        generator: {
          providerId: generator.providerID,
          modelId: generator.modelID,
          providerName: generator.providerName,
          modelName: generator.modelName,
        },
        generationSessionId: generated.sessionId,
        generationUserMessageId: generated.userMessageId,
        generationAssistantMessageId: generated.assistantMessageId,
        comparisonSessionId: compared.sessionId,
        comparisonUserMessageId: compared.userMessageId,
        comparisonAssistantMessageId: compared.assistantMessageId,
        comparisonText: compared.text,
        decision,
        decisionReason: mirrorDecisionReason(compared.text),
      }, generatedOutput, comparisonCurrent, comparisonGenerated);
      setMirrorState(result);
      setMirrorPortraitDataUrl(result.currentPortraitDataUrl);
      setMirrorAutomationNotice(decision === 'adopt_generated'
        ? `A Normandy escolheu e aplicou a versão ${result.memory.currentPortrait.versionId}. A justificativa real está na resposta de comparação da conversa.`
        : 'A Normandy comparou as duas imagens, preferiu manter o retrato atual e arquivou a proposta não escolhida. A justificativa real está na conversa.');
    } finally {
      await openCode.finishPersonalMirrorAutonomy(runId).catch(() => false);
      try { await refreshMirrorState(); }
      catch (reason) { setMirrorAutomationNotice(`Não foi possível atualizar o estado do Espelho: ${friendlyError(reason)}`); }
    }
  }

  const checkConnection = useCallback(async (showChecking = true, startIfMissing = true) => {
    if (!isTauri()) {
      setVersion(null);
      setServerEndpoint(null);
      setOtherOpenCodeInstance(false);
      setConnection('web_preview');
      setError('Prévia web: integração OpenCode e recursos nativos ficam disponíveis na janela Normandy Desktop.');
      return;
    }
    if (showChecking) setConnection('checking');
    setError(null);
    try {
      const health = await openCode.health(startIfMissing);
      setVersion(health.version); setServerEndpoint(health.endpoint); setOtherOpenCodeInstance(health.otherInstanceDetected); setConnection(health.healthy ? 'connected' : 'error');
      await refreshProviders();
    } catch (reason) { setServerEndpoint(null); setOtherOpenCodeInstance(false); setConnection('disconnected'); setError(friendlyError(reason)); }
  }, [refreshProviders]);

  const refreshSessions = useCallback(async (directory: string) => {
    if (!isTauri()) {
      setError('A consulta de sessões requer a janela nativa Normandy Desktop.');
      return;
    }
    try { setSessions(await openCode.sessions(directory)); }
    catch (reason) { setSessions([]); setError(friendlyError(reason)); }
  }, []);

  useEffect(() => {
    if (isActivityVisualPreview || sessionMenuPreview || instructionsPreview || personalityPreview) return;
    let checking = false;
    let mounted = true;
    const refreshHealth = async (showChecking: boolean) => {
      if (checking || !mounted) return;
      checking = true;
      await checkConnection(showChecking, showChecking);
      checking = false;
    };
    void refreshHealth(true);
    const timer = window.setInterval(() => { void refreshHealth(false); }, 15000);
    return () => { mounted = false; window.clearInterval(timer); };
  }, [checkConnection, isActivityVisualPreview]);
  useEffect(() => { if (!personalMode && project && connection === 'connected') void refreshSessions(project); }, [project, connection, refreshSessions, personalMode]);
  useEffect(() => {
    if (!personalMode || !isTauri() || personalityPreview || instructionsPreview || sessionMenuPreview || isActivityVisualPreview) return;
    let active = true;
    void checkPersonalConnection().then(() => { if (active) void refreshPersonalSessions(); });
    void refreshMirrorState().catch((reason: unknown) => { if (active) setMirrorLoadError(friendlyError(reason)); });
    return () => { active = false; };
  }, [personalMode, checkPersonalConnection, refreshPersonalSessions, refreshMirrorState, personalityPreview, instructionsPreview, sessionMenuPreview, isActivityVisualPreview]);
  useEffect(() => () => {
    const activeId = activeSessionRef.current;
    if (activeId) {
      if (personalMode) void openCode.personalUnwatchSession(activeId).catch(() => undefined);
      else if (project) void openCode.unwatchSession(project, activeId).catch(() => undefined);
    }
  }, [project, personalMode]);

  async function chooseProject() {
    if (sending) { setError('Aguarde a execução atual terminar ou cancele-a antes de trocar de projeto.'); return; }
    if (!isTauri()) {
      setError('A seleção de pastas requer a janela nativa Normandy Desktop.');
      return;
    }
    const selected = await open({ directory: true, multiple: false, title: 'Selecione a pasta do projeto' });
    if (typeof selected === 'string') {
      if (sessionId) void openCode.unwatchSession(project, sessionId).catch(() => undefined);
      activeSessionRef.current = null;
      setProject(selected); setPersonalMode(false); setSessionId(null); setMessages([]); setExecutionStatus('idle'); setError(null);
    }
  }

  function enterPersonalMode() {
    if (personalMode) return;
    if (sending) { setError('Aguarde a execução atual terminar ou cancele-a antes de trocar de modo.'); return; }
    if (sessionId) void (personalMode ? openCode.personalUnwatchSession(sessionId) : project ? openCode.unwatchSession(project, sessionId) : Promise.resolve()).catch(() => undefined);
    activeSessionRef.current = null;
    setPersonalMode(true); setSessionId(null); setMessages([]); setExecutionStatus('idle'); setError(null);
  }

  function enterProjectMode() {
    if (sending) { setError('Aguarde a execução atual terminar ou cancele-a antes de trocar de modo.'); return; }
    if (personalMode && sessionId) void openCode.personalUnwatchSession(sessionId).catch(() => undefined);
    activeSessionRef.current = null;
    setPersonalMode(false); setSessionId(null); setMessages([]); setExecutionStatus('idle'); setError(null);
    if (!project) void chooseProject();
  }

  function openPersonalityEditor() {
    if (sending) { setError('Aguarde a execução pessoal terminar antes de alterar a personalidade.'); return; }
    setSettingsOpen(false);
    setPersonalityOpen(true);
  }

  async function loadSession(id: string) {
    if (!isTauri()) return;
    if (sending && activeSessionRef.current !== id) { setError('Aguarde a execução atual terminar ou cancele-a antes de trocar de sessão.'); return; }
    const previousSessionId = activeSessionRef.current;
    if (previousSessionId && previousSessionId !== id) {
      if (personalMode) void openCode.personalUnwatchSession(previousSessionId).catch(() => undefined);
      else if (project) void openCode.unwatchSession(project, previousSessionId).catch(() => undefined);
    }
    activeSessionRef.current = id;
    activeInstanceRef.current = personalMode ? 'personal' : 'project';
    setSessionId(id); setMessages([]); setError(null);
    if (!personalMode && !project) return;
    try {
      await eventListenerReadyRef.current;
      const [history, activityHistory] = await Promise.all(personalMode
        ? [openCode.personalMessages(id), openCode.personalActivityHistory(id)]
        : [openCode.messages(project, id), openCode.activityHistory(project, id)]);
      if (activeSessionRef.current !== id) return;
      const lastModelMessage = [...history].reverse().find((entry) => {
        if (!entry || typeof entry !== 'object') return false;
        const model = (entry as { info?: { model?: { providerID?: string; modelID?: string } } }).info?.model;
        return Boolean(model?.providerID && model.modelID);
      }) as { info?: { model?: { providerID?: string; modelID?: string; variant?: string } } } | undefined;
      const restoredModel = lastModelMessage?.info?.model;
      if (restoredModel?.providerID && restoredModel.modelID) {
        const selection = { providerID: restoredModel.providerID, modelID: restoredModel.modelID, ...(restoredModel.variant ? { variant: restoredModel.variant } : {}) };
        if (personalMode) setPersonalSelectedModels((current) => ({ ...current, [id]: selection }));
        else setSelectedModels((current) => ({ ...current, [id]: selection }));
      }
      const loaded = history.flatMap((entry, index): ChatMessage[] => {
        if (!entry || typeof entry !== 'object') return [];
        const message = entry as { info?: { id?: string; role?: string; time?: { created?: number } }; parts?: Array<{ type?: string; text?: string }>; attachments?: unknown[] };
        const text = message.parts?.filter((part) => part.type === 'text').map((part) => part.text ?? '').join('\n') ?? '';
        if (!text.trim() || (message.info?.role !== 'user' && message.info?.role !== 'assistant')) return [];
        return [{
          id: message.info.id ?? `${id}-${index}`,
          role: message.info.role,
          text,
          attachments: restoreHistoricalAttachments(message.attachments),
          time: message.info.time?.created ? new Date(message.info.time.created).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '',
          final: true,
        }];
      });
      setMessages(loaded);
      const activityKey = sessionActivityKey(personalMode ? 'personal' : 'project', id);
      setActivitiesBySession((current) => ({ ...current, [activityKey]: activityHistory.reduce<SessionActivity[]>((items, event) => mergeSessionActivity(items, event, id), []) }));
      setExecutionStatus('idle');
      if (personalMode) await openCode.personalWatchSession(id);
      else await openCode.watchSession(project, id);
    } catch (reason) { setError(friendlyError(reason)); }
  }

  async function renameSession(id: string, title: string) {
    if ((!personalMode && !project) || !isTauri()) throw new Error('Renomear sessões requer a janela nativa e um espaço válido.');
    const normalized = title.trim();
    if (!normalized) throw new Error('Informe um título para a sessão.');
    if (personalMode) { await openCode.personalRenameSession(id, normalized); await refreshPersonalSessions(); }
    else { await openCode.renameSession(project, id, normalized); await refreshSessions(project); }
  }

  async function createPersonalSession() {
    if (!isTauri() || !personalMode) return;
    if (sending) { setError('Aguarde a execução atual terminar antes de criar outra sessão.'); return; }
    try {
      const created = await openCode.personalCreateSession();
      await refreshPersonalSessions();
      await loadSession(created.id);
    } catch (reason) { setError(friendlyError(reason)); }
  }

  async function deleteSession(id: string) {
    if ((!personalMode && !project) || !isTauri()) throw new Error('Excluir sessões requer a janela nativa e um espaço válido.');
    if (sending && activeSessionRef.current === id) throw new Error('Cancele ou aguarde a execução desta sessão antes de excluí-la.');
    const deleted = personalMode ? await openCode.personalDeleteSession(id) : await openCode.deleteSession(project, id);
    if (!deleted) throw new Error('O OpenCode não confirmou a exclusão da sessão.');
    if (activeSessionRef.current === id) {
      if (personalMode) await openCode.personalUnwatchSession(id).catch(() => undefined);
      else await openCode.unwatchSession(project, id).catch(() => undefined);
      activeSessionRef.current = null;
      setSessionId(null);
      setMessages([]);
      setCanAbortSession(false);
      setExecutionStatus('idle');
    }
    if (personalMode) await refreshPersonalSessions();
    else await refreshSessions(project);
  }

  function isSessionRunning(id: string) {
    return (sending && activeSessionRef.current === id)
      || (activitiesBySession[sessionActivityKey(personalMode ? 'personal' : 'project', id)] ?? []).some((activity) => activity.status === 'running' || activity.status === 'awaiting_authorization');
  }

  async function sendMessage(
    text: string,
    attachments: ChatAttachment[],
    onCompleted?: (response: CompletedConversationResponse) => Promise<void>,
    options: SendOptions = {},
  ): Promise<boolean> {
    const requestModel: ModelSelection | null = options.imageGenerator
      ? { providerID: options.imageGenerator.providerID, modelID: options.imageGenerator.modelID }
      : selectedModel;
    if (!personalMode && !project) { setError('Selecione uma pasta de projeto antes de conversar.'); return false; }
    if (personalMode && (personalConnection !== 'connected' || personalConnectedProviders.length === 0)) { setError('Conecte um provedor no perfil pessoal antes de enviar. As credenciais dos projetos não são compartilhadas.'); return false; }
    if (personalMode) {
      const modelConfigured = requestModel && personalProviders.some((provider) => provider.id === requestModel.providerID && Object.prototype.hasOwnProperty.call(provider.models ?? {}, requestModel.modelID));
      const generatorAllowed = !options.imageGenerator || personalImageGenerators.some((candidate) => candidate.providerID === options.imageGenerator?.providerID && candidate.modelID === options.imageGenerator?.modelID);
      if (!modelConfigured || !generatorAllowed) {
        setError('O modelo solicitado não está configurado no perfil pessoal. A autonomia só usa geradores NVIDIA com custo zero confirmado pelo catálogo.');
        return false;
      }
    }
    if (personalMode && attachments.some((attachment) => attachment.mime.startsWith('image/'))
      && (!requestModel || !modelSupportsAttachments(requestModel.providerID, requestModel.modelID, personalProviders, true))) {
      setError('O modelo pessoal selecionado não confirma suporte visual. Nenhuma análise do retrato foi enviada.');
      return false;
    }
    setError(null); setSending(true);
    setExecutionStatus('preparing');
    let activeSession = activeSessionRef.current;
    try {
      await eventListenerReadyRef.current;
      if (!activeSession) {
        const created = personalMode ? await openCode.personalCreateSession() : await openCode.createSession(project);
        activeSession = created.id;
        activeSessionRef.current = created.id;
        setSessionId(created.id);
        setActivitiesBySession((current) => ({ ...current, [sessionActivityKey(personalMode ? 'personal' : 'project', created.id)]: [] }));
      }
      sessionFailureMessagesRef.current.delete(activeSession);
      if (personalMode) await openCode.personalWatchSession(activeSession);
      else await openCode.watchSession(project, activeSession);
      const userMessage: ChatMessage = { id: crypto.randomUUID(), role: 'user', text, attachments, time: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }), final: true };
      setMessages((current) => [...current, userMessage]);
      inFlightSessionsRef.current.add(activeSession);
      setCanAbortSession(true);
      setExecutionStatus('waiting_model');
      const response = personalMode
        ? options.imageGenerator
          ? attachments.length === 1
            ? await openCode.generatePersonalMirrorImage(options.runId ?? '', activeSession, options.imageGenerator, text, attachments[0]!)
            : (() => { throw new Error('A geração de retrato requer uma imagem de entrada.'); })()
          : await openCode.personalSend(activeSession, text, requestModel, attachments)
        : await openCode.send(project, activeSession, text, selectedModel, attachments);
      const data = response as { info?: { id?: string; parentID?: string; sessionID?: string }; parts?: Array<{ type?: string; text?: string }>; attachments?: unknown };
      const receivedSessionId = data.info?.sessionID ?? activeSession;
      if (cancelledSessionsRef.current.delete(activeSession)) {
        cancelRequestedSessionsRef.current.delete(activeSession);
        setExecutionStatus('cancelled');
        return true;
      }
      if (failedSessionsRef.current.has(activeSession)) {
        throw new Error(sessionFailureMessagesRef.current.get(activeSession) ?? 'O OpenCode encerrou a execução com erro.');
      }
      const ownsVisibleConversation = activeSessionRef.current === receivedSessionId;
      if (receivedSessionId && ownsVisibleConversation) setSessionId(receivedSessionId);
      const reply = data.parts?.filter((part) => part.type === 'text').map((part) => part.text ?? '').join('\n') ?? '';
      const responseAttachments = restoreHistoricalAttachments(data.attachments);
      if (!reply.trim() && responseAttachments.length === 0) {
        throw new Error(sessionFailureMessagesRef.current.get(activeSession) ?? 'O OpenCode encerrou a execução sem produzir uma resposta. Verifique o estado do provedor e do modelo.');
      }
      if (reply.trim() && ownsVisibleConversation) {
        const time = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
        setMessages((current) => finalizeAssistantMessage(current, data.info?.id, reply, time));
      } else if (responseAttachments.length > 0 && ownsVisibleConversation) {
        const time = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
        setMessages((current) => [...current, { id: data.info?.id ?? crypto.randomUUID(), role: 'assistant', text: '', attachments: responseAttachments, time, final: true }]);
      }
      if (onCompleted && (reply.trim() || responseAttachments.length > 0)) {
        await onCompleted({
          sessionId: receivedSessionId,
          userMessageId: data.info?.parentID,
          assistantMessageId: data.info?.id,
          text: reply,
          attachments: responseAttachments,
        });
      }
      if (activeSessionRef.current === receivedSessionId) failedSessionsRef.current.delete(receivedSessionId);
      if (activeSessionRef.current === receivedSessionId) setExecutionStatus('completed');
      if (personalMode) await refreshPersonalSessions();
      else if (project) await refreshSessions(project);
      return true;
      } catch (reason) {
      if (activeSessionRef.current === activeSession) {
        const abortRequest = activeSession ? abortRequestsRef.current.get(activeSession) : undefined;
        const abortConfirmed = activeSession
          ? cancelledSessionsRef.current.has(activeSession) || (abortRequest ? await abortRequest.catch(() => false) : false)
          : false;
        if (activeSession && abortConfirmed) {
          cancelledSessionsRef.current.delete(activeSession);
          cancelRequestedSessionsRef.current.delete(activeSession);
          setExecutionStatus('cancelled');
          setError(null);
          setMessages((current) => current.map((message) => message.streaming ? { ...message, streaming: false, final: false } : message));
        } else {
          if (activeSession) failedSessionsRef.current.add(activeSession);
          setExecutionStatus('failed');
          setError(friendlyError(reason));
          setMessages((current) => current.map((message) => message.streaming ? { ...message, streaming: false, final: false } : message));
        }
      }
      return false;
    }
    finally {
      if (activeSession) {
        inFlightSessionsRef.current.delete(activeSession);
        cancelRequestedSessionsRef.current.delete(activeSession);
        cancelledSessionsRef.current.delete(activeSession);
      }
      setCanAbortSession(false);
      setSending(false);
    }
  }

  async function cancelCurrentSession() {
    if ((!personalMode && !project) || !sessionId || !canAbortSession || !inFlightSessionsRef.current.has(sessionId)) return;
    cancelRequestedSessionsRef.current.add(sessionId);
    setExecutionStatus('cancelling');
    setError(null);
    const abortRequest = personalMode ? openCode.personalAbortSession(sessionId) : openCode.abortSession(project, sessionId);
    abortRequestsRef.current.set(sessionId, abortRequest);
    try {
      const cancelled = await abortRequest;
      if (cancelled) {
        cancelledSessionsRef.current.add(sessionId);
        setExecutionStatus('cancelled');
        setMessages((current) => current.map((message) => message.streaming ? { ...message, streaming: false, final: false } : message));
      } else if (!cancelledSessionsRef.current.has(sessionId)) {
        cancelRequestedSessionsRef.current.delete(sessionId);
        setExecutionStatus('processing');
        setError('O OpenCode não confirmou o cancelamento; a execução pode já ter terminado.');
      }
    } catch (reason) {
      cancelRequestedSessionsRef.current.delete(sessionId);
      setExecutionStatus('failed');
      setError(friendlyError(reason));
    } finally {
      if (abortRequestsRef.current.get(sessionId) === abortRequest) abortRequestsRef.current.delete(sessionId);
    }
  }

  async function respondToPermission(permissionId: string, response: 'once' | 'reject') {
    if (personalMode || !project || !sessionId) return;
    setPermissionBusyId(permissionId);
    try { await openCode.respondToPermission(project, sessionId, permissionId, response); }
    finally { setPermissionBusyId(null); }
  }

  function selectConversationModel(model: ModelSelection | null) {
    if (personalMode) {
      if (!sessionId) { setPersonalDefaultModel(model); return; }
      setPersonalSelectedModels((current) => {
        if (model) return { ...current, [sessionId]: model };
        const { [sessionId]: _removed, ...remaining } = current;
        return remaining;
      });
      return;
    }
    if (!sessionId) { setDefaultModel(model); return; }
    setSelectedModels((current) => {
      if (model) return { ...current, [sessionId]: model };
      const { [sessionId]: _removed, ...remaining } = current;
      return remaining;
    });
  }

  const projectLabel = useMemo(() => project ? project.split(/[\\/]/).filter(Boolean).at(-1) ?? project : 'Nenhum projeto', [project]);
  const activeConnection = personalMode ? personalConnection : connection;
  const activeVersion = personalMode ? personalVersion : version;
  const activeEndpoint = personalMode ? personalEndpoint : serverEndpoint;
  const visibleSessions = personalMode ? personalSessions : sessions;
  const mirrorGeneratorChoices = useMemo(() => personalImageGenerators.map((generator) => ({
    providerId: generator.providerID,
    modelId: generator.modelID,
    providerName: generator.providerName,
    modelName: generator.modelName,
  })), [personalImageGenerators]);

  return (
    <main className="desktop-shell">
      <header className="topbar">
        <div className="brand"><span className="brand__emblem"><Sparkles size={19} /></span><span className="brand__name">NORMANDY</span><span className="brand__edition">DESKTOP</span></div>
          <div className="topbar__project"><FolderKanban size={15} /><span className="topbar__project-label">{personalMode ? 'MODO' : 'PROJETO'}</span><strong title={personalMode ? 'Perfil pessoal isolado' : project || 'Nenhum projeto selecionado'}>{personalMode ? 'Conversa livre' : projectLabel}</strong><button className="topbar__project-action" onClick={personalMode ? enterProjectMode : enterPersonalMode} disabled={!isTauri()} title={!isTauri() ? 'Disponível na janela nativa Normandy Desktop' : undefined}>{personalMode ? 'Selecionar projeto' : 'Conversa livre'}</button></div>
          <ConnectionBadge state={activeConnection} version={activeVersion} endpoint={activeEndpoint} otherInstanceDetected={personalMode ? false : otherOpenCodeInstance} onRetry={() => void (personalMode ? checkPersonalConnection() : checkConnection())} />
        <button className="topbar__settings" onClick={() => setSettingsOpen(true)} title="Configurações básicas" aria-label="Configurações"><Settings2 size={18} /></button>
      </header>

        <nav className="rail" aria-label="Navegação"><button className="rail__item rail__item--active" aria-current="page"><Bot /><span>Chat</span></button><button className="rail__item" onClick={personalMode ? enterPersonalMode : chooseProject} disabled={!isTauri()} title={!isTauri() ? 'Disponível na janela nativa Normandy Desktop' : undefined}><FolderKanban /><span>{personalMode ? 'Pessoal' : 'Projeto'}</span></button><button className="rail__item" onClick={() => personalMode ? void refreshPersonalSessions() : project && void refreshSessions(project)} disabled={!isTauri()} title={!isTauri() ? 'Disponível na janela nativa Normandy Desktop' : undefined}><History /><span>Sessões</span></button><div className="rail__spacer" /><div className="rail__secure"><ShieldCheck size={15} /><span>LOCAL</span></div></nav>

      <div className="workspace">
        <div className="visual-column"><AssistantPanel personalMode={personalMode} personalPortraitUrl={personalMode ? mirrorPortraitDataUrl : null} /><ActivityPanel activities={sessionId ? activitiesBySession[sessionActivityKey(personalMode ? 'personal' : 'project', sessionId)] ?? [] : []} status={executionStatus} activeSessionId={sessionId} permissionBusyId={permissionBusyId} onPermissionResponse={respondToPermission} /></div>
        <div className="conversation-column"><ChatPanel messages={messages} connection={activeConnection} sending={sending} canCancel={canAbortSession && Boolean(sessionId) && !isActivityVisualPreview} error={error} onSend={sendMessage} onCancel={cancelCurrentSession} demoLabel={isActivityVisualPreview ? 'PRÉVIA VISUAL — atividades e mensagens fictícias para revisão; não correspondem a uma execução real.' : isReportVisualPreview ? 'PRÉVIA ISOLADA: mensagem fictícia de teste; não é uma conversa real.' : null} openReportOnMount={isReportDialogPreview} providers={personalMode ? personalProviders : providers} selectedModel={selectedModel} onSelectModel={selectConversationModel} executionLabel={executionStatusLabel(executionStatus)} executionStatus={executionStatus} freeMode={personalMode} personalPortraitUrl={mirrorPortraitDataUrl} /></div>
        <aside className="context-column">{sessionMenuPreview && <div className="visual-demo-banner" role="note">PRÉVIA VISUAL — sessão fictícia de teste; nenhuma API ou operação real será chamada.</div>}<ProjectPanel project={personalMode ? 'Conversa livre' : project} sessions={visibleSessions} activeSession={sessionId} nativeAvailable={isTauri()} onPick={personalMode ? enterProjectMode : chooseProject} onNewSession={() => void createPersonalSession()} onSelectSession={(id) => void loadSession(id)} onRenameSession={renameSession} onDeleteSession={deleteSession} isSessionRunning={isSessionRunning} onOpenInstructions={() => personalMode ? openPersonalityEditor() : setProjectInstructionsOpen(true)} personal={personalMode} onOpenMirror={() => void openPersonalMirror()} /><div className="status-card"><span className="status-card__icon"><Activity size={16} /></span><div><span className="eyebrow">SESSÃO</span><strong>{sending ? executionStatusLabel(executionStatus) : sessionId ? 'Sessão selecionada' : personalMode ? 'Conversa livre pronta' : project ? 'Pronta para iniciar' : 'Aguardando projeto'}</strong><small>{sessionId ? sessionId : activeConnection === 'connected' ? 'Nenhuma operação em andamento' : activeConnection === 'checking' ? 'Servidor iniciando' : 'Sem sessão ativa'}</small></div></div><div className="security-note"><ShieldCheck size={14} /><span>{personalMode ? 'Perfil pessoal separado; sem acesso a projetos.' : 'Conexão restrita ao computador local.'}</span></div></aside>
      </div>
        <footer className="statusbar"><span><i className={activeConnection === 'connected' ? 'status-dot status-dot--online' : 'status-dot'} />{personalMode ? activeConnection === 'connected' ? 'OpenCode pessoal · credencial registrada (inferência não validada)' : activeConnection === 'checking' ? 'Iniciando perfil pessoal' : activeConnection === 'web_preview' ? 'Prévia web' : 'Perfil pessoal sem provedor autenticado' : activeConnection === 'connected' ? 'API OpenCode' : activeConnection === 'checking' ? 'Verificando conexão' : activeConnection === 'web_preview' ? 'Prévia web' : 'OpenCode desconectado'}</span><span><ShieldCheck size={13} /> Autenticações separadas por perfil</span><span>Normandy Desktop <b>v0.1.1</b></span></footer>
        {settingsOpen && <SettingsDialog endpoint={activeEndpoint} otherInstanceDetected={personalMode ? false : otherOpenCodeInstance} providers={personalMode ? personalProviders : providers} connectedProviders={personalMode ? personalConnectedProviders : connectedProviders} authMethods={personalMode ? personalProviderAuthMethods : providerAuthMethods} selectedModel={personalMode ? personalDefaultModel : defaultModel} onSelectModel={personalMode ? setPersonalDefaultModel : setDefaultModel} onRefreshProviders={() => personalMode ? refreshPersonalProviders() : refreshProviders()} onSetApiKey={personalMode ? openCode.personalSetApiKey : openCode.setApiKey} onSetNvidiaApiKey={openCode.personalSetNvidiaApiKey} onRemoveNvidiaAuth={openCode.personalRemoveNvidiaAuth} nvidiaCatalogState={personalMode ? personalNvidiaCatalog : undefined} onStartOpenAIOAuth={personalMode ? openCode.personalStartOpenAIOAuth : openCode.startOpenAIOAuth} onCompleteOpenAIOAuth={personalMode ? openCode.personalCompleteOpenAIOAuth : openCode.completeOpenAIOAuth} visualPreview={isOpenAIIdentityVisualPreview} personalProfile={personalMode} onOpenPersonality={openPersonalityEditor} onClose={() => setSettingsOpen(false)} />}
        {projectInstructionsOpen && project && <InstructionsDialog directory={project} previewContent={instructionsPreview ? '# Instruções do projeto\n\nPRÉVIA VISUAL — exemplo ilustrativo de conteúdo do AGENTS.md.\n\n- Convenções específicas deste projeto\n- Comandos de validação aprovados\n' : undefined} onClose={() => setProjectInstructionsOpen(false)} />}
        {personalityOpen && <InstructionsDialog personal previewContent={personalityPreview ? '# Personalidade da Normandy\n\nEste arquivo ainda está vazio por escolha do usuário. Defina aqui as características desejadas para a assistente virtual no modo Conversa livre.\n' : undefined} onClose={() => setPersonalityOpen(false)} />}
        {mirrorOpen && <Suspense fallback={<div className="mirror-dialog-loading" role="status">Carregando Espelho…</div>}><MirrorDialog
          memory={mirrorState?.memory ?? null}
          currentPortraitDataUrl={mirrorPortraitDataUrl}
          loading={mirrorLoading}
          loadError={mirrorLoadError}
          automationNotice={mirrorAutomationNotice}
          canCancel={sending && canAbortSession}
          canAnalyzeImage={Boolean(selectedModel && modelSupportsAttachments(selectedModel.providerID, selectedModel.modelID, personalProviders, true) && modelSupportsTextOutput(selectedModel.providerID, selectedModel.modelID, personalProviders))}
          imageGenerators={mirrorGeneratorChoices}
          onReflect={reflectInMirror}
          onSetAutonomy={setMirrorAutonomy}
          onPreviewPortrait={openCode.previewPersonalMirrorPortrait}
          onSavePortrait={saveMirrorPortrait}
          onLoadPortraitVersion={openCode.personalMirrorPortraitVersion}
          onRetry={() => void openPersonalMirror()}
          onCancel={cancelCurrentSession}
          onRestorePortrait={restoreMirrorPortrait}
          onClose={() => setMirrorOpen(false)}
        /></Suspense>}
    </main>
  );
}

export default App;
