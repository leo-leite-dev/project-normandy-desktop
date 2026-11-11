import { describe, expect, it } from 'vitest';
import { attachmentRoleLabel, attachmentUsageLabel, modelSupportsAttachments, prepareAttachments, restoreHistoricalAttachments } from './attachments';
import type { Provider } from './opencode';

const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

function fixtureFile(name: string, type: string, bytes: Uint8Array): File {
  const file = new File([bytes], name, { type });
  Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.slice().buffer });
  return file;
}

describe('validação e preservação de anexos', () => {
  it('prepara uma imagem como data URL real e preserva seu papel de comparação', async () => {
    const current = await prepareAttachments([fixtureFile('atual.png', 'image/png', pngBytes)], 'current');
    const target = await prepareAttachments([fixtureFile('objetivo.png', 'image/png', pngBytes)], 'target');
    expect(current[0]?.dataUrl.startsWith('data:image/png;base64,')).toBe(true);
    expect(current[0]?.role).toBe('current');
    expect(target[0]?.role).toBe('target');
    expect(attachmentRoleLabel(current[0]!.role)).toBe('ATUAL — Como está hoje');
    expect(attachmentRoleLabel(target[0]!.role)).toBe('OBJETIVO — Como quero que fique');
  });

  it('aceita PDF suportado e recusa formatos desconhecidos, imagens grandes e texto inválido', async () => {
    const pdf = await prepareAttachments([fixtureFile('arquivo.pdf', 'application/pdf', new TextEncoder().encode('%PDF-1.7\n'))]);
    expect(pdf[0]).toMatchObject({ filename: 'arquivo.pdf', mime: 'application/pdf' });
    expect(pdf[0]?.dataUrl.startsWith('data:application/pdf;base64,')).toBe(true);
    await expect(prepareAttachments([fixtureFile('arquivo.exe', 'application/x-msdownload', new Uint8Array([0]))])).rejects.toThrow('Formato não suportado');
    const oversized = new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'big.png', { type: 'image/png' });
    await expect(prepareAttachments([oversized])).rejects.toThrow('limite de 5 MiB');
    await expect(prepareAttachments([fixtureFile('invalido.txt', 'text/plain', new Uint8Array([0xff]))])).rejects.toThrow(/utf-8/i);
  });

  it('só permite anexos quando o modelo selecionado confirma a modalidade no catálogo', () => {
    const providers: Provider[] = [{ id: 'openai', models: {
      vision: { id: 'vision', capabilities: { input: { image: true, text: true } } },
      imageWithoutText: { id: 'imageWithoutText', capabilities: { input: { image: true, text: false } } },
      text: { id: 'text', capabilities: { input: { image: false, text: true } } },
    } }];
    expect(modelSupportsAttachments('openai', 'vision', providers, true)).toBe(true);
    expect(modelSupportsAttachments('openai', 'imageWithoutText', providers, true)).toBe(false);
    expect(modelSupportsAttachments('openai', 'text', providers, true)).toBe(false);
    expect(modelSupportsAttachments(undefined, undefined, providers, true)).toBe(false);
  });

  it('restaura só URLs de imagem data com metadados permitidos do histórico', () => {
    const restored = restoreHistoricalAttachments([
      { id: 'part1', filename: 'current.png', mime: 'image/png', size: 11, dataUrl: 'data:image/png;base64,AA==', role: 'current' },
      { id: 'part2', filename: 'unsafe.png', mime: 'image/png', size: 20, dataUrl: 'C:/private/unsafe.png', role: 'target' },
    ]);
    expect(restored).toHaveLength(1);
    expect(restored[0]?.role).toBe('current');
    expect(restored[0]?.dataUrl.startsWith('data:image/png;base64,')).toBe(true);
  });

  it('exibe claramente asset exato e cada referência visual no contexto do anexo', () => {
    expect(attachmentUsageLabel({ id: 'asset', filename: 'sun.png', mime: 'image/png', size: 4, dataUrl: 'data:image/png;base64,AAAA', role: null, usage: 'exact_asset' })).toBe('ARQUIVO EXATO · sun.png');
    expect(attachmentUsageLabel({ id: 'current', filename: 'current.png', mime: 'image/png', size: 4, dataUrl: 'data:image/png;base64,AAAA', role: 'current', usage: 'visual_reference' })).toBe('REFERÊNCIA VISUAL · ATUAL · current.png');
    expect(attachmentUsageLabel({ id: 'target', filename: 'target.png', mime: 'image/png', size: 4, dataUrl: 'data:image/png;base64,AAAA', role: 'target', usage: 'visual_reference' })).toBe('REFERÊNCIA VISUAL · OBJETIVO · target.png');
    expect(attachmentUsageLabel({ id: 'reference', filename: 'analysis.png', mime: 'image/png', size: 4, dataUrl: 'data:image/png;base64,AAAA', role: 'reference', usage: 'visual_reference' })).toBe('REFERÊNCIA VISUAL · analysis.png');
    expect(attachmentUsageLabel({ id: 'reference-labelled', filename: 'layout.png', mime: 'image/png', size: 4, dataUrl: 'data:image/png;base64,AAAA', role: 'reference', usage: 'visual_reference', referenceLabel: 'Layout geral' })).toBe('REFERÊNCIA VISUAL · Layout geral · layout.png');
  });

  it('restaura rótulos opcionais na ordem do histórico sem descartar as imagens', () => {
    const restored = restoreHistoricalAttachments([
      { id: 'first', filename: 'layout.png', mime: 'image/png', size: 4, dataUrl: 'data:image/png;base64,AAAA', role: 'reference', usage: 'visual_reference', referenceLabel: 'Layout geral' },
      { id: 'second', filename: 'menu.png', mime: 'image/png', size: 4, dataUrl: 'data:image/png;base64,BBBB', role: 'reference', usage: 'visual_reference', referenceLabel: 'Menu' },
      { id: 'third', filename: 'player.png', mime: 'image/png', size: 4, dataUrl: 'data:image/png;base64,CCCC', role: 'reference', usage: 'visual_reference', referenceLabel: `${'x'.repeat(41)}` },
    ]);
    expect(restored.map((attachment) => [attachment.filename, attachment.referenceLabel])).toEqual([
      ['layout.png', 'Layout geral'], ['menu.png', 'Menu'], ['player.png', undefined],
    ]);
  });
});
