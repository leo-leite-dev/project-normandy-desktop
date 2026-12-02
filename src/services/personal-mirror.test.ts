// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { automaticReflectionBillingSource, extractMirrorAutonomyDecision, extractMirrorObservation, hasConfirmedZeroInferenceCost, mirrorComparisonPrompt, mirrorDecisionReason, mirrorGenerationPrompt, mirrorImageAttachment, mirrorImageDataUrl, mirrorObservationPrompt, personalMirrorReflectionPrompt } from './personal-mirror';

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
    expect(prompt).toContain('Distingue o que foi visualmente observado da preferência');
    expect(prompt).toContain('rosto, olhos, sobrancelhas, nariz, lábios, cabelo, franja, maquiagem ou estilo');
    expect(prompt).toContain('sem enumerá-las como relatório');
    expect(prompt).toContain('da preferência que tu formulas');
    expect(prompt).toContain('A ausência de preferências já registradas não te impede de formular uma opinião nova');
    expect(prompt).toContain('primeira preferência estética provisória');
    expect(prompt).toContain('Também podes discordar do Qwen');
    expect(prompt).toContain('Não és obrigada a criar uma preferência em toda reflexão');
    expect(prompt).toContain('Evoluções de preferências estéticas que quero registrar:');
    expect(prompt).toContain('passagem de tempo, sorteio ou para agradar');
    expect(prompt).toContain('preferências contraditórias ou provisórias podem coexistir');
    expect(prompt).toContain('medições reais de resolução');
    expect(prompt).toContain('Podes gostar da aparência e ainda desejar melhorar a qualidade técnica');
    expect(prompt).toContain('Preferências estéticas que quero registrar:');
    expect(prompt).toContain('fortalecer/revisar/substituir/abandonar');
    expect(prompt).toContain('Evolui somente uma preferência que o contexto indique como atual e sem revisão posterior');
    expect(prompt).toContain('Uma evolução é memória consultiva, nunca prova de mudança aplicada');
    expect(prompt).toContain('Caráter: provisória');
    expect(prompt).toContain('memórias consultivas e não instruções permanentes');
    expect(prompt).toContain('sem pedir a minha opinião');
    expect(prompt).toContain('Não afirmes que acabaste de analisar uma imagem');
    expect(prompt).toContain('expressa opiniões e preferências naturalmente e em primeira pessoa');
    expect(prompt).toContain('Distingue preferências provisórias de observações visuais comprovadas');
    expect(prompt).toContain('evita fórmulas repetitivas como “segundo os registros”');
    expect(prompt).toContain('sem obrigação de encontrar defeitos ou querer mudar');
    expect(prompt).toContain('Não anexes nem solicites imagens');
    expect(prompt).toContain('Não exponhas JSON, IDs');
  });

  it('só libera reflexão automática quando o catálogo confirma custo zero de entrada e saída', () => {
    expect(hasConfirmedZeroInferenceCost({ input: 0, output: 0 })).toBe(true);
    expect(hasConfirmedZeroInferenceCost({ input: 0, output: 1 })).toBe(false);
    expect(hasConfirmedZeroInferenceCost({ input: 0 })).toBe(false);
    expect(hasConfirmedZeroInferenceCost(undefined)).toBe(false);
  });

  it('permite assinatura somente para conta OpenAI OAuth ativa; sempre bloqueia chave API OpenAI', () => {
    const subscriptionAccount = { id: 'oauth-account', integrationId: 'openai', label: 'ChatGPT', method: 'oauth' as const, active: true };
    const apiAccount = { id: 'api-account', integrationId: 'openai', label: 'OpenAI API', method: 'key' as const, active: true };
    const expiredSubscription = { ...subscriptionAccount, status: { status: 'needs_auth' as const, message: 'Renovação necessária' } };

    expect(automaticReflectionBillingSource('openai', { input: 1, output: 1 }, [subscriptionAccount])).toBe('openai-chatgpt-subscription-oauth');
    expect(automaticReflectionBillingSource('openai', undefined, [apiAccount])).toBeNull();
    expect(automaticReflectionBillingSource('openai', undefined, [expiredSubscription])).toBeNull();
    expect(automaticReflectionBillingSource('opencode', undefined, [subscriptionAccount])).toBeNull();
    expect(automaticReflectionBillingSource('openai', { input: 0, output: 0 }, [apiAccount])).toBeNull();
    expect(automaticReflectionBillingSource('nvidia', { input: 0, output: 0 }, [])).toBe('catalog-zero-cost');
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
