import type { ChatAttachment } from '../types';

export type ProjectAssetCategoryId = 'images' | 'audio' | 'video' | 'models' | 'documents' | 'data' | 'other';

export interface ProjectAssetCategoryDefinition {
  id: ProjectAssetCategoryId;
  label: string;
}

export const PROJECT_ASSET_CATEGORIES: readonly ProjectAssetCategoryDefinition[] = [
  { id: 'images', label: 'Imagens' },
  { id: 'audio', label: 'Áudios' },
  { id: 'video', label: 'Vídeos' },
  { id: 'models', label: 'Modelos 3D' },
  { id: 'documents', label: 'Documentos e textos' },
  { id: 'data', label: 'Dados' },
  { id: 'other', label: 'Outros' },
];

export interface ProjectAssetFileType {
  extension: string;
  mime: string;
  category: ProjectAssetCategoryId;
  maxBytes: number;
  text: boolean;
}

const MIB = 1024 * 1024;
const CHAT_TEXT_ATTACHMENT_BYTES = 512 * 1024;
const CHAT_BINARY_ATTACHMENT_BYTES = 8 * MIB;
const CHAT_IMAGE_ATTACHMENT_BYTES = 5 * MIB;

export const PROJECT_ASSET_FILE_TYPES: readonly ProjectAssetFileType[] = [
  { extension: '.png', mime: 'image/png', category: 'images', maxBytes: 5 * MIB, text: false },
  { extension: '.jpg', mime: 'image/jpeg', category: 'images', maxBytes: 5 * MIB, text: false },
  { extension: '.jpeg', mime: 'image/jpeg', category: 'images', maxBytes: 5 * MIB, text: false },
  { extension: '.webp', mime: 'image/webp', category: 'images', maxBytes: 5 * MIB, text: false },
  { extension: '.mp3', mime: 'audio/mpeg', category: 'audio', maxBytes: 32 * MIB, text: false },
  { extension: '.wav', mime: 'audio/wav', category: 'audio', maxBytes: 32 * MIB, text: false },
  { extension: '.ogg', mime: 'audio/ogg', category: 'audio', maxBytes: 32 * MIB, text: false },
  { extension: '.opus', mime: 'audio/ogg', category: 'audio', maxBytes: 32 * MIB, text: false },
  { extension: '.flac', mime: 'audio/flac', category: 'audio', maxBytes: 32 * MIB, text: false },
  { extension: '.m4a', mime: 'audio/mp4', category: 'audio', maxBytes: 32 * MIB, text: false },
  { extension: '.aac', mime: 'audio/aac', category: 'audio', maxBytes: 32 * MIB, text: false },
  { extension: '.mp4', mime: 'video/mp4', category: 'video', maxBytes: 64 * MIB, text: false },
  { extension: '.webm', mime: 'video/webm', category: 'video', maxBytes: 64 * MIB, text: false },
  { extension: '.glb', mime: 'model/gltf-binary', category: 'models', maxBytes: 32 * MIB, text: false },
  { extension: '.gltf', mime: 'model/gltf+json', category: 'models', maxBytes: 32 * MIB, text: true },
  { extension: '.pdf', mime: 'application/pdf', category: 'documents', maxBytes: 16 * MIB, text: false },
  { extension: '.txt', mime: 'text/plain', category: 'documents', maxBytes: 8 * MIB, text: true },
  { extension: '.md', mime: 'text/markdown', category: 'documents', maxBytes: 8 * MIB, text: true },
  { extension: '.markdown', mime: 'text/markdown', category: 'documents', maxBytes: 8 * MIB, text: true },
  { extension: '.log', mime: 'text/plain', category: 'documents', maxBytes: 8 * MIB, text: true },
  { extension: '.html', mime: 'text/html', category: 'documents', maxBytes: 8 * MIB, text: true },
  { extension: '.htm', mime: 'text/html', category: 'documents', maxBytes: 8 * MIB, text: true },
  { extension: '.css', mime: 'text/css', category: 'documents', maxBytes: 8 * MIB, text: true },
  { extension: '.js', mime: 'text/javascript', category: 'documents', maxBytes: 8 * MIB, text: true },
  { extension: '.jsx', mime: 'text/javascript', category: 'documents', maxBytes: 8 * MIB, text: true },
  { extension: '.ts', mime: 'text/typescript', category: 'documents', maxBytes: 8 * MIB, text: true },
  { extension: '.tsx', mime: 'text/typescript', category: 'documents', maxBytes: 8 * MIB, text: true },
  { extension: '.rs', mime: 'text/x-rust', category: 'documents', maxBytes: 8 * MIB, text: true },
  { extension: '.py', mime: 'text/x-python', category: 'documents', maxBytes: 8 * MIB, text: true },
  { extension: '.ini', mime: 'text/plain', category: 'documents', maxBytes: 8 * MIB, text: true },
  { extension: '.sql', mime: 'application/sql', category: 'data', maxBytes: 8 * MIB, text: true },
  { extension: '.sh', mime: 'text/x-shellscript', category: 'documents', maxBytes: 8 * MIB, text: true },
  { extension: '.ps1', mime: 'text/plain', category: 'documents', maxBytes: 8 * MIB, text: true },
  { extension: '.rtf', mime: 'application/rtf', category: 'documents', maxBytes: 8 * MIB, text: true },
  { extension: '.csv', mime: 'text/csv', category: 'data', maxBytes: 8 * MIB, text: true },
  { extension: '.json', mime: 'application/json', category: 'data', maxBytes: 8 * MIB, text: true },
  { extension: '.xml', mime: 'application/xml', category: 'data', maxBytes: 8 * MIB, text: true },
  { extension: '.yaml', mime: 'text/yaml', category: 'data', maxBytes: 8 * MIB, text: true },
  { extension: '.yml', mime: 'text/yaml', category: 'data', maxBytes: 8 * MIB, text: true },
  { extension: '.toml', mime: 'application/toml', category: 'data', maxBytes: 8 * MIB, text: true },
  { extension: '.bin', mime: 'application/octet-stream', category: 'other', maxBytes: 10 * MIB, text: false },
  { extension: '.zip', mime: 'application/zip', category: 'other', maxBytes: 10 * MIB, text: false },
];

const typeByExtension = new Map(PROJECT_ASSET_FILE_TYPES.map((type) => [type.extension, type]));

export function projectAssetFileType(filename: string): ProjectAssetFileType | null {
  const extension = filename.toLocaleLowerCase().match(/\.[^.]+$/)?.[0];
  return extension ? typeByExtension.get(extension) ?? null : null;
}

export function projectAssetCategoryForMime(mime: string, filename = ''): ProjectAssetCategoryId {
  const extensionMatch = projectAssetFileType(filename);
  if (extensionMatch && extensionMatch.mime === mime.toLocaleLowerCase()) return extensionMatch.category;
  return PROJECT_ASSET_FILE_TYPES.find((type) => type.mime === mime.toLocaleLowerCase())?.category ?? 'other';
}

export function projectAssetCategoryLabel(category: ProjectAssetCategoryId): string {
  return PROJECT_ASSET_CATEGORIES.find((item) => item.id === category)?.label ?? 'Outros';
}

export function projectAssetAttachmentLimit(filename: string): number {
  const type = projectAssetFileType(filename);
  if (!type) return 0;
  const chatMaximum = type.category === 'images' ? CHAT_IMAGE_ATTACHMENT_BYTES
    : type.text ? CHAT_TEXT_ATTACHMENT_BYTES : CHAT_BINARY_ATTACHMENT_BYTES;
  return Math.min(type.maxBytes, chatMaximum);
}

export function projectAssetFileAccept(): string {
  return PROJECT_ASSET_FILE_TYPES.map((type) => type.extension).join(',');
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)));
  }
  return btoa(binary);
}

export async function prepareProjectAssetFiles(files: File[]): Promise<ChatAttachment[]> {
  if (files.length > 100) throw new Error('Importe no máximo 100 arquivos por vez em Assets.');
  const prepared: ChatAttachment[] = [];
  let totalBytes = 0;
  const maxBatchBytes = 64 * MIB;
  for (const file of files) {
    const type = projectAssetFileType(file.name);
    if (!type) throw new Error(`Formato não suportado para Assets: ${file.name}.`);
    if (!file.size || file.size > type.maxBytes) {
      throw new Error(`${file.name} excede o limite de ${Math.round(type.maxBytes / MIB)} MiB para ${projectAssetCategoryLabel(type.category)} ou está vazio.`);
    }
    totalBytes += file.size;
    if (totalBytes > maxBatchBytes) throw new Error('A seleção excede o limite temporário de 64 MiB por importação. Importe menos arquivos por vez.');
    const buffer = await file.arrayBuffer();
    if (type.text) {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
      if (text.includes('\u0000')) throw new Error(`${file.name} contém bytes nulos e não é um arquivo textual válido.`);
    }
    const filename = file.name.replace(/[\\/\u0000-\u001f\u007f]/g, '_').slice(0, 180) || 'asset';
    prepared.push({
      id: crypto.randomUUID(), filename, mime: type.mime, size: buffer.byteLength,
      dataUrl: `data:${type.mime};base64,${arrayBufferToBase64(buffer)}`, role: null, usage: 'exact_asset',
    });
  }
  return prepared;
}
