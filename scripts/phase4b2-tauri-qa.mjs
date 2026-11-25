import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempParent = path.join(os.tmpdir(), 'opencode');
const fixtureParent = await mkdtemp(path.join(tempParent, 'normandy-phase4b2-'));
const fixtureId = path.basename(fixtureParent).replace(/[^A-Za-z0-9-]/g, '-');
const repoSeed = path.join(fixtureParent, `seed-${fixtureId}`);
const repoA = path.join(fixtureParent, `repo-a-${fixtureId}`);
const repoB = path.join(fixtureParent, `repo-b-${fixtureId}`);
const bareRepo = path.join(fixtureParent, `repo-${fixtureId}.git`);
const config = path.join(root, 'src-tauri', `tauri.phase4b2-qa-${fixtureId}.conf.json`);
const appIdentifier = `com.normandy.desktop.phase4b2qa-${fixtureId.toLowerCase()}`;
const qaDataRoots = [
  process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, appIdentifier),
  process.env.APPDATA && path.join(process.env.APPDATA, appIdentifier),
].filter((directory) => typeof directory === 'string');
const mockPort = 21426;
const vitePort = 1452;
const cdpPort = 9343;
const mockUrl = `http://127.0.0.1:${mockPort}`;
const devUrl = `http://127.0.0.1:${vitePort}/`;
let mockProcess;
let tauriProcess;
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

async function releaseMock(tree) {
  const response = await fetch(`${mockUrl}/__control/phase4b2/release`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tree }),
  });
  if (!response.ok) throw new Error(`Não foi possível liberar a resposta da worktree ${tree}: HTTP ${response.status}.`);
}

async function stopTauri() {
  if (!tauriProcess || tauriProcess.exitCode !== null) return;
  if (cdpSocket?.readyState === WebSocket.OPEN) {
    const closedNatively = await evaluate(`window.__TAURI_INTERNALS__.invoke('plugin:window|close', { label: 'main' })
      .then(() => true).catch(() => false)`).catch(() => false);
    if (!closedNatively) await cdpCommand('Page.close').catch(() => undefined);
    await new Promise((resolve) => {
      if (tauriProcess.exitCode !== null) return resolve();
      tauriProcess.once('exit', resolve);
      setTimeout(resolve, 4_000).unref();
    });
    if (tauriProcess.exitCode !== null) {
      tauriProcess = undefined;
      return;
    }
  }
  if (process.platform === 'win32') {
    spawnSync('taskkill.exe', ['/PID', String(tauriProcess.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  } else {
    tauriProcess.kill('SIGTERM');
  }
  await new Promise((resolve) => {
    if (tauriProcess.exitCode !== null) return resolve();
    tauriProcess.once('exit', resolve);
    setTimeout(resolve, 5_000).unref();
  });
  tauriProcess = undefined;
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
  assert.ok(changed, `Select ou opção indisponível: ${selector}=${value}`);
}

async function selectWorkspaceCard(slotNumber, projectId, worktreeId, sessionId = null) {
  const slotSelector = `.workspace-slot:nth-of-type(${slotNumber})`;
  await waitFor(`catálogo do projeto ${projectId} carregado`, () => evaluate(`(() => [...document.querySelectorAll('.workspace-grid__toolbar select option')]
    .some((option) => option.value === ${JSON.stringify(projectId)}))()`), Boolean, 20_000);
  const slotState = await evaluate(`(() => {
    const slot = document.querySelector(${JSON.stringify(slotSelector)});
    return slot ? { empty: slot.classList.contains('workspace-slot--empty'), text: slot.innerText } : null;
  })()`);
  assert.ok(slotState, `Slot ${slotNumber} não existe.`);
  if (slotState.empty) {
    await setSelectValue(`select[aria-label="Projeto para slot ${slotNumber}"]`, projectId);
    await setSelectValue(`select[aria-label="Worktree para slot ${slotNumber}"]`, worktreeId);
    await click(`.workspace-slot:nth-of-type(${slotNumber}) button`);
  } else {
    const currentProject = await evaluate(`document.querySelector(${JSON.stringify(`${slotSelector} select[aria-label="Projeto do card ${slotNumber}"]`)})?.value ?? null`);
    if (currentProject !== projectId) await setSelectValue(`${slotSelector} select[aria-label="Projeto do card ${slotNumber}"]`, projectId);
    const currentWorktree = await evaluate(`document.querySelector(${JSON.stringify(`${slotSelector} select[aria-label="Worktree do card ${slotNumber}"]`)})?.value ?? null`);
    if (currentWorktree !== worktreeId) await setSelectValue(`${slotSelector} select[aria-label="Worktree do card ${slotNumber}"]`, worktreeId);
  }
  await click(`${slotSelector} button[aria-label="Servidor da worktree ${slotNumber}"]`);
  await waitFor(`slot ${slotNumber} vinculado à worktree ${worktreeId}`, async () => {
    const slot = await evaluate(`(() => {
      const card = document.querySelector(${JSON.stringify(slotSelector)});
      return card ? { empty: card.classList.contains('workspace-slot--empty'), worktree: card.querySelector('select[aria-label^="Worktree do card"]')?.value ?? null } : null;
    })()`);
    const snapshot = await invoke('project_registry_get');
    return { slot, snapshot };
  }, ({ slot, snapshot }) => !slot?.empty && slot?.worktree === worktreeId
    && snapshot.selectedProjectId === projectId && snapshot.selectedWorktreeId === worktreeId, 20_000);

  if (sessionId) {
    await waitFor(`sessão ${sessionId} no catálogo do slot ${slotNumber}`, () => evaluate(`(() => {
      const select = document.querySelector(${JSON.stringify(`${slotSelector} select[aria-label="Sessão do card ${slotNumber}"]`)});
      return select ? [...select.options].some((option) => option.value === ${JSON.stringify(sessionId)}) : false;
    })()`), Boolean, 20_000);
    const currentSession = await evaluate(`document.querySelector(${JSON.stringify(`${slotSelector} select[aria-label="Sessão do card ${slotNumber}"]`)})?.value ?? null`);
    if (currentSession !== sessionId) await setSelectValue(`${slotSelector} select[aria-label="Sessão do card ${slotNumber}"]`, sessionId);
    await waitFor(`histórico carregado no card ${slotNumber}`, () => evaluate(`document.querySelector(${JSON.stringify(`${slotSelector} .composer__logs-button`)})?.dataset.lastRefresh ?? ''`), (value) => value !== '', 30_000);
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
      if (name === 'ChatPanel') {
        const props = fiber.memoizedProps ?? {};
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

async function selectMockModelForCurrentSession(slotNumber) {
  const selectedByChatPanel = await evaluate(`(() => {
    const card = document.querySelectorAll('.workspace-slot')[${slotNumber - 1}];
    const composer = card?.querySelector('textarea[aria-label="Mensagem"]');
    const fiberKey = composer && Object.keys(composer).find((key) => key.startsWith('__reactFiber$'));
    let fiber = fiberKey ? composer[fiberKey] : null;
    while (fiber) {
      const name = typeof fiber.type === 'function' ? fiber.type.name : fiber.type?.displayName;
      if (name === 'ChatPanel' && typeof fiber.memoizedProps?.onSelectModel === 'function') {
        fiber.memoizedProps.onSelectModel({ providerID: 'normandy-mock', modelID: 'phase4b2-mock' });
        return true;
      }
      fiber = fiber.return;
    }
    return false;
  })()`);
  assert.ok(selectedByChatPanel, `Não foi possível configurar o modelo mock no card ${slotNumber}.`);
  const selected = await waitFor(`modelo mock persistido no card ${slotNumber}`, () => chatPanelState(slotNumber), (state) => state?.selectedModel?.providerID === 'normandy-mock' && state.selectedModel.modelID === 'phase4b2-mock', 5_000);
  assert.equal(selected.activeSessionId, (await chatPanelState(slotNumber)).activeSessionId);
}

async function submitTreeTaskFromCard(slotNumber, tree, worktreeId, sessionId) {
  const cardSelector = `.workspace-slot:nth-of-type(${slotNumber})`;
  const prompt = `PHASE4B2_TREE_${tree}: Use todowrite para criar exatamente uma tarefa in_progress chamada phase4b2-${tree}-private-progress. Não use outras ferramentas nem altere arquivos. Depois retorne exatamente PHASE4B2_TREE_${tree}_DONE.`;
  await selectMockModelForCurrentSession(slotNumber);
  const modelState = await chatPanelState(slotNumber);
  assert.equal(modelState?.selectedModel?.providerID, 'normandy-mock', `O card ${slotNumber} não manteve o modelo mock selecionado: ${JSON.stringify(modelState)}`);
  const submitted = await evaluate(`(() => {
    const card = document.querySelector(${JSON.stringify(cardSelector)});
    const composer = card?.querySelector('textarea[aria-label="Mensagem"]');
    const fiberKey = composer && Object.keys(composer).find((key) => key.startsWith('__reactFiber$'));
    let fiber = fiberKey ? composer[fiberKey] : null;
    while (fiber) {
      const name = typeof fiber.type === 'function' ? fiber.type.name : fiber.type?.displayName;
      const onSend = fiber.memoizedProps?.onSend;
      if (name === 'ChatPanel' && typeof onSend === 'function') {
        window.__normandyQaSendPromise = Promise.resolve(onSend(${JSON.stringify(prompt)}, [], () => undefined, 'general'));
        return true;
      }
      fiber = fiber.return;
    }
    return false;
  })()`);
  assert.ok(submitted, `O callback de envio do ChatPanel não foi encontrado no card ${slotNumber}.`);
  const result = await waitFor(`operação iniciada pelo botão Enviar na worktree ${tree}`, async () => {
    const [snapshot, mock] = await Promise.all([invoke('opencode_task_operation_snapshot'), mockStatus()]);
    const operation = snapshot.operations.find((item) => item.worktreeId === worktreeId && item.sessionId === sessionId) ?? null;
    const ui = await evaluate(`(() => {
      const card = document.querySelector(${JSON.stringify(cardSelector)});
      return { composerText: card?.querySelector('textarea[aria-label="Mensagem"]')?.value,
        cancelVisible: Boolean(card?.querySelector('button[aria-label="Cancelar execução"]')),
        alerts: [...(card?.querySelectorAll('[role="alert"]') ?? [])].map((item) => item.innerText),
        error: card?.querySelector('.inline-error')?.innerText ?? null };
    })()`);
    return { operation, ui, chat: await chatPanelState(slotNumber), mock };
  }, ({ operation }) => Boolean(operation), 15_000);
  assert.ok(['preparing', 'running', 'unconfirmed', 'cancelling'].includes(result.operation.status), `A tarefa ${tree} não permaneceu ativa após o envio: ${JSON.stringify(result)}`);
  return result;
}

async function activeOperationFor(worktreeId) {
  const snapshot = await invoke('opencode_task_operation_snapshot');
  return snapshot.activeOperations.find((operation) => operation.worktreeId === worktreeId) ?? null;
}

async function assertProgressIsolation(slotNumber, selectedTree, otherTree, expectedMarker, forbiddenMarker) {
  await click(`.workspace-slot:nth-of-type(${slotNumber}) .composer__logs-button[aria-label="Abrir Logs / Terminal"]`);
  await waitFor(`modal de Logs/Terminal do card ${slotNumber} aberto`, () => evaluate(`Boolean(document.querySelector('.workspace-auxiliary-modal[aria-label^="Logs / Terminal"]'))`), Boolean, 5_000);
  const text = await evaluate(`document.querySelector('.workspace-auxiliary-modal .workspace-slot__log-body')?.innerText ?? ''`);
  await click('button[aria-label^="Fechar Logs / Terminal"]');
  await waitFor(`modal de Logs/Terminal do card ${slotNumber} fechado`, () => evaluate(`!document.querySelector('.workspace-auxiliary-modal[aria-label^="Logs / Terminal"]')`), Boolean, 5_000);
  assert.ok(text, `Log do card ${slotNumber} não está visível para a worktree ${selectedTree}.`);
  assert.ok(text.includes(expectedMarker), `A aba ${selectedTree} não exibe progresso próprio: ${text}`);
  assert.ok(!text.includes(forbiddenMarker), `O progresso da worktree ${otherTree} vazou na aba ${selectedTree}: ${text}`);
  return text;
}

async function main() {
  await Promise.all([waitPortFree(vitePort), waitPortFree(cdpPort), waitPortFree(mockPort)]);
  assert.ok(!existsSync(config), 'O caminho do arquivo de configuração temporário da QA já existe.');
  assert.ok(qaDataRoots.every((directory) => !existsSync(directory)), 'A identidade isolada aleatória da QA já possui dados; não será reutilizada.');
  qaRootsOwned = true;

  runGit(['init', '--bare', bareRepo], fixtureParent);
  runGit(['clone', bareRepo, repoSeed], fixtureParent);
  await writeFile(path.join(repoSeed, 'qa-fixture.txt'), `Fixture ${fixtureId}\n`);
  runGit(['-C', repoSeed, 'add', 'qa-fixture.txt'], fixtureParent);
  runGit(['-C', repoSeed, '-c', 'user.name=Normandy QA', '-c', 'user.email=qa@localhost', 'commit', '-m', 'Tauri QA fixture'], fixtureParent);
  runGit(['-C', repoSeed, 'push', 'origin', 'HEAD:main'], fixtureParent);
  const treeAResult = spawnSync('git', ['-c', 'core.hooksPath=NUL', '-C', bareRepo, 'worktree', 'add', '-b', 'phase4b2-tree-a', repoA, 'main'], {
    cwd: fixtureParent, encoding: 'utf8', windowsHide: true,
  });
  if (treeAResult.status !== 0) throw new Error(`git worktree add A falhou: ${(treeAResult.stderr || treeAResult.stdout).trim()}`);
  const worktreeResult = spawnSync('git', ['-c', 'core.hooksPath=NUL', '-C', bareRepo, 'worktree', 'add', '-b', 'phase4b2-tree-b', repoB, 'main'], {
    cwd: fixtureParent, encoding: 'utf8', windowsHide: true,
  });
  if (worktreeResult.status !== 0) throw new Error(`git worktree add B falhou: ${(worktreeResult.stderr || worktreeResult.stdout).trim()}`);
  fixtureWorktreeAdded = true;
  const commonA = runGit(['-C', repoA, 'rev-parse', '--git-common-dir'], fixtureParent);
  const commonB = runGit(['-C', repoB, 'rev-parse', '--git-common-dir'], fixtureParent);
  assert.equal(path.resolve(repoA, commonA).toLowerCase(), path.resolve(repoB, commonB).toLowerCase(), 'Fixture não produziu duas worktrees com o mesmo git-common-dir.');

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
          },
        },
      },
    },
    model: 'normandy-mock/phase4b2-mock',
  });
  tauriProcess = spawn(process.execPath, [
    'scripts/tauri-qa.mjs', path.relative(root, config), String(vitePort), String(cdpPort),
  ], {
    cwd: root,
    env: {
      ...process.env,
      CARGO_TARGET_DIR: path.join(root, 'src-tauri', 'target', 'qa-isolated'),
      NORMANDY_OPENCODE_V2_EXECUTABLE: path.join(root, 'src-tauri', 'target', 'qa-isolated', 'debug', '.opencode-v2.2.5', 'opencode.exe'),
      NORMANDY_OPENCODE_V2_ISOLATED_TEST: '1',
      NORMANDY_PHASE3_MOCK_PORT: String(mockPort),
      OPENCODE_CONFIG_CONTENT: configContent,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-address=127.0.0.1 --remote-debugging-port=${cdpPort}`,
    },
    stdio: 'inherit',
    windowsHide: true,
  });

  const targets = await waitFor('endpoint CDP da janela Tauri', async () => {
    const response = await fetch(`http://127.0.0.1:${cdpPort}/json`).catch(() => null);
    return response?.ok ? response.json() : [];
  }, (targets) => targets.some((target) => target.type === 'page' && target.url.startsWith(devUrl)), 120_000);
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
  await waitFor('composer Tauri disponível', () => evaluate('Boolean(document.querySelector(\'textarea[aria-label="Mensagem"]\'))'), Boolean);

  let snapshot = await invoke('project_registry_register', { directory: repoA });
  const projectId = snapshot.selectedProjectId;
  let project = snapshot.projects.find((item) => item.id === projectId);
  assert.ok(project, 'O registro da worktree A não retornou o projeto.');
  const treeA = project.worktrees.find((item) => path.resolve(item.directory).toLowerCase() === path.resolve(repoA).toLowerCase());
  assert.ok(treeA, 'A worktree A não foi registrada.');

  snapshot = await invoke('project_registry_register', { directory: repoB });
  project = snapshot.projects.find((item) => item.id === projectId);
  assert.ok(project, 'Registrar B criou outro ProjectId em vez de associá-la ao mesmo projeto.');
  const treeB = project.worktrees.find((item) => path.resolve(item.directory).toLowerCase() === path.resolve(repoB).toLowerCase());
  assert.ok(treeB && treeB.id !== treeA.id, 'As worktrees A/B não receberam WorktreeIds distintos.');
  assert.equal(project.worktrees.length, 2, 'O mesmo ProjectId não contém exatamente as duas worktrees QA.');

  await Promise.all([repoA, repoB].map((directory) => invoke('opencode_auto_set_api_key', {
    providerId: 'normandy-mock',
    apiKey: 'normandy-phase4b2-local-fake-key',
    directory,
  })));
  const [sessionA, sessionB] = await Promise.all([
    invoke('opencode_auto_create_session', { directory: repoA }),
    invoke('opencode_auto_create_session', { directory: repoB }),
  ]);
  assert.ok(sessionA.id && sessionB.id && sessionA.id !== sessionB.id, 'OpenCode não criou sessões independentes por worktree.');
  await Promise.all([
    invoke('project_registry_set_session', { projectId, worktreeId: treeA.id, sessionId: sessionA.id }),
    invoke('project_registry_set_session', { projectId, worktreeId: treeB.id, sessionId: sessionB.id }),
  ]);
  await cdpCommand('Page.navigate', { url: `${devUrl}?native-test-project=${encodeURIComponent(repoA)}` });
  await waitFor('workspace de teste com diretório A e composer', () => evaluate(`location.search.includes('native-test-project=') && Boolean(document.querySelector('textarea[aria-label="Mensagem"]'))`), Boolean, 30_000);
  await new Promise((resolve) => setTimeout(resolve, 1_500));

  await selectWorkspaceCard(1, projectId, treeA.id, sessionA.id);
  const submittedOperationA = await submitTreeTaskFromCard(1, 'A', treeA.id, sessionA.id);
  const initialA = await waitFor('progresso e resposta pendente A', async () => {
    const [mock, operation] = await Promise.all([mockStatus(), activeOperationFor(treeA.id)]);
    return { mock, operation };
  }, ({ mock, operation }) => mock.phase4b2.progressByTree.A && mock.phase4b2.pendingTrees.includes('A') && operation, 60_000);
  assert.equal(initialA.operation.operationId, submittedOperationA.operation.operationId);
  assert.equal(initialA.operation.sessionId, sessionA.id, 'Operação A associou sessão incorreta.');

  await selectWorkspaceCard(2, projectId, treeB.id, sessionB.id);
  const submittedOperationB = await submitTreeTaskFromCard(2, 'B', treeB.id, sessionB.id);
  const concurrent = await waitFor('duas respostas de worktrees distintas pendentes', async () => {
    const [mock, coordinator] = await Promise.all([
      mockStatus(), invoke('opencode_task_operation_snapshot'),
    ]);
    return { mock, coordinator };
  }, ({ mock, coordinator }) => mock.phase4b2.progressByTree.B
    && mock.phase4b2.pendingTrees.includes('A') && mock.phase4b2.pendingTrees.includes('B')
    && coordinator.activeOperations.some((operation) => operation.worktreeId === treeA.id)
    && coordinator.activeOperations.some((operation) => operation.worktreeId === treeB.id), 60_000);
  assert.ok(concurrent.mock.peakActiveRequests >= 2, 'Mock não observou duas requisições simultâneas.');
  assert.equal(concurrent.coordinator.maxConcurrentOperations, 6);
  const operationA = concurrent.coordinator.activeOperations.find((operation) => operation.worktreeId === treeA.id);
  const operationB = concurrent.coordinator.activeOperations.find((operation) => operation.worktreeId === treeB.id);
  assert.equal(operationA.operationId, submittedOperationA.operation.operationId);
  assert.equal(operationB.operationId, submittedOperationB.operation.operationId);
   assert.equal(operationA.sessionId, sessionA.id);
  assert.equal(operationB.sessionId, sessionB.id, 'Operação B associou sessão incorreta.');

  const duplicateAttempt = await evaluate(`(async() => {
    try {
      await window.__TAURI_INTERNALS__.invoke('opencode_task_operation_begin', ${JSON.stringify({
      input: {
        operationId: `phase4b2-duplicate-${Date.now()}`,
        instanceId: operationA.instanceId,
        kind: 'chat',
        requestId: null,
        projectId,
        worktreeId: treeA.id,
        sessionId: null,
        instance: 'project',
        directory: repoA,
        providerId: 'normandy-mock',
        modelId: 'phase4b2-mock',
        variant: null,
        agentId: 'build',
      },
    })});
      return { rejected: false, error: null };
    } catch (error) {
      return { rejected: true, error: String(error) };
    }
  })()`);
  const sameWorktreeRejected = duplicateAttempt.rejected;
  const sameWorktreeError = duplicateAttempt.error ?? '';
  assert.ok(sameWorktreeRejected && /mesma worktree/i.test(sameWorktreeError), `Operação duplicada na worktree A não foi rejeitada como esperado: ${sameWorktreeError}`);
  console.log(`OK mesmo ProjectId=${projectId}, WorktreeIds distintos=${treeA.id}/${treeB.id}, sessões=${sessionA.id}/${sessionB.id}`);
  console.log(`OK concorrência real no mock: active=${concurrent.mock.activeRequests}, peak=${concurrent.mock.peakActiveRequests}; coordenador active=${concurrent.coordinator.activeOperations.length}`);
  console.log(`OK gate mesma worktree: ${sameWorktreeError}`);

  await selectWorkspaceCard(1, projectId, treeA.id, sessionA.id);
  const progressA = await assertProgressIsolation(1, 'A', 'B', 'phase4b2-A-private-progress', 'phase4b2-B-private-progress');
  await selectWorkspaceCard(2, projectId, treeB.id, sessionB.id);
  const progressB = await assertProgressIsolation(2, 'B', 'A', 'phase4b2-B-private-progress', 'phase4b2-A-private-progress');
  console.log(`OK alternância e progresso independente: A=${progressA.includes('phase4b2-A-private-progress')}, B=${progressB.includes('phase4b2-B-private-progress')}`);

  await selectWorkspaceCard(2, projectId, treeB.id, sessionB.id);
  await waitFor('botão Cancelar habilitado em B', () => evaluate('Boolean(document.querySelectorAll(".workspace-slot")[1]?.querySelector("button[aria-label=\\\"Cancelar execução\\\"]") && !document.querySelectorAll(".workspace-slot")[1].querySelector("button[aria-label=\\\"Cancelar execução\\\"]").disabled)'), Boolean, 10_000);
  await click('.workspace-slot:nth-of-type(2) button[aria-label="Cancelar execução"]');
  const cancelledB = await waitFor('cancelamento da sessão B e encerramento da resposta mock', async () => {
    const [mock, coordinator] = await Promise.all([mockStatus(), invoke('opencode_task_operation_snapshot')]);
    return { mock, coordinator };
  }, ({ mock, coordinator }) => mock.phase4b2.cancellationsByTree.B === 1
    && coordinator.operations.some((operation) => operation.operationId === operationB.operationId && operation.status === 'cancelled'), 30_000);
  assert.equal(cancelledB.mock.phase4b2.completionsByTree.B ?? 0, 0, 'A resposta cancelada B foi considerada concluída pelo mock.');

  await releaseMock('A');
  const completedA = await waitFor('conclusão da operação A', async () => {
    const [mock, coordinator] = await Promise.all([mockStatus(), invoke('opencode_task_operation_snapshot')]);
    return { mock, coordinator };
  }, ({ mock, coordinator }) => mock.phase4b2.completionsByTree.A === 1
    && coordinator.operations.some((operation) => operation.operationId === operationA.operationId && operation.status === 'completed'), 30_000);
  assert.equal(completedA.mock.phase4b2.cancellationsByTree.A ?? 0, 0);
  assert.equal(completedA.mock.phase4b2.completionsByTree.B ?? 0, 0);
  const [historyA, historyB] = await Promise.all([
    invoke('opencode_auto_messages', { directory: repoA, sessionId: sessionA.id }),
    invoke('opencode_auto_messages', { directory: repoB, sessionId: sessionB.id }),
  ]);
  const assistantText = (history) => history.filter((message) => message.role === 'assistant' || message.info?.role === 'assistant')
    .flatMap((message) => message.parts ?? [])
    .filter((part) => part.type === 'text').map((part) => part.text ?? '').join('\n');
  assert.ok(assistantText(historyA).includes('PHASE4B2_TREE_A_DONE'), 'Histórico OpenCode de A não contém sua resposta final.');
  assert.ok(!assistantText(historyB).includes('PHASE4B2_TREE_B_DONE'), 'Histórico OpenCode de B contém resultado terminal apesar do cancelamento.');
  console.log(`OK cancelamento B: status=${cancelledB.coordinator.operations.find((operation) => operation.operationId === operationB.operationId).status}, mock cancellations=${cancelledB.mock.phase4b2.cancellationsByTree.B}`);
  console.log(`OK conclusão A: status=${completedA.coordinator.operations.find((operation) => operation.operationId === operationA.operationId).status}, mock completions=${completedA.mock.phase4b2.completionsByTree.A}`);

  await selectWorkspaceCard(1, projectId, treeA.id, sessionA.id);
  await waitFor('mensagem final de A na conversa', () => evaluate('document.querySelectorAll(".workspace-slot")[0]?.innerText.includes("PHASE4B2_TREE_A_DONE")'), Boolean, 10_000);
  const finalRegistry = await invoke('project_registry_get');
  assert.equal(finalRegistry.selectedProjectId, projectId);
  assert.equal(finalRegistry.openProjectTabs.filter((tab) => tab.projectId === projectId).length, 2);
  const finalSnapshot = await invoke('opencode_task_operation_snapshot');
  assert.equal(finalSnapshot.activeOperations.length, 0, 'O coordenador reteve operações ativas após conclusão/cancelamento.');

  process.stdout.write(`${JSON.stringify({
    projectId,
    worktrees: [{ id: treeA.id, directory: repoA, sessionId: sessionA.id }, { id: treeB.id, directory: repoB, sessionId: sessionB.id }],
    operationIds: { A: operationA.operationId, B: operationB.operationId },
    sameWorktreeRejected: true,
    peakMockRequests: completedA.mock.peakActiveRequests,
    finalMock: completedA.mock.phase4b2,
    finalOperationStatuses: finalSnapshot.operations.map(({ operationId, worktreeId, sessionId, status }) => ({ operationId, worktreeId, sessionId, status })),
    activeOperationsAtEnd: finalSnapshot.activeOperations.length,
    profileIdentifier: appIdentifier,
  }, null, 2)}\n`);
}

try {
  await main();
} finally {
  await stopTauri();
  if (cdpSocket?.readyState === WebSocket.OPEN) cdpSocket.close();
  if (mockProcess && mockProcess.exitCode === null) mockProcess.kill('SIGTERM');
  if (fixtureWorktreeAdded) {
    spawnSync('git', ['-C', bareRepo, 'worktree', 'remove', '--force', repoA], { windowsHide: true, stdio: 'ignore' });
    spawnSync('git', ['-C', bareRepo, 'worktree', 'remove', '--force', repoB], { windowsHide: true, stdio: 'ignore' });
  }
  await rm(config, { force: true });
  if (qaRootsOwned) await Promise.all(qaDataRoots.map((directory) => rm(directory, { recursive: true, force: true })));
  await rm(fixtureParent, { recursive: true, force: true });
}
