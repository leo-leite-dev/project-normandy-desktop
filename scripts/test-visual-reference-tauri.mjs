import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const approvedTempRoot = 'C:\\Users\\Sille\\AppData\\Local\\Temp\\opencode';
const binary = path.join(root, 'src-tauri', 'target', 'visual-reference-e2e', 'debug', 'normandy-desktop.exe');
const artifacts = path.join(root, 'artifacts');
const results = [];
const knownRiffshotHashes = new Set([
  '6cac2e66311d90f49b69e35e8c352c26bb10eea662647099cd1f5da95d297d09',
  '9b2b43342c3632a0556829510abeb111a0e040ce0514fdcad5fa8cb1fbc6ff63',
]);
let testRoot;
let app;
let browser;
let appLogPath;
let appDataPath;
let ownsAppDataPath = false;
let appLog = '';
const browserDiagnostics = [];
let viteProcess;
let viteLog = '';
let viteUrl;
let fixturePreviewServer;

async function pathExists(candidate) {
  try {
    await fs.lstat(candidate);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

function record(name, detail) {
  results.push({ name, ...detail });
}

function sha256Text(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

async function seedVisualMapForCodeAssociation(appData, projectDirectory, sessionId) {
  const canonical = await fs.realpath(projectDirectory);
  const unprefixed = canonical.startsWith('\\\\?\\') ? canonical.slice(4) : canonical;
  const projectPaths = new Set([canonical, unprefixed, path.win32.toNamespacedPath(unprefixed)]);
  const projectIds = [...new Set([...projectPaths].map(sha256Text))];
  const sessionKey = sha256Text(sessionId);
  const analysisId = 'visual-e2e-code-association';
  const rejected = {
    analysisId,
    sessionId,
    originalResponse: '<reference_layout_map>{"fixture":"synthetic-local-test"}</reference_layout_map>',
    candidateJson: '{"fixture":"synthetic-local-test"}',
    diagnostic: 'Fixture local do autoteste de associação; sem inferência ou dados de produto.',
    sourceKind: 'attachments',
    sources: [
      { filename: 'fixture-current.png', mime: 'image/png', size: 12, sha256: 'a'.repeat(64), role: 'current' },
      { filename: 'fixture-target.png', mime: 'image/png', size: 12, sha256: 'b'.repeat(64), role: 'target' },
    ],
    modelId: 'fixture-model',
    providerId: 'fixture-provider',
    modelVariant: null,
    analysisSessionId: 'ses_fixture_visual_map',
    elapsedMs: 1,
    createdAt: 1,
  };
  const map = {
    schemaVersion: 2,
    coordinateSpace: 'normalized_0_1',
    regions: [{
      regionId: 'region-account-summary',
      componentRole: 'title',
      parentRegionId: null,
      targetBounds: { x: 0.08, y: 0.12, width: 0.32, height: 0.09 },
      correspondence: 'matched',
      existingComponentVisualDescription: 'Account Summary',
      currentBounds: { x: 0.08, y: 0.12, width: 0.32, height: 0.09 },
      evidence: 'Account Summary is visible in the current screenshot.',
      confidence: 'high',
      visualDifferences: {
        typography: { relation: 'unchanged', evidence: 'Fixture rule: compare typography in the synthetic map.' },
        spacing: { relation: 'unchanged', evidence: 'Fixture rule: compare spacing in the synthetic map.' },
      },
    }],
    unmatchedCurrentComponents: [],
    observations: [],
    estimates: [],
    uncertainties: [],
    projectIdentityStatus: 'pending_project_inspection',
  };
  for (const projectId of projectIds) {
    const directory = path.join(appData, 'project-visual-analyses', projectId, sessionKey);
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, `${analysisId}.rejected.json`), JSON.stringify({ ...rejected, projectId }), 'utf8');
  }
  return { analysisId, map, projectIds };
}

async function seedPreviousCodeAssociation(appData, projectId, worktreeId, sessionId, analysisId, projectDirectory) {
  const sessionDirectory = path.join(
    appData,
    'project-visual-code-associations',
    sha256Text(projectId),
    sha256Text(worktreeId),
    sha256Text(sessionId),
  );
  await fs.mkdir(sessionDirectory, { recursive: true });
  const record = {
    schemaVersion: 1,
    projectId,
    worktreeId,
    sessionId,
    analysisId,
    createdAt: 1,
    index: {
      root: projectDirectory,
      files: [{ relativePath: 'src/AccountSummary.tsx', size: 1, sha256: 'f'.repeat(64), lineCount: 1 }],
      omittedFiles: 0,
    },
    regions: [
      {
        regionId: 'region-account-summary',
        status: 'ambiguous',
        candidates: [{
          kind: 'component_instance',
          name: 'AccountSummary',
          relativePath: 'src/AccountSummary.tsx',
          line: 1,
          endLine: 1,
          fileSha256: 'f'.repeat(64),
          selector: '.account-summary',
          styleDeclarations: [],
          styleSources: [],
          bindings: ['accountName'],
          evidence: 'Fixture de histórico: dois candidatos lexicais similares.',
          confidence: 'low',
        }],
      },
      { regionId: 'region-not-in-project', status: 'unmapped', candidates: [] },
    ],
  };
  const filename = `${sha256Text(analysisId)}.${'c'.repeat(64)}.json`;
  await fs.writeFile(path.join(sessionDirectory, filename), JSON.stringify(record), 'utf8');
  return record;
}

async function uniqueScreenshotPath(directory, filename) {
  await fs.mkdir(directory, { recursive: true });
  const extension = path.extname(filename);
  const stem = path.basename(filename, extension);
  let index = 1;
  let candidate = path.join(directory, filename);
  while (await pathExists(candidate)) {
    index += 1;
    candidate = path.join(directory, `${stem}-${index}${extension}`);
  }
  return candidate;
}

function childExited(child) {
  return Boolean(child && (child.exitCode !== null || child.signalCode !== null));
}

function sanitizedLog(text) {
  return text
    .replace(/\bBearer\s+[^\s"']+/gi, 'Bearer [redacted]')
    .replace(/((?:api[_-]?key|token|password|authorization)["']?\s*[:=]\s*["']?)[^\s,"'}]+/gi, '$1[redacted]')
    .replace(/data:[^,;\s]+;base64,[A-Za-z0-9+/=]+/g, 'data:[redacted]');
}

async function freeLoopbackPort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Não foi possível reservar uma porta loopback.');
  await new Promise((resolve) => server.close(resolve));
  return address.port;
}

async function waitForUrl(url, timeoutMs, childError) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const error = childError();
    if (error) throw new Error(error);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(500) });
      if (response.ok) return;
    } catch { /* fixture server is still starting */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Preview fixture não ficou disponível em ${url} dentro do prazo.`);
}

async function startFixturePreviewServer(projectDirectory) {
  const port = await freeLoopbackPort();
  const serverScript = `
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(process.argv[1]);
const port = Number(process.argv[2]);
const page = (body) => '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/styles/account.scss"><title>Account Summary · fixture</title></head><body>' + body + '</body></html>';
const html = page('<section data-testid="account-summary" class="account-summary"><h1>Account Summary</h1><div class="account-details"><span>Account owner</span></div></section>');
const nestedHtml = page('<main style="min-height:100vh"><section data-testid="account-summary" class="account-summary"><h1>Account Summary A</h1><div class="account-details"><span>Owner A</span></div></section><section data-testid="account-summary" class="account-summary"><h1>Account Summary B</h1><div class="account-details"><span>Owner B</span></div></section></main>');
http.createServer((request, response) => {
  const pathname = new URL(request.url || '/', 'http://127.0.0.1').pathname;
  if (pathname === '/') { response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); response.end(html); return; }
  if (pathname === '/nested') { response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); response.end(nestedHtml); return; }
  if (pathname === '/favicon.ico') { response.writeHead(204); response.end(); return; }
  if (pathname === '/styles/account.scss') {
    fs.readFile(path.join(root, 'styles', 'account.scss'), (error, content) => {
      if (error) { response.writeHead(404); response.end(); return; }
      response.writeHead(200, { 'content-type': 'text/css; charset=utf-8' }); response.end(content);
    });
    return;
  }
  response.writeHead(404); response.end();
}).listen(port, '127.0.0.1');
`;
  fixturePreviewServer = spawn(process.execPath, ['-e', serverScript, projectDirectory, String(port)], {
    cwd: projectDirectory,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let errorOutput = '';
  fixturePreviewServer.stderr.on('data', (chunk) => { errorOutput = (errorOutput + chunk.toString()).slice(-2_000); });
  const url = `http://127.0.0.1:${port}/`;
  await waitForUrl(url, 10_000, () => childExited(fixturePreviewServer) ? errorOutput || 'fixture preview server exited' : null);
  return { port, url };
}

async function waitForDevTools(port, timeoutMs = 20_000) {
  const endpoint = `http://127.0.0.1:${port}/json/version`;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (app.exitCode !== null) throw new Error(`Normandy DEV encerrou antes de expor CDP (código ${app.exitCode}).`);
    try {
      const response = await fetch(endpoint, { signal: AbortSignal.timeout(500) });
      if (response.ok) return endpoint;
    } catch { /* startup is still in progress */ }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('A Normandy DEV não expôs CDP em loopback; consulte o log de inicialização.');
}

async function waitForNormandyPage(remoteBrowser, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const pages = remoteBrowser.contexts().flatMap((context) => context.pages());
    const page = pages.find((candidate) => candidate.url().startsWith(viteUrl.origin + '/'));
    if (page) return page;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  const pages = remoteBrowser.contexts().flatMap((context) => context.pages());
  throw new Error(`CDP respondeu, mas a rota da Normandy não surgiu. Páginas: ${pages.map((candidate) => candidate.url()).join(', ')}`);
}

async function portIsListening(port) {
  return await new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    socket.setTimeout(400);
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => resolve(false));
    socket.once('timeout', () => { socket.destroy(); resolve(false); });
  });
}

async function verifyViteHtml() {
  const response = await fetch(viteUrl, { signal: AbortSignal.timeout(800) });
  if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) {
    throw new Error(`A porta de Vite configurada respondeu HTTP ${response.status} sem HTML de aplicação.`);
  }
  const html = await response.text();
  if (!html.includes('<div id="root"')) throw new Error('O servidor configurado em devUrl não serviu o root da Normandy.');
}

async function ensureViteServer() {
  const tauriConfig = JSON.parse(await fs.readFile(path.join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
  viteUrl = new URL(tauriConfig.build.devUrl);
  if (viteUrl.hostname !== '127.0.0.1' || viteUrl.username || viteUrl.password) {
    throw new Error('A URL devUrl de teste precisa estar vinculada somente a 127.0.0.1.');
  }
  try {
    await verifyViteHtml();
    return 'reused';
  } catch (error) {
    if (await portIsListening(Number(viteUrl.port))) {
      throw new Error(`A porta do devUrl está ocupada, mas não serve a Normandy: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  viteProcess = spawn(process.execPath, [
    path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'),
    '--host', '127.0.0.1', '--port', viteUrl.port, '--strictPort',
  ], { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const collect = (chunk) => { viteLog = (viteLog + chunk.toString()).slice(-20_000); };
  viteProcess.stdout.on('data', collect);
  viteProcess.stderr.on('data', collect);
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (viteProcess.exitCode !== null) throw new Error(`Vite encerrou durante a inicialização (código ${viteProcess.exitCode}).`);
    try {
      await verifyViteHtml();
      return 'started';
    } catch { /* wait for Vite to bind and compile the entry point */ }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('Vite não serviu o HTML da Normandy dentro do prazo.');
}

async function invoke(page, command, args = {}) {
  return page.evaluate(async ({ commandName, commandArgs }) => {
    const invokeNative = window.__TAURI_INTERNALS__?.invoke;
    if (!invokeNative) throw new Error('IPC nativo não foi exposto pela WebView Tauri.');
    return invokeNative(commandName, commandArgs);
  }, { commandName: command, commandArgs: args });
}

async function installIpcAudit(page) {
  return page.evaluate(() => {
    const internals = window.__TAURI_INTERNALS__;
    if (!internals || typeof internals.invoke !== 'function') return false;
    const originalInvoke = internals.invoke;
    const commands = [];
    Object.defineProperty(window, '__NORMANDY_TEST_IPC_COMMANDS__', { value: commands, configurable: true });
    internals.invoke = function auditedInvoke(command, ...args) {
      if (typeof command === 'string') commands.push(command);
      return originalInvoke.call(this, command, ...args);
    };
    return true;
  });
}

async function loadVerifiedNorthstarPair() {
  const resultsPath = path.join(artifacts, 'visual-reference-tauri-results.json');
  const previousRun = JSON.parse(await fs.readFile(resultsPath, 'utf8'));
  const caseRecord = previousRun.find((item) => item.name === 'Caso visual independente (fixtures sintéticas)'
    && item.case === 'Northstar Operations Console');
  if (!caseRecord?.current?.path || !caseRecord?.target?.path) throw new Error('O autoteste ainda não gerou o par Northstar.');
  const fixtureRoot = path.resolve(artifacts, 'visual-reference-independent-case');
  async function readImage(image, signature) {
    const imagePath = path.resolve(root, image.path);
    if (!imagePath.startsWith(`${fixtureRoot}${path.sep}`)) throw new Error('O caminho de uma fixture Northstar saiu da pasta autorizada.');
    const metadata = await fs.lstat(imagePath);
    if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size !== image.size) throw new Error('Uma fixture Northstar mudou de tamanho ou tipo.');
    const bytes = await fs.readFile(imagePath);
    const hash = createHash('sha256').update(bytes).digest('hex');
    if (hash !== image.sha256 || !signature(bytes)) throw new Error('Os bytes da fixture Northstar não correspondem ao hash/formato registrados.');
    if (knownRiffshotHashes.has(hash)) throw new Error('Hash RIFFSHOT detectado no par Northstar; o teste foi interrompido.');
    return { name: path.basename(imagePath), mime: image.mime, bytes, hash };
  }
  const [current, target] = await Promise.all([
    readImage(caseRecord.current, (bytes) => bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))),
    readImage(caseRecord.target, (bytes) => bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))),
  ]);
  if (current.hash === target.hash || current.mime !== 'image/png' || target.mime !== 'image/jpeg') {
    throw new Error('O par Northstar não mantém formatos/papéis distintos Atual/Objetivo.');
  }
  return { current, target };
}

async function stageNorthstarInSelectedProject(page, directory) {
  const draftField = page.locator('#chat-message-draft');
  const existingDraft = await draftField.inputValue().catch(() => '');
  const existingAttachmentCount = await page.locator('.attachment-card__remove').count();
  if (existingDraft.trim()) {
    return { status: 'blocked', reason: 'compositor_atual_contem_estado_que_nao_sera_substituido' };
  }

  const pair = await loadVerifiedNorthstarPair();
  if (existingAttachmentCount > 0) {
    const cards = await page.locator('.comparison-card').allInnerTexts();
    const northstarAlreadyStaged = cards[0]?.includes(pair.current.name) && cards[0].includes('ATUAL')
      && cards[1]?.includes(pair.target.name) && cards[1].includes('OBJETIVO');
    if (northstarAlreadyStaged) {
      const assets = await invoke(page, 'project_assets_list', { directory });
      const currentExists = assets.some((asset) => asset.assetId === pair.current.hash);
      const targetExists = assets.some((asset) => asset.assetId === pair.target.hash);
      if (currentExists && targetExists) {
        return {
          status: 'already-staged',
          case: 'Northstar Operations Console (fixture sintética)',
          rolesVerified: ['current', 'target'],
          sourceHashes: [pair.current.hash, pair.target.hash],
          projectScoped: true,
          existingAssetReuse: [true, true],
          analysisButtonEnabled: await page.getByRole('button', { name: /Interpretar com modelo atual/ }).isEnabled(),
          projectVisualAnalysisRunInvoked: false,
        };
      }
    }
    return { status: 'blocked', reason: 'compositor_atual_contem_outros_anexos_que_nao_serao_substituidos' };
  }

  const existingAssets = await invoke(page, 'project_assets_list', { directory });
  const existingAssetIds = new Set(existingAssets.map((asset) => asset.assetId));
  const previousMode = await page.locator('.work-mode-selector button[aria-pressed="true"]').innerText().catch(() => null);
  let importStarted = false;
  try {
    await page.getByRole('button', { name: 'Analisar visual', exact: true }).click();
    await page.getByRole('button', { name: /Comparar visual/ }).click();
    importStarted = true;
    await page.locator('input[type="file"][aria-label="Selecionar imagem ATUAL"]').setInputFiles({
      name: pair.current.name, mimeType: pair.current.mime, buffer: pair.current.bytes,
    });
    await page.getByText(pair.current.name, { exact: true }).waitFor({ timeout: 20_000 });
    await page.locator('input[type="file"][aria-label="Selecionar imagem OBJETIVO"]').setInputFiles({
      name: pair.target.name, mimeType: pair.target.mime, buffer: pair.target.bytes,
    });
    await page.getByText(pair.target.name, { exact: true }).waitFor({ timeout: 20_000 });
    const assetsAfter = await invoke(page, 'project_assets_list', { directory });
    const currentAsset = assetsAfter.find((asset) => asset.assetId === pair.current.hash);
    const targetAsset = assetsAfter.find((asset) => asset.assetId === pair.target.hash);
    assert.ok(currentAsset && targetAsset, 'Northstar PNG/JPEG precisam estar importados no projeto selecionado.');
    assert.equal(currentAsset.mime, pair.current.mime);
    assert.equal(targetAsset.mime, pair.target.mime);
    const cards = await page.locator('.comparison-card').allInnerTexts();
    assert.ok(cards[0]?.includes(pair.current.name) && cards[0].includes('ATUAL'));
    assert.ok(cards[1]?.includes(pair.target.name) && cards[1].includes('OBJETIVO'));
    const analyzeButton = page.getByRole('button', { name: /Interpretar com modelo atual/ });
    return {
      status: 'staged',
      case: 'Northstar Operations Console (fixture sintética)',
      rolesVerified: ['current', 'target'],
      sourceHashes: [pair.current.hash, pair.target.hash],
      projectScoped: true,
      existingAssetReuse: [existingAssetIds.has(pair.current.hash), existingAssetIds.has(pair.target.hash)],
      analysisButtonEnabled: await analyzeButton.isEnabled(),
      projectVisualAnalysisRunInvoked: false,
    };
  } catch (error) {
    if (importStarted) {
      for (const file of [pair.current, pair.target]) {
        await page.getByRole('button', { name: `Remover ${file.name}` }).click().catch(() => {});
      }
      const assetsAfterFailure = await invoke(page, 'project_assets_list', { directory }).catch(() => []);
      for (const asset of assetsAfterFailure) {
        if (!existingAssetIds.has(asset.assetId) && [pair.current.hash, pair.target.hash].includes(asset.assetId)) {
          await invoke(page, 'project_asset_remove', { directory, assetId: asset.assetId }).catch(() => undefined);
        }
      }
    }
    if (previousMode === 'Geral' || previousMode === 'Analisar visual' || previousMode === 'Mudar visual') {
      await page.getByRole('button', { name: previousMode, exact: true }).click().catch(() => {});
    }
    return { status: 'failed', detail: error instanceof Error ? error.message : 'Falha ao preparar as imagens Northstar.' };
  }
}

async function run() {
  await fs.access(binary);
  const identifier = process.env.NORMANDY_TAURI_TEST_IDENTIFIER;
  if (!identifier || !/^com\.normandy\.desktop\.visualqatest\.r[a-f0-9]{32}$/.test(identifier)) {
    throw new Error('Identifier Tauri efêmero ausente ou fora do namespace de teste.');
  }
  const localAppData = process.env.LOCALAPPDATA;
  if (!localAppData) throw new Error('LOCALAPPDATA não está disponível para isolar o perfil Tauri de teste.');
  appDataPath = path.join(localAppData, identifier);
  if (await pathExists(appDataPath)) {
    record('Perfil de teste', { status: 'blocked', detail: 'O diretório reservado ao identifier efêmero já existe; preservado sem leitura ou alteração.' });
    return;
  }
  ownsAppDataPath = true;
  testRoot = await fs.mkdtemp(path.join(approvedTempRoot, 'normandy-reference-tauri-'));
  const projectRoot = path.join(testRoot, 'projects');
  const projectOne = path.join(projectRoot, 'gitless-alpha');
  const projectTwo = path.join(projectRoot, 'gitless-beta');
  await fs.mkdir(projectOne, { recursive: true });
  await fs.mkdir(projectTwo, { recursive: true });
  await fs.mkdir(path.join(projectTwo, 'src'), { recursive: true });
  await fs.mkdir(path.join(projectTwo, 'styles'), { recursive: true });
  const codeFixtureFiles = [
    { path: path.join(projectTwo, 'src', 'AccountSummary.tsx'), content: 'export const AccountSummary = (props: Props) => (\n  <section\n    data-testid="account-summary"\n    className="account-summary"\n    onClick={handleSummary}\n  >\n    <h1>{accountName}</h1>\n    <div className="account-details">\n      <span>{accountOwner}</span>\n    </div>\n  </section>\n);\n' },
    { path: path.join(projectTwo, 'styles', 'account.scss'), content: '.account-summary {\n  box-sizing: border-box;\n  position: absolute;\n  left: 8vw;\n  top: 12vh;\n  width: 32vw;\n  height: 9vh;\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n}\n.account-details {\n  display: block;\n}\n' },
  ];
  for (const file of codeFixtureFiles) await fs.writeFile(file.path, file.content, 'utf8');
  const codeFixtureHashesBefore = new Map(codeFixtureFiles.map((file) => [file.path, sha256Text(file.content)]));
  appLogPath = path.join(artifacts, 'visual-reference-tauri-app.log');
  await fs.mkdir(artifacts, { recursive: true });
  const port = await freeLoopbackPort();
  const viteStatus = await ensureViteServer();
  const env = {
    ...process.env,
    NORMANDY_TAURI_TEST_SANDBOX_ROOT: projectRoot,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-address=127.0.0.1 --remote-debugging-port=${port}`,
  };
  app = spawn(binary, [], {
    cwd: path.join(root, 'src-tauri'),
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const collectLog = (chunk) => { appLog = (appLog + chunk.toString()).slice(-80_000); };
  app.stdout.on('data', collectLog);
  app.stderr.on('data', collectLog);

  try {
    await waitForDevTools(port);
  } catch (error) {
    await fs.writeFile(appLogPath, sanitizedLog(appLog), 'utf8');
    record('Tauri DEV CDP startup', {
      status: 'blocked',
      detail: `${error.message}${appLog.includes('HRESULT(0x8007139F)') ? ' O WebView2 retornou HRESULT 0x8007139F.' : ''}`,
      nextStep: 'Investigar o bootstrap WebView2/CDP conforme o log capturado antes de declarar E2E executável.',
      log: path.relative(root, appLogPath),
    });
    return;
  }

  try {
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const observedPages = new WeakSet();
  const observePage = (observedPage) => {
    if (observedPages.has(observedPage)) return;
    observedPages.add(observedPage);
    observedPage.on('pageerror', (error) => browserDiagnostics.push({ type: 'pageerror', message: error.message.slice(0, 500) }));
    observedPage.on('console', (message) => {
      if (message.type() === 'error' || message.type() === 'warning') {
        browserDiagnostics.push({
          type: `console-${message.type()}`,
          message: message.text().slice(0, 500),
          url: message.location().url,
          line: message.location().lineNumber,
        });
      }
    });
  };
  browser.on('page', observePage);
  browser.contexts().flatMap((context) => context.pages()).forEach(observePage);
  const page = await waitForNormandyPage(browser);
  observePage(page);
  if (!await installIpcAudit(page)) throw new Error('Não foi possível auditar os comandos IPC da WebView de teste.');
  await page.locator('main.desktop-shell').waitFor({ state: 'visible', timeout: 30_000 });
  await page.locator('body').waitFor({ state: 'visible', timeout: 20_000 });
  const title = await page.title();
  const bodyPreview = (await page.locator('body').innerText()).slice(0, 240);
  assert.match(`${title} ${bodyPreview}`, /Normandy|Conversa|Projeto/i, `a página ativa não parece ser Normandy: url=${page.url()} title=${title} body=${bodyPreview}`);
  await page.screenshot({ path: path.join(artifacts, 'visual-reference-tauri-desktop.png'), animations: 'disabled' });
  record('Interface real Normandy DEV', {
    status: 'passed',
    title,
    url: page.url(),
    identifier,
    screenshot: 'artifacts/visual-reference-tauri-desktop.png',
  });
  record('Servidor Vite DEV', { status: 'passed', state: viteStatus, url: viteUrl.toString() });
  await page.waitForFunction(() => {
    const badge = document.querySelector('.connection');
    return badge !== null && !badge.classList.contains('connection--checking');
  }, undefined, { timeout: 20_000 });
  await page.waitForTimeout(500);
  const projectA = await invoke(page, 'project_worktrees', { directory: projectOne });
  const projectB = await invoke(page, 'project_worktrees', { directory: projectTwo });
  assert.equal(projectA.worktrees[0]?.versionControl, 'none');
  assert.equal(projectA.worktrees[0]?.path, projectOne);
  assert.equal(projectB.worktrees[0]?.versionControl, 'none');
  record('IPC real: diretórios sem Git', { status: 'passed', roots: 2, versionControl: 'none' });

  const registeredA = await invoke(page, 'project_registry_register', { directory: projectOne });
  const idA = registeredA.projects.find((project) => project.directory === projectOne)?.id;
  assert.ok(idA, 'primeiro projeto temporário não foi persistido no catálogo');
  const registeredB = await invoke(page, 'project_registry_register', { directory: projectTwo });
  const idB = registeredB.projects.find((project) => project.directory === projectTwo)?.id;
  assert.ok(idB && idB !== idA, 'segundo projeto não recebeu identidade isolada');
  const selectedA = await invoke(page, 'project_registry_select', { projectId: idA });
  assert.equal(selectedA.selectedProjectId, idA);
  const selectedB = await invoke(page, 'project_registry_select', { projectId: idB });
  assert.equal(selectedB.selectedProjectId, idB);
  const registryReload = await invoke(page, 'project_registry_get');
  assert.equal(registryReload.selectedProjectId, idB);
  assert.ok(registryReload.projects.some((project) => project.id === idA));
  assert.ok(registryReload.projects.some((project) => project.id === idB));
  const persistedRegistry = JSON.parse(await fs.readFile(path.join(appDataPath, 'project-registry.json'), 'utf8'));
  assert.equal(persistedRegistry.selectedProjectId, idB, 'o catálogo real precisa refletir o projeto selecionado no JSON persistido');
  assert.ok(persistedRegistry.projects.some((project) => project.id === idA));
  assert.ok(persistedRegistry.projects.some((project) => project.id === idB));
  record('IPC real: troca/isolamento de projetos e catálogo persistido em disco', {
    status: 'passed', projects: 2, selectedProjectId: idB, diskReadback: true,
  });

  let testSession = null;
  let testSessionIdle = null;
  try {
    const existingSessions = await invoke(page, 'opencode_auto_sessions', { directory: projectTwo });
    testSession = existingSessions[0] ?? await invoke(page, 'opencode_auto_create_session', { directory: projectTwo });
    const selectedProjectRecord = registeredB.projects.find((project) => project.id === idB);
    const selectedWorktreeId = selectedProjectRecord?.selectedWorktreeId;
    if (!selectedWorktreeId || typeof testSession?.id !== 'string') throw new Error('Sessão/worktree temporária não foi criada pelo OpenCode local.');
    const withSession = await invoke(page, 'project_registry_set_session', {
      projectId: idB,
      worktreeId: selectedWorktreeId,
      sessionId: testSession.id,
    });
    const persistedSelection = withSession.projects.find((project) => project.id === idB)
      ?.worktrees.find((worktree) => worktree.id === selectedWorktreeId)?.selectedSessionId;
    assert.equal(persistedSelection, testSession.id);
    testSessionIdle = !(await invoke(page, 'opencode_auto_session_is_active', { directory: projectTwo, sessionId: testSession.id }));
    record('Sessão DEV isolada: criada/selecionada via IPC real', {
      status: testSessionIdle ? 'passed' : 'blocked', sessionSelected: true, idle: testSessionIdle,
    });
  } catch {
    record('Sessão DEV isolada: criada/selecionada via IPC real', { status: 'blocked', sessionSelected: false, idle: false });
  }

  let providerSnapshot = null;
  try {
    providerSnapshot = await invoke(page, 'opencode_auto_provider_catalog', { directory: projectTwo });
  } catch {
    record('Catálogo de modelo multimodal no perfil de teste', { status: 'blocked', catalogAvailable: false });
  }

  const generated = await page.evaluate(() => {
    function renderFixture(layout, mime) {
      const canvas = document.createElement('canvas');
      canvas.width = 1280;
      canvas.height = 720;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Canvas indisponível para gerar fixtures locais.');
      context.fillStyle = '#081523';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = '#10263a';
      context.fillRect(0, 0, 1280, 76);
      context.fillStyle = '#6ce4ff';
      context.font = 'bold 22px Segoe UI';
      context.fillText('NORTHSTAR · CONSOLE DE OPERAÇÕES', 36, 47);
      context.fillStyle = '#9fb6c9';
      context.font = '14px Segoe UI';
      context.fillText('FIXTURE SINTÉTICA DE AUTOTESTE · NÃO É UMA TELA DE PRODUTO', 36, 102);

      const drawPanel = (x, y, width, height, heading, lines) => {
        context.fillStyle = '#102438';
        context.fillRect(x, y, width, height);
        context.strokeStyle = '#24516a';
        context.lineWidth = 2;
        context.strokeRect(x, y, width, height);
        context.fillStyle = '#6ce4ff';
        context.font = 'bold 18px Segoe UI';
        context.fillText(heading, x + 22, y + 34);
        context.fillStyle = '#d1dfeb';
        context.font = '15px Segoe UI';
        lines.forEach((line, index) => context.fillText(line, x + 22, y + 78 + index * 32));
      };
      const drawChart = (x, y, width, height) => {
        drawPanel(x, y, width, height, 'Visão geral', ['Fila: 08 tarefas', 'Sinal: estável', 'Última atualização: local']);
        context.strokeStyle = '#65d9f0';
        context.lineWidth = 4;
        context.beginPath();
        const offsets = layout === 'current' ? [0.7, 0.55, 0.68, 0.32, 0.48] : [0.6, 0.4, 0.52, 0.2, 0.28];
        offsets.forEach((value, index) => {
          const pointX = x + 38 + index * ((width - 76) / (offsets.length - 1));
          const pointY = y + height - 42 - value * 125;
          if (index === 0) context.moveTo(pointX, pointY);
          else context.lineTo(pointX, pointY);
        });
        context.stroke();
      };

      context.fillStyle = '#0e2032';
      context.fillRect(0, 76, 180, 644);
      context.fillStyle = '#c4d4e2';
      context.font = '16px Segoe UI';
      ['Resumo', 'Telemetria', 'Relatórios'].forEach((label, index) => context.fillText(label, 28, 145 + index * 54));
      if (layout === 'current') {
        drawChart(220, 145, 620, 490);
        drawPanel(870, 145, 365, 220, 'Estado dos serviços', ['Gateway: online', 'Workers: 04', 'Alertas: 02']);
        drawPanel(870, 390, 365, 245, 'Atividade recente', ['Tarefa A · concluída', 'Tarefa B · em fila', 'Tarefa C · aguardando']);
      } else {
        drawPanel(220, 145, 365, 220, 'Estado dos serviços', ['Gateway: online', 'Workers: 04', 'Alertas: 02']);
        drawChart(615, 145, 620, 490);
        drawPanel(220, 390, 365, 245, 'Atividade recente', ['Tarefa A · concluída', 'Tarefa B · em fila', 'Tarefa C · aguardando']);
      }
      const dataUrl = canvas.toDataURL(mime, 0.92);
      return dataUrl.slice(dataUrl.indexOf(',') + 1);
    }
    return {
      currentPng: renderFixture('current', 'image/png'),
      targetJpeg: renderFixture('target', 'image/jpeg'),
    };
  });
  const currentImage = Buffer.from(generated.currentPng, 'base64');
  const targetImage = Buffer.from(generated.targetJpeg, 'base64');
  const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const currentHash = sha256(currentImage);
  const targetHash = sha256(targetImage);
  assert.deepEqual([...currentImage.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.deepEqual([...targetImage.subarray(0, 3)], [0xff, 0xd8, 0xff]);
  assert.notEqual(currentHash, targetHash);
  assert.ok(!knownRiffshotHashes.has(currentHash) && !knownRiffshotHashes.has(targetHash), 'nenhum byte deve reutilizar as fixtures RIFFSHOT conhecidas');
  const fixtureDirectory = path.join(artifacts, 'visual-reference-independent-case');
  await fs.mkdir(fixtureDirectory, { recursive: true });
  const fixtureRun = `northstar-${Date.now()}`;
  const currentFixturePath = path.join(fixtureDirectory, `${fixtureRun}-current.png`);
  const targetFixturePath = path.join(fixtureDirectory, `${fixtureRun}-target.jpg`);
  await fs.writeFile(currentFixturePath, currentImage);
  await fs.writeFile(targetFixturePath, targetImage);
  record('Caso visual independente (fixtures sintéticas)', {
    status: 'passed',
    case: 'Northstar Operations Console',
    provenance: 'geradas localmente por Canvas; não são capturas de projeto/produto',
    current: { path: path.relative(root, currentFixturePath), mime: 'image/png', size: currentImage.length, sha256: currentHash },
    target: { path: path.relative(root, targetFixturePath), mime: 'image/jpeg', size: targetImage.length, sha256: targetHash },
    distinctHashes: true,
    riffshotHashReuse: false,
  });

  const projectTestUrl = new URL(viteUrl);
  projectTestUrl.searchParams.set('native-test-project', projectTwo);
  const diagnosticsBeforeProjectNavigation = browserDiagnostics.length;
  await page.goto(projectTestUrl.toString(), { waitUntil: 'domcontentloaded' });
  if (!await installIpcAudit(page)) throw new Error('Não foi possível auditar os comandos IPC após selecionar o projeto de teste.');
  const warningsDuringProjectNavigation = browserDiagnostics
    .slice(diagnosticsBeforeProjectNavigation)
    .filter(({ type }) => type === 'console-warning');
  await page.locator('.topbar__project').waitFor({ timeout: 20_000 });
  const selectedProjectName = await page.locator('.topbar__project strong').innerText();
  assert.equal(selectedProjectName, 'gitless-beta');
  assert.equal((await invoke(page, 'project_registry_get')).selectedProjectId, idB);
  record('UI + IPC real: worktree Gitless selecionada no projeto isolado', { status: 'passed', project: selectedProjectName, projectId: idB });
  let testSessionSelectedInUi = false;
  if (testSession && typeof testSession.title === 'string') {
    try {
      await page.getByRole('button', { name: 'Sessões', exact: true }).click();
      const sessionRow = page.locator('.session-item').filter({ hasText: testSession.title }).first();
      await sessionRow.waitFor({ state: 'visible', timeout: 15_000 });
      await sessionRow.click();
      await page.waitForFunction((title) => [...document.querySelectorAll('.session-item--active')]
        .some((button) => button.getAttribute('title') === title), testSession.title, { timeout: 15_000 });
      testSessionSelectedInUi = true;
    } catch { /* readiness below reports that the test-session UI gate was not reached */ }
  }
  await page.getByRole('button', { name: 'Chat', exact: true }).click().catch(() => {});
  record('UI real: sessão OpenCode do projeto de teste selecionada', {
    status: testSessionSelectedInUi ? 'passed' : 'blocked',
    sessionSelected: testSessionSelectedInUi,
    sessionIdle: testSessionIdle === true,
  });
  let codeAssociationFlow = { status: 'blocked', reason: 'sessao_gitless_nao_selecionada' };
  if (testSessionSelectedInUi && testSession?.id) {
    try {
      const codeMapFixture = await seedVisualMapForCodeAssociation(appDataPath, projectTwo, testSession.id);
      const rejectedFixtures = await invoke(page, 'project_visual_analysis_rejected_list', {
        directory: projectTwo,
        sessionId: testSession.id,
      });
      assert.ok(rejectedFixtures.some((item) => item.analysisId === codeMapFixture.analysisId), 'a fixture rejeitada precisa estar ligada à sessão Gitless selecionada');
      const replayedMap = await invoke(page, 'project_visual_analysis_replay_rejected', {
        directory: projectTwo,
        sessionId: testSession.id,
        analysisId: codeMapFixture.analysisId,
        correctedJson: JSON.stringify(codeMapFixture.map),
      });
      assert.equal(replayedMap.analysisId, codeMapFixture.analysisId);
      assert.equal(replayedMap.referenceLayoutMap?.schemaVersion, 2);
      const selectedRecord = registeredB.projects.find((project) => project.id === idB);
      const selectedWorktreeId = selectedRecord?.selectedWorktreeId;
      assert.ok(selectedWorktreeId);
      await seedPreviousCodeAssociation(
        appDataPath,
        idB,
        selectedWorktreeId,
        testSession.id,
        codeMapFixture.analysisId,
        projectTwo,
      );
      const fixturePreview = await startFixturePreviewServer(projectTwo);
      const connectedPreview = await invoke(page, 'project_localhost_connect', {
        directory: projectTwo,
        url: fixturePreview.url,
      });
      assert.equal(connectedPreview.verifiedForWorktree, true, 'o preview do fixture deve ser associado ao processo desta worktree');

      await page.getByRole('button', { name: 'Analisar visual', exact: true }).click();
      await page.getByRole('button', { name: 'Consultar histórico de análises visuais' }).click();
      const savedMap = page.locator('.visual-analysis__history details').filter({ hasText: codeMapFixture.analysisId });
      await savedMap.waitFor({ state: 'visible', timeout: 15_000 });
      await savedMap.locator('summary').click();
      await savedMap.getByRole('button', { name: 'Investigar componentes deste mapa' }).click();
      const associationPanel = page.locator('.visual-code-associations__record');
      await associationPanel.waitFor({ state: 'visible', timeout: 20_000 });
      const associationText = await associationPanel.innerText();
      assert.match(associationText, /region-account-summary/);
      assert.match(associationText, /AccountSummary/);
      assert.match(associationText, /src\/AccountSummary\.tsx/);
      assert.match(associationText, /\.account-summary/);
      assert.match(associationText, /display: flex/);
      assert.match(associationText, /handleSummary/);
      assert.match(associationText, /Correspondência provável/);
      assert.match(associationText, /Confiança: Alta · heurística/);

      await page.getByRole('textbox', { name: 'Rota do preview DOM' }).fill('/');
      await page.getByRole('button', { name: 'Confirmar no DOM renderizado' }).click();
      try {
        await page.getByText('Confirmada no DOM', { exact: true }).waitFor({ timeout: 20_000 });
      } catch (error) {
        const diagnostics = (await associationPanel.innerText().catch(() => 'painel indisponível')).slice(-4_000);
        throw new Error(`${error instanceof Error ? error.message : String(error)}\nPainel após inspeção DOM:\n${diagnostics}`);
      }
      const renderedText = await associationPanel.innerText();
      assert.match(renderedText, /DOM real: http:\/\/127\.0\.0\.1:\d+\//);
      assert.match(renderedText, /Sobreposição com a caixa Atual.*100\.0%/);
      assert.match(renderedText, /Estilo computado: flex · absolute/);
      const renderedCommandCount = await page.evaluate(() => (window.__NORMANDY_TEST_IPC_COMMANDS__ ?? [])
        .filter((command) => command === 'project_visual_code_associations_rendered').length);
      await page.getByRole('textbox', { name: 'Rota do preview DOM' }).fill('/nested');
      await page.getByRole('button', { name: 'Confirmar no DOM renderizado' }).click();
      try {
        await page.waitForFunction(() => {
          const panelText = document.querySelector('.visual-code-associations__record')?.textContent ?? '';
          return /DOM real: http:\/\/127\.0\.0\.1:\d+\/nested/.test(panelText);
        }, null, { timeout: 20_000 });
      } catch (error) {
        const diagnostics = (await associationPanel.innerText().catch(() => 'painel indisponível')).slice(-4_000);
        const alerts = await page.getByRole('alert').allInnerTexts().catch(() => []);
        const renderedCommands = await page.evaluate(() => (window.__NORMANDY_TEST_IPC_COMMANDS__ ?? [])
          .filter((command) => command === 'project_visual_code_associations_rendered').length).catch(() => -1);
        throw new Error(`${error instanceof Error ? error.message : String(error)}\nRota preenchida: ${await page.getByRole('textbox', { name: 'Rota do preview DOM' }).inputValue().catch(() => 'indisponível')}\nBotão DOM desabilitado: ${await page.getByRole('button', { name: /Confirmar no DOM renderizado|Conferindo DOM verificado/ }).isDisabled().catch(() => true)}\nChamadas DOM antes/depois: ${renderedCommandCount}/${renderedCommands}\nAlertas: ${alerts.join(' | ')}\nPainel após tentativa /nested:\n${diagnostics}`);
      }
      try {
        await page.getByText('Ambígua no DOM', { exact: true }).waitFor({ timeout: 20_000 });
      } catch (error) {
        const diagnostics = (await associationPanel.innerText().catch(() => 'painel indisponível')).slice(-4_000);
        throw new Error(`${error instanceof Error ? error.message : String(error)}\nPainel após inspeção DOM /nested:\n${diagnostics}`);
      }
      const nestedAssociationText = await associationPanel.innerText();
      assert.match(nestedAssociationText, /DOM real: http:\/\/127\.0\.0\.1:\d+\/nested/);
      assert.equal((nestedAssociationText.match(/DOM · <section>/g) ?? []).length, 2);

      const index = await invoke(page, 'project_source_index', {
        projectId: idB, worktreeId: selectedWorktreeId, sessionId: testSession.id, directory: projectTwo,
      });
      assert.ok(index.files.some((file) => file.relativePath === 'src/AccountSummary.tsx'));
      assert.ok(index.files.some((file) => file.relativePath === 'styles/account.scss'));
      const priorRecords = await invoke(page, 'project_visual_code_associations_list', {
        projectId: idB, worktreeId: selectedWorktreeId, sessionId: testSession.id, directory: projectTwo,
      });
      assert.equal(priorRecords.length, 4);
      const previousUiRecord = page.locator('.visual-code-associations__history details')
        .filter({ hasText: codeMapFixture.analysisId }).first();
      await previousUiRecord.waitFor({ state: 'visible', timeout: 10_000 });
      await previousUiRecord.locator('summary').click();
      const previousUiRecordText = await previousUiRecord.innerText();
      assert.match(previousUiRecordText, /Ambígua/);
      assert.match(previousUiRecordText, /Sem correspondência/);
      const confirmedDomHistory = page.locator('.visual-code-associations__history details')
        .filter({ hasText: 'DOM /' }).first();
      await confirmedDomHistory.waitFor({ state: 'visible', timeout: 10_000 });
      await confirmedDomHistory.locator('summary').click();
      assert.match(await confirmedDomHistory.innerText(), /Confirmada no DOM/);
      const otherProjectWorktree = registeredA.projects.find((project) => project.id === idA)?.selectedWorktreeId;
      assert.ok(otherProjectWorktree);
      await assert.rejects(invoke(page, 'project_visual_code_associations_list', {
        projectId: idA, worktreeId: otherProjectWorktree, sessionId: testSession.id, directory: projectOne,
      }), 'associations must not cross into another project');
      await assert.rejects(invoke(page, 'project_visual_code_associations_list', {
        projectId: idB, worktreeId: selectedWorktreeId, sessionId: `${testSession.id}-other`, directory: projectTwo,
      }), 'associations must not cross into another session');

      const unchangedSourceHashes = await Promise.all(codeFixtureFiles.map(async (file) =>
        createHash('sha256').update(await fs.readFile(file.path)).digest('hex')));
      assert.deepEqual(unchangedSourceHashes, [...codeFixtureHashesBefore.values()], 'visual association must not modify project source files');
      const screenshotDirectory = path.join(root, 'screenshots', 'visual-code-associations');
      await page.getByRole('button', { name: 'Recolher Logs / Terminal' }).click().catch(() => undefined);
      await associationPanel.scrollIntoViewIfNeeded();
      const desktopScreenshot = await uniqueScreenshotPath(screenshotDirectory, 'desktop-final.png');
      await page.screenshot({ path: desktopScreenshot, animations: 'disabled' });
      const originalViewport = page.viewportSize() ?? { width: 1480, height: 940 };
      let mobileScreenshot;
      try {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.waitForTimeout(250);
        await page.locator('.visual-code-associations').scrollIntoViewIfNeeded();
        mobileScreenshot = await uniqueScreenshotPath(screenshotDirectory, 'mobile-final.png');
        await page.locator('.visual-code-associations').screenshot({ path: mobileScreenshot, animations: 'disabled' });
      } finally {
        await page.setViewportSize(originalViewport);
      }
      codeAssociationFlow = {
        status: 'passed',
        source: 'fixture local Gitless, sem execução',
        projectId: idB,
        worktreeId: selectedWorktreeId,
        sessionId: testSession.id,
        analysisId: codeMapFixture.analysisId,
        roles: ['current', 'target'],
        persistedAssociationCount: priorRecords.length,
        verifiedPreviewOrigin: connectedPreview.url,
        renderedStatus: 'ambiguous',
        renderedRoutes: ['/', '/nested'],
        confirmedRoutePreservedInHistory: true,
        sourceFilesUnchanged: true,
        otherProjectRejected: true,
        screenshots: {
          desktop: path.relative(root, desktopScreenshot),
          mobileViewport: '390x844',
          mobile: path.relative(root, mobileScreenshot),
        },
      };
    } catch (error) {
      codeAssociationFlow = {
        status: 'failed',
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }
  record('UI + IPC real: associação de mapa v2 ao código e histórico (Gitless)', codeAssociationFlow);
  record('Diagnóstico dos avisos IPC WebView', {
    status: 'observed',
    postMessageFallbacks: browserDiagnostics.filter(({ message }) => message.includes('custom protocol failed')).length,
    callbackWarningsDuringControlledNavigation: warningsDuringProjectNavigation.filter(({ message }) => message.includes("Couldn't find callback id")).length,
    callbackWarningsTotal: browserDiagnostics.filter(({ message }) => message.includes("Couldn't find callback id")).length,
    nativeIpcAssertionsPassed: true,
  });
  await page.getByRole('button', { name: 'Analisar visual', exact: true }).click();
  await page.getByRole('button', { name: /Comparar visual/ }).click();
  await page.locator('input[type="file"][aria-label="Selecionar imagem ATUAL"]').setInputFiles({
    name: `${fixtureRun}-current.png`, mimeType: 'image/png', buffer: currentImage,
  });
  await page.getByText(`${fixtureRun}-current.png`, { exact: true }).waitFor({ timeout: 20_000 });
  await page.locator('input[type="file"][aria-label="Selecionar imagem OBJETIVO"]').setInputFiles({
    name: `${fixtureRun}-target.jpg`, mimeType: 'image/jpeg', buffer: targetImage,
  });
  await page.getByText(`${fixtureRun}-target.jpg`, { exact: true }).waitFor({ timeout: 20_000 });
  const assetList = await invoke(page, 'project_assets_list', { directory: projectTwo });
  const importedCurrent = assetList.find((asset) => asset.filename === `${fixtureRun}-current.png`);
  const importedTarget = assetList.find((asset) => asset.filename === `${fixtureRun}-target.jpg`);
  assert.ok(importedCurrent, 'a UI não persistiu a imagem Atual pela integração real');
  assert.ok(importedTarget, 'a UI não persistiu a imagem Objetivo pela integração real');
  assert.equal(importedCurrent.mime, 'image/png');
  assert.equal(importedTarget.mime, 'image/jpeg');
  assert.equal(importedCurrent.assetId, currentHash, 'os bytes Atual persistidos precisam corresponder ao hash da fixture independente');
  assert.equal(importedTarget.assetId, targetHash, 'os bytes Objetivo persistidos precisam corresponder ao hash da fixture independente');
  const otherProjectAssets = await invoke(page, 'project_assets_list', { directory: projectOne });
  assert.ok(!otherProjectAssets.some((asset) => asset.assetId === importedCurrent.assetId || asset.assetId === importedTarget.assetId));
  await page.locator('input[type="file"][aria-label="Selecionar imagem ATUAL"]').setInputFiles({
    name: 'conteudo-incompativel.jpg', mimeType: 'image/jpeg', buffer: currentImage,
  });
  const nativeAttachmentError = await page.getByRole('alert').innerText({ timeout: 20_000 });
  assert.match(nativeAttachmentError, /assinatura ou o conteúdo não corresponde ao formato/i);
  await page.locator('input[type="file"][aria-label="Selecionar imagem OBJETIVO"]').setInputFiles({
    name: 'acima-do-limite.png', mimeType: 'image/png', buffer: Buffer.alloc(5 * 1024 * 1024 + 1),
  });
  const oversizedAttachmentError = await page.getByRole('alert').innerText({ timeout: 20_000 });
  assert.match(oversizedAttachmentError, /5 MiB|5 MB/i);
  const assetsAfterRejectedAttachments = await invoke(page, 'project_assets_list', { directory: projectTwo });
  assert.equal(assetsAfterRejectedAttachments.length, assetList.length, 'attachments rejected by MIME or local size must not be persisted');

  const modelButton = page.locator('.model-picker__trigger');
  const selectedModelLabel = await modelButton.getAttribute('aria-label').catch(() => null);
  const selectedModelName = selectedModelLabel?.replace(/^Modelo da conversa:\s*/, '').trim() ?? null;
  const providerCatalog = providerSnapshot?.catalog;
  const connectedProviderIds = Array.isArray(providerCatalog?.connected) ? providerCatalog.connected : [];
  const allProviders = Array.isArray(providerCatalog?.all) ? providerCatalog.all : [];
  const selectedModelCandidate = allProviders.flatMap((provider) => Object.values(provider.models ?? {})
    .map((model) => ({ provider, model })))
    .find(({ provider, model }) => `${model.name ?? model.id} · ${provider.id}` === selectedModelName);
  const selectedModelProviderConnected = Boolean(selectedModelCandidate && connectedProviderIds.includes(selectedModelCandidate.provider.id));
  const selectedInput = selectedModelCandidate?.model.capabilities?.input;
  const selectedOutputText = selectedModelCandidate?.model.capabilities?.output?.text === true
    || selectedModelCandidate?.model.modalities?.output?.includes('text') === true;
  const selectedModelImageTextCompatible = Boolean(
    selectedModelProviderConnected && selectedInput?.image === true && selectedInput.text === true && selectedOutputText,
  );
  const selectedSession = testSession ? await invoke(page, 'project_registry_get') : null;
  const savedTestSessionId = selectedSession?.projects.find((project) => project.id === idB)
    ?.worktrees.find((worktree) => worktree.id === registeredB.projects.find((project) => project.id === idB)?.selectedWorktreeId)
    ?.selectedSessionId;
  const selectedSessionPersisted = Boolean(testSession && savedTestSessionId === testSession.id && testSessionSelectedInUi);
  const analysisButton = page.getByRole('button', { name: /Interpretar com modelo atual/ });
  const analysisActionVisible = await analysisButton.count() > 0;
  const analysisActionEnabled = analysisActionVisible && await analysisButton.isEnabled();
  const readinessReasons = [];
  if (!selectedSessionPersisted) readinessReasons.push('sessao_de_teste_nao_selecionada_na_ui');
  if (testSessionIdle !== true) readinessReasons.push('sessao_nao_confirmada_inativa');
  if (!selectedModelName || selectedModelName === 'Padrão OpenCode') readinessReasons.push('nenhum_modelo_explicitamente_selecionado');
  else if (!selectedModelProviderConnected || !selectedModelImageTextCompatible) readinessReasons.push('modelo_nao_confirmado_conectado_com_imagem_e_saida_textual');
  if (!analysisActionVisible) readinessReasons.push('acao_de_analise_visual_nao_apresentada');
  const ipcCommands = await page.evaluate(() => Array.isArray(window.__NORMANDY_TEST_IPC_COMMANDS__)
    ? window.__NORMANDY_TEST_IPC_COMMANDS__ : []);
  const analysisRunCommandCount = ipcCommands.filter((command) => command === 'project_visual_analysis_run').length;
  assert.equal(analysisRunCommandCount, 0, 'o teste de prontidão não pode disparar inferência');
  record('Prontidão do fluxo de análise visual (sem inferência)', {
    status: readinessReasons.length === 0 && analysisActionEnabled ? 'ready' : 'blocked',
    projectSelected: (await invoke(page, 'project_registry_get')).selectedProjectId === idB,
    testSessionSelected: selectedSessionPersisted,
    testSessionIdle: testSessionIdle === true,
    selectedModel: selectedModelName,
    selectedModelProviderConnected,
    selectedModelImageTextCompatible,
    connectedProviderCount: connectedProviderIds.length,
    compatibleImageTextModelCount: allProviders.flatMap((provider) => Object.values(provider.models ?? {}))
      .filter((model) => model.capabilities?.input?.image === true && model.capabilities.input.text === true
        && (model.capabilities?.output?.text === true || model.modalities?.output?.includes('text') === true)).length,
    analysisActionVisible,
    analysisActionEnabled,
    projectVisualAnalysisRunInvocations: analysisRunCommandCount,
    blockedBy: readinessReasons,
  });
  record('UI + IPC real: anexos PNG/JPEG com papéis Atual/Objetivo e isolamento', {
    status: 'passed',
    case: 'Northstar Operations Console',
    roles: ['current', 'target'],
    mime: ['image/png', 'image/jpeg'],
    projectScoped: true,
    sourceHashesVerified: [currentHash, targetHash],
    importedAssetIds: [importedCurrent.assetId, importedTarget.assetId],
    nativeMismatchErrorVisible: true,
    oversizedImageRejected: true,
  });

  await fs.writeFile(appLogPath, sanitizedLog(appLog), 'utf8');
  const pageErrors = browserDiagnostics.filter(({ type }) => type === 'pageerror');
  assert.deepEqual(pageErrors, [], 'WebView apresentou exceção JavaScript não tratada');
  const consoleErrors = browserDiagnostics.filter(({ type }) => type === 'console-error');
  assert.deepEqual(consoleErrors, [], 'WebView apresentou erro de console ou recurso HTTP');
  const postMessageFallbackCount = browserDiagnostics.filter(({ message }) => message.includes('custom protocol failed')).length;
  const callbackIdWarningCount = browserDiagnostics.filter(({ message }) => message.includes("Couldn't find callback id")).length;
  record('Diagnóstico de avisos IPC', {
    status: 'observed',
    postMessageFallbackCount,
    callbackIdWarningCount,
    nativeIpcCommandsCompleted: true,
    callbackWarningsFollowControlledNavigation: warningsDuringProjectNavigation.some(({ message }) => message.includes("Couldn't find callback id")),
  });
  record('Logs runtime', {
    status: 'captured',
    path: path.relative(root, appLogPath),
    webviewDiagnosticCount: browserDiagnostics.length,
    webviewErrors: browserDiagnostics.filter(({ type }) => type !== 'console-warning'),
  });
} finally {
  if (browser) await browser.close().catch(() => {});
  if (app && !childExited(app)) {
    app.kill();
    await Promise.race([
      new Promise((resolve) => app.once('close', resolve)),
      new Promise((resolve) => setTimeout(resolve, 5_000)),
    ]);
  }
}
}

async function inspectExistingDev() {
  const rawEndpoint = process.env.NORMANDY_TAURI_CDP_URL;
  if (!rawEndpoint) throw new Error('NORMANDY_TAURI_CDP_URL não foi definido pela inicialização DEV supervisionada.');
  const endpoint = new URL(rawEndpoint);
  if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' || endpoint.username || endpoint.password) {
    throw new Error('O endpoint CDP de inspeção precisa ser HTTP loopback, sem credenciais.');
  }

  browser = await chromium.connectOverCDP(endpoint.origin);
  const page = await waitForNormandyPage(browser);
  await page.locator('body').waitFor({ state: 'visible', timeout: 20_000 });
  const connectionSettled = await page.waitForFunction(() => {
    const badge = document.querySelector('.connection');
    return badge !== null && !badge.classList.contains('connection--checking');
  }, undefined, { timeout: 25_000 }).then(() => true).catch(() => false);
  if (!await installIpcAudit(page)) throw new Error('A WebView DEV não expôs o IPC Tauri esperado.');

  const title = await page.title();
  const projectModeLabel = await page.locator('.topbar__project-label').innerText().catch(() => '');
  const visibleProjectName = await page.locator('.topbar__project strong').innerText().catch(() => '');
  const connectionText = await page.locator('.connection').innerText().catch(() => '');
  const registry = await invoke(page, 'project_registry_get');
  const projects = Array.isArray(registry?.projects) ? registry.projects : [];
  const selectedProject = projects.find((project) => project.id === registry?.selectedProjectId);
  const selectedWorktree = selectedProject?.worktrees?.find((worktree) => worktree.id === selectedProject.selectedWorktreeId);
  const projectDirectory = selectedWorktree?.directory ?? selectedProject?.directory ?? null;
  const projectAvailability = registry?.availability?.find((entry) => entry.projectId === registry?.selectedProjectId) ?? null;
  if (selectedProject && projectAvailability?.available === true && projectModeLabel !== 'PROJETO') {
    await page.waitForFunction(() => document.querySelector('.topbar__project-label')?.textContent?.trim() === 'PROJETO', undefined, { timeout: 10_000 }).catch(() => undefined);
  }
  const hydratedProjectModeLabel = await page.locator('.topbar__project-label').innerText().catch(() => projectModeLabel);
  const hydratedVisibleProjectName = await page.locator('.topbar__project strong').innerText().catch(() => visibleProjectName);
  const projectUiMatches = Boolean(selectedProject && projectAvailability?.available === true && hydratedProjectModeLabel === 'PROJETO'
    && (hydratedVisibleProjectName === selectedProject.name || hydratedVisibleProjectName === path.win32.basename(projectDirectory ?? '')));

  let health = null;
  let sessions = [];
  let selectedSession = null;
  let sessionActive = null;
  let providerSnapshot = null;
  if (projectDirectory) {
    try { health = await invoke(page, 'opencode_auto_health', { startIfMissing: false }); }
    catch { health = null; }
    if (health?.healthy === true) {
      try {
        sessions = await invoke(page, 'opencode_auto_sessions', { directory: projectDirectory });
      } catch { sessions = []; }
      const selectedSessionId = selectedWorktree?.selectedSessionId ?? null;
      selectedSession = Array.isArray(sessions) ? sessions.find((session) => session.id === selectedSessionId) ?? null : null;
      if (selectedSessionId && selectedSession) {
        try { sessionActive = await invoke(page, 'opencode_auto_session_is_active', { directory: projectDirectory, sessionId: selectedSessionId }); }
        catch { sessionActive = null; }
      }
      try { providerSnapshot = await invoke(page, 'opencode_auto_provider_catalog', { directory: projectDirectory }); }
      catch { providerSnapshot = null; }
    }
  }

  const selectedModelLabel = await page.locator('.model-picker__trigger').getAttribute('aria-label').catch(() => null);
  const selectedModelName = selectedModelLabel?.replace(/^Modelo da conversa:\s*/, '').trim() ?? null;
  const catalog = providerSnapshot?.catalog;
  const connectedProviderIds = Array.isArray(catalog?.connected)
    ? catalog.connected.filter((providerId) => typeof providerId === 'string') : [];
  const allProviders = Array.isArray(catalog?.all) ? catalog.all : [];
  const availableModels = allProviders.flatMap((provider) => Object.values(provider.models ?? {})
    .map((model) => ({ provider, model })));
  const selectedModelEntry = availableModels.find(({ provider, model }) =>
    `${model.name ?? model.id} · ${provider.id}` === selectedModelName) ?? null;
  const selectedModelConnected = Boolean(selectedModelEntry && connectedProviderIds.includes(selectedModelEntry.provider.id));
  const selectedInput = selectedModelEntry?.model.capabilities?.input;
  const selectedOutputsText = selectedModelEntry?.model.capabilities?.output?.text === true
    || selectedModelEntry?.model.modalities?.output?.includes('text') === true;
  const selectedVariant = await page.getByLabel('Variante do modelo').inputValue().catch(() => null);
  const variantConfigured = !selectedVariant || Boolean(selectedModelEntry?.model.variants
    && Object.prototype.hasOwnProperty.call(selectedModelEntry.model.variants, selectedVariant));
  const selectedModelCompatible = Boolean(selectedModelConnected
    && selectedInput?.image === true && selectedInput.text === true && selectedOutputsText && variantConfigured);
  const compatibleConnectedModelCount = availableModels.filter(({ provider, model }) => connectedProviderIds.includes(provider.id)
    && model.capabilities?.input?.image === true && model.capabilities.input.text === true
    && (model.capabilities?.output?.text === true || model.modalities?.output?.includes('text') === true)).length;
  const authOptions = selectedModelEntry ? providerSnapshot?.authMethods?.[selectedModelEntry.provider.id] : null;
  const manualAuthMethods = selectedModelEntry && !selectedModelConnected && Array.isArray(authOptions)
    ? authOptions.filter((method) => method && typeof method.type === 'string' && typeof method.label === 'string')
      .map((method) => ({ type: method.type, label: method.label }))
    : [];
  const availableProviderAuthMethods = Object.entries(providerSnapshot?.authMethods ?? {})
    .filter(([, methods]) => Array.isArray(methods))
    .map(([providerId, methods]) => ({
      providerId,
      methods: methods.filter((method) => method && typeof method.type === 'string' && typeof method.label === 'string')
        .map((method) => ({ type: method.type, label: method.label })),
    }))
    .filter(({ methods }) => methods.length > 0);
  const sessionSelected = Boolean(selectedSession && typeof selectedSession.id === 'string');
  const sessionIdle = sessionActive === false;
  let sessionRecovered = false;
  let sessionHistoryMessageCount = null;
  let sessionRecoveryBlock = null;
  if (sessionSelected && sessionIdle) {
    const duplicateTitleCount = sessions.filter((session) => session.title === selectedSession.title).length;
    if (duplicateTitleCount !== 1) {
      sessionRecoveryBlock = 'O título da sessão selecionada não é único no projeto; para evitar trocar para uma sessão incorreta, nenhuma seleção foi alterada.';
    } else {
      let openedSessionNavigation = false;
      try {
        let selectedSessionRow = page.locator('.session-item--active');
        let activeRowTitle = await selectedSessionRow.count() === 1
          ? await selectedSessionRow.getAttribute('title') : null;
        if (activeRowTitle !== selectedSession.title) {
          // Reveal the existing project session list; select only the unique title
          // that matches the worktree's persisted selectedSessionId.
          await page.getByRole('button', { name: 'Sessões', exact: true }).click();
          openedSessionNavigation = true;
          await page.locator('.session-list').waitFor({ state: 'visible', timeout: 10_000 });
          const matchingRows = await page.locator('button.session-item').evaluateAll((rows, title) =>
            rows.map((row, index) => ({ row, index })).filter(({ row }) => row.getAttribute('title') === title)
              .map(({ index }) => index), selectedSession.title);
          if (matchingRows.length !== 1) throw new Error('A sessão persistida não aparece uma única vez na lista visível de sessões do projeto. Nenhuma sessão foi selecionada.');
          await page.locator('button.session-item').nth(matchingRows[0]).click();
          selectedSessionRow = page.locator('.session-item--active');
        } else {
          // Reload only the exact session already active in the UI.
          await selectedSessionRow.click();
        }
        await page.waitForFunction((title) => {
          const row = document.querySelector('.session-item--active');
          return row?.getAttribute('title') === title
            && !row.textContent?.includes('Verificando sessão');
        }, selectedSession.title, { timeout: 15_000 });
        const sessionHistory = await invoke(page, 'opencode_auto_messages', {
          directory: projectDirectory,
          sessionId: selectedSession.id,
        });
        if (!Array.isArray(sessionHistory)) throw new Error('O histórico retornado não é uma lista válida.');
        sessionHistoryMessageCount = sessionHistory.length;
        sessionRecovered = true;
      } catch (error) {
        sessionRecoveryBlock = error instanceof Error ? error.message : String(error);
      } finally {
        if (openedSessionNavigation) {
          await page.getByRole('button', { name: 'Chat', exact: true }).click().catch(() => undefined);
        }
      }
    }
  }
  const analysisPreflightReady = Boolean(projectUiMatches && sessionSelected && sessionIdle && sessionRecovered && selectedModelCompatible);
  const manualActions = [];
  if (health?.healthy !== true) manualActions.push('Conferir a badge de conexão da Normandy DEV e usar Verificar/Reconectar para o servidor OpenCode local; o preflight usou startIfMissing=false.');
  if (selectedProject && projectAvailability?.available !== true) {
    manualActions.push('No Catálogo de projetos, use Reassociar e selecione uma pasta existente autorizada para o projeto registrado.');
  } else if (!projectUiMatches) {
    manualActions.push('Na Normandy DEV, abrir/selecionar a aba do projeto desejado e confirmar que ela corresponde ao projeto do Catálogo.');
  }
  if (!sessionSelected) manualActions.push('Selecionar uma sessão de projeto existente na Normandy DEV.');
  else if (!sessionIdle) manualActions.push('A sessão existente está executando; aguardar sua conclusão antes da análise. O preflight não interrompe nem envia mensagens.');
  else if (!sessionRecovered) manualActions.push(`Recuperar pela UI a sessão existente já associada ao projeto e confirmar que seu histórico abre sem selecionar outra sessão.${sessionRecoveryBlock ? ` Detalhe: ${sessionRecoveryBlock}` : ''}`);
  if (!selectedModelEntry) manualActions.push('Selecionar explicitamente no ModelPicker um modelo de imagem com saída textual.');
  if (selectedModelEntry && !selectedModelConnected) manualActions.push(manualAuthMethods.length
    ? `Conectar o provider ${selectedModelEntry?.provider.id} pela ação normal de autenticação/configuração indicada pela Normandy (${manualAuthMethods.map((method) => method.label).join(', ')}).`
    : 'Conectar, pela UI normal do OpenCode, um provider que ofereça o modelo selecionado.');
  if (health?.healthy === true && connectedProviderIds.length === 0 && !selectedModelEntry) {
    manualActions.push(availableProviderAuthMethods.length
      ? `Nenhum provider está conectado neste perfil. Configure/autentique o provider escolhido na UI normal (opções do catálogo: ${availableProviderAuthMethods.map(({ providerId, methods }) => `${providerId}: ${methods.map((method) => method.label).join(', ')}`).join('; ')}).`
      : 'Nenhum provider está conectado neste perfil; autentique pela UI normal do OpenCode o provider multimodal desejado.');
  }
  if (selectedModelEntry && selectedModelConnected && !selectedModelCompatible) manualActions.push('Selecionar uma variante válida e confirmar entrada de imagem e saída textual.');

  let stagedNorthstar = null;
  if (process.argv.includes('--stage-northstar')) {
    if (!analysisPreflightReady || !projectDirectory) {
      stagedNorthstar = { status: 'blocked', reason: 'preflight_do_projeto_sessao_ou_modelo_nao_pronto', manualActions };
    } else {
      stagedNorthstar = await stageNorthstarInSelectedProject(page, projectDirectory);
    }
  }

  const nativeCommands = await page.evaluate(() => Array.isArray(window.__NORMANDY_TEST_IPC_COMMANDS__)
    ? window.__NORMANDY_TEST_IPC_COMMANDS__ : []);
  const analysisCommandInvocations = nativeCommands.filter((command) => command === 'project_visual_analysis_run').length;
  if (analysisCommandInvocations !== 0) throw new Error('A inspeção read-only observou uma chamada de análise inesperada.');
  if (stagedNorthstar) stagedNorthstar.projectVisualAnalysisRunInvocations = analysisCommandInvocations;
  record('Preflight da Normandy DEV persistente (sem inferência)', {
    status: analysisPreflightReady ? 'ready' : 'blocked',
    title,
    connectionText,
    openCodeHealthy: health?.healthy === true,
    openCodeVersion: health?.version ?? null,
    connectionSettled,
    opencodeHealthy: health?.healthy === true,
    opencodeVersion: health?.version ?? null,
    selectedProjectName: selectedProject?.name ?? null,
    projectUiMatchesRegistry: projectUiMatches,
    projectSelected: Boolean(selectedProject),
    projectAvailable: projectAvailability?.available === true,
    projectNameMatchesUi: selectedProject?.name === hydratedVisibleProjectName,
    sessionSelected: sessionSelected,
    sessionActive: sessionActive,
    sessionIdle,
    sessionRecovered,
    sessionTitle: selectedSession?.title ?? null,
    sessionHistoryMessageCount,
    sessionRecoveryBlock,
    modelLabel: selectedModelName,
    modelProvider: selectedModelEntry?.provider.id ?? null,
    modelConnected: selectedModelConnected,
    modelImageTextOutputCompatible: selectedModelCompatible,
    connectedProviderCount: connectedProviderIds.length,
    connectedCompatibleModelCount: compatibleConnectedModelCount,
    availableProviderAuthMethods,
    analysisCommandInvocations,
    requiredManualActions: manualActions,
  });
  if (stagedNorthstar) record('Preparação automática Northstar na sessão selecionada (sem inferência)', {
    ...stagedNorthstar,
    selectedProjectName: selectedProject?.name ?? null,
  });
  if (process.env.NORMANDY_TAURI_PRESERVE_APP === '1') browser = undefined;
  else {
    await browser.close();
    browser = undefined;
  }
}

async function updateAutotestReportWithLivePreflight() {
  const reportPath = path.join(artifacts, 'visual-reference-autotests.md');
  const sectionMarker = '## Controlled DEV profile readiness (no inference)';
  const preflight = results.find((result) => result.name === 'Preflight da Normandy DEV persistente (sem inferência)');
  const stage = results.find((result) => result.name === 'Preparação automática Northstar na sessão selecionada (sem inferência)');
  const report = await fs.readFile(reportPath, 'utf8').catch(() => '# Autotestes de Referência Visual\n');
  const baseReport = report.includes(sectionMarker) ? report.slice(0, report.indexOf(sectionMarker)).trimEnd() : report.trimEnd();
  const lines = [
    '',
    sectionMarker,
    '',
    `- Executado: ${new Date().toISOString()}`,
    `- Perfil Tauri: ${preflight?.title ? 'com.normandy.desktop.dev' : 'não confirmado'}; CDP foi vinculado somente a 127.0.0.1.`,
    `- Projeto UI/registry: ${preflight?.projectUiMatchesRegistry ? 'confirmado' : 'bloqueado'} (${preflight?.selectedProjectName ?? 'nenhum'}). Sessão existente: ${preflight?.sessionTitle ?? 'nenhuma'}; selecionada=${preflight?.sessionSelected === true}; recuperada pela UI=${preflight?.sessionRecovered === true}; OpenCode executando=${preflight?.sessionActive === true}; ociosa=${preflight?.sessionIdle === true}; mensagens acessíveis=${preflight?.sessionHistoryMessageCount ?? 'não verificadas'}.`,
    `- Modelo: ${preflight?.modelLabel ?? 'não selecionado'}; provider conectado=${preflight?.modelConnected === true}; entrada imagem e saída textual compatíveis=${preflight?.modelImageTextOutputCompatible === true}.`,
    `- Northstar Atual/Objetivo: ${stage?.status ?? 'não preparado'}; invocações de project_visual_analysis_run=${preflight?.analysisCommandInvocations ?? 0}. Nenhuma inferência foi executada.`,
    '- Detalhes e manualActions: artifacts/visual-reference-dev-preflight.json.',
  ];
  await fs.mkdir(artifacts, { recursive: true });
  await fs.writeFile(reportPath, `${baseReport}\n${lines.join('\n')}\n`, 'utf8');
}

if (process.argv.includes('--inspect-existing')) {
  try {
    await inspectExistingDev();
  } catch (error) {
    record('Preflight da Normandy DEV persistente (sem inferência)', {
      status: 'blocked', detail: error instanceof Error ? error.message : String(error),
      analysisCommandInvocations: 0,
    });
  } finally {
    await fs.mkdir(artifacts, { recursive: true });
    await fs.writeFile(path.join(artifacts, 'visual-reference-dev-preflight.json'), `${JSON.stringify(results, null, 2)}\n`, 'utf8');
    await updateAutotestReportWithLivePreflight();
  }
  if (results.some(({ status }) => status === 'failed')) process.exitCode = 1;
  process.stdout.write(`${JSON.stringify(results)}\n`);
  if (process.env.NORMANDY_TAURI_PRESERVE_APP === '1') process.exit(process.exitCode ?? 0);
} else {
try {
  await run();
  if (results.some(({ status }) => status === 'failed')) process.exitCode = 1;
} catch (error) {
  record('Tauri DEV E2E', {
    status: 'failed',
    detail: error instanceof Error ? error.stack ?? error.message : String(error),
  });
  process.exitCode = 1;
} finally {
  if (app && !childExited(app)) app.kill();
  if (app && !childExited(app)) {
    await Promise.race([
      new Promise((resolve) => app.once('close', resolve)),
      new Promise((resolve) => setTimeout(resolve, 5_000)),
    ]);
  }
  if (fixturePreviewServer && !childExited(fixturePreviewServer)) {
    fixturePreviewServer.kill();
    await Promise.race([
      new Promise((resolve) => fixturePreviewServer.once('close', resolve)),
      new Promise((resolve) => setTimeout(resolve, 5_000)),
    ]);
  }
  if (viteProcess && !childExited(viteProcess)) {
    viteProcess.kill();
    await Promise.race([
      new Promise((resolve) => viteProcess.once('close', resolve)),
      new Promise((resolve) => setTimeout(resolve, 5_000)),
    ]);
  }
  if (appLogPath) {
    const runtimeLog = [
      appLog.trim(),
      viteLog.trim() ? `[Vite]\n${viteLog.trim()}` : '',
      JSON.stringify(browserDiagnostics, null, 2),
    ].filter(Boolean).join('\n\n');
    await fs.writeFile(appLogPath, sanitizedLog(runtimeLog), 'utf8');
  }
  if (testRoot) await fs.rm(testRoot, { recursive: true, force: true });
  if (ownsAppDataPath && (!app || childExited(app)) && await pathExists(appDataPath)) {
    await fs.rm(appDataPath, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 });
    if (await pathExists(appDataPath)) {
      record('Perfil de teste', { status: 'cleanup-blocked', detail: 'O diretório temporário do identifier efêmero ainda existe após encerrar a aplicação; preservado para evitar excluir arquivos em uso.' });
    }
  }
  if (results.some(({ status }) => status === 'cleanup-blocked')) process.exitCode = 1;
  await fs.writeFile(path.join(artifacts, 'visual-reference-tauri-results.json'), `${JSON.stringify(results, null, 2)}\n`, 'utf8');
}
process.stdout.write(`${JSON.stringify(results)}\n`);
}
