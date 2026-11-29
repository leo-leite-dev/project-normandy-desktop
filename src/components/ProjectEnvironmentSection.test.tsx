// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const invokeMock = vi.hoisted(() => vi.fn());
const listenMock = vi.hoisted(() => vi.fn(async () => vi.fn()));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));
vi.mock('@tauri-apps/api/event', () => ({ listen: listenMock }));

import { clearProjectLocalhostDraft, clearProjectLocalhostSelection, PROJECT_WORKTREE_SELECT_EVENT, PROJECT_WORKTREE_SELECT_RESULT_EVENT, PROJECT_WORKTREE_SWITCH_LOCK_EVENT, projectLocalhostDraftFor, projectLocalhostSelectionFor } from '../services/project-environment';
import type { ProjectRuntimePreference } from '../types';
import { ProjectEnvironmentSection } from './ProjectEnvironmentSection';

const mainWorktree = {
  path: 'C:/repo', projectDirectory: 'C:/repo', branch: 'main', head: 'a'.repeat(40), current: true,
  projectDirectoryAvailable: true, detached: false, dirty: true, changedFiles: 2, locked: false, prunable: false,
};
const featureWorktree = {
  path: 'C:/repo-worktrees/feature', projectDirectory: 'C:/repo-worktrees/feature', branch: 'feature', head: 'b'.repeat(40), current: false,
  projectDirectoryAvailable: true, detached: false, dirty: false, changedFiles: 0, locked: false, prunable: false,
};
const stoppedServer = { state: 'stopped', url: null, worktreePath: null, scriptName: null, verifiedForWorktree: false, httpStatus: null, error: null };

afterEach(() => { cleanup(); clearProjectLocalhostSelection('C:/repo'); clearProjectLocalhostDraft('C:/repo'); invokeMock.mockReset(); vi.restoreAllMocks(); });

it('limita o resumo Servidor/Worktree a Projeto e Worktree sem remover conexões da variante completa', async () => {
  invokeMock.mockImplementation(async (command: string) => {
    if (command === 'project_worktrees') return { repositoryRoot: 'C:/repo', selectedDirectory: 'C:/repo', projectRelativePath: '', worktrees: [mainWorktree] };
    if (command === 'project_dev_scripts') return { packageDirectory: 'C:/repo', packageManager: 'npm', scripts: [{ name: 'dev', packageManager: 'npm', packageDirectory: 'C:/repo' }] };
    if (command === 'project_localhost_candidates') return [];
    if (command === 'project_dev_server_status') return stoppedServer;
    throw new Error(`unexpected command ${command}`);
  });
  render(<ProjectEnvironmentSection activeDirectory="C:/repo" nativeAvailable summaryOnly strictWorktreeServer allowWorktreeSelection={false} onRepositoryRootChanged={vi.fn()} />);

  expect(await screen.findByText('Projeto principal')).toBeTruthy();
  expect(screen.getByText('Worktree ativa', { exact: true })).toBeTruthy();
  expect(screen.queryByRole('textbox', { name: 'URL localhost' })).toBeNull();
  expect(screen.queryByText('Servidor do projeto · frontend localhost')).toBeNull();
  expect(screen.queryByRole('combobox', { name: 'Script de desenvolvimento' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Conectar' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Iniciar servidor' })).toBeNull();
});

it('expõe escolha Web/EXE e preferência entre executáveis no painel compacto híbrido sem criar outro botão de início', async () => {
  invokeMock.mockImplementation(async (command: string) => {
    if (command === 'project_worktrees') return { repositoryRoot: 'C:/repo', selectedDirectory: 'C:/repo', projectRelativePath: '', worktrees: [mainWorktree] };
    if (command === 'project_dev_scripts') return { packageDirectory: 'C:/repo', packageManager: 'npm', scripts: [{ name: 'dev', packageManager: 'npm', packageDirectory: 'C:/repo' }] };
    if (command === 'project_localhost_candidates') return [];
    if (command === 'project_dev_server_status') return stoppedServer;
    if (command === 'project_executable_status') return { state: 'stopped', executablePath: null, processId: null, exitCode: null, error: null };
    throw new Error(`unexpected command ${command}`);
  });
  const onPreferenceChange = vi.fn<(preference: ProjectRuntimePreference) => void>();
  const onWebServerStatusChange = vi.fn();
  const candidates = ['C:/repo/bin/one.exe', 'C:/repo/bin/two.exe'];
  const onRepositoryRootChanged = vi.fn();
  const view = render(<ProjectEnvironmentSection activeDirectory="C:/repo" nativeAvailable summaryOnly strictWorktreeServer allowWorktreeSelection={false}
    runtimeControl={{ kind: 'hybrid', requiresRuntimeChoice: true, preference: { mode: 'web', executablePath: null }, executableCandidates: candidates, executableScanError: null, onPreferenceChange, onWebServerStatusChange }}
    onRepositoryRootChanged={onRepositoryRootChanged} />);

  const runtimeMode = await screen.findByRole('combobox', { name: 'Destino do botão de conexão' }) as HTMLSelectElement;
  expect(runtimeMode.value).toBe('');
  expect(screen.getByText('Web + EXE', { exact: true })).toBeTruthy();
  fireEvent.change(screen.getByRole('combobox', { name: 'Destino do botão de conexão' }), { target: { value: 'exe' } });
  view.rerender(<ProjectEnvironmentSection activeDirectory="C:/repo" nativeAvailable summaryOnly strictWorktreeServer allowWorktreeSelection={false}
    runtimeControl={{ kind: 'hybrid', requiresRuntimeChoice: false, preference: { mode: 'exe', executablePath: null }, executableCandidates: candidates, executableScanError: null, onPreferenceChange, onWebServerStatusChange }}
    onRepositoryRootChanged={onRepositoryRootChanged} />);
  fireEvent.change(screen.getByRole('combobox', { name: 'Executável Windows' }), { target: { value: candidates[1] } });
  expect(onPreferenceChange).toHaveBeenNthCalledWith(1, { mode: 'exe', executablePath: null }, true);
  expect(onPreferenceChange).toHaveBeenNthCalledWith(2, { mode: 'exe', executablePath: candidates[1] });
  expect(screen.queryByRole('button', { name: 'Abrir executável' })).toBeNull();
});

it('mostra a worktree real e sinaliza alterações locais antes da troca', async () => {
  invokeMock.mockImplementation(async (command: string) => {
    if (command === 'project_worktrees') return { repositoryRoot: 'C:/repo', selectedDirectory: 'C:/repo', projectRelativePath: '', worktrees: [mainWorktree, featureWorktree] };
    if (command === 'project_dev_scripts') return { packageDirectory: 'C:/repo', packageManager: 'npm', scripts: [{ name: 'dev', packageManager: 'npm', packageDirectory: 'C:/repo' }] };
    if (command === 'project_localhost_candidates') return [];
    if (command === 'project_dev_server_status') return stoppedServer;
    throw new Error(`unexpected command ${command}`);
  });
  const onRepositoryRootChanged = vi.fn();
  const selection = new Promise<{ requestId: string; projectDirectory: string }>((resolve) => {
    window.addEventListener(PROJECT_WORKTREE_SELECT_EVENT, (event) => {
      const detail = (event as CustomEvent<{ requestId: string; projectDirectory: string }>).detail;
      resolve(detail);
      window.dispatchEvent(new CustomEvent(PROJECT_WORKTREE_SELECT_RESULT_EVENT, { detail: { requestId: detail.requestId } }));
    }, { once: true });
  });
  render(<ProjectEnvironmentSection activeDirectory="C:/repo" nativeAvailable onRepositoryRootChanged={onRepositoryRootChanged} />);

  expect(await screen.findByRole('option', { name: /sem alterações/ })).toBeTruthy();
  expect(screen.getByText('2 alterações', { exact: true })).toBeTruthy();
  expect(onRepositoryRootChanged).toHaveBeenCalledWith('C:/repo', 'C:/repo');
  fireEvent.change(screen.getByRole('combobox', { name: 'Selecionar worktree' }), { target: { value: featureWorktree.projectDirectory } });

  await expect(selection).resolves.toMatchObject({ projectDirectory: featureWorktree.projectDirectory });
});

it('mostra projeto principal, worktree ativa e lista mesmo com caixa/separadores diferentes do seletor', async () => {
  invokeMock.mockImplementation(async (command: string) => {
    if (command === 'project_worktrees') return {
      repositoryRoot: 'C:\\Repo', selectedDirectory: 'C:\\Repo', projectRelativePath: '',
      worktrees: [
        { ...mainWorktree, path: 'C:\\Repo', projectDirectory: 'C:\\Repo' },
        { ...featureWorktree, path: 'C:\\Repo-feature', projectDirectory: 'c:/repo-feature' },
      ],
    };
    if (command === 'project_dev_scripts') return { packageDirectory: 'C:\\Repo', packageManager: 'npm', scripts: [{ name: 'dev', packageManager: 'npm', packageDirectory: 'C:\\Repo' }] };
    if (command === 'project_localhost_candidates') return [];
    if (command === 'project_dev_server_status') return stoppedServer;
    throw new Error(`unexpected command ${command}`);
  });
  render(<ProjectEnvironmentSection activeDirectory="c:/repo" nativeAvailable onRepositoryRootChanged={vi.fn()} />);

  expect(await screen.findByText('Projeto principal')).toBeTruthy();
  expect(screen.getAllByText('C:\\Repo').length).toBeGreaterThan(0);
  expect(screen.getByText('Assets e OpenCode usam esta pasta.')).toBeTruthy();
  expect(screen.getByText('Worktree ativa', { exact: true })).toBeTruthy();
  expect(screen.getByText('2 alterações', { exact: true })).toBeTruthy();
  expect(screen.getByRole('combobox', { name: 'Selecionar worktree' })).toBeTruthy();
  expect(screen.getByRole('option', { name: 'main' })).toBeTruthy();
  expect(screen.getByRole('option', { name: 'feature · Repo-feature · sem alterações' })).toBeTruthy();
});

it('apresenta o erro real da descoberta Git e mantém os controles de localhost utilizáveis', async () => {
  invokeMock.mockImplementation(async (command: string) => {
    if (command === 'project_worktrees') throw new Error('Git não conseguiu inspecionar a worktree: fatal: not a git repository');
    if (command === 'project_dev_scripts') return { packageDirectory: 'C:/repo', packageManager: 'npm', scripts: [{ name: 'dev', packageManager: 'npm', packageDirectory: 'C:/repo' }] };
    if (command === 'project_localhost_candidates') return [];
    if (command === 'project_dev_server_status') return stoppedServer;
    throw new Error(`unexpected command ${command}`);
  });
  render(<ProjectEnvironmentSection activeDirectory="C:/repo" nativeAvailable onRepositoryRootChanged={vi.fn()} />);

  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toContain('fatal: not a git repository');
  expect(screen.queryByText('Projeto principal')).toBeNull();
  expect(screen.getByRole('button', { name: 'Conectar' })).toBeTruthy();
  expect(screen.getByRole('combobox', { name: 'Script de desenvolvimento' })).toBeTruthy();
});

it('exibe candidates localhost sem marcar associação e só abre URL loopback após conexão', async () => {
  const candidate = { url: 'http://127.0.0.1:49821/', port: 49821, httpStatus: 200, verifiedForWorktree: false };
  invokeMock.mockImplementation(async (command: string) => {
    if (command === 'project_worktrees') return { repositoryRoot: 'C:/repo', selectedDirectory: 'C:/repo', projectRelativePath: '', worktrees: [mainWorktree] };
    if (command === 'project_dev_scripts') return { packageDirectory: 'C:/repo', packageManager: 'npm', scripts: [{ name: 'dev', packageManager: 'npm', packageDirectory: 'C:/repo' }] };
    if (command === 'project_localhost_candidates') return [candidate];
    if (command === 'project_dev_server_status') return stoppedServer;
    if (command === 'project_localhost_connect') return { state: 'connected', url: candidate.url, worktreePath: null, scriptName: null, verifiedForWorktree: false, httpStatus: 200, error: null };
    if (command === 'project_dev_server_start') return { state: 'starting', url: null, worktreePath: 'C:/repo', scriptName: 'dev', verifiedForWorktree: true, httpStatus: null, error: null };
    if (command === 'project_localhost_open') return undefined;
    throw new Error(`unexpected command ${command}`);
  });
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  render(<ProjectEnvironmentSection activeDirectory="C:/repo" nativeAvailable onRepositoryRootChanged={vi.fn()} />);
  expect(await screen.findByRole('button', { name: /127\.0\.0\.1:49821/ })).toBeTruthy();
  expect(screen.getByText(/Outros frontends locais — origem fora desta worktree ou não identificada/)).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Iniciar servidor' }) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Iniciar servidor' }));
  await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('project_dev_server_start', expect.objectContaining({ directory: 'C:/repo', scriptName: 'dev' })));
  const candidateButton = await screen.findByRole('button', { name: /127\.0\.0\.1:49821/ }) as HTMLButtonElement;
  await waitFor(() => expect(candidateButton.disabled).toBe(false));
  fireEvent.click(candidateButton);
  expect(await screen.findByText(/Conectado · origem não verificada/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Abrir local' }));
  await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('project_localhost_open', { url: candidate.url }));
});

it('recusa conexões não verificadas quando o painel está isolado para uma worktree', async () => {
  const unrelatedCandidate = { url: 'http://127.0.0.1:49822/', port: 49822, httpStatus: 200, verifiedForWorktree: false };
  invokeMock.mockImplementation(async (command: string) => {
    if (command === 'project_worktrees') return { repositoryRoot: 'C:/repo', selectedDirectory: 'C:/repo', projectRelativePath: '', worktrees: [mainWorktree] };
    if (command === 'project_dev_scripts') return { packageDirectory: 'C:/repo', packageManager: 'npm', scripts: [{ name: 'dev', packageManager: 'npm', packageDirectory: 'C:/repo' }] };
    if (command === 'project_localhost_candidates') return [unrelatedCandidate];
    if (command === 'project_dev_server_status') return stoppedServer;
    if (command === 'project_localhost_connect') return { state: 'connected', url: unrelatedCandidate.url, worktreePath: null, scriptName: null, verifiedForWorktree: false, httpStatus: 200, error: null };
    throw new Error(`unexpected command ${command}`);
  });
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  render(<ProjectEnvironmentSection activeDirectory="C:/repo" nativeAvailable strictWorktreeServer onRepositoryRootChanged={vi.fn()} />);

  expect(await screen.findByRole('button', { name: 'Conectar' })).toBeTruthy();
  expect(screen.queryByText(/Outros frontends locais/)).toBeNull();
  fireEvent.change(screen.getByRole('textbox', { name: 'URL localhost' }), { target: { value: unrelatedCandidate.url } });
  fireEvent.click(screen.getByRole('button', { name: 'Conectar' }));

  expect((await screen.findByRole('alert')).textContent).toContain('Conexão recusada');
  expect(confirm).not.toHaveBeenCalled();
  expect(projectLocalhostSelectionFor('C:/repo')).toBeNull();
});

it('ignora cliques duplicados durante a inicialização e mantém saída do processo para diagnóstico', async () => {
  let resolveStart: ((value: unknown) => void) | undefined;
  const startingServer = { state: 'starting', url: null, worktreePath: 'C:/repo', scriptName: 'dev', verifiedForWorktree: true, httpStatus: null, error: null, logs: null };
  invokeMock.mockImplementation(async (command: string) => {
    if (command === 'project_worktrees') return { repositoryRoot: 'C:/repo', selectedDirectory: 'C:/repo', projectRelativePath: '', worktrees: [mainWorktree] };
    if (command === 'project_dev_scripts') return { packageDirectory: 'C:/repo', packageManager: 'npm', scripts: [{ name: 'dev', packageManager: 'npm', packageDirectory: 'C:/repo' }] };
    if (command === 'project_localhost_candidates') return [];
    if (command === 'project_dev_server_status') return stoppedServer;
    if (command === 'project_dev_server_start') return await new Promise((resolve) => { resolveStart = resolve; });
    throw new Error(`unexpected command ${command}`);
  });
  render(<ProjectEnvironmentSection activeDirectory="C:/repo" nativeAvailable onRepositoryRootChanged={vi.fn()} />);
  const start = await screen.findByRole('button', { name: 'Iniciar servidor' });
  fireEvent.click(start);
  fireEvent.click(start);
  await waitFor(() => expect(invokeMock.mock.calls.filter(([command]) => command === 'project_dev_server_start')).toHaveLength(1));
  resolveStart?.(startingServer);
  expect(await screen.findByText(/Iniciando · aguardando localhost/)).toBeTruthy();

  const failed = { ...startingServer, state: 'failed', error: 'O script terminou com código 1.', logs: '[stderr] fixture failure' };
  invokeMock.mockImplementation(async (command: string) => {
    if (command === 'project_worktrees') return { repositoryRoot: 'C:/repo', selectedDirectory: 'C:/repo', projectRelativePath: '', worktrees: [mainWorktree] };
    if (command === 'project_dev_scripts') return { packageDirectory: 'C:/repo', packageManager: 'npm', scripts: [{ name: 'dev', packageManager: 'npm', packageDirectory: 'C:/repo' }] };
    if (command === 'project_localhost_candidates') return [];
    if (command === 'project_dev_server_status') return failed;
    throw new Error(`unexpected command ${command}`);
  });
  fireEvent.click(screen.getByRole('button', { name: 'Atualizar Servidor / Worktree' }));
  expect(await screen.findByText('[stderr] fixture failure')).toBeTruthy();
  expect(screen.getByText('O script terminou com código 1.')).toBeTruthy();
});

it('conecta automaticamente ao frontend cuja linha de comando identifica a worktree ativa', async () => {
  const candidate = { url: 'http://127.0.0.1:5173/', port: 5173, httpStatus: 200, verifiedForWorktree: true };
  const detected = { state: 'connected', url: candidate.url, worktreePath: 'C:/repo', scriptName: null, verifiedForWorktree: true, httpStatus: 200, error: null };
  invokeMock.mockImplementation(async (command: string) => {
    if (command === 'project_worktrees') return { repositoryRoot: 'C:/repo', selectedDirectory: 'C:/repo', projectRelativePath: '', worktrees: [mainWorktree] };
    if (command === 'project_dev_scripts') return { packageDirectory: 'C:/repo', packageManager: 'npm', scripts: [{ name: 'dev', packageManager: 'npm', packageDirectory: 'C:/repo' }] };
    if (command === 'project_localhost_candidates') return [candidate];
    if (command === 'project_dev_server_status') return detected;
    throw new Error(`unexpected command ${command}`);
  });
  const confirm = vi.spyOn(window, 'confirm');
  render(<ProjectEnvironmentSection activeDirectory="C:/repo" nativeAvailable onRepositoryRootChanged={vi.fn()} />);

  expect(await screen.findByDisplayValue(candidate.url)).toBeTruthy();
  expect(await screen.findByText(/Frontend detectado na worktree · Conectado · worktree verificada/)).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Iniciar servidor' }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByRole('button', { name: /127\.0\.0\.1:5173/ })).toBeNull();
  expect(confirm).not.toHaveBeenCalled();
  expect(invokeMock).not.toHaveBeenCalledWith('project_localhost_connect', expect.anything());
  expect(invokeMock).not.toHaveBeenCalledWith('project_dev_server_start', expect.anything());
});

it('mantém o processo dev da worktree ativo quando somente a rota raiz responde 404', async () => {
  const managedRoot404 = { state: 'running', url: 'http://127.0.0.1:3000/', worktreePath: 'C:/repo', scriptName: 'dev', verifiedForWorktree: true, httpStatus: 404, error: null };
  invokeMock.mockImplementation(async (command: string) => {
    if (command === 'project_worktrees') return { repositoryRoot: 'C:/repo', selectedDirectory: 'C:/repo', projectRelativePath: '', worktrees: [mainWorktree] };
    if (command === 'project_dev_scripts') return { packageDirectory: 'C:/repo', packageManager: 'npm', scripts: [{ name: 'dev', packageManager: 'npm', packageDirectory: 'C:/repo' }] };
    if (command === 'project_localhost_candidates') return [];
    if (command === 'project_dev_server_status') return managedRoot404;
    throw new Error(`unexpected command ${command}`);
  });
  render(<ProjectEnvironmentSection activeDirectory="C:/repo" nativeAvailable onRepositoryRootChanged={vi.fn()} />);

  expect(await screen.findByDisplayValue(managedRoot404.url)).toBeTruthy();
  expect(await screen.findByText(/Servidor gerenciado · Em execução · worktree verificada · :3000/)).toBeTruthy();
  expect(screen.getByText('HTTP 404')).toBeTruthy();
  expect(screen.queryByText(/não foi conectado como frontend válido/)).toBeNull();
});

it('mantém a URL localhost conectada manualmente diante das atualizações do servidor gerenciado', async () => {
  const managed = { state: 'failed', url: 'http://127.0.0.1:8788/', worktreePath: 'C:/repo', scriptName: 'dev', verifiedForWorktree: true, httpStatus: 404, error: 'O localhost respondeu HTTP 404; não foi conectado como frontend válido.' };
  const manual = { state: 'connected', url: 'http://localhost:3000/', worktreePath: null, scriptName: null, verifiedForWorktree: false, httpStatus: 200, error: null };
  invokeMock.mockImplementation(async (command: string) => {
    if (command === 'project_worktrees') return { repositoryRoot: 'C:/repo', selectedDirectory: 'C:/repo', projectRelativePath: '', worktrees: [mainWorktree] };
    if (command === 'project_dev_scripts') return { packageDirectory: 'C:/repo', packageManager: 'npm', scripts: [{ name: 'dev', packageManager: 'npm', packageDirectory: 'C:/repo' }] };
    if (command === 'project_localhost_candidates') return [];
    if (command === 'project_dev_server_status') return managed;
    if (command === 'project_localhost_connect') return manual;
    throw new Error(`unexpected command ${command}`);
  });
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  render(<ProjectEnvironmentSection activeDirectory="C:/repo" nativeAvailable onRepositoryRootChanged={vi.fn()} />);

  const urlField = await screen.findByRole('textbox', { name: 'URL localhost' }) as HTMLInputElement;
  fireEvent.change(urlField, { target: { value: manual.url } });
  fireEvent.click(screen.getByRole('button', { name: 'Conectar' }));
  await waitFor(() => expect(urlField.value).toBe(manual.url));
  expect(projectLocalhostSelectionFor('C:/repo')?.url).toBe(manual.url);

  fireEvent.click(screen.getByRole('button', { name: 'Atualizar Servidor / Worktree' }));
  await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('project_dev_server_status', {
    directory: 'C:/repo', excludeUrl: window.location.origin,
  }));
  await waitFor(() => expect(urlField.value).toBe(manual.url));
  expect(screen.getByText(/Conectado · origem não verificada/)).toBeTruthy();
  expect(screen.getByText(/Selecionado manualmente · Conectado.*:3000/)).toBeTruthy();
  const managedDiagnostics = screen.getByText(/Diagnóstico técnico · servidor gerenciado · :8788 · Falha ao iniciar/).closest('details');
  expect(managedDiagnostics).toBeTruthy();
  expect(managedDiagnostics?.open).toBe(false);
  expect(managedDiagnostics?.textContent).toContain('Servidor gerenciado · Falha ao iniciar · :8788 · HTTP 404');
});

it('usa a URL digitada no campo do localhost no próximo Mudar visual sem tratá-la como já conectada', async () => {
  const managed = { state: 'running', url: 'http://127.0.0.1:8788/', worktreePath: 'C:/repo', scriptName: 'dev', verifiedForWorktree: true, httpStatus: 200, error: null };
  invokeMock.mockImplementation(async (command: string) => {
    if (command === 'project_worktrees') return { repositoryRoot: 'C:/repo', selectedDirectory: 'C:/repo', projectRelativePath: '', worktrees: [mainWorktree] };
    if (command === 'project_dev_scripts') return { packageDirectory: 'C:/repo', packageManager: 'npm', scripts: [{ name: 'dev', packageManager: 'npm', packageDirectory: 'C:/repo' }] };
    if (command === 'project_localhost_candidates') return [];
    if (command === 'project_dev_server_status') return managed;
    throw new Error(`unexpected command ${command}`);
  });
  render(<ProjectEnvironmentSection activeDirectory="C:/repo" nativeAvailable onRepositoryRootChanged={vi.fn()} />);
  const input = await screen.findByRole('textbox', { name: 'URL localhost' });
  fireEvent.change(input, { target: { value: 'http://localhost:3000/' } });

  expect(projectLocalhostDraftFor('C:/repo')).toBe('http://localhost:3000/');
  expect(screen.getByText(/Mudar visual validará e usará esta origem no próximo envio/)).toBeTruthy();
  expect(invokeMock).not.toHaveBeenCalledWith('project_localhost_connect', expect.anything());
  expect(screen.getByText(/Servidor gerenciado · Em execução.*:8788/)).toBeTruthy();
});

it('não seleciona a URL do servidor gerenciado que retornou HTTP 404', async () => {
  const missingFrontend = { state: 'failed', url: 'http://127.0.0.1:8788/', worktreePath: 'C:/repo', scriptName: 'dev', verifiedForWorktree: true, httpStatus: 404, error: 'O localhost respondeu HTTP 404; não foi conectado como frontend válido.' };
  invokeMock.mockImplementation(async (command: string) => {
    if (command === 'project_worktrees') return { repositoryRoot: 'C:/repo', selectedDirectory: 'C:/repo', projectRelativePath: '', worktrees: [mainWorktree] };
    if (command === 'project_dev_scripts') return { packageDirectory: 'C:/repo', packageManager: 'npm', scripts: [] };
    if (command === 'project_localhost_candidates') return [];
    if (command === 'project_dev_server_status') return missingFrontend;
    throw new Error(`unexpected command ${command}`);
  });
  render(<ProjectEnvironmentSection activeDirectory="C:/repo" nativeAvailable onRepositoryRootChanged={vi.fn()} />);

  const urlField = await screen.findByRole('textbox', { name: 'URL localhost' }) as HTMLInputElement;
  await waitFor(() => expect(urlField.value).toBe(''));
  expect(screen.getByText(/Falha ao iniciar/)).toBeTruthy();
});

it('restaura e revalida a conexão manual localhost depois de recriar o renderer', async () => {
  const storedUrl = 'http://localhost:3000/';
  const managedFailure = { state: 'failed', url: 'http://127.0.0.1:8788/', worktreePath: 'C:/repo', scriptName: 'dev', verifiedForWorktree: true, httpStatus: 404, error: 'HTTP 404' };
  const manual = { state: 'connected', url: storedUrl, worktreePath: null, scriptName: null, verifiedForWorktree: false, httpStatus: 200, error: null };
  localStorage.setItem('normandy:localhost-selection:c:\\repo', storedUrl);
  invokeMock.mockImplementation(async (command: string, args: { url?: string } = {}) => {
    if (command === 'project_worktrees') return { repositoryRoot: 'C:/repo', selectedDirectory: 'C:/repo', projectRelativePath: '', worktrees: [mainWorktree] };
    if (command === 'project_dev_scripts') return { packageDirectory: 'C:/repo', packageManager: 'npm', scripts: [] };
    if (command === 'project_localhost_candidates') return [];
    if (command === 'project_dev_server_status') return managedFailure;
    if (command === 'project_localhost_connect') {
      expect(args.url).toBe(storedUrl);
      return manual;
    }
    throw new Error(`unexpected command ${command}`);
  });

  render(<ProjectEnvironmentSection activeDirectory="C:/repo" nativeAvailable onRepositoryRootChanged={vi.fn()} />);

  expect(await screen.findByDisplayValue(storedUrl)).toBeTruthy();
  expect(await screen.findByText(/Selecionado manualmente · Conectado.*:3000/)).toBeTruthy();
  expect(invokeMock).toHaveBeenCalledWith('project_localhost_connect', { directory: 'C:/repo', url: storedUrl });
  expect(projectLocalhostSelectionFor('C:/repo')?.url).toBe(storedUrl);
});

it('preserva a seleção salva sem marcá-la como conectada e mostra o frontend verificado separadamente', async () => {
  const staleUrl = 'http://127.0.0.1:4096/';
  const frontendUrl = 'http://127.0.0.1:5173/';
  const activeFrontend = {
    state: 'connected', url: frontendUrl, worktreePath: 'C:/repo', scriptName: null,
    verifiedForWorktree: true, httpStatus: 200, error: null,
  };
  localStorage.setItem('normandy:localhost-selection:c:\\repo', staleUrl);
  invokeMock.mockImplementation(async (command: string) => {
    if (command === 'project_worktrees') return { repositoryRoot: 'C:/repo', selectedDirectory: 'C:/repo', projectRelativePath: '', worktrees: [mainWorktree] };
    if (command === 'project_dev_scripts') return { packageDirectory: 'C:/repo', packageManager: 'npm', scripts: [] };
    if (command === 'project_localhost_candidates') return [{
      url: frontendUrl, port: 5173, httpStatus: 200, verifiedForWorktree: true,
    }];
    if (command === 'project_dev_server_status') return activeFrontend;
    if (command === 'project_localhost_connect') throw 'A porta respondeu como API/backend';
    throw new Error(`unexpected command ${command}`);
  });

  render(<ProjectEnvironmentSection activeDirectory="C:/repo" nativeAvailable onRepositoryRootChanged={vi.fn()} />);

  expect(await screen.findByDisplayValue(staleUrl)).toBeTruthy();
  expect(await screen.findByText(/A seleção salva foi preservada, mas não será tratada como conectada.*A porta respondeu como API\/backend/)).toBeTruthy();
  expect(screen.getByText('Selecionado manualmente · Iniciando · origem não verificada · :4096')).toBeTruthy();
  expect(screen.getByText(/Diagnóstico técnico · servidor gerenciado · :5173 · Conectado · worktree verificada/)).toBeTruthy();
  expect(projectLocalhostSelectionFor('C:/repo')?.url).toBe(staleUrl);
  expect(projectLocalhostSelectionFor('C:/repo')?.verifiedForWorktree).toBe(false);
  expect(projectLocalhostDraftFor('C:/repo')).toBeNull();
  expect(localStorage.getItem('normandy:localhost-selection:c:\\repo')).toBe(staleUrl);
  expect(invokeMock).toHaveBeenCalledWith('project_localhost_connect', { directory: 'C:/repo', url: staleUrl });
});

it('bloqueia a finalização enquanto há tarefa ou prévia ativa', async () => {
  invokeMock.mockImplementation(async (command: string) => {
    if (command === 'project_worktrees') return { repositoryRoot: 'C:/repo', selectedDirectory: 'C:/repo', projectRelativePath: '', worktrees: [mainWorktree] };
    if (command === 'project_dev_scripts') return { packageDirectory: 'C:/repo', packageManager: 'npm', scripts: [] };
    if (command === 'project_localhost_candidates') return [];
    if (command === 'project_dev_server_status') return stoppedServer;
    throw new Error(`unexpected command ${command}`);
  });
  render(<ProjectEnvironmentSection activeDirectory="C:/repo" nativeAvailable finishStageBlocked onRepositoryRootChanged={vi.fn()} />);

  const button = await screen.findByRole('button', { name: 'Finalizar etapa' });
  expect((button as HTMLButtonElement).disabled).toBe(true);
  const finishTooltip = screen.getByRole('note', { name: 'Finalização bloqueada enquanto uma tarefa ou prévia está ativa.' });
  expect(finishTooltip.getAttribute('title')).toBe('Finalização bloqueada enquanto uma tarefa ou prévia está ativa.');
  expect(finishTooltip.tabIndex).toBe(0);
  expect(screen.queryByText('Finalização bloqueada durante tarefa ou prévia ativa.')).toBeNull();

  window.dispatchEvent(new CustomEvent(PROJECT_WORKTREE_SWITCH_LOCK_EVENT, { detail: true }));
  await waitFor(() => expect((screen.getByRole('combobox', { name: 'Selecionar worktree' }) as HTMLSelectElement).disabled).toBe(true));
  const worktreeTooltip = screen.getByRole('note', { name: 'Troca bloqueada enquanto uma tarefa ou prévia está ativa.' });
  expect(worktreeTooltip.getAttribute('title')).toBe('Troca bloqueada enquanto uma tarefa ou prévia está ativa.');
  expect(worktreeTooltip.tabIndex).toBe(0);
  expect(screen.queryByText('Troca bloqueada: operação ativa nesta worktree.')).toBeNull();
  expect(invokeMock).not.toHaveBeenCalledWith('project_finish_stage_plan', expect.anything());
});

it('apresenta confirmação revisável e mostra falha simulada sem avançar etapas', async () => {
  const feature = { ...featureWorktree, current: true, dirty: true, changedFiles: 2 };
  invokeMock.mockImplementation(async (command: string) => {
    if (command === 'project_worktrees') return { repositoryRoot: 'C:/repo', selectedDirectory: feature.projectDirectory, projectRelativePath: '', worktrees: [{ ...mainWorktree, current: false }, feature] };
    if (command === 'project_dev_scripts') return { packageDirectory: feature.path, packageManager: 'npm', scripts: [] };
    if (command === 'project_localhost_candidates') return [];
    if (command === 'project_dev_server_status') return stoppedServer;
    if (command === 'project_finish_stage_plan') return {
      planId: 'finish-1', branch: 'feature', repository: 'owner/repo',
      pullRequest: { number: 12, url: 'https://github.com/owner/repo/pull/12', headBranch: 'feature', baseBranch: 'main', headSha: 'b'.repeat(40) },
      proposedMessage: 'feat: concluir etapa',
      files: [
        { path: 'src/app.ts', status: 'alterado', includedByDefault: true, reason: null },
        { path: '.env.local', status: 'novo', includedByDefault: false, reason: 'caminho sensível; exige revisão manual' },
      ], blockers: [], authenticationAvailable: true,
    };
    if (command === 'project_finish_stage_run') throw new Error('Push falhou; commit local criado. PR, checks e merge não foram executados.');
    throw new Error(`unexpected command ${command}`);
  });
  render(<ProjectEnvironmentSection activeDirectory={feature.projectDirectory} nativeAvailable onRepositoryRootChanged={vi.fn()} />);

  fireEvent.click(await screen.findByRole('button', { name: 'Finalizar etapa' }));
  expect(await screen.findByRole('dialog', { name: 'Finalizar etapa' })).toBeTruthy();
  expect(screen.getByText('PR #12 → main')).toBeTruthy();
  expect(screen.getByDisplayValue('feat: concluir etapa')).toBeTruthy();
  expect((screen.getByRole('checkbox', { name: /\.env\.local/ }) as HTMLInputElement).disabled).toBe(true);
  expect(screen.getByRole('checkbox', { name: /src\/app\.ts/ })).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Confirmar commit, push e merge' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('checkbox', { name: /Revisei os workflows/ }));
  expect((screen.getByRole('button', { name: 'Confirmar commit, push e merge' }) as HTMLButtonElement).disabled).toBe(false);

  fireEvent.click(screen.getByRole('button', { name: 'Confirmar commit, push e merge' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Push falhou; commit local criado.');
  expect(invokeMock).toHaveBeenCalledWith('project_finish_stage_run', { planId: 'finish-1', message: 'feat: concluir etapa', selectedFiles: ['src/app.ts'], acknowledgeRemoteWorkflows: true });
  expect(invokeMock).not.toHaveBeenCalledWith('project_finish_stage_run', expect.objectContaining({ selectedFiles: expect.arrayContaining(['.env.local']) }));
});
