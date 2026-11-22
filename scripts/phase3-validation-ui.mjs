import { chromium } from 'playwright';

const cdpEndpoint = process.env.NORMANDY_PHASE3_CDP_ENDPOINT ?? 'http://127.0.0.1:9224';
const devUrl = process.env.NORMANDY_PHASE3_DEV_URL ?? 'http://127.0.0.1:1422/';
const mockBaseUrl = process.env.NORMANDY_PHASE3_MOCK_URL ?? 'http://127.0.0.1:21425';
const browser = await chromium.connectOverCDP(cdpEndpoint);
const pages = browser.contexts().flatMap((context) => context.pages());
const page = pages.find((candidate) => candidate.url().startsWith(devUrl));
if (!page) throw new Error(`A janela DEV Tauri isolada não está disponível no endpoint de debugging. Targets: ${pages.map((candidate) => candidate.url()).join(', ') || '(vazio)'}`);

const action = process.argv[2];
if (action === 'register-project') {
  const directory = process.argv[3];
  if (!directory) throw new Error('Informe somente uma pasta Git temporária de teste.');
  const snapshot = await page.evaluate(async (path) => {
    const internals = window.__TAURI_INTERNALS__;
    if (!internals || typeof internals.invoke !== 'function') throw new Error('A ponte IPC Tauri não está disponível.');
    return internals.invoke('project_registry_register', { directory: path });
  }, directory);
  process.stdout.write(`${JSON.stringify(snapshot, null, 2)}\n`);
  process.exit(0);
}
if (action === 'select-project-native') {
  const directory = process.argv[3];
  if (!directory) throw new Error('Informe a pasta Git temporária do projeto.');
  const snapshot = await page.evaluate(async (path) => {
    const internals = window.__TAURI_INTERNALS__;
    if (!internals || typeof internals.invoke !== 'function') throw new Error('A ponte IPC Tauri não está disponível.');
    const registry = await internals.invoke('project_registry_get');
    const project = registry.projects.find((item) => item.directory.toLowerCase() === path.toLowerCase());
    if (!project) throw new Error('O projeto temporário não está cadastrado.');
    return internals.invoke('project_registry_select', { projectId: project.id });
  }, directory);
  process.stdout.write(`${JSON.stringify({ selectedProjectId: snapshot.selectedProjectId, openProjectIds: snapshot.openProjectIds }, null, 2)}\n`);
  process.exit(0);
}
if (action === 'registry') {
  const registry = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('project_registry_get'));
  process.stdout.write(`${JSON.stringify({
    selectedProjectId: registry.selectedProjectId,
    projects: registry.projects.map((project) => ({
      id: project.id,
      name: project.name,
      worktrees: project.worktrees.map((worktree) => ({ id: worktree.id, directory: worktree.directory, selectedSessionId: worktree.selectedSessionId })),
    })),
  }, null, 2)}\n`);
  process.exit(0);
}
if (action === 'set-session') {
  const projectDirectory = process.argv[3];
  const sessionId = process.argv[4] || null;
  if (!projectDirectory) throw new Error('Informe a pasta do projeto temporário.');
  const snapshot = await page.evaluate(async ({ path, selectedSessionId }) => {
    const internals = window.__TAURI_INTERNALS__;
    if (!internals || typeof internals.invoke !== 'function') throw new Error('A ponte IPC Tauri não está disponível.');
    const registry = await internals.invoke('project_registry_get');
    const project = registry.projects.find((item) => item.directory.toLowerCase() === path.toLowerCase());
    if (!project) throw new Error('O projeto temporário não está cadastrado.');
    return internals.invoke('project_registry_set_session', {
      projectId: project.id,
      worktreeId: project.selectedWorktreeId,
      sessionId: selectedSessionId,
    });
  }, { path: projectDirectory, selectedSessionId: sessionId });
  process.stdout.write(`${JSON.stringify({
    project: snapshot.projects.find((item) => item.directory.toLowerCase() === projectDirectory.toLowerCase())?.name,
    selectedSessionId: snapshot.projects.find((item) => item.directory.toLowerCase() === projectDirectory.toLowerCase())?.worktrees.find((item) => item.id === snapshot.projects.find((project) => project.directory.toLowerCase() === projectDirectory.toLowerCase())?.selectedWorktreeId)?.selectedSessionId ?? null,
  })}\n`);
  process.exit(0);
}
if (action === 'catalog') {
  const directory = process.argv[3];
  if (!directory) throw new Error('Informe a pasta do projeto temporário.');
  const catalog = await page.evaluate(async (path) => {
    const internals = window.__TAURI_INTERNALS__;
    if (!internals || typeof internals.invoke !== 'function') throw new Error('A ponte IPC Tauri não está disponível.');
    return internals.invoke('opencode_auto_provider_catalog', { directory: path });
  }, directory);
  const summary = {
    connected: catalog.catalog?.connected,
    providers: catalog.catalog?.all?.map((provider) => ({ id: provider.id, name: provider.name, models: Object.keys(provider.models ?? {}) })),
    configured: catalog.configured?.providers?.map((provider) => ({ id: provider.id, models: Object.keys(provider.models ?? {}) })),
    default: catalog.configured?.default,
    authMethodIds: Object.fromEntries(Object.entries(catalog.authMethods ?? {}).map(([id, methods]) => [id, methods.map((method) => method.methodId ?? method.type)])),
  };
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  process.exit(0);
}
if (action === 'snapshot') {
  const snapshot = await page.evaluate(async () => {
    const internals = window.__TAURI_INTERNALS__;
    if (!internals || typeof internals.invoke !== 'function') throw new Error('A ponte IPC Tauri não está disponível.');
    return internals.invoke('opencode_task_operation_snapshot');
  });
  process.stdout.write(`${JSON.stringify(snapshot, null, 2)}\n`);
  process.exit(0);
}
if (action === 'react-debug') {
  const tree = await page.evaluate(() => {
    const root = document.getElementById('root');
    const key = root && Object.keys(root).find((candidate) => candidate.startsWith('__reactContainer$'));
    const container = key ? root[key] : null;
    const start = container?.current ?? container;
    const found = [];
    const stack = start ? [start] : [];
    const seen = new Set();
    while (stack.length > 0) {
      const fiber = stack.pop();
      if (!fiber || seen.has(fiber)) continue;
      seen.add(fiber);
      const type = fiber.type;
      const name = typeof type === 'function' ? type.name : type?.displayName ?? type?.render?.name;
      if (name === 'TaskProgressPanel') {
        const props = fiber.memoizedProps ?? {};
        found.push({
          sessionId: props.sessionId,
          executionStatus: props.executionStatus,
          stepContents: props.progress?.steps?.map((step) => step.content),
          requestId: props.progress?.requestId,
          terminalOutcome: props.progress?.terminalOutcome,
        });
      }
      if (fiber.child) stack.push(fiber.child);
      if (fiber.sibling) stack.push(fiber.sibling);
    }
    return { containerKey: key, panels: found };
  });
  process.stdout.write(`${JSON.stringify(tree, null, 2)}\n`);
  process.exit(0);
}
if (action === 'workspace-store') {
  const workspaces = await page.evaluate(async () => {
    const { workspaceStateStore } = await import('/src/services/workspace-state.ts');
    return workspaceStateStore.list().map((workspace) => ({
      context: workspace.context,
      selectedSessionId: workspace.selectedSessionId,
      sessions: Object.entries(workspace.sessionStates).map(([sessionId, state]) => ({
        sessionId,
        messageIds: state.messages.map((message) => message.id),
        taskProgress: state.taskProgress?.steps.map((step) => step.content) ?? [],
        operations: state.operations.map((operation) => ({ operationId: operation.operationId, status: operation.status, requestId: operation.requestId })),
      })),
    }));
  });
  process.stdout.write(`${JSON.stringify(workspaces, null, 2)}\n`);
  process.exit(0);
}
if (action === 'history') {
  const directory = process.argv[3];
  const sessionId = process.argv[4];
  if (!directory || !sessionId) throw new Error('Informe a pasta e a sessão do fixture A.');
  const history = await page.evaluate(async ({ path, id }) => {
    const internals = window.__TAURI_INTERNALS__;
    if (!internals || typeof internals.invoke !== 'function') throw new Error('A ponte IPC Tauri não está disponível.');
    const [messages, events] = await Promise.all([
      internals.invoke('opencode_auto_messages', { directory: path, sessionId: id }),
      internals.invoke('opencode_auto_activity_history', { directory: path, sessionId: id }),
    ]);
    return {
      messages: messages.map((message) => ({
        info: message.info && { id: message.info.id, parentID: message.info.parentID, role: message.info.role, sessionID: message.info.sessionID, outcome: message.info.outcome, requestIDs: message.info.requestIDs, time: message.info.time },
        parts: message.parts?.map((part) => ({ type: part.type, text: part.text })),
      })),
      events: events.map((event) => ({ eventId: event.eventId, eventType: event.eventType, requestId: event.requestId, taskProgressRequestId: event.taskProgressRequestId, eventTimestamp: event.eventTimestamp, taskProgress: event.taskProgress, detail: event.detail })),
    };
  }, { path: directory, id: sessionId });
  process.stdout.write(`${JSON.stringify(history, null, 2)}\n`);
  process.exit(0);
}
if (action === 'authorize-mock') {
  const directory = process.argv[3];
  if (!directory) throw new Error('Informe a pasta do projeto temporário.');
  await page.evaluate(async (path) => {
    const internals = window.__TAURI_INTERNALS__;
    if (!internals || typeof internals.invoke !== 'function') throw new Error('A ponte IPC Tauri não está disponível.');
    await internals.invoke('opencode_auto_set_api_key', {
      providerId: 'normandy-mock',
      apiKey: 'normandy-phase3-local-fake-key-no-auth',
      directory: path,
    });
  }, directory);
  process.stdout.write('fake local provider key accepted through isolated native IPC\n');
  process.exit(0);
}
if (action === 'reload') {
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(4_000);
}
if (action === 'select-project') {
  const projectName = process.argv[3];
  if (!projectName) throw new Error('Informe o nome do projeto temporário.');
  const tab = page.locator('.project-tabs button:not(.project-tab__close)').filter({ hasText: projectName });
  process.stdout.write(`matchingProjectTabs=${await tab.count()}\n`);
  await tab.first().click({ timeout: 5_000 });
  await page.waitForTimeout(1_000);
}
if (action === 'open-model') {
  await page.locator('button.model-picker__trigger').click({ timeout: 5_000 });
  await page.waitForTimeout(500);
}
if (action === 'select-model') {
  const providerId = process.argv[3] ?? 'normandy-mock';
  const modelId = process.argv[4] ?? 'phase3-mock';
  await page.locator('button.model-picker__trigger').click({ timeout: 5_000 });
  const search = page.getByRole('combobox', { name: 'Filtrar modelos por texto' });
  await search.fill(`${providerId} ${modelId}`);
  const option = page.getByRole('option').filter({ hasText: modelId }).first();
  await option.waitFor({ state: 'visible', timeout: 5_000 });
  await option.click({ timeout: 5_000 });
  await page.waitForTimeout(300);
}
if (action === 'select-variant') {
  const variant = process.argv[3] ?? 'high';
  const selector = page.locator('select[aria-label="Variante do modelo"]');
  process.stdout.write(`${JSON.stringify(await selector.locator('option').evaluateAll((options) => options.map((option) => ({ value: option.value, label: option.textContent }))))}\n`);
  await selector.selectOption(variant, { timeout: 5_000 });
  await page.waitForTimeout(500);
}
if (action === 'send-task') {
  const prompt = 'Use todowrite to create exactly one in_progress checklist item named phase3-A-private-progress, then return exactly PHASE3_A_DONE. Do not invoke other tools or modify files.';
  const [registry, beforeSnapshot, baselineProviderStatus] = await Promise.all([
    page.evaluate(() => window.__TAURI_INTERNALS__.invoke('project_registry_get')),
    page.evaluate(() => window.__TAURI_INTERNALS__.invoke('opencode_task_operation_snapshot')),
    fetch(`${mockBaseUrl}/__control/status`).then((response) => response.json()),
  ]);
  const beforeOperationIds = new Set(beforeSnapshot.operations.map((operation) => operation.operationId));
  const baselineRequests = baselineProviderStatus.requests;
  const targetProjectId = registry.selectedProjectId;
  await page.evaluate(() => {
    const internals = window.__TAURI_INTERNALS__;
    if (!internals || typeof internals.invoke !== 'function') throw new Error('A ponte IPC Tauri não está disponível.');
    const invoke = internals.invoke.bind(internals);
    window.__phase3IpcErrors = [];
    internals.invoke = async (command, args) => {
      try {
        return await invoke(command, args);
      } catch (error) {
        window.__phase3IpcErrors.push({ command, error: String(error) });
        throw error;
      }
    };
  });
  const delayMs = Number(process.argv[3] ?? 45_000);
  const delayResponse = await fetch(`${mockBaseUrl}/__control/delay`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ delayMs }),
  });
  if (!delayResponse.ok) throw new Error(`O mock rejeitou o atraso da resposta: HTTP ${delayResponse.status}`);
  await page.locator('textarea[aria-label="Mensagem"]').fill(prompt, { timeout: 5_000 });
  await page.getByRole('button', { name: 'Enviar mensagem' }).click({ timeout: 5_000 });
  const deadline = Date.now() + 8_000;
  let providerStatus;
  let coordinatorSnapshot;
  let newOperation = null;
  do {
    [providerStatus, coordinatorSnapshot] = await Promise.all([
      fetch(`${mockBaseUrl}/__control/status`).then((response) => response.json()),
      page.evaluate(() => window.__TAURI_INTERNALS__.invoke('opencode_task_operation_snapshot')),
    ]);
    newOperation = coordinatorSnapshot.operations.find((operation) => operation.projectId === targetProjectId
      && !beforeOperationIds.has(operation.operationId)
      && ['preparing', 'running', 'unconfirmed', 'cancelling'].includes(operation.status)) ?? null;
    if (providerStatus.requests > baselineRequests && providerStatus.activeRequests > 0
      && providerStatus.openResponses > 0 && newOperation) break;
    await page.waitForTimeout(100);
  } while (Date.now() < deadline);
  const state = await page.evaluate(() => ({
    text: document.body.innerText.slice(0, 5_000),
    inputs: [...document.querySelectorAll('textarea')].map((input) => input.value),
    ipcErrors: window.__phase3IpcErrors ?? [],
  }));
  process.stdout.write(`${JSON.stringify({ active: Boolean(providerStatus.requests > baselineRequests && providerStatus.activeRequests > 0 && providerStatus.openResponses > 0 && newOperation), baselineRequests, targetProjectId, newOperation, activeOperations: coordinatorSnapshot.activeOperations, providerStatus, state }, null, 2)}\n`);
  process.exit(0);
}
if (action === 'try-task') {
  await page.locator('textarea[aria-label="Mensagem"]').fill('phase3 B second operation must be rejected while A is running.', { timeout: 5_000 });
  const send = page.getByRole('button', { name: 'Enviar mensagem' });
  const disabledBeforeClick = await send.isDisabled();
  if (!disabledBeforeClick) await send.click({ timeout: 5_000 });
  await page.waitForTimeout(750);
  const status = await fetch(`${mockBaseUrl}/__control/status`).then((response) => response.json());
  const text = await page.locator('body').innerText();
  process.stdout.write(`${JSON.stringify({ disabledBeforeClick, requests: status.requests, activeRequests: status.activeRequests, BShowsAProgress: text.includes('phase3-A-private-progress'), text: text.slice(0, 3_500) }, null, 2)}\n`);
  process.exit(0);
}
if (action === 'try-second-native') {
  const result = await page.evaluate(async () => {
    const internals = window.__TAURI_INTERNALS__;
    if (!internals || typeof internals.invoke !== 'function') throw new Error('A ponte IPC Tauri não está disponível.');
    const [registry, before] = await Promise.all([
      internals.invoke('project_registry_get'),
      internals.invoke('opencode_task_operation_snapshot'),
    ]);
    const project = registry.projects.find((item) => item.name === 'project-b');
    if (!project) throw new Error('O Projeto B temporário não está no catálogo.');
    const worktree = project.worktrees.find((item) => item.id === project.selectedWorktreeId);
    let rejected = false;
    let error = null;
    try {
      await internals.invoke('opencode_task_operation_begin', {
        input: {
          operationId: crypto.randomUUID(),
          instanceId: before.activeOperation?.instanceId ?? 'phase3-validation-instance',
          kind: 'chat',
          requestId: null,
          projectId: project.id,
          worktreeId: project.selectedWorktreeId,
          sessionId: null,
          instance: 'project',
          directory: worktree.directory,
          providerId: 'normandy-mock',
          modelId: 'phase3-mock',
          variant: 'high',
          agentId: 'build',
        },
      });
    } catch (reason) {
      rejected = true;
      error = String(reason);
    }
    const after = await internals.invoke('opencode_task_operation_snapshot');
    return {
      rejected,
      error,
      beforeOperationId: before.activeOperation?.operationId,
      beforeOperationStatus: before.activeOperation?.status,
      afterOperationId: after.activeOperation?.operationId,
      operationCount: after.operations.length,
      projectBSelectedSessionId: worktree.selectedSessionId,
    };
  });
  const providerStatus = await fetch(`${mockBaseUrl}/__control/status`).then((response) => response.json());
  const bodyText = await page.locator('body').innerText();
  process.stdout.write(`${JSON.stringify({ ...result, providerRequests: providerStatus.requests, activeProviderRequests: providerStatus.activeRequests, projectBShowsAProgress: bodyText.includes('phase3-A-private-progress') }, null, 2)}\n`);
  process.exit(0);
}
if (action === 'close-tab') {
  const projectName = process.argv[3];
  if (!projectName) throw new Error('Informe o nome da aba de teste.');
  await page.getByRole('button', { name: `Fechar aba ${projectName}` }).click({ timeout: 5_000 });
  await page.waitForTimeout(1_000);
}
if (action === 'open-catalog') {
  await page.locator('button.project-tabs__catalog').click({ timeout: 5_000 });
  await page.waitForTimeout(300);
}
if (action === 'reopen-project') {
  const projectName = process.argv[3];
  if (!projectName) throw new Error('Informe o projeto temporário fechado.');
  const catalog = page.locator('.project-catalog');
  if (await catalog.count() === 0) await page.locator('button.project-tabs__catalog').click({ timeout: 5_000 });
  await page.locator('.project-catalog li').filter({ hasText: projectName }).getByRole('button', { name: 'Abrir', exact: true }).click({ timeout: 5_000 });
  await page.waitForTimeout(1_000);
}
if (action === 'cancel-task') {
  const cancel = page.getByRole('button', { name: 'Cancelar execução' });
  await cancel.click({ timeout: 5_000 });
  await page.waitForTimeout(1_500);
}

const summary = await page.evaluate(() => ({
  title: document.title,
  url: location.href,
  text: document.body.innerText.slice(0, 8_000),
  buttons: [...document.querySelectorAll('button')].map((button) => ({
    text: button.innerText.trim().replace(/\s+/g, ' ').slice(0, 120),
    ariaLabel: button.getAttribute('aria-label'),
    title: button.title,
    className: button.className,
    disabled: button.disabled,
  })),
  inputs: [...document.querySelectorAll('input,textarea,[contenteditable="true"]')].map((element) => ({
    tag: element.tagName,
    placeholder: element.getAttribute('placeholder'),
    ariaLabel: element.getAttribute('aria-label'),
    type: element.getAttribute('type'),
  })),
  taskPanel: document.querySelector('.task-progress-panel')?.innerText ?? null,
  statusPanel: document.querySelector('.session-status-panel')?.innerText ?? null,
  chatMessages: [...document.querySelectorAll('.chat-message')].map((message) => message.innerText),
}));
process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
process.exit(0);
