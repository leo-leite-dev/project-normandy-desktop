// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { openUrlMock, writeTextMock, isTauriMock, invokeMock } = vi.hoisted(() => ({
  openUrlMock: vi.fn<(...args: unknown[]) => Promise<void>>(),
  writeTextMock: vi.fn<(...args: unknown[]) => Promise<void>>(),
  isTauriMock: vi.fn<() => boolean>(),
  invokeMock: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
}));

vi.mock('@tauri-apps/api/core', () => ({ isTauri: isTauriMock, invoke: invokeMock }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: openUrlMock }));
vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({ writeText: writeTextMock }));
vi.mock('./Model3DWorkspace', () => ({
  Model3DWorkspace: ({ projectDirectory }: { projectDirectory: string }) => <section aria-label="Estúdio 3D">{projectDirectory}</section>,
}));

import { ChatPanel } from './ChatPanel';
import { WorkspaceSectionContext } from './WorkspaceSectionContext';
import type { Provider } from '../services/opencode';

const providers: Provider[] = [{
  id: 'vision-provider',
  name: 'Vision',
  models: {
    'vision-model': {
      id: 'vision-model',
      capabilities: { input: { image: true, text: true }, output: { text: true } },
      variants: { precise: {} },
    },
  },
}];

const baseProps = {
  messages: [],
  connection: 'connected' as const,
  sending: false,
  canCancel: false,
  error: null,
  onSend: vi.fn().mockResolvedValue(true),
  onCancel: vi.fn().mockResolvedValue(undefined),
  demoLabel: null,
  openReportOnMount: false,
  providers,
  selectedModel: { providerID: 'vision-provider', modelID: 'vision-model' },
  onSelectModel: vi.fn(),
  executionLabel: 'Normandy pronta',
  executionStatus: 'idle' as const,
  freeMode: false,
  canPrepareContinuation: false,
  onPrepareContinuation: vi.fn().mockResolvedValue(false),
};

describe('controles do compositor no ChatPanel', () => {
  beforeAll(() => {
    HTMLElement.prototype.scrollTo = vi.fn();
  });

  beforeEach(() => {
    isTauriMock.mockReset().mockReturnValue(true);
    invokeMock.mockReset().mockResolvedValue([]);
    writeTextMock.mockReset().mockResolvedValue(undefined);
    openUrlMock.mockReset().mockResolvedValue(undefined);
    baseProps.onSelectModel.mockClear();
  });

  afterEach(() => { cleanup(); });

  it('mantém modo, modelo e variant na mesma linha de controles do compositor', () => {
    render(<ChatPanel {...baseProps} />);

    const controls = document.querySelector('.composer__controls');
    expect(controls).toBeTruthy();
    const modeGroup = controls?.querySelector('.work-mode-selector');
    expect(modeGroup).toBeTruthy();
    expect([...(modeGroup?.querySelectorAll('button') ?? [])].map((button) => button.textContent?.trim())).toEqual(
      ['Geral', 'Analisar visual', 'Mudar visual'],
    );
    const modelPicker = controls?.querySelector('.model-picker');
    expect(modelPicker).toBeTruthy();
    expect(modelPicker?.querySelector('.model-picker__trigger')).toBeTruthy();
    expect(modelPicker?.querySelector('select[aria-label="Variante do modelo"]')).toBeTruthy();

    const pickers = [...document.querySelectorAll('.model-picker')];
    expect(pickers).toHaveLength(1);
    expect(pickers[0]?.closest('.composer')).toBeTruthy();
    expect(document.querySelector('.chat__composer-support .model-picker')).toBeNull();
  });

  it('altera a variant pelo seletor sem trocar o modelo selecionado', () => {
    render(<ChatPanel {...baseProps} />);

    fireEvent.change(screen.getByLabelText('Variante do modelo'), { target: { value: 'precise' } });

    expect(baseProps.onSelectModel).toHaveBeenCalledWith({
      providerID: 'vision-provider', modelID: 'vision-model', variant: 'precise',
    });
  });

  it('coloca o botão de Logs/Terminal imediatamente à esquerda do Enviar', () => {
    const onOpenLogs = vi.fn();
    render(<ChatPanel {...baseProps} onOpenLogs={onOpenLogs} logsRefreshedAt={1_735_000_000_000} />);

    const logsButton = screen.getByRole('button', { name: 'Abrir Logs / Terminal' });
    const sendButton = screen.getByRole('button', { name: 'Enviar mensagem' });
    expect(logsButton.nextElementSibling).toBe(sendButton);
    expect(logsButton.getAttribute('data-last-refresh')).toBe('1735000000000');
    expect(logsButton.getAttribute('title')).toContain('Atualizado');

    fireEvent.click(logsButton);
    expect(onOpenLogs).toHaveBeenCalledTimes(1);
  });

  it('omite o botão de Logs/Terminal quando não há ação vinculada', () => {
    render(<ChatPanel {...baseProps} />);

    expect(screen.queryByRole('button', { name: 'Abrir Logs / Terminal' })).toBeNull();
  });

  it('suspende o compositor fora do Chat sem cancelar a operação e o restaura ao retornar', () => {
    const context = {
      section: 'project' as const,
      mirror: null,
      portraitUrl: null,
      mirrorLoading: false,
      mirrorError: null,
      personalConnection: 'disconnected' as const,
      navigate: vi.fn(),
      refreshMirror: vi.fn(),
      openMirrorControls: vi.fn(),
    };
    const props = { ...baseProps, sending: true, canCancel: true, activeSessionId: 'session-1' };
    const view = render(<WorkspaceSectionContext.Provider value={context}><ChatPanel {...props} /></WorkspaceSectionContext.Provider>);

    expect(screen.queryByRole('textbox', { name: 'Mensagem' })).toBeNull();
    expect(baseProps.onCancel).not.toHaveBeenCalled();

    view.rerender(<WorkspaceSectionContext.Provider value={{ ...context, section: 'chat' }}><ChatPanel {...props} /></WorkspaceSectionContext.Provider>);

    expect(screen.getByRole('textbox', { name: 'Mensagem' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancelar execução' })).toBeTruthy();
    expect(baseProps.onCancel).not.toHaveBeenCalled();
  });

  it('preserva draft, SessionId e cancelamento ao alternar Chat → Modelos 3D → Chat', async () => {
    const workspaceContext = { instance: 'project' as const, projectId: 'project-lazy', worktreeId: 'worktree-lazy', directory: 'C:/qa-lazy-loading' };
    const context = {
      section: 'chat' as const,
      workspaceContext,
      mirror: null,
      portraitUrl: null,
      mirrorLoading: false,
      mirrorError: null,
      personalConnection: 'disconnected' as const,
      navigate: vi.fn(),
      refreshMirror: vi.fn(),
      openMirrorControls: vi.fn(),
    };
    const onCancel = vi.fn().mockResolvedValue(undefined);
    const props = { ...baseProps, sending: true, canCancel: true, activeSessionId: 'ses-lazy-loading', draftStoreSessionKey: 'qa-lazy-draft', onCancel };
    const view = render(<WorkspaceSectionContext.Provider value={context}><ChatPanel {...props} /></WorkspaceSectionContext.Provider>);
    fireEvent.change(screen.getByRole('textbox', { name: 'Mensagem' }), { target: { value: 'RASCUNHO_LAZY_3D' } });

    view.rerender(<WorkspaceSectionContext.Provider value={{ ...context, section: 'models3d' }}><ChatPanel {...props} /></WorkspaceSectionContext.Provider>);
    expect(await screen.findByRole('region', { name: 'Estúdio 3D' })).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Mensagem' })).toBeNull();
    expect(onCancel).not.toHaveBeenCalled();

    view.rerender(<WorkspaceSectionContext.Provider value={context}><ChatPanel {...props} /></WorkspaceSectionContext.Provider>);
    await waitFor(() => expect((screen.getByRole('textbox', { name: 'Mensagem' }) as HTMLTextAreaElement).value).toBe('RASCUNHO_LAZY_3D'));
    expect(screen.getByRole('button', { name: 'Cancelar execução' })).toBeTruthy();
    expect(onCancel).not.toHaveBeenCalled();
  });
});
