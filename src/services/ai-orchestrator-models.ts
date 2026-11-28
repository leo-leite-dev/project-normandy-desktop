import type { Provider, ModelSelection } from './opencode';
import type { WorkspaceContext } from './workspace-state';

export interface OrchestratorModelAssignments {
  supervisor: ModelSelection | null;
  executor: ModelSelection | null;
  supervisorSessionId: string | null;
}

const STORAGE_PREFIX = 'normandy.ai-orchestrator.models.v1:';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseOrchestratorModelAssignments(value: unknown): OrchestratorModelAssignments {
  if (!isRecord(value)) throw new Error('A configuração de modelos do Orchestrator está inválida.');
  const parseSelection = (role: 'supervisor' | 'executor'): ModelSelection | null => {
    const selection = value[role];
    if (selection === null) return null;
    if (!isRecord(selection) || typeof selection.providerID !== 'string' || !selection.providerID.trim()
      || selection.providerID.length > 160 || typeof selection.modelID !== 'string' || !selection.modelID.trim()
      || selection.modelID.length > 200
      || !(selection.variant === undefined || selection.variant === null
        || (typeof selection.variant === 'string' && selection.variant.length > 160))) {
      throw new Error(`A seleção de modelo do papel ${role} está inválida.`);
    }
    return {
      providerID: selection.providerID,
      modelID: selection.modelID,
      ...(typeof selection.variant === 'string' && selection.variant ? { variant: selection.variant } : {}),
    };
  };
  const supervisorSessionId = value.supervisorSessionId;
  if (!(supervisorSessionId === undefined || supervisorSessionId === null || (typeof supervisorSessionId === 'string'
    && /^[A-Za-z0-9_-]{1,256}$/.test(supervisorSessionId)))) {
    throw new Error('A sessão isolada do GPT Supervisor está inválida.');
  }
  return {
    supervisor: parseSelection('supervisor'),
    executor: parseSelection('executor'),
    supervisorSessionId: typeof supervisorSessionId === 'string' ? supervisorSessionId : null,
  };
}

export function validateOrchestratorModelSelection(
  selection: ModelSelection | null,
  providers: readonly Provider[],
  connectedProviderIds: readonly string[],
  role: 'supervisor' | 'executor',
): ModelSelection {
  if (!selection) throw new Error(`Selecione explicitamente o provedor e o modelo do papel ${role}.`);
  const provider = providers.find((item) => item.id === selection.providerID);
  const model = provider?.models?.[selection.modelID];
  if (!provider || !model || !connectedProviderIds.includes(provider.id)) {
    throw new Error(`O modelo ${selection.providerID}/${selection.modelID} não está configurado e conectado para ${role}.`);
  }
  if (model.capabilities?.input?.text !== true || model.capabilities?.output?.text !== true) {
    throw new Error(`O modelo ${selection.providerID}/${selection.modelID} não confirma entrada e saída de texto para ${role}.`);
  }
  if (selection.variant && !Object.prototype.hasOwnProperty.call(model.variants ?? {}, selection.variant)) {
    throw new Error(`A variante selecionada não está disponível para ${role}.`);
  }
  return { ...selection };
}

function storageKey(context: WorkspaceContext, sessionId: string): string | null {
  if (context.instance !== 'project' || !context.projectId || !context.worktreeId || !sessionId.trim()) return null;
  return `${STORAGE_PREFIX}${context.projectId}:${context.worktreeId}:${sessionId}`;
}

export function loadOrchestratorModelAssignments(context: WorkspaceContext, sessionId: string): OrchestratorModelAssignments {
  const key = storageKey(context, sessionId);
  if (!key || typeof localStorage === 'undefined') return { supervisor: null, executor: null, supervisorSessionId: null };
  const raw = localStorage.getItem(key);
  if (raw === null) return { supervisor: null, executor: null, supervisorSessionId: null };
  try {
    return parseOrchestratorModelAssignments(JSON.parse(raw));
  } catch {
    localStorage.removeItem(key);
    return { supervisor: null, executor: null, supervisorSessionId: null };
  }
}

export function saveOrchestratorModelAssignments(
  context: WorkspaceContext,
  sessionId: string,
  assignments: OrchestratorModelAssignments,
): void {
  const key = storageKey(context, sessionId);
  if (!key) throw new Error('A configuração do Orchestrator exige uma sessão de projeto/worktree registrada.');
  const validated = parseOrchestratorModelAssignments(assignments);
  localStorage.setItem(key, JSON.stringify(validated));
}
