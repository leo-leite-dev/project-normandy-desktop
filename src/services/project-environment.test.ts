// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

import { clearProjectLocalhostDraft, clearProjectLocalhostSelection, clearProjectRuntimePreference, PROJECT_WORKTREE_SWITCH_LOCK_EVENT, PROJECT_WORKTREE_SELECT_EVENT, PROJECT_WORKTREE_SELECT_RESULT_EVENT, confirmWorktreeSwitch, parseFinishStagePlan, parseFinishStageProgress, parseProjectDevScripts, parseProjectPreviewsUiListing, parseProjectWorktreeSnapshot, projectEnvironment, projectLocalhostDraftFor, projectLocalhostSelectionFor, projectLocalhostUrlFor, projectRuntimePreferenceFor, projectWorktreeSwitchIsLocked, publishProjectWorktreeSwitchLock, publishProjectWorktreeSwitchOperationLock, rememberProjectLocalhostDraft, rememberProjectLocalhostSelection, rememberProjectRuntimePreference, requestProjectWorktreeSelection, subscribeProjectRuntimePreference } from './project-environment';

afterEach(() => { invokeMock.mockReset(); publishProjectWorktreeSwitchOperationLock('test:asset-delete', false); publishProjectWorktreeSwitchLock(false); clearProjectLocalhostSelection('C:/repo'); clearProjectLocalhostDraft('C:/repo'); clearProjectRuntimePreference('project-qa', 'worktree-qa'); });

it('persists Web/EXE preference per project and worktree and notifies cards in this renderer', () => {
  const changes: unknown[] = [];
  const unsubscribe = subscribeProjectRuntimePreference((projectId, worktreeId, preference) => changes.push([projectId, worktreeId, preference]));
  const preference = { mode: 'exe' as const, executablePath: 'C:\\repo\\release\\app.exe' };
  rememberProjectRuntimePreference('project-qa', 'worktree-qa', preference);
  expect(projectRuntimePreferenceFor('project-qa', 'worktree-qa')).toEqual(preference);
  expect(localStorage.getItem('normandy:runtime-preference:project-qa:worktree-qa')).toBe(JSON.stringify(preference));
  expect(projectRuntimePreferenceFor('project-qa', 'worktree-other')).toBeNull();
  expect(changes).toEqual([['project-qa', 'worktree-qa', preference]]);
  unsubscribe();
  localStorage.setItem('normandy:runtime-preference:project-qa:worktree-qa', '{malformed');
  clearProjectRuntimePreference('project-qa', 'worktree-qa');
  localStorage.setItem('normandy:runtime-preference:project-qa:worktree-qa', JSON.stringify({ mode: 'exe', executablePath: 'C:\\repo\\bad\u0000path.exe' }));
  expect(projectRuntimePreferenceFor('project-qa', 'worktree-qa')).toBeNull();
});

it('detects only validated executable paths returned by the native worktree scanner', async () => {
  invokeMock.mockResolvedValue(['C:\\repo\\bin\\App.exe', '../outside.exe']);
  await expect(projectEnvironment.executableCandidates('C:/repo')).rejects.toThrow(/caminho de executável/);
  invokeMock.mockResolvedValue(['C:\\repo\\bin\\App.exe', 'C:\\repo\\bin\\App.exe']);
  await expect(projectEnvironment.executableCandidates('C:/repo')).resolves.toEqual(['C:\\repo\\bin\\App.exe']);
  expect(invokeMock).toHaveBeenLastCalledWith('project_executable_candidates', { worktreeDirectory: 'C:/repo' });
});

it('mantém o bloqueio de troca de worktree enquanto a exclusão de Assets aguarda confirmação', () => {
  const observed: boolean[] = [];
  const listener = (event: Event) => observed.push((event as CustomEvent<boolean>).detail);
  window.addEventListener(PROJECT_WORKTREE_SWITCH_LOCK_EVENT, listener);
  publishProjectWorktreeSwitchOperationLock('test:asset-delete', true);
  expect(projectWorktreeSwitchIsLocked()).toBe(true);
  publishProjectWorktreeSwitchLock(true);
  publishProjectWorktreeSwitchOperationLock('test:asset-delete', false);
  expect(projectWorktreeSwitchIsLocked()).toBe(true);
  publishProjectWorktreeSwitchLock(false);
  expect(projectWorktreeSwitchIsLocked()).toBe(false);
  window.removeEventListener(PROJECT_WORKTREE_SWITCH_LOCK_EVENT, listener);
  expect(observed).toEqual([true, true, true, false]);
});

it('persists the selected loopback URL per worktree and restores it for validation after a renderer restart', () => {
  const server = { state: 'connected' as const, url: 'http://localhost:3000/', worktreePath: null, scriptName: null, verifiedForWorktree: false, httpStatus: 200, error: null };
  rememberProjectLocalhostSelection('C:/repo', server);
  expect(localStorage.getItem('normandy:localhost-selection:c:\\repo')).toBe(server.url);

  clearProjectLocalhostSelection('C:/repo');
  localStorage.setItem('normandy:localhost-selection:c:\\repo', server.url);
  expect(projectLocalhostSelectionFor('c:/REPO')).toMatchObject({ state: 'starting', url: server.url, httpStatus: null });
  localStorage.setItem('normandy:localhost-selection:c:\\repo', 'http://example.com/');
  expect(projectLocalhostSelectionFor('C:/repo')).toBeNull();
});

it('prefere a URL localhost digitada ao estado gerenciado até que ela seja validada', () => {
  const selected = { state: 'connected' as const, url: 'http://localhost:3000/', worktreePath: null, scriptName: null, verifiedForWorktree: false, httpStatus: 200, error: null };
  rememberProjectLocalhostSelection('C:/repo', selected);
  expect(projectLocalhostUrlFor('C:/repo')).toBe(selected.url);

  rememberProjectLocalhostDraft('C:/repo', 'http://127.0.0.1:8788/');
  expect(projectLocalhostUrlFor('C:/repo')).toBe('http://127.0.0.1:8788/');
  clearProjectLocalhostDraft('C:/repo');
  expect(projectLocalhostUrlFor('C:/repo')).toBe(selected.url);
});

it('restaura um rascunho localhost seguro depois de recarregar a interface', () => {
  rememberProjectLocalhostDraft('C:/repo', 'http://localhost:3000/');
  expect(localStorage.getItem('normandy:localhost-draft:c:\\repo')).toBe('http://localhost:3000/');
  clearProjectLocalhostDraft('C:/repo');
  localStorage.setItem('normandy:localhost-draft:c:\\repo', 'http://localhost:3000/');
  expect(projectLocalhostDraftFor('c:/REPO')).toBe('http://localhost:3000/');
  localStorage.setItem('normandy:localhost-draft:c:\\repo', 'http://example.com/');
  expect(projectLocalhostDraftFor('C:/repo')).toBeNull();
});

it('preserva o sinal de origem verificada ao consultar candidatos localhost', async () => {
  invokeMock.mockResolvedValue([
    { url: 'http://127.0.0.1:3000/', port: 3000, httpStatus: 200, verifiedForWorktree: true },
    { url: 'http://127.0.0.1:4173/', port: 4173, httpStatus: 200, verifiedForWorktree: false },
  ]);

  await expect(projectEnvironment.localhostCandidates('C:/repo')).resolves.toEqual([
    { url: 'http://127.0.0.1:3000/', port: 3000, httpStatus: 200, verifiedForWorktree: true },
    { url: 'http://127.0.0.1:4173/', port: 4173, httpStatus: 200, verifiedForWorktree: false },
  ]);
  expect(invokeMock).toHaveBeenCalledWith('project_localhost_candidates', { directory: 'C:/repo', excludeUrl: null });
});

it('valida e ordena a lista da galeria previews-ui sem aceitar caminhos externos ou campos malformados', () => {
  const oldImage = { filename: 'old.png', relativePath: 'previews-ui/old.png', mime: 'image/png', size: 32, modifiedAt: 1_700_000_000_000 };
  const newImage = { filename: 'new.webp', relativePath: 'previews-ui/section/new.webp', mime: 'image/webp', size: 64, modifiedAt: 1_800_000_000_000 };
  expect(parseProjectPreviewsUiListing({ directory: 'C:/repo/previews-ui', exists: true, images: [oldImage, newImage], warnings: [] }).images)
    .toEqual([newImage, oldImage]);
  expect(parseProjectPreviewsUiListing({ directory: 'Biblioteca global', exists: true, images: [
    { ...oldImage, relativePath: 'global-screenshots/old.png' },
    { ...newImage, filename: 'manual.png', relativePath: '.normandy/screenshots/manual/manual.png' },
  ], warnings: [] }).images).toHaveLength(2);
  expect(parseProjectPreviewsUiListing({ directory: 'C:/repo/previews-ui', exists: false, images: [], warnings: [] }))
    .toMatchObject({ exists: false, images: [] });
  expect(() => parseProjectPreviewsUiListing({ directory: 'C:/repo/previews-ui', exists: true, images: [{ ...oldImage, relativePath: 'C:/outside/old.png' }], warnings: [] })).toThrow(/screenshot/);
  expect(() => parseProjectPreviewsUiListing({ directory: 'C:/repo/previews-ui', exists: true, images: [{ ...oldImage, filename: '../old.png' }], warnings: [] })).toThrow(/screenshot/);
  expect(() => parseProjectPreviewsUiListing({ directory: 'Biblioteca global', exists: true, images: [
    { ...oldImage, relativePath: 'global-screenshots/../outside.png' },
  ], warnings: [] })).toThrow(/screenshot/);
});

it('encaminha listagem, leitura versionada e abertura da pasta da worktree ativa', async () => {
  invokeMock.mockResolvedValue({ directory: 'C:/repo/previews-ui', exists: true, images: [], warnings: [] });
  await projectEnvironment.previewsUiImages('C:/repo-worktrees/feature');
  expect(invokeMock).toHaveBeenCalledWith('project_previews_ui_list', { worktreeDirectory: 'C:/repo-worktrees/feature' });

  invokeMock.mockResolvedValue({ dataUrl: 'data:image/png;base64,aGVsbG8=' });
  const image = { filename: 'screen.png', relativePath: 'previews-ui/screen.png', mime: 'image/png' as const, size: 5, modifiedAt: 42 };
  await expect(projectEnvironment.readPreviewsUiImage('C:/repo-worktrees/feature', image)).resolves.toBe('data:image/png;base64,aGVsbG8=');
  expect(invokeMock).toHaveBeenCalledWith('project_previews_ui_image_read', {
    worktreeDirectory: 'C:/repo-worktrees/feature', relativePath: image.relativePath, expectedSize: 5, expectedModifiedAt: 42,
  });

  await projectEnvironment.openPreviewsUiFolder('C:/repo-worktrees/feature');
  expect(invokeMock).toHaveBeenCalledWith('project_previews_ui_open_folder', { worktreeDirectory: 'C:/repo-worktrees/feature' });
});

it('valida worktrees reais, branch/status e diretório relativo do subprojeto', () => {
  const snapshot = parseProjectWorktreeSnapshot({
    repositoryRoot: 'C:/repo', selectedDirectory: 'C:/repo/apps/site', projectRelativePath: 'apps/site',
    worktrees: [
      { path: 'C:/repo', projectDirectory: 'C:/repo/apps/site', branch: 'main', head: 'a'.repeat(40), current: true, detached: false, dirty: true, changedFiles: 2, locked: false, prunable: false, projectDirectoryAvailable: true },
      { path: 'C:/repo-feature', projectDirectory: 'C:/repo-feature/apps/site', branch: 'feature', head: 'b'.repeat(40), current: false, detached: false, dirty: false, changedFiles: 0, locked: false, prunable: false, projectDirectoryAvailable: true },
    ],
  });
  expect(snapshot.worktrees[0]).toMatchObject({ branch: 'main', dirty: true, changedFiles: 2, current: true });
  expect(snapshot.worktrees[1]?.projectDirectory).toBe('C:/repo-feature/apps/site');
  expect(() => parseProjectWorktreeSnapshot({ ...snapshot, worktrees: snapshot.worktrees.map((item) => ({ ...item, current: true })) })).toThrow(/única/);
});

it('aceita uma raiz de projeto cadastrada sem Git sem falsificar branch ou HEAD', () => {
  const path = 'C:/projects/klondike';
  const snapshot = parseProjectWorktreeSnapshot({
    repositoryRoot: path,
    selectedDirectory: path,
    projectRelativePath: '',
    worktrees: [{
      path,
      projectDirectory: path,
      projectDirectoryAvailable: true,
      versionControl: 'none',
      branch: null,
      head: '',
      current: true,
      detached: false,
      dirty: false,
      changedFiles: 0,
      locked: false,
      prunable: false,
    }],
  });

  expect(snapshot.selectedDirectory).toBe(path);
  expect(snapshot.worktrees).toEqual([expect.objectContaining({ path, projectDirectory: path, versionControl: 'none', current: true, branch: null, head: '' })]);
  expect(() => parseProjectWorktreeSnapshot({
    ...snapshot,
    worktrees: [{ ...snapshot.worktrees[0]!, versionControl: 'none', head: 'a'.repeat(40) }],
  })).toThrow(/completo|worktree/i);
});

it('aceita a worktree ativa com caixa, separadores ou prefixo verbatim diferentes do diretório selecionado', () => {
  const base = {
    repositoryRoot: '\\\\?\\C:\\Repo',
    worktrees: [
      { path: '\\\\?\\C:\\Repo', projectDirectory: '\\\\?\\C:\\Repo\\apps\\site', branch: 'main', head: 'a'.repeat(40), current: true, detached: false, dirty: false, changedFiles: 0, locked: false, prunable: false, projectDirectoryAvailable: true },
      { path: 'c:/repo-feature', projectDirectory: 'c:/repo-feature/apps/site', branch: 'feature', head: 'b'.repeat(40), current: false, detached: false, dirty: false, changedFiles: 0, locked: false, prunable: false, projectDirectoryAvailable: true },
    ],
  };
  const snapshot = parseProjectWorktreeSnapshot({ ...base, selectedDirectory: 'C:/Repo/apps/site', projectRelativePath: 'apps/site' });
  expect(snapshot.worktrees[0]?.current).toBe(true);
  expect(() => parseProjectWorktreeSnapshot({ ...base, selectedDirectory: 'C:/other', projectRelativePath: '' })).toThrow(/não corresponde/);
});

it('aceita scripts localhost conhecidos sem expor o conteúdo executável do package.json', () => {
  const scripts = parseProjectDevScripts({
    packageDirectory: 'C:/repo', packageManager: 'pnpm',
    scripts: [
      { name: 'dev', packageManager: 'pnpm', packageDirectory: 'C:/repo' },
      { name: 'start:local', packageManager: 'pnpm', packageDirectory: 'C:/repo' },
    ],
  });
  expect(scripts.scripts.map((item) => item.name)).toEqual(['dev', 'start:local']);
  expect(JSON.stringify(scripts)).not.toContain('vite --host');
  expect(() => parseProjectDevScripts({ packageDirectory: 'C:/repo', packageManager: 'pnpm', scripts: [{ name: 'postinstall', packageManager: 'pnpm', packageDirectory: 'C:/repo' }] })).toThrow(/inválido/);
});

it('pede confirmação quando uma das worktrees possui alterações locais e explicita preservação', () => {
  const current = parseProjectWorktreeSnapshot({
    repositoryRoot: 'C:/repo', selectedDirectory: 'C:/repo', projectRelativePath: '',
    worktrees: [{ path: 'C:/repo', projectDirectory: 'C:/repo', branch: 'main', head: 'a'.repeat(40), current: true, detached: false, dirty: true, changedFiles: 3, locked: false, prunable: false, projectDirectoryAvailable: true }],
  }).worktrees[0]!;
  const target = { ...current, path: 'C:/repo-feature', projectDirectory: 'C:/repo-feature', branch: 'feature', current: false, dirty: false, changedFiles: 0 };
  const confirm = vi.fn((_message: string) => false);

  expect(confirmWorktreeSwitch(current, target, confirm)).toBe(false);
  expect(confirm).toHaveBeenCalledOnce();
  expect(confirm.mock.calls[0]?.[0]).toContain('não descarta nem move alterações');
  expect(confirm.mock.calls[0]?.[0]).toContain('não altera branches');
});

it('correlaciona a solicitação de troca de worktree à resposta assíncrona da janela', async () => {
  let requestId = '';
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<{ requestId: string }>).detail;
    requestId = detail.requestId;
    window.dispatchEvent(new CustomEvent(PROJECT_WORKTREE_SELECT_RESULT_EVENT, { detail: { requestId } }));
  };
  window.addEventListener(PROJECT_WORKTREE_SELECT_EVENT, listener);
  await expect(requestProjectWorktreeSelection('C:/repo-feature')).resolves.toBeUndefined();
  expect(requestId).toMatch(/^[0-9a-f-]{36}$/i);
  window.removeEventListener(PROJECT_WORKTREE_SELECT_EVENT, listener);
});

it('valida o plano de finalização e exige link HTTPS oficial do GitHub', () => {
  const plan = parseFinishStagePlan({
    planId: 'finish-1', branch: 'feature/step', repository: 'owner/repo',
    pullRequest: { number: 12, url: 'https://github.com/owner/repo/pull/12', headBranch: 'feature/step', baseBranch: 'main', headSha: 'b'.repeat(40) },
    proposedMessage: 'feat: concluir etapa', files: [{ path: 'src/app.ts', status: 'alterado', includedByDefault: true, reason: null }], blockers: [], authenticationAvailable: true,
  });
  expect(plan.pullRequest?.number).toBe(12);
  expect(plan.files[0]?.includedByDefault).toBe(true);
  expect(() => parseFinishStagePlan({ ...plan, pullRequest: { ...plan.pullRequest, url: 'http://evil.example/pull/12' } })).toThrow(/não é seguro/);
  expect(() => parseFinishStagePlan({ ...plan, files: [{ ...plan.files[0], includedByDefault: 'yes' }] })).toThrow(/arquivo/);
});

it('valida payloads correlacionáveis de progresso e rejeita estados inválidos', () => {
  expect(parseFinishStageProgress({ runId: 'finish-1', stage: 'push', state: 'completed', detail: 'Push concluído.', completed: 3, total: 6 })).toMatchObject({ stage: 'push', completed: 3 });
  expect(() => parseFinishStageProgress({ runId: 'finish-1', stage: 'push', state: 'unknown', detail: 'x', completed: 3, total: 6 })).toThrow(/progresso/);
});
