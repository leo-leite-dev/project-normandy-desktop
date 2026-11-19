import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { ProjectAsset, Studio3DLibraryItem, Studio3DPipelineStatus } from '../types';
import { linkStudio3DModelFile, listStudio3DItems, setStudio3DPipelineStatus } from './studio3d-library';
import { projectAssets } from './project-assets';

const PROGRESS_EVENT = 'normandy:studio3d-generation-progress';
const COMPLETED_EVENT = 'normandy:studio3d-generation-completed';
const FAILED_EVENT = 'normandy:studio3d-generation-failed';
const PENDING_KEY = 'normandy:studio-3d-pending-generations:v1';

export interface Studio3DGenerationProgress {
  operationId: string;
  stage: string;
  message: string;
  completed: number | null;
  total: number | null;
}

export interface Studio3DGenerationCompleted {
  operationId: string;
  referenceAssetId: string;
  referenceSource: 'original' | 'prepared';
  originalReferenceAssetId: string;
  itemId: string | null;
  associationError: string | null;
  asset: ProjectAsset;
  vertices: number;
  triangles: number;
  provider: string;
}

export interface Studio3DGenerationFailed {
  operationId: string;
  itemId: string | null;
  error: string;
  cancelled: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseProgress(value: unknown): Studio3DGenerationProgress | null {
  if (!isRecord(value) || typeof value.operationId !== 'string' || typeof value.stage !== 'string'
    || typeof value.message !== 'string' || value.message.length > 500
    || !(value.completed === null || (Number.isSafeInteger(value.completed) && (value.completed as number) >= 0))
    || !(value.total === null || (Number.isSafeInteger(value.total) && (value.total as number) > 0))) return null;
  return value as unknown as Studio3DGenerationProgress;
}

function parseAsset(value: unknown): ProjectAsset | null {
  if (!isRecord(value) || typeof value.assetId !== 'string' || !/^[a-f0-9]{64}$/i.test(value.assetId)
    || value.sha256 !== value.assetId || value.profileId !== 'personal' || typeof value.projectId !== 'string'
    || !/^[a-f0-9]{64}$/i.test(value.projectId) || typeof value.filename !== 'string'
    || value.mime !== 'model/gltf-binary' || !Number.isSafeInteger(value.size) || (value.size as number) <= 0
    || !Number.isSafeInteger(value.addedAt) || typeof value.available !== 'boolean'
    || typeof value.fileAvailable !== 'boolean' || !Number.isSafeInteger(value.referenceCount)
    || !Array.isArray(value.exports)) return null;
  return value as unknown as ProjectAsset;
}

function parseCompleted(value: unknown): Studio3DGenerationCompleted | null {
  if (!isRecord(value) || typeof value.operationId !== 'string' || typeof value.referenceAssetId !== 'string'
    || !/^[a-f0-9]{64}$/i.test(value.referenceAssetId) || typeof value.provider !== 'string'
    || !(value.referenceSource === 'original' || value.referenceSource === 'prepared')
    || typeof value.originalReferenceAssetId !== 'string' || !/^[a-f0-9]{64}$/i.test(value.originalReferenceAssetId)
    || (value.referenceSource === 'original' && value.referenceAssetId !== value.originalReferenceAssetId)
    || (value.referenceSource === 'prepared' && value.referenceAssetId === value.originalReferenceAssetId)
    || !value.provider.toLowerCase().includes('directml') || !Number.isSafeInteger(value.vertices)
    || (value.vertices as number) < 3 || !Number.isSafeInteger(value.triangles) || (value.triangles as number) < 1) return null;
  const asset = parseAsset(value.asset);
  return asset ? { ...value, asset } as unknown as Studio3DGenerationCompleted : null;
}

function parseFailed(value: unknown): Studio3DGenerationFailed | null {
  if (!isRecord(value) || typeof value.operationId !== 'string' || typeof value.error !== 'string'
    || value.error.length === 0 || value.error.length > 2_000 || typeof value.cancelled !== 'boolean') return null;
  return value as unknown as Studio3DGenerationFailed;
}

type Subscriber = {
  progress: (event: Studio3DGenerationProgress) => void;
  completed: (event: Studio3DGenerationCompleted) => void;
  failed: (event: Studio3DGenerationFailed) => void;
};

interface PendingGeneration {
  itemId: string;
  referenceAssetId: string | null;
  referenceSource: 'original' | 'prepared' | null;
  originalReferenceAssetId: string | null;
}

const subscribers = new Set<Subscriber>();
const handledTerminals = new Set<string>();
let bridge: Promise<void> | null = null;

function pendingOperations(): Record<string, PendingGeneration> {
  const serialized = localStorage.getItem(PENDING_KEY);
  if (!serialized) return {};
  try {
    const value: unknown = JSON.parse(serialized);
    if (!isRecord(value) || Object.keys(value).length > 20) throw new Error('O registro local de gerações pendentes está inválido; os dados originais foram preservados.');
    const operations: Record<string, PendingGeneration> = {};
    for (const [operationId, recordValue] of Object.entries(value)) {
      const itemId = typeof recordValue === 'string' ? recordValue
        : isRecord(recordValue) && typeof recordValue.itemId === 'string' ? recordValue.itemId : null;
      const referenceAssetId = isRecord(recordValue) && typeof recordValue.referenceAssetId === 'string'
        && /^[a-f0-9]{64}$/i.test(recordValue.referenceAssetId) ? recordValue.referenceAssetId : null;
      const referenceSource = isRecord(recordValue) && (recordValue.referenceSource === 'original' || recordValue.referenceSource === 'prepared')
        ? recordValue.referenceSource : null;
      const originalReferenceAssetId = isRecord(recordValue) && typeof recordValue.originalReferenceAssetId === 'string'
        && /^[a-f0-9]{64}$/i.test(recordValue.originalReferenceAssetId) ? recordValue.originalReferenceAssetId : null;
      if (!/^[a-f0-9-]{36}$/i.test(operationId) || !itemId || !/^[a-zA-Z0-9_-]{1,100}$/.test(itemId)
        || (isRecord(recordValue) && recordValue.referenceAssetId !== null && referenceAssetId === null)
        || (isRecord(recordValue) && recordValue.referenceSource !== undefined && referenceSource === null)
        || (isRecord(recordValue) && recordValue.originalReferenceAssetId !== undefined && originalReferenceAssetId === null)
        || (referenceSource === 'original' && originalReferenceAssetId !== referenceAssetId)
        || (referenceSource === 'prepared' && (!originalReferenceAssetId || !referenceAssetId || originalReferenceAssetId === referenceAssetId))) {
        throw new Error('O registro local de gerações pendentes está inválido; os dados originais foram preservados.');
      }
      operations[operationId] = { itemId, referenceAssetId, referenceSource, originalReferenceAssetId };
    }
    return operations;
  } catch (reason) {
    if (reason instanceof Error && reason.message.includes('dados originais foram preservados')) throw reason;
    throw new Error('O registro local de gerações pendentes está malformado; os dados originais foram preservados.');
  }
}

function savePendingOperations(operations: Record<string, PendingGeneration>): void {
  if (Object.keys(operations).length > 20) throw new Error('Há operações pendentes demais no Estúdio 3D; aguarde antes de iniciar outra.');
  localStorage.setItem(PENDING_KEY, JSON.stringify(operations));
}

function clearPendingOperation(operationId: string): void {
  const operations = pendingOperations();
  delete operations[operationId];
  savePendingOperations(operations);
}

function statusAfterCancellation(itemId: string): Studio3DPipelineStatus | null {
  const item = listStudio3DItems().find((candidate) => candidate.id === itemId);
  if (!item) return null;
  if (item.modelFiles.some((file) => file.source === 'generated')) return 'generated';
  if (item.modelFiles.length > 0) return 'needs_review';
  if (item.referenceAssetIds.length > 0) return 'ready_to_generate';
  return 'awaiting_reference';
}

function reportFailure(event: Studio3DGenerationFailed): void {
  if (handledTerminals.has(event.operationId)) return;
  handledTerminals.add(event.operationId);
  const itemId = pendingOperations()[event.operationId]?.itemId ?? null;
  if (itemId) {
    try {
      if (event.cancelled) {
        const status = statusAfterCancellation(itemId);
        if (status) setStudio3DPipelineStatus(itemId, status);
      } else {
        setStudio3DPipelineStatus(itemId, 'failed', event.error);
      }
    } catch { /* The Studio item may have been removed. */ }
    clearPendingOperation(event.operationId);
  }
  const enriched = { ...event, itemId };
  subscribers.forEach((subscriber) => subscriber.failed(enriched));
}

function reportCompletion(event: Studio3DGenerationCompleted): void {
  if (handledTerminals.has(event.operationId)) return;
  handledTerminals.add(event.operationId);
  const itemId = pendingOperations()[event.operationId]?.itemId ?? null;
  let associationError: string | null = null;
  if (itemId) {
    try {
      linkStudio3DModelFile(itemId, event.asset.assetId, 'generated', {
        primaryReferenceAssetId: event.referenceAssetId,
        primaryReferenceSource: event.referenceSource,
        primaryReferenceOriginalAssetId: event.originalReferenceAssetId,
      });
      clearPendingOperation(event.operationId);
    } catch (reason) {
      associationError = reason instanceof Error ? reason.message : String(reason);
      try { setStudio3DPipelineStatus(itemId, 'failed', associationError.slice(0, 2_000)); } catch { /* Keep the original association error. */ }
    }
  }
  const enriched = { ...event, itemId, associationError };
  subscribers.forEach((subscriber) => subscriber.completed(enriched));
}

async function recoverPendingOperations(): Promise<void> {
  const pending = pendingOperations();
  const ids = Object.keys(pending);
  if (ids.length === 0) return;
  let assets: ProjectAsset[];
  try { assets = await projectAssets.list({ directory: '', personal: true }); }
  catch { return; }
  const items: Studio3DLibraryItem[] = listStudio3DItems();
  for (const operationId of ids) {
    const operation = pending[operationId];
    const itemId = operation?.itemId;
    if (!operation || !itemId) continue;
    const output = assets.find((asset) => asset.filename === `studio3d-${operationId}.glb` && asset.fileAvailable);
    if (output) {
      try {
        const item = items.find((entry) => entry.id === itemId);
        const referenceAssetId = operation.referenceAssetId ?? item?.referenceAssetIds[0];
        if (!referenceAssetId) throw new Error('A imagem principal da geração não consta mais no item do Estúdio.');
        const referenceSource = operation.referenceSource ?? 'original';
        const originalReferenceAssetId = operation.originalReferenceAssetId ?? referenceAssetId;
        linkStudio3DModelFile(itemId, output.assetId, 'generated', {
          primaryReferenceAssetId: referenceAssetId, primaryReferenceSource: referenceSource,
          primaryReferenceOriginalAssetId: originalReferenceAssetId,
        });
      }
      catch (reason) {
        try { setStudio3DPipelineStatus(itemId, 'failed', `O GLB foi salvo, mas não pôde ser associado ao item: ${reason instanceof Error ? reason.message : String(reason)}`.slice(0, 2_000)); } catch { /* Keep stored assets untouched. */ }
      }
    } else if (items.some((item) => item.id === itemId && item.status === 'generating')) {
      try { setStudio3DPipelineStatus(itemId, 'failed', 'O aplicativo foi encerrado antes de concluir a geração. A imagem original foi preservada; tente novamente.'); } catch { /* Keep stored items untouched. */ }
    }
    clearPendingOperation(operationId);
  }
}

async function ensureEventBridge(): Promise<void> {
  if (bridge) return bridge;
  bridge = Promise.all([
    listen<unknown>(PROGRESS_EVENT, ({ payload }) => {
      const event = parseProgress(payload);
      if (event) subscribers.forEach((subscriber) => subscriber.progress(event));
    }),
    listen<unknown>(COMPLETED_EVENT, ({ payload }) => {
      const event = parseCompleted(payload);
      if (event) reportCompletion(event);
    }),
    listen<unknown>(FAILED_EVENT, ({ payload }) => {
      const event = parseFailed(payload);
      if (event) reportFailure(event);
    }),
  ]).then(() => recoverPendingOperations()).catch((reason: unknown) => {
    bridge = null;
    throw reason;
  });
  return bridge;
}

async function monitorTerminal(operationId: string): Promise<void> {
  const deadline = Date.now() + 20 * 60 * 1000;
  while (Date.now() < deadline && pendingOperations()[operationId] !== undefined) {
    try {
      const value: unknown = await invoke('studio3d_generation_status', { operationId });
      if (isRecord(value) && isRecord(value.result)) {
        if (value.status === 'completed') {
          const event = parseCompleted(value.result);
          if (event) reportCompletion(event);
        } else if (value.status === 'failed') {
          const event = parseFailed(value.result);
          if (event) reportFailure(event);
        }
        if (handledTerminals.has(operationId)) return;
      }
    } catch { /* The terminal event may still arrive; keep the operation pending and retry. */ }
    await new Promise((resolve) => window.setTimeout(resolve, 750));
  }
}

export const studio3dGeneration = {
  async start(
    itemId: string,
    referenceAssetId: string,
    provenance: { referenceSource: 'original' | 'prepared'; originalReferenceAssetId: string },
    onOperationCreated?: (operationId: string) => void,
    suppliedOperationId?: string,
  ): Promise<string> {
    await ensureEventBridge();
    const operationId = suppliedOperationId ?? crypto.randomUUID();
    if (!/^[a-f0-9-]{36}$/i.test(operationId)) throw new Error('O identificador da operação 3D é inválido.');
    const pending = pendingOperations();
    pending[operationId] = { itemId, referenceAssetId, ...provenance };
    savePendingOperations(pending);
    onOperationCreated?.(operationId);
    try {
      const accepted = await invoke<string>('studio3d_generation_start', {
        operationId, itemId, referenceAssetId,
        referenceSource: provenance.referenceSource, originalReferenceAssetId: provenance.originalReferenceAssetId,
      });
      if (accepted !== operationId) throw new Error('O processo nativo retornou um identificador de operação diferente.');
      void monitorTerminal(operationId);
      return operationId;
    } catch (reason) {
      clearPendingOperation(operationId);
      throw reason;
    }
  },
  cancel: (operationId: string) =>
    invoke<boolean>('studio3d_generation_cancel', { operationId }),
  async listen(onProgress: (event: Studio3DGenerationProgress) => void, onCompleted: (event: Studio3DGenerationCompleted) => void, onFailed: (event: Studio3DGenerationFailed) => void): Promise<() => void> {
    await ensureEventBridge();
    const subscriber = { progress: onProgress, completed: onCompleted, failed: onFailed };
    subscribers.add(subscriber);
    return () => subscribers.delete(subscriber);
  },
};
