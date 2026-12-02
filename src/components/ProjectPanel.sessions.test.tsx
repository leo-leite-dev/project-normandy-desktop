// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ProjectPanel } from './ProjectPanel';
import { openCodeSessionDisplayState } from '../services/session-status';

const sessions = [
  { id: 'ses_fixture_recent', title: 'Sessão recente fixture' },
  { id: 'ses_fixture_hidden', title: 'Sessão oculta fixture' },
];

afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); });

function renderPanel(overrides: Partial<Parameters<typeof ProjectPanel>[0]> = {}) {
  const renderedSessions = overrides.sessions ?? sessions;
  return render(<ProjectPanel project={'C:\\fixture\\project'} sessions={renderedSessions} activeSession={null} nativeAvailable onPick={vi.fn()} onSelectSession={vi.fn()} onRenameSession={vi.fn().mockResolvedValue(undefined)} onDeleteSession={vi.fn().mockResolvedValue(undefined)} isSessionRunning={() => false} getSessionDisplayStatus={(id) => openCodeSessionDisplayState(renderedSessions.find((item) => item.id === id) ?? { id, title: id })} onOpenInstructions={vi.fn()} onRefreshInstructionStatus={vi.fn().mockResolvedValue(undefined)} {...overrides} />);
}

it('persists hidden sessions per project and restores them to recents', () => {
  renderPanel();
  fireEvent.click(screen.getByRole('button', { name: 'Ações da sessão Sessão recente fixture' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Ocultar' }));
  expect(screen.queryByText('Sessão recente fixture')).toBeNull();
  cleanup();

  renderPanel({ sessions: [{ id: 'ses_fixture_recent', title: 'Sessão recente fixture' }] });
  fireEvent.click(screen.getByRole('button', { name: 'Visualizar sessões ocultas' }));
  fireEvent.click(screen.getByRole('button', { name: 'Ações da sessão Sessão recente fixture' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Restaurar aos recentes' }));
  expect(screen.queryByText('Sessão recente fixture')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Ver recentes' }));
  expect(screen.getByText('Sessão recente fixture')).toBeTruthy();
});

it('requires explicit confirmation before permanent deletion', async () => {
  const onDeleteSession = vi.fn().mockResolvedValue(undefined);
  vi.spyOn(window, 'confirm').mockReturnValue(false);
  renderPanel({ onDeleteSession });
  fireEvent.click(screen.getByRole('button', { name: 'Ações da sessão Sessão recente fixture' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Excluir permanentemente' }));
  expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('OpenCode usado também pelo VS Code'));
  await waitFor(() => expect(onDeleteSession).not.toHaveBeenCalled());
});

it('disables rename and delete on a running session', () => {
  renderPanel({
    sessions: [{ id: 'ses_fixture_recent', title: 'Sessão recente fixture', active: true, executionStatus: 'waiting_model' }],
    isSessionRunning: (id) => id === 'ses_fixture_recent',
  });
  expect(screen.getByText('Aguardando modelo')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Ações da sessão Sessão recente fixture' }));
  expect((screen.getByRole('menuitem', { name: 'Renomear' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('menuitem', { name: 'Excluir permanentemente' }) as HTMLButtonElement).disabled).toBe(true);
});

it('não marca sessões inativas com histórico concluído como em execução e mostra estado desconhecido sem confirmação', () => {
  renderPanel({ sessions: [
    { id: 'ses_done', title: 'Sessão concluída', active: false, outcome: 'succeeded' },
    { id: 'ses_unknown', title: 'Sessão sem confirmação' },
  ] });
  expect(screen.getByText('Última tarefa concluída')).toBeTruthy();
  expect(screen.getByText('Estado desconhecido')).toBeTruthy();
  expect(screen.queryByText('Em execução')).toBeNull();
});

it('shows the Mirror entry only in the personal panel and invokes its action', () => {
  const onOpenMirror = vi.fn();
  renderPanel({ project: 'Conversa livre', personal: true, onOpenMirror });
  fireEvent.click(screen.getByRole('button', { name: /Espelho/ }));
  expect(onOpenMirror).toHaveBeenCalledOnce();
  cleanup();
  renderPanel({ project: 'C:\\fixture\\project', personal: false, onOpenMirror });
  expect(screen.queryByRole('button', { name: /Espelho/ })).toBeNull();
});

it.each(['project', 'sessions'] as const)('não oferece inclusão/troca de projeto na aba %s', (view) => {
  const onPick = vi.fn();
  renderPanel({ view, onPick });

  expect(screen.queryByRole('button', { name: 'Selecionar projeto' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Abrir ou trocar projeto' })).toBeNull();
  expect(document.querySelector('.project-select')).toBeNull();
  expect(onPick).not.toHaveBeenCalled();
});

it('mantém a criação de sessão pessoal na aba Sessões sem abrir o seletor de projetos', () => {
  const onNewSession = vi.fn();
  const onPick = vi.fn();
  renderPanel({ view: 'sessions', personal: true, project: 'Conversa livre', onNewSession, onPick });

  fireEvent.click(screen.getByRole('button', { name: 'Criar nova sessão pessoal' }));

  expect(onNewSession).toHaveBeenCalledOnce();
  expect(onPick).not.toHaveBeenCalled();
});

it('offers a visible new personal conversation action without replacing prior sessions locally', async () => {
  const onNewSession = vi.fn();
  const existingPersonalSessions = [{ id: 'ses_personal_old', title: 'Conversa pessoal anterior' }];
  renderPanel({
    project: 'Conversa livre',
    personal: true,
    sessions: existingPersonalSessions,
    onNewSession,
  });

  fireEvent.click(screen.getByRole('button', { name: 'Iniciar nova conversa pessoal' }));

  expect(onNewSession).toHaveBeenCalledOnce();
  expect(screen.getByText('Conversa pessoal anterior')).toBeTruthy();
});

it('shows the new conversation action in the chat context panel', () => {
  const onNewSession = vi.fn();
  renderPanel({
    view: 'context',
    project: 'Conversa livre',
    personal: true,
    onNewSession,
  });

  expect(screen.getByRole('button', { name: 'Iniciar nova conversa pessoal' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Iniciar nova conversa pessoal' }));
  expect(onNewSession).toHaveBeenCalledOnce();
});
