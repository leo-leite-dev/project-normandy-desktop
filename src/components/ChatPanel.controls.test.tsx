// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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

import { ChatPanel } from './ChatPanel';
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
});
