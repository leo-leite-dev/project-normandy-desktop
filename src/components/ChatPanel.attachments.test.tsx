// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const { invokeMock, isTauriMock } = vi.hoisted(() => ({ invokeMock: vi.fn(), isTauriMock: vi.fn(() => true) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock, isTauri: isTauriMock }));
import { ChatPanel } from './ChatPanel';
import { PROJECT_ASSET_PATH_USE_EVENT, projectAssetScopeKey } from '../services/project-assets';
import type { Provider } from '../services/opencode';
import { CONTINUATION_PROMPT } from '../services/opencode-events';
import { workspaceStateStore } from '../services/workspace-state';
import type { ChatAttachment, ChatMessage } from '../types';

const providers: Provider[] = [{ id: 'vision-provider', name: 'Vision', models: {
  'vision-model': { id: 'vision-model', capabilities: { input: { image: true, text: true } } },
} }];
const visualAnalysisProviders: Provider[] = [
  { id: 'openai', name: 'OpenAI', models: { 'gpt-5.5': { id: 'gpt-5.5', capabilities: { input: { image: true, text: true }, output: { text: true } }, variants: { high: {} } } } },
  { id: 'opencode', name: 'OpenCode', models: { 'big-pickle': { id: 'big-pickle', capabilities: { input: { image: true, text: true }, output: { text: true } } } } },
];

const baseProps = {
  messages: [], connection: 'connected' as const, sending: false, canCancel: false, error: null,
  onSend: vi.fn().mockResolvedValue(true), onCancel: vi.fn().mockResolvedValue(undefined),
  demoLabel: null, openReportOnMount: false, providers,
  selectedModel: { providerID: 'vision-provider', modelID: 'vision-model' }, onSelectModel: vi.fn(),
  executionLabel: 'Normandy pronta', executionStatus: 'idle' as const, freeMode: false,
  canPrepareContinuation: false, onPrepareContinuation: vi.fn().mockResolvedValue(false),
};

function pngFile(name: string, marker = 1): File {
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, marker, 2]);
  const file = new File([bytes], name, { type: 'image/png' });
  Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.slice().buffer });
  return file;
}

function jpegFile(name: string, marker = 1): File {
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xdb, marker, 0xff, 0xd9]);
  const file = new File([bytes], name, { type: 'image/jpeg' });
  Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.slice().buffer });
  return file;
}

function worktreeSnapshot(directory: string) {
  return {
    repositoryRoot: directory, selectedDirectory: directory, projectRelativePath: '',
    worktrees: [{ path: directory, projectDirectory: directory, projectDirectoryAvailable: true,
      branch: 'feature', head: '1'.repeat(40), current: true, detached: false, dirty: false, changedFiles: 0, locked: false, prunable: false }],
  };
}

function plainProjectSnapshot(directory: string) {
  return {
    repositoryRoot: directory, selectedDirectory: directory, projectRelativePath: '',
    worktrees: [{ path: directory, projectDirectory: directory, projectDirectoryAvailable: true,
      versionControl: 'none', branch: null, head: '', current: true, detached: false,
      dirty: false, changedFiles: 0, locked: false, prunable: false }],
  };
}

function fillVisualRoute(route = '/test-page') {
  fireEvent.change(screen.getByRole('textbox', { name: 'Rota da página' }), { target: { value: route } });
}

describe('anexos e comparação visual', () => {
  beforeEach(() => {
    workspaceStateStore.reset();
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
    invokeMock.mockReset();
    isTauriMock.mockReturnValue(true);
    invokeMock.mockImplementation(async (command: string, args?: { directory?: string; attachment?: { filename: string; mime: string; size: number } }) => {
      if (command === 'project_worktrees') return worktreeSnapshot(args?.directory ?? 'C:/work/site');
      if (command === 'project_asset_import' && args?.attachment) {
        const assetId = 'a'.repeat(64);
        return { assetId, profileId: 'project', projectId: 'project-hash', filename: args.attachment.filename, mime: args.attachment.mime, size: args.attachment.size, sha256: assetId, addedAt: 1, available: true, fileAvailable: true, referenceCount: 0, exports: [] };
      }
      if (command === 'project_asset_read') return { asset: { assetId: 'a'.repeat(64), profileId: 'project', projectId: 'project-hash', filename: 'asset.png', mime: 'image/png', size: 4, sha256: 'a'.repeat(64), addedAt: 1, available: true, fileAvailable: true, referenceCount: 0, exports: [] }, dataUrl: 'data:image/png;base64,AAAA' };
      throw new Error(`unexpected command ${command}`);
    });
  });
  afterEach(() => { cleanup(); workspaceStateStore.reset(); vi.clearAllMocks(); isTauriMock.mockReturnValue(true); });

  it('prepara para o OpenCode somente o caminho e SHA verificados da worktree ativa', async () => {
    const scope = projectAssetScopeKey({ directory: 'C:/repo', personal: false });
    render(<ChatPanel {...baseProps} assetDirectory="C:/repo" />);
    const draft = screen.getByRole('textbox', { name: 'Mensagem' }) as HTMLTextAreaElement;
    fireEvent.change(draft, { target: { value: 'Abra o arquivo copiado.' } });
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('project_worktrees', { directory: 'C:/repo' }));

    window.dispatchEvent(new CustomEvent(PROJECT_ASSET_PATH_USE_EVENT, { detail: {
      projectId: scope, worktreeDirectory: 'C:/repo', filename: 'track.wav', assetId: 'b'.repeat(64), sha256: 'b'.repeat(64),
      absolutePath: 'C:/repo/src/assets/audio/track.wav', relativePath: 'src/assets/audio/track.wav',
    } }));

    await waitFor(() => expect(draft.value).toContain('C:/repo/src/assets/audio/track.wav'));
    expect(draft.value).toContain('track.wav');
    expect(draft.value).toContain('SHA-256: ' + 'b'.repeat(64));
    act(() => window.dispatchEvent(new CustomEvent(PROJECT_ASSET_PATH_USE_EVENT, { detail: {
      projectId: scope, worktreeDirectory: 'C:/repo-worktrees/other', filename: 'wrong.wav', assetId: 'c'.repeat(64), sha256: 'c'.repeat(64),
      absolutePath: 'C:/repo-worktrees/other/other.wav', relativePath: 'other.wav',
    } })));
    await waitFor(() => expect(draft.value).toContain('track.wav'));
    expect(draft.value).not.toContain('wrong.wav');
  });

  it('mantém a biblioteca pessoal acessível no Chat sem recolocar Assets na sidebar', async () => {
    const personalAsset = {
      assetId: 'f'.repeat(64), profileId: 'personal', projectId: 'e'.repeat(64), filename: 'personal-reference.png',
      mime: 'image/png', size: 10, sha256: 'f'.repeat(64), addedAt: 1, available: true, fileAvailable: true,
      referenceCount: 0, exports: [],
    };
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'personal_assets_list') return [personalAsset];
      throw new Error(`unexpected command ${command}`);
    });
    render(<ChatPanel {...baseProps} freeMode />);

    fireEvent.click(screen.getByRole('button', { name: 'Abrir Assets pessoais' }));

    expect(await screen.findByRole('region', { name: 'Assets pessoais' })).toBeTruthy();
    expect(await screen.findByText('personal-reference.png')).toBeTruthy();
    expect(invokeMock).toHaveBeenCalledWith('personal_assets_list');
    fireEvent.click(screen.getByRole('button', { name: 'Fechar Assets pessoais' }));
    expect(screen.queryByRole('region', { name: 'Assets pessoais' })).toBeNull();
  });

  it('diferencia visualmente mensagens Mudar visual pendentes, aceitas, concluídas e falhas', () => {
    render(<ChatPanel {...baseProps} messages={[
      { id: 'pending', role: 'user', text: 'Pedido pendente', time: '10:00', workMode: 'visual', deliveryState: 'pending' },
      { id: 'accepted', role: 'user', text: 'Pedido aceito', time: '10:01', workMode: 'visual', deliveryState: 'accepted' },
      { id: 'completed', role: 'user', text: 'Pedido concluído', time: '10:02', workMode: 'visual', deliveryState: 'completed' },
      { id: 'failed', role: 'user', text: 'Pedido falhou', time: '10:03', workMode: 'visual', deliveryState: 'failed' },
    ]} />);

    expect(screen.getByText('Aguardando aceite do OpenCode…')).toBeTruthy();
    expect(screen.getByText('Aceita pelo OpenCode · execução preservada')).toBeTruthy();
    expect(screen.getByText('Concluída')).toBeTruthy();
    expect(screen.getByText('Falhou após o aceite · não será reenviada automaticamente')).toBeTruthy();
  });

  it('redimensiona a área de escrita com arraste e teclado', () => {
    render(<ChatPanel {...baseProps} />);
    const handle = screen.getByRole('separator', { name: 'Ajustar altura da área de escrita' });
    const textarea = screen.getByRole('textbox', { name: 'Mensagem' });
    const initialHeight = Number(handle.getAttribute('aria-valuenow'));

    fireEvent.keyDown(handle, { key: 'ArrowUp' });
    expect(Number(handle.getAttribute('aria-valuenow'))).toBe(initialHeight + 20);
    expect(textarea.getAttribute('style')).toContain(`height: ${initialHeight + 20}px`);

    const dispatchPointerEvent = (type: string, clientY: number) => {
      const event = new Event(type, { bubbles: true });
      Object.defineProperties(event, { pointerId: { value: 1 }, clientY: { value: clientY } });
      fireEvent(handle, event);
    };
    dispatchPointerEvent('pointerdown', 200);
    dispatchPointerEvent('pointermove', 160);
    expect(Number(handle.getAttribute('aria-valuenow'))).toBe(initialHeight + 60);
    dispatchPointerEvent('pointerup', 160);
  });

  it('preserva a posição durante streaming fora do final e só rola ao fim quando solicitado ou ao enviar', async () => {
    const initialMessages: ChatMessage[] = Array.from({ length: 12 }, (_, index) => ({
      id: `scroll-${index}`, role: 'assistant', text: `Mensagem histórica ${index}`, time: '10:00',
    }));
    let appendExternalMessage: ((message: ChatMessage) => void) | null = null;
    const onSend = vi.fn(async (text: string, _attachments: ChatAttachment[], onSubmitted?: () => void) => {
      appendExternalMessage?.({ id: 'sent-from-composer', role: 'user', text, time: '10:01' });
      onSubmitted?.();
      return true;
    });
    function Harness() {
      const [messages, setMessages] = useState(initialMessages);
      appendExternalMessage = (message) => setMessages((current) => [...current, message]);
      return <ChatPanel {...baseProps} messages={messages} onSend={onSend} />;
    }

    const view = render(<Harness />);
    const history = view.container.querySelector<HTMLElement>('.chat__messages')!;
    Object.defineProperties(history, {
      clientHeight: { configurable: true, value: 300 },
      scrollHeight: { configurable: true, value: 1_000 },
      scrollTop: { configurable: true, writable: true, value: 700 },
      scrollTo: { configurable: true, value: vi.fn((options: ScrollToOptions) => { history.scrollTop = Math.min(options.top ?? 0, 700); }) },
    });
    const scrollTo = history.scrollTo as unknown as ReturnType<typeof vi.fn>;
    scrollTo.mockClear();

    history.scrollTop = 680;
    fireEvent.scroll(history);
    act(() => appendExternalMessage?.({ id: 'stream-near-bottom', role: 'assistant', text: 'Continuação do streaming', time: '10:00', streaming: true }));
    expect(scrollTo).toHaveBeenCalled();

    scrollTo.mockClear();
    history.scrollTop = 100;
    fireEvent.scroll(history);
    act(() => appendExternalMessage?.({ id: 'stream-while-reading', role: 'assistant', text: 'Novo delta enquanto leio o histórico', time: '10:00', streaming: true }));
    expect(scrollTo).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Voltar ao final da conversa' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Voltar ao final da conversa' }));
    expect(scrollTo).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Voltar ao final da conversa' })).toBeNull();

    history.scrollTop = 100;
    fireEvent.scroll(history);
    scrollTo.mockClear();
    fireEvent.change(screen.getByRole('textbox', { name: 'Mensagem' }), { target: { value: 'Envio novo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensagem' }));
    await waitFor(() => expect(scrollTo).toHaveBeenCalled());
  });

  it('does not scroll a newly opened chat that has no messages', () => {
    const scrollTo = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: scrollTo });

    render(<ChatPanel {...baseProps} messages={[]} />);

    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('usa clipe dentro do campo para adicionar anexos e mantém Comparar visual no modo próprio', async () => {
    const view = render(<ChatPanel {...baseProps} />);
    const fileInput = screen.getByLabelText('Selecionar anexos') as HTMLInputElement;
    const openFilePicker = vi.spyOn(fileInput, 'click');
    const clipButton = screen.getByRole('button', { name: 'Adicionar anexo' });
    expect(clipButton.classList.contains('composer__attachment-button')).toBe(true);
    expect(clipButton.closest('.composer__input')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Anexo simples/ })).toBeNull();
    fireEvent.click(clipButton);
    expect(openFilePicker).toHaveBeenCalledOnce();
    fireEvent.change(fileInput, { target: { files: [pngFile('clip.png')] } });
    expect(await screen.findByText('clip.png')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Comparar visual/ })).toBeNull();
    view.rerender(<ChatPanel {...baseProps} workMode="visual_analysis" />);
    expect(screen.queryByRole('button', { name: 'Adicionar anexo' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Comparar visual/ }));
    expect(screen.getByText('ATUAL')).toBeTruthy();
    expect(screen.getByText('Como está hoje')).toBeTruthy();
    expect(screen.getByText('OBJETIVO')).toBeTruthy();
    expect(screen.getByText('Como quero que fique')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Enviar mensagem' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('preserva PNG/JPEG e papéis Atual/Objetivo ao importar a comparação pela biblioteca do Projeto', async () => {
    render(<ChatPanel {...baseProps} workMode="visual_analysis" assetDirectory="C:/work/site" />);
    fireEvent.click(screen.getByRole('button', { name: /Comparar visual/ }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('project_worktrees', { directory: 'C:/work/site' }));

    fireEvent.change(screen.getByLabelText('Selecionar imagem ATUAL'), { target: { files: [pngFile('atual.png')] } });
    expect(await screen.findByText('atual.png')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Selecionar imagem OBJETIVO'), { target: { files: [jpegFile('objetivo.jpg')] } });
    expect(await screen.findByText('objetivo.jpg')).toBeTruthy();

    const imports = invokeMock.mock.calls
      .filter(([command]) => command === 'project_asset_import')
      .map(([, args]) => args?.attachment);
    expect(imports).toHaveLength(2);
    expect(imports[0]).toMatchObject({ filename: 'atual.png', mime: 'image/png', role: 'current', usage: 'visual_reference' });
    expect(imports[1]).toMatchObject({ filename: 'objetivo.jpg', mime: 'image/jpeg', role: 'target', usage: 'visual_reference' });
  });

  it('anexa Actual/Objetivo pelo escopo da raiz cadastrada sem Git sem tocar em providers', async () => {
    invokeMock.mockImplementation(async (command: string, args?: { directory?: string; attachment?: { filename: string; mime: string; size: number } }) => {
      if (command === 'project_worktrees') return plainProjectSnapshot(args?.directory ?? 'C:/projects/klondike');
      if (command === 'project_asset_import' && args?.attachment) {
        const assetId = args.attachment.filename === 'atual.png' ? '1'.repeat(64) : '2'.repeat(64);
        return { assetId, profileId: 'project', projectId: 'project-hash', filename: args.attachment.filename, mime: args.attachment.mime, size: args.attachment.size, sha256: assetId, addedAt: 1, available: true, fileAvailable: true, referenceCount: 0, exports: [] };
      }
      throw new Error(`unexpected command ${command}`);
    });
    render(<ChatPanel {...baseProps} workMode="visual_analysis" assetDirectory="C:/projects/klondike" />);
    fireEvent.click(screen.getByRole('button', { name: /Comparar visual/ }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('project_worktrees', { directory: 'C:/projects/klondike' }));

    fireEvent.change(screen.getByLabelText('Selecionar imagem ATUAL'), { target: { files: [pngFile('atual.png')] } });
    expect(await screen.findByText('atual.png')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Selecionar imagem OBJETIVO'), { target: { files: [jpegFile('objetivo.jpg')] } });
    expect(await screen.findByText('objetivo.jpg')).toBeTruthy();

    const imports = invokeMock.mock.calls
      .filter(([command]) => command === 'project_asset_import')
      .map(([, args]) => args?.attachment);
    expect(imports).toHaveLength(2);
    expect(imports[0]).toMatchObject({ filename: 'atual.png', mime: 'image/png', role: 'current' });
    expect(imports[1]).toMatchObject({ filename: 'objetivo.jpg', mime: 'image/jpeg', role: 'target' });
    expect(invokeMock).not.toHaveBeenCalledWith('project_registry_get');
    expect(invokeMock).not.toHaveBeenCalledWith('project_visual_analysis_run', expect.anything());
  });

  it('exibe o diagnóstico string devolvido pelo IPC em vez da mensagem genérica', async () => {
    invokeMock.mockImplementation(async (command: string, args?: { directory?: string }) => {
      if (command === 'project_worktrees') return worktreeSnapshot(args?.directory ?? 'C:/work/site');
      if (command === 'project_asset_import') return Promise.reject('A assinatura ou o conteúdo não corresponde ao formato do arquivo.');
      throw new Error(`unexpected command ${command}`);
    });
    render(<ChatPanel {...baseProps} workMode="visual_analysis" assetDirectory="C:/work/site" />);
    fireEvent.click(screen.getByRole('button', { name: /Comparar visual/ }));
    fireEvent.change(screen.getByLabelText('Selecionar imagem ATUAL'), { target: { files: [pngFile('assinatura-invalida.png')] } });

    expect((await screen.findByRole('alert')).textContent).toContain('A assinatura ou o conteúdo não corresponde ao formato do arquivo.');
    expect(screen.queryByText('Não foi possível validar o anexo.')).toBeNull();
  });

  it('move a consulta ao histórico para o cabeçalho e mantém o histórico disponível fora do compositor', async () => {
    const onLoadVisualAnalyses = vi.fn().mockResolvedValue([]);
    const props = { ...baseProps, activeSessionId: 'ses_visual', onLoadVisualAnalyses };
    const view = render(<ChatPanel {...props} />);

    expect(screen.queryByRole('button', { name: 'Consultar análises locais salvas' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Comparar visual/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Adicionar anexo' })).toBeTruthy();

    view.rerender(<ChatPanel {...props} workMode="visual_analysis" />);
    expect(screen.queryByRole('button', { name: 'Adicionar anexo' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Consultar análises locais salvas' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Consultar histórico de análises visuais' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Consultar histórico de análises visuais' }));
    await waitFor(() => expect(onLoadVisualAnalyses).toHaveBeenCalledOnce());
    expect((await screen.findByRole('region', { name: 'Histórico de análises visuais' })).textContent).toContain('Nenhuma análise salva nesta sessão.');
    expect(screen.getByRole('button', { name: /Comparar visual/ })).toBeTruthy();

    view.rerender(<ChatPanel {...props} />);
    expect(screen.queryByRole('button', { name: 'Consultar análises locais salvas' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Consultar histórico de análises visuais' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Histórico de análises visuais' })).toBeNull();
    view.rerender(<ChatPanel {...props} workMode="visual_analysis" />);
    expect(screen.getByRole('region', { name: 'Histórico de análises visuais' })).toBeTruthy();
  });

  it('isola anexos Geral e cartões de Analisar visual ao alternar modos e envia somente os anexos do modo ativo', async () => {
    const onSend = vi.fn().mockResolvedValue(true);
    const props = { ...baseProps, onSend };
    const view = render(<ChatPanel {...props} />);

    fireEvent.change(screen.getByLabelText('Selecionar anexos'), { target: { files: [pngFile('geral.png')] } });
    expect(await screen.findByText('geral.png')).toBeTruthy();

    view.rerender(<ChatPanel {...props} workMode="visual_analysis" />);
    expect(screen.queryByRole('button', { name: 'Adicionar anexo' })).toBeNull();
    expect(screen.queryByText('geral.png')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Comparar visual/ }));
    fireEvent.change(screen.getByLabelText('Selecionar imagem ATUAL'), { target: { files: [pngFile('atual-dois.png')] } });
    fireEvent.change(screen.getByLabelText('Selecionar imagem OBJETIVO'), { target: { files: [pngFile('objetivo-dois.png')] } });
    expect(await screen.findByText('atual-dois.png')).toBeTruthy();
    expect(await screen.findByText('objetivo-dois.png')).toBeTruthy();

    view.rerender(<ChatPanel {...props} />);
    expect(screen.queryByText('ATUAL')).toBeNull();
    expect(screen.queryByText('OBJETIVO')).toBeNull();
    expect(screen.getByText('geral.png')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Mensagem'), { target: { value: 'Envie somente o anexo Geral.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensagem' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledOnce());
    expect((onSend.mock.calls[0]?.[1] as ChatAttachment[]).map(({ filename }) => filename)).toEqual(['geral.png']);

    view.rerender(<ChatPanel {...props} workMode="visual_analysis" />);
    expect(screen.getByText('ATUAL')).toBeTruthy();
    expect(screen.getByText('OBJETIVO')).toBeTruthy();
    expect(screen.getByText('atual-dois.png')).toBeTruthy();
    expect(screen.getByText('objetivo-dois.png')).toBeTruthy();

    view.rerender(<ChatPanel {...props} workMode="visual" />);
    expect(screen.queryByText('ATUAL')).toBeNull();
    expect(screen.getByText('OBJETIVO')).toBeTruthy();
    expect(screen.queryByText('objetivo-dois.png')).toBeNull();
    view.rerender(<ChatPanel {...props} workMode="visual_analysis" />);
    expect(screen.getByText('atual-dois.png')).toBeTruthy();
    expect(screen.getByText('objetivo-dois.png')).toBeTruthy();
  });

  it('no modo Mudar visual salva uma imagem nova nos Assets do Projeto e a seleciona como referência do envio', async () => {
    const assetId = 'a'.repeat(64);
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'project_worktrees') return worktreeSnapshot('C:/work/site');
      if (command === 'project_asset_import') return {
        assetId, profileId: 'project', projectId: 'project-hash', filename: 'nova.png', mime: 'image/png',
        size: 10, sha256: assetId, addedAt: 1, available: true, fileAvailable: true, referenceCount: 0, exports: [],
      };
      throw new Error(`unexpected command ${command}`);
    });
    const onSend = vi.fn().mockResolvedValue(true);
    render(<ChatPanel {...baseProps} workMode="visual" assetDirectory="C:/work/site" onSend={onSend} />);
    expect(screen.queryByRole('button', { name: 'Adicionar anexo' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Comparar visual/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Consultar histórico de análises visuais' })).toBeNull();
    expect(screen.getByText('OBJETIVO')).toBeTruthy();
    expect(screen.getByText('Como quero que fique')).toBeTruthy();
    expect(screen.getByText('Nenhuma imagem anexada')).toBeTruthy();
    expect(screen.getByText(/PNG, JPEG ou WebP · até/)).toBeTruthy();
    expect(screen.queryByText('Adicione imagens de referência')).toBeNull();
    expect(screen.getByRole('button', { name: 'Adicionar imagens' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Selecionar imagens OBJETIVO'), { target: { files: [pngFile('nova.png')] } });

    expect(await screen.findByText('REFERÊNCIA VISUAL')).toBeTruthy();
    expect(screen.getByText(/1 de 5 imagens · 10 B de 8.0 MiB/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Referência visual' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Usar no projeto' })).toBeTruthy();
    expect(invokeMock).toHaveBeenCalledWith('project_asset_import', expect.objectContaining({
      directory: 'C:/work/site',
      attachment: expect.objectContaining({ filename: 'nova.png', role: 'reference', usage: 'visual_reference' }),
    }));
    fireEvent.change(screen.getByLabelText('Mensagem'), { target: { value: 'Aplique esta referência visual.' } });
    fillVisualRoute('/guest-room');
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensagem' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith(
      'Aplique esta referência visual.',
      [expect.objectContaining({
        filename: 'nova.png', role: 'reference', usage: 'visual_reference', assetId,
        dataUrl: 'data:image/png;base64,iVBORw0KGgoBAg==',
      })],
      expect.any(Function), 'visual', null, '/guest-room',
    ));
  });

  it('adiciona várias imagens sem substituir e preserva a ordem no envio multimodal', async () => {
    const ids: Record<string, string> = { 'layout.png': '1'.repeat(64), 'menu.png': '2'.repeat(64), 'player.png': '3'.repeat(64) };
    invokeMock.mockImplementation(async (command: string, args?: { attachment?: { filename: string; mime: string; size: number } }) => {
      if (command === 'project_worktrees') return worktreeSnapshot('C:/work/site');
      if (command === 'project_asset_import' && args?.attachment) {
        const assetId = ids[args.attachment.filename] ?? 'f'.repeat(64);
        return { assetId, profileId: 'project', projectId: 'project-hash', filename: args.attachment.filename, mime: args.attachment.mime, size: args.attachment.size, sha256: assetId, addedAt: 1, available: true, fileAvailable: true, referenceCount: 0, exports: [] };
      }
      throw new Error(`unexpected command ${command}`);
    });
    const onSend = vi.fn().mockResolvedValue(true);
    render(<ChatPanel {...baseProps} workMode="visual" assetDirectory="C:/work/site" onSend={onSend} />);
    const picker = screen.getByLabelText('Selecionar imagens OBJETIVO');

    fireEvent.change(picker, { target: { files: [pngFile('layout.png', 1), pngFile('menu.png', 2)] } });
    expect(await screen.findByText('layout.png')).toBeTruthy();
    expect(screen.getByText('menu.png')).toBeTruthy();
    expect(screen.queryByLabelText(/Rótulo opcional/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Ampliar layout.png' }));
    expect(screen.getByRole('dialog', { name: 'Visualização de layout.png' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Fechar visualização' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remover menu.png' }));
    expect(screen.queryByText('menu.png')).toBeNull();

    fireEvent.change(picker, { target: { files: [pngFile('player.png', 3)] } });
    expect(await screen.findByText('player.png')).toBeTruthy();
    expect(screen.getByText('2 de 5 imagens · 20 B de 8.0 MiB')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Mensagem'), { target: { value: 'Implemente as referências na ordem.' } });
    fillVisualRoute('/dj/painel');
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensagem' }));

    await waitFor(() => expect(onSend).toHaveBeenCalledOnce());
    const outgoing = onSend.mock.calls[0]?.[1] as ChatAttachment[];
    expect(outgoing.map(({ filename, role, usage }) => ({ filename, role, usage }))).toEqual([
      { filename: 'layout.png', role: 'reference', usage: 'visual_reference' },
      { filename: 'player.png', role: 'reference', usage: 'visual_reference' },
    ]);
    expect(outgoing.map((attachment) => attachment.assetId)).toEqual([ids['layout.png'], ids['player.png']]);
    expect(invokeMock.mock.calls.filter(([command]) => command === 'project_asset_import')).toHaveLength(3);
  });

  it('adiciona em lote imagens arrastadas e coladas no card OBJETIVO', async () => {
    invokeMock.mockImplementation(async (command: string, args?: { attachment?: { filename: string; mime: string; size: number } }) => {
      if (command === 'project_worktrees') return worktreeSnapshot('C:/work/site');
      if (command === 'project_asset_import' && args?.attachment) {
        const firstCharacter = ({ 'drop.png': '4', 'drop-two.png': '5', 'paste.png': '6', 'paste-two.png': '7' } as Record<string, string>)[args.attachment.filename] ?? '8';
        const assetId = firstCharacter.repeat(64);
        return { assetId, profileId: 'project', projectId: 'project-hash', filename: args.attachment.filename, mime: args.attachment.mime, size: args.attachment.size, sha256: assetId, addedAt: 1, available: true, fileAvailable: true, referenceCount: 0, exports: [] };
      }
      throw new Error(`unexpected command ${command}`);
    });
    render(<ChatPanel {...baseProps} workMode="visual" assetDirectory="C:/work/site" />);
    const card = screen.getByText('OBJETIVO').closest('.comparison-card')!;
    fireEvent.drop(card, { dataTransfer: { files: [pngFile('drop.png', 4), pngFile('drop-two.png', 5)] } });
    expect(await screen.findByText('drop-two.png')).toBeTruthy();
    fireEvent.paste(screen.getByLabelText('Mensagem'), { clipboardData: { items: [
      { kind: 'file', type: 'image/png', getAsFile: () => pngFile('paste.png', 6) },
      { kind: 'file', type: 'image/png', getAsFile: () => pngFile('paste-two.png', 7) },
    ] } });
    expect(await screen.findByText('paste-two.png')).toBeTruthy();
    expect(screen.getByText((_, element) => element?.classList.contains('objective-reference__summary') === true)?.textContent).toContain('4 de 5 imagens');
    expect(invokeMock.mock.calls.filter(([command]) => command === 'project_asset_import')).toHaveLength(4);
  });

  it('informa limites de quantidade e tamanho sem importar ou descartar imagens parcialmente', async () => {
    render(<ChatPanel {...baseProps} workMode="visual" assetDirectory="C:/work/site" />);
    const picker = screen.getByLabelText('Selecionar imagens OBJETIVO');
    fireEvent.change(picker, { target: { files: Array.from({ length: 6 }, (_, index) => pngFile(`count-${index}.png`, index + 1)) } });
    expect((await screen.findByRole('alert')).textContent).toContain('até 5 imagens');
    expect(invokeMock).not.toHaveBeenCalledWith('project_asset_import', expect.anything());

    const largeA = new File([new Uint8Array(4_500_000)], 'large-a.png', { type: 'image/png' });
    const largeB = new File([new Uint8Array(4_500_000)], 'large-b.png', { type: 'image/png' });
    fireEvent.change(picker, { target: { files: [largeA, largeB] } });
    expect((await screen.findByRole('alert')).textContent).toContain('limite total de 8.0 MiB');
    expect(screen.getByText((_, element) => element?.classList.contains('objective-reference__summary') === true)?.textContent).toContain('0 de 5 imagens');
    expect(invokeMock).not.toHaveBeenCalledWith('project_asset_import', expect.anything());
  });

  it('mantém visíveis as referências já importadas quando a importação seguinte falha', async () => {
    invokeMock.mockImplementation(async (command: string, args?: { attachment?: { filename: string; mime: string; size: number } }) => {
      if (command === 'project_worktrees') return worktreeSnapshot('C:/work/site');
      if (command === 'project_asset_import' && args?.attachment?.filename === 'second.png') throw new Error('falha simulada ao importar second.png');
      if (command === 'project_asset_import' && args?.attachment) {
        const assetId = 'a'.repeat(64);
        return { assetId, profileId: 'project', projectId: 'project-hash', filename: args.attachment.filename, mime: args.attachment.mime, size: args.attachment.size, sha256: assetId, addedAt: 1, available: true, fileAvailable: true, referenceCount: 0, exports: [] };
      }
      throw new Error(`unexpected command ${command}`);
    });
    render(<ChatPanel {...baseProps} workMode="visual" assetDirectory="C:/work/site" />);
    fireEvent.change(screen.getByLabelText('Selecionar imagens OBJETIVO'), { target: { files: [pngFile('first.png', 1), pngFile('second.png', 2)] } });

    expect((await screen.findByRole('alert')).textContent).toContain('1 imagem(ns) já foram adicionadas');
    expect(screen.getByText('first.png')).toBeTruthy();
    expect(screen.queryByText('second.png')).toBeNull();
    expect(screen.getByText((_, element) => element?.classList.contains('objective-reference__summary') === true)?.textContent).toContain('1 de 5 imagens');
  });

  it('em Mudar visual, Usar seleciona o asset existente sem novo import e envia seus bytes como referência', async () => {
    const assetId = 'b'.repeat(64);
    const scope = 'project:c:\\work\\site';
    const attachment = {
      id: assetId, filename: 'existente.png', mime: 'image/png', size: 4,
      dataUrl: 'data:image/png;base64,AAAA', role: null, usage: 'exact_asset' as const,
      assetId, assetProfileId: 'project' as const, assetProjectId: 'project-hash', assetScope: scope,
    };
    const onSend = vi.fn().mockResolvedValue(true);
    render(<ChatPanel {...baseProps} workMode="visual" assetDirectory="C:/work/site" onSend={onSend} />);
    window.dispatchEvent(new CustomEvent('normandy:project-asset-reuse', {
      detail: { personal: false, projectId: scope, attachment },
    }));
    expect(await screen.findByText('REFERÊNCIA VISUAL')).toBeTruthy();
    expect(screen.getByText('existente.png')).toBeTruthy();
    expect(invokeMock).not.toHaveBeenCalledWith('project_asset_import', expect.anything());
    expect(invokeMock).not.toHaveBeenCalledWith('project_asset_read', expect.anything());
    fireEvent.change(screen.getByLabelText('Mensagem'), { target: { value: 'Use a referência existente.' } });
    fillVisualRoute('/guest-room');
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensagem' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith(
      'Use a referência existente.',
      [expect.objectContaining({ role: 'reference', usage: 'visual_reference', assetId, dataUrl: 'data:image/png;base64,AAAA' })],
      expect.any(Function), 'visual', null, '/guest-room',
    ));
  });

  it('adiciona vários assets pelo botão Usar sem substituir referências existentes', async () => {
    const scope = 'project:c:\\work\\site';
    const makeAsset = (id: string, filename: string) => ({
      id, filename, mime: 'image/png', size: 4, dataUrl: 'data:image/png;base64,AAAA', role: null,
      usage: 'exact_asset' as const, assetId: id, assetProfileId: 'project' as const,
      assetProjectId: 'project-hash', assetScope: scope,
    });
    const onSend = vi.fn().mockResolvedValue(true);
    render(<ChatPanel {...baseProps} workMode="visual" assetDirectory="C:/work/site" onSend={onSend} />);

    const references = [makeAsset('6'.repeat(64), 'layout.png'), makeAsset('7'.repeat(64), 'menu.png')];
    for (const attachment of references) {
      window.dispatchEvent(new CustomEvent('normandy:project-asset-reuse', { detail: { personal: false, projectId: scope, attachment } }));
      expect(await screen.findByText(attachment.filename)).toBeTruthy();
    }
    window.dispatchEvent(new CustomEvent('normandy:project-asset-reuse', { detail: { personal: false, projectId: scope, attachment: references[0] } }));
    await waitFor(() => expect(screen.getByText((_, element) => element?.classList.contains('objective-reference__summary') === true)?.textContent).toContain('2 de 5 imagens'));
    expect(invokeMock).not.toHaveBeenCalledWith('project_asset_import', expect.anything());
    expect(invokeMock).not.toHaveBeenCalledWith('project_asset_read', expect.anything());
    fireEvent.change(screen.getByLabelText('Mensagem'), { target: { value: 'Use os assets selecionados na ordem.' } });
    fillVisualRoute('/dj/painel');
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensagem' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledOnce());
    const outgoing = onSend.mock.calls[0]?.[1] as ChatAttachment[];
    expect(outgoing.map(({ filename, assetId }) => [filename, assetId])).toEqual([
      ['layout.png', '6'.repeat(64)], ['menu.png', '7'.repeat(64)],
    ]);
  });

  it('abre Mudar visual ao selecionar uma imagem existente da worktree na seção Assets', async () => {
    const assetId = 'c'.repeat(64);
    const scope = 'project:c:\\work\\site';
    const onWorkModeChange = vi.fn();
    const attachment: ChatAttachment = {
      id: assetId, filename: 'worktree-image.png', mime: 'image/png', size: 4, dataUrl: 'data:image/png;base64,AAAA',
      role: 'reference', usage: 'visual_reference', visualAssetIntent: 'visual_reference', assetId,
      assetProfileId: 'project', assetProjectId: 'project-hash', assetScope: scope,
    };
    const view = render(<ChatPanel {...baseProps} assetDirectory="C:/work/site" onWorkModeChange={onWorkModeChange} />);

    window.dispatchEvent(new CustomEvent('normandy:project-asset-reuse', {
      detail: { personal: false, projectId: scope, attachment, targetWorkMode: 'visual' },
    }));

    await waitFor(() => expect(onWorkModeChange).toHaveBeenCalledWith('visual'));
    view.rerender(<ChatPanel {...baseProps} assetDirectory="C:/work/site" workMode="visual" onWorkModeChange={onWorkModeChange} />);
    expect(await screen.findByText('worktree-image.png')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Referência visual' })).toHaveProperty('ariaPressed', 'true');
  });

  it('permite remover a referência ativa do card OBJETIVO', async () => {
    const assetId = 'f'.repeat(64);
    const scope = 'project:c:\\work\\site';
    const attachment = {
      id: assetId, filename: 'objetivo.png', mime: 'image/png', size: 4,
      dataUrl: 'data:image/png;base64,AAAA', role: null, usage: 'exact_asset' as const,
      assetId, assetProfileId: 'project' as const, assetProjectId: 'project-hash', assetScope: scope,
    };
    render(<ChatPanel {...baseProps} workMode="visual" assetDirectory="C:/work/site" />);
    window.dispatchEvent(new CustomEvent('normandy:project-asset-reuse', { detail: { personal: false, projectId: scope, attachment } }));
    expect(await screen.findByText('objetivo.png')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remover objetivo.png' }));
    expect(screen.queryByText('objetivo.png')).toBeNull();
    expect(screen.getByText('Como quero que fique')).toBeTruthy();
  });

  it('Analisar visual salva a imagem nova e envia os bytes ao modelo pelo caminho normal do chat', async () => {
    const assetId = 'c'.repeat(64);
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'project_worktrees') return worktreeSnapshot('C:/work/site');
      if (command === 'project_asset_import') return {
        assetId, profileId: 'project', projectId: 'project-hash', filename: 'consulta.png', mime: 'image/png',
        size: 10, sha256: assetId, addedAt: 1, available: true, fileAvailable: true, referenceCount: 0, exports: [],
      };
      throw new Error(`unexpected command ${command}`);
    });
    const onSend = vi.fn().mockResolvedValue(true);
    const onAnalyzeVisual = vi.fn();
    render(<ChatPanel {...baseProps} workMode="visual_analysis" assetDirectory="C:/work/site" onAnalyzeVisual={onAnalyzeVisual} onSend={onSend} />);
    expect(screen.getByRole('button', { name: 'Analisar visual' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.change(screen.getByLabelText('Selecionar anexos'), { target: { files: [pngFile('consulta.png')] } });

    expect(await screen.findByText('REFERÊNCIA VISUAL')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Interpretar com modelo atual' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Mensagem'), { target: { value: 'Descreva esta imagem e responda se há um botão azul.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensagem' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith(
      'Descreva esta imagem e responda se há um botão azul.',
      [expect.objectContaining({ filename: 'consulta.png', role: 'reference', usage: 'visual_reference', assetId, dataUrl: 'data:image/png;base64,iVBORw0KGgoBAg==' })],
      expect.any(Function), 'visual_analysis',
    ));
    expect(onAnalyzeVisual).not.toHaveBeenCalled();
  });

  it('Analisar visual aceita Usar de Assets sem reimportar e mantém o asset vinculado', async () => {
    const assetId = 'd'.repeat(64);
    const scope = 'project:c:\\work\\site';
    const attachment = {
      id: assetId, filename: 'existente.png', mime: 'image/png', size: 4,
      dataUrl: 'data:image/png;base64,AAAA', role: null, usage: 'exact_asset' as const,
      assetId, assetProfileId: 'project' as const, assetProjectId: 'project-hash', assetScope: scope,
    };
    const onSend = vi.fn().mockResolvedValue(true);
    render(<ChatPanel {...baseProps} workMode="visual_analysis" assetDirectory="C:/work/site" onSend={onSend} />);
    window.dispatchEvent(new CustomEvent('normandy:project-asset-reuse', { detail: { personal: false, projectId: scope, attachment } }));
    expect(await screen.findByText('REFERÊNCIA VISUAL')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Mensagem'), { target: { value: 'Compare a composição e descreva o texto.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensagem' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith(
      'Compare a composição e descreva o texto.',
      [expect.objectContaining({ role: 'reference', usage: 'visual_reference', assetId, dataUrl: 'data:image/png;base64,AAAA' })],
      expect.any(Function), 'visual_analysis',
    ));
    expect(invokeMock).not.toHaveBeenCalledWith('project_asset_import', expect.anything());
    expect(invokeMock).not.toHaveBeenCalledWith('project_asset_read', expect.anything());
  });

  it('transfere uma referência da mensagem de análise para Mudar visual sem substituir o asset original', async () => {
    const assetId = 'e'.repeat(64);
    const asset = { assetId, profileId: 'project' as const, projectId: 'project-hash', filename: 'consulta.png', mime: 'image/png', size: 4, sha256: assetId, addedAt: 1, available: true, fileAvailable: true, referenceCount: 1, exports: [] };
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'project_worktrees') return worktreeSnapshot('C:/work/site');
      if (command === 'project_asset_read') return { asset, dataUrl: 'data:image/png;base64,AAAA' };
      throw new Error(`unexpected command ${command}`);
    });
    const selectedMode = vi.fn();
    const previousMessage = {
      id: 'analysis-user-message', sessionId: 'ses_project', role: 'user' as const,
      text: 'Descreva esta imagem.', time: '10:00', workMode: 'visual_analysis' as const,
      attachments: [{ id: assetId, filename: asset.filename, mime: asset.mime, size: 4, dataUrl: 'data:image/png;base64,AAAA', role: 'reference' as const, usage: 'visual_reference' as const, assetId, referenceLabel: 'Layout geral' }],
    };
    const view = render(<ChatPanel {...baseProps} messages={[previousMessage]} workMode="visual_analysis" assetDirectory="C:/work/site" onWorkModeChange={selectedMode} />);
    fireEvent.click(screen.getByRole('button', { name: 'Usar no Mudar visual' }));

    await waitFor(() => expect(selectedMode).toHaveBeenCalledWith('visual'));
    view.rerender(<ChatPanel {...baseProps} messages={[previousMessage]} workMode="visual" assetDirectory="C:/work/site" onWorkModeChange={selectedMode} />);
    expect(await screen.findByText('REFERÊNCIA VISUAL')).toBeTruthy();
    expect(invokeMock).toHaveBeenCalledWith('project_asset_read', { directory: 'C:/work/site', assetId });
    expect(screen.getByText('consulta.png')).toBeTruthy();
    expect(screen.queryByLabelText(/Rótulo opcional/)).toBeNull();
  });

  it('mostra a resposta textual do agente no chat mesmo junto a uma falha de prévia', () => {
    const answer = 'Ajustei o contraste do cabeçalho e mantive a tipografia da referência.';
    render(<ChatPanel {...baseProps} error="A captura Playwright encontrou vite-error-overlay." messages={[
      { id: 'visual-user', role: 'user', text: 'Ajuste a tela.', time: '10:00', workMode: 'visual' },
      { id: 'visual-assistant', role: 'assistant', text: answer, time: '10:01', final: true },
    ]} />);

    expect(screen.getByText(answer)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('vite-error-overlay');
  });

  it('mantém o compositor limpo após aceite mesmo se a execução terminar com falha', async () => {
    let resolveSend: ((success: boolean) => void) | undefined;
    const onSend = vi.fn((_text: string, _attachments: ChatAttachment[], onSubmitted?: () => void) => {
      onSubmitted?.();
      return new Promise<boolean>((resolve) => { resolveSend = resolve; });
    });
    render(<ChatPanel {...baseProps} workMode="visual_analysis" onSend={onSend} />);
    fireEvent.change(screen.getByLabelText('Selecionar anexos'), { target: { files: [pngFile('retry.png')] } });
    await waitFor(() => expect(screen.getByText('retry.png')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Mensagem'), { target: { value: 'Descreva esta referência.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensagem' }));
    await waitFor(() => expect((screen.getByLabelText('Mensagem') as HTMLTextAreaElement).value).toBe(''));

    await act(async () => { resolveSend?.(false); });
    expect((screen.getByLabelText('Mensagem') as HTMLTextAreaElement).value).toBe('');
    expect(screen.queryByText('retry.png')).toBeNull();
    expect(onSend).toHaveBeenCalledOnce();
  });

  it('interpreta com OpenAI selecionado e inclui o relatório somente no envio posterior', async () => {
    const record = {
      schemaVersion: 1, analysisId: 'visual-ui-test', projectId: 'c'.repeat(64), sessionId: 'ses_project', requestId: 'visual-ui-test', sourceKind: 'attachments' as const,
      sources: [{ filename: 'detalhe.png', mime: 'image/png', size: 10, sha256: 'a'.repeat(64), role: null }],
      response: 'Observações comprováveis: um círculo azul. Estimativas: Nenhuma. Incertezas: Nenhuma.', modelId: 'gpt-5.5', providerId: 'openai', modelVariant: 'high', analysisSessionId: 'ses_visual_analysis', elapsedMs: 250, vulkanDevice: 'OpenCode', gpuLayers: null, modelMemory: null, warnings: [], visionEvidence: null, createdAt: 1, promptSha256: 'b'.repeat(64), deliveryMessageIds: [], deliveryEvidence: [],
    };
    let analysisResult = record;
    const selectedModel = { providerID: 'openai', modelID: 'gpt-5.5', variant: 'high' };
    const onAnalyzeVisual = vi.fn().mockImplementation(async (_attachments: ChatAttachment[], _sourceKind: string, analysisId: string, model: typeof selectedModel) => {
      analysisResult = { ...record, analysisId, modelId: model.modelID, providerId: model.providerID, modelVariant: model.variant };
      return analysisResult;
    });
    const onSend = vi.fn().mockResolvedValue(true);
    render(<ChatPanel {...baseProps} providers={visualAnalysisProviders} selectedModel={selectedModel} activeSessionId="ses_project" onAnalyzeVisual={onAnalyzeVisual} onSend={onSend} />);
    fireEvent.change(screen.getByLabelText('Selecionar anexos'), { target: { files: [pngFile('detalhe.png')] } });
    await waitFor(() => expect(screen.getByText('detalhe.png')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Interpretar com modelo atual' }));
    await waitFor(() => expect(screen.getByText(analysisResult.response)).toBeTruthy());
    expect(screen.getByText(/OpenCode · sessão dedicada ses_visual_analysis/)).toBeTruthy();
    expect(onAnalyzeVisual).toHaveBeenCalledWith(expect.any(Array), 'attachments', expect.stringMatching(/^visual-/), selectedModel);
    expect(screen.getByText('Analisada')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Mensagem'), { target: { value: 'Ajuste a tela conforme o anexo.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensagem' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith(
      'Ajuste a tela conforme o anexo.',
      [expect.objectContaining({ filename: 'detalhe.png', usage: 'exact_asset' })],
      expect.any(Function),
      'general',
      analysisResult,
    ));
  });

  it('investiga um mapa v2 válido e mostra histórico isolado por projeto, worktree e sessão', async () => {
    const projectId = 'project-visual-fixture';
    const worktreeId = 'worktree-visual-fixture';
    const sessionId = 'ses_visual_fixture';
    const directory = 'C:/work/site';
    const context = { instance: 'project' as const, projectId, worktreeId, directory };
    workspaceStateStore.patchWorkspace(context, {});
    const referenceLayoutMap = {
      schemaVersion: 2 as const,
      coordinateSpace: 'normalized_0_1' as const,
      regions: [{
        regionId: 'region-account-summary', componentRole: 'title' as const, parentRegionId: null,
        targetBounds: { x: 0.1, y: 0.1, width: 0.5, height: 0.2 }, correspondence: 'matched' as const,
        existingComponentVisualDescription: 'Account Summary', currentBounds: { x: 0.1, y: 0.1, width: 0.5, height: 0.2 },
        evidence: 'Account Summary appears in the current image.', confidence: 'high' as const,
      }],
      unmatchedCurrentComponents: [], observations: [], estimates: [], uncertainties: [],
      projectIdentityStatus: 'pending_project_inspection' as const,
    };
    const analysis = {
      schemaVersion: 1, analysisId: 'visual-map-ui', projectId: 'c'.repeat(64), sessionId, requestId: 'visual-map-ui',
      sourceKind: 'attachments' as const,
      sources: [
        { filename: 'current.png', mime: 'image/png', size: 10, sha256: 'a'.repeat(64), role: 'current' as const },
        { filename: 'target.png', mime: 'image/png', size: 10, sha256: 'b'.repeat(64), role: 'target' as const },
      ],
      response: 'Mapa visual fixture local.', referenceLayoutMap, modelId: 'fixture-model', providerId: 'fixture-provider',
      modelVariant: null, analysisSessionId: null, elapsedMs: 1, vulkanDevice: 'fixture', gpuLayers: null,
      modelMemory: null, warnings: [], visionEvidence: null, createdAt: 1, promptSha256: 'd'.repeat(64),
      deliveryMessageIds: [], deliveryEvidence: [],
    };
    const association = {
      schemaVersion: 1, projectId, worktreeId, sessionId, analysisId: 'visual-map-ui', createdAt: 20,
      index: { root: directory, files: [{ relativePath: 'src/AccountSummary.ts', size: 88, sha256: 'e'.repeat(64), lineCount: 1 }], omittedFiles: 0 },
      regions: [{
        regionId: 'region-account-summary', status: 'matched' as const,
        candidates: [{
          kind: 'component_definition', name: 'AccountSummary', relativePath: 'src/AccountSummary.ts', line: 1, endLine: 1,
          fileSha256: 'e'.repeat(64), selector: null, styleDeclarations: [], styleSources: [], bindings: [],
          evidence: 'Declaração React observada na linha 1.', confidence: 'high' as const,
        }],
      }],
    };
    const renderedAssociation = {
      ...association,
      schemaVersion: 2,
      renderedPage: {
        origin: 'http://127.0.0.1:5173', route: '/dashboard', worktreeId, verifiedForWorktree: true,
        capturedAt: 30, viewportWidth: 1440, viewportHeight: 900, blockedExternalRequests: 0, truncated: false,
      },
      regions: association.regions.map((region) => ({
        ...region,
        renderedStatus: 'confirmed' as const,
        renderedElements: [{
          elementIndex: 4, parentIndex: 2, tagName: 'section', id: 'account-summary', classes: ['account-summary'],
          testId: 'account-summary', role: null, bounds: { x: 0.1, y: 0.1, width: 0.5, height: 0.2 },
          geometryOverlap: 0.82,
          computedStyle: { display: 'flex', position: 'absolute', flexDirection: 'row', gap: '8px', width: '720px', height: '180px', fontSize: '16px', textAlign: 'start' },
          selector: '#account-summary.account-summary[data-testid=account-summary]', relativePath: 'src/AccountSummary.ts',
          line: 1, endLine: 1, fileSha256: 'e'.repeat(64), evidence: 'Seletor local encontrou um elemento visível único na rota /dashboard.',
        }],
      })),
    };
    invokeMock.mockImplementation(async (command: string, args?: { directory?: string; analysisId?: string; route?: string; attachment?: { filename: string; mime: string; size: number } }) => {
      if (command === 'project_worktrees') return worktreeSnapshot(args?.directory ?? directory);
      if (command === 'project_dev_server_status') return { state: 'connected', url: 'http://127.0.0.1:5173/', worktreePath: directory, scriptName: 'dev', verifiedForWorktree: true, httpStatus: 200, error: null, logs: null };
      if (command === 'project_asset_import' && args?.attachment) {
        return { assetId: 'a'.repeat(64), profileId: 'project', projectId: 'c'.repeat(64), filename: args.attachment.filename, mime: args.attachment.mime, size: args.attachment.size, sha256: 'a'.repeat(64), addedAt: 1, available: true, fileAvailable: true, referenceCount: 0, exports: [] };
      }
      if (command === 'project_visual_code_associations') return { ...association, analysisId: args?.analysisId ?? association.analysisId };
      if (command === 'project_visual_code_associations_rendered') return { ...renderedAssociation, analysisId: args?.analysisId ?? renderedAssociation.analysisId, renderedPage: { ...renderedAssociation.renderedPage, route: args?.route ?? renderedAssociation.renderedPage.route } };
      if (command === 'project_visual_code_associations_list') return [{
        ...association, createdAt: 10,
        index: { ...association.index, files: [{ ...association.index.files[0], relativePath: 'src/PreviousAccountSummary.ts', sha256: 'd'.repeat(64) }] },
        regions: association.regions.map((region) => ({
          ...region,
          candidates: region.candidates.map((candidate) => ({
            ...candidate, relativePath: 'src/PreviousAccountSummary.ts', fileSha256: 'd'.repeat(64),
          })),
        })),
      }];
      throw new Error(`unexpected command ${command}`);
    });
    const onAnalyzeVisual = vi.fn(async (_attachments: ChatAttachment[], _kind: string, analysisId: string) => ({ ...analysis, analysisId, requestId: analysisId }));
    const view = render(<ChatPanel {...baseProps} workMode="visual_analysis" assetDirectory={directory} activeSessionId={sessionId} providers={visualAnalysisProviders} selectedModel={{ providerID: 'openai', modelID: 'gpt-5.5' }} onAnalyzeVisual={onAnalyzeVisual} />);
    fireEvent.change(screen.getByLabelText('Selecionar anexos'), { target: { files: [pngFile('current.png')] } });
    await waitFor(() => expect(screen.getByText('current.png')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Interpretar com modelo atual' }));
    const investigateButton = await screen.findByRole('button', { name: 'Investigar componentes do projeto' });
    expect(investigateButton).toBeTruthy();
    fireEvent.click(investigateButton);
    await waitFor(() => expect(view.container.querySelector('.visual-code-associations__record')).not.toBeNull());
    const currentResult = within(view.container.querySelector('.visual-code-associations__record') as HTMLElement);
    expect(currentResult.getByText('AccountSummary')).toBeTruthy();
    expect(currentResult.getByText('src/AccountSummary.ts:1')).toBeTruthy();
    expect(currentResult.getByText(/Confiança: Alta · heurística/)).toBeTruthy();
    expect(invokeMock).toHaveBeenCalledWith('project_visual_code_associations', {
      projectId, worktreeId, sessionId, analysisId: expect.stringMatching(/^visual-/), directory,
    });
    expect(await screen.findByRole('region', { name: 'Registros anteriores de associações ao código' })).toBeTruthy();
    const previousRecord = screen.getByText(/visual-map-ui · .*1 região\(ões\)/);
    const previousDetails = previousRecord.closest('details');
    expect(previousDetails).not.toBeNull();
    fireEvent.click(previousRecord);
    await waitFor(() => expect(previousDetails?.hasAttribute('open')).toBe(true));
    expect(previousDetails?.querySelector('code')?.textContent).toBe('src/PreviousAccountSummary.ts:1');
    expect(invokeMock).toHaveBeenCalledWith('project_visual_code_associations_list', {
      projectId, worktreeId, sessionId, directory,
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Rota do preview DOM' }), { target: { value: '/dashboard' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar no DOM renderizado' }));
    await waitFor(() => expect(view.container.querySelector('.visual-code-associations__record')?.textContent).toContain('Confirmada no DOM'));
    const renderedResult = within(view.container.querySelector('.visual-code-associations__record') as HTMLElement);
    expect(renderedResult.getByText(/DOM real: http:\/\/127\.0\.0\.1:5173\/dashboard/)).toBeTruthy();
    expect(renderedResult.getByText('DOM · <section>#account-summary.account-summary')).toBeTruthy();
    expect(renderedResult.getByText(/Sobreposição com a caixa Atual.*82.0%/)).toBeTruthy();
    expect(renderedResult.getByText(/Estilo computado: flex · absolute/)).toBeTruthy();
    expect(invokeMock).toHaveBeenCalledWith('project_dev_server_status', { directory, excludeUrl: null });
    expect(invokeMock).toHaveBeenCalledWith('project_visual_code_associations_rendered', {
      projectId, worktreeId, sessionId, analysisId: expect.stringMatching(/^visual-/), directory, route: '/dashboard',
    });
  });

  it.each([
    { providerID: 'openai', modelID: 'gpt-5.5', variant: 'high' },
    { providerID: 'opencode', modelID: 'big-pickle', variant: undefined },
  ])('permite retry explícito após erro sem duplicar execução para $providerID/$modelID', async (selectedModel) => {
    const record = {
      schemaVersion: 1, analysisId: 'visual-retry', projectId: 'c'.repeat(64), sessionId: 'ses_project', requestId: 'visual-retry', sourceKind: 'attachments' as const,
      sources: [{ filename: 'falha.png', mime: 'image/png', size: 10, sha256: 'a'.repeat(64), role: null }],
      response: 'Observações comprováveis: formas geométricas visíveis. Estimativas: Nenhuma. Incertezas: Nenhuma.', modelId: selectedModel.modelID, providerId: selectedModel.providerID, modelVariant: selectedModel.variant ?? null, analysisSessionId: 'ses_visual_retry', elapsedMs: 180, vulkanDevice: 'OpenCode', gpuLayers: null, modelMemory: null, warnings: [], visionEvidence: null, createdAt: 1, promptSha256: 'b'.repeat(64), deliveryMessageIds: [], deliveryEvidence: [],
    };
    const onAnalyzeVisual = vi.fn()
      .mockRejectedValueOnce(`O provedor ${selectedModel.providerID} não está autenticado no perfil ativo.`)
      .mockImplementationOnce(async (_attachments: ChatAttachment[], _sourceKind: string, analysisId: string, model: typeof selectedModel) => ({
        ...record, analysisId, requestId: analysisId, modelId: model.modelID, providerId: model.providerID, modelVariant: model.variant ?? null,
      }));
    const onSend = vi.fn().mockResolvedValue(true);
    render(<ChatPanel {...baseProps} providers={visualAnalysisProviders} selectedModel={selectedModel} activeSessionId="ses_project" onAnalyzeVisual={onAnalyzeVisual} onSend={onSend} />);
    fireEvent.change(screen.getByLabelText('Selecionar anexos'), { target: { files: [pngFile('falha.png')] } });
    await waitFor(() => expect(screen.getByText('falha.png')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Interpretar com modelo atual' }));
    await waitFor(() => expect(screen.getByText(/não está autenticado no perfil ativo/)).toBeTruthy());
    expect(screen.getByText('Falha na análise')).toBeTruthy();
    expect(screen.getByText('falha.png')).toBeTruthy();
    const retryButton = screen.getByRole('button', { name: 'Tentar novamente' });
    expect((retryButton as HTMLButtonElement).disabled).toBe(false);
    act(() => {
      retryButton.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      retryButton.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await waitFor(() => expect(onAnalyzeVisual).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByText(record.response)).toBeTruthy());
    expect(onAnalyzeVisual.mock.calls[0]?.[2]).not.toBe(onAnalyzeVisual.mock.calls[1]?.[2]);
    expect(onAnalyzeVisual.mock.calls[1]?.[3]).toEqual(selectedModel);
    expect(onSend).not.toHaveBeenCalled();
  });

  it('habilita o envio pessoal quando a instância isolada está conectada', async () => {
    const onSend = vi.fn().mockResolvedValue(true);
    render(<ChatPanel {...baseProps} freeMode onSend={onSend} />);
    fireEvent.change(screen.getByLabelText('Mensagem'), { target: { value: 'Olá, Normandy' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensagem' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('Olá, Normandy', [], expect.any(Function), 'general'));
    expect(screen.getByText(/Instância, sessões, instruções e autenticação próprias/)).toBeTruthy();
  });

  it('mantém o envio pessoal bloqueado até escolher explicitamente um modelo', () => {
    render(<ChatPanel {...baseProps} freeMode selectedModel={null} />);
    expect((screen.getByRole('button', { name: 'Enviar mensagem' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Selecione um modelo pessoal', { selector: '.composer__footer span' })).toBeTruthy();
  });

  it('mostra o provider no menu de modelos e encaminha providerID/modelID sem alterar o ID', () => {
    const onSelectModel = vi.fn();
    render(<ChatPanel {...baseProps} freeMode selectedModel={null} onSelectModel={onSelectModel} providers={[{
      id: 'vercel', name: 'Vercel', models: {
        'openai/gpt-6-luna-fast': { id: 'openai/gpt-6-luna-fast', name: 'GPT-6 Luna (Fast)' },
      },
    }]} />);
    fireEvent.click(screen.getByRole('button', { name: /Modelo da conversa/ }));
    expect(screen.getByRole('group', { name: 'Vercel · vercel' })).toBeTruthy();
    fireEvent.change(screen.getByRole('combobox', { name: 'Filtrar modelos por texto' }), { target: { value: 'gpt-6-luna-fast' } });
    fireEvent.click(screen.getByRole('option', { name: /GPT-6 Luna \(Fast\).*Vercel.*vercel/ }));
    expect(onSelectModel).toHaveBeenCalledWith({ providerID: 'vercel', modelID: 'openai/gpt-6-luna-fast' });
  });

  it('filtra por nome/ID do modelo e provedor sem perder a opção que já está selecionada', () => {
    const onSelectModel = vi.fn();
    render(<ChatPanel {...baseProps} onSelectModel={onSelectModel} selectedModel={{ providerID: 'openai', modelID: 'gpt-4o' }} providers={[
      { id: 'openai', name: 'OpenAI', models: {
        'gpt-4o': { id: 'gpt-4o', name: 'GPT-4o' },
        'gpt-6-luna-fast': { id: 'gpt-6-luna-fast', name: 'GPT-6 Luna Fast' },
      } },
      { id: 'anthropic', name: 'Anthropic', models: { 'claude-sonnet': { id: 'claude-sonnet', name: 'Claude Sonnet' } } },
    ]} />);

    fireEvent.click(screen.getByRole('button', { name: /Modelo da conversa/ }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Filtrar modelos por texto' }), { target: { value: 'luna fast' } });
    expect(screen.getByRole('option', { name: /GPT-6 Luna Fast.*OpenAI.*openai/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Modelo da conversa: GPT-4o · openai' })).toBeTruthy();
    fireEvent.click(screen.getByRole('option', { name: /GPT-6 Luna Fast.*OpenAI.*openai/ }));
    expect(onSelectModel).toHaveBeenCalledWith({ providerID: 'openai', modelID: 'gpt-6-luna-fast' });

    fireEvent.click(screen.getByRole('button', { name: /Modelo da conversa/ }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Filtrar modelos por texto' }), { target: { value: 'anthropic' } });
    expect(screen.getByRole('option', { name: /Claude Sonnet.*Anthropic.*anthropic/ })).toBeTruthy();
    fireEvent.change(screen.getByRole('combobox', { name: 'Filtrar modelos por texto' }), { target: { value: 'modelo-inexistente' } });
    expect(screen.getByRole('status').textContent).toContain('Nenhum modelo corresponde ao filtro.');
  });

  it('bloqueia um modelo pessoal retido no estado quando já não existe no catálogo configurado', () => {
    render(<ChatPanel {...baseProps} freeMode selectedModel={{ providerID: 'vercel', modelID: 'openai/gpt-6-luna-fast' }} providers={[{
      id: 'openai', name: 'OpenAI', models: { 'gpt-6-luna': { id: 'gpt-6-luna' } },
    }]} />);
    expect((screen.getByRole('button', { name: 'Enviar mensagem' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/não está configurado no perfil pessoal/)).toBeTruthy();
  });

  it('prepara continuação explícita sem reenviar o prompt anterior', async () => {
    const onSend = vi.fn().mockResolvedValue(true);
    const onPrepareContinuation = vi.fn().mockResolvedValue(true);
    render(<ChatPanel {...baseProps} onSend={onSend} canPrepareContinuation onPrepareContinuation={onPrepareContinuation} />);
    fireEvent.change(screen.getByLabelText('Mensagem'), { target: { value: 'executar o comando original' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preparar continuação' }));
    await waitFor(() => expect((screen.getByLabelText('Mensagem') as HTMLTextAreaElement).value).toBe(CONTINUATION_PROMPT));
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar rascunho anterior' }));
    expect((screen.getByLabelText('Mensagem') as HTMLTextAreaElement).value).toBe('executar o comando original');
    fireEvent.click(screen.getByRole('button', { name: 'Preparar continuação' }));
    await waitFor(() => expect((screen.getByLabelText('Mensagem') as HTMLTextAreaElement).value).toBe(CONTINUATION_PROMPT));
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensagem' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith(CONTINUATION_PROMPT, [], expect.any(Function), 'general'));
    expect(onSend).not.toHaveBeenCalledWith('executar o comando original', expect.anything(), expect.anything());
  });

  it('seleciona um anexo simples, exibe nome/tamanho e inclui-o na mensagem enviada', async () => {
    const onSend = vi.fn().mockResolvedValue(true);
    render(<ChatPanel {...baseProps} onSend={onSend} />);
    fireEvent.change(screen.getByLabelText('Selecionar anexos'), { target: { files: [pngFile('tela-atual.png'), pngFile('detalhe.png', 2)] } });
    await waitFor(() => expect(screen.getByText('tela-atual.png')).toBeTruthy());
    expect(screen.getByText('detalhe.png')).toBeTruthy();
    const thumbnails = [...document.querySelectorAll('.composer__attachments .attachment-card__info span')];
    expect(thumbnails.map((item) => item.textContent)).toEqual(['tela-atual.png', 'detalhe.png']);
    fireEvent.click(screen.getByRole('button', { name: 'Mover detalhe.png para a esquerda' }));
    expect([...document.querySelectorAll('.composer__attachments .attachment-card__info span')].map((item) => item.textContent)).toEqual(['detalhe.png', 'tela-atual.png']);
    fireEvent.click(screen.getByRole('button', { name: 'Ampliar detalhe.png' }));
    expect(screen.getByRole('dialog', { name: 'Visualização de detalhe.png' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Fechar visualização' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remover detalhe.png' }));
    expect(screen.queryByText('detalhe.png')).toBeNull();
    fireEvent.change(screen.getByLabelText('Mensagem'), { target: { value: 'Analise esta tela' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensagem' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledOnce());
    const [text, attachments] = onSend.mock.calls[0] as [string, Array<{ filename: string; dataUrl: string; role: string | null; usage?: string }>];
    expect(text).toBe('Analise esta tela');
    expect(attachments).toHaveLength(1);
    expect(attachments[0]?.filename).toBe('tela-atual.png');
    expect(attachments[0]?.dataUrl.startsWith('data:image/png;base64,')).toBe(true);
    expect(attachments[0]?.role).toBeNull();
    expect(attachments[0]?.usage).toBe('exact_asset');
  });

  it('preserva texto e imagem ao falhar o envio', async () => {
    const onSend = vi.fn().mockResolvedValue(false);
    render(<ChatPanel {...baseProps} onSend={onSend} />);
    fireEvent.change(screen.getByLabelText('Selecionar anexos'), { target: { files: [pngFile('preservar.png')] } });
    await waitFor(() => expect(screen.getByText('preservar.png')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Mensagem'), { target: { value: 'Não perder esse texto' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensagem' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledOnce());
    expect((screen.getByLabelText('Mensagem') as HTMLTextAreaElement).value).toBe('Não perder esse texto');
    expect(screen.getByText('preservar.png')).toBeTruthy();
  });

  it('limpa o prompt enviado quando a espera falha, preservando o rascunho apenas se não houve aceitação', async () => {
    const onSend = vi.fn(async (_text: string, _attachments: ChatAttachment[], onSubmitted?: () => void) => {
      onSubmitted?.();
      return false;
    });
    render(<ChatPanel {...baseProps} onSend={onSend} />);
    fireEvent.change(screen.getByLabelText('Mensagem'), { target: { value: 'continuar após envio aceito' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensagem' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledOnce());
    expect((screen.getByLabelText('Mensagem') as HTMLTextAreaElement).value).toBe('');
  });

  it('limpa texto e referência no aceite, sem esperar a conclusão da tarefa', async () => {
    let finishExecution: ((success: boolean) => void) | undefined;
    const onSend = vi.fn((_text: string, _attachments: ChatAttachment[], onSubmitted?: () => void) => {
      const execution = new Promise<boolean>((resolve) => { finishExecution = resolve; });
      onSubmitted?.();
      return execution;
    });
    const assetId = '9'.repeat(64);
    const scope = 'project:c:\\work\\site';
    const attachment = {
      id: assetId, filename: 'accepted.png', mime: 'image/png', size: 4,
      dataUrl: 'data:image/png;base64,AAAA', role: null, usage: 'exact_asset' as const,
      assetId, assetProfileId: 'project' as const, assetProjectId: 'project-hash', assetScope: scope,
    };
    render(<ChatPanel {...baseProps} workMode="visual" assetDirectory="C:/work/site" onSend={onSend} />);
    window.dispatchEvent(new CustomEvent('normandy:project-asset-reuse', { detail: { personal: false, projectId: scope, attachment } }));
    await waitFor(() => expect(screen.getByText('accepted.png')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Mensagem'), { target: { value: 'Pergunta aceita pelo servidor' } });
    fillVisualRoute('/guest-room');
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensagem' }));

    await waitFor(() => expect((screen.getByLabelText('Mensagem') as HTMLTextAreaElement).value).toBe(''));
    expect(screen.queryByText('accepted.png')).toBeNull();
    expect((onSend.mock.calls[0]?.[1] as ChatAttachment[])[0]).toMatchObject({ assetId, role: 'reference', usage: 'visual_reference' });
    expect(onSend).toHaveBeenCalledOnce();
    await act(async () => { finishExecution?.(true); });
  });

  it('envia os cartões de comparação com papéis Atual e Objetivo explícitos', async () => {
    const onSend = vi.fn().mockResolvedValue(true);
    render(<ChatPanel {...baseProps} workMode="visual_analysis" assetDirectory="C:/work/site" onSend={onSend} />);
    fireEvent.click(screen.getByRole('button', { name: /Comparar visual/ }));
    fireEvent.change(screen.getByLabelText('Selecionar imagem ATUAL'), { target: { files: [pngFile('atual.png')] } });
    await waitFor(() => expect(screen.getByText('atual.png')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Selecionar imagem OBJETIVO'), { target: { files: [pngFile('objetivo.png')] } });
    await waitFor(() => expect(screen.getByText('objetivo.png')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Mensagem'), { target: { value: 'Compare a interface' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensagem' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledOnce());
    const [, attachments] = onSend.mock.calls[0] as [string, Array<{ filename: string; role: string | null; usage?: string; assetId?: string }>];
    expect(attachments.map(({ filename, role }) => [filename, role])).toEqual([
      ['atual.png', 'current'], ['objetivo.png', 'target'],
    ]);
    expect(attachments.map(({ usage }) => usage)).toEqual(['visual_reference', 'visual_reference']);
    const libraryImports = invokeMock.mock.calls.filter(([command]) => command === 'project_asset_import');
    expect(libraryImports).toHaveLength(2);
    expect(libraryImports.map(([, args]) => args?.attachment)).toEqual([
      expect.objectContaining({ role: 'current', usage: 'visual_reference' }),
      expect.objectContaining({ role: 'target', usage: 'visual_reference' }),
    ]);
    expect(attachments.map(({ assetId }) => assetId)).toEqual(['a'.repeat(64), 'a'.repeat(64)]);
  });

  it('registra as duas imagens do Objetivo no projeto e preserva a escolha explícita por assetId', async () => {
    let importIndex = 0;
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'project_worktrees') return {
        repositoryRoot: 'C:/repo', selectedDirectory: 'C:/repo-worktrees/feature', projectRelativePath: '',
        worktrees: [{ path: 'C:/repo-worktrees/feature', projectDirectory: 'C:/repo-worktrees/feature', projectDirectoryAvailable: true,
          branch: 'feature', head: '1'.repeat(40), current: true, detached: false, dirty: false, changedFiles: 0, locked: false, prunable: false }],
      };
      if (command === 'project_asset_import') {
        importIndex += 1;
        const assetId = (importIndex === 1 ? 'a' : 'b').repeat(64);
        return { assetId, profileId: 'project', projectId: 'repo-hash', filename: 'duplicate.png', mime: 'image/png', size: 10, sha256: assetId, addedAt: importIndex, available: true, fileAvailable: true, referenceCount: 0, exports: [] };
      }
      throw new Error(`unexpected command ${command}`);
    });
    const onSend = vi.fn().mockResolvedValue(true);
    const worktree = 'C:/repo-worktrees/feature';
    render(<ChatPanel {...baseProps} workMode="visual" assetDirectory={worktree} onSend={onSend} />);
    fireEvent.change(screen.getByLabelText('Selecionar imagens OBJETIVO'), { target: { files: [pngFile('duplicate.png', 1), pngFile('duplicate.png', 2)] } });
    await waitFor(() => expect(importIndex).toBe(2));
    expect(await screen.findAllByText('duplicate.png')).toHaveLength(2);
    const imageImports = invokeMock.mock.calls.filter(([command]) => command === 'project_asset_import');
    expect(imageImports).toHaveLength(2);
    expect(imageImports.every(([, args]) => args?.directory === 'C:/repo')).toBe(true);

    const intentGroups = screen.getAllByRole('group', { name: 'Uso no Mudar visual para duplicate.png' });
    fireEvent.click(within(intentGroups[0]!).getByRole('button', { name: 'Usar no projeto' }));
    fireEvent.click(within(intentGroups[1]!).getByRole('button', { name: 'Usar no projeto' }));
    fireEvent.change(screen.getByLabelText('Mensagem'), { target: { value: 'Aplique a primeira imagem no cabeçalho e a segunda no player.' } });
    fillVisualRoute('/guest-room');
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensagem' }));

    await waitFor(() => expect(onSend).toHaveBeenCalledOnce());
    const sentAttachments = onSend.mock.calls[0]?.[1] as ChatAttachment[];
    expect(sentAttachments.map((item) => item.assetId)).toEqual(['a'.repeat(64), 'b'.repeat(64)]);
    expect(sentAttachments.map((item) => item.visualAssetIntent)).toEqual(['use_in_project', 'use_in_project']);
    expect(sentAttachments.every((item) => item.assetProfileId === 'project' && item.assetProjectId === 'repo-hash')).toBe(true);
  });

  it('usa Geral por padrão, envia o modo selecionado e não permite alterá-lo durante execução', async () => {
    const onSend = vi.fn().mockResolvedValue(true);
    const onWorkModeChange = vi.fn();
    const view = render(<ChatPanel {...baseProps} onSend={onSend} workMode="general" onWorkModeChange={onWorkModeChange} />);
    const modeGroup = screen.getByRole('group', { name: 'Modo de trabalho' });
    expect(modeGroup.querySelector('button[aria-pressed="true"]')?.textContent).toContain('Geral');
    fireEvent.change(screen.getByLabelText('Mensagem'), { target: { value: 'Redesenhe o layout e ajuste as cores.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensagem' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('Redesenhe o layout e ajuste as cores.', [], expect.any(Function), 'general'));
    onSend.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Mudar visual' }));
    expect(onWorkModeChange).toHaveBeenCalledWith('visual');
    view.rerender(<ChatPanel {...baseProps} onSend={onSend} workMode="visual" onWorkModeChange={onWorkModeChange} />);
    expect(modeGroup.querySelector('button[aria-pressed="true"]')?.textContent).toContain('Mudar visual');
    fillVisualRoute('/local-selected');
    fireEvent.change(screen.getByLabelText('Mensagem'), { target: { value: 'Reconecte o servidor local.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensagem' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('Reconecte o servidor local.', [], expect.any(Function), 'visual', null, '/local-selected'));

    view.rerender(<ChatPanel {...baseProps} sending workMode="visual" onWorkModeChange={onWorkModeChange} />);
    expect((screen.getByRole('button', { name: 'Geral' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Mudar visual' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('desabilita Mudar visual fora do modo Projeto', () => {
    render(<ChatPanel {...baseProps} freeMode workMode="general" onWorkModeChange={vi.fn()} />);
    expect((screen.getByRole('button', { name: 'Mudar visual' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('aplica Mudar visual fechando o modal sem enviar e mantém miniatura, rota e rascunho no composer', async () => {
    const assetId = 'a'.repeat(64);
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'project_worktrees') return worktreeSnapshot('C:/work/site');
      if (command === 'project_asset_import') return {
        assetId, profileId: 'project', projectId: 'project-hash', filename: 'objetivo.png', mime: 'image/png',
        size: 10, sha256: assetId, addedAt: 1, available: true, fileAvailable: true, referenceCount: 0, exports: [],
      };
      throw new Error(`unexpected command ${command}`);
    });
    const onSend = vi.fn().mockResolvedValue(true);
    const onWorkModeChange = vi.fn();
    render(<ChatPanel {...baseProps} compact workMode="visual" assetDirectory="C:/work/site" onSend={onSend} onWorkModeChange={onWorkModeChange} />);
    fillVisualRoute('/area/objetivo');
    fireEvent.change(screen.getByLabelText('Selecionar imagens OBJETIVO'), { target: { files: [pngFile('objetivo.png')] } });
    await waitFor(() => expect(screen.getByText('objetivo.png')).toBeTruthy());
    fireEvent.click(within(screen.getByRole('group', { name: 'Uso no Mudar visual para objetivo.png' })).getByRole('button', { name: 'Usar no projeto' }));
    fireEvent.change(screen.getByLabelText('Mensagem'), { target: { value: 'Ajuste a tela' } });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }));
    expect(screen.queryByRole('dialog', { name: 'Mudar visual' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Mudar visual' }).getAttribute('aria-pressed')).toBe('true');
    expect(onSend).not.toHaveBeenCalled();
    expect(onWorkModeChange).not.toHaveBeenCalledWith('general');
    expect(screen.getByLabelText('Ampliar objetivo.png')).toBeTruthy();
    expect(screen.getByText('objetivo.png')).toBeTruthy();
    expect((screen.getByLabelText('Rota da página') as HTMLInputElement).value).toBe('/area/objetivo');
    expect(screen.getByDisplayValue('Ajuste a tela')).toBeTruthy();
    expect(within(screen.getByRole('group', { name: 'Uso no Mudar visual para objetivo.png' })).getByRole('button', { name: 'Usar no projeto' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Mudar visual' }));
    expect((screen.getByLabelText('Rota da página') as HTMLInputElement).value).toBe('/area/objetivo');
    expect(screen.getByText('objetivo.png')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensagem' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('Ajuste a tela', [expect.objectContaining({
      filename: 'objetivo.png',
      dataUrl: expect.stringContaining('data:image/png;base64,'),
      visualAssetIntent: 'use_in_project',
      usage: 'visual_reference',
    })], expect.any(Function), 'visual', null, '/area/objetivo'));
  });

  it('fechar o modal Mudar visual pelo X não envia a tarefa', () => {
    const onSend = vi.fn();
    const onWorkModeChange = vi.fn();
    render(<ChatPanel {...baseProps} compact workMode="visual" onSend={onSend} onWorkModeChange={onWorkModeChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Fechar Mudar visual' }));
    expect(onWorkModeChange).toHaveBeenCalledWith('general');
    expect(onSend).not.toHaveBeenCalled();
  });

  it('aceita imagem colada pelo clipboard como anexo da sessão', async () => {
    render(<ChatPanel {...baseProps} />);
    fireEvent.paste(screen.getByLabelText('Mensagem'), {
      clipboardData: { items: [{ kind: 'file', type: 'image/png', getAsFile: () => pngFile('clipboard.png') }] },
    });
    await waitFor(() => expect(screen.getByText('clipboard.png')).toBeTruthy());
  });

  it('exige uma rota concreta em Mudar visual, sem exigir imagens, e preserva a rota após falha e troca de modo', async () => {
    const onSend = vi.fn().mockResolvedValue(false);
    const view = render(<ChatPanel {...baseProps} workMode="visual" onSend={onSend} onWorkModeChange={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Mensagem'), { target: { value: 'Altere o cabeçalho desta página.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensagem' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Informe a rota exata');
    expect(onSend).not.toHaveBeenCalled();

    fillVisualRoute('/dj/painel/salas/abc123');
    expect(screen.getByRole('button', { name: 'Enviar mensagem' })).toHaveProperty('disabled', false);
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensagem' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith(
      'Altere o cabeçalho desta página.', [], expect.any(Function), 'visual', null, '/dj/painel/salas/abc123',
    ));
    expect((screen.getByRole('textbox', { name: 'Rota da página' }) as HTMLInputElement).value).toBe('/dj/painel/salas/abc123');

    view.rerender(<ChatPanel {...baseProps} workMode="general" onSend={onSend} onWorkModeChange={vi.fn()} />);
    view.rerender(<ChatPanel {...baseProps} workMode="visual" onSend={onSend} onWorkModeChange={vi.fn()} />);
    expect((screen.getByRole('textbox', { name: 'Rota da página' }) as HTMLInputElement).value).toBe('/dj/painel/salas/abc123');
  });
});
