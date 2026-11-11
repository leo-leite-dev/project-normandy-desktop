import { createHash, randomBytes } from 'node:crypto';
import { execFile as execFileCallback, spawn } from 'node:child_process';
import {
  copyFile,
  lstat,
  mkdir,
  rm,
  readFile,
  readdir,
  rename,
  stat,
  writeFile,
} from 'node:fs/promises';
import { constants, createReadStream, existsSync, lstatSync } from 'node:fs';
import { promisify } from 'node:util';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const execFile = promisify(execFileCallback);
export const OPENCODE_V2_VERSION = '2.2.5';
export const OPENCODE_V2_WINDOWS_X64_SHA256 = '0c346fdaf519d2f23a31d3b6cb9d65e369a72d77cac6f027b5e0a06376ec3a43';
export const OPENCODE_V2_WINDOWS_X64_ARCHIVE_URL = 'https://github.com/anomalyco/opencode/releases/download/v2.2.5/opencode-windows-x64.zip';
export const OPENCODE_V2_WINDOWS_X64_ARCHIVE_SHA256 = '2f3bfd6b3527c60c2a882557b20ddc9ba6bdff4b5a8fe61c853da8fcfb3076e8';
export const OPENCODE_V2_WINDOWS_X64_ARCHIVE_BYTES = 121_962_397;
export const OPENCODE_V1_VERSION = '1.19.4';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const maximumInstructionBytes = 256 * 1024;
const copyBufferSize = 1024 * 1024;
const migrationTimeoutMs = 3 * 60 * 1000;
export const MAX_SESSION_INVENTORY = 100_000;

export function appPaths(environment = process.env) {
  const profile = environment.USERPROFILE;
  const local = environment.LOCALAPPDATA;
  const roaming = environment.APPDATA;
  if (!profile || !local || !roaming) {
    throw new Error('USERPROFILE, LOCALAPPDATA e APPDATA precisam estar definidos no Windows.');
  }
  const sourceIdentifier = environment.NORMANDY_SOURCE_APP_IDENTIFIER ?? 'com.normandy.desktop';
  const targetIdentifier = environment.NORMANDY_TARGET_APP_IDENTIFIER ?? sourceIdentifier;
  const validIdentifier = (identifier) => /^[a-zA-Z][a-zA-Z0-9]*(?:\.[a-zA-Z][a-zA-Z0-9]*)+$/.test(identifier);
  if (!validIdentifier(sourceIdentifier) || !validIdentifier(targetIdentifier)) {
    throw new Error('Os identificadores de origem/destino da Normandy são inválidos.');
  }
  const appData = join(roaming, sourceIdentifier);
  const sourceAppLocalData = join(local, sourceIdentifier);
  const targetAppLocalData = join(local, targetIdentifier);
  return {
    profile,
    local,
    roaming,
    appData,
    appLocalData: sourceAppLocalData,
    targetAppLocalData,
    sourceIdentifier,
    targetIdentifier,
    v2Root: join(targetAppLocalData, 'opencode-v2.2.5'),
    projectConfigSource: join(profile, '.config', 'opencode'),
    projectDataSource: join(profile, '.local', 'share', 'opencode'),
    personalDataSource: join(sourceAppLocalData, 'opencode-personal', 'data', 'opencode'),
    personalWorkspace: join(sourceAppLocalData, 'opencode-personal', 'workspace'),
    targetPersonalWorkspace: join(targetAppLocalData, 'opencode-personal', 'workspace'),
    personalityFile: join(appData, 'PERSONALITY.md'),
    targetPersonalityFile: join(roaming, targetIdentifier, 'PERSONALITY.md'),
    mirrorDirectory: join(sourceAppLocalData, 'personal', 'mirror'),
  };
}

async function readDirectoryTree(root) {
  const rootMetadata = await lstat(root).catch(() => null);
  if (!rootMetadata || !rootMetadata.isDirectory() || rootMetadata.isSymbolicLink()) {
    throw new Error(`A origem não é um diretório regular: ${root}`);
  }
  const files = [];
  const directories = [];
  const visit = async (directory) => {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const path = join(directory, entry.name);
      const metadata = await lstat(path);
      if (metadata.isSymbolicLink() || entry.isSymbolicLink()) {
        throw new Error(`A origem contém link simbólico/reparse point; cópia bloqueada: ${path}`);
      }
      const relativePath = path.slice(root.length).replace(/^[/\\]+/, '');
      if (metadata.isDirectory()) {
        directories.push({ relativePath, path });
        await visit(path);
      } else if (metadata.isFile()) {
        files.push({ relativePath, path, size: metadata.size, modifiedMs: metadata.mtimeMs });
      } else {
        throw new Error(`A origem contém uma entrada especial; cópia bloqueada: ${path}`);
      }
    }
  };
  await visit(root);
  return { files, directories };
}

export async function inventoryDirectory(root) {
  const tree = await readDirectoryTree(root);
  return {
    files: tree.files.length,
    directories: tree.directories.length,
    bytes: tree.files.reduce((total, file) => total + file.size, 0),
  };
}

async function hashFile(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path, { highWaterMark: copyBufferSize })) hash.update(chunk);
  return hash.digest('hex');
}

export async function copyTreeVerified(source, destination) {
  const tree = await readDirectoryTree(source);
  const baseline = [];
  for (const file of tree.files) {
    const before = await stat(file.path, { bigint: true });
    const sha256 = await hashFile(file.path);
    const after = await stat(file.path, { bigint: true });
    if (before.size !== after.size || before.mtimeNs !== after.mtimeNs || Number(after.size) !== file.size) {
      throw new Error('Uma origem mudou durante a criação do inventário SHA-256; cópia interrompida.');
    }
    baseline.push({ ...file, sizeBigInt: after.size, mtimeNs: after.mtimeNs, sha256 });
  }
  const destinationMetadata = await lstat(destination).catch(() => null);
  if (destinationMetadata) {
    if (!destinationMetadata.isDirectory() || destinationMetadata.isSymbolicLink()
      || (await readdir(destination)).length !== 0) {
      throw new Error(`O destino da cópia precisa ser um diretório regular vazio: ${destination}`);
    }
  } else {
    await mkdir(destination, { recursive: false });
  }
  for (const directory of tree.directories) {
    await mkdir(join(destination, directory.relativePath), { recursive: false });
  }

  let totalBytes = 0;
  const treeHash = createHash('sha256');
  for (const file of baseline) {
    const destinationFile = join(destination, file.relativePath);
    const before = await stat(file.path, { bigint: true });
    await copyFile(file.path, destinationFile, constants.COPYFILE_EXCL);
    const after = await stat(file.path, { bigint: true });
    const target = await stat(destinationFile, { bigint: true });
    if (before.size !== after.size || before.mtimeNs !== after.mtimeNs
      || before.size !== target.size || before.size !== file.sizeBigInt || before.mtimeNs !== file.mtimeNs) {
      throw new Error('Uma origem mudou durante a cópia; migração interrompida sem ativar os perfis.');
    }
    const [sourceHash, targetHash] = await Promise.all([hashFile(file.path), hashFile(destinationFile)]);
    if (sourceHash !== file.sha256 || targetHash !== file.sha256) {
      throw new Error('A verificação de integridade de uma cópia falhou; nenhum perfil foi ativado.');
    }
    treeHash.update(file.relativePath);
    treeHash.update('\0');
    treeHash.update(file.sha256);
    treeHash.update('\n');
    totalBytes += Number(target.size);
  }
  const finalTree = await readDirectoryTree(source);
  if (finalTree.files.length !== tree.files.length
    || finalTree.files.some((file, index) => file.relativePath !== tree.files[index].relativePath
      || file.size !== tree.files[index].size
      || file.modifiedMs !== tree.files[index].modifiedMs)) {
    throw new Error('A árvore de origem mudou durante a cópia; nenhuma migração será ativada.');
  }
  return { files: tree.files.length, directories: tree.directories.length, bytes: totalBytes, sha256: treeHash.digest('hex') };
}

function requireInventoryMatch(expected, copied, label) {
  if (expected.files !== copied.files || expected.directories !== copied.directories || expected.bytes !== copied.bytes) {
    throw new Error(`O inventário de ${label} mudou entre o plano e a cópia; a migração foi bloqueada.`);
  }
}

export async function verifySnapshotObjectCopies(sourceRoot, copyRoot, relativePath) {
  if (isAbsolute(relativePath) || relativePath.split(/[\\/]+/u).some((part) => part === '..' || part === '')) {
    throw new Error('O caminho do objeto snapshot deve ser relativo e permanecer dentro da cópia.');
  }
  const sourcePath = resolve(sourceRoot, relativePath);
  const copiedPath = resolve(copyRoot, relativePath);
  for (const [path, label, root] of [[sourcePath, 'origem', resolve(sourceRoot)], [copiedPath, 'cópia', resolve(copyRoot)]]) {
    const child = relative(root, path);
    if (!child || child === '..' || child.startsWith(`..${sep}`) || isAbsolute(child)) {
      throw new Error(`O caminho do objeto snapshot saiu da ${label}.`);
    }
    const metadata = await lstat(path).catch(() => null);
    if (!metadata?.isFile() || metadata.isSymbolicLink()) {
      throw new Error(`O objeto snapshot obrigatório não existe como arquivo regular na ${label}: ${relativePath}`);
    }
  }
  const [sourceHash, copiedHash] = await Promise.all([hashFile(sourcePath), hashFile(copiedPath)]);
  if (sourceHash !== copiedHash) throw new Error('O objeto snapshot da cópia não corresponde à origem por SHA-256.');
  return sourceHash;
}

export function normalizeSessionInventory(records, source, hasMore = false) {
  if (!Array.isArray(records)) throw new Error(`O inventário de sessões de ${source} não é uma lista.`);
  if (hasMore || records.length >= MAX_SESSION_INVENTORY) {
    throw new Error(`O inventário de sessões de ${source} atingiu o limite seguro de ${MAX_SESSION_INVENTORY}; resultado incompleto não será aceito.`);
  }
  const ids = records.map((record) => record?.id);
  if (ids.some((id) => typeof id !== 'string' || !id.trim() || /[\u0000-\u001f\u007f]/.test(id))) {
    throw new Error(`O inventário de sessões de ${source} contém um ID ausente ou inválido.`);
  }
  const sortedIds = [...ids].sort((left, right) => left.localeCompare(right, 'en'));
  if (new Set(sortedIds).size !== sortedIds.length) {
    throw new Error(`O inventário de sessões de ${source} contém IDs duplicados.`);
  }
  const directoryEntries = records.map((record) => {
    const directory = record?.location?.directory ?? record?.directory;
    if (typeof directory !== 'string' || !directory.trim() || /[\u0000-\u001f\u007f]/.test(directory)) {
      throw new Error(`Uma sessão em ${source} não informa um diretório de trabalho válido.`);
    }
    return [record.id, normalizeSessionDirectory(directory)];
  });
  const directories = Object.fromEntries(directoryEntries);
  const digest = createHash('sha256');
  for (const id of sortedIds) digest.update(`${id}\n`);
  return { ids: sortedIds, directories, count: sortedIds.length, sha256: digest.digest('hex') };
}

function normalizeSessionDirectory(directory) {
  return directory.replaceAll('/', '\\').replace(/\\+$/, '').toLocaleLowerCase('en-US');
}

export function compareSessionInventories(before, after, profileLabel, options = {}) {
  const beforeSet = new Set(before.ids);
  const afterSet = new Set(after.ids);
  const missing = before.ids.filter((id) => !afterSet.has(id));
  const unexpected = after.ids.filter((id) => !beforeSet.has(id));
  const directoryMismatches = before.ids.filter((id) => afterSet.has(id)
    && (options.requiredDirectory
      ? after.directories[id] !== normalizeSessionDirectory(options.requiredDirectory)
      : options.preserveDirectories && before.directories[id] !== after.directories[id]));
  if (missing.length || unexpected.length || directoryMismatches.length
    || before.count !== after.count || before.sha256 !== after.sha256) {
    throw new Error(`Migração de sessões ${profileLabel} divergente: ${missing.length} ID(s) ausente(s), ${unexpected.length} ID(s) inesperado(s), ${directoryMismatches.length} diretório(s) de sessão divergente(s); SHA-256 antes ${before.sha256}, depois ${after.sha256}. O perfil não será ativado.`);
  }
  return { count: before.count, sha256: before.sha256, identical: true, directoriesVerified: true };
}

export function buildPersonalConfiguration(personalityFile) {
  return {
    $schema: 'https://opencode.ai/config.json',
    instructions: [personalityFile],
    plugins: [],
    mcp: { servers: {} },
    default_agent: 'normandy-personal',
    permissions: [{ action: '*', resource: '*', effect: 'deny' }],
    agents: {
      'normandy-personal': {
        description: 'Conversa pessoal isolada da Normandy',
        mode: 'primary',
        system: 'Siga as instruções PERSONALITY.md deste perfil pessoal. Não use ferramentas.',
        permissions: [{ action: '*', resource: '*', effect: 'deny' }],
      },
    },
  };
}

export function confirmsPersonalRuntime(configResponse, agentResponse, personalityFile, effectiveConfiguration, expectedConfigFile) {
  const effectiveConfig = configResponse?.data ?? configResponse;
  const agents = Array.isArray(agentResponse) ? agentResponse : agentResponse?.data;
  if (!Array.isArray(agents)) return false;
  const loadedDocuments = Array.isArray(effectiveConfig)
    ? effectiveConfig.filter((entry) => entry?.type === 'document').map((entry) => entry.path)
    : [];
  const expectedLoaded = typeof expectedConfigFile === 'string'
    && loadedDocuments.some((path) => samePath(path, expectedConfigFile));
  const configuredPersonality = expectedLoaded && confirmsInstructions(effectiveConfiguration, personalityFile);
  const resolvesToDeny = (rules, action, resource) => Array.isArray(rules)
    ? rules.reduce((result, rule) => matchesPermission(rule, action, resource) ? rule.effect : result, 'ask') === 'deny'
    : rules && typeof rules === 'object' && rules[action] === 'deny';
  const toolActions = ['read', 'edit', 'glob', 'grep', 'shell', 'subagent', 'skill', 'question', 'webfetch', 'websearch', 'experimental_image_generate', 'external_directory', 'execute'];
  const allToolsBlocked = (rules) => toolActions.every((action) => resolvesToDeny(rules, action, 'validation-probe'));
  const personalAgent = agents.find((agent) => agent.id === 'normandy-personal');
  return configuredPersonality
    && personalAgent?.mode === 'primary'
    && allToolsBlocked(personalAgent.permissions);
}

function samePath(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  return resolve(left).toLocaleLowerCase('en-US') === resolve(right).toLocaleLowerCase('en-US');
}

function matchesPermission(rule, action, resource) {
  if (!rule || typeof rule !== 'object' || !['allow', 'ask', 'deny'].includes(rule.effect)) return false;
  const matches = (pattern, value) => {
    if (pattern === '*') return true;
    const expression = String(pattern).replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*').replaceAll('?', '.');
    return new RegExp(`^${expression}$`, 'i').test(value);
  };
  return matches(rule.action, action) && matches(rule.resource, resource);
}

function confirmsInstructions(effectiveConfig, personalityFile) {
  const candidates = [
    effectiveConfig?.instructions,
    effectiveConfig?.effectiveConfiguration?.instructions,
    effectiveConfig?.config?.instructions,
    effectiveConfig?.data?.instructions,
    effectiveConfig?.effective?.instructions,
    ...(Array.isArray(effectiveConfig) ? [effectiveConfig] : []),
  ];
  return candidates.some((instructions) => Array.isArray(instructions)
    && instructions.length === 1
    && (instructions[0] === personalityFile || instructions[0]?.path === personalityFile));
}

export function describePersonalRuntime(configResponse, agentResponse, personalityFile, effectiveConfiguration, expectedConfigFile) {
  const config = configResponse?.data ?? configResponse;
  const agents = Array.isArray(agentResponse) ? agentResponse : agentResponse?.data;
  const personalAgent = Array.isArray(agents)
    ? agents.find((agent) => agent.id === 'normandy-personal')
    : undefined;
  return {
    expected: {
      instructions: [personalityFile],
      permission: { '*': 'deny' },
      agent: { id: 'normandy-personal', mode: 'primary', permission: { '*': 'deny' } },
    },
    received: {
      configKeys: config && typeof config === 'object' ? Object.keys(config) : [],
      configEntries: Array.isArray(config) ? config.map((entry) => ({
        keys: Object.keys(entry ?? {}),
        type: entry?.type ?? null,
        path: entry?.path ?? null,
        infoKeys: entry?.info && typeof entry.info === 'object' ? Object.keys(entry.info) : [],
        instructions: entry?.instructions ?? entry?.config?.instructions ?? null,
      })) : undefined,
      loadedConfigDocument: Array.isArray(config) && config.some((entry) => entry?.type === 'document' && samePath(entry.path, expectedConfigFile)),
      instructions: effectiveConfiguration?.instructions ?? null,
      permissions: config?.permissions ?? null,
      agent: personalAgent ? {
        keys: Object.keys(personalAgent),
        id: personalAgent.id ?? null,
        mode: personalAgent.mode ?? null,
        permissions: personalAgent.permissions ?? null,
      } : null,
    },
  };
}

async function assertRegularFile(path, label, maximumBytes = Number.MAX_SAFE_INTEGER) {
  const metadata = await lstat(path).catch(() => null);
  if (!metadata || !metadata.isFile() || metadata.isSymbolicLink() || metadata.size > maximumBytes) {
    throw new Error(`${label} precisa existir como arquivo regular${Number.isFinite(maximumBytes) ? ' dentro do limite de tamanho' : ''}.`);
  }
}

export async function assertNoOpenCodeProcesses() {
  const powershell = process.env.SystemRoot
    ? join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : 'powershell.exe';
  const query = `$names = @('opencode.exe', 'normandy-desktop.exe'); `
    + `@(Get-CimInstance Win32_Process | Where-Object { $names -contains $_.Name } | `
    + `Select-Object ProcessId, Name, ExecutablePath) | ConvertTo-Json -Compress`;
  let output;
  try {
    ({ stdout: output } = await execFile(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', query], {
      windowsHide: true,
      timeout: 15_000,
      maxBuffer: 1024 * 1024,
    }));
  } catch {
    throw new Error('Não foi possível confirmar que Normandy Desktop e todos os servidores OpenCode estão fechados.');
  }
  let processes;
  try {
    processes = output.trim() ? JSON.parse(output) : [];
  } catch {
    throw new Error('A lista de processos Windows não pôde ser validada; nenhuma migração foi iniciada.');
  }
  if (!Array.isArray(processes)) processes = [processes];
  if (processes.length) {
    const description = processes.map((item) => `${item.Name} (PID ${item.ProcessId})`).join(', ');
    throw new Error(`Feche Normandy Desktop e todas as instâncias OpenCode antes da cópia consistente: ${description}`);
  }
}

function migrationEnvironment(profile, workspace, credentials, personal) {
  const permittedEnvironment = {};
  for (const key of ['PATH', 'SystemRoot', 'WINDIR']) {
    if (process.env[key]) permittedEnvironment[key] = process.env[key];
  }
  const configDirectory = personal
    ? join(profile, 'config', 'opencode')
    : join(profile, 'validation-config', 'opencode');
  const candidates = personal
    ? [join(configDirectory, 'opencode.json')]
    : [join(configDirectory, 'opencode.json'), join(configDirectory, 'opencode.jsonc')];
  const configFile = candidates.find((candidate) => {
    try { return isRegularConfigSync(candidate); } catch { return false; }
  });
  Object.assign(permittedEnvironment, {
    USERPROFILE: join(profile, 'home'),
    HOME: join(profile, 'home'),
    APPDATA: join(profile, 'roaming'),
    LOCALAPPDATA: join(profile, 'local'),
    TEMP: join(profile, 'tmp'),
    TMP: join(profile, 'tmp'),
    XDG_CONFIG_HOME: join(profile, 'config'),
    OPENCODE_CONFIG_DIR: configDirectory,
    XDG_DATA_HOME: join(profile, 'data'),
    XDG_STATE_HOME: join(profile, 'state'),
    XDG_CACHE_HOME: join(profile, 'cache'),
    OPENCODE_PASSWORD: credentials.password,
    OPENCODE_SERVER_PASSWORD: credentials.password,
  });
  if (configFile) permittedEnvironment.OPENCODE_CONFIG = configFile;
  if (personal) permittedEnvironment.OPENCODE_CONFIG_PROJECT_DISABLE = '1';
  return { env: permittedEnvironment, cwd: workspace };
}

function legacyInventoryEnvironment(profile, workspace, credentials, personal) {
  const permittedEnvironment = {};
  for (const key of ['PATH', 'SystemRoot', 'WINDIR']) {
    if (process.env[key]) permittedEnvironment[key] = process.env[key];
  }
  const configDirectory = join(profile, 'legacy-validation-config', 'opencode');
  const configFile = join(configDirectory, 'opencode.json');
  Object.assign(permittedEnvironment, {
    USERPROFILE: join(profile, 'home'),
    HOME: join(profile, 'home'),
    APPDATA: join(profile, 'roaming'),
    LOCALAPPDATA: join(profile, 'local'),
    TEMP: join(profile, 'tmp'),
    TMP: join(profile, 'tmp'),
    XDG_CONFIG_HOME: join(profile, 'config'),
    XDG_DATA_HOME: join(profile, 'data'),
    XDG_STATE_HOME: join(profile, 'state'),
    XDG_CACHE_HOME: join(profile, 'cache'),
    OPENCODE_CONFIG_DIR: configDirectory,
    OPENCODE_CONFIG: configFile,
    OPENCODE_SERVER_PASSWORD: credentials.password,
  });
  if (personal) permittedEnvironment.OPENCODE_CONFIG_PROJECT_DISABLE = '1';
  return { env: permittedEnvironment, cwd: workspace };
}

function isRegularConfigSync(path) {
  const metadata = lstatSync(path);
  return metadata.isFile() && !metadata.isSymbolicLink();
}

async function verifyRuntimeConfig(root, personal, personalityFile) {
  const configDirectory = join(root, 'config', 'opencode');
  const configFile = personal
    ? join(configDirectory, 'opencode.json')
    : (await lstat(join(configDirectory, 'opencode.json')).catch(() => null))
      ? join(configDirectory, 'opencode.json')
      : join(configDirectory, 'opencode.jsonc');
  await assertRegularFile(configFile, 'Configuração OpenCode');
  if (personal) {
    await assertRegularFile(personalityFile, 'PERSONALITY.md', maximumInstructionBytes);
    const config = JSON.parse(await readFile(configFile, 'utf8'));
    if (config.instructions?.length !== 1 || config.instructions[0] !== personalityFile
      || config.default_agent !== 'normandy-personal'
      || config.plugins?.length !== 0
      || Object.keys(config.mcp?.servers ?? {}).length !== 0
      || config.permissions?.[0]?.effect !== 'deny'
      || config.agents?.['normandy-personal']?.permissions?.[0]?.effect !== 'deny') {
      throw new Error('A configuração do perfil pessoal não mantém personalidade e negação de ferramentas.');
    }
  }
  return configFile;
}

function spawnOpenCodeServer(executable, workspace, environment, username = 'opencode') {
  const credentials = { username, password: randomBytes(32).toString('hex') };
  const child = spawn(executable, ['serve', '--hostname', '127.0.0.1', '--port', '0', '--log-level', 'error'], {
    cwd: workspace,
    env: environment(credentials).env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stderr.on('data', () => {});
  return { child, credentials };
}

function startServer(executable, profile, workspace, personal) {
  return spawnOpenCodeServer(executable, workspace, (credentials) => migrationEnvironment(profile, workspace, credentials, personal));
}

function startLegacyInventoryServer(executable, profile, workspace, personal) {
  return spawnOpenCodeServer(executable, workspace, (credentials) => legacyInventoryEnvironment(profile, workspace, credentials, personal));
}

async function waitForServerPort(child, timeoutMs = 30_000) {
  return new Promise((resolvePort, reject) => {
    let output = '';
    let settled = false;
    const finish = (error, port) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout.off('data', onData);
      child.once('close', onUnexpectedClose);
      if (error) reject(error);
      else resolvePort(port);
    };
    const onUnexpectedClose = () => finish(new Error('O servidor OpenCode encerrou antes de anunciar sua porta local.'));
    const onData = (chunk) => {
      output = (output + chunk.toString('utf8')).slice(-16_384);
      const match = output.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (match) {
        const port = Number(match[1]);
        if (port > 0 && port <= 65_535) finish(null, port);
      }
    };
    const timer = setTimeout(() => finish(new Error('O servidor OpenCode não iniciou no tempo limite.')), timeoutMs);
    child.once('error', () => finish(new Error('Não foi possível iniciar o servidor OpenCode v2.')));
    child.once('close', onUnexpectedClose);
    child.stdout.on('data', onData);
  });
}

async function getJsonResponse(baseUrl, pathname, credentials, timeoutMs = 15_000) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    headers: { Authorization: `Basic ${Buffer.from(`${credentials.username}:${credentials.password}`).toString('base64')}` },
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  }).catch(() => {
    throw new Error('Falha de comunicação com o OpenCode local durante a validação da migração.');
  });
  if (!response.ok) throw new Error(`O OpenCode respondeu HTTP ${response.status} durante a validação da migração.`);
  try {
    return { body: await response.json(), headers: response.headers };
  } catch {
    throw new Error('O OpenCode retornou JSON inválido durante a validação da migração.');
  }
}

async function getJson(baseUrl, pathname, credentials, timeoutMs = 15_000) {
  return (await getJsonResponse(baseUrl, pathname, credentials, timeoutMs)).body;
}

async function stopServer(child) {
  if (child.exitCode === null && !child.killed) child.kill();
  await new Promise((resolveClose) => {
    if (child.exitCode !== null) resolveClose();
    else {
      const timer = setTimeout(resolveClose, 5_000);
      child.once('close', () => {
        clearTimeout(timer);
        resolveClose();
      });
    }
  });
}

async function legacySessionInventory(executable, profile, workspace, personal) {
  const { child, credentials } = startLegacyInventoryServer(executable, profile, workspace, personal);
  try {
    const port = await waitForServerPort(child);
    const response = await getJsonResponse(
      `http://127.0.0.1:${port}`,
      `/experimental/session?limit=${MAX_SESSION_INVENTORY}&archived=true`,
      credentials,
      60_000,
    );
    const inventory = normalizeSessionInventory(
      response.body,
      personal ? 'perfil pessoal OpenCode v1' : 'perfil de Projeto OpenCode v1',
      Boolean(response.headers.get('x-next-cursor')),
    );
    return inventory;
  } finally {
    await stopServer(child);
  }
}

async function migratedSessionInventory(baseUrl, credentials, personal) {
  const response = await getJsonResponse(
    baseUrl,
    `/api/session?limit=${MAX_SESSION_INVENTORY}&order=desc`,
    credentials,
    60_000,
  );
  const cursor = response.body?.cursor;
  const hasMore = cursor !== undefined && cursor !== null
    && (typeof cursor !== 'object' || Object.keys(cursor).length > 0);
  return normalizeSessionInventory(
    response.body?.data,
    personal ? 'perfil pessoal OpenCode v2' : 'perfil de Projeto OpenCode v2',
    hasMore,
  );
}

async function validateMigratedProfile(executable, profile, workspace, personal, personalityFile, expectedSessionInventory, skipSessionComparison = false, expectedPersonalSessionDirectory = null) {
  const runtimeConfigFile = await verifyRuntimeConfig(profile, personal, personalityFile);
  const { child, credentials } = startServer(executable, profile, workspace, personal);
  try {
    const port = await waitForServerPort(child);
    const baseUrl = `http://127.0.0.1:${port}`;
    await getJson(baseUrl, '/api/location', credentials);

    const deadline = Date.now() + migrationTimeoutMs;
    let migrationStatus;
    while (Date.now() < deadline) {
      const response = await getJson(baseUrl, '/api/experimental/migration/v1', credentials);
      migrationStatus = response.status;
      if (migrationStatus === 'completed') break;
      if (migrationStatus === 'error') throw new Error('A migração oficial v1→v2 falhou; origens foram preservadas.');
      if (!['required', 'running'].includes(migrationStatus)) {
        throw new Error('O OpenCode v2 retornou um estado de migração desconhecido.');
      }
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 500));
    }
    if (migrationStatus !== 'completed') throw new Error('A migração oficial v1→v2 excedeu o tempo limite.');

    const actualSessionInventory = await migratedSessionInventory(baseUrl, credentials, personal);
    let sessionComparison = { complete: false, reason: 'fixtures-synthetic-no-v1-inventory' };
    if (!skipSessionComparison) {
      try {
        sessionComparison = compareSessionInventories(
          expectedSessionInventory,
          actualSessionInventory,
          personal ? 'pessoal' : 'de Projeto',
          personal ? { requiredDirectory: expectedPersonalSessionDirectory ?? workspace } : { preserveDirectories: true },
        );
      } catch (error) {
        const inventoryDirectory = join(profile, 'migration-session-audit');
        await mkdir(inventoryDirectory, { recursive: false });
        await Promise.all([
          writeFile(join(inventoryDirectory, 'v1-session-inventory.json'), `${JSON.stringify(expectedSessionInventory, null, 2)}\n`, { flag: 'wx', mode: 0o600 }),
          writeFile(join(inventoryDirectory, 'v2-session-inventory.json'), `${JSON.stringify(actualSessionInventory, null, 2)}\n`, { flag: 'wx', mode: 0o600 }),
        ]);
        throw new Error(`${error.message} Inventários completos preservados em ${inventoryDirectory}.`);
      }
    }
    if (personal) {
      const encodedLocation = new URLSearchParams({ directory: workspace }).toString();
      const [configResponse, agentResponse] = await Promise.all([
        getJson(baseUrl, `/api/config?location%5Bdirectory%5D=${encodeURIComponent(workspace)}`, credentials),
        getJson(baseUrl, `/api/agent?${encodedLocation}`, credentials),
      ]);
      const effectiveConfiguration = JSON.parse(await readFile(runtimeConfigFile, 'utf8'));
      if (!confirmsPersonalRuntime(configResponse, agentResponse, personalityFile, effectiveConfiguration, runtimeConfigFile)) {
        const diagnostic = describePersonalRuntime(configResponse, agentResponse, personalityFile, effectiveConfiguration, runtimeConfigFile);
        throw new Error(`O OpenCode v2 não confirmou PERSONALITY.md e as permissões restritivas do perfil pessoal. Valores esperados/recebidos: ${JSON.stringify(diagnostic)}`);
      }
    }
    return { migrationStatus, sessionInventory: sessionComparison, personalInstructions: personal ? 'valid' : undefined };
  } finally {
    await stopServer(child);
  }
}

async function verifyV2Executable(executable) {
  const metadata = await lstat(executable).catch(() => null);
  if (!metadata?.isFile() || metadata.isSymbolicLink()) throw new Error('O executável v2 não é um arquivo regular.');
  const digest = await hashFile(executable);
  if (digest.toLowerCase() !== OPENCODE_V2_WINDOWS_X64_SHA256) {
    throw new Error('O SHA-256 do executável não corresponde ao OpenCode v2.2.5 Windows x64 oficial.');
  }
  const powershell = process.env.SystemRoot
    ? join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : 'powershell.exe';
  const escapedPath = executable.replaceAll("'", "''");
  const signatureQuery = `$signature = Get-AuthenticodeSignature -LiteralPath '${escapedPath}'; `
    + `if ($signature.Status -ne 'Valid') { exit 1 }; $signature.Status`;
  const signature = await execFile(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', signatureQuery], {
    windowsHide: true,
    timeout: 15_000,
    maxBuffer: 64 * 1024,
  }).catch(() => {
    throw new Error('A assinatura Authenticode do binário OpenCode v2.2.5 não pôde ser validada.');
  });
  if (signature.stdout.trim() !== 'Valid') {
    throw new Error('A assinatura Authenticode do binário OpenCode v2.2.5 não foi validada.');
  }
  const result = await execFile(executable, ['--version'], { windowsHide: true, timeout: 10_000 });
  if (result.stdout.trim() !== `opencode v${OPENCODE_V2_VERSION}`) {
    throw new Error('O executável validado não informou OpenCode v2.2.5.');
  }
}

async function verifyLegacyExecutable(executable) {
  const metadata = await lstat(executable).catch(() => null);
  if (!metadata?.isFile() || metadata.isSymbolicLink()) {
    throw new Error('O executável OpenCode v1.19.4 usado somente para inventariar a cópia precisa ser um arquivo regular.');
  }
  const result = await execFile(executable, ['--version'], { windowsHide: true, timeout: 10_000 })
    .catch(() => { throw new Error('Não foi possível verificar a versão do OpenCode v1.19.4 para inventariar a cópia.'); });
  if (result.stdout.trim() !== OPENCODE_V1_VERSION) {
    throw new Error('O inventário exige o OpenCode v1.19.4 que originou os dados; nenhuma cópia será migrada por outro runtime.');
  }
}

async function createProfileSkeleton(root, personal, personalityFile) {
  const directories = [
    'home', 'workspace', 'config/opencode', 'data/opencode', 'state/opencode',
    'cache/opencode', 'roaming', 'local', 'tmp', 'legacy-validation-config/opencode',
  ];
  directories.push('validation-config/opencode');
  for (const directory of directories) await mkdir(join(root, directory), { recursive: true });
  if (personal) {
    await writeFile(
      join(root, 'config', 'opencode', 'opencode.json'),
      `${JSON.stringify(buildPersonalConfiguration(personalityFile), null, 2)}\n`,
      { flag: 'wx', mode: 0o600 },
    );
  }
  await writeFile(
    join(root, 'validation-config', 'opencode', 'opencode.json'),
    `${JSON.stringify({ $schema: 'https://opencode.ai/config.json', plugins: [], mcp: { servers: {} } }, null, 2)}\n`,
    { flag: 'wx', mode: 0o600 },
  );
  await writeFile(
    join(root, 'legacy-validation-config', 'opencode', 'opencode.json'),
    `${JSON.stringify({ $schema: 'https://opencode.ai/config.json', plugins: [], mcp: { servers: {} } }, null, 2)}\n`,
    { flag: 'wx', mode: 0o600 },
  );
}

async function writeProfileMarker(root, personal) {
  const marker = {
    schemaVersion: 1,
    openCodeVersion: OPENCODE_V2_VERSION,
    personal,
    migration: 'offline-v1-v2-verified',
  };
  await writeFile(join(root, '.normandy-v2-profile.json'), `${JSON.stringify(marker)}\n`, {
    flag: 'wx',
    mode: 0o600,
  });
}

async function directoryExists(path) {
  const metadata = await lstat(path).catch(() => null);
  if (!metadata) return false;
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) throw new Error(`O perfil existente não é um diretório regular: ${path}`);
  return true;
}

function utcId(date = new Date()) {
  return date.toISOString().replace(/[-:.]/g, '').replace('T', '-').replace('Z', 'Z');
}

async function atomicActivate(profilesRoot, stagingRoot, backupRoot) {
  const archived = [];
  const activated = [];
  try {
    for (const name of ['project', 'personal']) {
      const existing = join(profilesRoot, name);
      if (await directoryExists(existing)) {
        const backup = join(backupRoot, name);
        await rename(existing, backup);
        archived.push({ original: existing, backup });
      }
    }
    await mkdir(profilesRoot, { recursive: true });
    for (const name of ['project', 'personal']) {
      const staged = join(stagingRoot, name);
      const destination = join(profilesRoot, name);
      if (await directoryExists(destination)) throw new Error(`O destino v2 já existe e não será sobrescrito: ${destination}`);
      await rename(staged, destination);
      activated.push({ destination, staged });
    }
  } catch (error) {
    for (const item of activated.reverse()) await rename(item.destination, item.staged).catch(() => undefined);
    for (const item of archived.reverse()) await rename(item.backup, item.original).catch(() => undefined);
    throw new Error(`Ativação atômica falhou; rollback automático tentado. Recupere dos diretórios mantidos. Motivo: ${error.message}`);
  }
  return { archived };
}

export async function planMigration(environment = process.env) {
  const paths = appPaths(environment);
  const [projectConfig, projectData, personalData, personalWorkspace, personalityMetadata] = await Promise.all([
    inventoryDirectory(paths.projectConfigSource),
    inventoryDirectory(paths.projectDataSource),
    inventoryDirectory(paths.personalDataSource),
    inventoryDirectory(paths.personalWorkspace),
    lstat(paths.personalityFile).catch(() => null),
  ]);
  if (!personalityMetadata?.isFile() || personalityMetadata.isSymbolicLink()
    || personalityMetadata.size > maximumInstructionBytes) {
    throw new Error('PERSONALITY.md precisa existir como arquivo regular de até 256 KiB antes da migração.');
  }
  const personalWorkspaceMetadata = await lstat(paths.personalWorkspace).catch(() => null);
  if (!personalWorkspaceMetadata?.isDirectory() || personalWorkspaceMetadata.isSymbolicLink()) {
    throw new Error('O workspace pessoal legado não está disponível como diretório regular.');
  }
  for (const marker of ['AGENTS.md', 'opencode.json', 'opencode.jsonc', '.opencode']) {
    if (existsSync(join(paths.personalWorkspace, marker))) {
      throw new Error('O workspace da Conversa livre contém instruções/configuração de Projeto; cópia bloqueada.');
    }
  }
  return {
    paths,
    sourceSummary: { projectConfig, projectData, personalData, personalWorkspace },
    existingProfiles: {
      root: await directoryExists(paths.v2Root),
      project: await directoryExists(join(paths.v2Root, 'project')),
      personal: await directoryExists(join(paths.v2Root, 'personal')),
    },
  };
}

async function prepareStagingProfiles(paths, sourceSummary, stagingRoot) {
  await mkdir(stagingRoot, { recursive: false });
  const projectRoot = join(stagingRoot, 'project');
  const personalRoot = join(stagingRoot, 'personal');
  await Promise.all([mkdir(projectRoot), mkdir(personalRoot)]);
  await Promise.all([
    createProfileSkeleton(projectRoot, false, paths.targetPersonalityFile),
    createProfileSkeleton(personalRoot, true, paths.targetPersonalityFile),
  ]);

  const projectConfig = await copyTreeVerified(paths.projectConfigSource, join(projectRoot, 'config', 'opencode'));
  const projectData = await copyTreeVerified(paths.projectDataSource, join(projectRoot, 'data', 'opencode'));
  const personalData = await copyTreeVerified(paths.personalDataSource, join(personalRoot, 'data', 'opencode'));
  const personalWorkspace = await copyTreeVerified(paths.personalWorkspace, join(personalRoot, 'workspace'));
  requireInventoryMatch(sourceSummary.projectConfig, projectConfig, 'configuração de Projeto');
  requireInventoryMatch(sourceSummary.projectData, projectData, 'dados de Projeto');
  requireInventoryMatch(sourceSummary.personalData, personalData, 'dados pessoais');
  requireInventoryMatch(sourceSummary.personalWorkspace, personalWorkspace, 'workspace pessoal');

  return { projectRoot, personalRoot, projectConfig, projectData, personalData, personalWorkspace };
}

async function writeRecoveryManifest(path, plan, copied, validation, archivedProfiles) {
  const manifest = {
    schemaVersion: 1,
    createdAtUtc: new Date().toISOString(),
    openCodeVersion: OPENCODE_V2_VERSION,
    originalSourcesPreserved: true,
    inferencePerformed: false,
    sources: {
      projectConfig: { path: plan.paths.projectConfigSource, ...copied.projectConfig },
      projectData: { path: plan.paths.projectDataSource, ...copied.projectData },
      personalData: { path: plan.paths.personalDataSource, ...copied.personalData },
      personalWorkspace: {
        sourcePath: plan.paths.personalWorkspace,
        targetPath: plan.paths.targetPersonalWorkspace,
        ...copied.targetPersonalWorkspace,
      },
      personalityFile: plan.paths.personalityFile,
      targetPersonalityFile: plan.paths.targetPersonalityFile,
      mirrorDirectoryPreservedInPlace: plan.paths.mirrorDirectory,
    },
    validation,
    archivedProfiles,
  };
  await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
}

async function prepareTargetPersonality(paths) {
  await assertRegularFile(paths.personalityFile, 'PERSONALITY.md', maximumInstructionBytes);
  const existing = await lstat(paths.targetPersonalityFile).catch(() => null);
  if (existing) {
    if (!existing.isFile() || existing.isSymbolicLink()
      || await hashFile(paths.personalityFile) !== await hashFile(paths.targetPersonalityFile)) {
      throw new Error('PERSONALITY.md já existe no destino com conteúdo diferente; não será sobrescrito.');
    }
    return false;
  }
  await mkdir(dirname(paths.targetPersonalityFile), { recursive: true });
  await copyFile(paths.personalityFile, paths.targetPersonalityFile, constants.COPYFILE_EXCL);
  if (await hashFile(paths.personalityFile) !== await hashFile(paths.targetPersonalityFile)) {
    await rm(paths.targetPersonalityFile, { force: true });
    throw new Error('A cópia de PERSONALITY.md para o perfil Desktop 2 falhou na verificação SHA-256.');
  }
  return true;
}

async function prepareTargetPersonalWorkspace(paths, expectedInventory) {
  if (normalizeSessionDirectory(paths.personalWorkspace) === normalizeSessionDirectory(paths.targetPersonalWorkspace)) {
    const inventory = await inventoryDirectory(paths.personalWorkspace);
    requireInventoryMatch(expectedInventory, inventory, 'workspace pessoal');
    return { path: paths.personalWorkspace, created: false, inventory };
  }
  const existing = await lstat(paths.targetPersonalWorkspace).catch(() => null);
  if (existing) {
    throw new Error('O workspace pessoal do Desktop 2 já existe; ele não será mesclado nem sobrescrito durante a migração.');
  }
  await mkdir(dirname(paths.targetPersonalWorkspace), { recursive: true });
  try {
    const inventory = await copyTreeVerified(paths.personalWorkspace, paths.targetPersonalWorkspace);
    requireInventoryMatch(expectedInventory, inventory, 'workspace pessoal');
    return { path: paths.targetPersonalWorkspace, created: true, inventory };
  } catch (error) {
    await rm(paths.targetPersonalWorkspace, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

export async function executeMigration(options = {}) {
  if (process.platform !== 'win32') throw new Error('A migração offline foi projetada somente para o Windows.');
  const environment = options.environment ?? process.env;
  const isolatedValidation = options.isolatedValidation === true
    && environment.USERPROFILE
    && resolve(environment.USERPROFILE) !== resolve(process.env.USERPROFILE ?? '');
  if (!isolatedValidation) await assertNoOpenCodeProcesses();
  const plan = await planMigration(environment);
  const executable = resolve(options.executable ?? join(repositoryRoot, '.opencode-v2.2.5', 'opencode.exe'));
  const legacyExecutable = resolve(options.legacyExecutable
    ?? process.env.NORMANDY_OPENCODE_V1_EXECUTABLE
    ?? join(process.env.APPDATA ?? '', 'npm', 'node_modules', 'opencode-ai', 'bin', 'opencode.exe'));
  const skipLegacySessionInventory = options.skipLegacySessionInventory === true;
  const requiredSnapshotObjectRelativePath = options.requiredSnapshotObjectRelativePath;
  if (!skipLegacySessionInventory && (typeof requiredSnapshotObjectRelativePath !== 'string' || !requiredSnapshotObjectRelativePath)) {
    throw new Error('Informe o objeto snapshot anteriormente ausente; a migração não pode ignorá-lo.');
  }
  await verifyV2Executable(executable);
  if (!skipLegacySessionInventory) await verifyLegacyExecutable(legacyExecutable);

  const migrationId = utcId();
  const stagingRoot = `${plan.paths.v2Root}.staging-${migrationId}`;
  const backupRoot = `${plan.paths.v2Root}.recovery-${migrationId}`;
  if (await directoryExists(stagingRoot) || await directoryExists(backupRoot)) {
    throw new Error('Já existe um diretório staging/backup com este identificador; nenhum dado foi alterado.');
  }
  let copied;
  let targetPersonalityCreated = false;
  let targetWorkspaceCreated = false;
  try {
    targetPersonalityCreated = await prepareTargetPersonality(plan.paths);
    const targetWorkspace = await prepareTargetPersonalWorkspace(plan.paths, plan.sourceSummary.personalWorkspace);
    targetWorkspaceCreated = targetWorkspace.created;
    copied = await prepareStagingProfiles(plan.paths, plan.sourceSummary, stagingRoot);
    copied.targetPersonalWorkspace = targetWorkspace.inventory;
    let legacySessionInventories;
    let snapshotObjectSha256;
    if (!skipLegacySessionInventory) {
      await assertNoOpenCodeProcesses();
      legacySessionInventories = {
        project: await legacySessionInventory(
          legacyExecutable,
          copied.projectRoot,
          join(copied.projectRoot, 'workspace'),
          false,
        ),
      personal: await legacySessionInventory(
        legacyExecutable,
        copied.personalRoot,
        join(copied.personalRoot, 'workspace'),
        true,
      ),
      };
      const personalLegacyWorkspace = normalizeSessionDirectory(plan.paths.personalWorkspace);
      const misplacedLegacySessions = legacySessionInventories.personal.ids
        .filter((id) => legacySessionInventories.personal.directories[id] !== personalLegacyWorkspace);
      if (misplacedLegacySessions.length > 0) {
        const auditDirectory = join(copied.personalRoot, 'migration-session-audit');
        await mkdir(auditDirectory, { recursive: false });
        await writeFile(join(auditDirectory, 'v1-session-inventory.json'), `${JSON.stringify(legacySessionInventories.personal, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
        throw new Error(`O OpenCode v1 associou ${misplacedLegacySessions.length} sessão(ões) pessoais a outro diretório; o inventário completo foi preservado no staging.`);
      }
      try {
        snapshotObjectSha256 = await verifySnapshotObjectCopies(
          plan.paths.projectDataSource,
          join(copied.projectRoot, 'data', 'opencode'),
          requiredSnapshotObjectRelativePath,
        );
      } catch (error) {
        const auditDirectory = join(copied.projectRoot, 'migration-session-audit');
        await mkdir(auditDirectory, { recursive: false });
        await Promise.all([
          writeFile(join(auditDirectory, 'v1-project-session-inventory.json'), `${JSON.stringify(legacySessionInventories.project, null, 2)}\n`, { flag: 'wx', mode: 0o600 }),
          writeFile(join(auditDirectory, 'v1-personal-session-inventory.json'), `${JSON.stringify(legacySessionInventories.personal, null, 2)}\n`, { flag: 'wx', mode: 0o600 }),
          writeFile(join(auditDirectory, 'missing-snapshot-object.json'), `${JSON.stringify({ relativePath: requiredSnapshotObjectRelativePath, verified: false, reason: error.message }, null, 2)}\n`, { flag: 'wx', mode: 0o600 }),
        ]);
        throw new Error(`${error.message} Inventários v1 completos preservados no staging; migração v2 não foi executada.`);
      }
      copied.requiredSnapshotObject = { relativePath: requiredSnapshotObjectRelativePath, sha256: snapshotObjectSha256 };
    }
    if (!isolatedValidation) await assertNoOpenCodeProcesses();
    const personalValidationWorkspace = normalizeSessionDirectory(targetWorkspace.path) === normalizeSessionDirectory(plan.paths.personalWorkspace)
      ? join(copied.personalRoot, 'workspace')
      : targetWorkspace.path;
    const validations = await Promise.allSettled([
      validateMigratedProfile(
        executable,
        copied.projectRoot,
        join(copied.projectRoot, 'workspace'),
        false,
        plan.paths.targetPersonalityFile,
        legacySessionInventories?.project,
        skipLegacySessionInventory,
      ),
      validateMigratedProfile(
        executable,
        copied.personalRoot,
        personalValidationWorkspace,
        true,
        plan.paths.targetPersonalityFile,
        legacySessionInventories?.personal,
        skipLegacySessionInventory,
        plan.paths.targetPersonalWorkspace,
      ),
    ]);
    const validationFailure = validations.find((item) => item.status === 'rejected');
    if (validationFailure?.status === 'rejected') throw validationFailure.reason;
    const projectValidation = validations[0].status === 'fulfilled' ? validations[0].value : undefined;
    const personalValidation = validations[1].status === 'fulfilled' ? validations[1].value : undefined;
    if (!projectValidation || !personalValidation) throw new Error('A validação de sessão não retornou os dois perfis esperados.');
    const validation = { project: projectValidation, personal: personalValidation };
    await Promise.all([
      writeProfileMarker(copied.projectRoot, false),
      writeProfileMarker(copied.personalRoot, true),
    ]);
    if (!isolatedValidation) await assertNoOpenCodeProcesses();
    await mkdir(backupRoot, { recursive: false });
    const archivedProfiles = ['project', 'personal']
      .filter((name) => plan.existingProfiles[name])
      .map((name) => ({
        previousProfilePath: join(plan.paths.v2Root, name),
        recoveryPath: join(backupRoot, name),
      }));
    const reportPath = join(backupRoot, 'migration-report.json');
    await writeRecoveryManifest(reportPath, plan, copied, validation, archivedProfiles);
    await atomicActivate(plan.paths.v2Root, stagingRoot, backupRoot);
    return {
      version: OPENCODE_V2_VERSION,
      activeProfiles: plan.paths.v2Root,
      recoveryBackup: backupRoot,
      migrationReport: reportPath,
      validation,
      sourceDataPreserved: true,
      requiredSnapshotObject: copied.requiredSnapshotObject ?? null,
    };
  } catch (error) {
    if (targetPersonalityCreated) await rm(plan.paths.targetPersonalityFile, { force: true }).catch(() => undefined);
    if (targetWorkspaceCreated) await rm(plan.paths.targetPersonalWorkspace, { recursive: true, force: true }).catch(() => undefined);
    // Keep the staging tree intact for forensic recovery; never remove a partial copy.
    throw new Error(`${error.message} Cópias temporárias preservadas em: ${stagingRoot}`);
  }
}

function printPlan(plan) {
  console.log('Plano de migração OpenCode 2.2.5 (sem escrita):');
  console.log(JSON.stringify({
    projectConfigSource: plan.paths.projectConfigSource,
    projectDataSource: plan.paths.projectDataSource,
    personalDataSource: plan.paths.personalDataSource,
    personalityFile: plan.paths.personalityFile,
    targetPersonalityFile: plan.paths.targetPersonalityFile,
    projectConfig: plan.sourceSummary.projectConfig,
    projectData: plan.sourceSummary.projectData,
    personalData: plan.sourceSummary.personalData,
    personalWorkspace: plan.sourceSummary.personalWorkspace,
    targetPersonalWorkspace: plan.paths.targetPersonalWorkspace,
    existingV2Profiles: plan.existingProfiles,
    mirrorPreservedInPlace: plan.paths.mirrorDirectory,
    writes: false,
  }, null, 2));
}

async function main(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log('Uso: npm.cmd run migrate:opencode-v2 -- [--plan|--execute --require-snapshot-object caminho-relativo] [--executable caminho] [--v1-executable caminho]');
    return;
  }
  const execute = argv.includes('--execute');
  const executableIndex = argv.indexOf('--executable');
  const executable = executableIndex >= 0 ? argv[executableIndex + 1] : undefined;
  if (executableIndex >= 0 && !executable) throw new Error('--executable requer um caminho.');
  const legacyExecutableIndex = argv.indexOf('--v1-executable');
  const legacyExecutable = legacyExecutableIndex >= 0 ? argv[legacyExecutableIndex + 1] : undefined;
  if (legacyExecutableIndex >= 0 && !legacyExecutable) throw new Error('--v1-executable requer um caminho.');
  const snapshotObjectIndex = argv.indexOf('--require-snapshot-object');
  const requiredSnapshotObjectRelativePath = snapshotObjectIndex >= 0 ? argv[snapshotObjectIndex + 1] : undefined;
  if (snapshotObjectIndex >= 0 && !requiredSnapshotObjectRelativePath) throw new Error('--require-snapshot-object requer um caminho relativo.');
  if (!execute) {
    printPlan(await planMigration());
    console.log('Nenhuma escrita foi feita. Para executar após fechar os aplicativos, acrescente --execute.');
    return;
  }
  if (!requiredSnapshotObjectRelativePath) {
    throw new Error('A migração exige --require-snapshot-object para não ignorar o ENOENT observado no armazenamento de snapshots.');
  }
  console.log('Validando processos e preparando cópias verificadas; as origens não serão alteradas.');
  const result = await executeMigration({ executable, legacyExecutable, requiredSnapshotObjectRelativePath });
  console.log(JSON.stringify(result, null, 2));
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`Migração não ativada: ${error.message}`);
    process.exitCode = 1;
  });
}
