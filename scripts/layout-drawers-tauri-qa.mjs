import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { QaProcessExecution, readTaskSnapshotWithinTimeout } from './qa-process-lifecycle.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
const fixtureDirectory = path.join(root, 'screenshots', 'layout-qa-fixture');
const outputDirectory = path.join(root, 'screenshots', 'main-layout');
const targetDirectory = path.join(root, 'src-tauri', 'target', 'layout-drawers-qa');
const configPath = path.join(root, 'src-tauri', `tauri.layout-qa-${process.pid}.conf.json`);
const vitePort = 1462;
const cdpPort = 9364;
const createdFixtureFiles = [];
let child;
let childExecution;
let socket;
let target;
let nextId = 1;
const pending = new Map();

async function waitForTarget(timeoutMs = 600_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const targets = await fetch(`http://127.0.0.1:${cdpPort}/json`).then((response) => response.json());
      const page = targets.find((item) => item.type === 'page' && item.url.startsWith(`http://127.0.0.1:${vitePort}/`));
      if (page?.webSocketDebuggerUrl) return page;
    } catch { /* Tauri/WebView ainda está inicializando. */ }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('A janela Tauri QA não ficou disponível no prazo esperado.');
}

function send(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const response = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (response.exceptionDetails) throw new Error(response.exceptionDetails.text);
  return response.result?.value;
}

async function invoke(name, args = {}) {
  const result = await evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(name)}, ${JSON.stringify(args)}).then(value => ({ value })).catch(error => ({ error: String(error) }))`);
  if (result?.error) throw new Error(`Tauri IPC ${name}: ${result.error}`);
  return result?.value;
}

function nextCapturePath(name) {
  let file = `${name}-final.png`;
  let suffix = 2;
  while (existsSync(path.join(outputDirectory, file))) file = `${name}-final-${suffix++}.png`;
  return path.join(outputDirectory, file);
}

async function capture(name) {
  const image = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const destination = nextCapturePath(name);
  writeFileSync(destination, Buffer.from(image.data, 'base64'));
  console.log(`Captura Tauri real: ${destination}`);
}

async function createFixture() {
  if (existsSync(fixtureDirectory)) throw new Error(`A pasta de fixture já existe; nenhuma imagem será sobrescrita: ${fixtureDirectory}`);
  mkdirSync(fixtureDirectory, { recursive: true });
  const source = path.join(root, 'references', 'normandy-avatar.png');
  for (let index = 1; index <= 30; index += 1) {
    const filename = `layout-fixture-${String(index).padStart(2, '0')}.png`;
    const destination = path.join(fixtureDirectory, filename);
    copyFileSync(source, destination);
    createdFixtureFiles.push(destination);
  }
}

function assertPortAvailable(port) {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', () => reject(new Error(`A porta QA ${port} já está em uso; nenhum processo existente será alterado.`)));
    server.listen(port, '127.0.0.1', () => server.close((error) => error ? reject(error) : resolve()));
  });
}

async function main() {
  await Promise.all([assertPortAvailable(vitePort), assertPortAvailable(cdpPort)]);
  await createFixture();
  mkdirSync(outputDirectory, { recursive: true });
  writeFileSync(configPath, JSON.stringify({
    identifier: `com.normandy.desktop.layoutqa${process.pid}`,
    build: {
      beforeDevCommand: `npm run dev -- --host 127.0.0.1 --port ${vitePort} --strictPort`,
      devUrl: `http://127.0.0.1:${vitePort}`,
    },
  }, null, 2));
  child = spawn(process.execPath, [cli, 'dev', '--config', path.relative(root, configPath)], {
    cwd: root,
    env: {
      ...process.env,
      CARGO_TARGET_DIR: targetDirectory,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-address=127.0.0.1 --remote-debugging-port=${cdpPort}`,
    },
    stdio: 'inherit',
  });
  childExecution = new QaProcessExecution(child.pid, `layout-qa-${process.pid}`);
  const page = await waitForTarget();
  target = page;
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (!message.id) return;
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) request.reject(new Error(message.error.message));
    else request.resolve(message.result);
  });

  await send('Page.enable');
  const registered = await invoke('project_registry_register', { directory: root });
  assert.ok(registered.selectedProjectId, 'O projeto fixture foi registrado no perfil Tauri isolado.');
  await send('Page.reload', { ignoreCache: true });
  await new Promise((resolve) => setTimeout(resolve, 5_000));

  const ready = await evaluate(`(() => {
    const button = [...document.querySelectorAll('.main-navigation__item')].find((item) => item.textContent.trim() === 'Chat');
    button?.click();
    return true;
  })()`);
  assert.equal(ready, true);

  let result;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    result = await evaluate(`(() => {
      const workspace = document.querySelector('.workspace--dashboard');
      const gallery = document.querySelector('.project-previews-gallery');
       const environment = document.querySelector('.project-environment--compact');
       const server = document.querySelector('.project-panel--context');
       const previews = document.querySelector('.project-previews-drawer');
       const tasks = document.querySelector('.task-progress-panel');
       const cards = document.querySelectorAll('.project-previews-gallery__card').length;
       const galleryBody = document.querySelector('.project-previews-gallery__body');
       if (!workspace || !gallery || !environment || !server || !previews || !tasks || cards < 30 || galleryBody?.getAttribute('aria-busy') !== 'false') return null;
      const bounds = (selector) => { const rect = document.querySelector(selector).getBoundingClientRect(); return { top: rect.top, height: rect.height, bottom: rect.bottom }; };
      const rows = getComputedStyle(workspace).gridTemplateRows.split(' ').map(Number);
      return {
         rows,
         viewport: { width: innerWidth, height: innerHeight, areas: getComputedStyle(workspace).gridTemplateAreas, columns: getComputedStyle(workspace).gridTemplateColumns },
        workspace: bounds('.workspace--dashboard'),
         hero: bounds('.assistant-card'),
         heroGrid: { area: getComputedStyle(document.querySelector('.assistant-card')).gridArea, row: getComputedStyle(document.querySelector('.assistant-card')).gridRow, column: getComputedStyle(document.querySelector('.assistant-card')).gridColumn },
        chat: bounds('.chat'),
         server: bounds('.project-panel--context'),
         previews: bounds('.project-previews-drawer'),
         tasks: bounds('.task-progress-panel'),
        environment: bounds('.project-environment--compact'),
        gallery: bounds('.project-previews-gallery'),
        galleryBody: { clientHeight: document.querySelector('.project-previews-gallery__body').clientHeight, scrollHeight: document.querySelector('.project-previews-gallery__body').scrollHeight },
        screenshotCards: cards,
         localFooterVisible: (() => { const note = document.querySelector('.security-note'); return Boolean(note && getComputedStyle(note).display !== 'none' && note.getBoundingClientRect().height > 0); })(),
      };
    })()`);
    if (result) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  assert.ok(result, 'O dashboard carregou a galeria com 30 screenshots no app Tauri.');
  console.log(`Diagnóstico layout: ${JSON.stringify(result)}`);
   assert.ok(result.screenshotCards >= 30, `A galeria deve exibir as 30 imagens fixture mesmo com screenshots preexistentes: ${result.screenshotCards}`);
  assert.ok(result.galleryBody.scrollHeight > result.galleryBody.clientHeight, 'A lista de screenshots deve rolar internamente.');
   assert.ok(result.server.height > 0 && result.previews.height > 0 && result.tasks.height > 0, 'Os três painéis direitos devem estar visíveis.');
   assert.ok([result.server, result.previews, result.tasks].every((panel) => Math.abs(panel.height - result.server.height) < 1), 'As três gavetas direitas devem ter alturas iguais.');
  assert.equal(result.localFooterVisible, false, 'O rodapé de conexão local foi removido.');

   const beforeScroll = await evaluate(`(() => { const item = document.querySelector('.project-previews-drawer').getBoundingClientRect(); return { top:item.top,height:item.height }; })()`);
  await evaluate(`(() => { const body = document.querySelector('.project-previews-gallery__body'); body.scrollTop = body.scrollHeight; return body.scrollTop; })()`);
   const afterScroll = await evaluate(`(() => { const item = document.querySelector('.project-previews-drawer').getBoundingClientRect(); return { top:item.top,height:item.height }; })()`);
   assert.deepEqual(afterScroll, beforeScroll, 'A rolagem da galeria não deve alterar as dimensões do painel.');
   const drawerSelectors = ['.project-panel--context', '.project-previews-drawer', '.task-progress-panel'];
   const drawerStates = { before: [result.server.height, result.previews.height, result.tasks.height] };
   for (let index = 0; index < drawerSelectors.length; index += 1) {
     const selector = drawerSelectors[index];
     await evaluate(`document.querySelector(${JSON.stringify(selector)} + ' .panel-collapse-button').click()`);
     await new Promise((resolve) => setTimeout(resolve, 150));
     const collapsed = await evaluate(`${JSON.stringify(drawerSelectors)}.map((item) => document.querySelector(item).getBoundingClientRect().height)`);
     assert.ok(collapsed[index] < drawerStates.before[index], `A gaveta ${selector} deve minimizar.`);
     const expandedStates = await evaluate(`${JSON.stringify(drawerSelectors)}.map((item) => document.querySelector(item + ' .panel-collapse-button').getAttribute('aria-expanded'))`);
     assert.ok(expandedStates.every((state, itemIndex) => state === (itemIndex === index ? 'false' : 'true')), `Minimizar ${selector} deve manter as outras gavetas expandidas.`);
     await evaluate(`document.querySelector(${JSON.stringify(selector)} + ' .panel-collapse-button').click()`);
     await new Promise((resolve) => setTimeout(resolve, 150));
     const restoredStates = await evaluate(`${JSON.stringify(drawerSelectors)}.map((item) => document.querySelector(item + ' .panel-collapse-button').getAttribute('aria-expanded'))`);
     assert.ok(restoredStates.every((state) => state === 'true'), `Expandir ${selector} deve manter as três gavetas expandidas.`);
   }
   console.log(`Layout Tauri desktop validado: ${JSON.stringify(result)}`);

   await evaluate(`(() => { document.querySelector('.project-previews-gallery__body').scrollTop = 0; })()`);
   for (let attempt = 0; attempt < 60; attempt += 1) {
     const settledVisibleCards = await evaluate(`document.querySelectorAll('.project-previews-gallery__card .project-previews-gallery__thumbnail img, .project-previews-gallery__card .project-previews-gallery__image-error').length`);
     if (settledVisibleCards >= 2) break;
     await new Promise((resolve) => setTimeout(resolve, 500));
   }
   await capture('desktop');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  await capture('mobile');
  await send('Emulation.clearDeviceMetricsOverride');
}

try {
  await main();
} finally {
  let idleConfirmed = false;
  try {
    if (socket?.readyState === WebSocket.OPEN) {
      const snapshot = await readTaskSnapshotWithinTimeout(() => invoke('opencode_task_operation_snapshot'));
      idleConfirmed = childExecution?.markTasksIdle(snapshot) ?? false;
      if (idleConfirmed) await evaluate(`window.__TAURI_INTERNALS__.invoke('plugin:window|close', { label: 'main' }).catch(() => false)`);
      else console.warn('Janela QA preservada porque existem tarefas OpenCode ativas ou não verificáveis.');
    }
  } catch { /* Falha de consulta bloqueia encerramento forçado e preserva a árvore. */ }
  try { socket?.close(); } catch { /* Conexão já finalizada. */ }
  if (child && idleConfirmed && child.exitCode === null && child.signalCode === null) {
    await Promise.race([new Promise((resolve) => child.once('exit', resolve)), new Promise((resolve) => setTimeout(resolve, 3_000))]);
    if (child.exitCode === null && child.signalCode === null) childExecution?.terminateRootAfterIdleConfirmation();
  }
  const rootExited = childExecution?.markRootExited(child) ?? false;
  if (rootExited) {
    const cleanup = childExecution.cleanupFinalizedProcesses();
    if (cleanup.cleaned) {
      if (createdFixtureFiles.length === 30) rmSync(fixtureDirectory, { recursive: true, force: true });
      if (existsSync(configPath)) rmSync(configPath, { force: true });
    } else console.warn(`Fixture/profile QA preservado: ${JSON.stringify(cleanup)}.`);
  } else console.warn('Fixture, configuração e perfil WebView2 QA preservados: ciclo de processo não finalizado com segurança.');
}
