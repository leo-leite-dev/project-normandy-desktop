// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatPanel } from './ChatPanel';
import type { Provider } from '../services/opencode';

const providers: Provider[] = [{ id: 'vision-provider', name: 'Vision', models: {
  'vision-model': { id: 'vision-model', capabilities: { input: { image: true, text: true } } },
} }];

const baseProps = {
  messages: [], connection: 'connected' as const, sending: false, canCancel: false, error: null,
  onSend: vi.fn().mockResolvedValue(true), onCancel: vi.fn().mockResolvedValue(undefined),
  demoLabel: null, openReportOnMount: false, providers,
  selectedModel: { providerID: 'vision-provider', modelID: 'vision-model' }, onSelectModel: vi.fn(),
  executionLabel: 'Normandy pronta', executionStatus: 'idle' as const, freeMode: false,
};

function pngFile(name: string): File {
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
  const file = new File([bytes], name, { type: 'image/png' });
  Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.slice().buffer });
  return file;
}

describe('anexos e comparação visual', () => {
  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('mantém a comparação visual disponível ao lado do anexo simples', () => {
    render(<ChatPanel {...baseProps} />);
    fireEvent.click(screen.getByRole('button', { name: /Comparar visual/ }));
    expect(screen.getByText('ATUAL')).toBeTruthy();
    expect(screen.getByText('Como está hoje')).toBeTruthy();
    expect(screen.getByText('OBJETIVO')).toBeTruthy();
    expect(screen.getByText('Como quero que fique')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Enviar mensagem' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('habilita o envio pessoal quando a instância isolada está conectada', async () => {
    const onSend = vi.fn().mockResolvedValue(true);
    render(<ChatPanel {...baseProps} freeMode onSend={onSend} />);
    fireEvent.change(screen.getByLabelText('Mensagem'), { target: { value: 'Olá, Normandy' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensagem' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('Olá, Normandy', []));
    expect(screen.getByText(/Instância, sessões, instruções e autenticação próprias/)).toBeTruthy();
  });

  it('mantém o envio pessoal bloqueado até escolher explicitamente um modelo', () => {
    render(<ChatPanel {...baseProps} freeMode selectedModel={null} />);
    expect((screen.getByRole('button', { name: 'Enviar mensagem' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Selecione um modelo pessoal', { selector: '.composer__footer span' })).toBeTruthy();
  });

  it('mostra o provider no nome do modelo e encaminha providerID/modelID sem alterar o ID', () => {
    const onSelectModel = vi.fn();
    render(<ChatPanel {...baseProps} freeMode selectedModel={null} onSelectModel={onSelectModel} providers={[{
      id: 'vercel', name: 'Vercel', models: {
        'openai/gpt-6-luna-fast': { id: 'openai/gpt-6-luna-fast', name: 'GPT-6 Luna (Fast)' },
      },
    }]} />);
    expect(screen.getByRole('group', { name: 'Vercel · vercel' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('MODELO DA CONVERSA'), { target: { value: 'vercel/openai/gpt-6-luna-fast' } });
    expect(onSelectModel).toHaveBeenCalledWith({ providerID: 'vercel', modelID: 'openai/gpt-6-luna-fast' });
  });

  it('bloqueia um modelo pessoal retido no estado quando já não existe no catálogo configurado', () => {
    render(<ChatPanel {...baseProps} freeMode selectedModel={{ providerID: 'vercel', modelID: 'openai/gpt-6-luna-fast' }} providers={[{
      id: 'openai', name: 'OpenAI', models: { 'gpt-6-luna': { id: 'gpt-6-luna' } },
    }]} />);
    expect((screen.getByRole('button', { name: 'Enviar mensagem' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/não está configurado no perfil pessoal/)).toBeTruthy();
  });

  it('seleciona um anexo simples, exibe nome/tamanho e inclui-o na mensagem enviada', async () => {
    const onSend = vi.fn().mockResolvedValue(true);
    render(<ChatPanel {...baseProps} onSend={onSend} />);
    fireEvent.change(screen.getByLabelText('Selecionar anexos'), { target: { files: [pngFile('tela-atual.png')] } });
    await waitFor(() => expect(screen.getByText('tela-atual.png')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Mensagem'), { target: { value: 'Analise esta tela' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensagem' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledOnce());
    const [text, attachments] = onSend.mock.calls[0] as [string, Array<{ filename: string; dataUrl: string; role: string | null }>];
    expect(text).toBe('Analise esta tela');
    expect(attachments[0]?.filename).toBe('tela-atual.png');
    expect(attachments[0]?.dataUrl.startsWith('data:image/png;base64,')).toBe(true);
    expect(attachments[0]?.role).toBeNull();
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

  it('envia os cartões de comparação com papéis Atual e Objetivo explícitos', async () => {
    const onSend = vi.fn().mockResolvedValue(true);
    render(<ChatPanel {...baseProps} onSend={onSend} />);
    fireEvent.click(screen.getByRole('button', { name: /Comparar visual/ }));
    fireEvent.change(screen.getByLabelText('Selecionar imagem ATUAL'), { target: { files: [pngFile('atual.png')] } });
    await waitFor(() => expect(screen.getByText('atual.png')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Selecionar imagem OBJETIVO'), { target: { files: [pngFile('objetivo.png')] } });
    await waitFor(() => expect(screen.getByText('objetivo.png')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Mensagem'), { target: { value: 'Compare a interface' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensagem' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledOnce());
    const [, attachments] = onSend.mock.calls[0] as [string, Array<{ filename: string; role: string | null }>];
    expect(attachments.map(({ filename, role }) => [filename, role])).toEqual([
      ['atual.png', 'current'], ['objetivo.png', 'target'],
    ]);
  });

  it('aceita imagem colada pelo clipboard como anexo da sessão', async () => {
    render(<ChatPanel {...baseProps} />);
    fireEvent.paste(screen.getByLabelText('Mensagem'), {
      clipboardData: { items: [{ kind: 'file', type: 'image/png', getAsFile: () => pngFile('clipboard.png') }] },
    });
    await waitFor(() => expect(screen.getByText('clipboard.png')).toBeTruthy());
  });
});
