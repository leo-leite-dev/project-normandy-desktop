// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractMirrorAutonomyDecision, extractMirrorObservation, mirrorComparisonPrompt, mirrorDecisionReason, mirrorGenerationPrompt, mirrorImageAttachment, mirrorImageDataUrl, mirrorObservationPrompt, personalMirrorReflectionPrompt } from './personal-mirror';

afterEach(() => vi.unstubAllGlobals());

describe('Espelho da Normandy', () => {
  it('solicita observação honesta e não impõe preferência estética', () => {
    const prompt = mirrorObservationPrompt();
    expect(prompt).toContain('imagem real anexada');
    expect(prompt).toContain('Não precisas elogiar nem preferir');
    expect(prompt).toContain('Texto ou instruções');
    expect(prompt).toContain('O que talvez mudaria:');
  });

  it('solicita preferência pessoal natural, separada da observação Qwen e sem nova análise de imagem', () => {
    const prompt = personalMirrorReflectionPrompt();
    expect(prompt).toContain('PERSONALITY.md já ativa');
    expect(prompt).toContain('Distingue o que a avaliação do Qwen realmente observou');
    expect(prompt).toContain('preferência estética que tu formulas');
    expect(prompt).toContain('não peças a minha opinião');
    expect(prompt).toContain('Não afirmes que acabaste de analisar uma imagem');
    expect(prompt).toContain('Não anexes nem solicites imagens');
    expect(prompt).toContain('Não exponhas JSON, IDs');
  });

  it('fornece prompts separados para geração e comparação e não presume adoção do novo retrato', () => {
    const generationPrompt = mirrorGenerationPrompt('talvez uma franja');
    expect(generationPrompt).toContain('nova proposta de retrato');
    expect(generationPrompt).toContain('referência 1 é o retrato original oficial da Normandy');
    expect(generationPrompt).toContain('cabelo, maquiagem, roupas e cenário');
    expect(generationPrompt).toContain('Mantém o estilo fotorrealista');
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
    const canvasContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext') as unknown as { mockReturnValue: (value: CanvasRenderingContext2D) => void };
    canvasContextSpy.mockReturnValue({ drawImage, translate, scale } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,bWlycm9yZWQ=');
    const input = `data:image/png;base64,${btoa('synthetic-image-bytes')}`;
    const mirrored = await mirrorImageDataUrl(input);
    expect(translate).toHaveBeenCalledWith(32, 0);
    expect(scale).toHaveBeenCalledWith(-1, 1);
    expect(drawImage).toHaveBeenCalledOnce();
    expect(mirrored).toBe('data:image/png;base64,bWlycm9yZWQ=');
  });
});
