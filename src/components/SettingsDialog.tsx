import { useState, type FormEvent } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';
import { LoaderCircle, RefreshCw, X } from 'lucide-react';
import type { ModelSelection, OAuthStart, Provider, ProviderAuthMethod } from '../services/opencode';
import type { PersonalProviderCatalogState } from '../types';

interface Props {
  endpoint: string | null;
  otherInstanceDetected: boolean;
  providers: Provider[];
  connectedProviders: string[];
  authMethods: Record<string, ProviderAuthMethod[]>;
  selectedModel: ModelSelection | null;
  onSelectModel: (model: ModelSelection | null) => void;
  onRefreshProviders: () => Promise<string[]>;
  onSetApiKey: (providerID: string, apiKey: string) => Promise<void>;
  onSetNvidiaApiKey?: (apiKey: string) => Promise<void>;
  onRemoveNvidiaAuth?: () => Promise<boolean>;
  nvidiaCatalogState?: PersonalProviderCatalogState;
  onStartOpenAIOAuth: (methodIndex: number) => Promise<OAuthStart>;
  onCompleteOpenAIOAuth: (methodIndex: number, code?: string) => Promise<void>;
  visualPreview?: boolean;
  personalProfile?: boolean;
  onOpenPersonality: () => void;
  onClose: () => void;
}

const providerTitle = (provider: Provider) => provider.id === 'openai'
  ? 'OpenAI / ChatGPT'
  : provider.id === 'opencode-go' ? 'OpenCode Go' : provider.name ?? provider.id;

export function SettingsDialog({
  endpoint, otherInstanceDetected, providers, connectedProviders, authMethods, selectedModel,
  onSelectModel, onRefreshProviders, onSetApiKey, onSetNvidiaApiKey, onRemoveNvidiaAuth, nvidiaCatalogState, onStartOpenAIOAuth, onCompleteOpenAIOAuth, visualPreview = false, personalProfile = false, onOpenPersonality, onClose,
}: Props) {
  const [selectedProvider, setSelectedProvider] = useState(selectedModel?.providerID ?? providers[0]?.id ?? 'openai');
  const [apiKey, setApiKey] = useState('');
  const [showApiKeyForm, setShowApiKeyForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [oauthState, setOauthState] = useState<'idle' | 'starting' | 'waiting' | 'completing' | 'completed' | 'failed'>('idle');
  const [oauthFlow, setOauthFlow] = useState<OAuthStart | null>(null);
  const [oauthCode, setOauthCode] = useState('');
  const [confirmAccountSwitch, setConfirmAccountSwitch] = useState(false);
  const provider = providers.find((item) => item.id === selectedProvider);
  const modelEntries = Object.values(provider?.models ?? {});
  const openaiConnected = connectedProviders.includes('openai');
  const nvidiaConnected = connectedProviders.includes('nvidia');

  async function refresh() {
    setBusy(true); setError(null); setNotice(null);
    try {
      await onRefreshProviders();
      setNotice('Catálogo e estado de conexão atualizados pelo OpenCode.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível atualizar os provedores.');
    } finally { setBusy(false); }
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
      await onCompleteOpenAIOAuth(flow.methodIndex, code?.trim());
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
      setOauthState('failed'); setOauthFlow(null); setOauthCode('');
      setError(reason instanceof Error ? reason.message : 'A autorização não foi concluída. A credencial anterior foi preservada.');
      setNotice(null);
    }
  }

  async function beginOpenAIOAuth() {
    const methodIndex = (authMethods.openai ?? []).findIndex(
      (method) => method.type === 'oauth' && method.label === 'ChatGPT Pro/Plus (browser)',
    );
    if (methodIndex < 0) {
      setError('O OpenCode não oferece neste momento o método OAuth ChatGPT pelo navegador.');
      return;
    }
    setOauthState('starting'); setError(null); setNotice('Solicitando autorização ao OpenCode…'); setConfirmAccountSwitch(false);
    try {
      const flow = await onStartOpenAIOAuth(methodIndex);
      setOauthFlow(flow); setOauthState('waiting'); setNotice(flow.instructions);
      if (flow.callbackMethod === 'auto') void completeOpenAIOAuth(flow);
    } catch (reason) {
      setOauthState('failed'); setNotice(null);
      setError(reason instanceof Error ? reason.message : 'Não foi possível iniciar a autorização oficial do OpenCode.');
    }
  }

  function requestOpenAIOAuth() {
    if (openaiConnected) setConfirmAccountSwitch(true);
    else void beginOpenAIOAuth();
  }

  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="settings-dialog settings-dialog--providers" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <header><div><span className="eyebrow">PREFERÊNCIAS LOCAIS</span><h2 id="settings-title">Configurações</h2></div><button className="icon-button" onClick={onClose} aria-label="Fechar configurações"><X size={17} /></button></header>
        <section className="service-settings">
          <span className="eyebrow">SERVIDOR OPENCODE</span><strong>Gerenciado pela Normandy</strong>
          <p>{endpoint ? `Conectado em ${endpoint}` : 'A Normandy inicia automaticamente o servidor local quando a janela abre.'}</p>
          <p>Comunicação local por loopback e senha temporária mantida no processo nativo.</p>
          {otherInstanceDetected && <p className="service-settings__notice">Outra instância OpenCode não foi reutilizada; a Normandy iniciou seu próprio servidor.</p>}
        </section>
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
                : hasConfiguredModels ? 'Autenticado · modelos listados' : 'Autenticado · sem modelos'
              : 'Não autenticado';
            return <button key={item.id} type="button" className={`provider-option${authenticated ? ' provider-option--connected' : ''}${selectedProvider === item.id ? ' provider-option--selected' : ''}`} onClick={() => { setSelectedProvider(item.id); setApiKey(''); setShowApiKeyForm(false); setError(null); }}><span><strong>{providerTitle(item)}</strong><small>{item.id}</small></span><span className={`provider-state${authenticated ? ' provider-state--connected' : ''}`}>{stateLabel}</span></button>;
          })}</div>}
           {provider && <div className="provider-settings__controls"><label htmlFor="default-model">Modelo padrão</label><select id="default-model" value={selectedModel?.providerID === provider.id ? selectedModel.modelID : ''} disabled={!connectedProviders.includes(provider.id) || modelEntries.length === 0} onChange={(event) => onSelectModel(event.target.value ? { providerID: provider.id, modelID: event.target.value } : null)}><option value="">{connectedProviders.includes(provider.id) ? 'Selecione um modelo' : 'Conecte o provedor para listar modelos'}</option>{selectedModel?.providerID === provider.id && !provider.models?.[selectedModel.modelID] && <option value={selectedModel.modelID}>Indisponível: {selectedModel.modelID}</option>}{modelEntries.map((model) => <option key={model.id} value={model.id}>{model.name ?? model.id}</option>)}</select>
             {selectedModel?.providerID === provider.id && Object.keys(provider.models?.[selectedModel.modelID]?.variants ?? {}).length > 0 && <><label htmlFor="default-variant">Variante</label><select id="default-variant" value={selectedModel.variant ?? ''} onChange={(event) => onSelectModel({ ...selectedModel, variant: event.target.value || undefined })}><option value="">Padrão do modelo</option>{Object.keys(provider.models?.[selectedModel.modelID]?.variants ?? {}).map((variant) => <option key={variant} value={variant}>{variant}</option>)}</select></>}
           </div>}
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
            {personalProfile && nvidiaConnected && !modelEntries.length && <div className="provider-settings__notice" role="status"><p>O OpenCode indica uma credencial NVIDIA registrada; isso não comprova que a chave esteja válida para inferência. Modelos no registry local: {nvidiaCatalogState?.registryModelIds.length ?? 0}. Modelos efetivamente configurados: {nvidiaCatalogState?.configuredModelIds.length ?? 0}. A Normandy não os oferece para uso até aparecerem na configuração efetiva deste perfil.</p>{(nvidiaCatalogState?.registryModelIds.length ?? 0) > 0 && (nvidiaCatalogState?.configuredModelIds.length ?? 0) === 0 && <p>Diagnóstico OpenCode 1.19.4: a configuração do modelo de imagem NVIDIA (Qwen Image Edit, com limites context/output iguais a 0 no registry) faz o endpoint /provider falhar em Provider.list (limit.context ausente). A Normandy não inventa limites para contornar isso; os modelos permanecem indisponíveis neste perfil.</p>}{(nvidiaCatalogState?.registryModelIds.length ?? 0) > 0 && <p>IDs do registry ainda não selecionáveis: {nvidiaCatalogState!.registryModelIds.slice(0, 6).join(', ')}{nvidiaCatalogState!.registryModelIds.length > 6 ? ', …' : ''}</p>}<p>Atualizar o catálogo consulta novamente a configuração efetiva. Confira também o acesso da chave em NVIDIA Build.</p></div>}
            {!nvidiaConnected && showApiKeyForm && <form className="provider-settings__keyform" onSubmit={(event) => void connectApiKey(event)}>
              <label htmlFor="nvidia-api-key">NVIDIA API Key</label>
              <input id="nvidia-api-key" type="password" autoComplete="new-password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="Cole sua NVIDIA API key" disabled={busy || visualPreview} />
              <button type="submit" className="primary-button" disabled={busy || visualPreview || !apiKey.trim()}>{busy ? 'Conectando NVIDIA…' : 'Enviar chave ao OpenCode pessoal'}</button>
              <p>O OpenCode 1.19.4 recebe a chave por PUT /auth/nvidia. Ela não é copiada ao perfil dos projetos; o campo é limpo após a tentativa.</p>
            </form>}
          </section>}
          {selectedProvider === 'openai' && <section className="openai-account" aria-label="Conta OpenAI">
            <div className="openai-account__header"><div><span className="eyebrow">OPENAI / CHATGPT</span><strong className={`provider-state${openaiConnected ? ' provider-state--connected' : ''}`}>{oauthState === 'waiting' || oauthState === 'completing' || oauthState === 'starting' ? 'Aguardando autenticação' : oauthState === 'failed' ? 'Falha na autenticação' : openaiConnected ? personalProfile ? 'Autenticação configurada · inferência não validada' : 'Conectada' : 'Desconectada'}</strong></div><span className="openai-account__mark">AI</span></div>
            <button type="button" className="primary-button" onClick={requestOpenAIOAuth} disabled={visualPreview || oauthState === 'starting' || oauthState === 'waiting' || oauthState === 'completing' || !(authMethods.openai ?? []).some((method) => method.type === 'oauth' && method.label === 'ChatGPT Pro/Plus (browser)')}>{oauthState === 'starting' ? 'Abrindo autorização…' : openaiConnected ? 'Trocar conta ChatGPT' : 'Entrar com ChatGPT'}</button>
            {confirmAccountSwitch && <div className="openai-account__confirm" role="alertdialog" aria-labelledby="account-switch-title"><strong id="account-switch-title">Trocar conta ChatGPT?</strong><p>Continue no navegador para autorizar a conta que deseja usar.</p><div><button type="button" className="secondary-button" onClick={() => setConfirmAccountSwitch(false)}>Cancelar</button><button type="button" className="primary-button" onClick={() => void beginOpenAIOAuth()}>Continuar</button></div></div>}
            {oauthFlow && <div className="openai-account__flow" role="status"><LoaderCircle className="spin" size={15} /><span>{oauthFlow.callbackMethod === 'auto' ? 'Aguardando o callback oficial do OpenCode. Você pode concluir ou cancelar na página OpenAI aberta no navegador.' : oauthFlow.instructions}</span></div>}
            {oauthFlow?.callbackMethod === 'code' && <form className="provider-settings__keyform" onSubmit={(event) => { event.preventDefault(); void completeOpenAIOAuth(oauthFlow, oauthCode); }}><label htmlFor="openai-oauth-code">Código de autorização</label><input id="openai-oauth-code" value={oauthCode} onChange={(event) => setOauthCode(event.target.value)} autoComplete="off" disabled={oauthState === 'completing'} /><button type="submit" className="primary-button" disabled={oauthState === 'completing' || !oauthCode.trim()}>Concluir autorização</button></form>}
            {oauthState === 'completing' && <p className="provider-settings__empty">Validando com o OpenCode; isso pode levar alguns minutos. Não feche a Normandy.</p>}
          </section>}
          {selectedProvider === 'openai' && !openaiConnected && (authMethods.openai ?? []).some((method) => method.type === 'api') && <button type="button" className="secondary-button" onClick={() => setShowApiKeyForm((shown) => !shown)}>{showApiKeyForm ? 'Cancelar' : 'Usar chave de API'}</button>}
          {!connectedProviders.includes(selectedProvider) && selectedProvider !== 'nvidia' && (authMethods[selectedProvider] ?? []).filter((method) => method.type === 'api' && (selectedProvider !== 'openai' || showApiKeyForm)).map((method) => <form className="provider-settings__keyform" key={method.label} onSubmit={(event) => void connectApiKey(event)}><label htmlFor="provider-api-key">{method.label}</label><input id="provider-api-key" type="password" autoComplete="new-password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="Cole sua chave de API" disabled={busy} /><button type="submit" className="primary-button" disabled={busy || !apiKey.trim()}>{busy ? 'Conectando…' : 'Conectar com API key'}</button><p>A chave é enviada somente à instância OpenCode deste perfil. O campo é limpo após o envio; ela não é registrada pela Normandy.{selectedProvider === 'openai' ? ' O uso da API tem cobrança separada da assinatura ChatGPT.' : ''}</p></form>)}
          {error && <p className="inline-error" role="alert">{error}</p>}{notice && <p className="provider-settings__notice" role="status">{notice}</p>}
        </section>
        <div className="settings-dialog__actions"><button type="button" className="primary-button" onClick={onClose}>Concluído</button></div>
      </section>
    </div>
  );
}
