import type { ChatAttachment, ChatAttachmentRole } from '../types';
import { PROJECT_ASSET_FILE_TYPES, projectAssetFileType } from './asset-files';

export const MAX_ATTACHMENT_COUNT = 5;
export const MAX_ATTACHMENT_TOTAL_BYTES = 8 * 1024 * 1024;
export const MAX_REFERENCE_LABEL_LENGTH = 40;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_TEXT_BYTES = 512 * 1024;
export const MAX_BINARY_ATTACHMENT_BYTES = 8 * 1024 * 1024;

const attachmentFileTypes = PROJECT_ASSET_FILE_TYPES.map((type) => ({ ...type, maxBytes: Math.min(type.maxBytes, MAX_BINARY_ATTACHMENT_BYTES) }));
const imageMimeTypes = new Set(attachmentFileTypes.filter((type) => type.category === 'images').map((type) => type.mime));

function supportedAttachmentType(filename: string) {
  const type = projectAssetFileType(filename);
  return type ? attachmentFileTypes.find((supported) => supported.extension === type.extension) ?? null : null;
}

export function inferAttachmentMime(file: File): string | null {
  return supportedAttachmentType(file.name)?.mime ?? null;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length)));
  }
  return btoa(binary);
}

export async function prepareAttachments(files: File[], role: ChatAttachmentRole = null): Promise<ChatAttachment[]> {
  if (files.length > MAX_ATTACHMENT_COUNT) throw new Error(`Anexe no máximo ${MAX_ATTACHMENT_COUNT} arquivos por mensagem.`);
  let total = 0;
  const attachments: ChatAttachment[] = [];
  for (const file of files) {
    const type = supportedAttachmentType(file.name);
    if (!type) throw new Error(`Formato não suportado: ${file.name}. Confira os formatos permitidos em Assets do Projeto.`);
    const mime = type.mime;
    const isImage = imageMimeTypes.has(mime);
    const maximum = isImage ? MAX_IMAGE_BYTES : type.text ? MAX_TEXT_BYTES : Math.min(type.maxBytes, MAX_BINARY_ATTACHMENT_BYTES);
    if (file.size <= 0 || file.size > maximum) throw new Error(`${file.name} excede o limite de ${Math.floor(maximum / (1024 * 1024)) || 1} MiB ou está vazio.`);
    total += file.size;
    if (total > MAX_ATTACHMENT_TOTAL_BYTES) throw new Error('O total de anexos por mensagem deve ser de até 8 MiB.');
    const buffer = await file.arrayBuffer();
    if (type.text) {
      const decoded = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
      if (decoded.includes('\u0000')) throw new Error(`${file.name} não parece ser um arquivo textual UTF-8 válido.`);
    }
    attachments.push({
      id: crypto.randomUUID(),
      filename: file.name.replace(/[\\/\u0000-\u001f\u007f]/g, '_').slice(0, 180) || 'anexo',
      mime,
      size: file.size,
      dataUrl: `data:${mime};base64,${arrayBufferToBase64(buffer)}`,
      role,
      usage: role ? 'visual_reference' : 'exact_asset',
    });
  }
  return attachments;
}

export function modelSupportsAttachments(
  providerId: string | undefined,
  modelId: string | undefined,
  providers: Array<{ id: string; models?: Record<string, { capabilities?: { input?: { image?: boolean; text?: boolean } } }> }>,
  needsImage: boolean,
): boolean {
  if (!providerId || !modelId) return false;
  const model = providers.find((provider) => provider.id === providerId)?.models?.[modelId];
  if (!model?.capabilities?.input) return false;
  if (model.capabilities.input.text !== true) return false;
  return !needsImage || model.capabilities.input.image === true;
}

export function modelSupportsAttachmentMime(
  providerId: string | undefined,
  modelId: string | undefined,
  providers: Array<{ id: string; models?: Record<string, { capabilities?: { input?: Record<string, boolean | undefined> } }> }>,
  mime: string,
): boolean {
  if (!providerId || !modelId) return false;
  const input = providers.find((provider) => provider.id === providerId)?.models?.[modelId]?.capabilities?.input;
  if (!input || input['text'] !== true) return false;
  const modality = mime.startsWith('image/') ? 'image'
    : mime.startsWith('audio/') ? 'audio'
      : mime.startsWith('video/') ? 'video'
        : mime.startsWith('model/') || mime === 'application/pdf' || mime === 'application/zip' || mime === 'application/octet-stream' ? 'file'
          : 'text';
  return input[modality] === true;
}

export function modelSupportsTextOutput(
  providerId: string | undefined,
  modelId: string | undefined,
  providers: Array<{ id: string; models?: Record<string, { capabilities?: { output?: { text?: boolean } }; modalities?: { output?: string[] } }> }>,
): boolean {
  if (!providerId || !modelId) return false;
  const model = providers.find((provider) => provider.id === providerId)?.models?.[modelId];
  return model?.modalities?.output?.includes('text') === true || model?.capabilities?.output?.text === true;
}

export function attachmentRoleLabel(role: ChatAttachmentRole): string | null {
  if (role === 'current') return 'ATUAL — Como está hoje';
  if (role === 'target') return 'OBJETIVO — Como quero que fique';
  if (role === 'reference') return 'REFERÊNCIA VISUAL';
  return null;
}

export function attachmentUsageLabel(attachment: ChatAttachment): string {
  if (attachment.usage === 'exact_asset') return `ARQUIVO EXATO · ${attachment.filename}`;
  if (attachment.usage === 'visual_reference' && attachment.role === 'current') return `REFERÊNCIA VISUAL · ATUAL · ${attachment.filename}`;
  if (attachment.usage === 'visual_reference' && attachment.role === 'target') return `REFERÊNCIA VISUAL · OBJETIVO · ${attachment.filename}`;
  if (attachment.usage === 'visual_reference' && attachment.role === 'reference') return `REFERÊNCIA VISUAL${attachment.referenceLabel ? ` · ${attachment.referenceLabel}` : ''} · ${attachment.filename}`;
  return attachmentRoleLabel(attachment.role) ?? attachment.filename;
}

export function attachmentDisplaySize(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KiB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MiB`;
}

export function attachmentAccept(): string {
  return PROJECT_ASSET_FILE_TYPES.map((type) => type.extension).join(',');
}

export function restoreHistoricalAttachments(value: unknown): ChatAttachment[] {
  if (!Array.isArray(value)) return [];
  let totalBytes = 0;
  return value.slice(0, MAX_ATTACHMENT_COUNT).flatMap((candidate): ChatAttachment[] => {
    if (!candidate || typeof candidate !== 'object') return [];
    const item = candidate as Record<string, unknown>;
    const filename = item['filename'];
    const mime = item['mime'];
    const dataUrl = item['dataUrl'];
    const size = item['size'];
    const role = item['role'];
    if (typeof size === 'number' && (size < 0 || totalBytes + size > MAX_ATTACHMENT_TOTAL_BYTES)) return [];
    if (typeof filename !== 'string' || typeof mime !== 'string') return [];
    const type = supportedAttachmentType(filename);
    if (!type || type.mime !== mime) return [];
    const hasVerifiedDataUrl = typeof dataUrl === 'string' && dataUrl.startsWith(`data:${mime};base64,`);
    const hasAssetReference = typeof item['assetId'] === 'string' && /^[a-f0-9]{64}$/i.test(item['assetId']);
    if (!hasVerifiedDataUrl && !type.text && !hasAssetReference) return [];
    totalBytes += typeof size === 'number' ? size : 0;
    return [{
      id: typeof item['id'] === 'string' ? item['id'] : crypto.randomUUID(),
      filename: filename.slice(0, 180),
      mime,
      size: typeof size === 'number' && Number.isFinite(size) ? size : 0,
      dataUrl: hasVerifiedDataUrl ? dataUrl : '',
      role: role === 'current' || role === 'target' || role === 'reference' ? role : null,
      ...(typeof item['assetId'] === 'string' && /^[a-f0-9]{64}$/i.test(item['assetId']) ? { assetId: item['assetId'] } : {}),
      ...(item['usage'] === 'exact_asset' || item['usage'] === 'visual_reference' ? { usage: item['usage'] } : {}),
      ...(typeof item['referenceLabel'] === 'string' && item['referenceLabel'].trim().length > 0
        && [...item['referenceLabel'].trim()].length <= MAX_REFERENCE_LABEL_LENGTH
        && !/[\u0000-\u001f\u007f]/.test(item['referenceLabel'].trim())
        ? { referenceLabel: item['referenceLabel'].trim() }
        : {}),
    }];
  });
}
