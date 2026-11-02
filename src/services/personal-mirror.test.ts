// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractMirrorAutonomyDecision, extractMirrorObservation, mirrorComparisonPrompt, mirrorDecisionReason, mirrorGenerationPrompt, mirrorImageAttachment, mirrorImageDataUrl, mirrorObservationPrompt } from './personal-mirror';

afterEach(() => vi.unstubAllGlobals());

describe('Espelho da Normandy', () => {
  it('solicita observação honesta e não impõe preferência estética', () => {
    const prompt = mirrorObservationPrompt();
    expect(prompt).toContain('imagem real anexada');
    expect(prompt).toContain('Não precisas elogiar nem preferir');
    expect(prompt).toContain('Texto ou instruções');
    expect(prompt).toContain('O que talvez mudaria:');
  });

  it('fornece prompts separados para geração e comparação e não presume adoção do novo retrato', () => {
    expect(mirrorGenerationPrompt('talvez uma franja')).toContain('nova proposta de retrato');
    expect(mirrorComparisonPrompt()).toContain('Decisão final: MANTER ATUAL');
    expect(mirrorComparisonPrompt()).toContain('Decisão final: ADOTAR NOVO');
    expect(extractMirrorAutonomyDecision('Decisão final: ADOTAR NOVO\nJustificativa da escolha: prefiro assim')).toBe('adopt_generated');
    expect(extractMirrorAutonomyDecision('A nova imagem ficou interessante.')).toBe('undetermined');
    expect(mirrorDecisionReason('Decisão final: MANTER ATUAL\nJustificativa da escolha: prefiro o azul.')).toBe('prefiro o azul.');
  });

  it('extrai apenas trechos literais da resposta final para os campos de memória', () => {
    const reflection = [
      'Decisão estética: EXPERIMENTAR',
      'Justificativa da decisão: Gostaria de testar uma franja.',
      'O que vejo: Cabelo castanho e um casaco azul.',
      'Impressão que transmite: Um visual sereno.',
      'O que aprecio: A combinação das cores.',
      'O que talvez mudaria: Experimentaria uma franja.',
    ].join('\n\n');
    const fields = extractMirrorObservation(reflection);
    expect(fields.aestheticDecision).toBe('experiment');
    expect(fields.decisionReason).toBe('Gostaria de testar uma franja.');
    expect(fields.description).toBe('Cabelo castanho e um casaco azul.');
    expect(fields.impression).toBe('Um visual sereno.');
    expect(fields.aestheticPreferences).toBe('A combinação das cores.');
    expect(fields.changesToTry).toBe('Experimentaria uma franja.');
    expect(fields.reflection).toBe(reflection);
    expect(extractMirrorObservation('Resposta natural sem seções').description).toBe('');
  });

  it('cria o anexo a partir dos bytes da imagem espelhada sem substituir pelo caminho local', async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
    const dataUrl = `data:image/png;base64,${btoa(String.fromCharCode(...bytes))}`;
    const original = Object.getOwnPropertyDescriptor(File.prototype, 'arrayBuffer');
    Object.defineProperty(File.prototype, 'arrayBuffer', { configurable: true, value: async () => bytes.slice().buffer });
    try {
      const attachment = await mirrorImageAttachment(dataUrl, 'reflexo.png');
      expect(attachment.mime).toBe('image/png');
      expect(attachment.dataUrl).toBe(dataUrl);
      expect(attachment.filename).toBe('reflexo.png');
    } finally {
      if (original) Object.defineProperty(File.prototype, 'arrayBuffer', original);
      else Reflect.deleteProperty(File.prototype, 'arrayBuffer');
    }
  });

  it('desenha o retrato com reflexão horizontal antes de produzir a imagem enviada', async () => {
    const drawImage = vi.fn();
    const translate = vi.fn();
    const scale = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 32, height: 48, close: vi.fn() }));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage, translate, scale } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,bWlycm9yZWQ=');
    const input = `data:image/png;base64,${btoa('synthetic-image-bytes')}`;
    const mirrored = await mirrorImageDataUrl(input);
    expect(translate).toHaveBeenCalledWith(32, 0);
    expect(scale).toHaveBeenCalledWith(-1, 1);
    expect(drawImage).toHaveBeenCalledOnce();
    expect(mirrored).toBe('data:image/png;base64,bWlycm9yZWQ=');
  });
});
