import type { ChatAttachment, ProjectAsset, ProjectAssetDeletionPlan, ProjectAssetDeletionResult, ProjectAssetExportResult, ProjectAssetFile, ProjectAssetImportResult, ProjectWorktreeAssetInventory, ProjectWorktreeImage, ProjectWorktreeImageFile } from '../types';
import { projectAssetFileType } from './asset-files';
import { openCode } from './opencode';

export interface ProjectAssetScope {
  directory: string;
  personal: boolean;
}

export const PROJECT_ASSETS_CHANGED_EVENT = 'normandy:project-assets-changed';
export const PROJECT_ASSET_REUSE_EVENT = 'normandy:project-asset-reuse';
export const PROJECT_ASSET_PATH_USE_EVENT = 'normandy:project-asset-path-use';
const MAX_PATH_LENGTH = 32_768;
const ASSET_LIST_CACHE_TTL_MS = 5_000;
const MAX_ASSET_LIST_CACHE_ENTRIES = 32;
const assetListCache = new Map<string, { assets: ProjectAsset[]; expiresAt: number }>();
const assetListRequests = new Map<string, { token: symbol; promise: Promise<ProjectAsset[]> }>();

export interface ProjectAssetReuseDetail {
  personal: boolean;
  projectId: string;
  attachment: ChatAttachment;
  targetWorkMode?: 'visual';
}

export interface ProjectAssetPathUseDetail {
  projectId: string;
  worktreeDirectory: string;
  filename: string;
  assetId: string;
  sha256: string;
  absolutePath: string;
  relativePath: string;
}

function normalizeDirectory(directory: string): string {
  let normalized = directory.replaceAll('/', '\\');
  const lower = normalized.toLowerCase();
  if (lower.startsWith('\\\\?\\unc\\')) normalized = `\\\\${normalized.slice(8)}`;
  else if (lower.startsWith('\\\\?\\')) normalized = normalized.slice(4);
  else if (lower.startsWith('\\??\\')) normalized = normalized.slice(4);
  return normalized.replace(/\\+$/, '').toLowerCase();
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function safeWorktreeRelativePath(path: string): boolean {
  const blocked = new Set(['.git', '.normandy', '.opencode', 'node_modules', 'target', 'dist', 'build', 'coverage']);
  return path.length > 0 && path.length <= 32_768 && !path.startsWith('/') && !/^[a-z]:/i.test(path)
    && !/[\u0000-\u001f\u007f]/.test(path)
    && !path.replaceAll('\\', '/').split('/').some((part) => !part || part === '.' || part === '..'
      || part.startsWith('.') || part.endsWith('.') || part.endsWith(' ')
      || /[<>:"|?*]/.test(part) || blocked.has(part.toLocaleLowerCase()));
}

function parseWorktreeAsset(value: unknown, worktreeDirectory: string): ProjectWorktreeImage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('O inventário da worktree retornou um asset malformado.');
  const item = value as Record<string, unknown>;
  const { path, relativePath, filename, mime, category, size, sha256 } = item;
  const type = typeof filename === 'string' ? projectAssetFileType(filename) : null;
  if (typeof path !== 'string' || path.length > 32_768 || typeof relativePath !== 'string' || !safeWorktreeRelativePath(relativePath)
    || typeof filename !== 'string' || filename.length === 0 || filename.length > 180 || /[\\/\u0000-\u001f\u007f]/.test(filename)
    || typeof mime !== 'string' || !type || type.mime !== mime || type.category !== category
    || typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0 || size > type.maxBytes
    || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(sha256)) {
    throw new Error('Um arquivo retornado pela worktree não passou na validação de tipo, caminho ou SHA-256.');
  }
  const root = normalizeDirectory(worktreeDirectory);
  const absolute = normalizeDirectory(path);
  const rootPrefix = `${root}\\`;
  if (!absolute.startsWith(rootPrefix)) throw new Error(`O arquivo retornado está fora da worktree selecionada: ${path}`);
  const expectedPath = normalizeDirectory(`${worktreeDirectory}\\${relativePath.replaceAll('/', '\\')}`);
  if (absolute !== expectedPath) throw new Error(`O caminho absoluto do asset não corresponde ao caminho relativo informado: ${path}`);
  return { path, relativePath, filename, mime, category: type.category, size, sha256 };
}

export function projectAssetScopeKey(scope: ProjectAssetScope): string {
  return scope.personal ? 'personal' : `project:${normalizeDirectory(scope.directory)}`;
}

function announceChange(scope: ProjectAssetScope): void {
  projectAssets.invalidateListCache(scope);
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(PROJECT_ASSETS_CHANGED_EVENT, { detail: projectAssetScopeKey(scope) }));
}

function copyAssets(assets: readonly ProjectAsset[]): ProjectAsset[] {
  return assets.map((asset) => ({ ...asset, exports: [...asset.exports] }));
}

export function queueProjectAssetForReuse(scope: ProjectAssetScope, attachment: ChatAttachment, targetWorkMode?: 'visual'): void {
  const detail: ProjectAssetReuseDetail = { personal: scope.personal, projectId: projectAssetScopeKey(scope), attachment, ...(targetWorkMode ? { targetWorkMode } : {}) };
  window.dispatchEvent(new CustomEvent<ProjectAssetReuseDetail>(PROJECT_ASSET_REUSE_EVENT, { detail }));
}

export function queueProjectAssetPathForUse(scope: ProjectAssetScope, worktreeDirectory: string, filename: string, result: ProjectAssetExportResult): void {
  const relative = result.relativePath.replaceAll('\\', '/');
  const root = worktreeDirectory.replaceAll('\\', '/').replace(/\/+$/, '').toLocaleLowerCase();
  const absolute = result.path.replaceAll('\\', '/');
  const lowerAbsolute = absolute.toLocaleLowerCase();
  if (!filename || filename.length > 180 || /[\u0000-\u001f\u007f\\/]/.test(filename)
    || !/^[a-f0-9]{64}$/i.test(result.assetId) || result.sha256 !== result.assetId
    || !relative || relative.startsWith('/') || relative.split('/').some((part) => !part || part === '.' || part === '..')
    || relative.split('/').at(-1)?.toLocaleLowerCase() !== filename.toLocaleLowerCase()
    || /[\u0000-\u001f]/.test(absolute) || !(lowerAbsolute.startsWith(`${root}/`) || lowerAbsolute.startsWith(`${root}\\`))) {
    throw new Error('O caminho retornado não corresponde ao asset nem à worktree ativa.');
  }
  const detail: ProjectAssetPathUseDetail = {
    projectId: projectAssetScopeKey(scope), worktreeDirectory, filename,
    assetId: result.assetId, sha256: result.sha256, absolutePath: result.path, relativePath: relative,
  };
  window.dispatchEvent(new CustomEvent<ProjectAssetPathUseDetail>(PROJECT_ASSET_PATH_USE_EVENT, { detail }));
}

export async function resolveOutgoingAssets(scope: ProjectAssetScope, attachments: readonly ChatAttachment[]): Promise<ChatAttachment[]> {
  const expectedScope = projectAssetScopeKey(scope);
  const resolved: ChatAttachment[] = [];
  for (const attachment of attachments) {
    if (attachment.assetScope && attachment.assetScope !== expectedScope) {
      throw new Error('O asset pertence a outro escopo de biblioteca; selecione-o novamente no contexto atual.');
    }
    let assetId = attachment.assetId;
    if (!assetId && attachment.usage === 'exact_asset' && attachment.role === null) {
      const imported = await projectAssets.add(scope, attachment);
      assetId = imported.assetId;
    }
    if (!assetId) {
      resolved.push(attachment);
      continue;
    }
    if ((attachment.usage === 'visual_reference' || attachment.role !== null)
      && !(attachment.role === 'reference' && attachment.usage === 'visual_reference')) {
      throw new Error('Uma imagem marcada como Atual/Objetivo não pode ser reutilizada como asset exato. Selecione uma referência visual simples ou use Anexo simples.');
    }
    if (!/^[a-f0-9]{64}$/i.test(assetId)) throw new Error('O identificador SHA-256 do asset é inválido.');
    const file = scope.personal
      ? await openCode.readPersonalAsset(assetId)
      : await openCode.readProjectAsset(scope.directory, assetId);
    if (!file.asset.fileAvailable || file.asset.sha256 !== assetId
      || (attachment.assetProfileId && attachment.assetProfileId !== file.asset.profileId)
      || (!scope.personal && attachment.assetProjectId && attachment.assetProjectId !== file.asset.projectId)) {
      throw new Error(`O arquivo original ${attachment.filename} não está disponível ou não pertence ao escopo atual.`);
    }
    resolved.push({
      ...attachment,
      id: attachment.id || assetId,
      filename: file.asset.filename,
      mime: file.asset.mime,
      size: file.asset.size,
      dataUrl: file.dataUrl,
      assetId: file.asset.assetId,
      assetProfileId: file.asset.profileId,
      assetProjectId: file.asset.projectId,
      assetScope: expectedScope,
    });
  }
  return resolved;
}

export const projectAssets = {
  async list(scope: ProjectAssetScope): Promise<ProjectAsset[]> {
    if (!scope.personal && !scope.directory) return [];
    const key = projectAssetScopeKey(scope);
    const now = Date.now();
    for (const [cachedKey, cached] of assetListCache) {
      if (cached.expiresAt <= now) assetListCache.delete(cachedKey);
    }
    const cached = assetListCache.get(key);
    if (cached && cached.expiresAt > now) {
      assetListCache.delete(key);
      assetListCache.set(key, cached);
      return copyAssets(cached.assets);
    }
    const current = assetListRequests.get(key);
    if (current) return copyAssets(await current.promise);

    const token = Symbol(key);
    const promise = scope.personal ? openCode.personalAssets() : openCode.projectAssets(scope.directory);
    assetListRequests.set(key, { token, promise });
    try {
      const assets = await promise;
      if (assetListRequests.get(key)?.token === token) {
        assetListCache.set(key, { assets: copyAssets(assets), expiresAt: Date.now() + ASSET_LIST_CACHE_TTL_MS });
        assetListRequests.delete(key);
        while (assetListCache.size > MAX_ASSET_LIST_CACHE_ENTRIES) {
          const oldest = assetListCache.keys().next().value;
          if (!oldest) break;
          assetListCache.delete(oldest);
        }
      }
      return copyAssets(assets);
    } catch (error) {
      if (assetListRequests.get(key)?.token === token) assetListRequests.delete(key);
      throw error;
    }
  },
  invalidateListCache(scope: ProjectAssetScope): void {
    const key = projectAssetScopeKey(scope);
    assetListCache.delete(key);
    assetListRequests.delete(key);
  },
  async add(scope: ProjectAssetScope, attachment: ChatAttachment): Promise<ProjectAsset> {
    const asset = scope.personal
      ? await openCode.importPersonalAsset(attachment)
      : await openCode.importProjectAsset(scope.directory, attachment);
    announceChange(scope);
    return asset;
  },
  async read(scope: ProjectAssetScope, assetId: string): Promise<ProjectAssetFile> {
    return scope.personal ? openCode.readPersonalAsset(assetId) : openCode.readProjectAsset(scope.directory, assetId);
  },
  exportToWorktree(scope: ProjectAssetScope, worktreeDirectory: string, assetId: string, relativePath: string | null): Promise<ProjectAssetExportResult> {
    if (scope.personal) throw new Error('Assets pessoais não podem ser copiados para uma worktree de projeto.');
    return openCode.exportProjectAssetToWorktree(scope.directory, worktreeDirectory, assetId, relativePath).then((result) => {
      if (result.assetId !== assetId || result.sha256 !== assetId) throw new Error('A cópia retornada não corresponde ao SHA-256 do asset selecionado.');
      const relative = result.relativePath.replaceAll('\\', '/');
      const root = normalizeDirectory(worktreeDirectory).replaceAll('\\', '/');
      const absolute = normalizeDirectory(result.path).replaceAll('\\', '/');
      if (!relative || relative.startsWith('/') || relative.split('/').some((part) => !part || part === '.' || part === '..')
        || /[\u0000-\u001f\u007f]/.test(result.path)
        || !(absolute.startsWith(`${root}/`) || absolute.startsWith(`${root}\\`))) {
        throw new Error('O caminho exportado não pertence à worktree selecionada.');
      }
      announceChange(scope);
      return result;
    });
  },
  async listWorktreeImages(worktreeDirectory: string): Promise<ProjectWorktreeAssetInventory> {
    const value: unknown = await openCode.projectWorktreeImages(worktreeDirectory);
    const result = record(value);
    const rawAssets = Array.isArray(value) ? value : result?.['assets'];
    const rawErrors = result?.['errors'];
    if (!Array.isArray(rawAssets) || rawAssets.length > 1_000
      || (rawErrors !== undefined && (!Array.isArray(rawErrors) || rawErrors.length > 100 || rawErrors.some((item) => typeof item !== 'string')))) {
      throw new Error('O inventário de assets da worktree está malformado ou excede o limite.');
    }
    const assets: ProjectWorktreeImage[] = [];
    const errors = rawErrors ? [...rawErrors as string[]] : [];
    for (const item of rawAssets) {
      try {
        assets.push(parseWorktreeAsset(item, worktreeDirectory));
      } catch (reason) {
        const candidate = record(item);
        const path = typeof candidate?.['path'] === 'string' ? candidate['path']
          : typeof candidate?.['relativePath'] === 'string' ? candidate['relativePath'] : 'arquivo sem caminho';
        const detail = reason instanceof Error ? reason.message : String(reason);
        errors.push(`${path}: ${detail}`);
      }
    }
    return { assets, errors };
  },
  async readWorktreeImage(worktreeDirectory: string, relativePath: string, sha256: string): Promise<ProjectWorktreeImageFile> {
    if (!safeWorktreeRelativePath(relativePath) || !/^[a-f0-9]{64}$/i.test(sha256)) throw new Error('O caminho ou SHA-256 do asset selecionado é inválido.');
    const value: unknown = await openCode.projectWorktreeImageRead(worktreeDirectory, relativePath, sha256);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('A leitura verificada do asset retornou dados malformados.');
    const item = value as Record<string, unknown>;
    const image = parseWorktreeAsset(item['image'], worktreeDirectory);
    const dataUrl = item['dataUrl'];
    if (image.relativePath !== relativePath.replaceAll('\\', '/') || image.sha256 !== sha256
      || typeof dataUrl !== 'string' || !dataUrl.startsWith(`data:${image.mime};base64,`)) {
      throw new Error('Os bytes retornados não correspondem ao asset exato selecionado.');
    }
    return { image, dataUrl };
  },
  async importWorktreeImage(scope: ProjectAssetScope, worktreeDirectory: string, relativePath: string, sha256: string): Promise<ProjectAssetImportResult> {
    if (scope.personal) throw new Error('Arquivos de worktree só podem ser adicionados aos Assets do Projeto.');
    const file: unknown = await openCode.importProjectWorktreeImage(scope.directory, worktreeDirectory, relativePath, sha256);
    const result = record(file);
    const asset = record(result?.['asset']);
    const dataUrl = result?.['dataUrl'];
    const type = typeof asset?.['filename'] === 'string' ? projectAssetFileType(asset['filename']) : null;
    const exports = asset?.['exports'];
    const validExports = Array.isArray(exports) && exports.length <= 10_000 && exports.every((entry) => {
      const item = record(entry);
      return Boolean(item && typeof item['worktreePath'] === 'string' && item['worktreePath'].length <= MAX_PATH_LENGTH
        && typeof item['baseDirectory'] === 'string' && item['baseDirectory'].length <= MAX_PATH_LENGTH
        && typeof item['relativePath'] === 'string' && safeWorktreeRelativePath(item['relativePath'])
        && item['sha256'] === sha256 && Number.isSafeInteger(item['exportedAt']));
    });
    if (!result || !asset || !type || asset['assetId'] !== sha256 || asset['sha256'] !== sha256
      || typeof asset['projectId'] !== 'string' || !/^[a-f0-9]{64}$/i.test(asset['projectId'])
      || asset['mime'] !== type.mime || asset['profileId'] !== 'project' || asset['available'] !== true || asset['fileAvailable'] !== true
      || typeof asset['size'] !== 'number' || !Number.isSafeInteger(asset['size']) || asset['size'] <= 0 || asset['size'] > type.maxBytes
      || !Number.isSafeInteger(asset['addedAt']) || !Number.isSafeInteger(asset['referenceCount']) || (asset['referenceCount'] as number) < 0 || !validExports
      || !(dataUrl === null || (typeof dataUrl === 'string' && dataUrl.startsWith(`data:${type.mime};base64,`)))) {
      throw new Error('A importação não corresponde ao SHA-256, tipo ou escopo de projeto selecionado.');
    }
    announceChange(scope);
    return result as unknown as ProjectAssetImportResult;
  },
  async remove(scope: ProjectAssetScope, assetId: string): Promise<ProjectAsset> {
    const asset = scope.personal
      ? await openCode.removePersonalAsset(assetId)
      : await openCode.removeProjectAsset(scope.directory, assetId);
    announceChange(scope);
    return asset;
  },
  async deleteUnreferencedPersonalModel(scope: ProjectAssetScope, assetId: string): Promise<ProjectAsset> {
    if (!scope.personal || !/^[a-f0-9]{64}$/i.test(assetId)) {
      throw new Error('A exclusão definitiva exige um Asset ID pessoal válido.');
    }
    try {
      const asset = await openCode.deleteUnreferencedPersonalModelAsset(assetId);
      if (asset.profileId !== 'personal' || asset.assetId !== assetId || asset.sha256 !== assetId
        || asset.available || asset.fileAvailable || !['model/gltf-binary', 'model/gltf+json'].includes(asset.mime)) {
        throw new Error('A resposta nativa não confirmou a remoção do arquivo GLB/GLTF pessoal.');
      }
      return asset;
    } finally {
      announceChange(scope);
    }
  },
  async planDeletion(scope: ProjectAssetScope, worktreeDirectory: string, assetId: string): Promise<ProjectAssetDeletionPlan> {
    if (scope.personal) throw new Error('A exclusão completa de cópias da worktree está disponível somente para Assets do Projeto.');
    return openCode.projectAssetDeletionPlan(scope.directory, worktreeDirectory, assetId);
  },
  async deleteEverywhere(scope: ProjectAssetScope, worktreeDirectory: string, assetId: string, planToken: string): Promise<ProjectAssetDeletionResult> {
    if (scope.personal) throw new Error('A exclusão completa de cópias da worktree está disponível somente para Assets do Projeto.');
    const asset = await openCode.projectAssetDeleteEverywhere(scope.directory, worktreeDirectory, assetId, planToken);
    announceChange(scope);
    return asset;
  },
  subscribe(scope: ProjectAssetScope, callback: () => void): () => void {
    const expected = projectAssetScopeKey(scope);
    const listener = (event: Event) => {
      if ((event as CustomEvent<string>).detail === expected) callback();
    };
    window.addEventListener(PROJECT_ASSETS_CHANGED_EVENT, listener);
    return () => window.removeEventListener(PROJECT_ASSETS_CHANGED_EVENT, listener);
  },
  isReuseEvent(event: Event): event is CustomEvent<ProjectAssetReuseDetail> {
    return event instanceof CustomEvent && Boolean(event.detail && typeof event.detail === 'object');
  },
  isPathUseEvent(event: Event): event is CustomEvent<ProjectAssetPathUseDetail> {
    if (!(event instanceof CustomEvent) || !event.detail || typeof event.detail !== 'object') return false;
    const detail = event.detail as Partial<ProjectAssetPathUseDetail>;
    if (!(typeof detail.projectId === 'string' && detail.projectId.length <= MAX_PATH_LENGTH
      && typeof detail.worktreeDirectory === 'string' && detail.worktreeDirectory.length <= MAX_PATH_LENGTH
      && typeof detail.filename === 'string' && detail.filename.length > 0 && detail.filename.length <= 180
      && typeof detail.assetId === 'string' && /^[a-f0-9]{64}$/i.test(detail.assetId)
      && detail.sha256 === detail.assetId
      && typeof detail.absolutePath === 'string' && detail.absolutePath.length > 0 && detail.absolutePath.length <= MAX_PATH_LENGTH
      && typeof detail.relativePath === 'string' && detail.relativePath.length > 0 && detail.relativePath.length <= MAX_PATH_LENGTH)) return false;
    const relative = detail.relativePath.replaceAll('\\', '/');
    const root = normalizeDirectory(detail.worktreeDirectory).replaceAll('\\', '/');
    const absolute = normalizeDirectory(detail.absolutePath).replaceAll('\\', '/');
    return !detail.filename.includes('/') && !detail.filename.includes('\\') && !/[\u0000-\u001f\u007f]/.test(detail.filename)
      && !/[\u0000-\u001f\u007f]/.test(detail.absolutePath) && !relative.startsWith('/')
      && relative.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..')
      && relative.split('/').at(-1)?.toLocaleLowerCase() === detail.filename.toLocaleLowerCase()
      && (absolute.startsWith(`${root}/`) || absolute.startsWith(`${root}\\`));
  },
};
