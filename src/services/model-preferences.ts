import type { ModelSelection } from './opencode';

export function projectDefaultModel(explicitWorkspaceModel: ModelSelection | null | undefined): ModelSelection | null {
  return explicitWorkspaceModel ? { ...explicitWorkspaceModel } : null;
}

export function resolveProjectModelPreference(
  preferred: ModelSelection | null | undefined,
  configuredDefault: ModelSelection | null | undefined,
  configuredProviders: readonly { id: string; models?: Record<string, unknown> }[],
): ModelSelection | null {
  const hasConfiguredModel = (selection: ModelSelection | null | undefined): selection is ModelSelection => Boolean(
    selection && configuredProviders.some((provider) => provider.id === selection.providerID
      && Object.prototype.hasOwnProperty.call(provider.models ?? {}, selection.modelID)),
  );
  if (hasConfiguredModel(preferred)) return { ...preferred };
  if (hasConfiguredModel(configuredDefault)) {
    return { providerID: configuredDefault.providerID, modelID: configuredDefault.modelID };
  }
  return null;
}

export function sameModelSelection(left: ModelSelection | null | undefined, right: ModelSelection | null | undefined): boolean {
  return left === right || Boolean(left && right
    && left.providerID === right.providerID
    && left.modelID === right.modelID
    && (left.variant ?? null) === (right.variant ?? null));
}
