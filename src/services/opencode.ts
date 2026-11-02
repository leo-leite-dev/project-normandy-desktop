import { invoke } from '@tauri-apps/api/core';
import type { ChatAttachment, MirrorAutonomyRun, MirrorGeneratedChoiceDraft, MirrorImageGenerator, MirrorImagePreview, MirrorImageResult, MirrorObservationDraft, MirrorReadResult, OpenCodeHealth, OpenCodeRuntimeEvent, OpenCodeSession } from '../types';

export const openCode = {
  readProjectInstructions: (directory: string) => invoke<string | null>('project_instructions_read', { directory }),
  saveProjectInstructions: (directory: string, content: string) => invoke<void>('project_instructions_save', { directory, content }),
  readSelectedInstructionFile: (path: string) => invoke<string>('selected_instruction_file_read', { path }),
  readPersonalInstructions: () => invoke<string | null>('personal_instructions_read'),
  savePersonalInstructions: (content: string) => invoke<void>('personal_instructions_save', { content }),
  health: (startIfMissing: boolean) =>
    invoke<OpenCodeHealth>('opencode_auto_health', { startIfMissing }),
  sessions: (directory: string) =>
    invoke<OpenCodeSession[]>('opencode_auto_sessions', { directory }),
  createSession: (directory: string) =>
    invoke<OpenCodeSession>('opencode_auto_create_session', { directory }),
  renameSession: (directory: string, sessionId: string, title: string) =>
    invoke<OpenCodeSession>('opencode_auto_rename_session', { directory, sessionId, title }),
  deleteSession: (directory: string, sessionId: string) =>
    invoke<boolean>('opencode_auto_delete_session', { directory, sessionId }),
  messages: (directory: string, sessionId: string) =>
    invoke<unknown[]>('opencode_auto_messages', { directory, sessionId }),
  activityHistory: (directory: string, sessionId: string) =>
    invoke<OpenCodeRuntimeEvent[]>('opencode_auto_activity_history', { directory, sessionId }),
  watchSession: (directory: string, sessionId: string) =>
    invoke<void>('opencode_auto_watch_session', { directory, sessionId }),
  unwatchSession: (directory: string, sessionId: string) =>
    invoke<void>('opencode_auto_unwatch_session', { directory, sessionId }),
  respondToPermission: (directory: string, sessionId: string, permissionId: string, response: 'once' | 'reject') =>
    invoke<boolean>('opencode_auto_permission_response', { directory, sessionId, permissionId, response }),
  abortSession: (directory: string, sessionId: string) =>
    invoke<boolean>('opencode_auto_abort_session', { directory, sessionId }),
  providers: () => invoke<ProviderResponse>('opencode_auto_providers'),
  providerAuth: () => invoke<Record<string, unknown>>('opencode_auto_provider_auth'),
  refreshProviders: () => invoke<ProviderConfigResponse>('opencode_auto_refresh_providers'),
  send: (directory: string, sessionId: string | null, text: string, model?: ModelSelection | null, attachments: ChatAttachment[] = []) =>
    invoke<unknown>('opencode_auto_send', { directory, sessionId, text, providerId: model?.providerID ?? null, modelId: model?.modelID ?? null, variant: model?.variant ?? null, attachments }),
  setApiKey: (providerID: string, apiKey: string) => invoke<void>('opencode_auto_set_api_key', { providerId: providerID, apiKey }),
  startOpenAIOAuth: (methodIndex: number) => invoke<OAuthStart>('opencode_auto_openai_oauth_start', { methodIndex }),
  completeOpenAIOAuth: (methodIndex: number, code?: string) => invoke<void>('opencode_auto_openai_oauth_complete', { methodIndex, code: code ?? null }),
  personalHealth: () => invoke<OpenCodeHealth>('opencode_personal_health'),
  personalSessions: () => invoke<OpenCodeSession[]>('opencode_personal_sessions'),
  personalCreateSession: () => invoke<OpenCodeSession>('opencode_personal_create_session'),
  personalRenameSession: (sessionId: string, title: string) => invoke<OpenCodeSession>('opencode_personal_rename_session', { sessionId, title }),
  personalDeleteSession: (sessionId: string) => invoke<boolean>('opencode_personal_delete_session', { sessionId }),
  personalMessages: (sessionId: string) => invoke<unknown[]>('opencode_personal_messages', { sessionId }),
  personalActivityHistory: (sessionId: string) => invoke<OpenCodeRuntimeEvent[]>('opencode_personal_activity_history', { sessionId }),
  personalWatchSession: (sessionId: string) => invoke<void>('opencode_personal_watch_session', { sessionId }),
  personalUnwatchSession: (sessionId: string) => invoke<void>('opencode_personal_unwatch_session', { sessionId }),
  personalAbortSession: (sessionId: string) => invoke<boolean>('opencode_personal_abort_session', { sessionId }),
  personalSend: (sessionId: string | null, text: string, model?: ModelSelection | null, attachments: ChatAttachment[] = []) => invoke<unknown>('opencode_personal_send', { sessionId, text, providerId: model?.providerID ?? null, modelId: model?.modelID ?? null, variant: model?.variant ?? null, attachments }),
  personalProviders: () => invoke<ProviderResponse>('opencode_personal_providers'),
  personalProviderAuth: () => invoke<Record<string, unknown>>('opencode_personal_provider_auth'),
  personalRefreshProviders: () => invoke<ProviderConfigResponse>('opencode_personal_refresh_providers'),
  personalSetApiKey: (providerID: string, apiKey: string) => invoke<void>('opencode_personal_set_api_key', { providerId: providerID, apiKey }),
  personalSetNvidiaApiKey: (apiKey: string) => invoke<void>('opencode_personal_set_nvidia_api_key', { apiKey }),
  personalRemoveNvidiaAuth: () => invoke<boolean>('opencode_personal_remove_nvidia_auth'),
  personalStartOpenAIOAuth: (methodIndex: number) => invoke<OAuthStart>('opencode_personal_openai_oauth_start', { methodIndex }),
  personalCompleteOpenAIOAuth: (methodIndex: number, code?: string) => invoke<void>('opencode_personal_openai_oauth_complete', { methodIndex, code: code ?? null }),
  readPersonalMirror: () => invoke<MirrorReadResult>('personal_mirror_read'),
  previewPersonalMirrorPortrait: (path: string) => invoke<MirrorImagePreview>('personal_mirror_preview_portrait', { path }),
  setPersonalMirrorPortrait: (image: ChatAttachment) => invoke<MirrorReadResult>('personal_mirror_set_portrait', { image }),
  savePersonalMirrorObservation: (draft: MirrorObservationDraft, image: ChatAttachment) => invoke<MirrorReadResult>('personal_mirror_save_observation', { draft, image }),
  personalMirrorObservationImage: (observationID: string) => invoke<MirrorImageResult>('personal_mirror_observation_image', { observationId: observationID }),
  personalMirrorPortraitVersion: (versionId: string) => invoke<MirrorImageResult>('personal_mirror_portrait_version', { versionId }),
  personalMirrorImageGenerators: () => invoke<MirrorImageGenerator[]>('personal_mirror_image_generators'),
  setPersonalMirrorAutonomy: (enabled: boolean, generator?: ImageGeneratorSelection | null) => invoke<MirrorReadResult>('personal_mirror_set_autonomy', { enabled, generatorProviderId: generator?.providerID ?? null, generatorModelId: generator?.modelID ?? null }),
  beginPersonalMirrorAutonomy: (portraitVersionId: string) => invoke<MirrorAutonomyRun>('personal_mirror_begin_autonomy', { portraitVersionId }),
  finishPersonalMirrorAutonomy: (runId: string) => invoke<boolean>('personal_mirror_finish_autonomy', { runId }),
  restorePersonalMirrorPortrait: (versionId: string) => invoke<MirrorReadResult>('personal_mirror_restore_portrait', { versionId }),
  generatePersonalMirrorImage: (runId: string, sessionId: string, generator: ImageGeneratorSelection, text: string, attachment: ChatAttachment) => invoke<unknown>('opencode_personal_generate_image', { runId, sessionId, providerId: generator.providerID, modelId: generator.modelID, text, attachment }),
  applyPersonalMirrorGeneratedPortrait: (draft: MirrorGeneratedChoiceDraft, generatedImage: ChatAttachment, comparisonCurrentImage: ChatAttachment, comparisonGeneratedImage: ChatAttachment) => invoke<MirrorReadResult>('personal_mirror_apply_generated_portrait', { draft, generatedImage, comparisonCurrentImage, comparisonGeneratedImage }),
};

export interface ModelSelection { providerID: string; modelID: string; variant?: string; }
export interface ImageGeneratorSelection { providerID: string; modelID: string; providerName: string; modelName: string; }
export interface ProviderCost { input?: number; output?: number; }
export interface ProviderModel {
  id: string;
  providerID?: string;
  name?: string;
  variants?: Record<string, unknown>;
  capabilities?: { input?: { image?: boolean; text?: boolean }; output?: { image?: boolean; text?: boolean } };
  modalities?: { input?: string[]; output?: string[] };
  cost?: ProviderCost;
}
export interface Provider { id: string; name?: string; models?: Record<string, ProviderModel>; }
export interface ProviderResponse { all: Provider[]; connected: string[]; }
export interface ProviderConfigResponse { providers: Provider[]; default?: Record<string, string>; }
export interface ProviderAuthMethod { type: 'api' | 'oauth'; label: string; prompts?: Array<{ type: 'text' | 'select'; key: string; message: string; placeholder?: string; options?: Array<{ label: string; value: string }> }>; }
export interface OAuthStart { methodIndex: number; callbackMethod: 'auto' | 'code'; instructions: string; }

export function personalProvidersWithConfiguredModels(
  catalog: ProviderResponse,
  configured: ProviderConfigResponse,
): Provider[] {
  const connected = new Set(catalog.connected);
  const configuredById = new Map(configured.providers.map((provider) => [provider.id, provider]));
  const relevant = new Set(['openai', 'opencode', 'opencode-go', 'nvidia', ...connected]);
  return catalog.all
    .filter((provider) => relevant.has(provider.id))
    .map((provider) => {
      const configuredModels = configuredById.get(provider.id)?.models ?? {};
      const registryModels = provider.models ?? {};
      const models = connected.has(provider.id)
        ? Object.fromEntries(Object.entries(configuredModels).map(([modelId, configuredModel]) => {
          const registryModel = registryModels[modelId];
          return [modelId, {
            ...registryModel,
            ...configuredModel,
            capabilities: {
              ...registryModel?.capabilities,
              ...configuredModel.capabilities,
              input: { ...registryModel?.capabilities?.input, ...configuredModel.capabilities?.input },
              output: { ...registryModel?.capabilities?.output, ...configuredModel.capabilities?.output },
            },
            modalities: configuredModel.modalities ?? registryModel?.modalities,
            cost: configuredModel.cost ?? registryModel?.cost,
          } satisfies ProviderModel];
        }))
        : {};
      return { ...provider, models };
    });
}

export function zeroCostImageGenerators(
  providers: Provider[],
  connectedProviders: string[],
): ImageGeneratorSelection[] {
  const connected = new Set(connectedProviders);
  return providers.flatMap((provider) => {
    if (provider.id !== 'nvidia' || !connected.has(provider.id)) return [];
    return Object.values(provider.models ?? {})
      .filter((model) => {
        const acceptsText = model.capabilities?.input?.text === true;
        const acceptsImage = model.capabilities?.input?.image === true;
        const outputsImage = model.modalities?.output?.includes('image') === true || model.capabilities?.output?.image === true;
        return acceptsText && acceptsImage && outputsImage && model.cost?.input === 0 && model.cost.output === 0;
      })
      .map((model) => ({
        providerID: provider.id,
        modelID: model.id,
        providerName: provider.name ?? provider.id,
        modelName: model.name ?? model.id,
      }));
  }).sort((left, right) => `${left.providerID}/${left.modelID}`.localeCompare(`${right.providerID}/${right.modelID}`));
}
