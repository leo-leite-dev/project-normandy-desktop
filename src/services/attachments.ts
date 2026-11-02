import type { ChatAttachment, ChatAttachmentRole } from '../types';

export const MAX_ATTACHMENT_COUNT = 5;
export const MAX_ATTACHMENT_TOTAL_BYTES = 8 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_TEXT_BYTES = 512 * 1024;

const imageMimeTypes = new Set(['image/png', 'image/jpeg', 'image/webp']);
const textMimeExtensions: Record<string, string> = {
  '.txt': 'text/plain', '.log': 'text/plain', '.md': 'text/markdown', '.markdown': 'text/markdown',
  '.csv': 'text/csv', '.json': 'application/json', '.yaml': 'text/yaml', '.yml': 'text/yaml',
  '.xml': 'application/xml', '.html': 'text/html', '.htm': 'text/html', '.css': 'text/css',
  '.js': 'text/javascript', '.jsx': 'text/javascript', '.ts': 'text/typescript', '.tsx': 'text/typescript',
  '.rs': 'text/x-rust', '.py': 'text/x-python', '.toml': 'application/toml', '.ini': 'text/plain',
  '.sql': 'application/sql', '.sh': 'text/x-shellscript', '.ps1': 'text/plain',
};
export function inferAttachmentMime(file: File): string | null {
  const declared = file.type.toLowerCase();
  if (imageMimeTypes.has(declared)) return declared;
  const extension = file.name.toLowerCase().match(/\.[^.]+$/)?.[0];
  return extension ? textMimeExtensions[extension] ?? null : null;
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
    const mime = inferAttachmentMime(file);
    if (!mime) throw new Error(`Formato não suportado: ${file.name}. Use PNG, JPEG, WebP ou arquivos textuais comuns.`);
    const isImage = imageMimeTypes.has(mime);
    const maximum = isImage ? MAX_IMAGE_BYTES : MAX_TEXT_BYTES;
    if (file.size <= 0 || file.size > maximum) throw new Error(`${file.name} excede o limite de ${isImage ? '5 MiB' : '512 KiB'} ou está vazio.`);
    total += file.size;
    if (total > MAX_ATTACHMENT_TOTAL_BYTES) throw new Error('O total de anexos por mensagem deve ser de até 8 MiB.');
    const buffer = await file.arrayBuffer();
    if (!isImage) {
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
  return null;
}

export function attachmentDisplaySize(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KiB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MiB`;
}

export function attachmentAccept(): string {
  const image = [...imageMimeTypes].join(',');
  const text = Object.keys(textMimeExtensions).join(',');
  return `${image},${text}`;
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
    const isSupportedImage = typeof mime === 'string' && imageMimeTypes.has(mime);
    const isSupportedText = typeof mime === 'string' && Object.values(textMimeExtensions).includes(mime);
    if (typeof filename !== 'string' || (typeof mime !== 'string') || (!isSupportedImage && !isSupportedText)) return [];
    if (isSupportedImage && (typeof dataUrl !== 'string' || !dataUrl.startsWith(`data:${mime};base64,`))) return [];
    totalBytes += typeof size === 'number' ? size : 0;
    return [{
      id: typeof item['id'] === 'string' ? item['id'] : crypto.randomUUID(),
      filename: filename.slice(0, 180),
      mime,
      size: typeof size === 'number' && Number.isFinite(size) ? size : 0,
      dataUrl: typeof dataUrl === 'string' ? dataUrl : '',
      role: role === 'current' || role === 'target' ? role : null,
    }];
  });
}
