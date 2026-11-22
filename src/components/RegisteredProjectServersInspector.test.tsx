// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RegisteredProjectServersInspector } from './RegisteredProjectServersInspector';

const { inspect } = vi.hoisted(() => ({ inspect: vi.fn() }));
vi.mock('../services/project-server-inspector', () => ({ inspectRegisteredProjectServers: inspect }));

afterEach(() => { cleanup(); inspect.mockReset(); });

describe('RegisteredProjectServersInspector', () => {
  it('mostra os projetos e separa frontends confirmados dos não associados sem ações de escrita', async () => {
    inspect.mockResolvedValue({
      projects: [
        { projectId: 'project-a', projectName: 'Projeto A', worktreeDirectory: 'C:/a', selected: true, frontends: [{ url: 'http://127.0.0.1:5100/', port: 5100, httpStatus: 200, verifiedForWorktree: true }], error: null },
        { projectId: 'project-b', projectName: 'Projeto B', worktreeDirectory: 'C:/b', selected: false, frontends: [], error: null },
      ],
      unassociated: [{ url: 'http://127.0.0.1:5300/', port: 5300, httpStatus: 200, verifiedForWorktree: false }],
    });

    render(<RegisteredProjectServersInspector nativeAvailable />);
    fireEvent.click(screen.getByText('Inspecionar servidores dos projetos registrados'));
    fireEvent.click(screen.getByRole('button', { name: 'Inspecionar agora' }));

    expect(await screen.findByText('Projeto A')).toBeTruthy();
    expect(screen.getByText(/5100.*associado/)).toBeTruthy();
    expect(screen.getByText('Projeto B')).toBeTruthy();
    expect(screen.getByText('Nenhum frontend associado confirmado nesta worktree.')).toBeTruthy();
    expect(screen.getByText('Servidores sem associação confirmada')).toBeTruthy();
    expect(screen.getByText(/5300.*não associado/)).toBeTruthy();
    await waitFor(() => expect(inspect).toHaveBeenCalledOnce());
    expect(inspect).toHaveBeenCalledWith('http://localhost:3000');
  });

  it('não permite iniciar inspeção na prévia sem Tauri', () => {
    render(<RegisteredProjectServersInspector nativeAvailable={false} />);
    fireEvent.click(screen.getByText('Inspecionar servidores dos projetos registrados'));
    expect((screen.getByRole('button', { name: 'Inspecionar agora' }) as HTMLButtonElement).disabled).toBe(true);
    expect(inspect).not.toHaveBeenCalled();
  });
});
