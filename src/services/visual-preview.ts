import type { ProjectDevServerInfo } from '../types';

/** Renderer-local guard: a persisted preview is visible only for the exact project/session task token. */
export const VISUAL_PREVIEW_SCREENSHOT_RETRY_EVENT = 'normandy:retry-visual-preview-screenshot';

export interface VisualPreviewScreenshotRetryRequest {
  previewId: string;
  route: string;
  interactiveAuth: boolean;
  resolve: (preview: import('../types').VisualPreviewRecord) => void;
  reject: (error: Error) => void;
}

export type VisualLoopbackPromptOrigin = { kind: 'none' } | { kind: 'selected'; origin: string } | { kind: 'ambiguous' };

export function visualLoopbackOriginFromPrompt(text: string): VisualLoopbackPromptOrigin {
  const candidates = [...text.matchAll(/(?:https?:\/\/)?(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d{1,5})?(?:\/[^\s"'<>]*)?/giu)];
  const origins = new Map<string, string>();
  for (const match of candidates) {
    const raw = match[0]?.replace(/[),.;]+$/u, '');
    if (!raw) continue;
    try {
      const url = new URL(/^https?:\/\//iu.test(raw) ? raw : `http://${raw}`);
      const host = url.hostname.toLocaleLowerCase();
      if (!['localhost', '[::1]'].includes(host) && !/^127(?:\.\d{1,3}){3}$/u.test(host)) continue;
      if (url.username || url.password || url.hash) continue;
      const port = url.port || (url.protocol === 'https:' ? '443' : '80');
      origins.set(`${url.protocol}//loopback:${port}`, url.origin);
    } catch { /* Trechos que parecem URL mas são inválidos não selecionam outro servidor. */ }
  }
  if (origins.size > 1) return { kind: 'ambiguous' };
  const origin = origins.values().next().value as string | undefined;
  return origin ? { kind: 'selected', origin } : { kind: 'none' };
}

export function requestVisualPreviewScreenshotRetry(previewId: string, route: string, interactiveAuth: boolean): Promise<import('../types').VisualPreviewRecord> {
  return new Promise((resolve, reject) => {
    const event = new CustomEvent<VisualPreviewScreenshotRetryRequest>(VISUAL_PREVIEW_SCREENSHOT_RETRY_EVENT, {
      detail: { previewId, route, interactiveAuth, resolve, reject },
      cancelable: true,
    });
    window.dispatchEvent(event);
    if (!event.defaultPrevented) reject(new Error('A captura novamente requer a prévia do projeto aberta.'));
  });
}

export function isCurrentVisualPreviewContext(storedContext: string | null, expectedContext: string): boolean {
  return storedContext !== null && storedContext === expectedContext;
}

/** Legacy staging remains readable but is not used by the direct-edit visual mode. */
export function requiresVisualPreview(_mode: import('../types').ChatWorkMode): boolean {
  return false;
}

export function requestTextForWorkMode(mode: import('../types').ChatWorkMode, visibleText: string): string {
  if (mode === 'visual') return `MODO MUDAR VISUAL: implemente diretamente na worktree de desenvolvimento atualmente selecionada. Use o servidor local/Vite com HMR para validar visualmente quando disponível. Identifique a página e as rotas inspecionando a solicitação e a estrutura/roteador do projeto; para páginas dinâmicas, use uma URL concreta válida quando estiver disponível. Não crie staging nem aguarde aprovação para editar os arquivos. Preserve a seleção de modelo e considere cada imagem ou Asset anexado de acordo com a solicitação e o papel indicado para esse anexo; use como referência visual os que não forem solicitados como assets reais do projeto.\n\nSolicitação: ${visibleText}`;
  if (mode === 'visual_analysis') return `MODO ANALISAR VISUAL: responda no chat analisando os pixels das imagens anexadas. Não implemente alterações, não modifique arquivos e não execute comandos ou ferramentas; limite-se a descrever, comparar e responder à pergunta do usuário.\n\nSolicitação do usuário: ${visibleText}`;
  return visibleText;
}

export function visualDevelopmentContext(
  worktreePath: string,
  projectDirectory: string,
  server: ProjectDevServerInfo,
  route: string,
): string {
  let base: URL | null = null;
  let target: URL | null = null;
  try {
    base = server.url ? new URL(server.url) : null;
    target = route.startsWith('http://') || route.startsWith('https://')
      ? new URL(route)
      : base ? new URL(route, base) : null;
  } catch { /* A rota inválida não deve impedir a implementação. */ }
  const selectedUrl = target && base && target.origin === base.origin
    ? `${target.origin}${target.pathname}`
    : `${base?.origin ?? server.url ?? '(indisponível)'}${route.split('?', 1)[0]}`;
  const originEvidence = server.verifiedForWorktree
    ? 'a Normandy associou a origem a um processo desta worktree'
    : 'frontend localhost validado e selecionado manualmente; associação do processo à worktree não comprovada';
  return [
    'CONTEXTO AUTOMÁTICO DO AMBIENTE MUDAR VISUAL:',
    `- Worktree ativa: ${worktreePath}`,
    `- Diretório do projeto selecionado: ${projectDirectory}`,
    `- Servidor frontend selecionado: ${selectedUrl} (${originEvidence}).`,
    `- Página/rota alvo: ${selectedUrl}`,
    'Edite os arquivos deste projeto para que o HMR atualize esse servidor. Reutilize exatamente essa origem; não inicie nem escolha outro servidor ou porta. Valide a rota alvo no servidor selecionado e só declare a validação visual se realmente a observar. O status HTTP consultado pelo Ambiente do Projeto pode corresponder apenas à rota raiz; a captura verifica a rota alvo.',
  ].join('\n');
}

export function visualPageTargetIsClear(text: string): boolean {
  if (/(?:^|\s)\/(?:[\p{L}\p{N}_/-]+)?(?:\?[^\s]*)?/u.test(text)) return true;
  const pageName = /\b(?:página|pagina|rota|tela)\s+(?:(?:de|do|da|dos|das|no|na)\s+)?([\p{L}\p{N}_-]+)/iu.exec(text)?.[1]?.toLocaleLowerCase('pt-BR');
  if (pageName && !['atual', 'essa', 'esta', 'aquela', 'indicada', 'mencionada', 'referida', 'que', 'aberta', 'aberto', 'projeto', 'site', 'app'].includes(pageName)) return true;
  return /\b(?:homepage|landing\s+page|dashboard|login\s+page|checkout\s+page)\b/iu.test(text);
}

function concreteLoopbackRoute(text: string): string | null {
  const candidate = /https?:\/\/[^\s<>"']+/iu.exec(text)?.[0]?.replace(/[),.;]+$/u, '');
  if (!candidate) return null;
  try {
    const url = new URL(candidate);
    const host = url.hostname.toLocaleLowerCase();
    if (!['localhost', '[::1]'].includes(host) && !/^127(?:\.\d{1,3}){3}$/u.test(host)) return null;
    return `${url.pathname}${url.search}`;
  } catch { return null; }
}

export function visualScreenshotRoute(text: string): string {
  const concreteRoute = concreteLoopbackRoute(text);
  if (concreteRoute) return concreteRoute;
  const explicit = /(?:^|\s)(\/(?:[\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*)?)(?=\s|$)/u.exec(text)?.[1];
  if (explicit) return explicit;
  const namedPage = /\b(?:página|pagina|tela|rota)\s+(?:(?:de|do|da|dos|das|para|na|no)\s+)?([\p{L}\p{N}_-]+(?:\s+[\p{L}\p{N}_-]+){0,4})/iu.exec(text)?.[1]?.trim();
  if (namedPage && !/^(?:atual|essa|esta|aquela|indicada|mencionada|referida|aberta|que está aberta|projeto|site|app)$/iu.test(namedPage)) {
    return `/${namedPage.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR').replace(/\s+/g, '-')}`;
  }
  const descriptiveTarget = /\b(?:para|em|na|no|sobre)\s+(?:página|pagina|tela|rota)\s+([\p{L}\p{N}_-]+(?:\s+[\p{L}\p{N}_-]+){0,4})/iu.exec(text)?.[1]?.trim();
  if (descriptiveTarget) return `/${descriptiveTarget.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR').replace(/\s+/g, '-')}`;
  return '/';
}

export function visualRouteNeedsConcreteUrl(text: string): boolean {
  const dynamic = /(?:\[[\p{L}\p{N}_-]+\]|\{[\p{L}\p{N}_-]+\}|:[\p{L}_][\p{L}\p{N}_-]*|<[^>]+>)/u.test(text);
  const hasConcreteTarget = concreteLoopbackRoute(text) !== null
    || /(?:^|\s)\/(?:[\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*)?(?=\s|$)/u.test(text)
    || /\b(?:página|pagina|tela|rota)\s+(?:(?:de|do|da|dos|das|para|na|no)\s+)?[\p{L}\p{N}_-]+/iu.test(text);
  return dynamic || !hasConcreteTarget;
}

export function visualScreenshotPage(text: string): string {
  const route = visualScreenshotRoute(text);
  const path = route.split('?', 1)[0] ?? route;
  const name = path.split('/').filter(Boolean).at(-1) ?? 'pagina-atual';
  return name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'pagina-atual';
}

export function visualScreenshotDate(date = new Date()): string {
  return date.toISOString().slice(0, 19).replaceAll(':', '-');
}

export function visualTargetRouteError(route: string): string | null {
  const value = route.trim();
  if (!value) return 'Informe a rota exata que devo alterar, por exemplo /login ou /dj/painel/salas/abc123.';
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\') || /[\u0000-\u001f\u007f?# ]/.test(value)
    || value.length > 2_048 || /%(?:2e|2f|5c)/i.test(value)
    || value.split('/').some((segment) => segment === '.' || segment === '..')
    || /(?:\[[\p{L}\p{N}_-]+\]|\{[\p{L}\p{N}_-]+\}|:[\p{L}_][\p{L}\p{N}_-]*|<[^>]+>)/u.test(value)) {
    return 'Informe um caminho concreto iniciado por /, sem domínio, porta, query, fragmento ou parâmetros dinâmicos.';
  }
  return null;
}

export function visualPreviewAssistantReply(
  preview: import('../types').VisualPreviewRecord,
  sessionId: string | null,
  time: string,
  timestamp: number,
): import('../types').ChatMessage | null {
  if (!preview.responseText.trim()) return null;
  return {
    id: preview.assistantMessageId ?? `visual-preview-reply-${preview.previewId}`,
    sessionId: sessionId ?? undefined,
    role: 'assistant',
    text: preview.responseText,
    time,
    timestamp,
    final: true,
  };
}

export function visualTaskAttachments(
  incoming: readonly import('../types').ChatAttachment[],
  previousReferences: readonly import('../types').ChatAttachment[],
  continueCurrentTask: boolean,
): import('../types').ChatAttachment[] {
  if (!continueCurrentTask) return [...incoming];
  const byIdentity = new Map<string, import('../types').ChatAttachment>();
  for (const attachment of previousReferences) byIdentity.set(attachment.assetId ?? attachment.id, attachment);
  for (const attachment of incoming) byIdentity.set(attachment.assetId ?? attachment.id, attachment);
  return [...byIdentity.values()];
}

export function visualPreviewActivity(
  sessionId: string,
  submissionId: string,
  status: import('../types').SessionActivity['status'],
  title: string,
  detail: string,
  timestamp = Date.now(),
): import('../types').SessionActivity {
  return {
    id: `visual-preview-${submissionId}`,
    sessionId,
    kind: 'operation',
    status,
    title,
    detail,
    timestamp,
    updatedAt: timestamp,
  };
}

export function upsertVisualPreviewActivity(
  activities: readonly import('../types').SessionActivity[],
  activity: import('../types').SessionActivity,
): import('../types').SessionActivity[] {
  const existing = activities.find((item) => item.id === activity.id);
  const updated = { ...activity, timestamp: existing?.timestamp ?? activity.timestamp };
  return existing
    ? activities.map((item) => item.id === activity.id ? updated : item)
    : [...activities, updated].sort((left, right) => left.timestamp - right.timestamp);
}

/** Prevents a chat message from bypassing the explicit approval button for a pending visual diff. */
export function isApprovalBypassRequest(text: string): boolean {
  const approval = /\b(?:aplicar|aplique|apliquei|aprovar|aprovo|aceitar|aceito)\b/iu;
  const reviewedVersion = /\b(?:prévia|previa|mudanças visuais|mudancas visuais|alterações visuais|alteracoes visuais|versão aprovada|versao aprovada)\b/iu;
  return approval.test(text) && reviewedVersion.test(text);
}
