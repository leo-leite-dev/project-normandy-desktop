// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ProjectPanel } from './ProjectPanel';

const sessions = [
  { id: 'ses_fixture_recent', title: 'Sessão recente fixture' },
  { id: 'ses_fixture_hidden', title: 'Sessão oculta fixture' },
];

afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); });

function renderPanel(overrides: Partial<Parameters<typeof ProjectPanel>[0]> = {}) {
  return render(<ProjectPanel project={'C:\\fixture\\project'} sessions={sessions} activeSession={null} nativeAvailable onPick={vi.fn()} onSelectSession={vi.fn()} onRenameSession={vi.fn().mockResolvedValue(undefined)} onDeleteSession={vi.fn().mockResolvedValue(undefined)} isSessionRunning={() => false} onOpenInstructions={vi.fn()} {...overrides} />);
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
  renderPanel({ isSessionRunning: (id) => id === 'ses_fixture_recent' });
  fireEvent.click(screen.getByRole('button', { name: 'Ações da sessão Sessão recente fixture' }));
  expect((screen.getByRole('menuitem', { name: 'Renomear' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('menuitem', { name: 'Excluir permanentemente' }) as HTMLButtonElement).disabled).toBe(true);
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
