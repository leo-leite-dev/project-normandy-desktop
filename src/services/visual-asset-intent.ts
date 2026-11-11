import type { ChatAttachment, ProjectVisualAssetSelection } from '../types';

export type VisualAssetIntentSelection =
  | { kind: 'none' }
  | { kind: 'selected'; attachment: ChatAttachment }
  | { kind: 'ambiguous'; count: number }
  | { kind: 'missing' };

export type VisualAssetProjectFile = ProjectVisualAssetSelection;

export function selectVisualAssetsForExport(attachments: readonly ChatAttachment[]): VisualAssetIntentSelection {
  const explicitlySelected = attachments.filter((attachment) => attachment.visualAssetIntent === 'use_in_project');
  if (explicitlySelected.length === 0) return { kind: 'none' };
  const unique = [...new Map(explicitlySelected.map((attachment) => [attachment.assetId ?? attachment.id, attachment])).values()];
  if (unique.some((attachment) => !attachment.mime.startsWith('image/')
    || typeof attachment.assetId !== 'string' || !/^[a-f0-9]{64}$/i.test(attachment.assetId))) return { kind: 'missing' };
  if (unique.length > 1) return { kind: 'ambiguous', count: unique.length };
  return { kind: 'selected', attachment: unique[0]! };
}

export function visualAssetProjectInstruction(file: VisualAssetProjectFile): string {
  const absolutePath = /^[a-z]:[\\/]/i.test(file.path) || /^\\\\[^\\]/.test(file.path) || file.path.startsWith('/');
  if (!file.attachmentId || !/^[a-f0-9]{64}$/i.test(file.assetId) || file.sha256 !== file.assetId
    || !absolutePath || /[\u0000-\u001f]/.test(file.path) || !file.relativePath || /[\u0000-\u001f]/.test(file.relativePath)) {
    throw new Error('Os metadados do arquivo de projeto não correspondem à imagem explicitamente selecionada.');
  }
  return `\n\nARQUIVO ORIGINAL SELECIONADO — USO OBRIGATÓRIO: a imagem escolhida explicitamente como “Usar no projeto” já está disponível na worktree ativa. Use esse caminho absoluto exato, preservando os bytes; não selecione por nome, histórico ou data e não use fallback. Os metadados abaixo identificam o conteúdo por SHA-256.\nASSET_ORIGINAL_SELECIONADO_JSON: ${JSON.stringify(file)}`;
}
