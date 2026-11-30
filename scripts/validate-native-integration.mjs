import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { QaProcessExecution, readTaskSnapshotWithinTimeout } from './qa-process-lifecycle.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
const cdpPort = 9341;
const configPath = 'src-tauri/tauri.integration-smoke.conf.json';
const cdp = `http://127.0.0.1:${cdpPort}`;
const portAvailable = () => new Promise((resolve, reject) => {
  const server = createServer();
  server.once('error', () => reject(new Error(`Tauri QA port ${cdpPort} is busy; refusing to attach to another process.`)));
  server.listen(cdpPort, '127.0.0.1', () => server.close((error) => error ? reject(error) : resolve()));
});

await portAvailable();
const child = spawn(process.execPath, [cli, 'dev', '--config', configPath], {
  cwd: root,
  env: {
    ...process.env,
    CARGO_TARGET_DIR: path.join(root, 'src-tauri', 'target', 'qa-isolated'),
    NORMANDY_OPENCODE_V2_EXECUTABLE: path.join(root, '.opencode-v2.2.5', 'opencode.exe'),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-address=127.0.0.1 --remote-debugging-port=${cdpPort}`,
  },
  stdio: 'inherit',
  windowsHide: true,
});
const execution = new QaProcessExecution(child.pid, `native-integration-${child.pid}`);
let browser;
let closedByWindow = false;
let tasksIdle = false;
try {
  let ready = false;
  for (let attempt = 0; attempt < 1_200; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Tauri exited early with code ${child.exitCode}.`);
    try {
      const response = await fetch(`${cdp}/json/version`);
      if (response.ok) { ready = true; break; }
    } catch { /* Native WebView is still starting. */ }
    await delay(250);
  }
  if (!ready) throw new Error('Native WebView2 debug endpoint did not become ready.');
  browser = await chromium.connectOverCDP(cdp);
  const context = browser.contexts()[0];
  const page = context?.pages()[0];
  if (!page) throw new Error('Native Normandy WebView has no page.');
  await page.getByRole('heading', { name: 'Conversa' }).waitFor({ timeout: 30_000 });
  const ipc = await page.evaluate(async () => {
    const bridge = window.__TAURI_INTERNALS__;
    if (!bridge) throw new Error('Tauri IPC is unavailable in the native window.');
    const qa = await bridge.invoke('normandy_qa_bridge_status');
    const projects = await bridge.invoke('project_registry_get');
    return { qa, projects };
  });
  if (typeof ipc.qa?.configured !== 'boolean' || typeof ipc.qa?.connected !== 'boolean' || !Array.isArray(ipc.projects?.projects)) {
    throw new Error('Native Normandy QA/project IPC returned an invalid response.');
  }
  await page.locator('button.topbar__settings').click();
  await page.getByRole('heading', { name: 'Configurações' }).waitFor({ timeout: 10_000 });
  const personalProfileHidesProjectBridge = await page.getByRole('heading', { name: 'Normandy QA' }).count() === 0;
  if (!personalProfileHidesProjectBridge) throw new Error('The OpenRP bridge must stay hidden in the personal profile.');
  const registered = await page.evaluate((directory) => window.__TAURI_INTERNALS__.invoke('project_registry_register', { directory }), root);
  if (!registered?.selectedProjectId || !registered?.selectedWorktreeId) throw new Error('The isolated QA project did not receive a selected ProjectId/WorktreeId.');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.desktop-shell--project-mode').waitFor({ timeout: 30_000 });
  const qaProjectModel = page.locator('.model-picker__trigger');
  await qaProjectModel.waitFor({ timeout: 15_000 });
  await page.waitForFunction(() => /gpt-6-luna/i.test(document.querySelector('.model-picker__trigger')?.textContent ?? ''), null, { timeout: 30_000 });
  const newProjectDefault = await qaProjectModel.innerText();
  await page.locator('button.topbar__settings').click();
  await page.getByRole('heading', { name: 'Normandy QA' }).waitFor({ timeout: 15_000 });
  console.log(JSON.stringify({ nativeTauri: true, ipc: 'passed', qaConfigured: ipc.qa.configured, projectRegisteredInIsolatedProfile: true, personalProfileHidesProjectBridge, projectProfileShowsBridge: true, newProjectDefault, expectedModel: 'gpt-6-luna', inference: 'not run' }));
} finally {
  try {
    const page = browser?.contexts()[0]?.pages()[0];
    const snapshot = await readTaskSnapshotWithinTimeout(() => page?.evaluate(() => window.__TAURI_INTERNALS__.invoke('opencode_task_operation_snapshot')));
    tasksIdle = execution.markTasksIdle(snapshot);
  } catch { /* Falha em consultar tarefas bloqueia o encerramento forçado. */ }
  if (tasksIdle && browser?.contexts()[0]?.pages()[0]) {
    await browser.contexts()[0].pages()[0].keyboard.press('Alt+F4').catch(() => undefined);
    closedByWindow = true;
  } else if (!tasksIdle) console.warn('Tauri QA preservado porque não foi possível confirmar que não há tarefas ativas.');
  if (browser) await browser.close().catch(() => undefined);
  if (tasksIdle && child.exitCode === null) await Promise.race([new Promise((resolve) => child.once('exit', resolve)), delay(15_000)]);
  if (tasksIdle && child.exitCode === null && child.signalCode === null) execution.terminateRootAfterIdleConfirmation();
  if (execution.markRootExited(child)) {
    const cleanup = execution.cleanupFinalizedProcesses();
    if (!cleanup.cleaned) console.warn(`Árvore QA preservada: ${JSON.stringify(cleanup)}.`);
  } else if (tasksIdle) console.warn('Árvore Tauri QA preservada: processo raiz ainda não concluiu o ciclo.');
  if (!closedByWindow && tasksIdle && child.exitCode !== null) {
    console.error('Native QA process exited after a failed smoke run; its exact owned descendants were reconciled by run identity.');
  }
}
