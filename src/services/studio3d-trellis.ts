import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

export type Studio3DTrellisAvailability = 'available' | 'absent' | 'invalid';
export type Studio3DGenerationMode = 'full' | 'geometry_only';

export interface Studio3DGenerationParameters {
  resolution: number;
  seed: number;
  steps: number;
  gpuIndex: number;
  requireGpu: boolean;
  cpuFallbackAllowed: boolean;
  textureFormat: string;
  textureEnabled: boolean;
}

export interface Studio3DGenerationProvenance {
  engine: string;
  runtimeVersion: string;
  backend: string;
  gpu: string;
  generationMode: Studio3DGenerationMode;
  referenceAssetId: string;
  referenceSha256: string;
  referenceFilename: string;
  referenceMime: string;
  parameters: Studio3DGenerationParameters;
  resultOrigin: 'local_staging';
}

export interface Studio3DTrellisValidatedConfiguration {
  resolution: number;
  seed: number;
  steps: number;
  gpuIndex: number;
  requireGpu: boolean;
  cpuFallbackAllowed: boolean;
  textureFormat: string;
  processEnvironment: Record<string, string>;
}

export interface Studio3DTrellisStatus {
  status: Studio3DTrellisAvailability;
  message: string;
  installationDirectory: string;
  modelsDirectory: string;
  version: string | null;
  backend: string | null;
  gpuTarget: string | null;
  weightsRevision: string | null;
  quantization: string | null;
  verifiedFiles: number;
  totalFiles: number;
  configuration: Studio3DTrellisValidatedConfiguration | null;
}

export interface Studio3DTrellisProgress { operationId: string; stage: string; message: string; completed: number | null; total: number | null; logsDirectory: string; generationMode?: Studio3DGenerationMode }
export type Studio3DTrellisSnapshot = { status: 'running'; result: Studio3DTrellisProgress } | { status: 'completed'; result: Record<string, unknown> & { generationMode?: Studio3DGenerationMode; resultLabel?: string; provenance?: Studio3DGenerationProvenance } } | { status: 'failed'; result: { operationId: string; error: string; cancelled: boolean; logsDirectory: string } };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function optionalString(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && value.length <= 512);
}

function parseConfiguration(value: unknown): Studio3DTrellisValidatedConfiguration | null {
  if (value === null) return null;
  if (!isRecord(value) || !Number.isSafeInteger(value.resolution) || !Number.isSafeInteger(value.seed)
    || !Number.isSafeInteger(value.steps) || !Number.isSafeInteger(value.gpuIndex)
    || typeof value.requireGpu !== 'boolean' || typeof value.cpuFallbackAllowed !== 'boolean'
    || value.textureFormat !== 'WebP' || !isRecord(value.processEnvironment)) return null;
  if (value.resolution !== 512 || value.seed !== 42 || value.steps !== 12 || value.gpuIndex !== 0
    || value.requireGpu !== true || value.cpuFallbackAllowed !== false) return null;
  const processEnvironment: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value.processEnvironment)) {
    if (key.length > 128 || typeof entry !== 'string' || entry.length > 128) return null;
    processEnvironment[key] = entry;
  }
  if (processEnvironment.GGML_VK_DISABLE_INTEGER_DOT_PRODUCT !== '1') return null;
  return {
    resolution: value.resolution as number,
    seed: value.seed as number,
    steps: value.steps as number,
    gpuIndex: value.gpuIndex as number,
    requireGpu: value.requireGpu,
    cpuFallbackAllowed: value.cpuFallbackAllowed,
    textureFormat: value.textureFormat,
    processEnvironment,
  };
}

function parseStatus(value: unknown): Studio3DTrellisStatus {
  if (!isRecord(value) || !(['available', 'absent', 'invalid'] as const).includes(value.status as Studio3DTrellisAvailability)
    || typeof value.message !== 'string' || value.message.length > 2_000
    || typeof value.installationDirectory !== 'string' || value.installationDirectory.length > 32_768
    || typeof value.modelsDirectory !== 'string' || value.modelsDirectory.length > 32_768
    || !optionalString(value.version) || !optionalString(value.backend) || !optionalString(value.gpuTarget)
    || !optionalString(value.weightsRevision) || !optionalString(value.quantization)
    || !Number.isSafeInteger(value.verifiedFiles) || (value.verifiedFiles as number) < 0
    || !Number.isSafeInteger(value.totalFiles) || (value.totalFiles as number) < 0) {
    throw new Error('A resposta de configuração do motor TRELLIS está malformada.');
  }
  const configuration = parseConfiguration(value.configuration);
  if (value.configuration !== null && !configuration) {
    throw new Error('A configuração validada do motor TRELLIS está malformada.');
  }
  if (value.status === 'available' && (value.version !== 'trellis.cpp v0.8.1' || value.backend !== 'Vulkan'
    || value.gpuTarget !== 'AMD Radeon RX 6750 XT' || value.weightsRevision !== 'a57397bd3d351599d9729fc144b3f87c3f87d65b'
    || value.quantization !== 'Q4' || value.verifiedFiles !== 13 || value.totalFiles !== 13 || !configuration)) {
    throw new Error('O perfil disponível do motor TRELLIS não corresponde à validação Q4/Vulkan registrada.');
  }
  return {
    status: value.status as Studio3DTrellisAvailability,
    message: value.message,
    installationDirectory: value.installationDirectory,
    modelsDirectory: value.modelsDirectory,
    version: value.version,
    backend: value.backend,
    gpuTarget: value.gpuTarget,
    weightsRevision: value.weightsRevision,
    quantization: value.quantization,
    verifiedFiles: value.verifiedFiles as number,
    totalFiles: value.totalFiles as number,
    configuration,
  };
}

export const studio3dTrellis = {
  async status(): Promise<Studio3DTrellisStatus> {
    const result: unknown = await invoke('studio3d_trellis_status');
    return parseStatus(result);
  },
  async configure(sourceRoot: string): Promise<Studio3DTrellisStatus> {
    if (!sourceRoot || sourceRoot.length > 32_768) {
      throw new Error('Selecione uma pasta válida com o runtime e os pesos Q4 do TRELLIS.');
    }
    const result: unknown = await invoke('studio3d_trellis_configure', { sourceRoot });
    return parseStatus(result);
  },
  start(operationId: string, referenceAssetId: string, generationMode: Studio3DGenerationMode = 'full'): Promise<string> {
    return invoke('studio3d_trellis_generation_start', { operationId, referenceAssetId, timeoutSeconds: null, generationMode });
  },
  cancel(operationId: string): Promise<boolean> { return invoke('studio3d_trellis_generation_cancel', { operationId }); },
  async operationStatus(operationId: string): Promise<Studio3DTrellisSnapshot | null> {
    const value: unknown = await invoke('studio3d_trellis_generation_status', { operationId });
    if (value === null) return null;
    if (!isRecord(value) || !['running', 'completed', 'failed'].includes(String(value.status)) || !isRecord(value.result)) throw new Error('O estado da operação TRELLIS está malformado.');
    return value as unknown as Studio3DTrellisSnapshot;
  },
  listen(onProgress: (progress: Studio3DTrellisProgress) => void, onTerminal: (snapshot: Studio3DTrellisSnapshot) => void): Promise<() => void> {
    return Promise.all([
      listen<Studio3DTrellisProgress>('normandy:studio3d-trellis-generation-progress', ({ payload }) => onProgress(payload)),
      listen<Studio3DTrellisSnapshot['result']>('normandy:studio3d-trellis-generation-completed', ({ payload }) => onTerminal({ status: 'completed', result: payload as Record<string, unknown> })),
      listen<Record<string, unknown>>('normandy:studio3d-trellis-generation-failed', ({ payload }) => onTerminal({ status: 'failed', result: payload as unknown as Extract<Studio3DTrellisSnapshot, { status: 'failed' }>['result'] })),
    ]).then((disposers) => () => disposers.forEach((dispose) => dispose()));
  },
};
