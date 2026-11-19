import { describe, expect, it } from 'vitest';
import type { ChatAttachment } from '../types';
import { selectVisualAssetsForExport, visualAssetProjectInstruction } from './visual-asset-intent';

describe('seleção explícita de asset para Mudar visual', () => {
  it('preserva a imagem marcada entre anexos homônimos e instrui o caminho exato no staging', () => {
    const reference: ChatAttachment = {
      id: 'first-image', filename: 'logo.png', mime: 'image/png', size: 12, dataUrl: 'data:image/png;base64,AAAA',
      role: 'reference', usage: 'visual_reference', visualAssetIntent: 'visual_reference', assetId: '1'.repeat(64),
    };
    const selected: ChatAttachment = {
      id: 'second-image', filename: 'logo.png', mime: 'image/png', size: 14, dataUrl: 'data:image/png;base64,BBBB',
      role: 'reference', usage: 'visual_reference', visualAssetIntent: 'use_in_project', assetId: '2'.repeat(64),
    };

    const result = selectVisualAssetsForExport([reference, selected]);

    expect(result).toEqual({ kind: 'selected', attachments: [selected] });
    if (result.kind !== 'selected') throw new Error('A imagem explicitamente selecionada deveria ser retornada.');
    const attachment = result.attachments[0]!;
    const instruction = visualAssetProjectInstruction({
      attachmentId: attachment.id,
      assetId: attachment.assetId!,
      sha256: attachment.assetId!,
      path: 'C:/repo-worktrees/feature/public/logo.png',
      relativePath: 'public/logo.png',
    });
    expect(instruction).toContain('"relativePath":"public/logo.png"');
    expect(instruction).not.toContain('C:/repo-worktrees');
    expect(instruction).toContain('"assetId":"' + '2'.repeat(64) + '"');
    expect(instruction).not.toContain('src/assets/logo.png');
    expect(instruction).toContain('solicite esclarecimento em vez de ignorar a imagem');
  });

  it('mantém todas as seleções de projeto e exclui referências visuais', () => {
    const make = (id: string, intent: 'visual_reference' | 'use_in_project') => ({
      id, filename: `${id}.png`, mime: 'image/png', size: 8, dataUrl: 'data:image/png;base64,AAAA',
      role: 'reference' as const, usage: 'visual_reference' as const, visualAssetIntent: intent, assetId: id.repeat(64).slice(0, 64),
    });
    expect(selectVisualAssetsForExport([make('a', 'use_in_project'), make('b', 'visual_reference'), make('c', 'use_in_project')]))
      .toMatchObject({ kind: 'selected', attachments: [{ id: 'a' }, { id: 'c' }] });
  });
});
