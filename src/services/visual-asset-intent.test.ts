import { describe, expect, it } from 'vitest';
import type { ChatAttachment } from '../types';
import { selectVisualAssetsForExport, visualAssetProjectInstruction } from './visual-asset-intent';

describe('seleção explícita de asset para Mudar visual', () => {
  it('preserva a imagem marcada entre anexos homônimos e instrui o caminho absoluto exato', () => {
    const reference: ChatAttachment = {
      id: 'first-image', filename: 'logo.png', mime: 'image/png', size: 12, dataUrl: 'data:image/png;base64,AAAA',
      role: 'reference', usage: 'visual_reference', visualAssetIntent: 'visual_reference', assetId: '1'.repeat(64),
    };
    const selected: ChatAttachment = {
      id: 'second-image', filename: 'logo.png', mime: 'image/png', size: 14, dataUrl: 'data:image/png;base64,BBBB',
      role: 'reference', usage: 'visual_reference', visualAssetIntent: 'use_in_project', assetId: '2'.repeat(64),
    };

    const result = selectVisualAssetsForExport([reference, selected]);

    expect(result).toEqual({ kind: 'selected', attachment: selected });
    if (result.kind !== 'selected') throw new Error('A imagem explicitamente selecionada deveria ser única.');
    const instruction = visualAssetProjectInstruction({
      attachmentId: result.attachment.id,
      assetId: result.attachment.assetId!,
      sha256: result.attachment.assetId!,
      path: 'C:/repo-worktrees/feature/public/logo.png',
      relativePath: 'public/logo.png',
    });
    expect(instruction).toContain('C:/repo-worktrees/feature/public/logo.png');
    expect(instruction).toContain('"assetId":"' + '2'.repeat(64) + '"');
    expect(instruction).not.toContain('src/assets/logo.png');
    expect(instruction).toContain('não selecione por nome, histórico ou data e não use fallback');
  });
});
