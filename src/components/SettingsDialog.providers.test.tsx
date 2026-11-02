// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettingsDialog } from './SettingsDialog';
import type { Provider } from '../services/opencode';

const providers: Provider[] = [
  { id: 'openai', name: 'OpenAI', models: { 'dynamic-test-model': { id: 'dynamic-test-model', name: 'Dynamic test model', variants: { low: {}, high: {} } } } },
  { id: 'opencode-go', name: 'OpenCode Go', models: { 'go-model-from-server': { id: 'go-model-from-server' } } },
  { id: 'nvidia', name: 'NVIDIA', models: {} },
  { id: 'anthropic', name: 'Anthropic', models: {} },
];

const baseProps = {
  endpoint: 'http://127.0.0.1:4099', otherInstanceDetected: false, providers,
  connectedProviders: ['openai', 'opencode-go'], authMethods: { openai: [
    { type: 'oauth' as const, label: 'ChatGPT Pro/Plus (browser)' },
    { type: 'oauth' as const, label: 'ChatGPT Pro/Plus (headless)' },
    { type: 'api' as const, label: 'Manually enter API Key' },
  ], anthropic: [{ type: 'api' as const, label: 'Anthropic API key' }], nvidia: [{ type: 'api' as const, label: 'NVIDIA API key' }] },
  selectedModel: null, onSelectModel: vi.fn(), onRefreshProviders: vi.fn().mockResolvedValue(['openai', 'opencode-go']),
  onSetApiKey: vi.fn().mockResolvedValue(undefined), onStartOpenAIOAuth: vi.fn().mockResolvedValue({ methodIndex: 0, callbackMethod: 'auto' as const, instructions: 'Conclua no navegador' }),
  onCompleteOpenAIOAuth: vi.fn().mockResolvedValue(undefined), onSetNvidiaApiKey: vi.fn().mockResolvedValue(undefined),
  onRemoveNvidiaAuth: vi.fn().mockResolvedValue(true), onOpenPersonality: vi.fn(), onClose: vi.fn(),
};

describe('gestão visual de provedores', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('exibe estado conectado e escolhe um modelo do catálogo recebido do servidor', () => {
    const onSelectModel = vi.fn();
    render(<SettingsDialog {...baseProps} selectedModel={null} onSelectModel={onSelectModel} />);
    expect(screen.getAllByText('Autenticado · modelos listados')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: /OpenAI/ }));
    fireEvent.change(screen.getByLabelText('Modelo padrão'), { target: { value: 'dynamic-test-model' } });
    expect(onSelectModel).toHaveBeenCalledWith({ providerID: 'openai', modelID: 'dynamic-test-model' });
  });

  it('separa credencial autenticada de catálogo de modelos configurados no perfil pessoal', () => {
    render(<SettingsDialog {...baseProps} personalProfile providers={[{ id: 'vercel', name: 'Vercel', models: {} }]} connectedProviders={['vercel']} />);
    expect(screen.getByText('Autenticado · sem modelos')).toBeTruthy();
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
    expect(diagnostic.textContent).toContain('Provider.list (limit.context ausente)');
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
    fireEvent.click(screen.getByRole('button', { name: /OpenAI/ }));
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
    expect(screen.getByRole('button', { name: 'Trocar conta ChatGPT' })).toBeTruthy();
  });

  it('mostra ação de autenticação apropriada quando OpenAI está desconectada', () => {
    render(<SettingsDialog {...baseProps} connectedProviders={[]} />);
    expect(screen.getByText('Desconectada')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Entrar com ChatGPT' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Conectar com API key' })).toBeNull();
  });

  it('marca os dados de captura como fictícios e desativa ações reais na prévia visual', () => {
    render(<SettingsDialog {...baseProps} visualPreview />);
    expect(screen.getByText(/PRÉVIA VISUAL — estado de conexão ilustrativo/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Trocar conta ChatGPT' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Atualizar provedores' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('inicia o método browser oficial e só informa conclusão após confirmação do OpenCode', async () => {
    const onStartOpenAIOAuth = vi.fn().mockResolvedValue({ methodIndex: 0, callbackMethod: 'auto' as const, instructions: 'Conclua na página oficial' });
    const onCompleteOpenAIOAuth = vi.fn().mockResolvedValue(undefined);
    const onRefreshProviders = vi.fn().mockResolvedValue(['openai', 'opencode-go']);
    const authMethods = { openai: [
      { type: 'oauth' as const, label: 'ChatGPT Pro/Plus (browser)' },
      { type: 'oauth' as const, label: 'ChatGPT Pro/Plus (headless)' },
    ] };
    render(<SettingsDialog {...baseProps} connectedProviders={[]} authMethods={authMethods} onStartOpenAIOAuth={onStartOpenAIOAuth} onCompleteOpenAIOAuth={onCompleteOpenAIOAuth} onRefreshProviders={onRefreshProviders} />);
    fireEvent.click(screen.getByRole('button', { name: 'Entrar com ChatGPT' }));
    await waitFor(() => expect(onStartOpenAIOAuth).toHaveBeenCalledWith(0));
    await waitFor(() => expect(onCompleteOpenAIOAuth).toHaveBeenCalledWith(0, undefined));
    await waitFor(() => expect(screen.getByText('Conta conectada pelo OpenCode. Os provedores e modelos foram atualizados.')).toBeTruthy());
    expect(onRefreshProviders).toHaveBeenCalledOnce();
  });

  it('exige confirmação para trocar conta e mantém o status anterior após falha OAuth', async () => {
    const onCompleteOpenAIOAuth = vi.fn().mockRejectedValue(new Error('O OpenCode não conseguiu concluir. A credencial anterior, se existente, foi preservada.'));
    render(<SettingsDialog {...baseProps} onCompleteOpenAIOAuth={onCompleteOpenAIOAuth} />);
    fireEvent.click(screen.getByRole('button', { name: 'Trocar conta ChatGPT' }));
    expect(screen.getByRole('alertdialog', { name: 'Trocar conta ChatGPT?' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    await waitFor(() => expect(onCompleteOpenAIOAuth).toHaveBeenCalledWith(0, undefined));
    await waitFor(() => expect(screen.getByText('Falha na autenticação')).toBeTruthy());
    expect(screen.getAllByText('Autenticado · modelos listados')).toHaveLength(2);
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
