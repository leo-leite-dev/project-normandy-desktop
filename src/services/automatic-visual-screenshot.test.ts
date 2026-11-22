// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';

const { environment, rememberedSelection } = vi.hoisted(() => ({
  environment: {
    worktrees: vi.fn(),
    devServerStatus: vi.fn(),
    devScripts: vi.fn(),
    startDevServer: vi.fn(),
    localhostCandidates: vi.fn(),
    connectLocalhost: vi.fn(),
    captureManualScreenshot: vi.fn(),
  },
  rememberedSelection: vi.fn(),
}));

vi.mock('./project-environment', () => ({
  projectEnvironment: environment,
  projectLocalhostSelectionFor: rememberedSelection,
  rememberProjectLocalhostSelection: vi.fn(),
}));
vi.mock('./visual-preview', () => ({
  visualLoopbackOriginFromPrompt: () => ({ kind: 'none', origin: null }),
  visualPageTargetIsClear: () => false,
  visualScreenshotRoute: () => '/',
}));

import { captureAutomaticVisualScreenshot } from './automatic-visual-screenshot';

const worktree = {
  path: 'C:/repo/worktree', current: true, locked: false, prunable: false, projectDirectoryAvailable: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  environment.worktrees.mockResolvedValue({ worktrees: [worktree] });
  environment.devServerStatus.mockResolvedValue({
    state: 'stopped', url: null, worktreePath: worktree.path, scriptName: null,
    verifiedForWorktree: false, httpStatus: null,
  });
  environment.devScripts.mockResolvedValue({ scripts: [{ name: 'dev', packageManager: 'npm', packageDirectory: 'C:/repo' }] });
  environment.startDevServer.mockResolvedValue({ state: 'starting', url: null, verifiedForWorktree: true });
  environment.localhostCandidates.mockResolvedValue([]);
  environment.connectLocalhost.mockResolvedValue({
    state: 'connected', url: 'http://127.0.0.1:5173', httpStatus: 200,
  });
  environment.captureManualScreenshot.mockResolvedValue('captura.png');
  rememberedSelection.mockReturnValue({ url: 'http://127.0.0.1:5173' });
});

it('revalida a seleção lembrada e a usa mesmo quando a descoberta de servidores está indisponível', async () => {
  const dispatch = vi.spyOn(window, 'dispatchEvent');
  const result = await captureAutomaticVisualScreenshot('C:/repo', 'Ajuste visual', 'request-1');

  expect(environment.connectLocalhost).toHaveBeenCalledWith(worktree.path, 'http://127.0.0.1:5173');
  expect(environment.captureManualScreenshot).toHaveBeenCalledWith(
    worktree.path, 'http://127.0.0.1:5173', '/', true, false, 1_200,
  );
  expect(result).toEqual({
    filename: 'captura.png', projectRelativePath: 'pagina-atual/captura.png', worktreeDirectory: worktree.path,
    url: 'http://127.0.0.1:5173', route: '/',
  });
  expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
    type: 'normandy:project-screenshots-updated', detail: worktree.path,
  }));
  dispatch.mockRestore();
});

it('bloqueia quando mais de um servidor confirmado impede detectar o ambiente sem seleção salva', async () => {
  rememberedSelection.mockReturnValue(null);
  environment.devServerStatus.mockResolvedValue({
    state: 'running', url: 'http://127.0.0.1:5173', verifiedForWorktree: true, httpStatus: 200,
  });
  environment.localhostCandidates.mockResolvedValue([{
    state: 'connected', url: 'http://127.0.0.1:4173', verifiedForWorktree: true, httpStatus: 200,
  }]);

  await expect(captureAutomaticVisualScreenshot('C:/repo', 'Ajuste visual', 'request-2'))
    .rejects.toThrow('Há vários servidores localhost confirmados');
  expect(environment.captureManualScreenshot).not.toHaveBeenCalled();
  expect(environment.startDevServer).not.toHaveBeenCalled();
});

it('inicia somente o comando dev configurado quando falta frontend e aguarda confirmação da worktree', async () => {
  rememberedSelection.mockReturnValue(null);
  environment.devServerStatus.mockResolvedValueOnce({
    state: 'stopped', url: null, worktreePath: worktree.path, scriptName: null,
    verifiedForWorktree: false, httpStatus: null,
  }).mockResolvedValue({
    state: 'running', url: 'http://127.0.0.1:8787/', worktreePath: worktree.path,
    scriptName: 'dev', verifiedForWorktree: true, httpStatus: 200,
  });

  const result = await captureAutomaticVisualScreenshot('C:/repo', 'Capturar o estado visual', 'request-3');

  expect(environment.devScripts).toHaveBeenCalledWith(worktree.path);
  expect(environment.startDevServer).toHaveBeenCalledOnce();
  expect(environment.startDevServer).toHaveBeenCalledWith(worktree.path, 'dev');
  expect(environment.captureManualScreenshot).toHaveBeenCalledWith(
    worktree.path, 'http://127.0.0.1:8787', '/', true, false, 1_200,
  );
  expect(result.url).toBe('http://127.0.0.1:8787');
});

it('não escolhe arbitrariamente entre comandos configurados sem frontend ativo', async () => {
  rememberedSelection.mockReturnValue(null);
  environment.devScripts.mockResolvedValue({ scripts: [
    { name: 'serve', packageManager: 'npm', packageDirectory: 'C:/repo' },
    { name: 'start', packageManager: 'npm', packageDirectory: 'C:/repo' },
  ] });

  await expect(captureAutomaticVisualScreenshot('C:/repo', 'Capturar', 'request-4'))
    .rejects.toThrow('há vários comandos possíveis');
  expect(environment.startDevServer).not.toHaveBeenCalled();
  expect(environment.captureManualScreenshot).not.toHaveBeenCalled();
});

it('não inicia serviço se a descoberta de listeners falhar e não puder excluir um duplicado', async () => {
  rememberedSelection.mockReturnValue(null);
  environment.localhostCandidates.mockRejectedValue(new Error('netstat indisponível'));

  await expect(captureAutomaticVisualScreenshot('C:/repo', 'Capturar', 'request-5'))
    .rejects.toThrow('bloqueada para evitar iniciar um servidor duplicado');
  expect(environment.startDevServer).not.toHaveBeenCalled();
});
