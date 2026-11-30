import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { QaProcessExecution, readTaskSnapshotWithinTimeout, stopTrackedQaProcess } from './qa-process-lifecycle.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempParent = path.join(os.tmpdir(), 'opencode');
const fixtureParent = await mkdtemp(path.join(tempParent, 'normandy-phase4b2-'));
const fixtureId = path.basename(fixtureParent).replace(/[^A-Za-z0-9-]/g, '-');
const repoSeed = path.join(fixtureParent, `seed-${fixtureId}`);
const repoA = path.join(fixtureParent, `repo-a-${fixtureId}`);
const repoB = path.join(fixtureParent, `repo-b-${fixtureId}`);
const repoC = path.join(fixtureParent, `repo-c-${fixtureId}`);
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
let mockExecution;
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
  const expression = `(async()=>{try{return await window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)},${JSON.stringify(args)})}
    catch(error){return {__qaInvokeError: String(error)}}})()`;
  const result = await evaluate(expression);
  if (result && typeof result === 'object' && typeof result.__qaInvokeError === 'string') {
    throw new Error(`${command} falhou no IPC Tauri: ${result.__qaInvokeError}`);
  }
  return result;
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

async function taskPanelState() {
  return evaluate(`(() => {
    const panel = document.querySelector('.task-progress-panel');
    const fiberKey = panel && Object.keys(panel).find((key) => key.startsWith('__reactFiber$'));
    let fiber = fiberKey ? panel[fiberKey] : null;
    while (fiber) {
      const name = typeof fiber.type === 'function' ? fiber.type.name : fiber.type?.displayName;
      if (name === 'TaskProgressPanel') {
        const props = fiber.memoizedProps ?? {};
        return {
          sessionId: props.sessionId,
          taskId: props.progress?.taskId,
          requestId: props.progress?.requestId,
          terminalOutcome: props.progress?.terminalOutcome,
          stepStatuses: props.progress?.steps?.map((step) => step.status) ?? [],
          text: panel?.innerText ?? '',
        };
      }
      fiber = fiber.return;
    }
    return null;
  })()`);
}

async function dispatchContinuationAuthorization(sessionId, taskId, enabled) {
  await evaluate(`window.dispatchEvent(new CustomEvent('normandy:task-continuation-authorization', {
    detail: ${JSON.stringify({ sessionId, taskId, enabled })},
  }))`);
}

async function sendCiuTask(taskId, worktreeId, sessionId) {
  await selectMockModelForCurrentSession();
  await fill('textarea[aria-label="Mensagem"]', `NORMANDY_CIU_QA_TASK=${taskId} Use todowrite to record a pending checkpoint. Return exactly CIU_${taskId}_INITIAL_DONE.`);
  await waitFor(`botão Enviar livre para ${taskId}`, () => evaluate('Boolean(document.querySelector("button[aria-label=\\"Enviar mensagem\\"]:not(:disabled)"))'), Boolean, 15_000);
  await click('button[aria-label="Enviar mensagem"]');
  return waitFor(`turno terminal incompleto ${taskId}`, async () => {
    const [mock, panel, coordinator] = await Promise.all([
      mockStatus(), taskPanelState(), invoke('opencode_task_operation_snapshot'),
    ]);
    return { mock, panel, coordinator };
  }, ({ mock, panel, coordinator }) => mock.ciu.requestsByTask[taskId] === 2
    && mock.ciu.terminalResponsesByTask[taskId] === 1
    && panel?.sessionId === sessionId
    && panel?.terminalOutcome === 'succeeded'
    && panel.stepStatuses.includes('pending')
    && panel.text.includes('Turno concluído · tarefa incompleta')
    && !coordinator.activeOperations.some((operation) => operation.worktreeId === worktreeId && operation.sessionId === sessionId), 45_000);
}

async function runCiuContinuationQa({ projectId, project, treeA, treeB, treeC, projectC, sessionA, sessionB, sessionC, profileRoot }) {
  const globalInstructionPath = path.join(profileRoot, 'opencode-v2.2.5', 'project', 'managed-instructions', 'complex-task-planning.md');
  const globalInstruction = await readFile(globalInstructionPath, 'utf8');
  assert.ok(globalInstruction.includes('recupere o contexto em três escopos'), 'A instrução global gerenciada não contém o contrato dos três níveis.');

  const instructionA = await invoke('opencode_auto_instruction_status', { directory: repoA, sessionId: sessionA.id });
  const instructionB = await invoke('opencode_auto_instruction_status', { directory: repoB, sessionId: sessionB.id });
  const instructionC = await invoke('opencode_auto_instruction_status', { directory: repoC, sessionId: sessionC.id });
  const projectInstruction = (status, marker) => status.files.some((file) => file.path.toLowerCase().endsWith('agents.md')
    && file.origin === 'AGENTS.md do diretório da sessão'
    && file.appliesToSessionDirectory
    && markerByPath(file.path, marker));
  function normalizedInstructionPath(filePath) {
    const normalizedPath = filePath.startsWith('\\\\?\\') ? filePath.slice(4) : filePath;
    return path.win32.normalize(normalizedPath).toLowerCase();
  }
  function markerByPath(filePath, marker) {
    const expected = marker === 'A' ? repoA : marker === 'B' ? repoB : repoC;
    return normalizedInstructionPath(filePath) === path.win32.join(expected, 'AGENTS.md').toLowerCase();
  }
  console.log(`Instruction IPC evidence: ${JSON.stringify({
    A: { state: instructionA.state, workingDirectory: instructionA.workingDirectory, files: instructionA.files, problems: instructionA.problems },
    B: { state: instructionB.state, workingDirectory: instructionB.workingDirectory, files: instructionB.files, problems: instructionB.problems },
    C: { state: instructionC.state, workingDirectory: instructionC.workingDirectory, files: instructionC.files, problems: instructionC.problems },
  })}`);
  assert.ok(projectInstruction(instructionA, 'A'), 'O nível do projeto não recuperou o AGENTS.md exclusivo da worktree A.');
  assert.ok(projectInstruction(instructionB, 'B'), 'O nível do projeto não recuperou o AGENTS.md exclusivo da worktree B.');
  assert.ok(projectInstruction(instructionC, 'C'), 'O nível do projeto não recuperou o AGENTS.md do projeto C.');
  assert.ok(!instructionA.files.some((file) => normalizedInstructionPath(file.path) === path.win32.join(repoB, 'AGENTS.md').toLowerCase()), 'O AGENTS.md da worktree B vazou para A.');
  assert.ok(!instructionB.files.some((file) => normalizedInstructionPath(file.path) === path.win32.join(repoA, 'AGENTS.md').toLowerCase()), 'O AGENTS.md da worktree A vazou para B.');

  console.log('OK arquivos de conhecimento: instrução gerenciada no perfil e AGENTS.md resolvido para cada diretório de sessão.');

  const appDataSnapshot = await invoke('project_registry_get');
  const registeredProject = appDataSnapshot.projects.find((item) => item.id === projectId);
  const registeredOtherProject = appDataSnapshot.projects.find((item) => item.id === projectC.id);
  assert.ok(registeredProject && registeredOtherProject && registeredProject.id !== registeredOtherProject.id, 'Projeto C não ficou isolado em ProjectId próprio.');
  assert.equal(registeredProject.worktrees.length, 2, 'As worktrees A/B não estão isoladas no projeto compartilhado esperado.');
  assert.notEqual(treeA.id, treeB.id);
  assert.notEqual(sessionA.id, sessionB.id);
  assert.notEqual(sessionA.id, sessionC.id);
  console.log(`OK isolamento: ProjectIds ${registeredProject.id}/${registeredOtherProject.id}, WorktreeIds ${treeA.id}/${treeB.id}/${treeC.id}, SessionIds ${sessionA.id}/${sessionB.id}/${sessionC.id}`);

  await clickWorktreeTab(path.basename(repoA), project.name);
  await waitForChatSession(sessionA.id, 'A');
  const authorizedInitial = await sendCiuTask('AUTHORIZED', treeA.id, sessionA.id);
  assert.equal(authorizedInitial.mock.ciu.requestsByTask.AUTHORIZED, 2, 'Houve envio de continuação sem autorização explícita.');
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal((await mockStatus()).ciu.requestsByTask.AUTHORIZED, 2, 'O turno incompleto foi continuado sem autorização explícita.');
  await click('.task-progress-panel__continuation button');
  const continued = await waitFor('continuação autorizada e concluída', async () => {
    const [mock, panel, coordinator, authorization] = await Promise.all([
      mockStatus(), taskPanelState(), invoke('opencode_task_operation_snapshot'),
      evaluate(`JSON.parse(localStorage.getItem('normandy.task-continuation.v1') || '[]')`),
    ]);
    const alerts = await evaluate(`[...document.querySelectorAll('[role="alert"]')].map((node) => node.innerText)`);
    const bodyText = await evaluate('document.body.innerText');
    return { mock, panel, coordinator, authorization, alerts, bodyText };
  }, ({ mock, panel, coordinator }) => mock.ciu.requestsByTask.AUTHORIZED === 4
    && mock.ciu.terminalResponsesByTask.AUTHORIZED === 2
    && panel?.sessionId === sessionA.id
    && panel?.stepStatuses.includes('completed')
    && coordinator.operations.some((operation) => operation.sessionId === sessionA.id && operation.status === 'completed'), 45_000);
  assert.ok(continued.authorization.some((record) => record.scope.projectId === projectId
    && record.scope.worktreeId === treeA.id && record.scope.sessionId === sessionA.id
    && record.scope.taskId === continued.panel.taskId), 'A autorização não ficou delimitada a projeto/worktree/sessão/tarefa A.');
  assert.deepEqual(continued.mock.ciu.todoStatusesByTask.AUTHORIZED, ['pending', 'completed']);
  assert.deepEqual(continued.mock.ciu.contextEvidenceByTask.AUTHORIZED, {
    globalPlanningInstruction: true, projectAInstruction: true, projectBInstruction: false,
    projectCInstruction: false, correlatedTask: true,
  });
  console.log(`OK autorização explícita e continuação automática: requisições=${continued.mock.ciu.requestsByTask.AUTHORIZED}, checkpoint=pending→completed, escopo=ProjectId/WorktreeId/SessionId/TaskId.`);

  const revokedInitial = await sendCiuTask('REVOKED', treeA.id, sessionA.id);
  const revokedTaskId = revokedInitial.panel.taskId;
  await evaluate(`(() => {
    const panel = document.querySelector('.task-progress-panel');
    const key = panel && Object.keys(panel).find((candidate) => candidate.startsWith('__reactFiber$'));
    let fiber = key ? panel[key] : null;
    let props = null;
    while (fiber) {
      const name = typeof fiber.type === 'function' ? fiber.type.name : fiber.type?.displayName;
      if (name === 'TaskProgressPanel') { props = fiber.memoizedProps; break; }
      fiber = fiber.return;
    }
    if (!props?.sessionId || !props?.progress?.taskId) throw new Error('TaskProgressPanel não expôs o escopo ativo para a QA.');
    const detail = { sessionId: props.sessionId, taskId: props.progress.taskId };
    window.dispatchEvent(new CustomEvent('normandy:task-continuation-authorization', { detail: { ...detail, enabled: true } }));
    window.dispatchEvent(new CustomEvent('normandy:task-continuation-authorization', { detail: { ...detail, enabled: false } }));
  })()`);
  const revoked = await waitFor('revogação refletida no registro de autorização', async () => {
    const [mock, authorization] = await Promise.all([
      mockStatus(), evaluate(`JSON.parse(localStorage.getItem('normandy.task-continuation.v1') || '[]')`),
    ]);
    return { mock, authorization };
  }, ({ mock, authorization }) => mock.ciu.requestsByTask.REVOKED === 2
    && !authorization.some((record) => record.scope.sessionId === sessionA.id && record.scope.taskId === revokedTaskId), 10_000);
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal((await mockStatus()).ciu.requestsByTask.REVOKED, 2, 'O dispatcher enviou continuação depois da revogação.');
  assert.ok(revoked.mock.ciu.contextEvidenceByTask.REVOKED.projectAInstruction
    && !revoked.mock.ciu.contextEvidenceByTask.REVOKED.projectBInstruction, 'O contexto/instrução da worktree B vazou para a sessão A.');
  assert.ok(revoked.mock.ciu.contextEvidenceByTask.REVOKED.globalPlanningInstruction
    && revoked.mock.ciu.contextEvidenceByTask.REVOKED.projectAInstruction
    && revoked.mock.ciu.contextEvidenceByTask.REVOKED.correlatedTask, 'A requisição OpenCode mock não recebeu o contexto global/projeto/tarefa do escopo B.');
  console.log(`OK revogação durante consulta do histórico: nenhuma continuação enviada para SessionId=${sessionA.id}.`);

  const cancelInitial = await sendCiuTask('CANCEL', treeA.id, sessionA.id);
  await fetch(`${mockUrl}/__control/delay`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ delayMs: 60_000 }),
  }).then(async (response) => { assert.equal(response.status, 200, `Mock não aceitou atraso de cancelamento: ${await response.text()}`); });
  await click('.task-progress-panel__continuation button');
  const pendingContinuation = await waitFor('resposta mock da continuação aguardando cancelamento', async () => {
    const [mock, coordinator] = await Promise.all([mockStatus(), invoke('opencode_task_operation_snapshot')]);
    return { mock, coordinator };
  }, ({ mock, coordinator }) => mock.ciu.requestsByTask.CANCEL === 4
    && mock.openResponses > 0
    && coordinator.activeOperations.some((operation) => operation.sessionId === sessionA.id), 30_000);
  assert.equal(pendingContinuation.mock.ciu.terminalResponsesByTask.CANCEL, 1, 'O mock já concluiu a resposta que deveria estar pendente.');
  await waitFor('Cancelar habilitado na continuação C', () => evaluate('Boolean(document.querySelector("button[aria-label=\\"Cancelar execução\\"]:not(:disabled)"))'), Boolean, 10_000);
  await click('button[aria-label="Cancelar execução"]');
  const cancelled = await waitFor('cancelamento da continuação e preservação do checkpoint', async () => {
    const [mock, coordinator, panel] = await Promise.all([mockStatus(), invoke('opencode_task_operation_snapshot'), taskPanelState()]);
    return { mock, coordinator, panel };
  }, ({ mock, coordinator }) => mock.ciu.cancelledContinuationsByTask.CANCEL === 1
    && coordinator.operations.some((operation) => operation.sessionId === sessionA.id && operation.status === 'cancelled'), 30_000);
  assert.equal(cancelled.mock.ciu.terminalResponsesByTask.CANCEL, 1, 'A resposta da continuação cancelada foi considerada concluída.');
  assert.ok(cancelled.panel.text.includes('Cancelada') || cancelled.panel.text.includes('checkpoint'), 'A UI não preservou estado cancelado/checkpoint.');
  assert.deepEqual(cancelInitial.mock.ciu.todoStatusesByTask.CANCEL, ['pending']);
  assert.ok(cancelled.mock.ciu.contextEvidenceByTask.CANCEL?.globalPlanningInstruction
    && cancelled.mock.ciu.contextEvidenceByTask.CANCEL.projectAInstruction
    && cancelled.mock.ciu.contextEvidenceByTask.CANCEL.correlatedTask, 'A requisição OpenCode mock não recebeu o contexto global/projeto/tarefa do escopo C.');
  console.log(`OK cancelamento: continuação encerrada sem resposta final; SessionId=${sessionA.id}, checkpoint preservado.`);

  const finalSnapshot = await invoke('opencode_task_operation_snapshot');
  assert.equal(finalSnapshot.activeOperations.length, 0, 'A QA reteve uma operação ativa depois dos cenários.');
  process.stdout.write(`${JSON.stringify({
    mode: 'ciu-continuation-only',
    projects: [projectId, projectC.id],
    worktrees: [treeA.id, treeB.id, treeC.id],
    sessions: [sessionA.id, sessionB.id, sessionC.id],
    globalInstructionPath,
    instructionFilesByContext: [instructionA.files.map((file) => file.path), instructionB.files.map((file) => file.path), instructionC.files.map((file) => file.path)],
    authorizedContinuation: continued.mock.ciu,
    revocationRequests: revoked.mock.ciu.requestsByTask.REVOKED,
    cancelledContinuation: cancelled.mock.ciu.cancelledContinuationsByTask.CANCEL,
    activeOperationsAtEnd: finalSnapshot.activeOperations.length,
    profileIdentifier: appIdentifier,
  }, null, 2)}\n`);
}

async function runPersistentKnowledgeQa({ projectId, project, treeA, treeB, treeC, projectC, sessionA, sessionB, sessionC, globalProfileAgentsPath, profileRoot }) {
  const [globalProfileAgents, managedInstruction] = await Promise.all([
    readFile(globalProfileAgentsPath, 'utf8'),
    readFile(path.join(profileRoot, 'opencode-v2.2.5', 'project', 'managed-instructions', 'complex-task-planning.md'), 'utf8'),
  ]);
  for (const fact of ['CIU_GLOBAL_SHARED_RULE', 'CIU_GLOBAL_SHARED_DECISION', 'CIU_GLOBAL_SHARED_SOLUTION']) {
    assert.ok(globalProfileAgents.includes(fact), `A regra/decisão/solução global persistida não contém ${fact}.`);
  }
  assert.ok(managedInstruction.includes('recupere o contexto em três escopos'), 'A instrução compartilhada gerenciada do perfil não está preservada.');

  const instructionA = await invoke('opencode_auto_instruction_status', { directory: repoA, sessionId: sessionA.id });
  const instructionB = await invoke('opencode_auto_instruction_status', { directory: repoB, sessionId: sessionB.id });
  const instructionC = await invoke('opencode_auto_instruction_status', { directory: repoC, sessionId: sessionC.id });
  function normalizedInstructionPath(filePath) {
    const normalizedPath = filePath.startsWith('\\\\?\\') ? filePath.slice(4) : filePath;
    return path.win32.normalize(normalizedPath).toLowerCase();
  }
  const hasInstruction = (status, source, filePath) => status.files.some((file) => file.origin === source
    && file.appliesToSessionDirectory
    && normalizedInstructionPath(file.path) === normalizedInstructionPath(filePath));
  assert.ok(hasInstruction(instructionA, 'AGENTS.md global do perfil OpenCode', globalProfileAgentsPath), 'A sessão A não recuperou o AGENTS.md global persistido no perfil.');
  assert.ok(hasInstruction(instructionB, 'AGENTS.md global do perfil OpenCode', globalProfileAgentsPath), 'A sessão B não recuperou o AGENTS.md global persistido no perfil.');
  assert.ok(hasInstruction(instructionA, 'AGENTS.md do diretório da sessão', path.join(repoA, 'AGENTS.md')), 'A sessão A não recuperou seu AGENTS.md de projeto.');
  assert.ok(hasInstruction(instructionB, 'AGENTS.md do diretório da sessão', path.join(repoB, 'AGENTS.md')), 'A sessão B não recuperou seu AGENTS.md de worktree.');
  assert.ok(hasInstruction(instructionC, 'AGENTS.md do diretório da sessão', path.join(repoC, 'AGENTS.md')), 'A sessão C não recuperou seu AGENTS.md de projeto independente.');
  assert.ok(!instructionA.files.some((file) => normalizedInstructionPath(file.path) === normalizedInstructionPath(path.join(repoB, 'AGENTS.md'))), 'O AGENTS.md de B vazou para a sessão A.');

  const [newSessionHistory, projectRoadmap, projectHistory] = await Promise.all([
    invoke('opencode_auto_messages', { directory: repoA, sessionId: sessionA.id }),
    readFile(path.join(repoA, 'docs', 'ROADMAP.md'), 'utf8'),
    readFile(path.join(repoA, 'docs', 'HISTORY.md'), 'utf8'),
  ]);
  assert.equal(newSessionHistory.length, 0, 'A verificação de projeto não começou em uma sessão nova/vazia.');
  for (const marker of ['CIU_ROADMAP_ALPHA', 'CIU_HISTORY_DECISION_BETA']) {
    assert.ok(`${projectRoadmap}\n${projectHistory}`.includes(marker), `A fonte persistida do projeto não contém ${marker}.`);
  }

  await clickWorktreeTab(path.basename(repoA), project.name);
  await waitForChatSession(sessionA.id, 'A');
  const roadmapPath = path.join(repoA, 'docs', 'ROADMAP.md');
  const historyPath = path.join(repoA, 'docs', 'HISTORY.md');
  const knowledgePrompt = `NORMANDY_KNOWLEDGE_QA=PROJECT;ROADMAP=${roadmapPath};HISTORY=${historyPath}\nEsta é uma sessão nova. Recupere os fatos persistidos nas instruções globais e do projeto; use a ferramenta read para abrir os dois documentos citados e responda com os identificadores das fontes. Os identificadores de teste não estão neste pedido.`;
  assert.ok(!knowledgePrompt.includes('CIU_GLOBAL_SHARED_RULE') && !knowledgePrompt.includes('CIU_PROJECT_A_CONTEXT')
    && !knowledgePrompt.includes('CIU_ROADMAP_ALPHA') && !knowledgePrompt.includes('CIU_HISTORY_DECISION_BETA'), 'O prompt QA contém os marcadores-resposta e não pode comprovar recuperação persistida.');
  await selectMockModelForCurrentSession();
  await fill('textarea[aria-label="Mensagem"]', knowledgePrompt);
  await waitFor('botão Enviar para a sessão nova de conhecimento', () => evaluate('Boolean(document.querySelector("button[aria-label=\\"Enviar mensagem\\"]:not(:disabled)"))'), Boolean, 15_000);
  await click('button[aria-label="Enviar mensagem"]');
  const knowledge = await waitFor('resposta mock final da consulta de conhecimento', mockStatus,
    (mock) => mock.knowledge.requests === 2 && mock.knowledge.finalResponses === 1, 45_000);
  if (knowledge.knowledge.readCalls.length !== 2 || !Object.values(knowledge.knowledge.evidence).every(Boolean)) {
    const [messages, activities] = await Promise.all([
      invoke('opencode_auto_messages', { directory: repoA, sessionId: sessionA.id }),
      invoke('opencode_auto_activity_history', { directory: repoA, sessionId: sessionA.id }),
    ]);
    const toolParts = messages.flatMap((message) => (message.parts ?? []).map((part) => ({
      type: part.type, tool: part.tool, state: part.state?.status, error: part.state?.error?.message,
      text: typeof part.text === 'string' ? part.text.slice(0, 500) : undefined,
    })));
    throw new Error(`A fixture não recuperou todos os arquivos persistidos. mock=${JSON.stringify({ evidence: knowledge.knowledge.evidence, schema: knowledge.knowledge.readToolSchema })} toolParts=${JSON.stringify(toolParts)} activities=${JSON.stringify(activities.map((event) => ({ eventType: event.eventType, tool: event.tool, activityStatus: event.activityStatus, detail: event.detail?.slice(0, 500) })))}`);
  }
  const knowledgeBody = await evaluate('document.body.innerText');
  assert.ok(knowledgeBody.includes('KNOWLEDGE_PROJECT_DONE roadmap=true history=true'), 'A resposta determinística não refletiu os dois resultados lidos pelo OpenCode.');
  assert.deepEqual(knowledge.knowledge.readCalls, [roadmapPath, historyPath]);
  console.log('OK conhecimento recuperado de fontes persistentes em sessão nova: regras/decisões/soluções globais + AGENTS.md + roadmap/histórico via ferramenta read.');

  const progressA = await sendCiuTask('PERSIST_A', treeA.id, sessionA.id);
  await clickWorktreeTab(path.basename(repoB), project.name);
  await waitForChatSession(sessionB.id, 'B');
  const progressB = await sendCiuTask('PERSIST_B', treeB.id, sessionB.id);
  assert.notEqual(progressA.panel.taskId, progressB.panel.taskId);
  assert.ok(progressA.panel.text.includes('ciu-PERSIST_A-checkpoint') && !progressA.panel.text.includes('ciu-PERSIST_B-checkpoint'));
  assert.ok(progressB.panel.text.includes('ciu-PERSIST_B-checkpoint') && !progressB.panel.text.includes('ciu-PERSIST_A-checkpoint'));

  await clickWorktreeTab(path.basename(repoA), project.name);
  await waitForChatSession(sessionA.id, 'A');
  await new Promise((resolve) => setTimeout(resolve, 300));
  await cdpCommand('Page.reload', { ignoreCache: true });
  await waitFor('composer após reload do WebView QA', () => evaluate('Boolean(document.querySelector(\'textarea[aria-label="Mensagem"]\'))'), Boolean, 30_000);
  await waitForChatSession(sessionA.id, 'A restaurada');
  await clickWorktreeTab(path.basename(repoA), project.name);
  const restoredA = await waitFor('replay de progresso OpenCode de A após reload', taskPanelState,
    (panel) => panel?.sessionId === sessionA.id && panel.taskId === progressA.panel.taskId
      && panel.stepStatuses.includes('pending') && panel.text.includes('ciu-PERSIST_A-checkpoint'), 30_000);
  assert.ok(!restoredA.text.includes('ciu-PERSIST_B-checkpoint'), 'O progresso da worktree B vazou para A após reload.');
  await clickWorktreeTab(path.basename(repoB), project.name);
  const restoredB = await waitFor('replay de progresso OpenCode de B após reload', taskPanelState,
    (panel) => panel?.sessionId === sessionB.id && panel.taskId === progressB.panel.taskId
      && panel.stepStatuses.includes('pending') && panel.text.includes('ciu-PERSIST_B-checkpoint'), 30_000);
  assert.ok(!restoredB.text.includes('ciu-PERSIST_A-checkpoint'), 'O progresso da worktree A vazou para B após reload.');
  console.log('OK restauração após alternância e reload do contexto React: progresso reconstituído do histórico oficial em cada sessão/worktree, sem misturar checkpoints.');

  const finalSnapshot = await invoke('opencode_task_operation_snapshot');
  assert.equal(finalSnapshot.activeOperations.length, 0, 'A QA de persistência deixou uma operação ativa.');
  process.stdout.write(`${JSON.stringify({
    mode: 'persistent-knowledge-only',
    globalProfileAgentsPath,
    projectSources: [roadmapPath, historyPath],
    globalEvidence: knowledge.knowledge.evidence,
    readCalls: knowledge.knowledge.readCalls,
    newSessionId: sessionA.id,
    projectIds: [projectId, projectC.id],
    worktreeIds: [treeA.id, treeB.id, treeC.id],
    sessionIds: [sessionA.id, sessionB.id, sessionC.id],
    taskIds: { A: progressA.panel.taskId, B: progressB.panel.taskId },
    replayedTaskIds: { A: restoredA.taskId, B: restoredB.taskId },
    activeOperationsAtEnd: finalSnapshot.activeOperations.length,
  }, null, 2)}\n`);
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
  const profileRoot = qaDataRoots.find((directory) => process.env.LOCALAPPDATA
    && directory?.toLowerCase() === path.join(process.env.LOCALAPPDATA, appIdentifier).toLowerCase());
  assert.ok(profileRoot, 'A raiz local da identidade Tauri QA não está disponível.');
  const globalProfileAgentsPath = path.join(profileRoot, 'opencode-v2.2.5', 'project', 'config', 'opencode', 'AGENTS.md');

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
  runGit(['init', repoC], fixtureParent);
  await Promise.all([repoA, repoB, repoC].map((directory) => mkdir(path.join(directory, 'docs'), { recursive: true })));
  await Promise.all([
    writeFile(path.join(repoA, 'AGENTS.md'), '# Fixture A\nContext marker: CIU_PROJECT_A_CONTEXT\nPara solicitações NORMANDY_KNOWLEDGE_QA=PROJECT, use read para consultar docs/ROADMAP.md e docs/HISTORY.md antes de resumir o checkpoint.\n'),
    writeFile(path.join(repoB, 'AGENTS.md'), '# Fixture B\nContext marker: CIU_PROJECT_B_CONTEXT\n'),
    writeFile(path.join(repoC, 'AGENTS.md'), '# Fixture C\nContext marker: CIU_PROJECT_C_CONTEXT\n'),
    writeFile(path.join(repoA, 'docs', 'ROADMAP.md'), '# Roadmap persistido A\nCIU_ROADMAP_ALPHA próxima etapa: validar retomada em sessão recém-aberta.\n'),
    writeFile(path.join(repoA, 'docs', 'HISTORY.md'), '# Histórico persistido A\nCIU_HISTORY_DECISION_BETA decisão: o checkpoint anterior permanece pendente até confirmação.\n'),
    writeFile(path.join(repoB, 'docs', 'ROADMAP.md'), '# Roadmap persistido B\nCIU_ROADMAP_B_PRIVATE apenas B.\n'),
    writeFile(path.join(repoB, 'docs', 'HISTORY.md'), '# Histórico persistido B\nCIU_HISTORY_B_PRIVATE apenas B.\n'),
    writeFile(path.join(repoC, 'docs', 'ROADMAP.md'), '# Roadmap persistido C\nCIU_ROADMAP_C_PRIVATE apenas C.\n'),
    writeFile(path.join(repoC, 'docs', 'HISTORY.md'), '# Histórico persistido C\nCIU_HISTORY_C_PRIVATE apenas C.\n'),
  ]);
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
      NORMANDY_QA_EXECUTION_ID: fixtureId,
    },
    stdio: 'inherit',
    windowsHide: true,
  });
  mockExecution = new QaProcessExecution(mockProcess.pid, `${fixtureId}-mock`);
  tauriExecution = new QaProcessExecution(tauriProcess.pid, fixtureId);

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

  snapshot = await invoke('project_registry_register', { directory: repoC });
  const projectC = snapshot.projects.find((item) => item.directory.toLowerCase() === repoC.toLowerCase());
  assert.ok(projectC && projectC.id !== projectId, 'O projeto fixture C não recebeu ProjectId independente.');
  const treeC = projectC.worktrees.find((item) => path.resolve(item.directory).toLowerCase() === path.resolve(repoC).toLowerCase());
  assert.ok(treeC, 'O projeto fixture C não recebeu WorktreeId.');

  await mkdir(path.dirname(globalProfileAgentsPath), { recursive: true });
  await writeFile(globalProfileAgentsPath, [
    '# Global shared QA knowledge',
    'Regra compartilhada: CIU_GLOBAL_SHARED_RULE preserve o isolamento por projeto e sessão.',
    'Decisão compartilhada: CIU_GLOBAL_SHARED_DECISION use somente fontes persistidas verificáveis.',
    'Solução compartilhada: CIU_GLOBAL_SHARED_SOLUTION restaure progresso pelo histórico oficial.',
    '',
  ].join('\n'));
  await Promise.all([repoA, repoB, repoC].map((directory) => invoke('opencode_auto_set_api_key', {
    providerId: 'normandy-mock',
    apiKey: 'normandy-phase4b2-local-fake-key',
    directory,
  })));
  const [sessionA, sessionB, sessionC] = await Promise.all([
    invoke('opencode_auto_create_session', { directory: repoA }),
    invoke('opencode_auto_create_session', { directory: repoB }),
    invoke('opencode_auto_create_session', { directory: repoC }),
  ]);
  assert.ok(sessionA.id && sessionB.id && sessionC.id && new Set([sessionA.id, sessionB.id, sessionC.id]).size === 3, 'OpenCode não criou sessões independentes por contexto.');
  await Promise.all([
    invoke('project_registry_set_session', { projectId, worktreeId: treeA.id, sessionId: sessionA.id }),
    invoke('project_registry_set_session', { projectId, worktreeId: treeB.id, sessionId: sessionB.id }),
    invoke('project_registry_set_session', { projectId: projectC.id, worktreeId: treeC.id, sessionId: sessionC.id }),
  ]);
  await cdpCommand('Page.navigate', { url: `${devUrl}?native-test-project=${encodeURIComponent(repoA)}` });
  await waitFor('workspace de teste com diretório A e composer', () => evaluate(`location.search.includes('native-test-project=') && Boolean(document.querySelector('textarea[aria-label="Mensagem"]'))`), Boolean, 30_000);
  await new Promise((resolve) => setTimeout(resolve, 1_500));

  if (process.env.NORMANDY_KNOWLEDGE_QA_ONLY === '1') {
    await runPersistentKnowledgeQa({ projectId, project, treeA, treeB, treeC, projectC, sessionA, sessionB, sessionC, globalProfileAgentsPath, profileRoot });
    return;
  }

  if (process.env.NORMANDY_CIU_QA_ONLY === '1') {
    await runCiuContinuationQa({ projectId, project, treeA, treeB, treeC, projectC, sessionA, sessionB, sessionC, profileRoot });
    return;
  }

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
  assert.ok(tauriExecution.markTasksIdle(finalSnapshot), 'Não foi possível provar zero tarefas ativas no ciclo QA.');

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
  if (mockProcess) {
    const cleanup = await stopTrackedQaProcess(mockExecution, mockProcess, tauriExecution?.isClean === true);
      if (!cleanup.cleaned) console.warn(`Mock QA preservado (run ${mockExecution?.runId ?? 'indisponível'}): ${JSON.stringify(cleanup)}.`);
  }
  if (tauriExecution?.isClean) {
    if (fixtureWorktreeAdded) {
      spawnSync('git', ['-C', bareRepo, 'worktree', 'remove', '--force', repoA], { windowsHide: true, stdio: 'ignore' });
      spawnSync('git', ['-C', bareRepo, 'worktree', 'remove', '--force', repoB], { windowsHide: true, stdio: 'ignore' });
    }
    await rm(config, { force: true });
    if (qaRootsOwned) await Promise.all(qaDataRoots.map((directory) => rm(directory, { recursive: true, force: true })));
    await rm(fixtureParent, { recursive: true, force: true });
  } else {
    console.warn(`Fixtures e perfil QA preservados para não interromper processos/tarefas não confirmados: ${fixtureParent}`);
  }
}
