import type { ProjectDevServerInfo, ProjectLocalhostCandidate } from '../types';
import { projectEnvironment, projectLocalhostSelectionFor, rememberProjectLocalhostSelection } from './project-environment';
import { visualLoopbackOriginFromPrompt, visualPageTargetIsClear, visualScreenshotRoute } from './visual-preview';

export interface AutomaticVisualScreenshot {
  filename: string;
  projectRelativePath: string;
  worktreeDirectory: string;
  url: string;
  route: string;
}

function loopbackOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase();
    const loopback = hostname === 'localhost' || hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(hostname);
    if (!loopback || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function addEligibleServer(targets: Map<string, string>, server: ProjectDevServerInfo | ProjectLocalhostCandidate | null): void {
  if (!server || !server.verifiedForWorktree || !server.url) return;
  const state = 'state' in server ? server.state : 'connected';
  const httpStatus = server.httpStatus;
  if (!['running', 'connected'].includes(state) || (httpStatus !== null && (httpStatus < 200 || httpStatus >= 400))) return;
  const origin = loopbackOrigin(server.url);
  if (origin) targets.set(origin, origin);
}

function screenshotRoute(prompt: string, url: string): string {
  const route = visualPageTargetIsClear(prompt)
    ? visualScreenshotRoute(prompt)
    : new URL(url).pathname || '/';
  return route;
}

function screenshotScene(route: string): string {
  const segment = route.split('/').filter(Boolean).at(-1) ?? 'pagina-atual';
  const scene = segment.toLocaleLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48).replace(/-$/g, '');
  return scene || 'pagina-atual';
}

export async function captureAutomaticVisualScreenshot(
  directory: string,
  prompt: string,
  requestId: string,
): Promise<AutomaticVisualScreenshot> {
  if (!directory || directory.length > 32_768 || !requestId || requestId.length > 512) {
    throw new Error('O projeto ou a requisição não pôde ser associado à captura automática.');
  }
  const snapshot = await projectEnvironment.worktrees(directory);
  const worktree = snapshot.worktrees.find((item) => item.current && !item.locked && !item.prunable);
  if (!worktree || !worktree.projectDirectoryAvailable) {
    throw new Error('A worktree ativa não pôde ser identificada para a captura automática.');
  }

  const promptOrigin = visualLoopbackOriginFromPrompt(prompt);
  if (promptOrigin.kind === 'ambiguous') {
    throw new Error('A solicitação mencionou mais de uma origem localhost; a captura automática não escolheu um servidor arbitrariamente.');
  }

  const applicationOrigin = loopbackOrigin(window.location.origin);
  const [serverResult, candidateResult] = await Promise.allSettled([
    projectEnvironment.devServerStatus(worktree.path, applicationOrigin),
    projectEnvironment.localhostCandidates(worktree.path, applicationOrigin),
  ]);
  const eligibleServers = new Map<string, string>();
  if (serverResult.status === 'fulfilled') addEligibleServer(eligibleServers, serverResult.value);
  if (candidateResult.status === 'fulfilled') {
    candidateResult.value.forEach((candidate) => addEligibleServer(eligibleServers, candidate));
  }

  let selectedOrigin = promptOrigin.kind === 'selected' ? promptOrigin.origin : null;
  const remembered = projectLocalhostSelectionFor(worktree.path);
  if (!selectedOrigin && remembered?.url) {
    const rememberedOrigin = loopbackOrigin(remembered.url);
    if (rememberedOrigin) {
      try {
        const checked = await projectEnvironment.connectLocalhost(worktree.path, remembered.url);
        if (['connected', 'running'].includes(checked.state) && checked.httpStatus !== null
          && checked.httpStatus >= 200 && checked.httpStatus < 400) {
          const rememberedOrigin = loopbackOrigin(checked.url ?? remembered.url);
          if (rememberedOrigin) {
            selectedOrigin = rememberedOrigin;
            eligibleServers.set(rememberedOrigin, rememberedOrigin);
          }
        }
      } catch { /* A seleção salva pode estar desatualizada; candidatos verificados continuam elegíveis. */ }
    }
  }

  if (selectedOrigin && !eligibleServers.has(selectedOrigin) && promptOrigin.kind === 'selected') {
    try {
      const checked = await projectEnvironment.connectLocalhost(worktree.path, selectedOrigin);
      if (['connected', 'running'].includes(checked.state) && checked.httpStatus !== null
        && checked.httpStatus >= 200 && checked.httpStatus < 400) {
        eligibleServers.set(selectedOrigin, selectedOrigin);
      }
    } catch { /* A URL do pedido não responde como frontend local confirmado. */ }
  }

  if (!selectedOrigin) {
    if (eligibleServers.size > 1) {
      throw new Error('Há vários servidores localhost confirmados e nenhuma seleção salva para esta worktree; a captura foi bloqueada para evitar a cena errada.');
    }
    selectedOrigin = eligibleServers.keys().next().value ?? null;
  }

  if (!selectedOrigin) {
    if (serverResult.status !== 'fulfilled' || candidateResult.status !== 'fulfilled') {
      throw new Error('Não foi possível consultar todos os listeners desta worktree; a captura foi bloqueada para evitar iniciar um servidor duplicado.');
    }
    const scripts = await projectEnvironment.devScripts(worktree.path);
    if (scripts.scripts.length === 0) {
      throw new Error('Nenhum frontend ativo foi confirmado e a worktree não declara um comando de inicialização conhecido; nenhum serviço foi iniciado.');
    }
    const preferred = scripts.scripts.find((script) => script.name === 'dev' || script.name === 'start:dev');
    const script = preferred ?? (scripts.scripts.length === 1 ? scripts.scripts[0] : null);
    if (!script) {
      throw new Error('Nenhum frontend ativo foi confirmado e há vários comandos possíveis; selecione o servidor ou o comando do projeto antes de iniciar.');
    }

    const started = await projectEnvironment.startDevServer(worktree.path, script.name);
    const deadline = Date.now() + 60_000;
    let ready: ProjectDevServerInfo | null = null;
    while (Date.now() < deadline) {
      const status = await projectEnvironment.devServerStatus(worktree.path);
      if (status.verifiedForWorktree && status.url && ['running', 'connected'].includes(status.state)
        && status.httpStatus !== null && status.httpStatus >= 200 && status.httpStatus < 400) {
        ready = status;
        break;
      }
      if (status.state === 'failed' || started.state === 'failed') {
        throw new Error(status.error ?? started.error ?? `O comando ${script.name} não iniciou um frontend válido.`);
      }
      await new Promise((resolve) => window.setTimeout(resolve, 500));
    }
    if (!ready?.url) {
      throw new Error(`O comando ${script.name} não confirmou um frontend localhost para esta worktree em 60 segundos.`);
    }
    const readyOrigin = loopbackOrigin(ready.url);
    if (!readyOrigin) throw new Error('O servidor iniciado não informou uma origem localhost segura.');
    selectedOrigin = readyOrigin;
    eligibleServers.set(readyOrigin, readyOrigin);
    rememberProjectLocalhostSelection(worktree.path, ready);
  }
  if (!selectedOrigin || !eligibleServers.has(selectedOrigin)) {
    throw new Error('A origem localhost da solicitação não corresponde a um servidor confirmado para esta worktree.');
  }

  const route = screenshotRoute(prompt, selectedOrigin);
  const filename = await projectEnvironment.captureManualScreenshot(worktree.path, selectedOrigin, route, true, false, 1_200);
  window.dispatchEvent(new CustomEvent('normandy:project-screenshots-updated', { detail: worktree.path }));
  return { filename, projectRelativePath: `${screenshotScene(route)}/${filename}`, worktreeDirectory: worktree.path, url: selectedOrigin, route };
}

export function automaticScreenshotRequestKey(projectId: string, sessionId: string, requestId: string): string {
  return `normandy:auto-visual-screenshot:${projectId}:${sessionId}:${requestId}`;
}
