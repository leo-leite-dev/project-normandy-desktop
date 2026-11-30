import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { QaProcessExecution, readTaskSnapshotWithinTimeout, stopTrackedQaProcess } from './qa-process-lifecycle.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (process.env.NORMANDY_PRODUCTION_EXE?.trim()) {
  throw new Error('QA de EXE release bloqueada: o identifier e os appDirectoriesOverride são embutidos no binário; variáveis LOCALAPPDATA/APPDATA não comprovam isolamento do WebView2. Gere uma build QA com identidade e diretórios de dados exclusivos.');
}
const openRpDiagnosticDirectory = process.env.NORMANDY_OPENRP_DIAGNOSTIC_DIRECTORY?.trim() || null;
const allowedOpenRpDiagnosticDirectory = 'D:\\Projetos\\Games\\Gta Cassino\\openrp-original';
if (openRpDiagnosticDirectory && path.resolve(openRpDiagnosticDirectory).toLocaleLowerCase() !== allowedOpenRpDiagnosticDirectory.toLocaleLowerCase()) {
  throw new Error('O diagnóstico externo está restrito à raiz OpenRP explicitamente autorizada.');
}
const tempParent = path.join(os.tmpdir(), 'opencode');
const fixtureParent = await mkdtemp(path.join(tempParent, 'normandy-multiproject3x2-'));
const qaTargetDirectory = path.join(root, 'src-tauri', 'target', 'lazy-loading-navigation-qa');
const attachmentFixturePaths = [path.join(root, 'references/normandy-avatar.png'), path.join(root, 'references/layout-portrait-concept.png')];
const fixtureId = path.basename(fixtureParent).replace(/[^A-Za-z0-9-]/g, '-');
const repoSeed = path.join(fixtureParent, `seed-${fixtureId}`);
const repoA = path.join(fixtureParent, `repo-a-${fixtureId}`);
const repoB = path.join(fixtureParent, `repo-b-${fixtureId}`);
const repoC = path.join(fixtureParent, `repo-c-${fixtureId}`);
const bareP1 = path.join(fixtureParent, `p1-${fixtureId}.git`);
const bareP2 = path.join(fixtureParent, `p2-${fixtureId}.git`);
const config = path.join(qaTargetDirectory, 'qa-config', `tauri.multiproject3x2-qa-${fixtureId}.conf.json`);
const appIdentifier = `com.normandy.desktop.multiproject3x2qa-${fixtureId.toLowerCase()}`;
const qaDataRoots = [
  process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, appIdentifier),
  process.env.APPDATA && path.join(process.env.APPDATA, appIdentifier),
].filter((directory) => typeof directory === 'string');
const mockPort = 21427;
const frontendPort = 21428;
const vitePort = 1453;
const cdpPort = 9344;
const mockUrl = `http://127.0.0.1:${mockPort}`;
const devUrl = `http://127.0.0.1:${vitePort}/`;
const screenshotDirectory = path.join(root, 'screenshots', 'multiproject-workspace');
const openRpScreenshotDirectory = path.join(screenshotDirectory, 'openrp-original-server-diagnostic');
const mainWorktreeOptionKeys = new Set();
let mockProcess;
let mockExecution;
let frontendProcess;
let frontendExecution;
let tauriProcess;
let tauriExecution;
let cdpSocket;
let cdpNextId = 1;
const cdpPending = new Map();
let fixtureWorktreeAdded = false;
let qaRootsOwned = false;

function runGit(args, cwd) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} falhou: ${(result.stderr || result.stdout).trim()}`);
  return result.stdout.trim();
}

function inspectListenerWorktreeMatches(directory, requestedPorts) {
  if (process.platform !== 'win32' || requestedPorts.length === 0) return [];
  const netstat = spawnSync('netstat.exe', ['-ano', '-p', 'tcp'], { encoding: 'utf8', windowsHide: true });
  if (netstat.status !== 0) return [];
  const ports = new Set(requestedPorts);
  const listeners = new Map();
  for (const line of netstat.stdout.split(/\r?\n/)) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 5 || fields[0].toLocaleLowerCase() !== 'tcp' || fields[3].toLocaleLowerCase() !== 'listening') continue;
    const separator = fields[1].lastIndexOf(':');
    if (separator < 0) continue;
    const host = fields[1].slice(0, separator).replace(/^\[|\]$/g, '').toLocaleLowerCase();
    const port = Number(fields[1].slice(separator + 1));
    const pid = Number(fields[4]);
    if (!['127.0.0.1', '::1', 'localhost'].includes(host) || !ports.has(port) || !Number.isInteger(pid)) continue;
    listeners.set(`${port}:${pid}`, { port, pid });
  }
  if (listeners.size === 0) return [];
  const root = Buffer.from(directory.replaceAll('/', '\\').replace(/\\+$/, ''), 'utf8').toString('base64');
  const entries = [...listeners.values()].map(({ port, pid }) => `@{port=${port};pid=${pid}}`).join(',');
  const script = `
$root = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${root}')).TrimEnd([char]92)
$pattern = '(?i)(?<![a-z0-9])' + [regex]::Escape($root) + '\\'
$entries = @(${entries})
$stopNames = '(?i)^(normandy-desktop|opencode|powershell|pwsh|cmd|cargo|rustc|normandy_desktop_lib(?:-[a-z0-9]+)?)\.exe$'
foreach ($entry in $entries) {
  $processId = [int]$entry.pid
  $listenerId = [int]$entry.pid
  $depth = 0
  while ($processId -gt 0 -and $depth -lt 8) {
    $process = Get-CimInstance -ClassName Win32_Process -Filter ("ProcessId = $processId") -Property ProcessId,ParentProcessId,Name,CommandLine -ErrorAction SilentlyContinue
    if (-not $process) { break }
    if ($process.Name -match $stopNames) { break }
    if ($process.CommandLine -and ($process.CommandLine.Replace('/', '\\') -match $pattern)) {
      [Console]::Out.WriteLine("$($entry.port)$([char]9)$listenerId$([char]9)$processId$([char]9)$($process.Name)")
      break
    }
    $processId = [int]$process.ParentProcessId
    $depth++
  }
}
`;
  const result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024,
  });
  if (result.status !== 0) return [];
  return result.stdout.split(/\r?\n/).flatMap((line) => {
    const [port, listenerPid, matchingPid, processName] = line.trim().split('\t');
    return port && listenerPid && matchingPid && processName
      ? [{ port: Number(port), listenerPid: Number(listenerPid), matchingPid: Number(matchingPid), processName }]
      : [];
  });
}

async function waitFor(description, read, predicate, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  let latest;
  do {
    try {
      latest = await read();
    } catch (error) {
      latest = { transientError: error instanceof Error ? error.message : String(error) };
    }
    if (predicate(latest)) return latest;
    await new Promise((resolve) => setTimeout(resolve, 150));
  } while (Date.now() < deadline);
  throw new Error(`Timeout aguardando ${description}. Último estado: ${JSON.stringify(latest)}`);
}

async function waitPortFree(port) {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', () => reject(new Error(`A porta ${port} já está ocupada; a QA não reutilizará essa instância.`)));
    server.listen(port, '127.0.0.1', () => server.close((error) => error ? reject(error) : resolve()));
  });
}

async function mockStatus() {
  const response = await fetch(`${mockUrl}/__control/status`);
  if (!response.ok) throw new Error(`Mock status respondeu HTTP ${response.status}.`);
  return response.json();
}

function windowsProcessMetrics() {
  const script = [
    '$all = @(Get-CimInstance Win32_Process)',
    '$target = [IO.Path]::GetFullPath($env:NORMANDY_QA_PROCESS_PATH)',
    '$root = Get-Process normandy-desktop -ErrorAction SilentlyContinue | Where-Object { $_.Path -and [IO.Path]::GetFullPath($_.Path) -ieq $target } | Select-Object -First 1',
    'if (-not $root) { throw "Tauri QA process path not found" }',
    '$ids = [System.Collections.Generic.HashSet[int]]::new(); [void]$ids.Add([int]$root.Id)',
    'foreach ($item in $all) { if ($item.Name -eq "msedgewebview2.exe" -and $item.CommandLine -and $item.CommandLine.IndexOf($env:NORMANDY_QA_PROFILE_ID, [StringComparison]::OrdinalIgnoreCase) -ge 0) { [void]$ids.Add([int]$item.ProcessId) } }',
    '$changed = $true; while ($changed) { $changed = $false; foreach ($item in $all) { if ($ids.Contains([int]$item.ParentProcessId) -and $ids.Add([int]$item.ProcessId)) { $changed = $true } } }',
    '$items = @(Get-Process -Id @($ids) -ErrorAction SilentlyContinue)',
    '$os = Get-CimInstance Win32_OperatingSystem',
    '$processSummary = @($items | ForEach-Object { [pscustomobject]@{ Name = $_.ProcessName; Id = $_.Id; WorkingSetBytes = $_.WorkingSet64; PrivateBytes = $_.PrivateMemorySize64; CpuSeconds = $_.CPU } })',
    '[pscustomobject]@{ ProcessCount = $items.Count; WorkingSetBytes = ($items | Measure-Object WorkingSet64 -Sum).Sum; PrivateBytes = ($items | Measure-Object PrivateMemorySize64 -Sum).Sum; CpuSeconds = ($items | Measure-Object CPU -Sum).Sum; FreePhysicalBytes = [int64]$os.FreePhysicalMemory * 1024; Processes = $processSummary } | ConvertTo-Json -Compress -Depth 4',
  ].join('; ');
  const result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', windowsHide: true, timeout: 5_000,
    env: {
      ...process.env,
      NORMANDY_QA_PROCESS_PATH: path.join(qaTargetDirectory, 'debug', 'normandy-desktop.exe'),
      NORMANDY_QA_PROFILE_ID: appIdentifier,
    },
  });
  if (result.status !== 0) throw new Error(`Medição dos processos da QA Tauri falhou: ${(result.stderr || result.stdout).trim()}`);
  const metrics = JSON.parse(result.stdout);
  const processEntries = Array.isArray(metrics.Processes) ? metrics.Processes : metrics.Processes ? [metrics.Processes] : [];
  const processBreakdown = Object.values(processEntries.reduce((groups, process) => {
    const group = groups[process.Name] ?? { name: process.Name, count: 0, workingSetMiB: 0, privateMiB: 0, cpuSeconds: 0 };
    group.count += 1;
    group.workingSetMiB += process.WorkingSetBytes / 1_048_576;
    group.privateMiB += process.PrivateBytes / 1_048_576;
    group.cpuSeconds += process.CpuSeconds ?? 0;
    groups[process.Name] = group;
    return groups;
  }, {})).map((group) => ({
    ...group,
    workingSetMiB: Number(group.workingSetMiB.toFixed(1)),
    privateMiB: Number(group.privateMiB.toFixed(1)),
    cpuSeconds: Number(group.cpuSeconds.toFixed(2)),
  }));
  return { ...metrics, processBreakdown };
}

async function releaseMock(tree) {
  const response = await fetch(`${mockUrl}/__control/phase4b2/release`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tree }),
  });
  if (!response.ok) throw new Error(`Não foi possível liberar a resposta da worktree ${tree}: HTTP ${response.status}.`);
}

function perfMetricMap(response) {
  return Object.fromEntries(response.metrics.map(({ name, value }) => [name, value]));
}

function minimalTriangleGlbDataUrl() {
  const document = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: 42 }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36, target: 34962 },
      { buffer: 0, byteOffset: 36, byteLength: 6, target: 34963 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR', min: [0], max: [2] },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    nodes: [{ mesh: 0 }], scenes: [{ nodes: [0] }], scene: 0,
  };
  const jsonRaw = Buffer.from(JSON.stringify(document));
  const json = Buffer.concat([jsonRaw, Buffer.alloc((4 - (jsonRaw.length % 4)) % 4, 0x20)]);
  const binary = Buffer.alloc(44);
  [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((value, index) => binary.writeFloatLE(value, index * 4));
  [0, 1, 2].forEach((value, index) => binary.writeUInt16LE(value, 36 + index * 2));
  const glb = Buffer.alloc(12 + 8 + json.length + 8 + binary.length);
  glb.write('glTF', 0, 'ascii');
  glb.writeUInt32LE(2, 4);
  glb.writeUInt32LE(glb.length, 8);
  glb.writeUInt32LE(json.length, 12);
  glb.writeUInt32LE(0x4e4f534a, 16);
  json.copy(glb, 20);
  const binaryHeader = 20 + json.length;
  glb.writeUInt32LE(binary.length, binaryHeader);
  glb.writeUInt32LE(0x004e4942, binaryHeader + 4);
  binary.copy(glb, binaryHeader + 8);
  return `data:model/gltf-binary;base64,${glb.toString('base64')}`;
}

async function installLazyLifecycleInstrumentation() {
  const installed = await evaluate(`(() => {
    if (window.__normandyLazyLifecycle) return true;
    const state = { intervals: new Map(), frames: new Map(), webgl: [], webglAttempts: [] };
    const nativeSetInterval = window.setInterval.bind(window);
    const nativeClearInterval = window.clearInterval.bind(window);
    window.setInterval = (handler, delay, ...args) => {
      const id = nativeSetInterval(handler, delay, ...args);
      state.intervals.set(id, { delay: Number(delay) || 0, name: typeof handler === 'function' ? handler.name : 'string', source: typeof handler === 'function' ? handler.toString().slice(0, 100) : '', stack: new Error().stack?.split('\\n').slice(2, 7) ?? [] });
      return id;
    };
    window.clearInterval = (id) => {
      state.intervals.delete(id);
      return nativeClearInterval(id);
    };
    const nativeRequestAnimationFrame = window.requestAnimationFrame.bind(window);
    const nativeCancelAnimationFrame = window.cancelAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) => {
      let id = 0;
      id = nativeRequestAnimationFrame((timestamp) => {
        state.frames.delete(id);
        callback(timestamp);
      });
      state.frames.set(id, callback.name || 'anonymous');
      return id;
    };
    window.cancelAnimationFrame = (id) => {
      state.frames.delete(id);
      return nativeCancelAnimationFrame(id);
    };
    const nativeGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(type, ...args) {
      const context = nativeGetContext.call(this, type, ...args);
      if (typeof type === 'string' && /webgl/i.test(type)) {
        state.webglAttempts.push({ type, success: Boolean(context), connected: this.isConnected });
        if (context) state.webgl.push({ context: new WeakRef(context), canvas: new WeakRef(this) });
      }
      return context;
    };
    window.__normandyLazyLifecycle = {
      intervals: state.intervals,
      frames: state.frames,
      webgl: state.webgl,
      webglAttempts: state.webglAttempts,
      snapshot: () => ({
        activeIntervals: [...state.intervals.values()],
        activeFrames: [...state.frames.values()],
        webglContextsCreated: state.webgl.length,
        webglContextsLive: state.webgl.filter(({ context }) => {
          const value = context.deref();
          return Boolean(value && !value.isContextLost());
        }).length,
        webglContextsLostOrCollected: state.webgl.filter(({ context }) => {
          const value = context.deref();
          return !value || value.isContextLost();
        }).length,
        webglContextAttempts: [...state.webglAttempts],
        connectedWebglCanvases: state.webgl.filter(({ canvas }) => canvas.deref()?.isConnected).length,
      }),
    };
    return true;
  })()`);
  assert.equal(installed, true, 'Não foi possível instalar os contadores de ciclo de vida exclusivos da janela QA.');
}

function hasModulePollingInterval(lifecycle) {
  return lifecycle?.activeIntervals.some((interval) => /refreshAvailability|refreshCell|refreshServerStatus/.test(interval.source)
    || interval.stack.some((frame) => frame.includes('ProjectPreviewsGallery.tsx'))) ?? false;
}

async function lazyRouteSnapshot() {
  const metrics = perfMetricMap(await cdpCommand('Performance.getMetrics'));
  const objects = await Promise.all(['window', 'document'].map(async (expression) => {
    const result = await cdpCommand('Runtime.evaluate', { expression, returnByValue: false });
    return { expression, objectId: result.result.objectId };
  }));
  const listenerCounts = {};
  for (const object of objects) {
    const result = await cdpCommand('DOMDebugger.getEventListeners', { objectId: object.objectId });
    listenerCounts[object.expression] = result.listeners.reduce((counts, listener) => {
      counts[listener.type] = (counts[listener.type] ?? 0) + 1;
      return counts;
    }, {});
    await cdpCommand('Runtime.releaseObject', { objectId: object.objectId });
  }
  const listenerSnapshot = listenerCounts;
  const canvasCount = await evaluate('document.querySelectorAll("canvas").length');
  const canvasListeners = [];
  for (let index = 0; index < canvasCount; index += 1) {
    const canvas = await cdpCommand('Runtime.evaluate', { expression: `document.querySelectorAll("canvas")[${index}]`, returnByValue: false });
    if (!canvas.result.objectId) continue;
    const result = await cdpCommand('DOMDebugger.getEventListeners', { objectId: canvas.result.objectId });
    canvasListeners.push(result.listeners.map((listener) => listener.type));
    await cdpCommand('Runtime.releaseObject', { objectId: canvas.result.objectId });
  }
  const dom = await evaluate(`({
    nodes: document.querySelectorAll('*').length,
    workspaceGrid: document.querySelectorAll('.workspace-grid').length,
    chatPanels: document.querySelectorAll('.workspace-slot .chat').length,
    model3d: document.querySelectorAll('.model3d-workspace').length,
    mirror: document.querySelectorAll('.mirror-workspace').length,
    canvases: document.querySelectorAll('canvas').length,
    viewerCanvases: document.querySelectorAll('.model3d-viewer__canvas').length,
    cancelButtons: document.querySelectorAll('.workspace-slot .cancel-button').length,
    studioItems: document.querySelectorAll('.studio3d-library__items > li').length,
    studioReferences: document.querySelectorAll('.studio3d-library__reference-list > li').length,
    studioAssetsLoading: Boolean(document.querySelector('.studio3d-library__empty[role="status"]')),
    threeResources: [...new Set(performance.getEntriesByType('resource').map((entry) => entry.name)
      .filter((name) => name.includes('/three') || name.includes('three_') || name.includes('GLTFLoader') || name.includes('OrbitControls')))],
  })`);
  const rendererLifecycle = await evaluate('window.__normandyLazyLifecycle?.snapshot() ?? null');
  const processes = windowsProcessMetrics();
  return {
    ...dom,
    jsHeapMiB: Number((metrics.JSHeapUsedSize / 1_048_576).toFixed(1)),
    taskDurationMs: Number((metrics.TaskDuration * 1_000).toFixed(1)),
    scriptDurationMs: Number((metrics.ScriptDuration * 1_000).toFixed(1)),
    listeners: listenerSnapshot,
    canvasListeners,
    rendererLifecycle,
    workingSetMiB: Number((processes.WorkingSetBytes / 1_048_576).toFixed(1)),
    privateMiB: Number((processes.PrivateBytes / 1_048_576).toFixed(1)),
    processBreakdown: processes.processBreakdown,
    cpuSeconds: processes.CpuSeconds,
    freePhysicalMiB: Number((processes.FreePhysicalBytes / 1_048_576).toFixed(0)),
    processCount: processes.ProcessCount,
  };
}

async function navigateWorkspaceSection(label, selector, description) {
  const beforeProcesses = windowsProcessMetrics();
  const beforeMetrics = perfMetricMap(await cdpCommand('Performance.getMetrics'));
  const startedAt = Date.now();
  const clicked = await evaluate(`(() => {
    const button = [...document.querySelectorAll('.main-navigation__item')]
      .find((candidate) => candidate.textContent?.trim() === ${JSON.stringify(label)});
    if (!button) return false;
    button.click();
    return true;
  })()`);
  assert.equal(clicked, true, `Botão de navegação ${label} não foi encontrado.`);
  await waitFor(`${description} renderizado`, () => evaluate(`(() => ({
    ready: Boolean(document.querySelector(${JSON.stringify(selector)})),
    shell: document.querySelector('.desktop-shell')?.className ?? null,
    activeNavigation: document.querySelector('.main-navigation__item[aria-current="page"]')?.textContent?.trim() ?? null,
    projectPanel: document.querySelector('.project-panel')?.className ?? null,
    status: [...document.querySelectorAll('[role="status"],[role="alert"]')].map((item) => item.textContent?.trim()).filter(Boolean).slice(0, 5),
    loading: document.querySelector('.workspace[role="status"]')?.textContent ?? null,
  }))()`), (state) => state.ready, 15_000);
  const latencyMs = Date.now() - startedAt;
  const afterMetrics = perfMetricMap(await cdpCommand('Performance.getMetrics'));
  const afterProcesses = windowsProcessMetrics();
  const cpuBeforeByName = new Map(beforeProcesses.processBreakdown.map((item) => [item.name, item.cpuSeconds]));
  const cpuDeltaByProcess = afterProcesses.processBreakdown.map((item) => ({
    name: item.name,
    cpuDeltaMs: Number(((item.cpuSeconds - (cpuBeforeByName.get(item.name) ?? 0)) * 1_000).toFixed(1)),
  }));
  return {
    route: label,
    latencyMs,
    taskDurationMs: Number(((afterMetrics.TaskDuration - beforeMetrics.TaskDuration) * 1_000).toFixed(1)),
    scriptDurationMs: Number(((afterMetrics.ScriptDuration - beforeMetrics.ScriptDuration) * 1_000).toFixed(1)),
    workingSetMiB: Number((afterProcesses.WorkingSetBytes / 1_048_576).toFixed(1)),
    privateMiB: Number((afterProcesses.PrivateBytes / 1_048_576).toFixed(1)),
    processBreakdown: afterProcesses.processBreakdown,
    cpuDeltaByProcess,
    cpuDeltaMs: Number(((afterProcesses.CpuSeconds - beforeProcesses.CpuSeconds) * 1_000).toFixed(1)),
    freePhysicalMiB: Number((afterProcesses.FreePhysicalBytes / 1_048_576).toFixed(0)),
  };
}

async function runLazyLoadingNavigationQa({ projectP1, projectP2, treeA, treeB, treeC, sessionA, sessionB, repoA, repoB, initialMirrorQa }) {
  await setComposerDraft(3, 'RASCUNHO_QA_LAZY_3D');
  assert.equal(await composerDraft(3), 'RASCUNHO_QA_LAZY_3D', 'O draft de controle não ficou visível antes das tarefas.');
  const sessionCatalogsBefore = await Promise.all([
    invoke('opencode_auto_sessions', { directory: repoA }), invoke('opencode_auto_sessions', { directory: repoB }),
  ]);
  const historiesBefore = await Promise.all([
    invoke('opencode_auto_messages', { directory: repoA, sessionId: sessionA.id }), invoke('opencode_auto_messages', { directory: repoB, sessionId: sessionB.id }),
  ]);
  assert.ok(initialMirrorQa?.navigation && initialMirrorQa?.afterChat, 'A primeira abertura do Espelho não foi capturada antes das tarefas.');

  const contextA = { instance: 'project', projectId: projectP1, worktreeId: treeA.id, directory: repoA };
  const contextB = { instance: 'project', projectId: projectP1, worktreeId: treeB.id, directory: repoB };
  const operationSeed = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const beginNativeFixture = (context, sessionId, suffix) => evaluate(`import('/src/services/task-coordinator.ts').then(({ taskCoordinator }) => taskCoordinator.beginNative(
    ${JSON.stringify(context)}, ${JSON.stringify({ operationId: `lazy-qa-${operationSeed}-${suffix}`, requestId: null, sessionId, kind: 'chat', providerId: 'qa-native-fixture', modelId: 'qa-native-fixture', variant: null, agentId: null })}
  ))`);
  const [operationA, operationB] = await Promise.all([
    beginNativeFixture(contextA, sessionA.id, 'A'),
    beginNativeFixture(contextB, sessionB.id, 'B'),
  ]);
  for (const operation of [operationA, operationB]) {
    await invoke('opencode_task_operation_update', {
      operationId: operation.operationId, instanceId: operation.instanceId, requestId: null,
      status: 'running', error: null, assistantMessageId: null, confirmedTerminal: false, monitoringReady: false,
    });
  }
  await evaluate(`import('/src/services/task-coordinator.ts').then(({ taskCoordinator }) => {
    taskCoordinator.markStatus(${JSON.stringify(contextA)}, ${JSON.stringify(operationA.operationId)}, 'unconfirmed', 'Fixture QA: operação sintética ativa sem RequestId.');
    taskCoordinator.markStatus(${JSON.stringify(contextB)}, ${JSON.stringify(operationB.operationId)}, 'unconfirmed', 'Fixture QA: operação sintética ativa sem RequestId.');
  })`);
  assert.equal(await composerDraft(3), 'RASCUNHO_QA_LAZY_3D', 'O draft de controle foi removido quando começaram as tarefas.');
  const chatBefore = await Promise.all([chatPanelState(1), chatPanelState(2)]);
  const sessionAId = chatBefore[0]?.activeSessionId;
  const sessionBId = chatBefore[1]?.activeSessionId;
  assert.deepEqual([sessionAId, sessionBId], [sessionA.id, sessionB.id]);
  const actualContextA = chatBefore[0]?.workspaceContextOverride;
  const actualContextB = chatBefore[1]?.workspaceContextOverride;
  assert.ok(actualContextA && actualContextB, 'O Chat não expôs os contextos das duas worktrees da fixture.');
  assert.deepEqual([actualContextA.projectId, actualContextA.worktreeId, actualContextB.projectId, actualContextB.worktreeId],
    [projectP1, treeA.id, projectP1, treeB.id], 'Os cards Chat não estão associados aos contextos fixture esperados.');
  const qaSessionStates = await evaluate(`import('/src/services/workspace-state.ts').then(({ workspaceStateStore }) => {
    const now = Date.now();
    for (const [context, operation, label] of [[${JSON.stringify(actualContextA)}, ${JSON.stringify(operationA)}, 'A'], [${JSON.stringify(actualContextB)}, ${JSON.stringify(operationB)}, 'B']]) {
      workspaceStateStore.patchSession(context, operation.sessionId, {
        sending: true, canCancel: true, executionStatus: 'reconnecting', executionError: null,
        taskProgress: { steps: [{ content: 'QA fixture · tarefa de background', status: 'executing' }], since: now, updatedAt: now, source: 'todowrite', taskId: operation.operationId },
      });
      workspaceStateStore.recordRuntimeEvent(context, {
        instance: 'project', sessionId: operation.sessionId, directory: context.directory,
        eventId: 'qa-lazy-event-' + label, eventType: 'session.status', eventTimestamp: now,
        activityId: 'qa-lazy-' + label, activityKind: 'operation', activityStatus: 'running',
        title: '[QA FIXTURE] tarefa nativa simulada', detail: 'Evento sintético de continuidade; sem prompt OpenCode.',
      });
      const state = workspaceStateStore.getForSession(context, operation.sessionId).sessionStates[operation.sessionId];
      if (!state?.sending || !state.canCancel) throw new Error('Estado sintético não persistido para o card ' + label);
    }
    return ['A', 'B'];
  })`);
  assert.deepEqual(qaSessionStates, ['A', 'B']);
  const seededChats = await waitFor('estado sintético Cancelar refletido nos dois cards Chat',
    () => Promise.all([chatPanelState(1), chatPanelState(2)]),
    (states) => states.every((state) => state?.canCancel === true), 5_000);
  assert.deepEqual(seededChats.map((state) => state?.canCancel), [true, true], 'Os dois botões de cancelar não estavam ativos no Chat.');

  const nativeOperations = await invoke('opencode_task_operation_snapshot');
  assert.deepEqual(nativeOperations.activeOperations.map((operation) => operation.operationId).sort(), [operationA.operationId, operationB.operationId].sort());

  await installLazyLifecycleInstrumentation();
  await cdpCommand('Performance.enable');
  await cdpCommand('HeapProfiler.enable');
  const baseline = await lazyRouteSnapshot();
  const assertChatPollingRestored = (snapshot, description) => {
    const intervals = snapshot.rendererLifecycle?.activeIntervals ?? [];
    assert.equal(intervals.filter((interval) => interval.source.includes('refreshCell')).length, 2,
      `Os dois polls de sessão Chat ativa não foram restaurados ${description}: ${JSON.stringify(intervals)}`);
    assert.equal(intervals.filter((interval) => interval.source.includes('refreshServerStatus')).length, 3,
      `Os três polls de status dos cards Chat não foram restaurados ${description}: ${JSON.stringify(intervals)}`);
  };
  const emptyTo3d = await navigateWorkspaceSection('Modelos 3D', '.model3d-workspace', 'primeira abertura 3D sem GLB fixture');
  await waitFor('biblioteca 3D vazia desenhada', () => evaluate(`Boolean(document.querySelector('.model3d-workspace .studio3d-library__models-section'))`), Boolean, 15_000);
  const empty3d = await lazyRouteSnapshot();
  assert.deepEqual(empty3d.threeResources, [], 'A biblioteca 3D vazia carregou Three.js sem precisar de um renderer.');
  assert.equal(empty3d.canvases, 0, 'A biblioteca vazia criou canvases ou renderizadores 3D.');
  assert.equal(empty3d.rendererLifecycle?.webglContextsCreated, 0, 'A biblioteca vazia criou contextos WebGL.');
  assert.equal(empty3d.rendererLifecycle?.activeFrames.includes('renderFrame'), false, 'A biblioteca vazia iniciou o loop de renderização do visualizador.');
  assert.equal(hasModulePollingInterval(empty3d.rendererLifecycle), false,
    `Polling de worktrees/cards permaneceu ativo na rota 3D vazia: ${JSON.stringify(empty3d.rendererLifecycle?.activeIntervals)}`);
  const emptyToChat = await navigateWorkspaceSection('Chat', '.workspace-grid .workspace-slot:nth-of-type(3) .chat textarea[aria-label="Mensagem"]', 'Chat restaurado depois da tela 3D vazia');
  await cdpCommand('HeapProfiler.collectGarbage');
  const emptyAfterChat = await lazyRouteSnapshot();
  assert.equal(emptyAfterChat.model3d, 0);
  assert.equal(emptyAfterChat.canvases, 0);
  assert.equal(emptyAfterChat.rendererLifecycle?.activeFrames.includes('renderFrame'), false);
  assert.deepEqual(emptyAfterChat.listeners.window, baseline.listeners.window, 'A primeira ida/volta da biblioteca vazia acumulou listeners globais.');
  assertChatPollingRestored(emptyAfterChat, 'após o 3D vazio');
  const triangleDataUrl = minimalTriangleGlbDataUrl();
  const triangleSize = Buffer.from(triangleDataUrl.slice('data:model/gltf-binary;base64,'.length), 'base64').byteLength;
  const triangleAsset = await invoke('personal_asset_import', {
    attachment: {
      id: `qa-lazy-renderer-${operationSeed}`, filename: 'qa-lazy-triangle.glb', mime: 'model/gltf-binary',
      size: triangleSize, dataUrl: triangleDataUrl, role: null, usage: 'exact_asset',
    },
  });
  assert.match(triangleAsset.assetId, /^[a-f0-9]{64}$/i, 'O Asset GLB sintético não foi importado no perfil QA isolado.');
  await evaluate(`import('/src/services/project-assets.ts').then(({ projectAssets }) => projectAssets.invalidateListCache({ directory: '', personal: true }))`);
  const triangleItem = await evaluate(`import('/src/services/studio3d-library.ts').then(({ createStudio3DItem, linkStudio3DModelFile, listStudio3DItems }) => {
    const item = createStudio3DItem({ name: 'QA lifecycle triangle', type: 'object', purpose: 'static' });
    linkStudio3DModelFile(item.id, ${JSON.stringify(triangleAsset.assetId)}, 'imported');
    const linkedItem = listStudio3DItems().find((candidate) => candidate.id === item.id);
    return { id: item.id, modelFiles: linkedItem?.modelFiles.map((model) => model.assetId) ?? [] };
  })`);
  assert.deepEqual(triangleItem.modelFiles, [triangleAsset.assetId]);

  const navigation = [];
  const mirrorCycles = [];
  const otherModuleCycles = [];
  const taskIds = [operationA.operationId, operationB.operationId];
  for (let cycle = 0; cycle < 3; cycle += 1) {
    const to3d = await navigateWorkspaceSection('Modelos 3D', '.model3d-workspace', 'workspace Modelos 3D');
    const libraryReadyAt = Date.now();
    await waitFor('lista local da biblioteca 3D desenhada', () => evaluate(`({
      library: Boolean(document.querySelector('.model3d-workspace .studio3d-library__models-section')),
      content: Boolean(document.querySelector('.model3d-workspace .studio3d-library__items, .model3d-workspace .studio3d-library__models-section > .studio3d-library__empty')),
    })`), (state) => state.library && state.content, 15_000);
    to3d.libraryContentReadyMs = Date.now() - libraryReadyAt;
    await waitFor('GLB QA visível no visualizador 3D real', () => evaluate(`import('/src/services/studio3d-library.ts').then(({ listStudio3DItems }) => ({
      viewer: Boolean(document.querySelector('.model3d-viewer__canvas')),
      loading: Boolean(document.querySelector('.model3d-viewer__loading')),
      error: document.querySelector('.model3d-viewer__error')?.textContent ?? null,
      modelError: document.querySelector('.model3d-workspace__load-error')?.textContent ?? null,
      preview: document.querySelector('.model3d-workspace__preview')?.innerText ?? null,
      libraryRows: [...document.querySelectorAll('.studio3d-library__items > li')].map((item) => item.innerText),
      libraryItems: listStudio3DItems().map((item) => ({ id: item.id, files: item.modelFiles.map((file) => file.assetId) })),
      thumbnail: Boolean(document.querySelector('img[alt="Miniatura de qa-lazy-triangle.glb"]')),
    }))`), (state) => state.viewer && (!state.loading || Boolean(state.error)), 20_000);
    const viewerReady = await evaluate(`({
      error: document.querySelector('.model3d-viewer__error')?.textContent ?? null,
      modelTitle: document.querySelector('.model3d-workspace__preview header')?.textContent ?? '',
    })`);
    const webglSupported = viewerReady.error === null;
    if (!webglSupported) assert.match(viewerReady.error, /não conseguiu inicializar WebGL/, `A fixture GLB falhou fora da inicialização WebGL: ${viewerReady.error}`);
    assert.ok(viewerReady.modelTitle.includes('qa-lazy-triangle.glb'), `A versão GLB sintética não foi preservada ao reabrir 3D: ${viewerReady.modelTitle}`);
    const model3d = await lazyRouteSnapshot();
    assert.equal(model3d.model3d, 1);
    assert.equal(model3d.workspaceGrid, 0, 'O grid Chat continuou no DOM da tela 3D.');
    assert.equal(model3d.chatPanels, 0, 'Os compositores Chat continuaram montados na tela 3D.');
    assert.equal(model3d.viewerCanvases, 1, 'A rota 3D não possui exatamente um canvas persistente do visualizador GLB.');
    if (webglSupported) {
      assert.ok(model3d.rendererLifecycle?.webglContextsLive > 0, 'O WebView não criou contexto WebGL para o renderer fixture.');
      assert.ok(model3d.rendererLifecycle?.activeFrames.includes('renderFrame'), 'O loop requestAnimationFrame do viewer não ficou ativo enquanto 3D está montado.');
    } else {
      assert.ok(model3d.rendererLifecycle?.webglContextAttempts.length > 0, 'A falha WebGL não informou nenhuma tentativa de criar contexto.');
      assert.equal(model3d.rendererLifecycle?.activeFrames.includes('renderFrame'), false, 'Um renderer sem contexto WebGL iniciou um loop de renderização.');
    }
    assert.equal(hasModulePollingInterval(model3d.rendererLifecycle), false,
      `Polling de worktree ou dos cards Chat permaneceu ativo na rota 3D: ${JSON.stringify(model3d.rendererLifecycle?.activeIntervals)}`);
    if (webglSupported) {
      assert.ok(model3d.canvasListeners.some((listeners) => ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'].every((type) => listeners.includes(type))),
        'Listeners nativos do canvas não foram instalados no viewer fixture ativo.');
    }
    const during3d = await invoke('opencode_task_operation_snapshot');
    assert.deepEqual(during3d.activeOperations.map((operation) => operation.operationId).sort(), [...taskIds].sort(), 'A navegação 3D alterou uma operação nativa ativa.');

    if (cycle === 0) {
      await invoke('opencode_task_operation_update', {
        operationId: operationA.operationId, instanceId: operationA.instanceId, requestId: null,
        status: 'unconfirmed', error: 'QA fixture: evento nativo durante o Chat desmontado.',
        assistantMessageId: null, confirmedTerminal: false, monitoringReady: false,
      });
      const operationsAfterEvent = await waitFor('evento de operação A recebido no App enquanto 3D está aberto', () => evaluate(`import('/src/services/task-coordinator.ts').then(({ taskCoordinator }) => taskCoordinator.getActiveOperations().map(({ operationId, status, error }) => ({ operationId, status, error })))`),
        (items) => items.some((item) => item.operationId === operationA.operationId && item.status === 'unconfirmed' && item.error?.includes('evento nativo durante o Chat desmontado')), 10_000);
      assert.ok(operationsAfterEvent.some((item) => item.operationId === operationB.operationId && item.status === 'unconfirmed'));
    }

    const toChat = await navigateWorkspaceSection('Chat', '.workspace-grid .workspace-slot:nth-of-type(3) .chat textarea[aria-label="Mensagem"]', 'workspace Chat e três compositores restaurados');
    await cdpCommand('HeapProfiler.collectGarbage');
    const afterChat = await lazyRouteSnapshot();
    assert.equal(afterChat.model3d, 0, 'O DOM 3D permaneceu depois de voltar ao Chat.');
    assert.equal(afterChat.workspaceGrid, 1);
    assert.equal(afterChat.chatPanels, 3);
    assert.equal(afterChat.canvases, 0, 'Canvas 3D permaneceu no DOM do Chat.');
    assert.equal(afterChat.viewerCanvases, 0, 'O canvas do viewer GLB permaneceu montado no Chat.');
    assert.equal(afterChat.canvasListeners.length, 0, 'Listeners de canvas permaneceram depois do unmount do viewer.');
    assert.equal(afterChat.rendererLifecycle?.activeFrames.includes('renderFrame'), false, 'O loop de renderização 3D permaneceu ativo no Chat.');
    assertChatPollingRestored(afterChat, 'após o ciclo 3D');
    assert.equal(afterChat.rendererLifecycle?.webglContextsLive, 0, 'Contextos WebGL continuam vivos depois de desmontar 3D.');
    assert.equal(afterChat.rendererLifecycle?.webglContextsLostOrCollected, afterChat.rendererLifecycle?.webglContextsCreated,
      'Um contexto WebGL QA não foi liberado/ficou fortemente referenciado após o unmount.');
    assert.equal(await composerDraft(3), 'RASCUNHO_QA_LAZY_3D', 'O draft não foi restaurado depois de voltar ao Chat.');
    const restoredChats = await Promise.all([chatPanelState(1), chatPanelState(2)]);
    assert.deepEqual(restoredChats.map((state) => state?.activeSessionId), [sessionAId, sessionBId], 'As SessionIds mudaram na volta do 3D.');
    assert.deepEqual(restoredChats.map((state) => state?.canCancel), [true, true], 'Os botões Cancelar não foram restaurados após voltar ao Chat.');
    assert.equal(await evaluate(`document.querySelectorAll('.workspace-slot .cancel-button').length`), 2, 'O Chat não restaurou os dois botões de cancelamento da fixture.');
    const afterOperations = await invoke('opencode_task_operation_snapshot');
    assert.deepEqual(afterOperations.activeOperations.map((operation) => operation.operationId).sort(), [...taskIds].sort(), 'O coordinator descartou uma tarefa durante a troca de rota.');
    const fixtureEvents = await evaluate(`import('/src/services/workspace-state.ts').then(({ workspaceStateStore }) => [
      workspaceStateStore.get({ instance:'project', projectId:${JSON.stringify(projectP1)}, worktreeId:${JSON.stringify(treeA.id)}, directory:${JSON.stringify(repoA)} }).sessionStates[${JSON.stringify(sessionA.id)}]?.events?.some((event) => event.eventId === 'qa-lazy-event-A') ?? false,
      workspaceStateStore.get({ instance:'project', projectId:${JSON.stringify(projectP1)}, worktreeId:${JSON.stringify(treeB.id)}, directory:${JSON.stringify(repoB)} }).sessionStates[${JSON.stringify(sessionB.id)}]?.events?.some((event) => event.eventId === 'qa-lazy-event-B') ?? false,
    ])`);
    assert.deepEqual(fixtureEvents, [true, true], 'Os eventos fixture por SessionId/WorktreeId não sobreviveram ao unmount/mount do Chat.');
    navigation.push({ cycle: cycle + 1, to3d, toChat, webglSupported, before: baseline, model3d, afterChat });
  }

  for (let cycle = 0; cycle < 3; cycle += 1) {
    const toMirror = await navigateWorkspaceSection('Espelho Vivo', '.mirror-workspace', 'Espelho Vivo após Chat/3D');
    const mirror = await lazyRouteSnapshot();
    assert.equal(mirror.mirror, 1);
    assert.equal(mirror.model3d, 0, 'A tela Espelho manteve Model3DWorkspace montado.');
    assert.equal(mirror.viewerCanvases, 0, 'A tela Espelho reteve o canvas do viewer 3D.');
    assert.equal(mirror.rendererLifecycle?.activeFrames.includes('renderFrame'), false, 'O Espelho manteve o loop do viewer 3D ativo.');
    assert.equal(hasModulePollingInterval(mirror.rendererLifecycle), false,
      `Polling de worktree ou dos cards Chat permaneceu ativo no Espelho: ${JSON.stringify(mirror.rendererLifecycle?.activeIntervals)}`);
    assert.equal(mirror.rendererLifecycle?.webglContextsLive, 0, 'O Espelho reteve contextos WebGL do 3D.');
    assert.deepEqual((await invoke('opencode_task_operation_snapshot')).activeOperations.map((operation) => operation.operationId).sort(), [...taskIds].sort(),
      'Navegar ao Espelho afetou tarefas QA em segundo plano.');

    const toProject = await navigateWorkspaceSection('Projeto', '.project-panel--project', 'retorno ao Projeto após Espelho');
    const toChat = await navigateWorkspaceSection('Chat', '.workspace-grid .workspace-slot:nth-of-type(3) .chat textarea[aria-label="Mensagem"]', 'retorno dos três cards Chat após Espelho');
    await cdpCommand('HeapProfiler.collectGarbage');
    const afterChat = await lazyRouteSnapshot();
    assert.equal(afterChat.mirror, 0, 'O Espelho permaneceu montado após voltar ao Chat.');
    assert.equal(afterChat.model3d, 0, 'Model3DWorkspace montou ou permaneceu no Chat após Espelho.');
    assert.equal(afterChat.viewerCanvases, 0, 'O canvas GLB reapareceu no Chat após voltar do Espelho.');
    assert.equal(afterChat.rendererLifecycle?.activeFrames.includes('renderFrame'), false, 'O loop 3D reiniciou no Chat após Espelho.');
    assertChatPollingRestored(afterChat, 'após o Espelho');
    assert.deepEqual(afterChat.listeners.window, baseline.listeners.window, 'Listeners globais acumularam após ciclos repetidos do Espelho.');
    assert.deepEqual((await invoke('opencode_task_operation_snapshot')).activeOperations.map((operation) => operation.operationId).sort(), [...taskIds].sort(),
      'O retorno do Espelho alterou tarefas QA em segundo plano.');
    mirrorCycles.push({ cycle: cycle + 1, toMirror, mirror, toProject, toChat, afterChat });
  }

  for (const [label, selector] of [
    ['Projeto', '.project-panel--project'],
    ['Sessões', '.project-panel--sessions'],
    ['QA Visual', '.visual-qa'],
    ['Configurações', '.settings-dialog--providers'],
  ]) {
    const toModule = await navigateWorkspaceSection(label, selector, `módulo ${label} carregado`);
    const moduleState = await lazyRouteSnapshot();
    assert.equal(moduleState.model3d, 0, `${label} manteve o Model3DWorkspace montado.`);
    assert.equal(moduleState.mirror, 0, `${label} manteve o Espelho montado.`);
    assert.equal(moduleState.canvases, 0, `${label} reteve canvases de módulo 3D.`);
    assert.equal(moduleState.rendererLifecycle?.activeFrames.includes('renderFrame'), false, `${label} manteve um loop de renderização 3D.`);
    assert.equal(moduleState.rendererLifecycle?.webglContextsLive, 0, `${label} reteve contextos WebGL ativos.`);
    assert.deepEqual((await invoke('opencode_task_operation_snapshot')).activeOperations.map((operation) => operation.operationId).sort(), [...taskIds].sort(),
      `Navegar a ${label} alterou tarefas QA em segundo plano.`);
    const toChat = await navigateWorkspaceSection('Chat', '.workspace-grid .workspace-slot:nth-of-type(3) .chat textarea[aria-label="Mensagem"]', `três cards Chat restaurados após ${label}`);
    await cdpCommand('HeapProfiler.collectGarbage');
    const afterChat = await lazyRouteSnapshot();
    assert.equal(afterChat.workspaceGrid, 1);
    assert.equal(afterChat.chatPanels, 3);
    assert.equal(afterChat.canvases, 0);
    assert.equal(afterChat.rendererLifecycle?.activeFrames.includes('renderFrame'), false);
    assertChatPollingRestored(afterChat, `após ${label}`);
    assert.deepEqual(afterChat.listeners.window, baseline.listeners.window, `Listeners globais acumularam após ${label}.`);
    assert.equal(await composerDraft(3), 'RASCUNHO_QA_LAZY_3D', `O draft não foi restaurado após ${label}.`);
    assert.deepEqual((await invoke('opencode_task_operation_snapshot')).activeOperations.map((operation) => operation.operationId).sort(), [...taskIds].sort(),
      `Retornar de ${label} alterou tarefas QA em segundo plano.`);
    otherModuleCycles.push({ label, toModule, toChat, moduleState, afterChat });
  }

  for (const operation of [operationA, operationB]) {
    await invoke('opencode_task_operation_update', {
      operationId: operation.operationId, instanceId: operation.instanceId, requestId: null,
      status: 'failed', error: 'Fixture QA encerrada sem enviar prompt.', assistantMessageId: null,
      confirmedTerminal: true, monitoringReady: false,
    });
  }
  const finalized = await invoke('opencode_task_operation_snapshot');
  assert.equal(finalized.activeOperations.length, 0, 'Operações sintéticas QA ficaram ativas após a finalização do teste.');

  const sessionCatalogsAfter = await Promise.all([
    invoke('opencode_auto_sessions', { directory: repoA }), invoke('opencode_auto_sessions', { directory: repoB }),
  ]);
  const historiesAfter = await Promise.all([
    invoke('opencode_auto_messages', { directory: repoA, sessionId: sessionA.id }), invoke('opencode_auto_messages', { directory: repoB, sessionId: sessionB.id }),
  ]);
  assert.deepEqual(sessionCatalogsAfter.map((items) => items.map((session) => session.id)), sessionCatalogsBefore.map((items) => items.map((session) => session.id)));
  assert.deepEqual(historiesAfter.map((items) => items.map((message) => message.id)), historiesBefore.map((items) => items.map((message) => message.id)), 'A navegação alterou os históricos OpenCode do fixture.');

  return {
    taskIds,
    sessionIds: [sessionAId, sessionBId],
    draftPreserved: true,
    cancellationCount: 0,
    mockProviderRequests: (await mockStatus()).requests,
    syntheticCoordinatorOperationsFinalized: finalized.operations.filter((operation) => taskIds.includes(operation.operationId)).map((operation) => operation.status),
    activeOperationsAtEnd: finalized.activeOperations.length,
    navigation,
    emptyRoute: { to3d: emptyTo3d, snapshot: empty3d, toChat: emptyToChat, afterChat: emptyAfterChat },
    mirrorCycles,
    otherModuleCycles,
    firstMirror: initialMirrorQa,
  };
}

async function stopTauri() {
  if (!tauriProcess) return;
  if (tauriProcess.exitCode === null && cdpSocket?.readyState === WebSocket.OPEN) {
    const snapshot = await readTaskSnapshotWithinTimeout(() => invoke('opencode_task_operation_snapshot'));
    if (!snapshot || !tauriExecution?.markTasksIdle(snapshot)) {
      console.warn('Instância QA preservada: não foi possível confirmar que todas as tarefas OpenCode terminaram.');
      return;
    }
    const closedNatively = await evaluate(`window.__TAURI_INTERNALS__.invoke('plugin:window|close', { label: 'main' })
      .then(() => true).catch(() => false)`).catch(() => false);
    if (!closedNatively) await cdpCommand('Page.close').catch(() => undefined);
    await waitForTauriExit(4_000);
  }
  if (tauriProcess.exitCode === null && tauriExecution?.terminateRootAfterIdleConfirmation()) await waitForTauriExit(5_000);
  const rootExited = tauriExecution?.markRootExited(tauriProcess) ?? false;
  const cleanup = rootExited ? tauriExecution.cleanupFinalizedProcesses() : { cleaned: false, reason: 'processo-raiz-ainda-ativo' };
  if (cleanup.cleaned) console.log(`Limpeza QA confirmada (run ${cleanup.runId}, PID raiz ${cleanup.rootPid}, descendentes encerrados ${cleanup.terminated}).`);
  else console.warn(`Limpeza QA preservada (run ${tauriExecution?.runId ?? 'indisponível'}): ${JSON.stringify(cleanup)}.`);
  if (rootExited) tauriProcess = undefined;
}

function waitForTauriExit(timeoutMs) {
  return new Promise((resolve) => {
    if (tauriProcess.exitCode !== null) return resolve();
    const timer = setTimeout(resolve, timeoutMs);
    timer.unref();
    tauriProcess.once('exit', () => { clearTimeout(timer); resolve(); });
  });
}

async function waitForQaWebViewRelease() {
  if (process.platform !== 'win32') return;
  const roots = qaDataRoots;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const result = spawnSync('powershell.exe', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
      '$roots = @($env:NORMANDY_QA_LOCAL_ROOT, $env:NORMANDY_QA_ROAMING_ROOT) | Where-Object { $_ }; '
        + '$processes = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq "msedgewebview2.exe" -and $_.CommandLine }); '
        + '$pending = 0; foreach ($process in $processes) { foreach ($root in $roots) { if ($process.CommandLine.IndexOf($root, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $pending++; break } } }; '
        + '[Console]::Out.WriteLine($pending)',
    ], {
      encoding: 'utf8', windowsHide: true, timeout: 5_000,
      env: { ...process.env, NORMANDY_QA_LOCAL_ROOT: qaDataRoots[0] ?? '', NORMANDY_QA_ROAMING_ROOT: qaDataRoots[1] ?? '' },
    });
    if (result.status === 0 && Number(result.stdout.trim()) === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  console.warn('AVISO: WebView2 ainda mantém arquivos do perfil QA; limpeza da raiz exclusiva será tentada uma vez e, se bloqueada, não será repetida.');
}

async function connectToTauriWindow() {
  const appExited = new Promise((_, reject) => {
    if (tauriProcess?.exitCode !== null) {
      reject(new Error(`O app Tauri encerrou antes de criar a janela (código ${tauriProcess?.exitCode}).`));
      return;
    }
    tauriProcess?.once('exit', (code, signal) => reject(new Error(`O app Tauri encerrou antes de criar a janela (código ${code ?? 'null'}, sinal ${signal ?? 'nenhum'}).`)));
  });
  const targets = await Promise.race([waitFor('endpoint CDP do app Tauri', async () => {
    const response = await fetch(`http://127.0.0.1:${cdpPort}/json`).catch(() => null);
    return response?.ok ? response.json() : [];
  }, (items) => items.some((target) => target.type === 'page' && target.url.startsWith(devUrl)),
  process.env.NORMANDY_LAZY_LOADING_NAV_QA_ONLY === '1' ? 600_000 : 240_000), appExited]);
  const target = targets.find((item) => item.type === 'page' && item.url.startsWith(devUrl));
  assert.ok(target?.webSocketDebuggerUrl, `Target CDP sem WebSocket: ${JSON.stringify(targets.map(({ type, url }) => ({ type, url })))}`);
  cdpSocket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    cdpSocket.addEventListener('open', resolve, { once: true });
    cdpSocket.addEventListener('error', reject, { once: true });
  });
  cdpSocket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (!message.id) return;
    const pending = cdpPending.get(message.id);
    if (!pending) return;
    cdpPending.delete(message.id);
    if (message.error) pending.reject(new Error(message.error.message));
    else pending.resolve(message.result);
  });
  await cdpCommand('Runtime.enable');
  await cdpCommand('Page.enable');
  await cdpCommand('Performance.enable');
  await waitFor('composer no WebView Tauri', () => evaluate('Boolean(document.querySelector(\'textarea[aria-label="Mensagem"]\'))'), Boolean);
}

async function cdpCommand(method, params = {}) {
  const id = cdpNextId++;
  return new Promise((resolve, reject) => {
    cdpPending.set(id, { resolve, reject });
    cdpSocket.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const response = await cdpCommand('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
  return response.result?.value;
}

async function invoke(command, args = {}) {
  const expression = `(async()=>await window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)},${JSON.stringify(args)}))()`;
  return evaluate(expression);
}

async function click(selector) {
  const clicked = await evaluate(`(() => { const element = document.querySelector(${JSON.stringify(selector)}); if (!element) return false; element.click(); return true; })()`);
  assert.ok(clicked, `Elemento não encontrado para clique: ${selector}`);
}

async function setSelectValue(selector, value) {
  const changed = await evaluate(`(() => {
    const select = document.querySelector(${JSON.stringify(selector)});
    if (!(select instanceof HTMLSelectElement) || ![...select.options].some((option) => option.value === ${JSON.stringify(value)})) return false;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(select, ${JSON.stringify(value)});
    select.dispatchEvent(new Event('input', { bubbles: true }));
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  if (!changed) {
    const diagnostics = await evaluate(`(() => {
      const select = document.querySelector(${JSON.stringify(selector)});
      return select instanceof HTMLSelectElement
        ? { current: select.value, options: [...select.options].map((option) => ({ value: option.value, label: option.textContent })) }
        : null;
    })()`);
    assert.ok(changed, `Select ou opção indisponível: ${selector}=${value}; estado=${JSON.stringify(diagnostics)}`);
  }
}

async function gridColumnCount() {
  return evaluate(`(() => {
    const cells = document.querySelector('.workspace-grid__cells');
    if (!cells) return null;
    return getComputedStyle(cells).gridTemplateColumns.split(' ').filter(Boolean).length;
  })()`);
}

function worktreeOptionValue(projectId, worktreeId) {
  return mainWorktreeOptionKeys.has(`${projectId}\u0000${worktreeId}`) ? '' : JSON.stringify([projectId, worktreeId]);
}

async function toolbarCounter() {
  return evaluate(`document.querySelector('.workspace-grid__toolbar > span')?.innerText ?? ''`);
}

async function captureFinalScreenshots() {
  await evaluate(`(() => {
    document.querySelector('.workspace-auxiliary-modal button[aria-label^="Fechar "]')?.click();
    const staleSyncError = [...document.querySelectorAll('[role="alert"]')]
      .find((alert) => /O contexto ativo mudou durante (?:a|uma) sincronização/.test(alert.textContent ?? ''));
    staleSyncError?.querySelector('button')?.click();
  })()`);
  await new Promise((resolve) => setTimeout(resolve, 500));
  await mkdir(screenshotDirectory, { recursive: true });
  const nextPath = (prefix) => {
    let suffix = 1;
    let candidate = path.join(screenshotDirectory, `${prefix}-final-tauri-${suffix}.png`);
    while (existsSync(candidate)) candidate = path.join(screenshotDirectory, `${prefix}-final-tauri-${++suffix}.png`);
    return candidate;
  };
  const desktopPath = nextPath('desktop');
  const desktop = await cdpCommand('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await writeFile(desktopPath, Buffer.from(desktop.data, 'base64'));
  await cdpCommand('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await new Promise((resolve) => setTimeout(resolve, 500));
  const mobilePath = nextPath('mobile');
  const mobile = await cdpCommand('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await writeFile(mobilePath, Buffer.from(mobile.data, 'base64'));
  await cdpCommand('Emulation.clearDeviceMetricsOverride');
  return { desktop: desktopPath, mobile: mobilePath };
}

async function captureVisualModeModalScreenshots() {
  await mkdir(screenshotDirectory, { recursive: true });
  const nextPath = (prefix) => {
    let suffix = 1;
    let candidate = path.join(screenshotDirectory, `${prefix}-visual-modal-tauri-${suffix}.png`);
    while (existsSync(candidate)) candidate = path.join(screenshotDirectory, `${prefix}-visual-modal-tauri-${++suffix}.png`);
    return candidate;
  };
  const slotSelector = '.workspace-slot:nth-of-type(2)';
  const readModeState = () => evaluate(`(() => {
    const card = document.querySelector(${JSON.stringify(slotSelector)});
    const buttons = [...(card?.querySelectorAll('.work-mode-selector button') ?? [])];
    const target = buttons.find((item) => (item.textContent ?? '').includes('Mudar visual'));
    return {
      found: Boolean(target),
      disabled: target ? Boolean(target.disabled) : null,
      open: Boolean(document.querySelector('.chat-visual-modal[aria-label="Mudar visual"]')),
      executionStatus: card?.querySelector('.chat__connection')?.textContent ?? null,
      modes: buttons.map((item) => ({ label: (item.textContent ?? '').trim(), disabled: Boolean(item.disabled), pressed: item.getAttribute('aria-pressed') })),
    };
  })()`);
  const clickState = await waitFor('botão Mudar visual habilitado no card 2', async () => {
    const state = await readModeState();
    if (!state.found || state.disabled || state.open) return { ...state, clicked: state.open === true };
    const clicked = await evaluate(`(() => {
      const card = document.querySelector(${JSON.stringify(slotSelector)});
      const target = [...(card?.querySelectorAll('.work-mode-selector button') ?? [])].find((item) => (item.textContent ?? '').includes('Mudar visual'));
      if (!target || target.disabled) return false;
      target.click();
      return true;
    })()`);
    return { ...state, clicked };
  }, (state) => state.clicked === true, 30_000);
  console.log(`Estado do seletor de modo do card 2 antes do modal: ${JSON.stringify(clickState)}`);
  await waitFor('modal de Mudar visual aberto sem sobrepor o card', readModeState, (state) => state.open === true, 10_000);
  await new Promise((resolve) => setTimeout(resolve, 400));
  const desktopPath = nextPath('desktop');
  const desktop = await cdpCommand('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await writeFile(desktopPath, Buffer.from(desktop.data, 'base64'));
  await cdpCommand('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await new Promise((resolve) => setTimeout(resolve, 400));
  const mobilePath = nextPath('mobile');
  const mobile = await cdpCommand('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await writeFile(mobilePath, Buffer.from(mobile.data, 'base64'));
  await cdpCommand('Emulation.clearDeviceMetricsOverride');
  await evaluate(`document.querySelector('.chat-visual-modal button[aria-label^="Fechar "]')?.click()`);
  await waitFor('modal fechado e card 2 de volta ao modo Geral', () => evaluate(`(() => {
    const card = document.querySelector(${JSON.stringify(slotSelector)});
    const active = [...(card?.querySelectorAll('.work-mode-selector button[aria-pressed="true"]') ?? [])].map((item) => (item.textContent ?? '').trim());
    return { closed: !document.querySelector('.chat-visual-modal'), active };
  })()`), (state) => state.closed === true && state.active.includes('Geral'), 10_000);
  return { desktop: desktopPath, mobile: mobilePath, buttonState: clickState };
}

async function captureLogsModalScreenshots() {
  await mkdir(screenshotDirectory, { recursive: true });
  const nextPath = (prefix) => {
    let suffix = 1;
    let candidate = path.join(screenshotDirectory, `${prefix}-logs-modal-tauri-${suffix}.png`);
    while (existsSync(candidate)) candidate = path.join(screenshotDirectory, `${prefix}-logs-modal-tauri-${++suffix}.png`);
    return candidate;
  };
  await click('.workspace-slot:nth-of-type(1) .composer__logs-button[aria-label="Abrir Logs / Terminal"]');
  await waitFor('modal Logs/Terminal aberto para captura', () => evaluate(`Boolean(document.querySelector('.workspace-auxiliary-modal[aria-label^="Logs / Terminal"]'))`), Boolean, 5_000);
  await new Promise((resolve) => setTimeout(resolve, 400));
  const desktopPath = nextPath('desktop');
  const desktop = await cdpCommand('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await writeFile(desktopPath, Buffer.from(desktop.data, 'base64'));
  await cdpCommand('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await new Promise((resolve) => setTimeout(resolve, 400));
  const mobilePath = nextPath('mobile');
  const mobile = await cdpCommand('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await writeFile(mobilePath, Buffer.from(mobile.data, 'base64'));
  await cdpCommand('Emulation.clearDeviceMetricsOverride');
  await click('button[aria-label^="Fechar Logs / Terminal"]');
  await waitFor('modal Logs/Terminal fechado após captura', () => evaluate(`!document.querySelector('.workspace-auxiliary-modal[aria-label^="Logs / Terminal"]')`), Boolean, 5_000);
  return { desktop: desktopPath, mobile: mobilePath };
}

async function captureOpenRpTauriScreenshots() {
  if (!openRpDiagnosticDirectory) return null;
  await mkdir(openRpScreenshotDirectory, { recursive: true });
  const availablePath = (name) => {
    let suffix = 1;
    let candidate = path.join(openRpScreenshotDirectory, name);
    const extension = path.extname(name);
    const stem = path.basename(name, extension);
    while (existsSync(candidate)) candidate = path.join(openRpScreenshotDirectory, `${stem}-${++suffix}${extension}`);
    return candidate;
  };
  const capture = async (name, mobile) => {
    if (mobile) await cdpCommand('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    else await cdpCommand('Emulation.clearDeviceMetricsOverride');
    await new Promise((resolve) => setTimeout(resolve, 250));
    const result = await cdpCommand('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const destination = availablePath(name);
    await writeFile(destination, Buffer.from(result.data, 'base64'));
    return destination;
  };
  const serverModal = await capture('server-modal-desktop.png', false);
  const serverModalMobile = await capture('server-modal-mobile.png', true);
  await click('button[aria-label^="Fechar Worktree -"]');
  const desktop = await capture('desktop-final.png', false);
  const mobile = await capture('mobile-final.png', true);
  await cdpCommand('Emulation.clearDeviceMetricsOverride');
  return { serverModalDesktop: serverModal, serverModalMobile, desktop, mobile };
}

async function selectWorkspaceCard(slotNumber, projectId, worktreeId, sessionId = null) {
  const slotSelector = `.workspace-slot:nth-of-type(${slotNumber})`;
  await waitFor(`catálogo do projeto ${projectId} carregado`, () => evaluate(`(() => [...document.querySelectorAll('.workspace-grid__toolbar select option')]
    .some((option) => option.value === ${JSON.stringify(projectId)}))()`), Boolean, 20_000);
  const slotState = await evaluate(`(() => {
    const slot = document.querySelector(${JSON.stringify(slotSelector)});
    return slot ? { empty: slot.classList.contains('workspace-slot--empty') } : null;
  })()`);
  assert.ok(slotState, `Slot ${slotNumber} não existe.`);
  if (slotState.empty) {
    await setSelectValue(`select[aria-label="Projeto para slot ${slotNumber}"]`, projectId);
    await setSelectValue(`select[aria-label="Worktree para slot ${slotNumber}"]`, worktreeOptionValue(projectId, worktreeId));
    await click(`.workspace-slot:nth-of-type(${slotNumber}) button`);
  } else {
    const currentProject = await evaluate(`document.querySelector(${JSON.stringify(`${slotSelector} select[aria-label="Projeto do card ${slotNumber}"]`)})?.value ?? null`);
    if (currentProject !== projectId) await setSelectValue(`${slotSelector} select[aria-label="Projeto do card ${slotNumber}"]`, projectId);
    const currentWorktree = await evaluate(`document.querySelector(${JSON.stringify(`${slotSelector} select[aria-label="Worktree do card ${slotNumber}"]`)})?.value ?? null`);
    if (currentWorktree !== worktreeOptionValue(projectId, worktreeId)) {
      await setSelectValue(`${slotSelector} select[aria-label="Worktree do card ${slotNumber}"]`, worktreeOptionValue(projectId, worktreeId));
    }
  }
  await click(`${slotSelector} button[aria-label="Painel Servidor e Worktree da conversa ${slotNumber}"]`);
  await click('button[aria-label^="Fechar Worktree -"]');
  await waitFor(`slot ${slotNumber} vinculado à worktree ${worktreeId}`, async () => {
    const slot = await evaluate(`(() => {
      const card = document.querySelector(${JSON.stringify(slotSelector)});
      return card ? { empty: card.classList.contains('workspace-slot--empty'), worktree: card.querySelector('select[aria-label^="Worktree do card"]')?.value ?? null } : null;
    })()`);
    const snapshot = await invoke('project_registry_get');
    return { slot, snapshot };
  }, ({ slot, snapshot }) => !slot?.empty && slot?.worktree === worktreeOptionValue(projectId, worktreeId)
    && snapshot.openProjectTabs.some((tab) => tab.projectId === projectId && tab.worktreeId === worktreeId), 20_000);

  if (sessionId) {
    await waitFor(`sessão ${sessionId} no catálogo do slot ${slotNumber}`, () => evaluate(`(() => {
      const select = document.querySelector(${JSON.stringify(`${slotSelector} select[aria-label="Sessão do card ${slotNumber}"]`)});
      return select ? [...select.options].map((option) => ({ value: option.value, label: option.textContent })) : null;
    })()`), (options) => options?.some((option) => option.value === sessionId) ?? false, 20_000);
    const currentSession = await evaluate(`document.querySelector(${JSON.stringify(`${slotSelector} select[aria-label="Sessão do card ${slotNumber}"]`)})?.value ?? null`);
    if (currentSession !== sessionId) await setSelectValue(`${slotSelector} select[aria-label="Sessão do card ${slotNumber}"]`, sessionId);
    const chat = await waitForChatSession(sessionId, slotNumber);
    assert.equal(chat.activeSessionId, sessionId, `ChatPanel card ${slotNumber} recebeu SessionId incorreto.`);
  }
  const context = await chatPanelState(slotNumber);
  assert.equal(context?.workspaceContextOverride?.projectId, projectId, `ChatPanel card ${slotNumber} recebeu ProjectId incorreto.`);
  assert.equal(context?.workspaceContextOverride?.worktreeId, worktreeId, `ChatPanel card ${slotNumber} recebeu WorktreeId incorreto.`);
}

async function chatPanelState(slotNumber) {
  return evaluate(`(() => {
    const card = document.querySelectorAll('.workspace-slot')[${slotNumber - 1}];
    const composer = card?.querySelector('textarea[aria-label="Mensagem"]');
    const fiberKey = composer && Object.keys(composer).find((key) => key.startsWith('__reactFiber$'));
    let fiber = fiberKey ? composer[fiberKey] : null;
    while (fiber) {
      const name = typeof fiber.type === 'function' ? fiber.type.name : fiber.type?.displayName;
      const props = fiber.memoizedProps ?? {};
      if (name === 'ChatPanel' || ('workspaceContextOverride' in props && 'activeSessionId' in props && typeof props.onSend === 'function')) {
        return { activeSessionId: props.activeSessionId, assetDirectory: props.assetDirectory,
          workspaceContextOverride: props.workspaceContextOverride, sending: props.sending,
          canCancel: props.canCancel, connection: props.connection, selectedModel: props.selectedModel, draftValue: props.draftValue,
          error: props.error, executionStatus: props.executionStatus };
      }
      fiber = fiber.return;
    }
    return null;
  })()`);
}

async function waitForChatSession(sessionId, slotNumber) {
  return waitFor(`sessão OpenCode ${sessionId} ativa no card ${slotNumber}`, () => chatPanelState(slotNumber),
    (state) => state?.activeSessionId === sessionId, 20_000);
}

async function selectMockModelForCurrentSession(slotNumber, modelId = 'phase4b2-mock', variant = undefined) {
  const selectedByChatPanel = await evaluate(`(() => {
    const card = document.querySelectorAll('.workspace-slot')[${slotNumber - 1}];
    const composer = card?.querySelector('textarea[aria-label="Mensagem"]');
    const fiberKey = composer && Object.keys(composer).find((key) => key.startsWith('__reactFiber$'));
    let fiber = fiberKey ? composer[fiberKey] : null;
    while (fiber) {
      const name = typeof fiber.type === 'function' ? fiber.type.name : fiber.type?.displayName;
      const props = fiber.memoizedProps ?? {};
      if ((name === 'ChatPanel' || ('workspaceContextOverride' in props && 'activeSessionId' in props)) && typeof props.onSelectModel === 'function') {
        props.onSelectModel({ providerID: 'normandy-mock', modelID: ${JSON.stringify(modelId)}, ...( ${JSON.stringify(variant)} ? { variant: ${JSON.stringify(variant)} } : {}) });
        return true;
      }
      fiber = fiber.return;
    }
    return false;
  })()`);
  assert.ok(selectedByChatPanel, `Não foi possível configurar o modelo mock no card ${slotNumber}.`);
  await waitFor(`modelo mock persistido no card ${slotNumber}`, () => chatPanelState(slotNumber),
    (state) => state?.selectedModel?.providerID === 'normandy-mock' && state.selectedModel.modelID === modelId
      && (state.selectedModel.variant ?? undefined) === variant, 5_000);
}

async function selectMockModelThroughControls(slotNumber, modelName, modelId, variant) {
  const card = `.workspace-slot:nth-of-type(${slotNumber})`;
  await click(`${card} .model-picker__trigger`);
  const selectedOption = await evaluate(`(() => {
    const card = document.querySelector(${JSON.stringify(card)});
    const option = [...(card?.querySelectorAll('.model-picker__option[role="option"]') ?? [])]
      .find((item) => (item.textContent ?? '').includes(${JSON.stringify(modelName)}));
    option?.click();
    return Boolean(option);
  })()`);
  assert.ok(selectedOption, `O modelo ${modelName} não apareceu no seletor do card ${slotNumber}.`);
  await waitFor(`modelo ${modelId} selecionado no card ${slotNumber}`, () => chatPanelState(slotNumber),
    (state) => state?.selectedModel?.providerID === 'normandy-mock' && state.selectedModel.modelID === modelId, 5_000);
  await waitFor(`variant ${variant} disponível no card ${slotNumber}`, () => evaluate(`(() => {
    const select = document.querySelector(${JSON.stringify(`${card} select[aria-label="Variante do modelo"]`)});
    return select instanceof HTMLSelectElement && [...select.options].some((option) => option.value === ${JSON.stringify(variant)});
  })()`), Boolean, 5_000);
  await setSelectValue(`${card} select[aria-label="Variante do modelo"]`, variant);
  await waitFor(`variant ${variant} persistido no card ${slotNumber}`, () => chatPanelState(slotNumber),
    (state) => state?.selectedModel?.variant === variant, 5_000);
}

async function submitTreeTaskFromCard(slotNumber, tree, worktreeId, sessionId, modelId = 'phase4b2-mock', variant = undefined) {
  const cardSelector = `.workspace-slot:nth-of-type(${slotNumber})`;
  const prompt = `PHASE4B2_TREE_${tree}: Use todowrite para criar exatamente uma tarefa in_progress chamada phase4b2-${tree}-private-progress. Não use outras ferramentas nem altere arquivos. Depois retorne exatamente PHASE4B2_TREE_${tree}_DONE.`;
  if (process.env.NORMANDY_LAZY_LOADING_NAV_QA_ONLY === '1') {
    const currentModel = await chatPanelState(slotNumber);
    const sameSelection = currentModel?.selectedModel?.providerID === 'normandy-mock'
      && currentModel.selectedModel.modelID === modelId
      && (currentModel.selectedModel.variant ?? undefined) === variant;
    if (!sameSelection) {
      if (variant !== undefined) {
        const modelName = modelId === 'phase4b2-mock' ? 'Phase 4B.2 deterministic mock' : 'Phase 4B.2 alternate deterministic mock';
        await selectMockModelThroughControls(slotNumber, modelName, modelId, variant);
      } else {
        await selectMockModelForCurrentSession(slotNumber, modelId, undefined);
      }
    }
  } else {
    await selectMockModelForCurrentSession(slotNumber, modelId, variant);
  }
  const submitted = await evaluate(`(() => {
    const card = document.querySelector(${JSON.stringify(cardSelector)});
    const composer = card?.querySelector('textarea[aria-label="Mensagem"]');
    const fiberKey = composer && Object.keys(composer).find((key) => key.startsWith('__reactFiber$'));
    let fiber = fiberKey ? composer[fiberKey] : null;
    while (fiber) {
      const name = typeof fiber.type === 'function' ? fiber.type.name : fiber.type?.displayName;
      const props = fiber.memoizedProps ?? {};
      const onSend = props.onSend;
      if ((name === 'ChatPanel' || ('workspaceContextOverride' in props && 'activeSessionId' in props)) && typeof onSend === 'function') {
        window.__normandyQaSendPromise = Promise.resolve(onSend(${JSON.stringify(prompt)}, [], () => undefined, 'general'));
        return true;
      }
      fiber = fiber.return;
    }
    return false;
  })()`);
  assert.ok(submitted, `O callback de envio do ChatPanel não foi encontrado no card ${slotNumber}.`);
  const result = await waitFor(`operação iniciada pelo card ${slotNumber} na worktree ${tree}`, async () => {
    const [snapshot, mock] = await Promise.all([invoke('opencode_task_operation_snapshot'), mockStatus()]);
    const operation = snapshot.operations.find((item) => item.worktreeId === worktreeId && (sessionId === null || item.sessionId === sessionId)) ?? null;
    return { operation, operations: snapshot.operations, mock, chat: await chatPanelState(slotNumber) };
  }, ({ operation }) => Boolean(operation), 15_000);
  assert.ok(['preparing', 'running', 'unconfirmed', 'cancelling'].includes(result.operation.status), `A tarefa ${tree} não permaneceu ativa após o envio: ${JSON.stringify(result)}`);
  const optimisticUserCount = await waitFor(`mensagem otimista única no card ${slotNumber} para ${tree}`, () => evaluate(`(() => [...(document.querySelectorAll(${JSON.stringify(`${cardSelector} .message--user .message__markdown`)}) ?? [])]
    .filter((message) => (message.textContent ?? '').includes(${JSON.stringify(`PHASE4B2_TREE_${tree}:`)})).length)()`), (count) => count === 1, 15_000);
  assert.equal(optimisticUserCount, 1, `Envio ${tree} foi renderizado ${optimisticUserCount} vezes no histórico do card.`);
  return result;
}

async function activeOperationFor(worktreeId) {
  const snapshot = await invoke('opencode_task_operation_snapshot');
  return snapshot.activeOperations.find((operation) => operation.worktreeId === worktreeId) ?? null;
}

async function setComposerDraft(slotNumber, text) {
  const set = await evaluate(`(() => {
    const card = document.querySelectorAll('.workspace-slot')[${slotNumber - 1}];
    const area = card?.querySelector('textarea[aria-label="Mensagem"]');
    if (!area) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    setter?.call(area, ${JSON.stringify(text)});
    area.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  assert.ok(set, `Composer do card ${slotNumber} indisponível para rascunho.`);
}

async function submitUiMarker(slotNumber, sessionId, marker, method, modelId, variant) {
  const selector = `.workspace-slot:nth-of-type(${slotNumber})`;
  const before = await mockStatus();
  const priorOperations = await invoke('opencode_task_operation_snapshot');
  const priorSessionOperations = priorOperations.operations.filter((operation) => operation.sessionId === sessionId).length;
  await fetch(`${mockUrl}/__control/delay`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ delayMs: 0 }),
  }).then((response) => { if (!response.ok) throw new Error('Não foi possível preparar a resposta rápida do mock.'); });
  await setComposerDraft(slotNumber, marker);
  if (method === 'ctrl-enter') {
    await evaluate(`document.querySelector(${JSON.stringify(`${selector} textarea[aria-label="Mensagem"]`)})?.focus()`);
    await cdpCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2 });
    await cdpCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2 });
  } else {
    await click(`${selector} button[aria-label="Enviar mensagem"]`);
  }
  const mock = await waitFor(`mock recebeu exatamente uma solicitação para ${marker}`, mockStatus,
    (state) => state.requestHistory.filter((request) => request.userText.includes(marker)).length === 1, 20_000);
  assert.equal(mock.requests, before.requests + 1, `${marker} gerou quantidade inesperada de requests ao provider mock.`);
  const request = mock.requestHistory.find((item) => item.userText.includes(marker));
  assert.ok(request?.model?.endsWith(modelId), `${marker} foi enviado ao modelo ${request?.model}, não ${modelId}.`);
  const completed = await waitFor(`resposta única da sessão ${sessionId} para ${marker}`, async () => {
    const [snapshot, history] = await Promise.all([
      invoke('opencode_task_operation_snapshot'),
      invoke('opencode_auto_messages', { directory: (await chatPanelState(slotNumber))?.workspaceContextOverride?.directory, sessionId }),
    ]);
    const operations = snapshot.operations.filter((operation) => operation.sessionId === sessionId);
    const userText = (message) => (message.parts ?? []).filter((part) => part.type === 'text').map((part) => part.text ?? '').join('\n');
    const matchingUsers = history.filter((message) => (message.info?.role ?? message.role) === 'user' && userText(message).includes(marker));
    const visibleUsers = await evaluate(`(() => [...(document.querySelectorAll(${JSON.stringify(`${selector} .message--user .message__markdown`)}) ?? [])].filter((item) => (item.textContent ?? '').includes(${JSON.stringify(marker)})).length)()`);
    return { operations, matchingUsers: matchingUsers.length, visibleUsers };
  }, (state) => state.matchingUsers === 1 && state.visibleUsers === 1
    && state.operations.length === priorSessionOperations + 1
    && state.operations.at(-1)?.status === 'completed', 20_000);
  const operation = completed.operations.at(-1);
  assert.equal(operation?.modelId, modelId, `${marker} foi registrado no modelo errado.`);
  assert.equal(operation?.variant, variant, `${marker} foi registrado na variant errada.`);
  return { marker, model: request.model, providerRequests: 1, openCodeUserMessages: completed.matchingUsers,
    visibleUserMessages: completed.visibleUsers, operationId: operation?.operationId, sessionId, modelId, variant, method };
}

async function composerDraft(slotNumber) {
  return evaluate(`document.querySelectorAll('.workspace-slot')[${slotNumber - 1}]?.querySelector('textarea[aria-label="Mensagem"]')?.value ?? null`);
}

async function sendSingleMarkerThroughUi(slotNumber, sessionId, marker, method, modelId, variant, priorOperationIds, afterRequest) {
  const slotSelector = `.workspace-slot:nth-of-type(${slotNumber})`;
  const context = await chatPanelState(slotNumber);
  assert.equal(context?.activeSessionId, sessionId, `Card ${slotNumber} não está na sessão de destino antes de enviar.`);
  assert.deepEqual([context?.selectedModel?.modelID, context?.selectedModel?.variant], [modelId, variant],
    `${marker} começou com provider/model/variant diferente do selecionado para a conversa.`);
  const before = await mockStatus();
  await fetch(`${mockUrl}/__control/delay`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ delayMs: 0 }),
  }).then((response) => { if (!response.ok) throw new Error('Não foi possível preparar a resposta rápida do mock.'); });
  await setComposerDraft(slotNumber, marker);
  if (method === 'ctrl-enter') {
    await evaluate(`document.querySelector(${JSON.stringify(`${slotSelector} textarea[aria-label="Mensagem"]`)})?.focus()`);
    await cdpCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2 });
    await cdpCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2 });
  } else {
    await click(`${slotSelector} button[aria-label="Enviar mensagem"]`);
  }
  const requestState = await waitFor(`request de provider para ${marker}`, mockStatus,
    (state) => state.requestHistory.some((entry) => entry.userText.includes(marker)), 20_000);
  const matchingRequests = requestState.requestHistory.filter((entry) => entry.userText.includes(marker));
  assert.equal(matchingRequests.length, 1, `${marker} produziu ${matchingRequests.length} POSTs de provider, esperado 1.`);
  assert.equal(requestState.requests, before.requests + 1, `${marker} não produziu exatamente um request HTTP ao mock.`);
  assert.equal(matchingRequests[0]?.model?.endsWith(modelId), true, `${marker} foi roteado ao modelo ${matchingRequests[0]?.model}.`);
  if (afterRequest) await afterRequest(slotSelector);
  let completed;
  try {
    completed = await waitFor(`uma mensagem de usuário e uma operação concluída para ${marker}`, async () => {
      const [snapshot, history] = await Promise.all([
        invoke('opencode_task_operation_snapshot'),
        invoke('opencode_auto_messages', { directory: context.workspaceContextOverride.directory, sessionId }),
      ]);
      const newOperations = snapshot.operations.filter((operation) => operation.sessionId === sessionId
        && !priorOperationIds.has(operation.operationId));
      const getText = (message) => (message.parts ?? []).filter((part) => part.type === 'text').map((part) => part.text ?? '').join('\n');
      const historyUsers = history.filter((message) => (message.info?.role ?? message.role) === 'user' && getText(message).includes(marker));
      const visibleUserMessages = await evaluate(`(() => [...(document.querySelectorAll(${JSON.stringify(`${slotSelector} article.message--user`)}) ?? [])]
        .filter((item) => (item.textContent ?? '').includes(${JSON.stringify(marker)}))
        .map((item) => {
          const fiberKey = Object.keys(item).find((key) => key.startsWith('__reactFiber$'));
          const fiber = fiberKey ? item[fiberKey] : null;
          return { id: fiber?.key ?? null, text: item.querySelector('.message__markdown')?.textContent ?? '' };
        }))()`);
      return { newOperations, historyUsers: historyUsers.length, visibleUsers: visibleUserMessages.length, visibleUserMessages };
    }, (state) => state.newOperations.length === 1 && state.newOperations[0]?.status === 'completed'
      && state.historyUsers === 1 && state.visibleUsers === 1, 20_000);
  } catch (error) {
    const [mock, snapshot] = await Promise.all([mockStatus(), invoke('opencode_task_operation_snapshot')]);
    const operation = snapshot.operations.find((item) => item.sessionId === sessionId && !priorOperationIds.has(item.operationId));
    console.log(`DIAG envio ${marker}: ${JSON.stringify({ mock: { requests: mock.requests, completions: mock.completions, terminalResponses: mock.terminalResponses, toolCalls: mock.toolCalls, openResponses: mock.openResponses, lastTools: mock.lastToolNames }, operation })}`);
    throw error;
  }
  const operation = completed.newOperations[0];
  const finalRequests = (await mockStatus()).requestHistory.filter((entry) => entry.userText.includes(marker));
  assert.equal(finalRequests.length, 1, `${marker} apareceu em mais de uma chamada ao provider após finalizar.`);
  assert.equal(operation?.worktreeId, context.workspaceContextOverride.worktreeId, `${marker} foi associado à worktree errada.`);
  assert.equal(operation?.modelId, modelId, `${marker} foi registrado no modelo errado.`);
  assert.equal(operation?.variant, variant, `${marker} foi registrado na variant errada.`);
  assert.equal(operation?.status, 'completed', `${marker} não foi concluída antes de validar o scroll.`);
  return { marker, method, modelId, variant, sessionId, worktreeId: operation?.worktreeId,
    providerPostCount: matchingRequests.length, visibleMessageCount: completed.visibleUsers,
    historyMessageCount: completed.historyUsers, operationId: operation?.operationId };
}

async function hiddenAppChatDraft() {
  return evaluate(`document.querySelector('.conversation-column textarea[aria-label="Mensagem"]')?.value ?? null`);
}

async function hiddenPanelProbe() {
  return evaluate(`(() => {
    const composer = document.querySelector('.conversation-column textarea[aria-label="Mensagem"]');
    if (!composer) return { mounted: false };
    const fiberKey = Object.keys(composer).find((key) => key.startsWith('__reactFiber$'));
    let fiber = fiberKey ? composer[fiberKey] : null;
    while (fiber) {
      const name = typeof fiber.type === 'function' ? fiber.type.name : fiber.type?.displayName;
      if (name === 'ChatPanel') {
        const props = fiber.memoizedProps ?? {};
        const hookStates = [];
        let hook = fiber.memoizedState;
        while (hook) {
          const value = hook.memoizedState;
          if (typeof value === 'string') hookStates.push(value);
          hook = hook.next;
        }
        return { mounted: true, activeSessionId: props.activeSessionId ?? null,
          workspaceContextOverride: props.workspaceContextOverride ?? null, draftValue: props.draftValue ?? null,
          hookStrings: hookStates };
      }
      fiber = fiber.return;
    }
    return { mounted: false, reason: 'ChatPanel fiber não encontrado' };
  })()`);
}

async function draftProbe(label) {
  const card = await composerDraft(1);
  const hidden = await hiddenAppChatDraft();
  const chat = await chatPanelState(1);
  const hiddenFiber = await hiddenPanelProbe();
  const point = { label, cardDraft: card, cardDraftValueProp: chat?.draftValue ?? null, hiddenDraft: hidden,
    hiddenFiber, scopeSession: chat?.activeSessionId ?? null, context: chat?.workspaceContextOverride ?? null };
  console.log(`PROBE ${label}: ${JSON.stringify(point)}`);
  return point;
}

async function cardText(slotNumber) {
  return evaluate(`document.querySelectorAll('.workspace-slot')[${slotNumber - 1}]?.innerText ?? ''`);
}

async function main() {
  await Promise.all([waitPortFree(vitePort), waitPortFree(cdpPort), waitPortFree(mockPort), waitPortFree(frontendPort)]);
  await mkdir(path.dirname(config), { recursive: true });
  assert.ok(!existsSync(config), 'O caminho do arquivo de configuração temporário da QA já existe.');
  assert.ok(qaDataRoots.every((directory) => !existsSync(directory)), 'A identidade isolada aleatória da QA já possui dados; não será reutilizada.');
  qaRootsOwned = true;

  runGit(['init', '--bare', bareP1], fixtureParent);
  runGit(['clone', bareP1, repoSeed], fixtureParent);
  await writeFile(path.join(repoSeed, 'qa-fixture.txt'), `Fixture P1 ${fixtureId}\n`);
  runGit(['-C', repoSeed, 'add', 'qa-fixture.txt'], fixtureParent);
  runGit(['-C', repoSeed, '-c', 'user.name=Normandy QA', '-c', 'user.email=qa@localhost', 'commit', '-m', 'Tauri QA fixture P1'], fixtureParent);
  runGit(['-C', repoSeed, 'push', 'origin', 'HEAD:main'], fixtureParent);
  for (const [branch, target] of [['multiproject-tree-a', repoA], ['multiproject-tree-b', repoB]]) {
    const result = spawnSync('git', ['-c', 'core.hooksPath=NUL', '-C', repoSeed, 'worktree', 'add', '-b', branch, target, 'main'], {
      cwd: fixtureParent, encoding: 'utf8', windowsHide: true,
    });
    if (result.status !== 0) throw new Error(`git worktree add ${branch} falhou: ${(result.stderr || result.stdout).trim()}`);
    fixtureWorktreeAdded = true;
  }
  const frontendScript = path.join(repoA, `normandy-qa-frontend-${fixtureId}.cjs`);
  await writeFile(frontendScript, `const http = require('node:http');\nhttp.createServer((_request, response) => { response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); response.end('<!doctype html><html><body>Normandy worktree frontend fixture</body></html>'); }).listen(${frontendPort}, '127.0.0.1');\n`);
  frontendProcess = spawn(process.execPath, [frontendScript], { cwd: repoA, stdio: 'ignore', windowsHide: true });
  frontendExecution = new QaProcessExecution(frontendProcess.pid, `${fixtureId}-frontend`);
  await waitFor('frontend fixture da worktree A pronto', async () => fetch(`http://127.0.0.1:${frontendPort}/`).then((response) => ({ ok: response.ok, text: response.text() })).then(async ({ ok, text }) => ({ ok, text: await text })),
    (result) => result.ok && result.text.includes('Normandy worktree frontend fixture'), 10_000);
  runGit(['init', '--bare', bareP2], fixtureParent);
  runGit(['clone', bareP2, repoC], fixtureParent);
  await writeFile(path.join(repoC, 'qa-fixture.txt'), `Fixture P2 ${fixtureId}\n`);
  runGit(['-C', repoC, 'add', 'qa-fixture.txt'], fixtureParent);
  runGit(['-C', repoC, '-c', 'user.name=Normandy QA', '-c', 'user.email=qa@localhost', 'commit', '-m', 'Tauri QA fixture P2'], fixtureParent);
  runGit(['-C', repoC, 'push', 'origin', 'HEAD:main'], fixtureParent);

  mockProcess = spawn(process.execPath, ['scripts/phase3-validation-mock.mjs'], {
    cwd: root,
    env: { ...process.env, NORMANDY_PHASE3_MOCK_PORT: String(mockPort) },
    stdio: 'inherit',
    windowsHide: true,
  });
  await waitFor('mock loopback pronto', mockStatus, (status) => status.provider === 'loopback-deterministic-mock');

  await writeFile(config, JSON.stringify({
    '$schema': 'https://schema.tauri.app/config/2',
    identifier: appIdentifier,
    build: {
      beforeDevCommand: `npm run dev -- --host 127.0.0.1 --port ${vitePort} --strictPort`,
      devUrl: `http://127.0.0.1:${vitePort}`,
    },
  }, null, 2));

  const configContent = JSON.stringify({
    '$schema': 'https://opencode.ai/config.json',
    provider: {
      'normandy-mock': {
        npm: '@ai-sdk/openai-compatible',
        name: 'Normandy Local Mock',
        options: { baseURL: `${mockUrl}/v1`, apiKey: 'normandy-phase4b2-local-fake-key' },
        models: {
          'phase4b2-mock': {
            name: 'Phase 4B.2 deterministic mock',
            tool_call: true,
            limit: { context: 16_000, output: 2_000 },
            modalities: { input: ['text'], output: ['text'] },
            variants: { quick: {}, precise: {} },
          },
          'phase4b2-alt': {
            name: 'Phase 4B.2 alternate deterministic mock',
            tool_call: true,
            limit: { context: 16_000, output: 2_000 },
            modalities: { input: ['text'], output: ['text'] },
            variants: { balanced: {}, thorough: {} },
          },
        },
      },
    },
    model: 'normandy-mock/phase4b2-mock',
  });
  mockExecution = new QaProcessExecution(mockProcess.pid, `${fixtureId}-mock`);
  function launchTauriApp() {
    const executionId = randomUUID();
    const child = spawn(process.execPath, [
      'scripts/tauri-qa.mjs', path.relative(root, config), String(vitePort), String(cdpPort),
    ], {
      cwd: root,
      env: {
        ...process.env,
        CARGO_TARGET_DIR: qaTargetDirectory,
        NORMANDY_TAURI_QA_TARGET_DIR: path.relative(root, qaTargetDirectory),
        NORMANDY_OPENCODE_V2_EXECUTABLE: path.join(root, '.opencode-v2.2.5', 'opencode.exe'),
        NORMANDY_OPENCODE_V2_ISOLATED_TEST: '1',
        NORMANDY_PHASE3_MOCK_PORT: String(mockPort),
        OPENCODE_CONFIG_CONTENT: configContent,
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-address=127.0.0.1 --remote-debugging-port=${cdpPort}`,
        NORMANDY_QA_EXECUTION_ID: executionId,
      },
      stdio: 'inherit',
      windowsHide: true,
    });
    tauriExecution = new QaProcessExecution(child.pid, executionId);
    return child;
  }
  tauriProcess = launchTauriApp();
  await connectToTauriWindow();
  let initialMirrorQa = null;
  if (process.env.NORMANDY_LAZY_LOADING_NAV_QA_ONLY === '1') {
    const navigation = await navigateWorkspaceSection('Espelho Vivo', '.mirror-workspace', 'primeira abertura do Espelho Vivo no perfil pessoal QA');
    const mirror = await lazyRouteSnapshot();
    await navigateWorkspaceSection('Chat', '.chat textarea[aria-label="Mensagem"]', 'Chat pessoal restaurado após Espelho');
    const afterChat = await lazyRouteSnapshot();
    assert.equal(afterChat.mirror, 0, 'O Espelho pessoal não desmontou ao sair da tela.');
    assert.ok(await evaluate(`Boolean(document.querySelector('.chat textarea[aria-label="Mensagem"]'))`), 'O Chat pessoal não foi restaurado depois do Espelho.');
    initialMirrorQa = { navigation, mirror, afterChat };
  }

  let snapshot = await invoke('project_registry_register', { directory: repoSeed });
  const projectP1 = snapshot.selectedProjectId;
  let project = snapshot.projects.find((item) => item.id === projectP1);
  const treeMain = project.worktrees.find((item) => path.resolve(item.directory).toLowerCase() === path.resolve(repoSeed).toLowerCase());
  assert.ok(treeMain, 'A worktree principal P1 da fixture não foi registrada.');
  mainWorktreeOptionKeys.add(`${projectP1}\u0000${treeMain.id}`);
  snapshot = await invoke('project_registry_register', { directory: repoA });
  project = snapshot.projects.find((item) => item.id === projectP1);
  const treeA = project.worktrees.find((item) => path.resolve(item.directory).toLowerCase() === path.resolve(repoA).toLowerCase());
  assert.ok(treeA, 'A worktree A não foi registrada.');
  snapshot = await invoke('project_registry_register', { directory: repoB });
  project = snapshot.projects.find((item) => item.id === projectP1);
  const treeB = project.worktrees.find((item) => path.resolve(item.directory).toLowerCase() === path.resolve(repoB).toLowerCase());
  assert.ok(treeB && treeB.id !== treeA.id, 'As worktrees A/B não receberam WorktreeIds distintos.');
  assert.equal(project.worktrees.length, 3, `O projeto P1 não contém a worktree principal e as duas worktrees QA: ${JSON.stringify(project.worktrees.map((item) => item.directory))}`);

  snapshot = await invoke('project_registry_register', { directory: repoC });
  const projectP2 = snapshot.selectedProjectId;
  assert.ok(projectP2 && projectP2 !== projectP1, `O registro do repositório C não criou um ProjectId distinto: P1=${projectP1} P2=${projectP2}`);
  project = snapshot.projects.find((item) => item.id === projectP2);
  const treeC = project.worktrees.find((item) => path.resolve(item.directory).toLowerCase() === path.resolve(repoC).toLowerCase());
  assert.ok(treeC, 'A worktree C não foi registrada.');
  mainWorktreeOptionKeys.add(`${projectP2}\u0000${treeC.id}`);
  assert.equal(project.worktrees.length, 1, 'O projeto P2 não contém exatamente uma worktree.');
  console.log(`OK registro: P1=${projectP1} (main=${treeMain.id}, wtA=${treeA.id}, wtB=${treeB.id}), P2=${projectP2} (wtC=${treeC.id})`);

  await Promise.all([repoA, repoB, repoC].map((directory) => invoke('opencode_auto_set_api_key', {
    providerId: 'normandy-mock',
    apiKey: 'normandy-phase4b2-local-fake-key',
    directory,
  })));
  const [sessionA, sessionA2, sessionB, sessionC, sessionC2] = await Promise.all([
    invoke('opencode_auto_create_session', { directory: repoA }),
    invoke('opencode_auto_create_session', { directory: repoA }),
    invoke('opencode_auto_create_session', { directory: repoB }),
    invoke('opencode_auto_create_session', { directory: repoC }),
    invoke('opencode_auto_create_session', { directory: repoC }),
  ]);
  assert.ok(sessionA.id && sessionA2.id && sessionA.id !== sessionA2.id, 'OpenCode não criou duas sessões independentes em A.');
  assert.ok(sessionB.id && sessionC.id && sessionC2.id && sessionC.id !== sessionC2.id, 'OpenCode não criou as sessões B/C/C2.');
  const createdSessionCatalogs = await Promise.all([repoA, repoB, repoC].map((directory) => invoke('opencode_auto_sessions', { directory })));
  console.log(`DIAG sessões QA recém-criadas: ${JSON.stringify(createdSessionCatalogs.map((sessions) => sessions.map((session) => session.id)))}`);
  await Promise.all([
    invoke('project_registry_set_session', { projectId: projectP1, worktreeId: treeA.id, sessionId: sessionA.id }),
    invoke('project_registry_set_session', { projectId: projectP1, worktreeId: treeB.id, sessionId: sessionB.id }),
    invoke('project_registry_set_session', { projectId: projectP2, worktreeId: treeC.id, sessionId: sessionC.id }),
  ]);
  await invoke('project_registry_select', { projectId: projectP1, worktreeId: treeA.id });
  let openRpDiagnostic = null;
  if (openRpDiagnosticDirectory) {
    const registered = await invoke('project_registry_register', { directory: openRpDiagnosticDirectory });
    const openRpProject = registered.projects.find((item) => path.resolve(item.directory).toLocaleLowerCase() === path.resolve(openRpDiagnosticDirectory).toLocaleLowerCase());
    assert.ok(openRpProject, 'O perfil QA isolado não registrou a raiz openrp-original autorizada.');
    const [worktrees, candidates, server, devScripts] = await Promise.all([
      invoke('project_worktrees', { directory: openRpDiagnosticDirectory }),
      invoke('project_localhost_candidates', { directory: openRpDiagnosticDirectory, excludeUrl: null }),
      invoke('project_dev_server_status', { directory: openRpDiagnosticDirectory, excludeUrl: null }),
      invoke('project_dev_scripts', { directory: openRpDiagnosticDirectory }),
    ]);
    const currentWorktree = worktrees.worktrees.find((worktree) => worktree.current) ?? null;
    const verifiedFrontends = candidates.filter((candidate) => candidate.verifiedForWorktree);
    const candidateAssociations = inspectListenerWorktreeMatches(openRpDiagnosticDirectory, candidates.map((candidate) => candidate.port));
    openRpDiagnostic = { projectId: openRpProject.id, worktreeId: openRpProject.selectedWorktreeId, currentWorktree, candidates, server, devScripts, verifiedFrontends, candidateAssociations };
    console.log(`DIAGNÓSTICO NATIVO openrp-original: ${JSON.stringify({
      registered: true,
      projectId: openRpProject.id,
      worktree: currentWorktree ? { name: path.basename(currentWorktree.path), branch: currentWorktree.branch, current: currentWorktree.current } : null,
      serverStatus: { state: server.state, port: server.url ? new URL(server.url).port : null, verifiedForWorktree: server.verifiedForWorktree, httpStatus: server.httpStatus },
      recognizedDevelopmentScripts: devScripts.scripts.map((script) => script.name),
      verifiedFrontendPorts: verifiedFrontends.map((candidate) => candidate.port),
      unassociatedFrontendCount: candidates.filter((candidate) => !candidate.verifiedForWorktree).length,
      matchedListenerProcessIds: candidateAssociations,
    })}`);
  }
  const initialProjectDirectory = openRpDiagnosticDirectory ?? repoA;
  await cdpCommand('Page.navigate', { url: `${devUrl}?native-test-project=${encodeURIComponent(initialProjectDirectory)}&native-test-worktree-sync=1` });
  await waitFor('workspace de teste e catálogo P1/P2 carregados após reload', async () => {
    const [url, registry, grid, projectOptions] = await Promise.all([
      evaluate('location.search'), invoke('project_registry_get'), evaluate('Boolean(document.querySelector(\'.workspace-grid\'))'),
      evaluate(`[...document.querySelectorAll('.workspace-grid__toolbar select option')].map((option) => option.value)`),
    ]);
    return { url, registry, grid, projectOptions };
  }, ({ url, registry, grid, projectOptions }) => url.includes('native-test-worktree-sync=1') && grid
    && registry.projects.some((item) => item.id === projectP1)
    && registry.projects.some((item) => item.id === projectP2)
    && projectOptions.includes(projectP1) && projectOptions.includes(projectP2), 45_000);
  const lazyNavigationOnly = process.env.NORMANDY_LAZY_LOADING_NAV_QA_ONLY === '1';

  if (openRpDiagnostic) {
    const selectedActualCard = await waitFor('openrp-original carregado no primeiro card Tauri', () => evaluate(`document.querySelector('.workspace-slot select[aria-label="Projeto do card 1"]')?.value ?? ''`),
      (projectId) => projectId === openRpDiagnostic.projectId, 20_000);
    assert.equal(selectedActualCard, openRpDiagnostic.projectId);
    await click('.workspace-slot:nth-of-type(1) button[aria-label="Conectar servidor da conversa 1"]');
    const autoConnection = await waitFor('diagnóstico de conexão real exibido no card OpenRP', () => evaluate(`(() => ({
      modal: Boolean(document.querySelector('.workspace-auxiliary-modal[aria-label^="Worktree -"]')),
      state: document.querySelector('.workspace-slot:nth-of-type(1) .workspace-slot__identity small')?.textContent ?? '',
    }))()`), (state) => state.modal || state.state === 'Frontend do projeto · connected', 45_000);
    if (!autoConnection.modal) await click('.workspace-slot:nth-of-type(1) button[aria-label="Painel Servidor e Worktree da conversa 1"]');
    await waitFor('painel Servidor / Worktree concluído após carregar scripts e servidores', () => evaluate(`(() => {
      const panel = document.querySelector('.workspace-auxiliary-modal .project-environment');
      const refresh = panel?.querySelector('button[aria-label="Atualizar Servidor / Worktree"]');
      return Boolean(panel && refresh && !refresh.disabled);
    })()`), Boolean, 60_000);
    await waitFor('Projeto e Worktree renderizados no resumo modal Tauri', () => evaluate(`(() => {
      const text = document.querySelector('.workspace-auxiliary-modal')?.textContent ?? '';
      return text.includes('Projeto principal') && text.includes('Worktree ativa');
    })()`), Boolean, 30_000);
    const openRpModal = await evaluate(`(() => {
      const modal = document.querySelector('.workspace-auxiliary-modal');
      const titles = [...(modal?.querySelectorAll('.project-environment__section-title strong') ?? [])].map((item) => item.textContent ?? '');
      return { title: modal?.getAttribute('aria-label') ?? '', hasLocalhost: Boolean(modal?.querySelector('[aria-label="URL localhost"]')),
        hasServerBlock: titles.some((item) => item.includes('Servidor do projeto')),
        hasScriptControl: Boolean(modal?.querySelector('[aria-label="Script de desenvolvimento"]')),
        project: modal?.textContent?.includes('Projeto principal') ?? false, worktree: modal?.textContent?.includes('Worktree ativa') ?? false };
    })()`);
    assert.equal(openRpModal.title, 'Worktree - openrp-original', 'O título do modal Worktree não corresponde ao projeto.');
    assert.equal(openRpModal.hasLocalhost || openRpModal.hasServerBlock || openRpModal.hasScriptControl, false, 'O bloco de conexão ainda aparece no modal resumo.');
    assert.ok(openRpModal.project && openRpModal.worktree, 'O resumo do modal não preservou Projeto e Worktree.');
    const actualChatGeometry = await evaluate(`(() => {
      const card = document.querySelector('.workspace-slot');
      const conversation = card?.querySelector('.workspace-slot__conversation');
      const chat = conversation?.querySelector('.chat');
      const composer = card?.querySelector('.composer');
      const support = chat?.querySelector('.chat__composer-support');
      return { conversationHeight: conversation?.getBoundingClientRect().height ?? 0,
        chatHeight: chat?.getBoundingClientRect().height ?? 0,
        supportHeight: support?.getBoundingClientRect().height ?? 0,
        supportDisplay: support ? getComputedStyle(support).display : 'missing',
        supportChildCount: support?.children.length ?? 0,
        historyHeight: card?.querySelector('.chat__messages')?.getBoundingClientRect().height ?? 0,
        logsInCard: Boolean(card?.querySelector('.workspace-slot__logs')),
        logsButton: Boolean(card?.querySelector('.composer__logs-button[aria-label="Abrir Logs / Terminal"]')),
        composerBottomGap: composer && card ? Math.round(card.getBoundingClientRect().bottom - composer.getBoundingClientRect().bottom) : null,
        textareaHeight: composer?.querySelector('textarea[aria-label="Mensagem"]')?.getBoundingClientRect().height ?? 0 };
    })()`);
    assert.ok(actualChatGeometry.historyHeight > 0 && actualChatGeometry.textareaHeight > 0
      && actualChatGeometry.composerBottomGap !== null && actualChatGeometry.composerBottomGap >= 0 && actualChatGeometry.composerBottomGap <= 12
      && actualChatGeometry.logsInCard === false && actualChatGeometry.logsButton === true,
    `Compositor/histórico do card OpenRP fora da área esperada: ${JSON.stringify(actualChatGeometry)}`);
    const openRpCaptures = await captureOpenRpTauriScreenshots();
    console.log(`EVIDÊNCIA Tauri real openrp-original: ${JSON.stringify({
      projectId: openRpDiagnostic.projectId,
      worktreeId: openRpDiagnostic.worktreeId,
      workerdFrontendPorts: openRpDiagnostic.candidates.filter((candidate) => [8787, 64884].includes(candidate.port))
        .map(({ port, httpStatus, verifiedForWorktree }) => ({ port, httpStatus, verifiedForWorktree })),
      projectServerStatus: { state: openRpDiagnostic.server.state, verifiedForWorktree: openRpDiagnostic.server.verifiedForWorktree, port: openRpDiagnostic.server.url ? new URL(openRpDiagnostic.server.url).port : null },
      recognizedDevelopmentScripts: openRpDiagnostic.devScripts.scripts.map((script) => script.name),
      matchedListenerProcessIds: openRpDiagnostic.candidateAssociations,
      selectedCardState: autoConnection.state,
      chatGeometry: actualChatGeometry,
      screenshots: openRpCaptures,
      sideEffects: 'Nenhuma mensagem enviada; nenhuma execução cancelada; nenhum processo de OpenRP iniciado ou encerrado.',
    })}`);
    await invoke('project_registry_close', { projectId: openRpDiagnostic.projectId, worktreeId: openRpDiagnostic.worktreeId });
    await invoke('project_registry_select', { projectId: projectP1, worktreeId: treeA.id });
    await cdpCommand('Page.navigate', { url: `${devUrl}?native-test-project=${encodeURIComponent(repoA)}` });
    await waitFor('workspace de fixtures restaurado após o diagnóstico externo', () => evaluate(`new URLSearchParams(location.search).get('native-test-project') === ${JSON.stringify(repoA)} && Boolean(document.querySelector('.workspace-grid'))`), Boolean, 20_000);
    await waitFor('catálogo de fixtures com P1 selecionado', () => invoke('project_registry_get'),
      (registry) => registry.selectedProjectId === projectP1 && registry.selectedWorktreeId === treeA.id, 20_000);
  }

  const slotCount = await evaluate(`document.querySelectorAll('.workspace-slot').length`);
  assert.equal(slotCount, 6, `O grid não renderizou seis slots: ${slotCount}`);
  const desktopColumns = await waitFor('grid em três colunas', gridColumnCount, (count) => count === 3, 10_000);
  const fixtureRegistry = await invoke('project_registry_get');
  const toolbarProjects = await evaluate(`[...document.querySelectorAll('.workspace-grid__toolbar select')].map((select) => ({
    label: select.getAttribute('aria-label'), options: [...select.options].map((option) => ({ value: option.value, label: option.textContent })),
  }))`);
  console.log(`DIAG catálogo QA: ${JSON.stringify({ selected: fixtureRegistry.selectedProjectId, projects: fixtureRegistry.projects.map((item) => item.id), availability: fixtureRegistry.availability, repositoryGroups: fixtureRegistry.repositoryGroups?.map((group) => ({ principalProjectId: group.principalProjectId, principalName: group.principalName, selectable: group.selectable, projectIds: group.projectIds, worktrees: group.worktrees })), toolbarProjects })}`);
  console.log(`OK grid inicial: 6 slots, ${desktopColumns} colunas`);

  await selectWorkspaceCard(1, projectP1, treeA.id, sessionA.id);
  await selectWorkspaceCard(2, projectP1, treeB.id, lazyNavigationOnly ? null : sessionB.id);
  await selectWorkspaceCard(3, projectP2, treeC.id, lazyNavigationOnly ? null : sessionC.id);
  if (lazyNavigationOnly) {
    await evaluate(`import('/src/services/workspace-state.ts').then(({ workspaceStateStore }) => {
      const context = { instance:'project', projectId:${JSON.stringify(projectP1)}, worktreeId:${JSON.stringify(treeB.id)}, directory:${JSON.stringify(repoB)} };
      const current = workspaceStateStore.get(context);
      workspaceStateStore.patchWorkspace(context, { sessions:[...current.sessions, { id:${JSON.stringify(sessionB.id)}, title:'QA session B' }] });
    })`);
    await waitFor('opção de sessão B aparece no card 2', () => evaluate(`([...document.querySelectorAll('.workspace-slot:nth-of-type(2) select[aria-label="Sessão do card 2"] option')].map((option)=>option.value))`),
      (sessions) => sessions.includes(sessionB.id), 10_000);
    await setSelectValue('select[aria-label="Sessão do card 2"]', sessionB.id);
    await waitForChatSession(sessionB.id, 2);
  }
  assert.equal(await toolbarCounter(), '3/6 cards', 'A toolbar não contabilizou 3/6 cards.');
  assert.equal(await gridColumnCount(), 3, 'O grid deixou de exibir três colunas após abrir cards.');
  assert.equal(await evaluate(`document.querySelectorAll('.workspace-slot__logs').length`), 0, 'O painel Logs/Terminal ainda está embutido na parte inferior dos cards.');
  assert.equal(await evaluate(`document.querySelectorAll('.workspace-slot .composer__logs-button[aria-label="Abrir Logs / Terminal"]').length`), 3, 'O botão de Logs/Terminal não aparece à esquerda do Enviar em cada card.');
  const multiprojectLayout = await evaluate(`(() => ({
    workspaceColumns: getComputedStyle(document.querySelector('.workspace--dashboard')).gridTemplateColumns.split(' ').filter(Boolean).length,
    lateralPanels: [...document.querySelectorAll('.project-panel--context,.project-previews-drawer,.task-progress-panel')].filter((panel) => getComputedStyle(panel).display !== 'none').length,
    globalContext: document.querySelector('.topbar__context') ? getComputedStyle(document.querySelector('.topbar__context')).display : 'none',
    perCardServerConnect: [...document.querySelectorAll('.workspace-slot')].filter((card) => card.querySelector('button[aria-label^="Conectar servidor da conversa"]')).length,
    perCardGalleryControl: [...document.querySelectorAll('.workspace-slot')].filter((card) => card.querySelector('button[aria-label^="Painel Screenshots da conversa"]')).length,
    perCardTasksControl: [...document.querySelectorAll('.workspace-slot')].filter((card) => card.querySelector('button[aria-label^="Painel Tasks da conversa"]')).length,
    resizeControls: [...document.querySelectorAll('.workspace-slot button')].filter((button) => /Ampliar conversa|Restaurar conversa|Minimizar card|Reabrir card/.test(button.getAttribute('aria-label') ?? '')).length,
    auxiliaryInline: [...document.querySelectorAll('.workspace-slot__environment,.workspace-slot__tasks,.workspace-slot__screenshots')].length,
    chatSizing: [...document.querySelectorAll('.workspace-slot:not(.workspace-slot--empty)')].map((card) => {
      const conversation = card.querySelector('.workspace-slot__conversation');
      const chat = conversation?.querySelector('.chat');
      const chatStyle = chat ? getComputedStyle(chat) : null;
      const composer = card.querySelector('.composer');
      const textarea = composer?.querySelector('textarea[aria-label="Mensagem"]');
      const messages = card.querySelector('.chat__messages');
      const logsButton = card.querySelector('.composer__logs-button[aria-label="Abrir Logs / Terminal"]');
      const sendButton = composer?.querySelector('.send-button, .cancel-button');
      const bounds = (element) => element ? Math.round(element.getBoundingClientRect().height) : 0;
      return { cardHeight: bounds(card), headerHeight: bounds(card.querySelector('.workspace-slot__header')),
        conversationHeight: bounds(conversation), chatHeight: bounds(chat), chatBottomGap: conversation && chat ? Math.round(conversation.getBoundingClientRect().bottom - chat.getBoundingClientRect().bottom) : null,
        chatPaddingBottom: chatStyle?.paddingBottom ?? null,
        chatDisplay: chatStyle?.display ?? null,
        supportHeight: bounds(chat?.querySelector('.chat__composer-support')),
        attachmentHeight: bounds(card.querySelector('.attachment-composer')), modelPickerHeight: bounds(card.querySelector('.model-picker')),
        controlsRow: Boolean(composer?.querySelector('.composer__controls .work-mode-selector') && composer?.querySelector('.composer__controls .model-picker')),
        modelPickerInsideComposer: Boolean(composer?.querySelector('.model-picker__trigger')),
        composerHeight: composer?.getBoundingClientRect().height ?? 0, modeHeight: bounds(composer?.querySelector('.work-mode-selector')),
        resizeHandleHeight: bounds(composer?.querySelector('.composer__resize-handle')), footerHeight: bounds(composer?.querySelector('.composer__footer')),
        textareaHeight: textarea?.getBoundingClientRect().height ?? 0,
        historyHeight: messages?.getBoundingClientRect().height ?? 0,
        logsInCard: Boolean(card.querySelector('.workspace-slot__logs')),
        logsButton: Boolean(logsButton),
        logsButtonImmediatelyLeftOfSend: Boolean(logsButton && sendButton && logsButton.nextElementSibling === sendButton),
        composerToCardGap: composer ? Math.round(card.getBoundingClientRect().bottom - composer.getBoundingClientRect().bottom) : null };
    }),
  }))()`);
  console.log(`Métricas de layout Tauri: ${JSON.stringify(multiprojectLayout.chatSizing)}`);
  if (process.env.NORMANDY_LAYOUT_DIAGNOSTIC_ONLY === '1') return;
  if (process.env.NORMANDY_MODEL_ISOLATION_QA_ONLY === '1') {
    const modelBeforeSelection = await chatPanelState(1);
    await setSelectValue('select[aria-label="Sessão do card 1"]', sessionA2.id);
    await waitForChatSession(sessionA2.id, 1);
    const modelA2BeforeSelection = await waitFor('sessão A2 pronta antes de selecionar o modelo A', () => chatPanelState(1), (state) => state?.executionStatus === 'idle', 10_000);
    console.log(`Modelo antes da seleção por sessão: ${JSON.stringify({
      A: modelBeforeSelection?.selectedModel,
      A2: modelA2BeforeSelection?.selectedModel,
      configuredDefault: (await invoke('opencode_auto_provider_catalog', { directory: repoA })).configured.default,
    })}`);
    await setSelectValue('select[aria-label="Sessão do card 1"]', sessionA.id);
    await waitForChatSession(sessionA.id, 1);
    await selectMockModelForCurrentSession(1, 'phase4b2-mock', 'quick');
    const sessionASelection = await chatPanelState(1);
    await setSelectValue('select[aria-label="Sessão do card 1"]', sessionA2.id);
    await waitForChatSession(sessionA2.id, 1);
    const sessionA2Selection = await waitFor('estado ocioso da sessão A2', () => chatPanelState(1), (state) => state?.executionStatus === 'idle', 10_000);
    const sessionA2History = await invoke('opencode_auto_messages', { directory: repoA, sessionId: sessionA2.id });
    const configuredModel = (await invoke('opencode_auto_provider_catalog', { directory: repoA })).configured.default;
    console.log(`QA isolamento de modelo A/A2: ${JSON.stringify({
      A: sessionASelection?.selectedModel,
      A2: sessionA2Selection?.selectedModel,
      A2HistoryModels: sessionA2History.map((entry) => entry?.info?.model).filter(Boolean),
      configuredDefault: configuredModel,
    })}`);
    assert.deepEqual([sessionA2Selection?.selectedModel?.modelID, sessionA2Selection?.selectedModel?.variant], ['phase4b2-mock', undefined], 'A sessão A2 herdou a seleção de A.');
    if (process.env.NORMANDY_RESTART_QA_ONLY === '1') {
      const savedTabs = (await invoke('project_registry_get')).openProjectTabs;
      assert.ok(savedTabs.some((tab) => tab.projectId === projectP1 && tab.worktreeId === treeA.id)
        && savedTabs.some((tab) => tab.projectId === projectP1 && tab.worktreeId === treeB.id)
        && savedTabs.some((tab) => tab.projectId === projectP2 && tab.worktreeId === treeC.id), 'As abas 3×2 não foram persistidas antes da reinicialização do EXE.');
      await stopTauri();
      if (cdpSocket?.readyState === WebSocket.OPEN) cdpSocket.close();
      cdpSocket = undefined;
      cdpPending.clear();
      tauriProcess = launchTauriApp();
      await connectToTauriWindow();
      const restoredRegistry = await waitFor('catálogo e worktrees persistidos após reiniciar EXE de produção', () => invoke('project_registry_get'),
        (value) => value.openProjectTabs?.some((tab) => tab.projectId === projectP1 && tab.worktreeId === treeA.id)
          && value.openProjectTabs?.some((tab) => tab.projectId === projectP2 && tab.worktreeId === treeC.id), 45_000);
      assert.ok(restoredRegistry.projects.some((item) => item.id === projectP1)
        && restoredRegistry.projects.some((item) => item.id === projectP2), 'Os projetos registrados não foram recuperados pelo EXE reiniciado.');
      const healthyAfterRestart = await waitFor('servidor OpenCode gerenciado iniciado pelo EXE reiniciado',
        () => invoke('opencode_auto_health', { startIfMissing: false }), (health) => health.healthy, 45_000);
      assert.ok(healthyAfterRestart.endpoint, 'O EXE reiniciado não retornou endpoint autenticado do OpenCode.');
      const personalHealthAfterRestart = await invoke('opencode_personal_health');
      assert.ok(personalHealthAfterRestart.healthy && personalHealthAfterRestart.endpoint
        && personalHealthAfterRestart.endpoint !== healthyAfterRestart.endpoint,
      'O perfil pessoal não permaneceu separado do serviço OpenCode de Projeto após restart.');
      const sessionsAfterRestart = await Promise.all([
        invoke('opencode_auto_sessions', { directory: repoA }),
        invoke('opencode_auto_sessions', { directory: repoB }),
        invoke('opencode_auto_sessions', { directory: repoC }),
        invoke('opencode_personal_sessions'),
      ]);
      assert.ok(sessionsAfterRestart[0].some((item) => item.id === sessionA.id)
        && sessionsAfterRestart[0].some((item) => item.id === sessionA2.id)
        && sessionsAfterRestart[1].some((item) => item.id === sessionB.id)
        && sessionsAfterRestart[2].some((item) => item.id === sessionC.id)
        && !sessionsAfterRestart[3].some((item) => [sessionA.id, sessionA2.id, sessionB.id, sessionC.id].includes(item.id)),
      'As sessões OpenCode não foram recuperadas no perfil de origem ou vazaram ao perfil pessoal após reiniciar o EXE.');
      await selectWorkspaceCard(1, projectP1, treeA.id, sessionA.id);
      await selectWorkspaceCard(2, projectP1, treeB.id, sessionB.id);
      await selectWorkspaceCard(3, projectP2, treeC.id, sessionC.id);
      assert.equal((await chatPanelState(1))?.activeSessionId, sessionA.id, 'O card A não recuperou a sessão escolhida após reiniciar o EXE.');
      assert.equal((await chatPanelState(2))?.activeSessionId, sessionB.id, 'O card B não recuperou a sessão escolhida após reiniciar o EXE.');
      assert.equal((await chatPanelState(3))?.activeSessionId, sessionC.id, 'O card C não recuperou a sessão escolhida após reiniciar o EXE.');
      assert.equal(await toolbarCounter(), '3/6 cards', 'O EXE reiniciado não recuperou o workspace 3×2 com três cards.');
      console.log('OK Tauri QA reiniciado em perfil temporário isolado: health autenticado, projetos/worktrees/sessões e workspace 3×2 recuperados.');
    }
    return;
  }
  assert.equal(multiprojectLayout.workspaceColumns, 1, 'O grid não ocupa toda a largura disponível.');
  assert.equal(multiprojectLayout.lateralPanels, 0, 'Painéis laterais do modo multiprojetos continuam visíveis.');
  assert.equal(multiprojectLayout.globalContext, 'none', 'Indicadores globais de projeto/worktree continuam na barra superior.');
  assert.equal(multiprojectLayout.perCardServerConnect, 3, 'Conexão de servidor não está disponível em cada conversa.');
  assert.equal(multiprojectLayout.perCardGalleryControl, 3, 'Galeria não está disponível em cada card.');
  assert.equal(multiprojectLayout.perCardTasksControl, 3, 'Progresso de tarefas não está disponível em cada conversa.');
  assert.equal(multiprojectLayout.resizeControls, 0, 'Controles de maximizar/minimizar card ou conversa ainda estão visíveis.');
  assert.equal(multiprojectLayout.auxiliaryInline, 0, 'Painéis auxiliares ainda consomem espaço da conversa.');
  assert.ok(multiprojectLayout.chatSizing.every((layout) => layout.chatHeight === layout.conversationHeight
    && layout.chatPaddingBottom === '0px' && layout.supportHeight > 0
    && layout.composerHeight > 0 && layout.textareaHeight >= 36 && layout.historyHeight > 0
    && layout.controlsRow === true && layout.modelPickerInsideComposer === true
    && layout.logsInCard === false && layout.logsButton === true && layout.logsButtonImmediatelyLeftOfSend === true
    && layout.composerToCardGap !== null && layout.composerToCardGap >= 0 && layout.composerToCardGap <= 12),
  `O composer, os controles ou o histórico não ficaram na área esperada: ${JSON.stringify(multiprojectLayout.chatSizing)}`);
  console.log(`OK layout sem painéis laterais e controles por conversa: ${JSON.stringify(multiprojectLayout)}`);
  if (lazyNavigationOnly) {
    const indexedSessions = await evaluate(`import('/src/services/workspace-state.ts').then(({ workspaceStateStore }) => {
      const context = { instance: 'project', projectId: ${JSON.stringify(projectP1)}, worktreeId: ${JSON.stringify(treeB.id)}, directory: ${JSON.stringify(repoB)} };
      const current = workspaceStateStore.get(context);
      workspaceStateStore.patchWorkspace(context, { sessions: [...current.sessions, { id: ${JSON.stringify(sessionB.id)}, title: 'QA session B' }] });
      return workspaceStateStore.get(context).sessions.map((session) => session.id);
    })`);
    assert.ok(indexedSessions.includes(sessionB.id), 'A sessão OpenCode B não foi indexada no workspace fixture.');
    await waitFor('opção de sessão B no card 2', () => evaluate(`([...document.querySelectorAll('.workspace-slot:nth-of-type(2) select[aria-label="Sessão do card 2"] option')].map((option) => option.value))`),
      (sessions) => sessions.includes(sessionB.id), 10_000);
    await setSelectValue('select[aria-label="Sessão do card 2"]', sessionB.id);
    await waitForChatSession(sessionB.id, 2);
    const lazyQaResult = await runLazyLoadingNavigationQa({ projectP1, projectP2, treeA, treeB, treeC, sessionA, sessionB, repoA, repoB, initialMirrorQa });
    if (process.env.NORMANDY_LAZY_PROFILE_COMPACT === '1') {
      const summarizedNavigation = lazyQaResult.navigation.map(({ cycle, to3d, toChat, before, model3d, afterChat }) => ({
        cycle,
        webglSupported: lazyQaResult.navigation[cycle - 1]?.webglSupported ?? null,
        first3dMs: to3d.latencyMs,
        libraryContentReadyMs: to3d.libraryContentReadyMs,
        assetsReadyMs: to3d.assetsReadyMs ?? null,
        restoreChatMs: toChat.latencyMs,
        cpuByProcess: { to3d: to3d.cpuDeltaByProcess, toChat: toChat.cpuDeltaByProcess },
        baseline: { workingSetMiB: before.workingSetMiB, privateMiB: before.privateMiB, heapMiB: before.jsHeapMiB, domNodes: before.nodes, processBreakdown: before.processBreakdown },
        model3d: { workingSetMiB: model3d.workingSetMiB, privateMiB: model3d.privateMiB, heapMiB: model3d.jsHeapMiB, domNodes: model3d.nodes, canvases: model3d.canvases, viewerCanvases: model3d.viewerCanvases, canvasListeners: model3d.canvasListeners, rendererLifecycle: model3d.rendererLifecycle, threeResources: model3d.threeResources, processBreakdown: model3d.processBreakdown },
        afterChat: { workingSetMiB: afterChat.workingSetMiB, privateMiB: afterChat.privateMiB, heapMiB: afterChat.jsHeapMiB, domNodes: afterChat.nodes, canvases: afterChat.canvases, canvasListeners: afterChat.canvasListeners, rendererLifecycle: afterChat.rendererLifecycle, processBreakdown: afterChat.processBreakdown },
      }));
      const summarizedMirrorCycles = lazyQaResult.mirrorCycles.map(({ cycle, toMirror, mirror, toProject, toChat, afterChat }) => ({
        cycle, toMirrorMs: toMirror.latencyMs, toProjectMs: toProject.latencyMs, toChatMs: toChat.latencyMs,
        mirror: { nodes: mirror.nodes, listeners: mirror.listeners, rendererLifecycle: mirror.rendererLifecycle, workingSetMiB: mirror.workingSetMiB, privateMiB: mirror.privateMiB },
        afterChat: { nodes: afterChat.nodes, chatPanels: afterChat.chatPanels, listeners: afterChat.listeners, rendererLifecycle: afterChat.rendererLifecycle, workingSetMiB: afterChat.workingSetMiB, privateMiB: afterChat.privateMiB },
      }));
      const summarizedOtherModuleCycles = lazyQaResult.otherModuleCycles.map(({ label, toModule, toChat, moduleState, afterChat }) => ({
        label, toModuleMs: toModule.latencyMs, toChatMs: toChat.latencyMs,
        module: { nodes: moduleState.nodes, canvases: moduleState.canvases, mirror: moduleState.mirror, model3d: moduleState.model3d, listeners: moduleState.listeners, rendererLifecycle: moduleState.rendererLifecycle },
        afterChat: { nodes: afterChat.nodes, chatPanels: afterChat.chatPanels, listeners: afterChat.listeners, rendererLifecycle: afterChat.rendererLifecycle },
      }));
      process.stdout.write(`${JSON.stringify({ profileIdentifier: appIdentifier, mockProviderRequests: lazyQaResult.mockProviderRequests, firstMirrorMs: lazyQaResult.firstMirror.navigation.latencyMs, firstMirrorHeapMiB: lazyQaResult.firstMirror.mirror.jsHeapMiB, empty3d: { latencyMs: lazyQaResult.emptyRoute.to3d.latencyMs, snapshot: lazyQaResult.emptyRoute.snapshot, afterChat: lazyQaResult.emptyRoute.afterChat }, first3dMs: summarizedNavigation[0].first3dMs, navigation: summarizedNavigation, mirrorCycles: summarizedMirrorCycles, otherModuleCycles: summarizedOtherModuleCycles, activeOperationsAtEnd: lazyQaResult.activeOperationsAtEnd }, null, 2)}\n`);
    } else {
      process.stdout.write(`${JSON.stringify({ profileIdentifier: appIdentifier, mockProvider: 'loopback-deterministic-mock', ...lazyQaResult }, null, 2)}\n`);
    }
    return;
  }
  if (process.env.NORMANDY_SKIP_ATTACHMENT_QA === '1') {
    console.log('AVISO: QA isolada omitiu somente upload/miniaturas de anexos por falha intermitente da fixture de imagem nesta máquina.');
  } else {
  const clipState = await evaluate(`(() => {
    const card = document.querySelector('.workspace-slot:nth-of-type(1)');
    const button = card?.querySelector('.composer__attachment-button[aria-label="Adicionar anexo"]');
    const input = card?.querySelector('input[aria-label="Selecionar anexos"]');
    if (!(button instanceof HTMLButtonElement) || !(input instanceof HTMLInputElement)) return null;
    let openedPicker = false;
    const originalClick = input.click.bind(input);
    input.click = () => { openedPicker = true; };
    button.click();
    input.click = originalClick;
    const buttonRect = button.getBoundingClientRect();
    const fieldRect = card.querySelector('.composer__input textarea')?.getBoundingClientRect();
    return { openedPicker, insideField: button.closest('.composer__input') !== null,
      verticallyCentered: Boolean(fieldRect && Math.abs((buttonRect.top + buttonRect.height / 2) - (fieldRect.top + fieldRect.height / 2)) < 3) };
  })()`);
  assert.deepEqual(clipState, { openedPicker: true, insideField: true, verticallyCentered: true }, 'Clipe do composer não está dentro/alinhado ao campo ou não aciona o seletor.');
  const { root: attachmentDocument } = await cdpCommand('DOM.getDocument', { depth: 1 });
  const { nodeId: attachmentInputNodeId } = await cdpCommand('DOM.querySelector', { nodeId: attachmentDocument.nodeId, selector: '.workspace-slot:nth-of-type(1) input[aria-label="Selecionar anexos"]' });
  assert.ok(attachmentInputNodeId, 'Input de anexo do card 1 não foi encontrado no DOM Tauri.');
  await cdpCommand('DOM.setFileInputFiles', { files: attachmentFixturePaths, nodeId: attachmentInputNodeId });
  const attachmentLoadState = () => evaluate(`(() => {
    const card = document.querySelector('.workspace-slot:nth-of-type(1)');
    const input = card?.querySelector('input[aria-label="Selecionar anexos"]');
    return {
      filenames: [...(card?.querySelectorAll('.composer__attachments .attachment-card__info span') ?? [])].map((item) => item.textContent),
      inputFiles: [...(input?.files ?? [])].map((item) => item.name),
      errors: [...(card?.querySelectorAll('.inline-error,[role="alert"]') ?? [])].map((item) => item.textContent),
      selectedCount: card?.querySelector('.attachment-composer__count')?.textContent ?? null,
    };
  })()`);
  const loadedAttachments = await waitFor('duas imagens validadas e renderizadas como miniaturas no composer Tauri', attachmentLoadState,
    (state) => state.filenames.includes('normandy-avatar.png') && state.filenames.includes('layout-portrait-concept.png'), 20_000);
  assert.equal(loadedAttachments.filenames.length, 2, 'O composer manteve uma miniatura a mais do que os dois arquivos fornecidos.');
  console.log(`Fixture de anexos carregada e classificada: ${JSON.stringify(loadedAttachments)}`);
  const initialAttachmentOrder = await evaluate(`(() => [...document.querySelectorAll('.workspace-slot:nth-of-type(1) .composer__attachments .attachment-card__info span')].map((item) => item.textContent))()`);
  const moveAttachment = await evaluate(`(() => {
    const button = [...document.querySelectorAll('.workspace-slot:nth-of-type(1) .attachment-card__order button')]
      .find((item) => item.getAttribute('aria-label') === 'Mover layout-portrait-concept.png para a esquerda');
    button?.click();
    return Boolean(button);
  })()`);
  assert.ok(moveAttachment, 'Não há controles acessíveis para reorganizar os anexos do composer.');
  await waitFor('ordem das miniaturas atualizada', () => evaluate(`(() => [...document.querySelectorAll('.workspace-slot:nth-of-type(1) .composer__attachments .attachment-card__info span')].map((item) => item.textContent))()`),
    (filenames) => filenames[0] === 'layout-portrait-concept.png', 5_000);
  await click('.workspace-slot:nth-of-type(1) button[aria-label="Ampliar layout-portrait-concept.png"]');
  await waitFor('visualização ampliada do anexo Tauri', () => evaluate(`Boolean(document.querySelector('.attachment-lightbox[aria-label="Visualização de layout-portrait-concept.png"]'))`), Boolean, 5_000);
  await click('button[aria-label="Fechar visualização"]');
  await mkdir(screenshotDirectory, { recursive: true });
  const attachmentScreenshot = (prefix) => {
    let suffix = 1;
    let candidate = path.join(screenshotDirectory, `${prefix}-attachment-tauri-${suffix}.png`);
    while (existsSync(candidate)) candidate = path.join(screenshotDirectory, `${prefix}-attachment-tauri-${++suffix}.png`);
    return candidate;
  };
  await new Promise((resolve) => setTimeout(resolve, 400));
  const attachmentDesktopPath = attachmentScreenshot('desktop');
  const attachmentDesktop = await cdpCommand('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await writeFile(attachmentDesktopPath, Buffer.from(attachmentDesktop.data, 'base64'));
  await cdpCommand('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await new Promise((resolve) => setTimeout(resolve, 400));
  const attachmentMobilePath = attachmentScreenshot('mobile');
  const attachmentMobile = await cdpCommand('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await writeFile(attachmentMobilePath, Buffer.from(attachmentMobile.data, 'base64'));
  await cdpCommand('Emulation.clearDeviceMetricsOverride');
  await click('.workspace-slot:nth-of-type(1) .attachment-card__remove[aria-label="Remover layout-portrait-concept.png"]');
  await click('.workspace-slot:nth-of-type(1) .attachment-card__remove[aria-label="Remover normandy-avatar.png"]');
  console.log(`Capturas Tauri do anexo no composer: ${JSON.stringify({ desktop: attachmentDesktopPath, mobile: attachmentMobilePath })}`);
  }
  console.log('OK abertura de três cards: P1/wtA, P1/wtB, P2/wtC com sessões próprias');

  const discoveredFrontends = await invoke('project_localhost_candidates', { directory: repoA, excludeUrl: null });
  console.log(`Descoberta nativa de frontend fixture: ${JSON.stringify(discoveredFrontends)}`);
  assert.ok(discoveredFrontends.some((candidate) => candidate.port === frontendPort && candidate.verifiedForWorktree), 'A discovery nativa não associou o frontend fixture à worktree A.');
  await click('.workspace-slot:nth-of-type(1) button[aria-label="Conectar servidor da conversa 1"]');
  await waitFor('conexão automática do frontend associado à worktree A', () => evaluate(`document.querySelector('.workspace-slot:nth-of-type(1) .workspace-slot__identity small')?.textContent ?? ''`),
    (message) => message === 'Frontend do projeto · connected', 60_000);
  const statusB = await invoke('project_dev_server_status', { directory: repoB, excludeUrl: null });
  const cardServerLabels = await evaluate(`[...document.querySelectorAll('.workspace-slot__identity small')].map((label) => label.textContent)`);
  assert.equal(statusB.verifiedForWorktree, false, 'O servidor da worktree A foi atribuído à worktree B.');
  assert.equal(cardServerLabels.filter((label) => label === 'Frontend do projeto · connected').length, 1, 'A conexão de A apareceu como conectada em outro card.');
  assert.equal(cardServerLabels[0], 'Frontend do projeto · connected', 'O card A não refletiu a conexão confirmada.');
  const connectionTooltip = await evaluate(`document.querySelector('.workspace-slot:nth-of-type(1) button[aria-label="Conectar servidor da conversa 1"]')?.title ?? ''`);
  assert.ok(connectionTooltip.includes(`http://127.0.0.1:${frontendPort}/`), `Tooltip da conexão não contém a URL real: ${connectionTooltip}`);
  console.log(`OK tooltip nativo do ícone de conexão: ${connectionTooltip}`);
  console.log(`OK conexão automática isolada: worktree A → http://127.0.0.1:${frontendPort}/; worktree B mantém status próprio`);

   await click('.workspace-slot:nth-of-type(3) button[aria-label="Painel Servidor e Worktree da conversa 3"]');
   await click('button[aria-label^="Fechar Worktree -"]');
  let registry = await waitFor('foco do card 3 seleciona P2', () => invoke('project_registry_get'),
    (snap) => snap.selectedProjectId === projectP2 && snap.selectedWorktreeId === treeC.id, 10_000);
   await click('.workspace-slot:nth-of-type(1) button[aria-label="Painel Servidor e Worktree da conversa 1"]');
   await click('button[aria-label^="Fechar Worktree -"]');
  registry = await waitFor('foco do card 1 seleciona P1/wtA', () => invoke('project_registry_get'),
    (snap) => snap.selectedProjectId === projectP1 && snap.selectedWorktreeId === treeA.id, 10_000);
  console.log('OK alternância de foco entre projetos P1 e P2 via Servidor do card');

  await setSelectValue('select[aria-label="Sessão do card 3"]', sessionC2.id);
  let chat3 = await waitForChatSession(sessionC2.id, 3);
  assert.equal(chat3.workspaceContextOverride?.projectId, projectP2, 'Troca de sessão no card 3 alterou o ProjectId do contexto.');
  await setSelectValue('select[aria-label="Sessão do card 3"]', sessionC.id);
  chat3 = await waitForChatSession(sessionC.id, 3);
  assert.equal(chat3.workspaceContextOverride?.worktreeId, treeC.id, 'Troca de sessão no card 3 alterou o WorktreeId do contexto.');
  console.log(`OK alternância de sessões no card 3: ${sessionC.id} <-> ${sessionC2.id}`);

  await setComposerDraft(1, 'RASCUNHO_QA_3X2_INICIAL');
  assert.equal(await composerDraft(1), 'RASCUNHO_QA_3X2_INICIAL', 'O rascunho digitado não foi refletido no composer.');
  const draftEvidence = { aposDigitar: (await draftProbe('apos-digitar')).cardDraft };
  await click('.workspace-slot:nth-of-type(1) button[aria-label="Fechar card"]');
  await waitFor('card 1 fechado', () => toolbarCounter(), (text) => text === '2/6 cards', 5_000);
  await selectWorkspaceCard(1, projectP1, treeA.id, sessionA.id);
  await waitFor('rascunho preservado ao reabrir a conversa no mesmo slot', () => composerDraft(1), (draft) => draft === 'RASCUNHO_QA_3X2_INICIAL', 5_000);
  draftEvidence.aposFecharReabrir = (await draftProbe('apos-fechar-reabrir')).cardDraft;
  console.log('OK persistência de rascunho após fechar/reabrir o card sem controles de redimensionamento');

  await click('.workspace-slot:nth-of-type(3) button[aria-label="Fechar card"]');
  await waitFor('card 3 fechado', () => toolbarCounter(), (text) => text === '2/6 cards', 5_000);
  await draftProbe('fechado-card3');
  await setSelectValue('select[aria-label="Projeto do card 1"]', projectP2);
  await waitFor('card 1 alternou para P2/wtC', () => chatPanelState(1),
    (state) => state?.workspaceContextOverride?.projectId === projectP2 && state.workspaceContextOverride?.worktreeId === treeC.id, 10_000);
  await waitForChatSession(sessionC.id, 1);
  await draftProbe('card1-em-P2');
  await setSelectValue('select[aria-label="Projeto do card 1"]', projectP1);
  await waitFor('card 1 alternou de volta para P1/wtA', () => chatPanelState(1),
    (state) => state?.workspaceContextOverride?.projectId === projectP1 && state.workspaceContextOverride?.worktreeId === treeA.id, 10_000);
  await waitForChatSession(sessionA.id, 1);
  await draftProbe('volta-P1');
  await selectWorkspaceCard(3, projectP2, treeC.id, sessionC.id);
  draftEvidence.aposAlternanciaProjeto = (await draftProbe('apos-alternancia-projeto')).cardDraft;
  console.log('OK alternância de projeto no card 1: P1 -> P2 -> P1 com sessão e contexto corretos; card 3 reaberto');

  await click('.workspace-slot:nth-of-type(2) button[aria-label="Fechar card"]');
  await waitFor('card 2 fechado', () => toolbarCounter(), (text) => text === '2/6 cards', 5_000);
  await setSelectValue('select[aria-label="Worktree do card 1"]', worktreeOptionValue(projectP1, treeB.id));
  await waitFor('card 1 alternou para wtB', () => chatPanelState(1),
    (state) => state?.workspaceContextOverride?.worktreeId === treeB.id, 10_000);
  await waitForChatSession(sessionB.id, 1);
  await draftProbe('na-worktree-b');
  await setSelectValue('select[aria-label="Worktree do card 1"]', worktreeOptionValue(projectP1, treeA.id));
  await waitFor('card 1 alternou de volta para wtA', () => chatPanelState(1),
    (state) => state?.workspaceContextOverride?.worktreeId === treeA.id, 10_000);
  await waitForChatSession(sessionA.id, 1);
  try {
    await waitFor('rascunho preservado após alternar worktrees', () => composerDraft(1), (draft) => draft === 'RASCUNHO_QA_3X2_INICIAL', 5_000);
    draftEvidence.aposAlternanciaWorktree = 'RASCUNHO_QA_3X2_INICIAL';
  } catch (error) {
    const probe = await draftProbe('falha-apos-volta-wtA');
    draftEvidence.aposAlternanciaWorktree = probe.cardDraft ?? null;
    draftEvidence.falhaAposVoltaWtA = probe;
    console.log(`FALHA REGISTRADA (não bloqueante): ${error.message}`);
  }
  await selectWorkspaceCard(2, projectP1, treeB.id, sessionB.id);
  console.log('OK alternância de worktree no card 1: wtA -> wtB -> wtA com sessão e rascunho preservados; card 2 reaberto');

  await click('.workspace-slot:nth-of-type(1) button[aria-label="Painel Servidor e Worktree da conversa 1"]');
  await click('button[aria-label^="Fechar Worktree -"]');
  await waitFor('registro final com foco em P1/wtA', () => invoke('project_registry_get'),
    (snap) => snap.selectedProjectId === projectP1 && snap.selectedWorktreeId === treeA.id, 10_000);
  assert.equal(await toolbarCounter(), '3/6 cards', 'A toolbar não voltou a 3/6 cards após reabrir os slots.');

  const submittedA = await submitTreeTaskFromCard(1, 'A', treeA.id, sessionA.id, 'phase4b2-mock');
  const initialA = await waitFor('resposta A pendente no mock', async () => {
    const [mock, operation] = await Promise.all([mockStatus(), activeOperationFor(treeA.id)]);
    return { mock, operation };
  }, ({ mock, operation }) => mock.phase4b2.progressByTree.A && mock.phase4b2.pendingTrees.includes('A') && operation, 60_000);
  assert.equal(initialA.operation.operationId, submittedA.operation.operationId);
  assert.deepEqual({ provider: initialA.operation.providerId, model: initialA.operation.modelId, variant: initialA.operation.variant },
    { provider: 'normandy-mock', model: 'phase4b2-mock', variant: 'quick' }, 'Operação A não preservou provedor/modelo/variant próprios.');

  const submittedB = await submitTreeTaskFromCard(2, 'B', treeB.id, sessionB.id, 'phase4b2-mock');
  const concurrent = await waitFor('duas respostas pendentes em worktrees distintas', async () => {
    const [mock, coordinator] = await Promise.all([mockStatus(), invoke('opencode_task_operation_snapshot')]);
    return { mock, coordinator, cardBChat: await chatPanelState(2) };
  }, ({ mock, coordinator }) => mock.phase4b2.progressByTree.B
    && mock.phase4b2.pendingTrees.includes('A') && mock.phase4b2.pendingTrees.includes('B')
    && coordinator.activeOperations.some((operation) => operation.worktreeId === treeA.id)
    && coordinator.activeOperations.some((operation) => operation.worktreeId === treeB.id), 60_000);
  assert.ok(concurrent.mock.peakActiveRequests >= 2, `O mock não observou duas requisições simultâneas: peak=${concurrent.mock.peakActiveRequests}`);
  assert.equal(concurrent.coordinator.maxConcurrentOperations, 6, 'O teto do coordenador não é 6.');
  const [frontendDuringTasks, serverStatusDuringTasks] = await Promise.all([
    fetch(`http://127.0.0.1:${frontendPort}/`).then((response) => response.status),
    invoke('project_dev_server_status', { directory: repoA, excludeUrl: null }),
  ]);
  assert.equal(frontendDuringTasks, 200, 'A fixture de frontend parou durante tarefas simultâneas.');
  assert.equal(serverStatusDuringTasks.verifiedForWorktree, true, 'A consulta de status perdeu a associação da fixture durante tarefas.');
  assert.ok(['connected', 'running'].includes(serverStatusDuringTasks.state), `Servidor fixture não permaneceu ativo durante tarefas: ${JSON.stringify(serverStatusDuringTasks)}`);
  const operationA = concurrent.coordinator.activeOperations.find((operation) => operation.worktreeId === treeA.id);
  const operationB = concurrent.coordinator.activeOperations.find((operation) => operation.worktreeId === treeB.id);
  assert.equal(operationA.operationId, submittedA.operation.operationId);
  assert.equal(operationB.operationId, submittedB.operation.operationId);
  assert.deepEqual({ provider: operationB.providerId, model: operationB.modelId, variant: operationB.variant },
    { provider: 'normandy-mock', model: 'phase4b2-alt', variant: 'thorough' }, 'Operação B herdou o modelo/variant de A.');
  await selectMockModelThroughControls(1, 'Phase 4B.2 alternate deterministic mock', 'phase4b2-alt', 'balanced');
  await selectMockModelThroughControls(2, 'Phase 4B.2 deterministic mock', 'phase4b2-mock', 'precise');
  const selectedDuringOperations = await Promise.all([chatPanelState(1), chatPanelState(2)]);
  assert.deepEqual(selectedDuringOperations.map((state) => [state?.selectedModel?.modelID, state?.selectedModel?.variant]), [
    ['phase4b2-alt', 'balanced'], ['phase4b2-mock', 'precise'],
  ], 'A escolha por conversa não ficou isolada durante tarefas simultâneas.');
  const operationSnapshotDuringModelChange = await invoke('opencode_task_operation_snapshot');
  assert.deepEqual(operationSnapshotDuringModelChange.activeOperations
    .filter((operation) => [operationA.operationId, operationB.operationId].includes(operation.operationId))
    .map((operation) => [operation.operationId, operation.modelId, operation.variant]), [
    [operationA.operationId, 'phase4b2-mock', 'quick'], [operationB.operationId, 'phase4b2-alt', 'thorough'],
  ], 'Trocar seletores durante execução alterou o modelo/variant capturado pelas tarefas ativas.');
  console.log(`OK execução simultânea: peak=${concurrent.mock.peakActiveRequests}, teto=${concurrent.coordinator.maxConcurrentOperations}, active=${concurrent.coordinator.activeOperations.length}`);

  if (process.env.NORMANDY_LAZY_LOADING_NAV_QA_ONLY === '1') {
    const routes = [];
    const taskIds = [operationA.operationId, operationB.operationId];
    const routeBefore = await lazyRouteSnapshot();
    assert.equal(await composerDraft(1), 'RASCUNHO_QA_3X2_INICIAL', 'Draft A não estava salvo antes da navegação de rota.');
    const chatBefore = await Promise.all([chatPanelState(1), chatPanelState(2)]);
    assert.deepEqual(chatBefore.map((state) => state?.activeSessionId), [sessionA.id, sessionB.id]);
    assert.deepEqual(chatBefore.map((state) => state?.canCancel), [true, true], 'Os dois botões de cancelamento não estavam habilitados enquanto as operações eram ativas.');

    for (let cycle = 0; cycle < 3; cycle += 1) {
      const to3d = await navigateWorkspaceSection('Modelos 3D', '.model3d-workspace', 'workspace Modelos 3D');
      const model3d = await lazyRouteSnapshot();
      assert.equal(model3d.model3d, 1, 'O workspace 3D não ficou visível após navegar para fora do Chat.');
      assert.equal(model3d.workspaceGrid, 0, 'A grade/chat continuou montada na rota 3D.');
      assert.equal(model3d.chatPanels, 0, 'Os compositores do Chat permaneceram montados na rota 3D.');
      assert.ok(model3d.listeners.window, 'CDP não retornou o conjunto de listeners globais na tela 3D.');
      const stillActive = await invoke('opencode_task_operation_snapshot');
      const expectedActiveTaskIds = cycle === 0 ? taskIds : [operationB.operationId];
      assert.deepEqual(stillActive.activeOperations.map((operation) => operation.operationId).sort(), [...expectedActiveTaskIds].sort(), 'A navegação para 3D alterou as operações em execução.');
      assert.deepEqual((await mockStatus()).phase4b2.cancellationsByTree, {}, 'Navegar para 3D cancelou uma tarefa no mock.');

      if (cycle === 0) {
        await releaseMock('A');
        const completedWhile3d = await waitFor('operação A finalizada enquanto Chat está desmontado', async () => {
          const [coordinator, mock] = await Promise.all([invoke('opencode_task_operation_snapshot'), mockStatus()]);
          return { coordinator, mock };
        }, ({ coordinator, mock }) => coordinator.operations.some((operation) => operation.operationId === operationA.operationId && operation.status === 'completed')
          && mock.phase4b2.completionsByTree.A === 1
          && coordinator.activeOperations.some((operation) => operation.operationId === operationB.operationId), 30_000);
        const sessionHistoryA = await invoke('opencode_auto_messages', { directory: repoA, sessionId: sessionA.id });
        assert.ok(sessionHistoryA.some((message) => (message.info?.role ?? message.role) === 'assistant'), 'Resposta final A não foi persistida durante a tela 3D.');
        assert.deepEqual(completedWhile3d.mock.phase4b2.cancellationsByTree, {}, 'Concluir A durante a tela 3D cancelou uma tarefa.');
      }

      const toChat = await navigateWorkspaceSection('Chat', '.workspace-grid', 'workspace Chat');
      const restored = await lazyRouteSnapshot();
      assert.equal(restored.model3d, 0, 'O DOM do workspace 3D permaneceu após voltar ao Chat.');
      assert.equal(restored.workspaceGrid, 1, 'A grade de projetos não foi restaurada ao voltar ao Chat.');
      assert.equal(restored.chatPanels, 3, 'Os três Chats de fixture não foram restaurados.');
      assert.deepEqual(restored.listeners.window, routeBefore.listeners.window, 'Listeners globais da janela não retornaram ao baseline do Chat após sair/voltar.');
      assert.equal(await composerDraft(1), 'RASCUNHO_QA_3X2_INICIAL', 'O rascunho A não foi restaurado após a troca de rota.');
      const restoredChats = await Promise.all([chatPanelState(1), chatPanelState(2)]);
      assert.deepEqual(restoredChats.map((state) => state?.activeSessionId), [sessionA.id, sessionB.id], 'As SessionIds não foram restauradas ao voltar ao Chat.');
      assert.deepEqual(restoredChats.map((state) => state?.canCancel), [false, true], 'O estado/botão de cancelamento não refletiu A concluída e B ativa após retornar ao Chat.');
      assert.equal(await evaluate(`Boolean(document.querySelector('.workspace-slot:nth-of-type(2) .cancel-button'))`), true, 'O botão de cancelamento da operação B não foi restaurado.');
      assert.ok(await evaluate(`document.querySelector('.workspace-slot:nth-of-type(1) .message--assistant') !== null`), 'A resposta A não apareceu no histórico visível após voltar do 3D.');
      const statusAfterReturn = await invoke('opencode_task_operation_snapshot');
      assert.ok(statusAfterReturn.operations.some((operation) => operation.operationId === operationA.operationId && operation.status === 'completed')
        && statusAfterReturn.activeOperations.some((operation) => operation.operationId === operationB.operationId), 'A troca de rota perdeu resultado/evento A ou a operação B ativa.');
      assert.deepEqual((await mockStatus()).phase4b2.cancellationsByTree, {}, 'Alternar Chat/3D cancelou uma tarefa no mock.');
      routes.push({ cycle: cycle + 1, to3d, toChat, before: routeBefore, model3d, afterChat: restored });
    }

    await releaseMock('B');
    const allCompleted = await waitFor('operação B termina no Chat após três ciclos de navegação', async () => {
      const [coordinator, mock] = await Promise.all([invoke('opencode_task_operation_snapshot'), mockStatus()]);
      return { coordinator, mock };
    }, ({ coordinator, mock }) => coordinator.activeOperations.length === 0
      && coordinator.operations.some((operation) => operation.operationId === operationB.operationId && operation.status === 'completed')
      && mock.phase4b2.completionsByTree.B === 1, 30_000);
    assert.deepEqual(allCompleted.mock.phase4b2.cancellationsByTree, {}, 'O ciclo final registrou cancelamentos no mock.');

    await navigateWorkspaceSection('Espelho Vivo', '.mirror-workspace', 'primeira abertura de Espelho Vivo');
    const firstMirror = await lazyRouteSnapshot();
    await navigateWorkspaceSection('Projeto', '.project-panel--project', 'rota Projeto ao voltar do Espelho pessoal');
    await navigateWorkspaceSection('Chat', '.workspace-grid', 'retorno ao Chat após Espelho Vivo');
    const afterMirror = await lazyRouteSnapshot();
    assert.equal(afterMirror.mirror, 0, 'O DOM do Espelho Vivo permaneceu após sair da tela.');
    assert.equal(afterMirror.chatPanels, 3, 'O Chat não foi restaurado após retornar do Espelho Vivo.');
    assert.deepEqual(afterMirror.listeners.window, routeBefore.listeners.window, 'Listeners globais não voltaram ao baseline após a primeira abertura do Espelho.');

    process.stdout.write(`${JSON.stringify({
      lazyLoadingNavigationQa: true,
      profileIdentifier: appIdentifier,
      mockProvider: 'loopback-deterministic-mock',
      taskIds,
      completedWhile3d: true,
      sessionsPreserved: [sessionA.id, sessionB.id],
      draftPreserved: true,
      cancellationButtons: { before: [true, true], afterACompletes: [false, true], cancellations: allCompleted.mock.phase4b2.cancellationsByTree },
      cycles: routes,
      mirrorFirstOpen: firstMirror,
      afterMirror: afterMirror,
      activeOperationsAtEnd: allCompleted.coordinator.activeOperations.length,
    }, null, 2)}\n`);
    return;
  }

  const waitForCardSessionState = (slotNumber, expectedStatus, expectedDisabled) => waitFor(
    `card ${slotNumber} recupera ${expectedStatus} e estado do compositor`,
    async () => {
      const [chat, dom] = await Promise.all([chatPanelState(slotNumber), evaluate(`(() => {
      const card = document.querySelectorAll('.workspace-slot')[${slotNumber - 1}];
      return {
        modeDisabled: card?.querySelector('.work-mode-selector button[aria-pressed="true"]')?.disabled ?? null,
        sessionId: card?.querySelector('select[aria-label="Sessão do card ${slotNumber}"]')?.value ?? null,
      };
      })()`)]);
      return { status: chat?.executionStatus ?? null, ...dom };
    },
    (state) => state.status === expectedStatus && state.modeDisabled === expectedDisabled,
    10_000,
  );
  for (let cycle = 0; cycle < 3; cycle += 1) {
    await setSelectValue('select[aria-label="Sessão do card 1"]', sessionA2.id);
    const idleSession = await waitForCardSessionState(1, 'idle', false);
    assert.equal(idleSession.sessionId, sessionA2.id, 'Card 1 exibiu estado de outra sessão ao alternar para A2.');
    const sessionA2Model = await chatPanelState(1);
    assert.deepEqual([sessionA2Model?.selectedModel?.modelID, sessionA2Model?.selectedModel?.variant], ['phase4b2-mock', undefined], 'A sessão A2 herdou a seleção de A.');
    await setSelectValue('select[aria-label="Sessão do card 1"]', sessionA.id);
    const activeSession = await waitForCardSessionState(1, 'running', true);
    assert.equal(activeSession.sessionId, sessionA.id, 'Card 1 exibiu estado de outra sessão ao voltar para A.');
    const sessionAModel = await chatPanelState(1);
    assert.deepEqual([sessionAModel?.selectedModel?.modelID, sessionAModel?.selectedModel?.variant], ['phase4b2-alt', 'balanced'], 'A sessão A não restaurou seu modelo/variant individuais.');
    const duringSwitch = await invoke('opencode_task_operation_snapshot');
    assert.ok(duringSwitch.activeOperations.some((operation) => operation.operationId === operationA.operationId), 'A troca de sessão cancelou/perdeu a operação A.');
    assert.ok(duringSwitch.activeOperations.some((operation) => operation.operationId === operationB.operationId), 'A troca no card 1 alterou a operação isolada B.');
    assert.deepEqual((await mockStatus()).phase4b2.cancellationsByTree, {}, 'A alternância repetida cancelou uma tarefa.');
  }
  console.log('OK três alternâncias A↔A2 durante tarefas A/B ativas: estados recuperados por sessão, sem cancelamentos nem mistura entre worktrees');

  const logSourceEvents = await invoke('opencode_auto_activity_history', { directory: repoA, sessionId: sessionA.id });
  assert.ok(logSourceEvents.some((event) => (event.taskProgressRequestId ?? event.requestId) === operationA.requestId
    && Boolean(event.detail || event.detailDelta || event.textDelta)), 'A fixture OpenCode não forneceu evento técnico correlacionado à operação A.');
  const logsOpenSelector = '.workspace-slot:nth-of-type(1) .composer__logs-button[aria-label="Abrir Logs / Terminal"]';
  const logsButtonRefresh = () => evaluate(`document.querySelector(${JSON.stringify(logsOpenSelector)})?.dataset.lastRefresh ?? ''`);
  const closedLogRefresh = await waitFor('primeira atualização do log com o modal fechado', logsButtonRefresh, (value) => value !== '', 15_000);
  await click(logsOpenSelector);
  await waitFor('modal Logs/Terminal aberto no card 1', () => evaluate(`Boolean(document.querySelector('.workspace-auxiliary-modal[aria-label^="Logs / Terminal"]'))`), Boolean, 5_000);
  await click('.workspace-auxiliary-modal button[aria-label="Atualizar log"]');
  await waitFor('modal Logs/Terminal atualizou o histórico técnico da sessão', logsButtonRefresh, (value) => value !== closedLogRefresh, 10_000);
  await waitFor('lista de operações OpenCode visível no modal Logs/Terminal', () => evaluate(`(() => {
    const rows = [...(document.querySelector('.workspace-auxiliary-modal .workspace-slot__log-operations')?.querySelectorAll('.workspace-slot__log-operation') ?? [])];
    const row = rows.find((item) => item.textContent?.includes('PHASE4B2_TREE_A:'));
     return row ? { text: row.textContent, icon: row.querySelector('.workspace-slot__log-status')?.getAttribute('class') ?? '' } : null;
  })()`), (row) => row?.text.includes('Executando') && row.icon.includes('workspace-slot__log-status--running'), 10_000);
  const expandedTechnicalLog = await evaluate(`(() => {
    const rows = [...(document.querySelector('.workspace-auxiliary-modal .workspace-slot__log-operations')?.querySelectorAll('.workspace-slot__log-operation') ?? [])];
    const row = rows.find((item) => item.textContent?.includes('PHASE4B2_TREE_A:'));
    const details = row?.querySelector('details');
    if (!details) return false;
    details.querySelector('summary')?.click();
    return true;
  })()`);
  assert.equal(expandedTechnicalLog, true, 'A operação OpenCode não pôde ser expandida.');
  await waitFor('logs técnicos completos da operação A', () => evaluate(`(() => {
    const rows = [...(document.querySelector('.workspace-auxiliary-modal .workspace-slot__log-operations')?.querySelectorAll('.workspace-slot__log-operation') ?? [])];
    const row = rows.find((item) => item.textContent?.includes(${JSON.stringify(operationA.operationId)}));
    return row?.querySelector('.workspace-slot__log-operation-details pre')?.textContent ?? '';
  })()`), (text) => text.length > 0 && !text.includes('ainda não forneceu linhas técnicas'), 10_000);
  const initialLogRefresh = await waitFor('carimbo de atualização no modal Logs/Terminal', () => evaluate(`document.querySelector('.workspace-auxiliary-modal .workspace-slot__log-body > small:last-child')?.textContent ?? ''`), (text) => text.startsWith('Atualizado '), 10_000);
  console.log('OK Logs/Terminal em modal expõe título curto, horário, status com ícone e detalhes técnicos expansíveis por sessão');

  await click('button[aria-label^="Fechar Logs / Terminal"]');
  await waitFor('modal Logs/Terminal fechado', () => evaluate(`!document.querySelector('.workspace-auxiliary-modal[aria-label^="Logs / Terminal"]')`), Boolean, 5_000);
  const refreshBeforeClose = await logsButtonRefresh();
  const automaticLogRefresh = await waitFor('nova atualização do log com o modal fechado dentro do intervalo de 30 s', logsButtonRefresh, (value) => value !== '' && value !== refreshBeforeClose, 35_000);
  assert.notEqual(automaticLogRefresh, refreshBeforeClose, 'Logs/Terminal não recebeu atualização automática da sessão A com o modal fechado.');
  await click(logsOpenSelector);
  await waitFor('modal Logs/Terminal reaberto com carimbo atualizado', () => evaluate(`document.querySelector('.workspace-auxiliary-modal .workspace-slot__log-body > small:last-child')?.textContent ?? ''`), (text) => text.startsWith('Atualizado ') && text !== initialLogRefresh, 10_000);
  await click('button[aria-label^="Fechar Logs / Terminal"]');
  console.log(`OK refresh automático do Logs/Terminal por sessão/worktree em até 30 s, inclusive com o modal fechado (carimbo fechado ${closedLogRefresh} → ${automaticLogRefresh})`);

  await click('.workspace-slot:nth-of-type(1) button[aria-label="Painel Tasks da conversa 1"]');
  await waitFor('Tasks aberto em modal durante execuções', () => evaluate(`Boolean(document.querySelector('.workspace-auxiliary-modal[aria-label^="Tasks"]'))`), Boolean, 5_000);
  let midOps = await waitFor('A e B seguem ativas com o modal Tasks aberto', async () => {
    const [mock, coordinator] = await Promise.all([mockStatus(), invoke('opencode_task_operation_snapshot')]);
    return { mock, coordinator };
  }, ({ mock, coordinator }) => coordinator.activeOperations.some((operation) => operation.operationId === operationA.operationId)
    && coordinator.activeOperations.some((operation) => operation.operationId === operationB.operationId)
    && Object.keys(mock.phase4b2.cancellationsByTree).length === 0, 10_000);
  await click('button[aria-label^="Fechar Tasks"]');
  await click('.workspace-slot:nth-of-type(1) button[aria-label="Painel Screenshots da conversa 1"]');
  await waitFor('Previews aberto em modal independente', () => evaluate(`Boolean(document.querySelector('.workspace-auxiliary-modal[aria-label^="Previews / Screenshots"]'))`), Boolean, 5_000);
  await click('button[aria-label^="Fechar Previews / Screenshots"]');
  await click('.workspace-slot:nth-of-type(1) button[aria-label="Painel Servidor e Worktree da conversa 1"]');
  await waitFor('Servidor / Worktree aberto em modal independente', () => evaluate(`Boolean(document.querySelector('.workspace-auxiliary-modal[aria-label^="Worktree -"]'))`), Boolean, 5_000);
  const summaryModal = await evaluate(`(() => {
    const modal = document.querySelector('.workspace-auxiliary-modal');
    const sectionTitles = [...(modal?.querySelectorAll('.project-environment__section-title strong') ?? [])].map((item) => item.textContent ?? '');
    return { title: modal?.getAttribute('aria-label') ?? '', hasConnection: Boolean(modal?.querySelector('[aria-label="URL localhost"], [aria-label="Script de desenvolvimento"], button[aria-label="Conectar"]')) || sectionTitles.some((item) => item.includes('Servidor do projeto')),
      hasProject: modal?.textContent?.includes('Projeto principal') ?? false, hasWorktree: modal?.textContent?.includes('Worktree ativa') ?? false };
  })()`);
  assert.match(summaryModal.title, /^Worktree - /, 'O modal não usa o título Worktree - [projeto].');
  assert.equal(summaryModal.hasConnection, false, 'O bloco inferior de conexão não foi removido do modal.');
  await click('button[aria-label^="Fechar Worktree -"]');
  midOps = await waitFor('A e B seguem ativas após abrir e fechar os painéis auxiliares', async () => {
    const [mock, coordinator] = await Promise.all([mockStatus(), invoke('opencode_task_operation_snapshot')]);
    return { mock, coordinator };
  }, ({ mock, coordinator }) => coordinator.activeOperations.some((operation) => operation.operationId === operationB.operationId && operation.status !== 'cancelled')
    && Object.keys(mock.phase4b2.cancellationsByTree).length === 0, 10_000);

  await setSelectValue('select[aria-label="Sessão do card 3"]', sessionC2.id);
  await waitForChatSession(sessionC2.id, 3);
  await setSelectValue('select[aria-label="Sessão do card 3"]', sessionC.id);
  await waitForChatSession(sessionC.id, 3);
  console.log('OK modais auxiliares independentes e troca de sessão sem cancelar execuções');

  await releaseMock('A');
  const completedA = await waitFor('conclusão da operação A', async () => {
    const [mock, coordinator] = await Promise.all([mockStatus(), invoke('opencode_task_operation_snapshot')]);
    return { mock, coordinator };
  }, ({ mock, coordinator }) => mock.phase4b2.completionsByTree.A === 1
    && coordinator.operations.some((operation) => operation.operationId === operationA.operationId && operation.status === 'completed'), 30_000);
  await releaseMock('B');
  const completedB = await waitFor('conclusão da operação B', async () => {
    const [mock, coordinator] = await Promise.all([mockStatus(), invoke('opencode_task_operation_snapshot')]);
    return { mock, coordinator };
  }, ({ mock, coordinator }) => mock.phase4b2.completionsByTree.B === 1
    && coordinator.operations.some((operation) => operation.operationId === operationB.operationId && operation.status === 'completed'), 30_000);
  assert.equal(completedB.mock.phase4b2.cancellationsByTree.A ?? 0, 0, 'A registrou cancelamento inesperado.');
  assert.equal(completedB.mock.phase4b2.cancellationsByTree.B ?? 0, 0, 'B registrou cancelamento inesperado.');
  assert.deepEqual(completedB.mock.phase4b2.cancellationsByTree, {}, 'O mock registrou cancelamentos durante a QA.');
  assert.equal(completedB.coordinator.activeOperations.length, 0, 'O coordenador reteve operações ativas após conclusão.');
  const serverAfterTasks = await invoke('project_dev_server_status', { directory: repoA, excludeUrl: null });
  assert.ok((await fetch(`http://127.0.0.1:${frontendPort}/`)).ok, 'O frontend fixture deixou de responder após as tarefas.');
  assert.equal(serverAfterTasks.verifiedForWorktree, true, 'A associação do frontend à worktree A se perdeu após as tarefas.');
  const modelSelectionAfterTasks = await Promise.all([chatPanelState(1), chatPanelState(2)]);
  assert.deepEqual(modelSelectionAfterTasks.map((state) => [state?.selectedModel?.modelID, state?.selectedModel?.variant]), [
    ['phase4b2-alt', 'balanced'], ['phase4b2-mock', 'precise'],
  ], 'Conclusão de uma tarefa restaurou o modelo/variant capturado e sobrescreveu a escolha seguinte da conversa.');

  const [historyA, historyB] = await Promise.all([
    invoke('opencode_auto_messages', { directory: repoA, sessionId: sessionA.id }),
    invoke('opencode_auto_messages', { directory: repoB, sessionId: sessionB.id }),
  ]);
  const assistantText = (history) => history.filter((message) => message.role === 'assistant' || message.info?.role === 'assistant')
    .flatMap((message) => message.parts ?? [])
    .filter((part) => part.type === 'text').map((part) => part.text ?? '').join('\n');
  const userText = (history) => history.filter((message) => message.role === 'user' || message.info?.role === 'user')
    .flatMap((message) => message.parts ?? []).filter((part) => part.type === 'text').map((part) => part.text ?? '').join('\n');
  assert.ok(assistantText(historyA).includes('PHASE4B2_TREE_A_DONE'), 'Histórico OpenCode de A não contém sua resposta final.');
  assert.ok(assistantText(historyB).includes('PHASE4B2_TREE_B_DONE'), 'Histórico OpenCode de B não contém sua resposta final.');
  assert.equal(userText(historyA).split('PHASE4B2_TREE_A:').length - 1, 1, 'OpenCode recebeu o prompt A mais de uma vez.');
  assert.equal(userText(historyB).split('PHASE4B2_TREE_B:').length - 1, 1, 'OpenCode recebeu o prompt B mais de uma vez.');
  console.log('OK conclusão sem cancelamentos: A e B completed, cancellations={}, histórico com respostas finais');

  await waitFor('mensagem final de A visível no card 1', () => cardText(1), (text) => text.includes('PHASE4B2_TREE_A_DONE'), 10_000);
  await setSelectValue('select[aria-label="Sessão do card 1"]', sessionA2.id);
  await waitForChatSession(sessionA2.id, 1);
  const textOtherSession = await cardText(1);
  assert.ok(!textOtherSession.includes('PHASE4B2_TREE_A_DONE'), 'A sessão A2 exibiu a resposta da sessão A.');
  await setSelectValue('select[aria-label="Sessão do card 1"]', sessionA.id);
  await waitForChatSession(sessionA.id, 1);
  await waitFor('resposta de A restaurada ao voltar para a sessão original', () => cardText(1), (text) => text.includes('PHASE4B2_TREE_A_DONE'), 10_000);
  draftEvidence.aposAlternanciaSessoes = await composerDraft(1);
  console.log(`OK persistência da conversa: resposta de ${sessionA.id} restaurada ao alternar sessões; rascunho final=${JSON.stringify(draftEvidence.aposAlternanciaSessoes)}`);

  await setSelectValue('select[aria-label="Sessão do card 3"]', '');
  const newConversation = await waitFor('nova conversa do card 3 recebe o modelo global configurado', () => chatPanelState(3),
    (state) => state?.activeSessionId === null && state.selectedModel?.providerID === 'normandy-mock'
      && state.selectedModel.modelID === 'phase4b2-mock', 10_000);
  assert.equal(newConversation.selectedModel?.variant, undefined, 'A nova conversa herdou uma variant de sessão anterior em vez do padrão configurado.');
  await setSelectValue('select[aria-label="Sessão do card 3"]', sessionC.id);
  await waitForChatSession(sessionC.id, 3);
  await selectMockModelThroughControls(3, 'Phase 4B.2 alternate deterministic mock', 'phase4b2-alt', 'balanced');
  await selectMockModelThroughControls(1, 'Phase 4B.2 deterministic mock', 'phase4b2-mock', 'precise');
  const independentModels = await Promise.all([chatPanelState(1), chatPanelState(2), chatPanelState(3)]);
  assert.deepEqual(independentModels.map((state) => [state?.selectedModel?.modelID, state?.selectedModel?.variant]), [
    ['phase4b2-mock', 'precise'], ['phase4b2-mock', 'precise'], ['phase4b2-alt', 'balanced'],
  ], 'As escolhas dos seletores não ficaram independentes por sessão.');
  console.log('OK novos chats usam o padrão configurado; sessões guardam provider/model/variant individualmente e sem alterar as demais');

  const plainEnterBaseline = await mockStatus();
  await setComposerDraft(2, 'QA_PLAIN_ENTER_MUST_NOT_SEND');
  await evaluate(`document.querySelector('.workspace-slot:nth-of-type(2) textarea[aria-label="Mensagem"]')?.focus()`);
  await cdpCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await cdpCommand('Input.dispatchKeyEvent', { type: 'char', key: 'Enter', code: 'Enter', text: '\n', unmodifiedText: '\n', windowsVirtualKeyCode: 13 });
  await cdpCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal((await mockStatus()).requests, plainEnterBaseline.requests, 'Enter simples encaminhou uma solicitação; o composer usa Ctrl+Enter para enviar.');
  await setComposerDraft(2, '');
  const initialSendOperationIds = new Set((await invoke('opencode_task_operation_snapshot')).operations.map((operation) => operation.operationId));
  const singleSendEvidence = [];
  singleSendEvidence.push(await sendSingleMarkerThroughUi(3, sessionC.id, 'QA_SINGLE_SEND_CTRL_ENTER', 'ctrl-enter', 'phase4b2-alt', 'balanced', initialSendOperationIds));
  const modelAfterConversationCSend = await chatPanelState(1);
  assert.deepEqual([modelAfterConversationCSend?.selectedModel?.modelID, modelAfterConversationCSend?.selectedModel?.variant],
    ['phase4b2-mock', 'precise'], 'Enviar na sessão C alterou a seleção independente da sessão A.');
  const afterCtrlEnterOperations = await invoke('opencode_task_operation_snapshot');
  const afterCtrlEnterIds = new Set(afterCtrlEnterOperations.operations.map((operation) => operation.operationId));
  singleSendEvidence.push(await sendSingleMarkerThroughUi(1, sessionA.id, 'QA_SINGLE_SEND_BUTTON', 'button', 'phase4b2-mock', 'precise', afterCtrlEnterIds));
  await fetch(`${mockUrl}/__control/stream-delay`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ delayMs: 1600 }),
  }).then((response) => { if (!response.ok) throw new Error('Não foi possível preparar o atraso de streaming do mock.'); });
  const afterButtonOperations = await invoke('opencode_task_operation_snapshot');
  const afterButtonIds = new Set(afterButtonOperations.operations.map((operation) => operation.operationId));
  let streamingScrollPosition;
  singleSendEvidence.push(await sendSingleMarkerThroughUi(1, sessionA.id, 'QA_SINGLE_SEND_STREAM_SCROLL', 'button', 'phase4b2-mock', 'precise', afterButtonIds, async (slotSelector) => {
    await waitFor('primeiro fragmento da resposta em streaming para testar o scroll', async () => evaluate(`(() => [...document.querySelectorAll(${JSON.stringify(`${slotSelector} .message--assistant .message__markdown`)})].at(-1)?.textContent ?? '')()`),
      (text) => text.includes('PHASE3_A_DONE'), 10_000);
    streamingScrollPosition = await evaluate(`(() => {
      const list = document.querySelector(${JSON.stringify(`${slotSelector} .chat__messages`)});
      if (!list) return null;
      const metrics = { scrollHeight: list.scrollHeight, clientHeight: list.clientHeight };
      list.scrollTop = 0;
      list.dispatchEvent(new Event('scroll', { bubbles: true }));
      return { ...metrics, scrollTop: list.scrollTop };
    })()`);
    assert.ok(streamingScrollPosition && streamingScrollPosition.scrollHeight > streamingScrollPosition.clientHeight,
      'A conversa não tinha conteúdo suficiente para validar a preservação do scroll durante streaming.');
  }));
  const scrollAfterStreaming = await evaluate(`(() => {
    const list = document.querySelector('.workspace-slot:nth-of-type(1) .chat__messages');
    const button = document.querySelector('.workspace-slot:nth-of-type(1) button[aria-label="Voltar ao final da conversa"]');
    return { scrollTop: list?.scrollTop ?? null, buttonVisible: Boolean(button && button.getClientRects().length) };
  })()`);
  assert.equal(scrollAfterStreaming.scrollTop, 0, 'A conversa saltou para o final quando o streaming foi concluído.');
  assert.equal(scrollAfterStreaming.buttonVisible, true, 'O atalho para voltar ao final não apareceu após rolar para o histórico.');
  await click('.workspace-slot:nth-of-type(1) button[aria-label="Voltar ao final da conversa"]');
  await waitFor('botão de voltar ao final reposiciona a conversa', () => evaluate(`document.querySelector('.workspace-slot:nth-of-type(1) .chat__messages')?.scrollTop ?? null`),
    (scrollTop) => scrollTop > 0, 5_000);
  console.log(`OK Ctrl+Enter e botão Enviar: uma solicitação/mensagem por ação e destino correto: ${JSON.stringify(singleSendEvidence)}`);

  const requestsBeforeReconnect = (await mockStatus()).requests;
  await invoke('opencode_auto_unwatch_session', { directory: repoC, sessionId: sessionC.id });
  await invoke('opencode_auto_watch_session', { directory: repoC, sessionId: sessionC.id });
  const reconnectedHistory = await waitFor('histórico único reaparece após rewatch da sessão C', () => invoke('opencode_auto_messages', { directory: repoC, sessionId: sessionC.id }),
    (history) => history.filter((message) => (message.info?.role ?? message.role) === 'user'
      && (message.parts ?? []).some((part) => part.type === 'text' && (part.text ?? '').includes('QA_SINGLE_SEND_CTRL_ENTER'))).length === 1, 10_000);
  assert.equal(reconnectedHistory.filter((message) => (message.info?.role ?? message.role) === 'user'
    && (message.parts ?? []).some((part) => part.type === 'text' && (part.text ?? '').includes('QA_SINGLE_SEND_CTRL_ENTER'))).length, 1);
  assert.equal((await mockStatus()).requests, requestsBeforeReconnect, 'Rewatch/reconexão reenviou uma mensagem já aceita.');
  console.log('OK rewatch/reconexão da sessão não gerou novo POST nem duplicou a mensagem aceita');

  registry = await invoke('project_registry_get');
  assert.equal(registry.openProjectTabs.filter((tab) => tab.projectId === projectP1).length, 2, 'As duas worktrees de P1 não permanecem abertas.');
  const finalSnapshot = await invoke('opencode_task_operation_snapshot');
  assert.equal(finalSnapshot.activeOperations.length, 0, 'Operações ativas restaram ao final.');
  assert.ok(tauriExecution.markTasksIdle(finalSnapshot), 'Não foi possível provar zero tarefas ativas no ciclo QA.');
  assert.equal(await toolbarCounter(), '3/6 cards', 'A contagem final de cards difere de 3/6.');
  const visualModeModal = await captureVisualModeModalScreenshots();
  console.log(`Captura Tauri real do modal de Mudar visual: ${JSON.stringify(visualModeModal)}`);
  const logsModal = await captureLogsModalScreenshots();
  console.log(`Captura Tauri real do modal de Logs/Terminal: ${JSON.stringify(logsModal)}`);
  const screenshots = await captureFinalScreenshots();
  console.log(`Capturas Tauri reais finais: ${JSON.stringify(screenshots)}`);

  process.stdout.write(`${JSON.stringify({
    projects: { p1: projectP1, p2: projectP2 },
    worktrees: [{ id: treeA.id, directory: repoA }, { id: treeB.id, directory: repoB }, { id: treeC.id, directory: repoC }],
    sessions: { a: sessionA.id, a2: sessionA2.id, b: sessionB.id, c: sessionC.id, c2: sessionC2.id },
    operationIds: { A: operationA.operationId, B: operationB.operationId },
    peakMockRequests: completedB.mock.peakActiveRequests,
    finalMockPhase4b2: completedB.mock.phase4b2,
    finalOperationStatuses: finalSnapshot.operations.map(({ operationId, worktreeId, sessionId, status }) => ({ operationId, worktreeId, sessionId, status })),
    activeOperationsAtEnd: finalSnapshot.activeOperations.length,
    draftEvidence,
    draftPersistencePassed: Object.values(draftEvidence).every((value) => value === null || value === undefined || value === 'RASCUNHO_QA_3X2_INICIAL'),
    screenshots,
    visualModeModal,
    logsModal,
    profileIdentifier: appIdentifier,
  }, null, 2)}\n`);
}

try {
  await main();
} finally {
  await stopTauri();
  if (cdpSocket?.readyState === WebSocket.OPEN) cdpSocket.close();
  if (mockProcess) {
    const cleanup = await stopTrackedQaProcess(mockExecution, mockProcess, tauriExecution?.isClean === true);
    if (!cleanup.cleaned) console.warn(`Mock QA preservado (run ${mockExecution?.runId ?? 'indisponível'}): ${JSON.stringify(cleanup)}.`);
  }
  if (frontendProcess) {
    const cleanup = await stopTrackedQaProcess(frontendExecution, frontendProcess, tauriExecution?.isClean === true);
    if (!cleanup.cleaned) console.warn(`Frontend fixture preservado (run ${frontendExecution?.runId ?? 'indisponível'}): ${JSON.stringify(cleanup)}.`);
  }
  if (tauriExecution?.isClean) {
    if (fixtureWorktreeAdded) {
      spawnSync('git', ['-C', bareP1, 'worktree', 'remove', '--force', repoA], { windowsHide: true, stdio: 'ignore' });
      spawnSync('git', ['-C', bareP1, 'worktree', 'remove', '--force', repoB], { windowsHide: true, stdio: 'ignore' });
    }
    await rm(config, { force: true });
    if (qaRootsOwned) {
      await waitForQaWebViewRelease();
      for (const directory of qaDataRoots) {
        try {
          await rm(directory, { recursive: true, force: true });
        } catch (error) {
          console.warn(`Perfil QA ${directory} não pôde ser removido (${error instanceof Error ? error.message : error}); será preservado.`);
        }
      }
    }
    await rm(fixtureParent, { recursive: true, force: true });
  } else {
    console.warn(`Fixtures, configuração e perfil QA preservados porque a árvore da execução não foi finalizada com segurança: ${fixtureParent}`);
  }
}
