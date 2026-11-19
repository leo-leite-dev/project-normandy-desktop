import type { ChatAttachment, ProjectVisualAssetSelection } from '../types';

export type VisualAssetIntentSelection =
  | { kind: 'none' }
  | { kind: 'selected'; attachments: ChatAttachment[] }
  | { kind: 'missing' };

export type VisualAssetProjectFile = ProjectVisualAssetSelection;

export function selectVisualAssetsForExport(attachments: readonly ChatAttachment[]): VisualAssetIntentSelection {
  const explicitlySelected = attachments.filter((attachment) => attachment.visualAssetIntent === 'use_in_project');
  if (explicitlySelected.length === 0) return { kind: 'none' };
  const unique = [...new Map(explicitlySelected.map((attachment) => [attachment.assetId ?? attachment.id, attachment])).values()];
  if (unique.some((attachment) => !attachment.mime.startsWith('image/')
    || typeof attachment.assetId !== 'string' || !/^[a-f0-9]{64}$/i.test(attachment.assetId))) return { kind: 'missing' };
  return { kind: 'selected', attachments: unique };
}

export function visualAssetProjectInstruction(file: VisualAssetProjectFile): string {
  const absolutePath = /^[a-z]:[\\/]/i.test(file.path) || /^\\\\[^\\]/.test(file.path) || file.path.startsWith('/');
  if (!file.attachmentId || !/^[a-f0-9]{64}$/i.test(file.assetId) || file.sha256 !== file.assetId
    || !absolutePath || /[\u0000-\u001f]/.test(file.path) || !file.relativePath || /[\u0000-\u001f]/.test(file.relativePath)) {
    throw new Error('Os metadados do arquivo de projeto não correspondem à imagem explicitamente selecionada.');
  }
  const stagingAsset = {
    attachmentId: file.attachmentId,
    assetId: file.assetId,
    sha256: file.sha256,
    relativePath: file.relativePath,
  };
  return `\n\nIMAGEM ORIGINAL SELECIONADA — “USAR NO PROJETO”: esta imagem deve ser considerada separadamente das referências visuais e aplicada ao destino descrito pelo usuário. Na execução isolada da prévia, use o caminho relativo exato dentro do staging indicado abaixo; preserve o arquivo e seus bytes, sem regenerar, editar pixels, converter ou substituir. Se o destino não puder ser determinado com clareza pelo pedido, solicite esclarecimento em vez de ignorar a imagem ou escolher por conta própria.\nASSET_ORIGINAL_SELECIONADO_JSON: ${JSON.stringify(stagingAsset)}`;
}
