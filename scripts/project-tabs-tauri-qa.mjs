import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [portValue = '9343', ...directories] = process.argv.slice(2);
const port = Number(portValue);
if (!Number.isInteger(port) || port < 1 || port > 65_535 || directories.length !== 3
  || directories.some((directory) => !directory || !/^[A-Za-z]:[\\/]/.test(directory))) {
  throw new Error('Uso: node scripts/project-tabs-tauri-qa.mjs <porta-CDP> <pasta-A> <pasta-B> <pasta-C>');
}

const targets = await fetch(`http://127.0.0.1:${port}/json`).then((response) => response.json());
const target = targets.find((item) => item.type === 'page' && item.url.startsWith('http://127.0.0.1:'));
assert.ok(target?.webSocketDebuggerUrl, 'A janela Tauri QA não expõe uma página CDP.');

const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true });
  socket.addEventListener('error', reject, { once: true });
});

let nextId = 1;
const pending = new Map();
socket.addEventListener('message', (event) => {
  const message = JSON.parse(event.data);
  if (!message.id) return;
  const request = pending.get(message.id);
  if (!request) return;
  pending.delete(message.id);
  if (message.error) request.reject(new Error(message.error.message));
  else request.resolve(message.result);
});

function command(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const response = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (response.exceptionDetails) throw new Error(response.exceptionDetails.text);
  return response.result?.value;
}

async function invoke(commandName, args = {}) {
  const expression = `window.__TAURI_INTERNALS__.invoke(${JSON.stringify(commandName)}, ${JSON.stringify(args)})`;
  return evaluate(expression);
}

function saveScreenshot(prefix, base64) {
  const screenshotDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'screenshots', 'project-tabs');
  mkdirSync(screenshotDirectory, { recursive: true });
  let filename = `${prefix}-final.png`;
  let suffix = 2;
  while (existsSync(path.join(screenshotDirectory, filename))) filename = `${prefix}-final-${suffix++}.png`;
  const destination = path.join(screenshotDirectory, filename);
  writeFileSync(destination, Buffer.from(base64, 'base64'));
  console.log(`Screenshot Tauri real: ${destination}`);
}

try {
  const registered = [];
  for (const directory of directories) {
    const snapshot = await invoke('project_registry_register', { directory });
    const selectedId = snapshot.selectedProjectId;
    const project = snapshot.projects.find((item) => item.id === selectedId);
    assert.ok(project, `O registro não retornou o projeto selecionado em ${directory}.`);
    registered.push({ id: project.id, name: project.name, worktreeId: snapshot.selectedWorktreeId, directory });
  }
  assert.equal(new Set(registered.map((item) => `${item.id}:${item.worktreeId}`)).size, 3, 'As três pastas devem corresponder a worktrees distintas.');

  await invoke('project_registry_close', { projectId: registered[2].id, worktreeId: registered[2].worktreeId });
  const reopened = await invoke('project_registry_select', { projectId: registered[2].id, worktreeId: registered[2].worktreeId });
  const expectedOpenTabCount = reopened.openProjectTabs.length;
  assert.equal(reopened.selectedProjectId, registered[2].id, 'Selecionar um projeto fechado deve ativá-lo.');
  assert.equal(reopened.selectedWorktreeId, registered[2].worktreeId, 'A seleção deve preservar a worktree visada.');
  assert.ok(reopened.openProjectTabs.some((tab) => tab.projectId === registered[2].id && tab.worktreeId === registered[2].worktreeId), 'Selecionar um projeto fechado deve criar sua aba.');
  assert.ok(expectedOpenTabCount >= 3, 'O catálogo não restaurou as três worktrees de QA.');

  await command('Page.reload', { ignoreCache: true });
  await new Promise((resolve) => setTimeout(resolve, 4_000));

  for (const project of registered) {
    const label = `${project.name} · ${path.win32.basename(project.directory)}`;
    let clicked = false;
    for (let attempt = 0; attempt < 50 && !clicked; attempt++) {
      clicked = await evaluate(`(() => {
      const tab = [...document.querySelectorAll('[role="tab"]')].find((item) => item.textContent.includes(${JSON.stringify(label)}));
      if (!tab) return false;
      tab.click();
      return true;
      })()`);
      if (!clicked) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!clicked) {
      const actualTabs = await evaluate(`([...document.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent))`);
      console.error('Abas Tauri encontradas:', actualTabs);
      console.error('Snapshot Tauri:', await invoke('project_registry_get'));
    }
    assert.equal(clicked, true, `A aba ${label} não foi renderizada após hidratar o registro Tauri.`);

    let selected = false;
    for (let attempt = 0; attempt < 40; attempt++) {
      const snapshot = await invoke('project_registry_get');
      const selectedTab = await evaluate(`(() => {
        const tab = [...document.querySelectorAll('[role="tab"]')].find((item) => item.textContent.includes(${JSON.stringify(label)}));
        return tab?.getAttribute('aria-selected') === 'true';
      })()`);
      if (snapshot.selectedProjectId === project.id && snapshot.selectedWorktreeId === project.worktreeId
        && snapshot.openProjectTabs.some((tab) => tab.projectId === project.id && tab.worktreeId === project.worktreeId) && selectedTab) {
        assert.equal(snapshot.openProjectTabs.length, expectedOpenTabCount, 'A navegação não deve remover abas existentes.');
        selected = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(selected, true, `Worktree ${label}: aba e seleção nativa divergiram.`);
    const draft = `qa-draft-${path.win32.basename(project.directory)}`;
    await evaluate(`(() => {
      const input = document.querySelector('#chat-message-draft');
      if (!input) return false;
      input.focus();
      input.setSelectionRange(0, input.value.length);
      return true;
    })()`);
    await command('Input.insertText', { text: draft });
    await new Promise((resolve) => setTimeout(resolve, 200));
    const enteredDraft = await evaluate(`document.querySelector('#chat-message-draft')?.value`);
    assert.equal(enteredDraft, draft, `O rascunho de ${label} não foi aplicado na conversa Tauri.`);
    console.log(`OK ${label}: aba ativa e presente nas 3 abas nativas.`);
  }

  for (const project of registered) {
    const label = `${project.name} · ${path.win32.basename(project.directory)}`;
    await evaluate(`(() => {
      const tab = [...document.querySelectorAll('[role="tab"]')].find((item) => item.textContent.includes(${JSON.stringify(label)}));
      tab?.click();
      return Boolean(tab);
    })()`);
    const expectedDraft = `qa-draft-${path.win32.basename(project.directory)}`;
    let restoredDraft = false;
    for (let attempt = 0; attempt < 30; attempt++) {
      const actualDraft = await evaluate(`document.querySelector('#chat-message-draft')?.value`);
      if (actualDraft === expectedDraft) {
        restoredDraft = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(restoredDraft, true, `O rascunho/histórico de conversa de ${label} não foi restaurado ao voltar à aba.`);
    console.log(`OK ${label}: rascunho restaurado após alternar pelas outras worktrees.`);
  }

  await evaluate(`document.querySelector('[aria-label="Adicionar aba"]')?.click()`);
  const existingWorktreeSelected = await evaluate(`(() => {
    const dialog = document.querySelector('#project-worktree-picker');
    const button = [...(dialog?.querySelectorAll('button') ?? [])].find((item) => item.textContent.trim() === 'Abrir aba');
    button?.click();
    return Boolean(button);
  })()`);
  assert.equal(existingWorktreeSelected, true, 'O botão + não apresentou uma worktree disponível.');
  await new Promise((resolve) => setTimeout(resolve, 400));
  const selectedExistingWorktree = await invoke('project_registry_get');
  assert.ok(registered.some((item) => item.id === selectedExistingWorktree.selectedProjectId && item.worktreeId === selectedExistingWorktree.selectedWorktreeId), 'Selecionar uma worktree existente no + não ativou sua aba.');

  await evaluate(`document.querySelector('[aria-label="Adicionar aba"]')?.click()`);
  const createWorktreeClicked = await evaluate(`(() => {
    const dialog = document.querySelector('#project-worktree-picker');
    const button = [...(dialog?.querySelectorAll('button') ?? [])].find((item) => item.textContent.trim() === 'Criar worktree automaticamente');
    button?.click();
    return Boolean(button);
  })()`);
  assert.equal(createWorktreeClicked, true, 'O botão + não apresentou a criação automática de worktree.');
  let createdSnapshot;
  for (let attempt = 0; attempt < 100; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    createdSnapshot = await invoke('project_registry_get');
    if (createdSnapshot.openProjectTabs.length === 4) break;
  }
  assert.equal(createdSnapshot?.openProjectTabs.length, expectedOpenTabCount + 1, 'Criar worktree pelo + não registrou uma nova aba.');
  assert.ok(createdSnapshot.selectedWorktreeId, 'A nova worktree não ficou selecionada.');
  const createdProject = createdSnapshot.projects.find((item) => item.id === createdSnapshot.selectedProjectId);
  const createdTree = createdProject?.worktrees.find((item) => item.id === createdSnapshot.selectedWorktreeId);
  assert.ok(createdTree?.directory && createdTree.directory !== registered.find((item) => item.id === createdProject?.id)?.directory, 'A nova worktree não possui pasta independente.');
  console.log(`OK criação automática: ${createdTree.directory}`);
  await new Promise((resolve) => setTimeout(resolve, 1_000));

  const desktop = await command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  saveScreenshot('desktop', desktop.data);
  await command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  const mobile = await command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  saveScreenshot('mobile', mobile.data);
  await command('Emulation.clearDeviceMetricsOverride');
} finally {
  socket.close();
}
