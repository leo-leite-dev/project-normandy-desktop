// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettingsDialog } from './SettingsDialog';
import type { Provider } from '../services/opencode';
import { WorkspaceSectionContext } from './WorkspaceSectionContext';

const providers: Provider[] = [
  { id: 'openai', name: 'OpenAI', models: { 'dynamic-test-model': { id: 'dynamic-test-model', name: 'Dynamic test model', variants: { low: {}, high: {} } } } },
  { id: 'opencode', name: 'OpenCode', models: { 'big-pickle': { id: 'big-pickle', name: 'Big Pickle' } } },
  { id: 'opencode-go', name: 'OpenCode Go', models: { 'go-model-from-server': { id: 'go-model-from-server' } } },
  { id: 'nvidia', name: 'NVIDIA', models: {} },
  { id: 'anthropic', name: 'Anthropic', models: {} },
];

const baseProps = {
  endpoint: 'http://127.0.0.1:4099', otherInstanceDetected: false, providers,
  connectedProviders: ['openai', 'opencode-go'], authMethods: { openai: [
    { type: 'oauth' as const, label: 'ChatGPT Pro/Plus (browser)', methodId: 'chatgpt-browser' },
    { type: 'oauth' as const, label: 'ChatGPT Pro/Plus (headless)', methodId: 'chatgpt-device' },
    { type: 'api' as const, label: 'Manually enter API Key' },
  ], anthropic: [{ type: 'api' as const, label: 'Anthropic API key' }], nvidia: [{ type: 'api' as const, label: 'NVIDIA API key' }] },
  selectedModel: null, onSelectModel: vi.fn(), onRefreshProviders: vi.fn().mockResolvedValue(['openai', 'opencode-go']),
  accounts: {}, onSetApiKey: vi.fn().mockResolvedValue(undefined), onStartOpenAIOAuth: vi.fn().mockResolvedValue({ integrationId: 'openai', attemptId: 'attempt-fixture', methodId: 'chatgpt-browser', callbackMethod: 'auto' as const, instructions: 'Conclua no navegador' }),
  onCompleteOpenAIOAuth: vi.fn().mockResolvedValue(undefined), onCancelOpenAIOAuth: vi.fn().mockResolvedValue(undefined), onSetNvidiaApiKey: vi.fn().mockResolvedValue(undefined),
  structuredPlanning: { enabled: false, activeServerEnabled: null, restartRequired: false }, structuredPlanningObserved: false,
  onSetStructuredPlanning: vi.fn().mockImplementation(async (enabled: boolean) => ({ enabled, activeServerEnabled: null, restartRequired: false })),
  onRemoveNvidiaAuth: vi.fn().mockResolvedValue(true), onOpenPersonality: vi.fn(), onClose: vi.fn(),
};

describe('gestão visual de provedores', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('habilita planejamento central do servidor de projetos e explica o reinício seguro', async () => {
    const onSetStructuredPlanning = vi.fn().mockResolvedValue({ enabled: true, activeServerEnabled: false, restartRequired: true });
    render(<SettingsDialog {...baseProps} onSetStructuredPlanning={onSetStructuredPlanning} />);
    fireEvent.click(screen.getByRole('checkbox', { name: /Planejamento estruturado/ }));
    await waitFor(() => expect(onSetStructuredPlanning).toHaveBeenCalledWith(true));
    expect(screen.getByText(/Preferência salva\. O servidor atual ainda está usando/)).toBeTruthy();
    expect(screen.getByText(/não altera arquivos dos projetos/)).toBeTruthy();
  });

  it('confirma disponibilidade somente após observar evento nativo todowrite', () => {
    render(<SettingsDialog {...baseProps} structuredPlanning={{ enabled: true, activeServerEnabled: true, restartRequired: false }} structuredPlanningObserved />);
    expect(screen.getByText(/Todowrite confirmado nesta sessão por evento estruturado/)).toBeTruthy();
  });

  it('não declara todowrite disponível quando ainda não há evento da sessão', () => {
    render(<SettingsDialog {...baseProps} structuredPlanning={{ enabled: true, activeServerEnabled: true, restartRequired: false }} />);
    expect(screen.getByText(/ainda não confirmou um evento todowrite/)).toBeTruthy();
  });

  it('não oferece o override de ferramentas no perfil pessoal isolado', () => {
    render(<SettingsDialog {...baseProps} personalProfile />);
    expect(screen.queryByLabelText(/Planejamento estruturado/)).toBeNull();
  });

  it('exibe estado conectado e escolhe um modelo do catálogo recebido do servidor', () => {
    const onSelectModel = vi.fn();
    render(<SettingsDialog {...baseProps} selectedModel={null} onSelectModel={onSelectModel} />);
    expect(screen.getAllByText('Conectado · modelos listados')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: /OpenAI \/ ChatGPT openai/ }));
    fireEvent.change(screen.getByLabelText('Modelo padrão'), { target: { value: 'dynamic-test-model' } });
    expect(onSelectModel).toHaveBeenCalledWith({ providerID: 'openai', modelID: 'dynamic-test-model' });
  });

  it('autentica OpenCode Console pelo fluxo OAuth oficial e confirma conexão no catálogo', async () => {
    const flow = { integrationId: 'opencode', attemptId: 'attempt_opencode', methodId: 'device', callbackMethod: 'auto' as const, instructions: 'Conclua no navegador oficial' };
    const start = vi.fn().mockResolvedValue(flow);
    const complete = vi.fn().mockResolvedValue(undefined);
    const refresh = vi.fn().mockResolvedValue(['openai', 'opencode-go', 'opencode']);
    const cancel = vi.fn().mockResolvedValue(undefined);
    const context = {
      section: 'settings' as const,
      mirror: null,
      portraitUrl: null,
      mirrorLoading: false,
      mirrorError: null,
      personalConnection: 'disconnected' as const,
      navigate: vi.fn(),
      refreshMirror: vi.fn(),
      openMirrorControls: vi.fn(),
      projectProviderOAuth: { start, complete, cancel },
    };
    render(<WorkspaceSectionContext.Provider value={context}>
      <SettingsDialog {...baseProps}
        connectedProviders={['openai', 'opencode-go']}
        authMethods={{ ...baseProps.authMethods, opencode: [{ type: 'oauth', label: 'OpenCode Console account', methodId: 'device' }] }}
        selectedModel={{ providerID: 'opencode', modelID: 'big-pickle' }}
        onRefreshProviders={refresh} />
    </WorkspaceSectionContext.Provider>);

    fireEvent.click(screen.getByRole('button', { name: 'Entrar com OpenCode Console' }));
    await waitFor(() => expect(start).toHaveBeenCalledWith('opencode', 'device'));
    await waitFor(() => expect(complete).toHaveBeenCalledWith(flow, undefined));
    await waitFor(() => expect(screen.getByText('OpenCode Console conectado e confirmado pelo servidor. Catálogo e modelos atualizados.')).toBeTruthy());
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('separa credencial autenticada de catálogo de modelos configurados no perfil pessoal', () => {
    render(<SettingsDialog {...baseProps} personalProfile providers={[{ id: 'vercel', name: 'Vercel', models: {} }]} connectedProviders={['vercel']} />);
    expect(screen.getByText('Conectado · sem modelos')).toBeTruthy();
    expect(screen.getByText(/não garante cota nem inferência bem-sucedida/)).toBeTruthy();
    expect((screen.getByLabelText('Modelo padrão') as HTMLSelectElement).disabled).toBe(true);
  });

  it('apresenta conexão NVIDIA oficial e limpa a chave após registrar somente no perfil pessoal', async () => {
    const onSetNvidiaApiKey = vi.fn().mockResolvedValue(undefined);
    const onRefreshProviders = vi.fn().mockResolvedValue(['nvidia']);
    render(<SettingsDialog {...baseProps} personalProfile connectedProviders={[]} onSetNvidiaApiKey={onSetNvidiaApiKey} onRefreshProviders={onRefreshProviders} />);
    fireEvent.click(screen.getByRole('button', { name: /NVIDIA/ }));
    expect(screen.getByRole('button', { name: 'NVIDIA Build' })).toBeTruthy();
    expect(screen.getAllByText(/perfil pessoal isolado/i).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Conectar NVIDIA' }));
    fireEvent.change(screen.getByLabelText('NVIDIA API Key'), { target: { value: 'synthetic-nvidia-key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar chave ao OpenCode pessoal' }));
    await waitFor(() => expect(onSetNvidiaApiKey).toHaveBeenCalledWith('synthetic-nvidia-key'));
    await waitFor(() => expect(screen.getByText(/NVIDIA foi autenticado pelo OpenCode neste perfil/)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Conectar NVIDIA' }));
    expect((screen.getByLabelText('NVIDIA API Key') as HTMLInputElement).value).toBe('');
  });

  it('desconecta somente NVIDIA após confirmação explícita e atualiza o catálogo pessoal', async () => {
    const onRemoveNvidiaAuth = vi.fn().mockResolvedValue(true);
    const onRefreshProviders = vi.fn().mockResolvedValue([]);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<SettingsDialog {...baseProps} personalProfile providers={[{ id: 'nvidia', name: 'NVIDIA', models: { 'qwen-image-edit': { id: 'qwen-image-edit' } } }]} connectedProviders={['nvidia']} onRemoveNvidiaAuth={onRemoveNvidiaAuth} onRefreshProviders={onRefreshProviders} />);
    fireEvent.click(screen.getByRole('button', { name: 'Desconectar NVIDIA deste perfil' }));
    await waitFor(() => expect(onRemoveNvidiaAuth).toHaveBeenCalledOnce());
    expect(onRefreshProviders).toHaveBeenCalledOnce();
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('somente do perfil pessoal'));
  });

  it('permite configurar a NVIDIA pelo endpoint genérico oficial mesmo sem método no catálogo auth', () => {
    render(<SettingsDialog {...baseProps} personalProfile connectedProviders={[]} authMethods={{ nvidia: [{ type: 'oauth', label: 'unsupported fixture' }] }} />);
    fireEvent.click(screen.getByRole('button', { name: /NVIDIA/ }));
    expect((screen.getByRole('button', { name: 'Conectar NVIDIA' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Conectar NVIDIA' }));
    expect(screen.getByLabelText('NVIDIA API Key')).toBeTruthy();
  });

  it('distingue credencial registrada, registry NVIDIA e modelos efetivamente configurados', () => {
    render(<SettingsDialog {...baseProps} personalProfile providers={[{ id: 'nvidia', name: 'NVIDIA', models: {} }]} connectedProviders={['nvidia']} nvidiaCatalogState={{ connected: true, registryModelIds: ['qwen/qwen-image-edit'], configuredModelIds: [] }} />);
    expect(screen.getAllByText('Credencial registrada · sem modelos configurados')).toHaveLength(2);
    const diagnostic = screen.getByRole('status');
    expect(diagnostic.textContent).toContain('Modelos no registry local: 1. Modelos efetivamente configurados: 0.');
    expect(diagnostic.textContent).toContain('OpenCode v2.2.5');
    expect(diagnostic.textContent).toContain('não são automaticamente elegíveis para conversa ou para o Espelho');
    expect(diagnostic.textContent).not.toContain('Provider.list');
    expect(screen.getByText(/qwen\/qwen-image-edit/)).toBeTruthy();
    expect((screen.getByLabelText('Modelo padrão') as HTMLSelectElement).disabled).toBe(true);
  });

  it('só mostra variantes fornecidas pelo modelo e encaminha a variante selecionada', () => {
    const onSelectModel = vi.fn();
    render(<SettingsDialog {...baseProps} selectedModel={{ providerID: 'openai', modelID: 'dynamic-test-model' }} onSelectModel={onSelectModel} />);
    expect(screen.getByRole('option', { name: 'low' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'high' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Variante'), { target: { value: 'high' } });
    expect(onSelectModel).toHaveBeenCalledWith({ providerID: 'openai', modelID: 'dynamic-test-model', variant: 'high' });
  });

  it('não apresenta avisos de substituição ou API Key na seção OpenAI quando conectada', () => {
    render(<SettingsDialog {...baseProps} connectedProviders={['openai', 'opencode-go']} />);
    fireEvent.click(screen.getByRole('button', { name: /OpenAI \/ ChatGPT openai/ }));
    expect(screen.queryByRole('button', { name: 'Conectar com API key' })).toBeNull();
    expect(screen.queryByText(/substituí-la/)).toBeNull();
  });

  it('oferece API Key OpenAI como ação opcional e mostra detalhes apenas quando escolhida', () => {
    render(<SettingsDialog {...baseProps} connectedProviders={[]} />);
    expect(screen.queryByText(/cobrança separada da assinatura ChatGPT/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Usar chave de API' }));
    expect(screen.getByLabelText('Manually enter API Key')).toBeTruthy();
    expect(screen.getByText(/cobrança separada da assinatura ChatGPT/)).toBeTruthy();
  });

  it('permite adicionar uma conta OpenAI por API key sem desconectar a conta existente', async () => {
    const onSetApiKey = vi.fn().mockResolvedValue(undefined);
    const onRefreshProviders = vi.fn().mockResolvedValue(['openai', 'opencode-go']);
    render(<SettingsDialog {...baseProps} onSetApiKey={onSetApiKey} onRefreshProviders={onRefreshProviders} />);
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar conta OpenAI por API key' }));
    fireEvent.change(screen.getByPlaceholderText('Cole sua chave de API'), { target: { value: 'sensitive-fixture-key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar conta' }));
    await waitFor(() => expect(onSetApiKey).toHaveBeenCalledWith('openai', 'sensitive-fixture-key'));
    await waitFor(() => expect(screen.queryByPlaceholderText('Cole sua chave de API')).toBeNull());
    expect(onRefreshProviders).toHaveBeenCalledOnce();
    expect(screen.getByText('Conectada')).toBeTruthy();
  });

  it('envia chave somente após ação explícita, limpa o campo e atualiza o estado', async () => {
    const onSetApiKey = vi.fn().mockResolvedValue(undefined);
    const onRefreshProviders = vi.fn().mockResolvedValue(['openai', 'opencode-go']);
    render(<SettingsDialog {...baseProps} connectedProviders={[]} onSetApiKey={onSetApiKey} onRefreshProviders={onRefreshProviders} />);
    fireEvent.click(screen.getByRole('button', { name: /Anthropic/ }));
    fireEvent.change(screen.getByPlaceholderText('Cole sua chave de API'), { target: { value: 'synthetic-test-key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Conectar com API key' }));
    await waitFor(() => expect(onSetApiKey).toHaveBeenCalledWith('anthropic', 'synthetic-test-key'));
    await waitFor(() => expect((screen.getByPlaceholderText('Cole sua chave de API') as HTMLInputElement).value).toBe(''));
    expect(onRefreshProviders).toHaveBeenCalledOnce();
  });

  it('mostra somente conexão e ação de troca, sem identificação técnica provisória', () => {
    render(<SettingsDialog {...baseProps} />);
    expect(screen.getByText('Conectada')).toBeTruthy();
    expect(screen.queryByText(/identidade indisponível/)).toBeNull();
    expect(screen.queryByText(/OpenCode 1\.19\.4/)).toBeNull();
    expect(screen.queryByText(/OpenID Connect/)).toBeNull();
    expect(screen.queryByText(/Métodos informados pelo OpenCode/)).toBeNull();
    expect(screen.queryByText(/OpenCode Go usa sua assinatura/)).toBeNull();
    expect(screen.queryByText(/Identificação manual/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Adicionar outra conta ChatGPT' })).toBeTruthy();
  });

  it('mostra ação de autenticação apropriada quando OpenAI está desconectada', () => {
    render(<SettingsDialog {...baseProps} connectedProviders={[]} />);
    expect(within(screen.getByRole('region', { name: 'Conta OpenAI' })).getByText('Desconectada')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Entrar com ChatGPT' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Conectar com API key' })).toBeNull();
  });

  it('mantém OpenAI disponível para conexão mesmo sem modelos configurados e distingue não autenticada', () => {
    render(<SettingsDialog
      {...baseProps}
      providers={[{ id: 'openai', name: 'OpenAI', models: {} }, { id: 'nvidia', name: 'NVIDIA', models: {} }]}
      connectedProviders={['nvidia']}
      authMethods={{ openai: [{ type: 'oauth', label: 'Sign in with ChatGPT', methodId: 'chatgpt-token-sharing' }] }}
    />);
    expect(screen.getByRole('button', { name: /OpenAI \/ ChatGPT.*Disponível · sem autenticação/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Entrar com ChatGPT' })).toBeTruthy();
  });

  it('formata estado needs_auth como texto seguro e ativa/remove somente a credencial selecionada', async () => {
    const onActivateAccount = vi.fn().mockResolvedValue(undefined);
    const onRemoveAccount = vi.fn().mockResolvedValue(true);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const view = render(<SettingsDialog
      {...baseProps}
      accounts={{ openai: [
        { id: 'cred_openai_old', integrationId: 'openai', label: 'OpenCode Console', method: 'oauth', active: true },
        { id: 'cred_openai_needs_auth', integrationId: 'openai', label: 'ChatGPT secundária', method: 'oauth', active: false, status: { status: 'needs_auth', message: 'Reautorização necessária' } },
      ] }}
      onActivateAccount={onActivateAccount}
      onRemoveAccount={onRemoveAccount}
      onRefreshProviders={vi.fn().mockResolvedValue(['openai', 'opencode-go'])}
    />);
    const selector = screen.getByRole('combobox', { name: 'Conta ativa de OpenAI / ChatGPT' }) as HTMLSelectElement;
    expect(selector.options[1]?.textContent).toBe('ChatGPT secundária · OAuth · Requer autenticação');
    expect(selector.textContent).not.toContain('[object Object]');
    fireEvent.change(selector, { target: { value: 'cred_openai_needs_auth' } });
    await waitFor(() => expect(onActivateAccount).toHaveBeenCalledWith('openai', 'cred_openai_needs_auth'));
    view.rerender(<SettingsDialog
      {...baseProps}
      accounts={{ openai: [
        { id: 'cred_openai_old', integrationId: 'openai', label: 'OpenCode Console', method: 'oauth', active: false },
        { id: 'cred_openai_needs_auth', integrationId: 'openai', label: 'ChatGPT secundária', method: 'oauth', active: true, status: { status: 'needs_auth', message: 'Reautorização necessária' } },
      ] }}
      onActivateAccount={onActivateAccount}
      onRemoveAccount={onRemoveAccount}
      onRefreshProviders={vi.fn().mockResolvedValue(['openai', 'opencode-go'])}
    />);
    fireEvent.click(screen.getByRole('button', { name: 'Remover conta ativa' }));
    await waitFor(() => expect(onRemoveAccount).toHaveBeenCalledWith('openai', 'cred_openai_needs_auth'));
    expect(onRemoveAccount).toHaveBeenCalledTimes(1);
  });

  it('marca os dados de captura como fictícios e desativa ações reais na prévia visual', () => {
    render(<SettingsDialog {...baseProps} visualPreview />);
    expect(screen.getByText(/PRÉVIA VISUAL — estado de conexão ilustrativo/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Adicionar outra conta ChatGPT' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Atualizar provedores' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('inicia o método browser oficial e só informa conclusão após confirmação do OpenCode', async () => {
    const flow = { integrationId: 'openai', attemptId: 'attempt-fixture', methodId: 'chatgpt-browser', callbackMethod: 'auto' as const, instructions: 'Conclua na página oficial' };
    const onStartOpenAIOAuth = vi.fn().mockResolvedValue(flow);
    const onCompleteOpenAIOAuth = vi.fn().mockResolvedValue(undefined);
    const onRefreshProviders = vi.fn().mockResolvedValue(['openai', 'opencode-go']);
    const authMethods = { openai: [
      { type: 'oauth' as const, label: 'ChatGPT Pro/Plus (browser)', methodId: 'chatgpt-browser' },
      { type: 'oauth' as const, label: 'ChatGPT Pro/Plus (headless)', methodId: 'chatgpt-device' },
    ] };
    render(<SettingsDialog {...baseProps} connectedProviders={[]} authMethods={authMethods} onStartOpenAIOAuth={onStartOpenAIOAuth} onCompleteOpenAIOAuth={onCompleteOpenAIOAuth} onRefreshProviders={onRefreshProviders} />);
    fireEvent.click(screen.getByRole('button', { name: 'Entrar com ChatGPT' }));
    await waitFor(() => expect(onStartOpenAIOAuth).toHaveBeenCalledWith('chatgpt-browser'));
    await waitFor(() => expect(onCompleteOpenAIOAuth).toHaveBeenCalledWith(flow, undefined));
    await waitFor(() => expect(screen.getByText('Conta conectada pelo OpenCode. Os provedores e modelos foram atualizados.')).toBeTruthy());
    expect(onRefreshProviders).toHaveBeenCalledOnce();
  });

  it('habilita Entrar com ChatGPT no método OAuth oficial do OpenCode v2.2.5', async () => {
    const flow = { integrationId: 'openai', attemptId: 'attempt-entry-v2', methodId: 'chatgpt-token-sharing', callbackMethod: 'auto' as const, instructions: 'Conclua no navegador oficial.' };
    const onStartOpenAIOAuth = vi.fn().mockResolvedValue(flow);
    const onCompleteOpenAIOAuth = vi.fn().mockResolvedValue(undefined);
    const authMethods = { openai: [{ type: 'oauth' as const, label: 'Sign in with ChatGPT', methodId: 'chatgpt-token-sharing' }] };
    render(<SettingsDialog {...baseProps} connectedProviders={[]} authMethods={authMethods} onStartOpenAIOAuth={onStartOpenAIOAuth} onCompleteOpenAIOAuth={onCompleteOpenAIOAuth} />);
    const button = screen.getByRole('button', { name: 'Entrar com ChatGPT' }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    await waitFor(() => expect(onStartOpenAIOAuth).toHaveBeenCalledWith('chatgpt-token-sharing'));
  });

  it('habilita e inicia o método ChatGPT oficial da API v2.2.5 pelo methodID', async () => {
    const flow = { integrationId: 'openai', attemptId: 'attempt-v2', methodId: 'chatgpt-token-sharing', callbackMethod: 'auto' as const, instructions: 'Conclua no navegador oficial.' };
    const onStartOpenAIOAuth = vi.fn().mockResolvedValue(flow);
    const onCompleteOpenAIOAuth = vi.fn().mockResolvedValue(undefined);
    const authMethods = { openai: [
      { type: 'oauth' as const, label: 'Sign in with ChatGPT', methodId: 'chatgpt-token-sharing' },
      { type: 'oauth' as const, label: 'Codex browser (legacy)', methodId: 'chatgpt-browser' },
    ] };
    render(<SettingsDialog {...baseProps} authMethods={authMethods} onStartOpenAIOAuth={onStartOpenAIOAuth} onCompleteOpenAIOAuth={onCompleteOpenAIOAuth} />);
    const switchButton = screen.getByRole('button', { name: 'Adicionar outra conta ChatGPT' }) as HTMLButtonElement;
    expect(switchButton.disabled).toBe(false);
    expect((screen.getByLabelText('Método de autorização ChatGPT') as HTMLSelectElement).value).toBe('chatgpt-browser');
    expect(screen.getByText(/reutilizar o registro OAuth da conta ativa/)).toBeTruthy();
    fireEvent.click(switchButton);
    expect(screen.getByRole('alertdialog', { name: 'Adicionar outra conta ChatGPT?' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    await waitFor(() => expect(onStartOpenAIOAuth).toHaveBeenCalledWith('chatgpt-browser'));
  });

  it('bloqueia adicionar outra conta pelo método que reutiliza client_id quando não há fallback', () => {
    render(<SettingsDialog {...baseProps} authMethods={{ openai: [
      { type: 'oauth', label: 'Sign in with ChatGPT', methodId: 'chatgpt-token-sharing' },
    ] }} />);
    expect(screen.getByText(/reutilizar o client_id da conta ativa/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Adicionar outra conta ChatGPT' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('mostra a conta ativa e cancela uma tentativa pendente pelo endpoint OpenCode', async () => {
    const flow = { integrationId: 'openai', attemptId: 'attempt-cancel', methodId: 'chatgpt-browser', callbackMethod: 'code' as const, instructions: 'Conclua no navegador oficial.' };
    const onStartOpenAIOAuth = vi.fn().mockResolvedValue(flow);
    const onCancelOpenAIOAuth = vi.fn().mockResolvedValue(undefined);
    render(<SettingsDialog
      {...baseProps}
      accounts={{ openai: [{ id: 'cred_active', integrationId: 'openai', label: 'Conta Trabalho', method: 'oauth', active: true }] }}
      authMethods={{ openai: [{ type: 'oauth', label: 'Codex browser (legacy)', methodId: 'chatgpt-browser' }] }}
      onStartOpenAIOAuth={onStartOpenAIOAuth}
      onCancelOpenAIOAuth={onCancelOpenAIOAuth}
    />);
    expect(screen.getByText('Conta ativa: Conta Trabalho · OAuth')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar outra conta ChatGPT' }));
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancelar tentativa' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar tentativa' }));
    await waitFor(() => expect(onCancelOpenAIOAuth).toHaveBeenCalledWith(flow));
    expect(screen.queryByText(/Aguardando confirmação oficial/)).toBeNull();
    expect(screen.getByText(/Tentativa OAuth cancelada/)).toBeTruthy();
    expect(screen.getByText('Conta ativa: Conta Trabalho · OAuth')).toBeTruthy();
  });

  it('cancela automaticamente uma tentativa que ultrapassa cinco minutos', async () => {
    vi.useFakeTimers();
    try {
      const flow = { integrationId: 'openai', attemptId: 'attempt-timeout', methodId: 'chatgpt-browser', callbackMethod: 'code' as const, instructions: 'Conclua no navegador oficial.' };
      const onStartOpenAIOAuth = vi.fn().mockResolvedValue(flow);
      const onCancelOpenAIOAuth = vi.fn().mockResolvedValue(undefined);
      render(<SettingsDialog {...baseProps} connectedProviders={[]} authMethods={{ openai: [{ type: 'oauth', label: 'Codex browser (legacy)', methodId: 'chatgpt-browser' }] }} onStartOpenAIOAuth={onStartOpenAIOAuth} onCancelOpenAIOAuth={onCancelOpenAIOAuth} />);
      fireEvent.click(screen.getByRole('button', { name: 'Entrar com ChatGPT' }));
      await act(async () => { await Promise.resolve(); });
      expect(screen.getByRole('button', { name: 'Cancelar tentativa' })).toBeTruthy();
      await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60 * 1_000); });
      expect(onCancelOpenAIOAuth).toHaveBeenCalledWith(flow);
      expect(screen.queryByText(/Aguardando confirmação oficial/)).toBeNull();
      expect(screen.getByText(/tentativa OAuth expirou e foi cancelada/i)).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('exige confirmação para trocar conta e mantém o status anterior após falha OAuth', async () => {
    const onCompleteOpenAIOAuth = vi.fn().mockRejectedValue(new Error('O OpenCode não conseguiu concluir. A credencial anterior, se existente, foi preservada.'));
    render(<SettingsDialog {...baseProps} onCompleteOpenAIOAuth={onCompleteOpenAIOAuth} />);
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar outra conta ChatGPT' }));
    expect(screen.getByRole('alertdialog', { name: 'Adicionar outra conta ChatGPT?' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    await waitFor(() => expect(onCompleteOpenAIOAuth).toHaveBeenCalledWith(expect.objectContaining({ integrationId: 'openai' }), undefined));
    await waitFor(() => expect(screen.getByText('Falha na autenticação')).toBeTruthy());
    expect(screen.getAllByText('Conectado · modelos listados')).toHaveLength(2);
    expect(screen.getByText(/A credencial anterior, se existente, foi preservada/)).toBeTruthy();
  });

  it('não declara conexão se callback respondeu sucesso mas OpenCode não lista OpenAI conectada', async () => {
    const onCompleteOpenAIOAuth = vi.fn().mockResolvedValue(undefined);
    const onRefreshProviders = vi.fn().mockResolvedValue(['opencode-go']);
    render(<SettingsDialog {...baseProps} connectedProviders={[]} onCompleteOpenAIOAuth={onCompleteOpenAIOAuth} onRefreshProviders={onRefreshProviders} />);
    fireEvent.click(screen.getByRole('button', { name: 'Entrar com ChatGPT' }));
    await waitFor(() => expect(screen.getByText(/callback foi concluído, mas o OpenCode ainda não lista OpenAI como conectada/)).toBeTruthy());
    expect(screen.queryByText('Autenticação concluída')).toBeNull();
  });

});
