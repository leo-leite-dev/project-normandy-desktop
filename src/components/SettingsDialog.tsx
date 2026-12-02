import { useContext, useEffect, useRef, useState, type FormEvent } from 'react';
import { listen } from '@tauri-apps/api/event';
import { openUrl } from '@tauri-apps/plugin-opener';
import { LoaderCircle, RefreshCw, X } from 'lucide-react';
import type { ModelSelection, OAuthStart, Provider, ProviderAccount, ProviderAuthMethod } from '../services/opencode';
import { normandyQaBridge, type NormandyQaBridgeStatus } from '../services/normandy-qa-bridge';
import '../styles/normandy-qa-bridge.scss';
import type { PersonalProviderCatalogState, StructuredPlanningSettings } from '../types';
import { WorkspaceSectionContext } from './WorkspaceSectionContext';

interface Props {
  endpoint: string | null;
  otherInstanceDetected: boolean;
  providers: Provider[];
  connectedProviders: string[];
  authMethods: Record<string, ProviderAuthMethod[]>;
  accounts?: Record<string, ProviderAccount[]>;
  selectedModel: ModelSelection | null;
  onSelectModel: (model: ModelSelection | null) => void;
  onRefreshProviders: () => Promise<string[]>;
  onSetApiKey: (providerID: string, apiKey: string) => Promise<void>;
  onActivateAccount?: (providerID: string, credentialId: string) => Promise<void>;
  onRemoveAccount?: (providerID: string, credentialId: string) => Promise<boolean>;
  onSetNvidiaApiKey?: (apiKey: string) => Promise<void>;
  onRemoveNvidiaAuth?: () => Promise<boolean>;
  nvidiaCatalogState?: PersonalProviderCatalogState;
  onStartOpenAIOAuth: (methodId: string) => Promise<OAuthStart>;
  onCompleteOpenAIOAuth: (flow: OAuthStart, code?: string) => Promise<void>;
  onCancelOpenAIOAuth: (flow: OAuthStart) => Promise<void>;
  visualPreview?: boolean;
  personalProfile?: boolean;
  structuredPlanning: StructuredPlanningSettings;
  structuredPlanningObserved: boolean;
  onSetStructuredPlanning: (enabled: boolean) => Promise<StructuredPlanningSettings>;
  onOpenPersonality: () => void;
  onClose: () => void;
  embedded?: boolean;
}

const providerTitle = (provider: Provider) => provider.id === 'openai'
  ? 'OpenAI / ChatGPT'
  : provider.id === 'opencode-go' ? 'OpenCode Go' : provider.name ?? provider.id;

function accountOptionLabel(account: ProviderAccount): string {
  const rawLabel: unknown = account.label;
  const label = typeof rawLabel === 'string' && rawLabel.trim() && rawLabel !== '[object Object]'
    ? rawLabel.trim()
    : 'Conta';
  const rawStatus: unknown = account.status;
  const needsAuthentication = typeof rawStatus === 'object'
    && rawStatus !== null
    && 'status' in rawStatus
    && rawStatus.status === 'needs_auth';
  const method = account.method === 'oauth' ? 'OAuth' : account.method === 'key' ? 'API key' : 'externa';
  return `${label} · ${method}${needsAuthentication ? ' · Requer autenticação' : ''}`;
}

export function SettingsDialog({
  endpoint, otherInstanceDetected, providers, connectedProviders, authMethods, selectedModel,
  onSelectModel, onRefreshProviders, onSetApiKey, onSetNvidiaApiKey, onRemoveNvidiaAuth, nvidiaCatalogState, onStartOpenAIOAuth, onCompleteOpenAIOAuth, onCancelOpenAIOAuth, visualPreview = false, personalProfile = false, structuredPlanning, structuredPlanningObserved, onSetStructuredPlanning, onOpenPersonality, onClose,
  accounts = {}, onActivateAccount, onRemoveAccount, embedded = false,
}: Props) {
  const workspaceContext = useContext(WorkspaceSectionContext);
  const projectProviderOAuth = workspaceContext?.projectProviderOAuth ?? null;
  const onCaptureQaScreenshot = () => new Promise<void>((resolve, reject) => {
    window.dispatchEvent(new CustomEvent('normandy:qa-capture-requested', { detail: { resolve, reject } }));
  });
  const isEmbedded = embedded || workspaceContext?.section === 'settings';
  const closeDialog = () => {
    onClose();
    if (isEmbedded) workspaceContext?.navigate('chat');
  };
  const [selectedProvider, setSelectedProvider] = useState(selectedModel?.providerID ?? providers[0]?.id ?? 'openai');
  const [apiKey, setApiKey] = useState('');
  const [showApiKeyForm, setShowApiKeyForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [oauthState, setOauthState] = useState<'idle' | 'starting' | 'waiting' | 'completing' | 'cancelling' | 'completed' | 'failed'>('idle');
  const [oauthFlow, setOauthFlow] = useState<OAuthStart | null>(null);
  const [oauthCode, setOauthCode] = useState('');
  const [qaBridgeStatus, setQaBridgeStatus] = useState<NormandyQaBridgeStatus | null>(null);
  const [qaBridgeEndpoint, setQaBridgeEndpoint] = useState('http://127.0.0.1:8787');
  const [qaBridgeToken, setQaBridgeToken] = useState('');
  const [qaBridgeBusy, setQaBridgeBusy] = useState(false);
  const [qaCaptureBusy, setQaCaptureBusy] = useState(false);
  const [qaBridgeError, setQaBridgeError] = useState<string | null>(null);
  const [qaBridgeNotice, setQaBridgeNotice] = useState<string | null>(null);
  const [confirmAccountSwitch, setConfirmAccountSwitch] = useState(false);
  const [oauthMethodOverride, setOauthMethodOverride] = useState<string | null>(null);
  const [openCodeOAuthMethodOverride, setOpenCodeOAuthMethodOverride] = useState<string | null>(null);
  const oauthAttemptRef = useRef<string | null>(null);
  const provider = providers.find((item) => item.id === selectedProvider);
  const modelEntries = Object.values(provider?.models ?? {});
  const providerAccounts = accounts[selectedProvider] ?? [];
  const activeAccount = providerAccounts.find((account) => account.active) ?? providerAccounts[0];
  const openaiConnected = connectedProviders.includes('openai');
  const nvidiaConnected = connectedProviders.includes('nvidia');
  const oauthMethods = (authMethods.openai ?? []).filter((method) => method.type === 'oauth' && Boolean(method.methodId));
  const openCodeOAuthMethods = (authMethods.opencode ?? []).filter((method) => method.type === 'oauth' && Boolean(method.methodId));
  const chatgptOAuthMethod = oauthMethods.find((method) =>
    method.methodId === 'chatgpt-token-sharing' || /sign in with chatgpt/i.test(method.label),
  ) ?? oauthMethods.find((method) => /chatgpt/i.test(method.label)) ?? oauthMethods[0];
  const fallbackOAuthMethod = oauthMethods.find((method) => method.methodId !== chatgptOAuthMethod?.methodId
    && (/codex.*browser|browser.*legacy|chatgpt-browser/i.test(`${method.methodId} ${method.label}`)));
  const preferredOAuthMethod = openaiConnected ? fallbackOAuthMethod ?? chatgptOAuthMethod : chatgptOAuthMethod ?? oauthMethods[0];
  const selectedOAuthMethod = oauthMethods.find((method) => method.methodId === oauthMethodOverride) ?? preferredOAuthMethod;
  const selectedOpenCodeOAuthMethod = openCodeOAuthMethods.find((method) => method.methodId === openCodeOAuthMethodOverride) ?? openCodeOAuthMethods[0];
  const addingSecondWithKnownClientBug = openaiConnected
    && selectedOAuthMethod?.methodId === 'chatgpt-token-sharing';
  const opencodeConnected = connectedProviders.includes('opencode');
  const bridgeWorkspace = workspaceContext?.workspaceContext;

  useEffect(() => {
    if (personalProfile || visualPreview || !('__TAURI_INTERNALS__' in window)) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    void listen<NormandyQaBridgeStatus>('normandy:qa-bridge-status', ({ payload }) => {
      if (active) setQaBridgeStatus(payload);
    }).then((stop) => {
      if (active) unlisten = stop;
      else stop();
    }).catch(() => undefined);
    void normandyQaBridge.status().then((status) => {
      if (!active) return;
      setQaBridgeStatus(status);
      if (status.endpoint) setQaBridgeEndpoint(status.endpoint);
    }).catch((reason: unknown) => {
      if (active) setQaBridgeError(reason instanceof Error ? reason.message : 'Não foi possível consultar a ponte QA local.');
    });
    return () => { active = false; unlisten?.(); };
  }, [personalProfile, visualPreview]);

  useEffect(() => {
    if (!oauthFlow || (oauthState !== 'waiting' && oauthState !== 'completing')) return;
    const attemptId = oauthFlow.attemptId;
    const timer = window.setTimeout(() => {
      if (oauthAttemptRef.current === attemptId) {
        if (oauthFlow.integrationId === 'opencode') void cancelOpenCodeOAuth(true);
        else void cancelOpenAIOAuth(true);
      }
    }, 5 * 60 * 1_000);
    return () => window.clearTimeout(timer);
  }, [oauthFlow, oauthState]);

  async function refresh() {
    setBusy(true); setError(null); setNotice(null);
    try {
      await onRefreshProviders();
      setNotice('Catálogo e estado de conexão atualizados pelo OpenCode.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível atualizar os provedores.');
    } finally { setBusy(false); }
  }

  async function toggleStructuredPlanning(enabled: boolean) {
    setBusy(true); setError(null); setNotice(null);
    try {
      const state = await onSetStructuredPlanning(enabled);
      setNotice(state.restartRequired
        ? 'Preferência salva. O servidor atual ainda está usando o estado anterior; ela será aplicada após uma reinicialização segura.'
        : 'Preferência salva para as próximas inicializações do servidor de projetos.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível salvar a preferência de planejamento estruturado.');
    } finally { setBusy(false); }
  }

  async function configureQaBridge(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const target = bridgeWorkspace;
    if (!target || target.instance !== 'project' || !target.projectId || !target.worktreeId || !target.directory) {
      setQaBridgeError('Selecione uma worktree de projeto registrada antes de vincular a Normandy QA.');
      return;
    }
    if (!/^[a-f0-9]{64}$/i.test(qaBridgeToken)) {
      setQaBridgeError('Informe o token local de 32 bytes (64 caracteres hexadecimais).');
      return;
    }
    setQaBridgeBusy(true);
    setQaBridgeError(null);
    setQaBridgeNotice(null);
    try {
      await normandyQaBridge.configure({
        endpoint: qaBridgeEndpoint.trim(),
        projectId: target.projectId,
        worktreeId: target.worktreeId,
        directory: target.directory,
        token: qaBridgeToken,
      });
      const status = await normandyQaBridge.status();
      setQaBridgeStatus(status);
      setQaBridgeToken('');
      setQaBridgeNotice('Ponte configurada para esta worktree. O token foi guardado no Credential Manager do Windows.');
    } catch (reason) {
      setQaBridgeError(reason instanceof Error ? reason.message : 'Não foi possível configurar a ponte Normandy QA.');
    } finally {
      setQaBridgeToken('');
      setQaBridgeBusy(false);
    }
  }

  async function disableQaBridge() {
    if (!window.confirm('Desconectar a Normandy QA desta worktree e remover o token salvo no Credential Manager?')) return;
    setQaBridgeBusy(true);
    setQaBridgeError(null);
    setQaBridgeNotice(null);
    try {
      const status = await normandyQaBridge.disable();
      setQaBridgeStatus(status);
      setQaBridgeNotice('Ponte desconectada e credencial local removida.');
    } catch (reason) {
      setQaBridgeError(reason instanceof Error ? reason.message : 'Não foi possível desconectar a ponte Normandy QA.');
    } finally {
      setQaBridgeBusy(false);
    }
  }

  async function captureQaScreenshot() {
    if (!onCaptureQaScreenshot || qaCaptureBusy) return;
    setQaCaptureBusy(true);
    setQaBridgeError(null);
    setQaBridgeNotice(null);
    try {
      await onCaptureQaScreenshot();
      setQaBridgeNotice('Screenshot recebida do renderer do OpenRP e analisada com o modelo selecionado. Revise o resultado no chat.');
    } catch (reason) {
      setQaBridgeError(reason instanceof Error ? reason.message : 'Não foi possível capturar e analisar a screenshot do OpenRP.');
    } finally {
      setQaCaptureBusy(false);
    }
  }

  async function connectApiKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const secret = apiKey;
    if (!secret.trim()) { setError('Informe uma chave de API.'); return; }
    setBusy(true); setError(null); setNotice(null);
    try {
      if (personalProfile && selectedProvider === 'nvidia') {
        if (!onSetNvidiaApiKey) throw new Error('A conexão NVIDIA pessoal não está disponível nesta interface.');
        await onSetNvidiaApiKey(secret);
      } else {
        await onSetApiKey(selectedProvider, secret);
      }
      const connected = await onRefreshProviders();
      if (!connected.includes(selectedProvider)) {
        setError('O OpenCode recebeu a solicitação, mas ainda não lista este provedor como autenticado. Verifique a chave ou o estado do provedor.');
        return;
      }
      setShowApiKeyForm(false);
      setNotice(`${providerTitle(provider ?? { id: selectedProvider })} foi autenticado pelo OpenCode neste perfil.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'O OpenCode não aceitou a chave de API.');
    } finally { setApiKey(''); setBusy(false); }
  }

  async function disconnectNvidia() {
    if (!onRemoveNvidiaAuth || !window.confirm('Desconectar NVIDIA somente do perfil pessoal? A credencial removida não afetará o OpenCode usado nos projetos.')) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      const removed = await onRemoveNvidiaAuth();
      const connected = await onRefreshProviders();
      if (connected.includes('nvidia')) throw new Error('O OpenCode ainda lista NVIDIA como autenticada; nenhuma desconexão foi confirmada.');
      setShowApiKeyForm(false);
      setNotice(removed ? 'Credencial NVIDIA removida do perfil pessoal pelo OpenCode.' : 'O OpenCode confirmou que não havia credencial NVIDIA ativa no perfil pessoal.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível desconectar NVIDIA no perfil pessoal.');
    } finally { setBusy(false); }
  }

  async function activateAccount(credentialId: string) {
    if (!provider || !onActivateAccount || credentialId === activeAccount?.id) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      await onActivateAccount(provider.id, credentialId);
      await onRefreshProviders();
      setNotice(`A conta selecionada de ${providerTitle(provider)} foi ativada pelo OpenCode.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível trocar a conta ativa.');
    } finally { setBusy(false); }
  }

  async function removeAccount(credentialId: string) {
    if (!provider || !onRemoveAccount || !window.confirm(`Remover esta conta de ${providerTitle(provider)} somente do perfil ativo?`)) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      await onRemoveAccount(provider.id, credentialId);
      await onRefreshProviders();
      setNotice('A conta selecionada foi removida pelo OpenCode.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível remover a conta selecionada.');
    } finally { setBusy(false); }
  }

  async function openNvidiaPortal() {
    try {
      await openUrl('https://build.nvidia.com/');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível abrir NVIDIA Build no navegador.');
    }
  }

  async function completeOpenAIOAuth(flow: OAuthStart, code?: string) {
    if (flow.callbackMethod === 'code' && !code?.trim()) {
      setError('Informe o código apresentado pelo OpenCode.');
      return;
    }
    setOauthState('completing'); setError(null); setNotice('Aguardando confirmação do OpenCode…');
    try {
      await onCompleteOpenAIOAuth(flow, code?.trim());
      if (oauthAttemptRef.current !== flow.attemptId) return;
      oauthAttemptRef.current = null;
      setOauthState('completed'); setOauthFlow(null); setOauthCode('');
      setNotice('Autenticação concluída e confirmada pelo OpenCode. Atualizando provedores e modelos…');
      try {
        const connected = await onRefreshProviders();
        if (!connected.includes('openai')) {
          setOauthState('failed'); setNotice(null);
          setError('O callback foi concluído, mas o OpenCode ainda não lista OpenAI como conectada. Verifique o estado antes de usar um modelo.');
          return;
        }
        setNotice('Conta conectada pelo OpenCode. Os provedores e modelos foram atualizados.');
      } catch {
        setError('A autenticação foi concluída pelo OpenCode, mas a atualização do catálogo falhou. Use Atualizar provedores para tentar novamente.');
      }
    } catch (reason) {
      if (oauthAttemptRef.current !== flow.attemptId) return;
      oauthAttemptRef.current = null;
      setOauthState('failed'); setOauthFlow(null); setOauthCode('');
      setError(reason instanceof Error ? reason.message : 'A autorização não foi concluída. A credencial anterior foi preservada.');
      setNotice(null);
    }
  }

  async function beginOpenAIOAuth() {
    if (!selectedOAuthMethod?.methodId) {
      setError('O OpenCode não oferece neste momento o método OAuth ChatGPT pelo navegador.');
      return;
    }
    setOauthState('starting'); setError(null); setNotice('Solicitando autorização ao OpenCode…'); setConfirmAccountSwitch(false);
    try {
      const flow = await onStartOpenAIOAuth(selectedOAuthMethod.methodId);
      oauthAttemptRef.current = flow.attemptId;
      setOauthFlow(flow); setOauthState('waiting'); setNotice(flow.instructions);
      if (flow.callbackMethod === 'auto') void completeOpenAIOAuth(flow);
    } catch (reason) {
      setOauthState('failed'); setNotice(null);
      setError(reason instanceof Error ? reason.message : 'Não foi possível iniciar a autorização oficial do OpenCode.');
    }
  }

  async function completeOpenCodeOAuth(flow: OAuthStart, code?: string) {
    if (flow.callbackMethod === 'code' && !code?.trim()) {
      setError('Informe o código apresentado pelo OpenCode.');
      return;
    }
    if (!projectProviderOAuth) {
      setError('O fluxo OpenCode Console não está disponível para esta instância.');
      return;
    }
    setOauthState('completing'); setError(null); setNotice('Aguardando confirmação do OpenCode Console…');
    try {
      await projectProviderOAuth.complete(flow, code?.trim());
      if (oauthAttemptRef.current !== flow.attemptId) return;
      oauthAttemptRef.current = null;
      setOauthState('completed'); setOauthFlow(null); setOauthCode('');
      const connected = await onRefreshProviders();
      if (!connected.includes('opencode')) {
        setOauthState('failed'); setNotice(null);
        setError('O OpenCode concluiu o fluxo OAuth, mas ainda não lista OpenCode Console como conectado. Atualize o catálogo antes de usar o modelo.');
        return;
      }
      setNotice('OpenCode Console conectado e confirmado pelo servidor. Catálogo e modelos atualizados.');
    } catch (reason) {
      if (oauthAttemptRef.current !== flow.attemptId) return;
      oauthAttemptRef.current = null;
      setOauthState('failed'); setOauthFlow(null); setOauthCode('');
      setError(reason instanceof Error ? reason.message : 'A autorização OpenCode Console não foi concluída.');
      setNotice(null);
    }
  }

  async function beginOpenCodeOAuth() {
    const methodId = selectedOpenCodeOAuthMethod?.methodId;
    if (!methodId || !projectProviderOAuth) {
      setError('O fluxo OAuth OpenCode Console não está disponível neste perfil.');
      return;
    }
    setOauthState('starting'); setError(null); setNotice('Solicitando autorização oficial ao OpenCode…');
    try {
      const flow = await projectProviderOAuth.start('opencode', methodId);
      if (flow.integrationId !== 'opencode') throw new Error('O OpenCode retornou uma tentativa OAuth de outro provedor.');
      oauthAttemptRef.current = flow.attemptId;
      setOauthFlow(flow); setOauthState('waiting'); setNotice(flow.instructions);
      if (flow.callbackMethod === 'auto') void completeOpenCodeOAuth(flow);
    } catch (reason) {
      setOauthState('failed'); setNotice(null);
      setError(reason instanceof Error ? reason.message : 'Não foi possível iniciar OAuth OpenCode Console.');
    }
  }

  async function cancelOpenCodeOAuth(timedOut = false) {
    const flow = oauthFlow;
    if (!flow || !projectProviderOAuth) return;
    oauthAttemptRef.current = null;
    setOauthState('cancelling'); setError(null);
    setNotice(timedOut ? 'A tentativa expirou; cancelando-a no OpenCode…' : 'Cancelando tentativa OAuth no OpenCode…');
    try {
      await projectProviderOAuth.cancel(flow);
      setNotice(timedOut ? 'A tentativa OAuth expirou e foi cancelada.' : 'Tentativa OAuth cancelada no OpenCode.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível confirmar o cancelamento OAuth no OpenCode.');
      setNotice(null);
    } finally {
      setOauthFlow(null); setOauthCode(''); setOauthState(timedOut ? 'failed' : 'idle');
    }
  }

  async function cancelOpenAIOAuth(timedOut = false) {
    const flow = oauthFlow;
    if (!flow) return;
    oauthAttemptRef.current = null;
    setOauthState('cancelling');
    setError(null);
    setNotice(timedOut ? 'A tentativa excedeu 5 minutos; cancelando-a no OpenCode…' : 'Cancelando tentativa OAuth no OpenCode…');
    try {
      await onCancelOpenAIOAuth(flow);
      setNotice(timedOut ? 'A tentativa OAuth expirou e foi cancelada. A conta anterior permaneceu ativa.' : 'Tentativa OAuth cancelada. As contas salvas foram preservadas.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível confirmar o cancelamento OAuth no OpenCode.');
      setNotice(null);
    } finally {
      setOauthFlow(null);
      setOauthCode('');
      setOauthState(timedOut ? 'failed' : 'idle');
    }
  }

  function requestOpenAIOAuth() {
    if (openaiConnected) setConfirmAccountSwitch(true);
    else void beginOpenAIOAuth();
  }

  return (
    <div className={isEmbedded ? 'settings-workspace' : 'dialog-backdrop'} role={isEmbedded ? undefined : 'presentation'} onMouseDown={(event) => { if (!isEmbedded && event.target === event.currentTarget) onClose(); }}>
      <section className={`settings-dialog settings-dialog--providers${isEmbedded ? ' settings-dialog--embedded' : ''}`} role="dialog" aria-modal={!isEmbedded} aria-labelledby="settings-title">
        <header><div><span className="eyebrow">PREFERÊNCIAS LOCAIS</span><h2 id="settings-title">Configurações</h2></div><button className="icon-button" onClick={closeDialog} aria-label="Fechar configurações"><X size={17} /></button></header>
        <section className="service-settings">
          <span className="eyebrow">SERVIDOR OPENCODE</span><strong>Gerenciado pela Normandy</strong>
          <p>{endpoint ? `Conectado em ${endpoint}` : 'A Normandy inicia automaticamente o servidor local quando a janela abre.'}</p>
          <p>Comunicação local por loopback e senha temporária mantida no processo nativo.</p>
          {otherInstanceDetected && <p className="service-settings__notice">Outra instância OpenCode não foi reutilizada; a Normandy iniciou seu próprio servidor.</p>}
        </section>
        {!personalProfile && <section className="provider-settings qa-bridge-settings" aria-labelledby="qa-bridge-title">
          <div className="provider-settings__heading"><div><span className="eyebrow">OPENRP LOCAL</span><h3 id="qa-bridge-title">Normandy QA</h3></div><strong className={`provider-state${qaBridgeStatus?.connected ? ' provider-state--connected' : ''}`}>{qaBridgeStatus?.connected ? 'Conectada' : qaBridgeStatus?.configured ? 'Reconectando' : 'Desconectada'}</strong></div>
          <p>Publica somente estados e atividades da worktree OpenRP vinculada. A Normandy usa o agente OpenCode desta instância; nenhuma resposta, prompt, caminho ou saída de ferramenta é enviada ao jogo.</p>
          <p className="provider-settings__notice qa-bridge-settings__target" role="note">Seleção atual: {bridgeWorkspace?.instance === 'project' && bridgeWorkspace.projectId && bridgeWorkspace.worktreeId ? `${bridgeWorkspace.projectId} / ${bridgeWorkspace.worktreeId}` : 'nenhuma worktree de projeto registrada'}.</p>
          <form className="provider-settings__keyform" onSubmit={(event) => void configureQaBridge(event)}>
            <label htmlFor="normandy-qa-endpoint">Endpoint Worker local (IP loopback)</label>
            <input id="normandy-qa-endpoint" type="url" value={qaBridgeEndpoint} onChange={(event) => setQaBridgeEndpoint(event.target.value)} placeholder="http://127.0.0.1:8787" disabled={qaBridgeBusy || visualPreview} />
            <label htmlFor="normandy-qa-token">Token NORMANDY_QA_BRIDGE_TOKEN</label>
            <input id="normandy-qa-token" type="password" autoComplete="new-password" value={qaBridgeToken} onChange={(event) => setQaBridgeToken(event.target.value)} placeholder={qaBridgeStatus?.configured ? 'Token salvo no Credential Manager' : '32 bytes / 64 caracteres hexadecimais'} disabled={qaBridgeBusy || visualPreview} />
            <button type="submit" className="primary-button" disabled={qaBridgeBusy || visualPreview || personalProfile || !bridgeWorkspace?.projectId || !bridgeWorkspace.worktreeId || !qaBridgeToken.trim()}>{qaBridgeBusy ? 'Conectando…' : qaBridgeStatus?.configured ? 'Atualizar vínculo seguro' : 'Conectar à ponte local'}</button>
            {qaBridgeStatus?.configured && <button type="button" className="secondary-button" disabled={qaBridgeBusy || visualPreview} onClick={() => void disableQaBridge()}>Desconectar e remover token</button>}
            {qaBridgeStatus?.configured && <button type="button" className="secondary-button" disabled={qaBridgeBusy || qaCaptureBusy || !qaBridgeStatus.connected || visualPreview || !onCaptureQaScreenshot || !selectedModel || !bridgeWorkspace?.projectId || bridgeWorkspace.projectId !== qaBridgeStatus.projectId || bridgeWorkspace.worktreeId !== qaBridgeStatus.worktreeId} onClick={() => void captureQaScreenshot()}>{qaCaptureBusy ? 'Aguardando cliente F8 e análise…' : 'Capturar OpenRP e analisar'}</button>}
          </form>
          {qaBridgeError && <p className="provider-settings__notice" role="alert">{qaBridgeError}</p>}
          {qaBridgeNotice && <p className="provider-settings__notice" role="status">{qaBridgeNotice}</p>}
          <p className="provider-settings__notice" role="note">O token é enviado somente ao código nativo, guardado no Credential Manager do Windows e nunca retornado à interface. Configure NORMANDY_QA_BRIDGE_ENABLED=true e o mesmo token somente no `.dev.vars` local do OpenRP; não habilite no Cloudflare.</p>
        </section>}
        {!personalProfile && <section className="provider-settings structured-planning-settings" aria-labelledby="structured-planning-title">
          <div className="provider-settings__heading"><div><span className="eyebrow">PROJETOS ABERTOS NO NORMANDY</span><h3 id="structured-planning-title">Planejamento estruturado</h3></div></div>
          <label className="structured-planning-settings__toggle" htmlFor="structured-planning-enabled">
             <span><strong>Planejamento estruturado</strong><small>Disponibiliza todowrite e orienta o agente a planejar tarefas complexas; tarefas simples não recebem checklist automática.</small></span>
            <input id="structured-planning-enabled" type="checkbox" checked={structuredPlanning.enabled} disabled={busy || visualPreview} onChange={(event) => void toggleStructuredPlanning(event.target.checked)} />
          </label>
          <p className="provider-settings__notice" role="status">{structuredPlanning.restartRequired
            ? 'Reinicialização pendente: encerre as sessões ativas e reinicie o Normandy para aplicar a mudança com segurança.'
            : structuredPlanning.activeServerEnabled === null
              ? structuredPlanning.enabled ? 'Ativado para a próxima inicialização do servidor de projetos.' : 'Desativado no servidor de projetos do Normandy.'
              : structuredPlanning.activeServerEnabled
                ? structuredPlanningObserved
                  ? 'Todowrite confirmado nesta sessão por evento estruturado do OpenCode.'
                  : 'A configuração está ativa no servidor; esta sessão ainda não confirmou um evento todowrite. O agente e suas permissões efetivas também determinam a disponibilidade.'
                : 'O servidor atual está sem o override do Normandy; a preferência será aplicada após reinicialização segura.'}</p>
           <p>Ativado por padrão em instalações sem preferência salva. Aplica somente ao OpenCode gerenciado para projetos; não altera arquivos dos projetos, configuração global nem o perfil pessoal isolado. Agentes e permissões ainda podem restringir ferramentas.</p>
        </section>}
          <section className="provider-settings" aria-labelledby="personality-title"><div className="provider-settings__heading"><div><span className="eyebrow">CONVERSA LIVRE</span><h3 id="personality-title">Personalidade da Normandy</h3></div><button type="button" className="secondary-button" onClick={onOpenPersonality}>Visualizar e editar</button></div><p>Instruções pessoais locais, aplicadas somente ao perfil pessoal isolado.</p></section>
        <section className="provider-settings" aria-labelledby="provider-title">
          {visualPreview && <p className="provider-settings__notice" role="note">PRÉVIA VISUAL — estado de conexão ilustrativo, não representa uma conta real. Ações de provedor estão desativadas.</p>}
          <div className="provider-settings__heading"><div><span className="eyebrow">CATÁLOGO LOCAL</span><h3 id="provider-title">Provedores de IA</h3></div><button type="button" className="icon-button" onClick={() => void refresh()} disabled={busy || visualPreview} aria-label="Atualizar provedores" title="Atualizar provedores">{busy ? <LoaderCircle className="spin" size={16} /> : <RefreshCw size={15} />}</button></div>
          {personalProfile && <p className="provider-settings__notice" role="note">Este perfil não compartilha autenticações dos projetos. “Autenticado” confirma a credencial registrada no OpenCode, não garante cota nem inferência bem-sucedida.</p>}
          {providers.length === 0 ? <p className="provider-settings__empty">Aguardando consulta ao servidor OpenCode.</p> : <div className="provider-settings__list">{providers.map((item) => {
            const authenticated = connectedProviders.includes(item.id);
            const hasConfiguredModels = Object.keys(item.models ?? {}).length > 0;
            const stateLabel = authenticated
              ? item.id === 'nvidia'
                ? hasConfiguredModels ? 'Credencial registrada · modelos configurados' : 'Credencial registrada · sem modelos configurados'
                : hasConfiguredModels ? 'Conectado · modelos listados' : 'Conectado · sem modelos'
              : 'Disponível · sem autenticação';
            return <button key={item.id} type="button" className={`provider-option${authenticated ? ' provider-option--connected' : ''}${selectedProvider === item.id ? ' provider-option--selected' : ''}`} onClick={() => { setSelectedProvider(item.id); setApiKey(''); setShowApiKeyForm(false); setError(null); }}><span><strong>{providerTitle(item)}</strong><small>{item.id}</small></span><span className={`provider-state${authenticated ? ' provider-state--connected' : ''}`}>{stateLabel}</span></button>;
          })}</div>}
           {provider && <div className="provider-settings__controls"><label htmlFor="default-model">Modelo padrão</label><select id="default-model" value={selectedModel?.providerID === provider.id ? selectedModel.modelID : ''} disabled={!connectedProviders.includes(provider.id) || modelEntries.length === 0} onChange={(event) => onSelectModel(event.target.value ? { providerID: provider.id, modelID: event.target.value } : null)}><option value="">{connectedProviders.includes(provider.id) ? 'Selecione um modelo' : 'Conecte o provedor para listar modelos'}</option>{selectedModel?.providerID === provider.id && !provider.models?.[selectedModel.modelID] && <option value={selectedModel.modelID}>Indisponível: {selectedModel.modelID}</option>}{modelEntries.map((model) => <option key={model.id} value={model.id}>{model.name ?? model.id}</option>)}</select>
              {selectedModel?.providerID === provider.id && Object.keys(provider.models?.[selectedModel.modelID]?.variants ?? {}).length > 0 && <><label htmlFor="default-variant">Variante</label><select id="default-variant" value={selectedModel.variant ?? ''} onChange={(event) => onSelectModel({ ...selectedModel, variant: event.target.value || undefined })}><option value="">Padrão do modelo</option>{Object.keys(provider.models?.[selectedModel.modelID]?.variants ?? {}).map((variant) => <option key={variant} value={variant}>{variant}</option>)}</select></>}
            </div>}
           {provider && providerAccounts.length > 0 && <div className="provider-settings__controls"><label htmlFor="provider-account">Conta ativa</label><select id="provider-account" aria-label={`Conta ativa de ${providerTitle(provider)}`} value={activeAccount?.id ?? ''} disabled={busy || visualPreview || !onActivateAccount} onChange={(event) => void activateAccount(event.target.value)}>{providerAccounts.map((account) => <option key={account.id} value={account.id}>{accountOptionLabel(account)}</option>)}</select>{activeAccount && onRemoveAccount && <button type="button" className="secondary-button" disabled={busy || visualPreview} onClick={() => void removeAccount(activeAccount.id)}>Remover conta ativa</button>}</div>}
          {personalProfile && provider && provider.id !== 'nvidia' && connectedProviders.includes(provider.id) && modelEntries.length === 0 && <p className="provider-settings__notice" role="status">O OpenCode indica credencial autenticada para {providerTitle(provider)}, mas não retornou modelos configurados para esse provedor neste perfil. Isso não confirma disponibilidade de inferência.</p>}
          {personalProfile && selectedProvider === 'nvidia' && <section className="nvidia-account" aria-label="Conta NVIDIA">
            <div className="nvidia-account__header"><div><span className="eyebrow">NVIDIA BUILD</span><strong className={`provider-state${nvidiaConnected ? ' provider-state--connected' : ''}`}>{nvidiaConnected ? modelEntries.length ? 'Credencial registrada · modelos configurados' : 'Credencial registrada · sem modelos configurados' : 'Não autenticado neste perfil'}</strong></div><span className="nvidia-account__mark">N</span></div>
            <p>A chave é enviada ao endpoint oficial de autenticação do OpenCode e armazenada somente no perfil pessoal isolado. O campo é limpo após a tentativa; a Normandy não registra nem transfere a chave ao perfil dos projetos.</p>
            <div className="nvidia-account__actions">
              {nvidiaConnected
                ? <button type="button" className="secondary-button nvidia-disconnect" onClick={() => void disconnectNvidia()} disabled={busy || visualPreview}>Desconectar NVIDIA deste perfil</button>
                : <button type="button" className="primary-button" onClick={() => { setShowApiKeyForm((shown) => !shown); setError(null); }} disabled={busy || visualPreview}>{showApiKeyForm ? 'Cancelar conexão NVIDIA' : 'Conectar NVIDIA'}</button>}
              <button type="button" className="secondary-button" onClick={() => void openNvidiaPortal()}>NVIDIA Build</button>
            </div>
            {personalProfile && nvidiaConnected && !modelEntries.length && <div className="provider-settings__notice" role="status"><p>O catálogo OpenCode v2.2.5 registra a conexão NVIDIA, mas não retornou modelos de conversa configurados. Isso não comprova que a credencial esteja válida para inferência. Modelos no registry local: {nvidiaCatalogState?.registryModelIds.length ?? 0}. Modelos efetivamente configurados: {nvidiaCatalogState?.configuredModelIds.length ?? 0}. A Normandy só oferece modelos presentes na configuração efetiva deste perfil.</p>{(nvidiaCatalogState?.registryModelIds.length ?? 0) > 0 && (nvidiaCatalogState?.configuredModelIds.length ?? 0) === 0 && <p>Modelos de imagem do registry não são automaticamente elegíveis para conversa ou para o Espelho. A Normandy não inventa limites nem substitui o modelo selecionado.</p>}{(nvidiaCatalogState?.registryModelIds.length ?? 0) > 0 && <p>IDs do registry ainda não selecionáveis: {nvidiaCatalogState!.registryModelIds.slice(0, 6).join(', ')}{nvidiaCatalogState!.registryModelIds.length > 6 ? ', …' : ''}</p>}<p>Atualizar o catálogo consulta novamente a configuração efetiva. Confira também o acesso da chave em NVIDIA Build.</p></div>}
            {!nvidiaConnected && showApiKeyForm && <form className="provider-settings__keyform" onSubmit={(event) => void connectApiKey(event)}>
              <label htmlFor="nvidia-api-key">NVIDIA API Key</label>
              <input id="nvidia-api-key" type="password" autoComplete="new-password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="Cole sua NVIDIA API key" disabled={busy || visualPreview} />
              <button type="submit" className="primary-button" disabled={busy || visualPreview || !apiKey.trim()}>{busy ? 'Conectando NVIDIA…' : 'Enviar chave ao OpenCode pessoal'}</button>
               <p>A chave é enviada pelo fluxo oficial de conexão do OpenCode v2.2.5 e permanece restrita a este perfil; ela não é copiada ao perfil dos projetos e o campo é limpo após a tentativa.</p>
            </form>}
          </section>}
           {selectedProvider === 'openai' && <section className="openai-account" aria-label="Conta OpenAI">
              <div className="openai-account__header"><div><span className="eyebrow">OPENAI / CHATGPT</span><strong className={`provider-state${openaiConnected ? ' provider-state--connected' : ''}`}>{oauthState === 'waiting' || oauthState === 'completing' || oauthState === 'starting' || oauthState === 'cancelling' ? 'Autenticação em andamento' : oauthState === 'failed' ? 'Falha na autenticação' : openaiConnected ? personalProfile ? 'Autenticação configurada · inferência não validada' : 'Conectada' : 'Desconectada'}</strong>{openaiConnected && <small className="openai-account__active-label">Conta ativa: {activeAccount ? accountOptionLabel(activeAccount) : 'identidade não informada pelo OpenCode'}</small>}</div><span className="openai-account__mark">AI</span></div>
              {personalProfile && <p className="provider-settings__notice" role="note">Reflexões espontâneas podem usar OpenAI somente com uma conta OAuth ativa do ChatGPT. Chaves OpenAI API têm cobrança separada e nunca são usadas para reflexões automáticas; limites da assinatura continuam aplicáveis.</p>}
             {oauthMethods.length > 1 && <label className="openai-account__method-label" htmlFor="chatgpt-oauth-method">Método de autorização</label>}
             {oauthMethods.length > 1 && <select id="chatgpt-oauth-method" aria-label="Método de autorização ChatGPT" value={selectedOAuthMethod?.methodId ?? ''} disabled={Boolean(oauthFlow) || oauthState === 'starting' || visualPreview} onChange={(event) => setOauthMethodOverride(event.target.value)}>{oauthMethods.map((method) => <option key={method.methodId} value={method.methodId}>{method.label}</option>)}</select>}
             {openaiConnected && fallbackOAuthMethod && <p className="provider-settings__notice" role="note">O método “Sign in with ChatGPT” do OpenCode v2.2.5 pode reutilizar o registro OAuth da conta ativa ao adicionar outra conta. Para evitar a colisão de client_id, prefira “{fallbackOAuthMethod.label}”, alternativa oficial suportada pelo OpenCode.</p>}
             {addingSecondWithKnownClientBug && <p className="provider-settings__notice" role="alert">O endpoint OAuth do OpenCode v2.2.5 pode reutilizar o client_id da conta ativa ao adicionar uma conta diferente. {fallbackOAuthMethod ? `Selecione “${fallbackOAuthMethod.label}”, o método alternativo oficial do OpenCode.` : 'Este servidor não oferece um método alternativo compatível; é necessário atualizar o OpenCode para uma versão com suporte a registros independentes.'}</p>}
             <button type="button" className="primary-button" onClick={requestOpenAIOAuth} disabled={visualPreview || oauthState === 'starting' || oauthState === 'waiting' || oauthState === 'completing' || oauthState === 'cancelling' || !selectedOAuthMethod || addingSecondWithKnownClientBug}>{oauthState === 'starting' ? 'Abrindo autorização…' : openaiConnected ? 'Adicionar outra conta ChatGPT' : 'Entrar com ChatGPT'}</button>
             {confirmAccountSwitch && <div className="openai-account__confirm" role="alertdialog" aria-labelledby="account-switch-title"><strong id="account-switch-title">Adicionar outra conta ChatGPT?</strong><p>A conta atualmente salva será preservada. O método “{selectedOAuthMethod?.label}” será iniciado pelo OpenCode.</p><div><button type="button" className="secondary-button" onClick={() => setConfirmAccountSwitch(false)}>Cancelar</button><button type="button" className="primary-button" onClick={() => void beginOpenAIOAuth()}>Continuar</button></div></div>}
             {oauthFlow && <div className="openai-account__flow" role="status"><LoaderCircle className="spin" size={15} /><span>{oauthFlow.callbackMethod === 'auto' ? 'Aguardando confirmação oficial do OpenCode; esta tentativa expira em 5 minutos.' : oauthFlow.instructions}</span><button type="button" className="secondary-button" disabled={oauthState === 'cancelling'} onClick={() => void cancelOpenAIOAuth()}>{oauthState === 'cancelling' ? 'Cancelando…' : 'Cancelar tentativa'}</button></div>}
            {oauthFlow?.callbackMethod === 'code' && <form className="provider-settings__keyform" onSubmit={(event) => { event.preventDefault(); void completeOpenAIOAuth(oauthFlow, oauthCode); }}><label htmlFor="openai-oauth-code">Código de autorização</label><input id="openai-oauth-code" value={oauthCode} onChange={(event) => setOauthCode(event.target.value)} autoComplete="off" disabled={oauthState === 'completing'} /><button type="submit" className="primary-button" disabled={oauthState === 'completing' || !oauthCode.trim()}>Concluir autorização</button></form>}
             {oauthState === 'completing' && <p className="provider-settings__empty">Validando com o OpenCode. Você pode cancelar a tentativa; após 5 minutos, a Normandy solicitará cancelamento automaticamente.</p>}
           </section>}
          {selectedProvider === 'opencode' && <section className="provider-settings" aria-label="Conta OpenCode Console">
            <div className="provider-settings__heading"><div><span className="eyebrow">OPENCODE CONSOLE</span><h3>Autenticação OpenCode</h3></div><strong className={`provider-state${opencodeConnected ? ' provider-state--connected' : ''}`}>{opencodeConnected ? 'Conectado' : 'Desconectado'}</strong></div>
            {openCodeOAuthMethods.length > 1 && <label className="openai-account__method-label" htmlFor="opencode-oauth-method">Método de autorização</label>}
            {openCodeOAuthMethods.length > 1 && <select id="opencode-oauth-method" aria-label="Método de autorização OpenCode" value={selectedOpenCodeOAuthMethod?.methodId ?? ''} disabled={Boolean(oauthFlow) || oauthState === 'starting'} onChange={(event) => setOpenCodeOAuthMethodOverride(event.target.value)}>{openCodeOAuthMethods.map((method) => <option key={method.methodId} value={method.methodId}>{method.label}</option>)}</select>}
            {openCodeOAuthMethods.length > 0 && <button type="button" className="primary-button" onClick={() => void beginOpenCodeOAuth()} disabled={visualPreview || personalProfile || !projectProviderOAuth || oauthState === 'starting' || oauthState === 'waiting' || oauthState === 'completing' || oauthState === 'cancelling' || !selectedOpenCodeOAuthMethod?.methodId}>{oauthState === 'starting' ? 'Abrindo autorização…' : opencodeConnected ? 'Adicionar conta OpenCode Console' : 'Entrar com OpenCode Console'}</button>}
            {openCodeOAuthMethods.length === 0 && <p className="provider-settings__notice" role="status">Esta localização OpenCode não publicou um método OAuth para OpenCode Console.</p>}
            {personalProfile && <p className="provider-settings__notice" role="note">O fluxo OAuth OpenCode Console está disponível somente no perfil de projetos OpenCode 2.2.7.</p>}
            {oauthFlow?.integrationId === 'opencode' && <div className="provider-settings__notice" role="status"><p>{oauthFlow.instructions}</p><button type="button" className="secondary-button" disabled={oauthState === 'cancelling'} onClick={() => void cancelOpenCodeOAuth()}>{oauthState === 'cancelling' ? 'Cancelando…' : 'Cancelar tentativa OAuth'}</button></div>}
            {oauthFlow?.integrationId === 'opencode' && oauthFlow.callbackMethod === 'code' && <form className="provider-settings__keyform" onSubmit={(event) => { event.preventDefault(); void completeOpenCodeOAuth(oauthFlow, oauthCode); }}><label htmlFor="opencode-oauth-code">Código de autorização</label><input id="opencode-oauth-code" value={oauthCode} onChange={(event) => setOauthCode(event.target.value)} autoComplete="off" disabled={oauthState === 'completing'} /><button type="submit" className="primary-button" disabled={oauthState === 'completing' || !oauthCode.trim()}>Concluir autorização</button></form>}
          </section>}
           {selectedProvider === 'openai' && (authMethods.openai ?? []).some((method) => method.type === 'api') && <button type="button" className="secondary-button" onClick={() => setShowApiKeyForm((shown) => !shown)} disabled={busy || visualPreview}>{showApiKeyForm ? 'Cancelar' : openaiConnected ? 'Adicionar conta OpenAI por API key' : 'Usar chave de API'}</button>}
           {connectedProviders.includes(selectedProvider) && selectedProvider !== 'openai' && selectedProvider !== 'nvidia' && (authMethods[selectedProvider] ?? []).some((method) => method.type === 'api') && <button type="button" className="secondary-button" onClick={() => { setShowApiKeyForm((shown) => !shown); setError(null); }}>{showApiKeyForm ? 'Cancelar nova conta' : 'Adicionar outra conta'}</button>}
            {(!connectedProviders.includes(selectedProvider) || selectedProvider === 'openai' && showApiKeyForm) && selectedProvider !== 'nvidia' && (authMethods[selectedProvider] ?? []).filter((method) => method.type === 'api' && (selectedProvider !== 'openai' || showApiKeyForm)).map((method) => <form className="provider-settings__keyform" key={method.label} onSubmit={(event) => void connectApiKey(event)}><label htmlFor="provider-api-key">{method.label}</label><input id="provider-api-key" type="password" autoComplete="new-password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="Cole sua chave de API" disabled={busy} /><button type="submit" className="primary-button" disabled={busy || !apiKey.trim()}>{busy ? 'Conectando…' : openaiConnected && selectedProvider === 'openai' ? 'Adicionar conta' : 'Conectar com API key'}</button><p>A chave é enviada somente à instância OpenCode deste perfil. O campo é limpo após o envio; ela não é registrada pela Normandy.{selectedProvider === 'openai' ? ' O uso da API tem cobrança separada da assinatura ChatGPT.' : ''}</p></form>)}
           {connectedProviders.includes(selectedProvider) && showApiKeyForm && selectedProvider !== 'openai' && selectedProvider !== 'nvidia' && (authMethods[selectedProvider] ?? []).filter((method) => method.type === 'api').map((method) => <form className="provider-settings__keyform" key={method.label} onSubmit={(event) => void connectApiKey(event)}><label htmlFor="provider-api-key">{method.label}</label><input id="provider-api-key" type="password" autoComplete="new-password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="Cole a chave da nova conta" disabled={busy} /><button type="submit" className="primary-button" disabled={busy || !apiKey.trim()}>{busy ? 'Conectando…' : 'Adicionar conta'}</button><p>A chave é enviada somente à instância OpenCode deste perfil. O campo é limpo após o envio.</p></form>)}
          {error && <p className="inline-error" role="alert">{error}</p>}{notice && <p className="provider-settings__notice" role="status">{notice}</p>}
        </section>
        <div className="settings-dialog__actions"><button type="button" className="primary-button" onClick={closeDialog}>Concluído</button></div>
      </section>
    </div>
  );
}
