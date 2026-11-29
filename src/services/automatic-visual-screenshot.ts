import type { ChatAttachment, ChatMessage, ProjectDevServerInfo, ProjectLocalhostCandidate } from '../types';
import { projectEnvironment, projectLocalhostSelectionFor } from './project-environment';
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
      throw new Error('Não foi possível consultar todos os listeners desta worktree; a captura foi bloqueada e nenhum processo será iniciado ou reiniciado automaticamente.');
    }
    throw new Error('Nenhum frontend localhost verificado foi encontrado nesta worktree. Inicie o servidor manualmente e tente novamente; a captura não iniciará nem reiniciará processos.');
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

export function attachScreenshotToAssistantResponse(
  messages: readonly ChatMessage[],
  sessionId: string,
  requestId: string,
  attachment: ChatAttachment,
  correlatedResponse: ChatMessage | null,
): ChatMessage[] {
  const validResponse = correlatedResponse?.role === 'assistant'
    && correlatedResponse.sessionId === sessionId
    && correlatedResponse.requestId === requestId
    ? correlatedResponse
    : null;
  if (correlatedResponse && !validResponse) return [...messages];
  const targetIndex = validResponse
    ? messages.findIndex((message) => message.role === 'assistant'
      && message.sessionId === sessionId && message.id === validResponse.id)
    : messages.findIndex((message) => message.role === 'assistant'
      && message.sessionId === sessionId
      && (message.requestId === requestId || message.id === requestId));
  const target = targetIndex >= 0 ? messages[targetIndex] : validResponse;
  if (!target) return [...messages];

  const nextTarget: ChatMessage = {
    ...target,
    attachments: [...(target.attachments ?? []).filter((item) => item.id !== attachment.id), attachment],
  };
  if (targetIndex < 0) return [...messages, nextTarget];
  return messages.map((message, index) => index === targetIndex ? nextTarget : message);
}
