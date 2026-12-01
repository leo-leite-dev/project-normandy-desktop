import type { OpenCodeSession } from '../types';
import type { ModelSelection, ProviderCatalogSnapshot } from './opencode';
import type { MobileBridgeCatalogTargetInput } from './mobile-bridge';

export interface MobileCatalogWorktreeInput {
  projectId: string;
  worktreeId: string;
  directory: string;
  projectLabel: string;
  worktreeLabel: string;
  sessions: readonly OpenCodeSession[];
  modelBySession: Readonly<Record<string, ModelSelection | undefined>>;
  defaultModel: ModelSelection | null;
  providers: ProviderCatalogSnapshot | null;
  providerCatalogFailed: boolean;
}

export type MobileModelCatalogDiagnosticState =
  | 'provider_query_failed'
  | 'no_connected_provider'
  | 'no_connected_text_model'
  | 'models_available';

export interface MobileModelCatalogDiagnostic {
  projectLabel: string;
  worktreeLabel: string;
  state: MobileModelCatalogDiagnosticState;
  connectedProviderCount: number;
  connectedTextModelCount: number;
  gpt6LunaMediumAvailable: boolean;
}

export interface MobileCatalogModelOptionInput {
  projectId: string;
  worktreeId: string;
  providerId: string;
  providerLabel: string;
  modelId: string;
  modelLabel: string;
  variants: string[];
}

const MAX_CATALOG_TARGETS = 2_000;
const MAX_LABEL_BYTES = 160;
const MAX_IDENTIFIER_LENGTH = 128;

function validCatalogId(value: string): boolean {
  return value.length > 0 && value.length <= MAX_IDENTIFIER_LENGTH && /^[A-Za-z0-9_-]+$/.test(value);
}

function validModelValue(value: string | undefined): boolean {
  return value !== undefined
    && value.trim().length > 0
    && new TextEncoder().encode(value).length <= MAX_LABEL_BYTES
    && !/[\u0000-\u001f\u007f]/.test(value);
}

function displayLabel(value: string, fallback: string): string {
  const normalized = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim() || fallback;
  let result = '';
  let bytes = 0;
  for (const character of normalized) {
    const codePoint = character.codePointAt(0) ?? 0;
    const size = codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
    if (bytes + size > MAX_LABEL_BYTES) break;
    result += character;
    bytes += size;
  }
  return result.trim() || fallback;
}

export function buildMobileCatalogTargets(
  worktrees: readonly MobileCatalogWorktreeInput[],
): MobileBridgeCatalogTargetInput[] {
  const targets: MobileBridgeCatalogTargetInput[] = [];
  const seen = new Set<string>();

  for (const worktree of worktrees) {
    if (targets.length >= MAX_CATALOG_TARGETS) return targets;
    if (![worktree.projectId, worktree.worktreeId].every(validCatalogId)
      || worktree.directory.trim().length === 0
      || new TextEncoder().encode(worktree.directory).length > 32 * 1024
      || /[\u0000-\u001f\u007f]/.test(worktree.directory)) continue;

    const projectLabel = displayLabel(worktree.projectLabel, worktree.projectId);
    const worktreeLabel = displayLabel(worktree.worktreeLabel, worktree.worktreeId);
    targets.push({
      instance: 'project',
      projectId: worktree.projectId,
      worktreeId: worktree.worktreeId,
      sessionId: null,
      projectLabel,
      worktreeLabel,
      sessionTitle: null,
      modelProviderId: null,
      modelId: null,
      modelVariant: null,
      modelLabel: null,
      directory: worktree.directory,
      providerReady: false,
    });

    for (const session of worktree.sessions) {
      if (targets.length >= MAX_CATALOG_TARGETS) return targets;
      if (!validCatalogId(session.id)) continue;
      const key = JSON.stringify([worktree.projectId, worktree.worktreeId, session.id]);
      if (seen.has(key)) continue;
      seen.add(key);

      const proposedModel = worktree.modelBySession[session.id] ?? worktree.defaultModel;
      const model = proposedModel
        && validModelValue(proposedModel.providerID)
        && validModelValue(proposedModel.modelID)
        && (proposedModel.variant === undefined || validModelValue(proposedModel.variant))
        ? proposedModel
        : null;
      const variant = model?.variant === 'default' ? undefined : model?.variant;
      const provider = model && worktree.providers
        ? worktree.providers.catalog.all.find((item) => item.id === model.providerID)
        : undefined;
      const modelDetails = model ? provider?.models?.[model.modelID] : undefined;
      const modelReady = Boolean(model
        && worktree.providers
        && provider
        && worktree.providers?.catalog.connected.includes(model.providerID)
        && modelDetails?.capabilities?.input?.text === true
        && modelDetails?.capabilities?.output?.text === true
        && (!variant || Object.prototype.hasOwnProperty.call(modelDetails.variants ?? {}, variant)));

      targets.push({
        instance: 'project',
        projectId: worktree.projectId,
        worktreeId: worktree.worktreeId,
        sessionId: session.id,
        projectLabel,
        worktreeLabel,
        sessionTitle: displayLabel(session.title, session.id),
        modelProviderId: model?.providerID ?? null,
        modelId: model?.modelID ?? null,
        modelVariant: variant ?? null,
        modelLabel: model ? displayLabel(`${model.providerID}/${model.modelID}${variant ? ` · ${variant}` : ''}`, model.modelID) : null,
        directory: worktree.directory,
        providerReady: modelReady,
      });
    }
  }

  return targets;
}

export function buildMobileCatalogModelOptions(
  worktrees: readonly MobileCatalogWorktreeInput[],
): MobileCatalogModelOptionInput[] {
  const options: MobileCatalogModelOptionInput[] = [];
  const seen = new Set<string>();
  for (const worktree of worktrees) {
    if (!worktree.providers || worktree.providerCatalogFailed) continue;
    const connected = new Set(worktree.providers.catalog.connected);
    for (const provider of worktree.providers.catalog.all) {
      if (!connected.has(provider.id) || !validModelValue(provider.id)) continue;
      for (const [modelId, model] of Object.entries(provider.models ?? {})) {
        if (!validModelValue(modelId) || model.capabilities?.input?.text !== true
          || model.capabilities.output?.text !== true) continue;
        const key = JSON.stringify([worktree.projectId, worktree.worktreeId, provider.id, modelId]);
        if (seen.has(key)) continue;
        const variants = Object.keys(model.variants ?? {}).filter((variant) => variant !== 'default' && validModelValue(variant)).slice(0, 100);
        options.push({
          projectId: worktree.projectId,
          worktreeId: worktree.worktreeId,
          providerId: provider.id,
          providerLabel: displayLabel(provider.name ?? provider.id, provider.id),
          modelId,
          modelLabel: displayLabel(model.name ?? modelId, modelId),
          variants,
        });
        seen.add(key);
        if (options.length >= MAX_CATALOG_TARGETS * 4) return options;
      }
    }
  }
  return options;
}

export function diagnoseMobileModelCatalog(
  worktree: MobileCatalogWorktreeInput,
  connectedTextModels: readonly MobileCatalogModelOptionInput[],
): MobileModelCatalogDiagnostic {
  const matchingModels = connectedTextModels.filter((model) => model.projectId === worktree.projectId
    && model.worktreeId === worktree.worktreeId);
  const connectedProviderCount = worktree.providers?.catalog.connected.length ?? 0;
  const state: MobileModelCatalogDiagnosticState = worktree.providerCatalogFailed || !worktree.providers
    ? 'provider_query_failed'
    : connectedProviderCount === 0
      ? 'no_connected_provider'
      : matchingModels.length === 0
        ? 'no_connected_text_model'
        : 'models_available';
  return {
    projectLabel: worktree.projectLabel,
    worktreeLabel: worktree.worktreeLabel,
    state,
    connectedProviderCount,
    connectedTextModelCount: matchingModels.length,
    gpt6LunaMediumAvailable: matchingModels.some((model) => model.modelLabel.trim().toLocaleLowerCase('en-US') === 'gpt-6 luna'
      && model.variants.includes('medium')),
  };
}
