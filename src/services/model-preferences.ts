import type { ModelSelection } from './opencode';

const DEFAULT_PROJECT_MODEL: ModelSelection = {
  providerID: 'openai',
  modelID: 'gpt-6-luna',
  variant: 'medium',
};

export function projectDefaultModel(explicitWorkspaceModel: ModelSelection | null | undefined): ModelSelection {
  return explicitWorkspaceModel ? { ...explicitWorkspaceModel } : { ...DEFAULT_PROJECT_MODEL };
}

export function sameModelSelection(left: ModelSelection | null | undefined, right: ModelSelection | null | undefined): boolean {
  return left === right || Boolean(left && right
    && left.providerID === right.providerID
    && left.modelID === right.modelID
    && (left.variant ?? null) === (right.variant ?? null));
}
