// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import type { ChatAttachment, ChatMessage } from '../types';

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

import { attachScreenshotToAssistantResponse, automaticScreenshotRequestKey, captureAutomaticVisualScreenshot } from './automatic-visual-screenshot';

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

it('não inicia ou reinicia processos automaticamente quando nenhum frontend está confirmado', async () => {
  rememberedSelection.mockReturnValue(null);
  await expect(captureAutomaticVisualScreenshot('C:/repo', 'Capturar o estado visual', 'request-3'))
    .rejects.toThrow('Inicie o servidor manualmente');
  expect(environment.devScripts).not.toHaveBeenCalled();
  expect(environment.startDevServer).not.toHaveBeenCalled();
  expect(environment.captureManualScreenshot).not.toHaveBeenCalled();
});

it('não tenta selecionar ou iniciar scripts ambíguos sem frontend ativo', async () => {
  rememberedSelection.mockReturnValue(null);
  environment.devScripts.mockResolvedValue({ scripts: [
    { name: 'serve', packageManager: 'npm', packageDirectory: 'C:/repo' },
    { name: 'start', packageManager: 'npm', packageDirectory: 'C:/repo' },
  ] });

  await expect(captureAutomaticVisualScreenshot('C:/repo', 'Capturar', 'request-4'))
    .rejects.toThrow('Inicie o servidor manualmente');
  expect(environment.devScripts).not.toHaveBeenCalled();
  expect(environment.startDevServer).not.toHaveBeenCalled();
  expect(environment.captureManualScreenshot).not.toHaveBeenCalled();
});

it('não inicia serviço se a descoberta de listeners falhar e não puder excluir um duplicado', async () => {
  rememberedSelection.mockReturnValue(null);
  environment.localhostCandidates.mockRejectedValue(new Error('netstat indisponível'));

  await expect(captureAutomaticVisualScreenshot('C:/repo', 'Capturar', 'request-5'))
    .rejects.toThrow('nenhum processo será iniciado ou reiniciado automaticamente');
  expect(environment.startDevServer).not.toHaveBeenCalled();
});

it('anexa a captura ao AssistantMessageId correlacionado por sessão e RequestId, sem duplicar', () => {
  const requestId = 'request-capture-1';
  const sessionId = 'session-project-a';
  const attachment: ChatAttachment = {
    id: 'automatic-screenshot:project-a:session-project-a:request-capture-1',
    filename: 'capture.png', mime: 'image/png', size: 10, dataUrl: 'data:image/png;base64,AAAA', role: null,
  };
  const messages: ChatMessage[] = [
    { id: requestId, sessionId, role: 'user', requestId, text: 'Atualize a tela', time: '10:00' },
    { id: 'assistant-intermediate', sessionId, role: 'assistant', requestId, text: 'Progresso', time: '10:01' },
    { id: 'assistant-other-session', sessionId: 'session-project-b', role: 'assistant', requestId, text: 'Outra conversa', time: '10:02' },
  ];
  const correlatedResponse: ChatMessage = {
    id: 'assistant-final', sessionId, role: 'assistant', requestId, text: 'Pronto', time: '10:03',
  };

  const once = attachScreenshotToAssistantResponse(messages, sessionId, requestId, attachment, correlatedResponse);
  const twice = attachScreenshotToAssistantResponse(once, sessionId, requestId, attachment, correlatedResponse);

  expect(once.find((message) => message.id === 'assistant-final')?.attachments).toEqual([attachment]);
  expect(once.find((message) => message.id === 'assistant-intermediate')?.attachments).toBeUndefined();
  expect(once.find((message) => message.id === 'assistant-other-session')?.attachments).toBeUndefined();
  expect(twice.find((message) => message.id === 'assistant-final')?.attachments).toEqual([attachment]);
  expect(twice.filter((message) => message.id === 'assistant-final')).toHaveLength(1);
  expect(automaticScreenshotRequestKey('project-a', sessionId, requestId))
    .not.toBe(automaticScreenshotRequestKey('project-a', 'session-project-b', requestId));
});

it('recusa uma resposta correlacionada de outra sessão em vez de anexar à mensagem local', () => {
  const requestId = 'request-capture-2';
  const attachment: ChatAttachment = {
    id: 'automatic-screenshot:project-a:session-project-a:request-capture-2',
    filename: 'capture.png', mime: 'image/png', size: 10, dataUrl: 'data:image/png;base64,AAAA', role: null,
  };
  const message: ChatMessage = {
    id: 'assistant-local', sessionId: 'session-project-a', role: 'assistant', requestId, text: 'Local', time: '10:00',
  };
  const foreignResponse: ChatMessage = {
    id: 'assistant-foreign', sessionId: 'session-project-b', role: 'assistant', requestId, text: 'Foreign', time: '10:00',
  };

  const result = attachScreenshotToAssistantResponse([message], 'session-project-a', requestId, attachment, foreignResponse);

  expect(result[0]).toEqual(message);
});
