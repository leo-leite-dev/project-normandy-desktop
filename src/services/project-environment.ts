import { openCode } from './opencode';
import type { FinishStagePlan, FinishStageProgress, ProjectDevScript, ProjectDevScriptsSnapshot, ProjectDevServerInfo, ProjectExecutableInfo, ProjectFileEntry, ProjectFileEntryKind, ProjectFileListing, ProjectLocalhostCandidate, ProjectPackageManager, ProjectPreviewImage, ProjectPreviewImagesListing, ProjectRuntimeMode, ProjectRuntimePreference, ProjectWorktree, ProjectWorktreeSnapshot } from '../types';

const MAX_WORKTREES = 256;
const MAX_PATH_LENGTH = 32_768;
export const PROJECT_WORKTREE_SELECT_EVENT = 'normandy:project-worktree-select';
export const PROJECT_WORKTREE_SELECT_RESULT_EVENT = 'normandy:project-worktree-select-result';
export const PROJECT_WORKTREE_SWITCH_LOCK_EVENT = 'normandy:project-worktree-switch-lock';
let finishStageRunning = false;

export function setProjectFinishStageRunning(running: boolean): void { finishStageRunning = running; }
export function projectFinishStageIsRunning(): boolean { return finishStageRunning; }

export function normalizedDirectory(path: string): string {
  const unified = path.replaceAll('/', '\\').replace(/\\+$/, '');
  const withoutVerbatim = unified.startsWith('\\\\?\\UNC\\')
    ? `\\\\${unified.slice(8)}`
    : unified.startsWith('\\\\?\\') ? unified.slice(4) : unified;
  return withoutVerbatim.toLocaleLowerCase();
}

export function currentLoopbackOrigin(): string | null {
  try {
    const url = new URL(window.location.origin);
    return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname.toLocaleLowerCase()) ? url.origin : null;
  } catch { return null; }
}

const projectAssetRoots = new Map<string, string>();
const projectAssetRootListeners = new Set<(activeDirectory: string, assetDirectory: string) => void>();
const projectLocalhostSelections = new Map<string, ProjectDevServerInfo>();
const projectLocalhostDrafts = new Map<string, string>();
const LOCALHOST_SELECTION_STORAGE_PREFIX = 'normandy:localhost-selection:';
const LOCALHOST_DRAFT_STORAGE_PREFIX = 'normandy:localhost-draft:';
const RUNTIME_PREFERENCE_STORAGE_PREFIX = 'normandy:runtime-preference:';
const runtimePreferences = new Map<string, ProjectRuntimePreference>();
const runtimePreferenceListeners = new Set<(projectId: string, worktreeId: string, preference: ProjectRuntimePreference) => void>();
let appWorktreeSwitchLocked = false;
const worktreeSwitchOperationLocks = new Set<string>();

function announceWorktreeSwitchLock(): void {
  const locked = appWorktreeSwitchLocked || worktreeSwitchOperationLocks.size > 0;
  window.dispatchEvent(new CustomEvent<boolean>(PROJECT_WORKTREE_SWITCH_LOCK_EVENT, { detail: locked }));
}

export function rememberProjectAssetDirectory(activeDirectory: string, assetDirectory: string): void {
  projectAssetRoots.set(normalizedDirectory(activeDirectory), assetDirectory);
  for (const listener of projectAssetRootListeners) listener(activeDirectory, assetDirectory);
}

export function projectAssetDirectoryFor(activeDirectory: string): string | null {
  return projectAssetRoots.get(normalizedDirectory(activeDirectory)) ?? null;
}

export function subscribeProjectAssetDirectory(listener: (activeDirectory: string, assetDirectory: string) => void): () => void {
  projectAssetRootListeners.add(listener);
  return () => projectAssetRootListeners.delete(listener);
}

export function rememberProjectLocalhostSelection(worktreeDirectory: string, server: ProjectDevServerInfo): void {
  const key = normalizedDirectory(worktreeDirectory);
  projectLocalhostSelections.set(key, server);
  if (!server.url) return;
  try { localStorage.setItem(`${LOCALHOST_SELECTION_STORAGE_PREFIX}${key}`, server.url); } catch { /* A seleção em memória ainda vale para a janela atual. */ }
}

export function projectLocalhostSelectionFor(worktreeDirectory: string): ProjectDevServerInfo | null {
  const key = normalizedDirectory(worktreeDirectory);
  const current = projectLocalhostSelections.get(key);
  if (current) return current;
  try {
    const storedUrl = localStorage.getItem(`${LOCALHOST_SELECTION_STORAGE_PREFIX}${key}`);
    if (!storedUrl || !isSafeStoredLoopbackUrl(storedUrl)) return null;
    return { state: 'starting', url: storedUrl, worktreePath: null, scriptName: null, verifiedForWorktree: false, httpStatus: null, error: null };
  } catch { return null; }
}

export function clearProjectLocalhostSelection(worktreeDirectory: string): void {
  const key = normalizedDirectory(worktreeDirectory);
  projectLocalhostSelections.delete(key);
  try { localStorage.removeItem(`${LOCALHOST_SELECTION_STORAGE_PREFIX}${key}`); } catch { /* Ignora storage indisponível. */ }
}

export function rememberProjectLocalhostDraft(worktreeDirectory: string, url: string): void {
  const key = normalizedDirectory(worktreeDirectory);
  if (url.trim() && isSafeStoredLoopbackUrl(url.trim())) {
    projectLocalhostDrafts.set(key, url.trim());
    try { localStorage.setItem(`${LOCALHOST_DRAFT_STORAGE_PREFIX}${key}`, url.trim()); } catch { /* A seleção em memória ainda vale para a janela atual. */ }
  } else {
    projectLocalhostDrafts.delete(key);
    try { localStorage.removeItem(`${LOCALHOST_DRAFT_STORAGE_PREFIX}${key}`); } catch { /* Ignora storage indisponível. */ }
  }
}

export function projectLocalhostDraftFor(worktreeDirectory: string): string | null {
  const key = normalizedDirectory(worktreeDirectory);
  const current = projectLocalhostDrafts.get(key);
  if (current) return current;
  try {
    const storedUrl = localStorage.getItem(`${LOCALHOST_DRAFT_STORAGE_PREFIX}${key}`);
    return storedUrl && isSafeStoredLoopbackUrl(storedUrl) ? storedUrl : null;
  } catch { return null; }
}

export function clearProjectLocalhostDraft(worktreeDirectory: string): void {
  const key = normalizedDirectory(worktreeDirectory);
  projectLocalhostDrafts.delete(key);
  try { localStorage.removeItem(`${LOCALHOST_DRAFT_STORAGE_PREFIX}${key}`); } catch { /* Ignora storage indisponível. */ }
}

export function projectLocalhostUrlFor(worktreeDirectory: string): string | null {
  return projectLocalhostDraftFor(worktreeDirectory) ?? projectLocalhostSelectionFor(worktreeDirectory)?.url ?? null;
}

function isSafeStoredLoopbackUrl(value: string): boolean {
  try {
    const url = new URL(value);
    const host = url.hostname.toLocaleLowerCase();
    const loopback = host === 'localhost' || host === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(host);
    return ['http:', 'https:'].includes(url.protocol) && loopback && !url.username && !url.password
      && !url.search && !url.hash && Boolean(url.port || url.protocol === 'http:' || url.protocol === 'https:');
  } catch { return false; }
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function parseFinishStagePlan(value: unknown): FinishStagePlan {
  const item = record(value);
  const pullRequest = item?.['pullRequest'];
  const pr = pullRequest === null ? null : record(pullRequest);
  const files = item?.['files'];
  const blockers = item?.['blockers'];
  if (!item || typeof item['planId'] !== 'string' || item['planId'].length > 128
    || typeof item['branch'] !== 'string' || item['branch'].length > 512 || /[\u0000-\u001f]/.test(item['branch'])
    || typeof item['repository'] !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(item['repository'])
    || typeof item['proposedMessage'] !== 'string' || item['proposedMessage'].length > 120
    || typeof item['authenticationAvailable'] !== 'boolean'
    || !Array.isArray(files) || files.length > 300 || !Array.isArray(blockers) || blockers.length > 32
    || blockers.some((blocker) => typeof blocker !== 'string' || blocker.length > 1000)) {
    throw new Error('O plano de finalização retornado pelo aplicativo está malformado.');
  }
  let parsedPr: FinishStagePlan['pullRequest'] = null;
  if (pullRequest !== null) {
    if (!pr || typeof pr['number'] !== 'number' || !Number.isSafeInteger(pr['number']) || pr['number'] < 1
      || typeof pr['url'] !== 'string' || pr['url'].length > 2048
      || typeof pr['headBranch'] !== 'string' || pr['headBranch'] !== item['branch'] || pr['baseBranch'] !== 'main'
      || typeof pr['headSha'] !== 'string' || !/^[a-f0-9]{40,64}$/i.test(pr['headSha'])) {
      throw new Error('Os dados do Pull Request retornados pelo aplicativo estão malformados.');
    }
    try {
      const prUrl = new URL(pr['url']);
      if (prUrl.protocol !== 'https:' || prUrl.hostname !== 'github.com' || prUrl.username || prUrl.password || prUrl.port || prUrl.search || prUrl.hash) throw new Error();
      if (prUrl.pathname.toLocaleLowerCase() !== `/${item['repository']}/pull/${pr['number']}`.toLocaleLowerCase()) throw new Error();
    } catch { throw new Error('O link do Pull Request retornado pelo aplicativo não é seguro.'); }
    parsedPr = { number: pr['number'], url: pr['url'], headBranch: pr['headBranch'], baseBranch: pr['baseBranch'], headSha: pr['headSha'] };
  }
  const parsedFiles = files.map((file) => {
    const entry = record(file);
    if (!entry || typeof entry['path'] !== 'string' || entry['path'].length < 1 || entry['path'].length > MAX_PATH_LENGTH
      || /[\u0000-\u001f]/.test(entry['path']) || entry['path'].startsWith('/') || /^[A-Za-z]:/.test(entry['path'])
      || entry['path'].split(/[\\/]/).some((part) => part === '' || part === '.' || part === '..')
      || typeof entry['status'] !== 'string' || typeof entry['includedByDefault'] !== 'boolean'
      || !(entry['reason'] === null || (typeof entry['reason'] === 'string' && entry['reason'].length <= 1000))) {
      throw new Error('Um arquivo do plano de finalização está malformado.');
    }
    return { path: entry['path'], status: entry['status'], includedByDefault: entry['includedByDefault'], reason: entry['reason'] as string | null };
  });
  return {
    planId: item['planId'], branch: item['branch'], repository: item['repository'], pullRequest: parsedPr,
    proposedMessage: item['proposedMessage'], files: parsedFiles, blockers: blockers as string[],
    authenticationAvailable: item['authenticationAvailable'],
  };
}

export function parseFinishStageProgress(value: unknown): FinishStageProgress {
  const item = record(value);
  if (!item || typeof item['runId'] !== 'string' || item['runId'].length > 128
    || typeof item['stage'] !== 'string' || item['stage'].length > 64
    || typeof item['state'] !== 'string' || !['running', 'completed', 'failed'].includes(item['state'])
    || typeof item['detail'] !== 'string' || item['detail'].length > 2000
    || typeof item['completed'] !== 'number' || !Number.isInteger(item['completed']) || item['completed'] < 0 || item['completed'] > 6
    || typeof item['total'] !== 'number' || item['total'] !== 6) {
    throw new Error('O progresso de finalização retornado pelo aplicativo está malformado.');
  }
  return { runId: item['runId'], stage: item['stage'], state: item['state'], detail: item['detail'], completed: item['completed'], total: item['total'] };
}

function pathString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_PATH_LENGTH ? value : null;
}

function parseWorktree(value: unknown): ProjectWorktree | null {
  const item = record(value);
  if (!item) return null;
  const path = pathString(item['path']);
  const projectDirectory = pathString(item['projectDirectory']);
  const branch = item['branch'];
  const head = item['head'];
  const versionControl = item['versionControl'];
  const changedFiles = item['changedFiles'];
  const prunable = item['prunable'];
  const gitlessDirectory = versionControl === 'none'
    && branch === null && head === '' && item['detached'] === false && prunable === false
    && item['projectDirectoryAvailable'] === true && item['dirty'] === false
    && item['locked'] === false && changedFiles === 0;
  const gitHead = (versionControl === undefined || versionControl === 'git')
    && typeof head === 'string'
    && (prunable === true && head === '' || /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(head));
  if (!path || !projectDirectory
    || !(branch === null || (typeof branch === 'string' && branch.length <= 1_024))
    || !(gitlessDirectory || gitHead)
    || typeof changedFiles !== 'number' || !Number.isSafeInteger(changedFiles) || changedFiles < 0 || changedFiles > 1_000_000
    || typeof item['projectDirectoryAvailable'] !== 'boolean'
    || typeof item['current'] !== 'boolean' || typeof item['detached'] !== 'boolean' || typeof item['dirty'] !== 'boolean'
    || typeof item['locked'] !== 'boolean' || typeof item['prunable'] !== 'boolean') return null;
  return {
    path,
    projectDirectory,
    projectDirectoryAvailable: item['projectDirectoryAvailable'],
    ...(versionControl === 'git' || versionControl === 'none' ? { versionControl } : {}),
    branch,
    head,
    current: item['current'],
    detached: item['detached'],
    dirty: item['dirty'],
    changedFiles,
    locked: item['locked'],
    prunable: prunable as boolean,
  };
}

export function parseProjectWorktreeSnapshot(value: unknown): ProjectWorktreeSnapshot {
  const snapshot = record(value);
  const repositoryRoot = pathString(snapshot?.['repositoryRoot']);
  const selectedDirectory = pathString(snapshot?.['selectedDirectory']);
  const projectRelativePath = snapshot?.['projectRelativePath'];
  const worktreesValue = snapshot?.['worktrees'];
  if (!snapshot || !repositoryRoot || !selectedDirectory || typeof projectRelativePath !== 'string'
    || projectRelativePath.length > MAX_PATH_LENGTH || !Array.isArray(worktreesValue)
    || worktreesValue.length === 0 || worktreesValue.length > MAX_WORKTREES) {
    throw new Error('O Git retornou um inventário de worktrees inválido.');
  }
  const worktrees = worktreesValue.map(parseWorktree);
  if (worktrees.some((worktree) => worktree === null) || worktrees.filter((worktree) => worktree?.current).length !== 1) {
    throw new Error('O inventário de worktrees está incompleto ou não identifica uma worktree ativa única.');
  }
  const parsed = worktrees as ProjectWorktree[];
  if (!parsed.some((worktree) => worktree.current && normalizedDirectory(worktree.projectDirectory) === normalizedDirectory(selectedDirectory))) {
    throw new Error('A worktree ativa retornada pelo Git não corresponde ao diretório selecionado.');
  }
  return { repositoryRoot, selectedDirectory, projectRelativePath, worktrees: parsed };
}

export function confirmWorktreeSwitch(
  current: ProjectWorktree,
  target: ProjectWorktree,
  confirm: (message: string) => boolean,
): boolean {
  if (!current.dirty && !target.dirty) return true;
  const details = [
    current.dirty ? `A worktree atual tem ${current.changedFiles} arquivo(s) com alterações locais.` : '',
    target.dirty ? `A worktree de destino tem ${target.changedFiles} arquivo(s) com alterações locais.` : '',
  ].filter(Boolean).join('\n');
  return confirm(`${details}\n\nTrocar de worktree não descarta nem move alterações e não altera branches. A sessão ativa será desmarcada. Deseja continuar?`);
}

const packageManagers = new Set<ProjectPackageManager>(['npm', 'pnpm', 'yarn', 'bun']);

function parseDevScript(value: unknown): ProjectDevScript | null {
  const item = record(value);
  const name = item?.['name'];
  const packageManager = item?.['packageManager'];
  const packageDirectory = pathString(item?.['packageDirectory']);
  if (!item || typeof name !== 'string' || !/^(?:dev|start|serve|preview|start:dev|dev:server|start:local)$/.test(name)
    || typeof packageManager !== 'string' || !packageManagers.has(packageManager as ProjectPackageManager) || !packageDirectory) return null;
  return { name, packageManager: packageManager as ProjectPackageManager, packageDirectory };
}

export function parseProjectDevScripts(value: unknown): ProjectDevScriptsSnapshot {
  const snapshot = record(value);
  const packageDirectory = snapshot?.['packageDirectory'] === null ? null : pathString(snapshot?.['packageDirectory']);
  const packageManager = snapshot?.['packageManager'] === null ? null : snapshot?.['packageManager'];
  const scripts = snapshot?.['scripts'];
  if (!snapshot || (snapshot['packageDirectory'] !== null && !packageDirectory)
    || (packageManager !== null && (typeof packageManager !== 'string' || !packageManagers.has(packageManager as ProjectPackageManager)))
    || !Array.isArray(scripts) || scripts.length > 32) throw new Error('A lista de scripts localhost do projeto está malformada.');
  const parsed = scripts.map(parseDevScript);
  if (parsed.some((script) => script === null)) throw new Error('Um script localhost retornado pelo projeto é inválido.');
  return { packageDirectory, packageManager: packageManager as ProjectPackageManager | null, scripts: parsed as ProjectDevScript[] };
}

function parseProjectFileListing(value: unknown, requestedDirectory: string): ProjectFileListing {
  const listing = record(value);
  const relativeDirectory = listing?.['relativeDirectory'];
  const entries = listing?.['entries'];
  const normalizedRequested = requestedDirectory.replaceAll('\\', '/');
  if (!listing || relativeDirectory !== normalizedRequested || !Array.isArray(entries)
    || entries.length > 2_000) {
    throw new Error('O inventário do explorador de arquivos está malformado.');
  }
  const parsed = entries.map((value): ProjectFileEntry | null => {
    const item = record(value);
    if (!item || typeof item['name'] !== 'string' || item['name'].length < 1 || item['name'].length > 512
      || /[\\/\u0000-\u001f]/.test(item['name']) || item['name'] === '.' || item['name'] === '..'
      || typeof item['relativePath'] !== 'string' || item['relativePath'].length > 2_048
      || typeof item['kind'] !== 'string' || !['directory', 'file', 'symlink'].includes(item['kind'])
      || typeof item['size'] !== 'number' || !Number.isSafeInteger(item['size']) || item['size'] < 0) return null;
    const expectedPath = normalizedRequested ? `${normalizedRequested}/${item['name']}` : item['name'];
    if (item['relativePath'] !== expectedPath
      || item['relativePath'].split('/').some((part) => part === '' || part === '.' || part === '..')) return null;
    return {
      name: item['name'], relativePath: item['relativePath'],
      kind: item['kind'] as ProjectFileEntryKind, size: item['size'],
    };
  });
  if (parsed.some((entry) => entry === null)) throw new Error('Uma entrada do explorador de arquivos está malformada.');
  return { relativeDirectory: normalizedRequested, entries: parsed as ProjectFileEntry[] };
}

export function parseProjectPreviewsUiListing(value: unknown): ProjectPreviewImagesListing {
  const listing = record(value);
  const images = listing?.['images'];
  const warnings = listing?.['warnings'];
  if (!listing || !pathString(listing['directory']) || typeof listing['exists'] !== 'boolean'
    || !Array.isArray(images) || images.length > 200 || !Array.isArray(warnings) || warnings.length > 32
    || warnings.some((warning) => typeof warning !== 'string' || warning.length > 1_000)) {
    throw new Error('A lista de previews-ui retornada pelo aplicativo está malformada.');
  }
  const parsed = images.map((value): ProjectPreviewImage | null => {
    const item = record(value);
    const relativePath = typeof item?.['relativePath'] === 'string' ? item['relativePath'] : null;
    const pathParts = relativePath?.split('/') ?? [];
    const allowedPrefix = relativePath?.startsWith('previews-ui/')
      || relativePath?.startsWith('screenshots/')
      || relativePath?.startsWith('.normandy/screenshots/')
      || relativePath?.startsWith('global-screenshots/');
    const safeParts = pathParts.every((part, index) => part !== '' && part !== '.' && part !== '..'
      && (!part.startsWith('.') || (index === 0 && part === '.normandy' && pathParts[1] === 'screenshots')));
    if (!item || typeof item['filename'] !== 'string' || item['filename'].length < 1 || item['filename'].length > 512
      || /[\\/\u0000-\u001f\u007f]/.test(item['filename'])
      || typeof relativePath !== 'string' || relativePath.length > 2_048 || !allowedPrefix || !safeParts
      || pathParts.at(-1) !== item['filename']
      || !['image/png', 'image/jpeg', 'image/webp'].includes(String(item['mime']))
      || typeof item['size'] !== 'number' || !Number.isSafeInteger(item['size']) || item['size'] < 1 || item['size'] > 20 * 1024 * 1024
      || typeof item['modifiedAt'] !== 'number' || !Number.isSafeInteger(item['modifiedAt']) || item['modifiedAt'] < 0) return null;
    return {
      filename: item['filename'], relativePath, mime: item['mime'] as ProjectPreviewImage['mime'],
      size: item['size'], modifiedAt: item['modifiedAt'],
    };
  });
  if (parsed.some((image) => image === null) || (!listing['exists'] && parsed.length > 0)) {
    throw new Error('Uma screenshot retornada por previews-ui está inválida.');
  }
  const directory = listing['directory'];
  if (typeof directory !== 'string') throw new Error('O caminho da pasta previews-ui retornado pelo aplicativo está inválido.');
  return {
    directory, exists: listing['exists'],
    images: (parsed as ProjectPreviewImage[]).sort((left, right) => right.modifiedAt - left.modifiedAt || left.filename.localeCompare(right.filename)),
    warnings: warnings as string[],
  };
}

function parsePreviewImageData(value: unknown, mime: ProjectPreviewImage['mime']): string {
  const result = record(value);
  const dataUrl = result?.['dataUrl'];
  if (typeof dataUrl !== 'string' || dataUrl.length > 28 * 1024 * 1024
    || !dataUrl.startsWith(`data:${mime};base64,`)
    || !/^[A-Za-z0-9+/]+={0,2}$/.test(dataUrl.slice(dataUrl.indexOf(',') + 1))) {
    throw new Error('Os bytes da screenshot retornados pelo aplicativo estão inválidos.');
  }
  return dataUrl;
}

function parseServerInfo(value: unknown): ProjectDevServerInfo {
  const item = record(value);
  const allowedStates = new Set<ProjectDevServerInfo['state']>(['stopped', 'starting', 'running', 'failed', 'connected', 'unavailable', 'unassociated', 'ambiguous']);
  const state = item?.['state'];
  const url = item?.['url'];
  const worktreePath = item?.['worktreePath'];
  const scriptName = item?.['scriptName'];
  const httpStatus = item?.['httpStatus'];
  const error = item?.['error'];
  const logs = item?.['logs'] ?? null;
  if (!item || typeof state !== 'string' || !allowedStates.has(state as ProjectDevServerInfo['state'])
    || !(url === null || (typeof url === 'string' && url.length <= 2048))
    || !(worktreePath === null || pathString(worktreePath))
    || !(scriptName === null || (typeof scriptName === 'string' && /^(?:dev|start|serve|preview|start:dev|dev:server|start:local)$/.test(scriptName)))
    || typeof item['verifiedForWorktree'] !== 'boolean'
    || !(httpStatus === null || (typeof httpStatus === 'number' && Number.isInteger(httpStatus) && httpStatus >= 100 && httpStatus <= 599))
     || !(error === null || (typeof error === 'string' && error.length <= 2_000))
     || !(logs === null || (typeof logs === 'string' && logs.length <= 2_000))) {
    throw new Error('O estado do servidor localhost retornado pelo aplicativo está malformado.');
  }
  return {
    state: state as ProjectDevServerInfo['state'], url: url as string | null, worktreePath: worktreePath as string | null,
    scriptName: scriptName as string | null, verifiedForWorktree: item['verifiedForWorktree'],
    httpStatus: httpStatus as number | null, error: error as string | null, logs: logs as string | null,
  };
}

function runtimePreferenceKey(projectId: string, worktreeId: string): string {
  return `${encodeURIComponent(projectId)}:${encodeURIComponent(worktreeId)}`;
}

function parseRuntimePreference(value: unknown): ProjectRuntimePreference | null {
  const item = record(value);
  if (!item || (item['mode'] !== 'web' && item['mode'] !== 'exe')) return null;
  const executablePath = item['executablePath'];
  if (executablePath !== null && (typeof executablePath !== 'string' || !executablePath.trim()
    || executablePath.length > MAX_PATH_LENGTH || /[\u0000-\u001f\u007f]/.test(executablePath))) return null;
  return { mode: item['mode'] as ProjectRuntimeMode, executablePath };
}

export function projectRuntimePreferenceFor(projectId: string, worktreeId: string): ProjectRuntimePreference | null {
  if (!projectId || !worktreeId || projectId.length > 256 || worktreeId.length > 256) return null;
  const key = runtimePreferenceKey(projectId, worktreeId);
  const current = runtimePreferences.get(key);
  if (current) return current;
  try {
    const serialized = localStorage.getItem(`${RUNTIME_PREFERENCE_STORAGE_PREFIX}${key}`);
    if (!serialized) return null;
    const parsed = parseRuntimePreference(JSON.parse(serialized));
    if (parsed) runtimePreferences.set(key, parsed);
    return parsed;
  } catch { return null; }
}

export function rememberProjectRuntimePreference(projectId: string, worktreeId: string, preference: ProjectRuntimePreference): void {
  if (!projectId || !worktreeId || projectId.length > 256 || worktreeId.length > 256) return;
  const parsed = parseRuntimePreference(preference);
  if (!parsed) return;
  const key = runtimePreferenceKey(projectId, worktreeId);
  runtimePreferences.set(key, parsed);
  try { localStorage.setItem(`${RUNTIME_PREFERENCE_STORAGE_PREFIX}${key}`, JSON.stringify(parsed)); } catch { /* A seleção em memória ainda vale para a janela atual. */ }
  for (const listener of runtimePreferenceListeners) listener(projectId, worktreeId, parsed);
}

export function clearProjectRuntimePreference(projectId: string, worktreeId: string): void {
  if (!projectId || !worktreeId || projectId.length > 256 || worktreeId.length > 256) return;
  const key = runtimePreferenceKey(projectId, worktreeId);
  runtimePreferences.delete(key);
  try { localStorage.removeItem(`${RUNTIME_PREFERENCE_STORAGE_PREFIX}${key}`); } catch { /* Ignora storage indisponível. */ }
}

export function subscribeProjectRuntimePreference(
  listener: (projectId: string, worktreeId: string, preference: ProjectRuntimePreference) => void,
): () => void {
  runtimePreferenceListeners.add(listener);
  return () => runtimePreferenceListeners.delete(listener);
}

function parseExecutableInfo(value: unknown): ProjectExecutableInfo {
  const item = record(value);
  if (!item || !['running', 'stopped', 'unavailable'].includes(String(item['state']))
    || !(item['executablePath'] === null || (typeof item['executablePath'] === 'string' && item['executablePath'].length <= MAX_PATH_LENGTH))
    || !(item['processId'] === null || (typeof item['processId'] === 'number' && Number.isSafeInteger(item['processId']) && item['processId'] > 0))
    || !(item['exitCode'] === null || (typeof item['exitCode'] === 'number' && Number.isSafeInteger(item['exitCode'])))
    || !(item['error'] === null || (typeof item['error'] === 'string' && item['error'].length <= 2000))) {
    throw new Error('O estado do executável retornado pelo aplicativo está malformado.');
  }
  return item as unknown as ProjectExecutableInfo;
}

function parseExecutableCandidates(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 64) throw new Error('A lista de executáveis da worktree está malformada.');
  const candidates = value.map((item) => {
    if (typeof item !== 'string' || !item.trim() || item.length > MAX_PATH_LENGTH || /[\u0000-\u001f\u007f]/.test(item)) return null;
    const normalized = item.replaceAll('\\', '/');
    const absolute = /^[a-zA-Z]:\//.test(normalized) || normalized.startsWith('//') || normalized.startsWith('/');
    if (!absolute || normalized.split('/').includes('..')) return null;
    return item;
  });
  if (candidates.some((item) => item === null)) throw new Error('Um caminho de executável retornado é inválido.');
  return [...new Set(candidates as string[])];
}

function parseLocalhostCandidate(value: unknown): ProjectLocalhostCandidate | null {
  const item = record(value);
  if (!item || typeof item['url'] !== 'string' || item['url'].length > 2048
    || typeof item['port'] !== 'number' || !Number.isInteger(item['port']) || item['port'] < 1 || item['port'] > 65_535
    || typeof item['httpStatus'] !== 'number' || !Number.isInteger(item['httpStatus']) || item['httpStatus'] < 100 || item['httpStatus'] > 599
    || typeof item['verifiedForWorktree'] !== 'boolean') return null;
  return { url: item['url'], port: item['port'], httpStatus: item['httpStatus'], verifiedForWorktree: item['verifiedForWorktree'] };
}

export const projectEnvironment = {
  async finishStagePlan(directory: string): Promise<FinishStagePlan> {
    return parseFinishStagePlan(await openCode.projectFinishStagePlan(directory));
  },
  finishStageRun: (planId: string, message: string, selectedFiles: string[], acknowledgeRemoteWorkflows: boolean): Promise<void> =>
    openCode.projectFinishStageRun(planId, message, selectedFiles, acknowledgeRemoteWorkflows),
  async worktrees(directory: string): Promise<ProjectWorktreeSnapshot> {
    return parseProjectWorktreeSnapshot(await openCode.projectWorktrees(directory));
  },
  async files(directory: string, relativeDirectory = ''): Promise<ProjectFileListing> {
    if (!directory || directory.length > MAX_PATH_LENGTH || relativeDirectory.length > 2_048) {
      throw new Error('Informe uma pasta válida do projeto para abrir o explorador.');
    }
    return parseProjectFileListing(await openCode.projectFileEntries(directory, relativeDirectory), relativeDirectory);
  },
  async previewsUiImages(worktreeDirectory: string): Promise<ProjectPreviewImagesListing> {
    if (!worktreeDirectory || worktreeDirectory.length > MAX_PATH_LENGTH) {
      throw new Error('A worktree ativa não está disponível para consultar previews-ui.');
    }
    return parseProjectPreviewsUiListing(await openCode.projectPreviewsUiList(worktreeDirectory));
  },
  async readPreviewsUiImage(worktreeDirectory: string, image: ProjectPreviewImage): Promise<string> {
    const value: unknown = await openCode.projectPreviewsUiImageRead(
      worktreeDirectory, image.relativePath, image.size, image.modifiedAt,
    );
    return parsePreviewImageData(value, image.mime);
  },
  openPreviewsUiFolder: (worktreeDirectory: string): Promise<void> =>
    openCode.projectPreviewsUiOpenFolder(worktreeDirectory),
  async devScripts(directory: string): Promise<ProjectDevScriptsSnapshot> {
    return parseProjectDevScripts(await openCode.projectDevScripts(directory));
  },
  async localhostCandidates(directory: string, excludeUrl: string | null = null): Promise<ProjectLocalhostCandidate[]> {
    const value: unknown = await openCode.projectLocalhostCandidates(directory, excludeUrl);
    if (!Array.isArray(value) || value.length > 64) throw new Error('A lista de servidores localhost está malformada.');
    const candidates = value.map(parseLocalhostCandidate);
    if (candidates.some((candidate) => candidate === null)) throw new Error('Um servidor localhost detectado tem dados inválidos.');
    return candidates as ProjectLocalhostCandidate[];
  },
  async devServerStatus(directory: string, excludeUrl: string | null = null): Promise<ProjectDevServerInfo> {
    return parseServerInfo(await openCode.projectDevServerStatus(directory, excludeUrl));
  },
  async startExecutable(worktreeDirectory: string, executablePath: string): Promise<ProjectExecutableInfo> {
    return parseExecutableInfo(await openCode.projectExecutableStart(worktreeDirectory, executablePath));
  },
  async executableStatus(worktreeDirectory: string): Promise<ProjectExecutableInfo> {
    return parseExecutableInfo(await openCode.projectExecutableStatus(worktreeDirectory));
  },
  async executableCandidates(worktreeDirectory: string): Promise<string[]> {
    if (!worktreeDirectory || worktreeDirectory.length > MAX_PATH_LENGTH) throw new Error('Selecione uma worktree válida para detectar executáveis.');
    return parseExecutableCandidates(await openCode.projectExecutableCandidates(worktreeDirectory));
  },
  async stopExecutable(worktreeDirectory: string): Promise<ProjectExecutableInfo> {
    return parseExecutableInfo(await openCode.projectExecutableStop(worktreeDirectory));
  },
  captureScreenshot: (directory: string, url: string, route: string, page: string, date: string, phase: 'antes' | 'depois', interactiveAuth = false): Promise<void> =>
    openCode.projectScreenshotCapture(directory, url, route, page, date, phase, interactiveAuth),
  captureManualScreenshot: (worktreeDirectory: string, url: string, route: string, viewportOnly = true, interactiveAuth = false, settleMs = 1_200): Promise<string> =>
    openCode.projectScreenshotCaptureManual(worktreeDirectory, url, route, viewportOnly, interactiveAuth, settleMs),
  compareScreenshots: (directory: string, page: string, date: string): Promise<void> =>
    openCode.projectScreenshotCompare(directory, page, date),
  async startDevServer(directory: string, scriptName: string, excludeUrl: string | null = null): Promise<ProjectDevServerInfo> {
    return parseServerInfo(await openCode.projectDevServerStart(directory, scriptName, excludeUrl));
  },
  async connectLocalhost(directory: string, url: string): Promise<ProjectDevServerInfo> {
    return parseServerInfo(await openCode.projectLocalhostConnect(directory, url));
  },
  openLocalhost: (url: string): Promise<void> => openCode.projectLocalhostOpen(url),
  stopDevServer: (directory: string): Promise<void> => openCode.projectDevServerStop(directory),
};

export function requestProjectWorktreeSelection(projectDirectory: string): Promise<void> {
  const requestId = crypto.randomUUID();
  return new Promise<void>((resolve, reject) => {
    let timeoutId = 0;
    const finish = (error?: Error) => {
      window.clearTimeout(timeoutId);
      window.removeEventListener(PROJECT_WORKTREE_SELECT_RESULT_EVENT, onResult);
      if (error) reject(error); else resolve();
    };
    const onResult = (event: Event) => {
      const detail = (event as CustomEvent<{ requestId?: unknown; error?: unknown }>).detail;
      if (detail?.requestId !== requestId) return;
      finish(typeof detail.error === 'string' ? new Error(detail.error) : undefined);
    };
    window.addEventListener(PROJECT_WORKTREE_SELECT_RESULT_EVENT, onResult);
    timeoutId = window.setTimeout(() => finish(new Error('A troca de worktree não foi confirmada pela janela do projeto.')), 15_000);
    window.dispatchEvent(new CustomEvent(PROJECT_WORKTREE_SELECT_EVENT, { detail: { requestId, projectDirectory } }));
  });
}

export function publishProjectWorktreeSwitchLock(locked: boolean): void {
  appWorktreeSwitchLocked = locked;
  announceWorktreeSwitchLock();
}

export function publishProjectWorktreeSwitchOperationLock(operationId: string, locked: boolean): void {
  if (!operationId) return;
  if (locked) worktreeSwitchOperationLocks.add(operationId);
  else worktreeSwitchOperationLocks.delete(operationId);
  announceWorktreeSwitchLock();
}

export function projectWorktreeSwitchIsLocked(): boolean {
  return appWorktreeSwitchLocked || worktreeSwitchOperationLocks.size > 0;
}
