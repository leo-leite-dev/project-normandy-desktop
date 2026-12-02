// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { invokeMock, openMock, openUrlMock, writeTextMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  openMock: vi.fn(),
  openUrlMock: vi.fn(),
  writeTextMock: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock, isTauri: () => false }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: openMock }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: openUrlMock }));
vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({ writeText: writeTextMock }));

import App from './App';

describe('preview web sem runtime Tauri', () => {
  beforeAll(() => {
    HTMLDialogElement.prototype.showModal = function showModal() { this.open = true; };
    HTMLDialogElement.prototype.close = function close() { this.open = false; };
    HTMLElement.prototype.scrollTo = vi.fn();
  });

  beforeEach(() => {
    invokeMock.mockReset();
    openMock.mockReset();
    openUrlMock.mockReset();
    writeTextMock.mockReset();
    window.history.replaceState({}, '', '/');
  });

  afterEach(() => cleanup());

  it('mostra prévia sem IPC nativo e mantém projeto/sessões indisponíveis', async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText(/Prévia web: integração OpenCode/);
    const shell = document.querySelector('.desktop-shell');
    expect(shell?.classList.contains('desktop-shell--chat')).toBe(true);
    expect(shell?.classList.contains('desktop-shell--personal')).toBe(true);
    expect(shell?.querySelector('.visual-column')).toBeTruthy();
    expect(shell?.querySelector('.conversation-column')).toBeTruthy();
    expect(shell?.querySelector('.context-column')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Prévia web/ })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Projeto' }));
    expect(shell?.classList.contains('desktop-shell--project')).toBe(true);
    expect(shell?.classList.contains('desktop-shell--personal')).toBe(false);
    expect(shell?.querySelector('.visual-column')).toBeTruthy();
    expect(shell?.querySelector('.context-column')).toBeTruthy();
    expect(document.querySelector('.topbar__context')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Projeto' }));
    expect(screen.queryByRole('button', { name: 'Selecionar projeto' })).toBeNull();
    expect(invokeMock).not.toHaveBeenCalled();
    expect(openMock).not.toHaveBeenCalled();
  });

  it('renderiza apenas mensagem fictícia isolada no modo visual e não envia denúncia', async () => {
    window.history.replaceState({}, '', '/?visual-test=ai-report&report-dialog=1');
    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByText(/MENSAGEM FICTÍCIA DE TESTE VISUAL/)).toBeTruthy();
    expect(screen.getByText(/PRÉVIA ISOLADA: mensagem fictícia/)).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Denunciar resposta de IA' })).toBeTruthy();
    expect(screen.getByText(/TESTE VISUAL — mensagem fictícia/)).toBeTruthy();
    await user.type(screen.getByLabelText('Descreva o problema'), 'Problema visual de teste.');
    await user.click(screen.getByRole('button', { name: 'Abrir e-mail' }));

    const alerts = await screen.findAllByRole('alert');
    expect(alerts.at(-1)?.textContent).toContain('Prévia web');
    expect(openUrlMock).not.toHaveBeenCalled();
    expect(invokeMock).not.toHaveBeenCalled();
  });

});
