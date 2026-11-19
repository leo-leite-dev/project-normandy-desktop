import { describe, expect, it, vi } from 'vitest';
import type { LocalMirrorVisionRunResult, MirrorMemory } from '../types';
import { runLocalMirrorAutonomy } from './local-mirror-autonomy';

const memory: MirrorMemory = {
  schemaVersion: 1,
  currentPortrait: { versionId: 'current', source: 'snapshot', reference: 'snapshots/current.png', filename: 'current.png', mime: 'image/png', mirrored: false },
  portraitHistory: [{ versionId: 'candidate', source: 'snapshot', reference: 'snapshots/candidate.png', filename: 'Experimento estético local', mime: 'image/png', mirrored: false, origin: 'generated-not-selected', generatorProviderId: 'local', generatorModelId: 'flux.2-klein-4b' }],
  autonomyEnabled: false,
  localAutonomyEnabled: true,
  lastObservation: null,
  history: [],
  aestheticPreferences: [{
    id: 'aesthetic-pref-fixture', characteristic: 'iluminação', preference: 'luz azul suave',
    justification: 'Preferência explícita de fixture para testar o fluxo sem inferência.',
    origin: 'personal_reflection', maturity: 'provisional', recordedAt: 1,
    sourceEvaluationId: 'eval-previous', sourceSessionId: 'ses-fixture',
    sourceUserMessageId: 'msg-fixture-user', sourceAssistantMessageId: 'msg-fixture-assistant',
  }],
};

function evaluation(
  recommendation: LocalMirrorVisionRunResult['evaluation']['recommendation'],
): LocalMirrorVisionRunResult {
  return {
    evaluation: {
      id: 'eval-analysis', kind: 'analysis', portraitVersionId: 'current', comparedPortraitVersionId: null,
      response: 'SIMULADO: relatório completo não deve virar prompt FLUX.',
      aestheticIntent: recommendation === 'experiment' ? 'SIMULADO: testar luz azul suave com elementos digitais registrados.' : null,
      recommendation, identityPreservation: null, photorealisticStyle: null, evaluatedAt: 1,
      modelId: 'Qwen3-VL-2B-Instruct-Q4_K_M', elapsedMs: 0, vulkanDevice: 'SIMULADO — sem Vulkan',
      gpuLayers: null, modelMemory: null, personalityContextUsed: false, aestheticPreferencesUsed: true,
      warnings: ['SIMULADO: fixture controlada, não é uma avaliação real do Qwen.'],
      personalReflection: { text: 'SIMULADO: reflexão vinculada à avaliação.', recordedAt: 2, sessionId: 'ses-fixture', userMessageId: 'msg-user-fixture', assistantMessageId: 'msg-assistant-fixture' },
    },
    mirror: { memory, currentPortraitDataUrl: 'data:image/png;base64,AA==' },
  };
}

function generatedResult(evaluationId: string, aestheticIntent: string) {
  const experimentMemory: MirrorMemory = {
    ...memory,
    localEvaluations: [{
      ...evaluation('experiment').evaluation,
      id: evaluationId,
      aestheticIntent,
      aestheticExperiment: {
        status: 'generated', aestheticIntent, candidateVersionId: 'candidate', failureReason: null, recordedAt: 3,
      },
    }],
  };
  return { mirror: { memory: experimentMemory } };
}

function comparison(
  recommendation: LocalMirrorVisionRunResult['evaluation']['recommendation'] = 'prefer_candidate',
  identityPreservation: LocalMirrorVisionRunResult['evaluation']['identityPreservation'] = 'confirmed',
  visualQuality: NonNullable<LocalMirrorVisionRunResult['evaluation']['visualQuality']> = 'similar',
): LocalMirrorVisionRunResult {
  return {
    evaluation: {
      ...evaluation('experiment').evaluation,
      id: 'eval-comparison',
      kind: 'comparison',
      comparedPortraitVersionId: 'candidate',
      aestheticIntent: null,
      recommendation,
      identityPreservation,
      photorealisticStyle: 'confirmed',
      visualQuality,
      visualEvidence: 'SIMULADO: fixture compara somente pixels observáveis.',
    },
    mirror: { memory, currentPortraitDataUrl: 'data:image/png;base64,AA==' },
  };
}

function comparedMemory(evaluationId: string, intent: string, decision: 'prefer_candidate' | 'maintain_current'): MirrorMemory {
  const result = generatedResult(evaluationId, intent).mirror.memory;
  const sourceEvaluation = result.localEvaluations?.find((evaluation) => evaluation.id === evaluationId);
  if (!sourceEvaluation) throw new Error('SIMULADO: avaliação fixture ausente.');
  result.localEvaluations = [{
    ...sourceEvaluation,
    aestheticExperiment: {
      status: 'compared', aestheticIntent: intent, candidateVersionId: 'candidate',
      failureReason: null, recordedAt: 4, comparisonEvaluationId: 'eval-comparison',
      decision, justification: 'SIMULADO: decisão e critérios foram vinculados.',
    },
  }, comparison().evaluation];
  return result;
}

function appliedMemory(evaluationId: string, intent: string): MirrorMemory {
  const result = comparedMemory(evaluationId, intent, 'prefer_candidate');
  const sourceEvaluation = result.localEvaluations?.find((evaluation) => evaluation.id === evaluationId);
  const candidate = result.portraitHistory.find((portrait) => portrait.versionId === 'candidate');
  const experiment = sourceEvaluation?.aestheticExperiment;
  if (!sourceEvaluation || !candidate || !experiment) throw new Error('SIMULADO: fixture de aplicação incompleta.');
  const previous = result.currentPortrait;
  result.portraitHistory = result.portraitHistory.filter((portrait) => portrait.versionId !== candidate.versionId);
  result.portraitHistory.push(previous);
  result.currentPortrait = { ...candidate, origin: 'autonomous' };
  experiment.status = 'applied';
  experiment.appliedVersionId = candidate.versionId;
  experiment.previousPortraitVersionId = previous.versionId;
  experiment.appliedAt = 5;
  return result;
}

describe('autonomia local do Espelho · aplicação B3.3', () => {
  it('decide manter e não chama FLUX nem altera retrato', async () => {
    const evaluate = vi.fn().mockResolvedValue(evaluation('maintain_current'));
    const generate = vi.fn();
    const recordGenerationFailure = vi.fn();
    await expect(runLocalMirrorAutonomy({
      evaluate, generate, recordGenerationFailure, recordComparison: vi.fn(), apply: vi.fn(), generationPrompt: (text) => text,
    })).resolves.toBe('maintained');
    expect(evaluate).toHaveBeenCalledOnce();
    expect(generate).not.toHaveBeenCalled();
    expect(recordGenerationFailure).not.toHaveBeenCalled();
  });

  it('encaminha o alvo SIMULADO somente à análise e ainda respeita a decisão real de manter', async () => {
    const syntheticIntent = 'SIMULADO: avaliar uma luz azul suave, sem representar preferência real.';
    const evaluate = vi.fn().mockResolvedValue(evaluation('maintain_current'));
    const generate = vi.fn();
    await expect(runLocalMirrorAutonomy({
      evaluate,
      generate,
      recordGenerationFailure: vi.fn(),
      recordComparison: vi.fn(),
      apply: vi.fn(),
      generationPrompt: (intent) => intent,
      syntheticValidationIntent: syntheticIntent,
    })).resolves.toBe('maintained');
    expect(evaluate).toHaveBeenCalledWith('analysis', undefined, syntheticIntent);
    expect(generate).not.toHaveBeenCalled();
  });

  it('preserva a avaliação e continua quando a reflexão pessoal opcional falha', async () => {
    const evaluate = vi.fn().mockResolvedValue(evaluation('maintain_current'));
    const reflect = vi.fn().mockRejectedValue(new Error('modelo pessoal indisponível'));
    await expect(runLocalMirrorAutonomy({
      evaluate, generate: vi.fn(), recordGenerationFailure: vi.fn(), recordComparison: vi.fn(), apply: vi.fn(), reflect, generationPrompt: (text) => text,
    })).resolves.toBe('maintained');
    expect(evaluate).toHaveBeenCalledOnce();
    expect(reflect).toHaveBeenCalledOnce();
  });

  it('encerra a reflexão isolada antes de qualquer geração FLUX', async () => {
    const evaluate = vi.fn().mockResolvedValue(evaluation('experiment'));
    const generate = vi.fn();
    await expect(runLocalMirrorAutonomy({
      evaluate, generate, recordGenerationFailure: vi.fn(), recordComparison: vi.fn(), apply: vi.fn(), reflectionOnly: true,
      reflect: vi.fn().mockResolvedValue(undefined), generationPrompt: (text) => text,
    })).resolves.toBe('reflection_only_completed');
    expect(evaluate).toHaveBeenCalledOnce();
    expect(generate).not.toHaveBeenCalled();
  });

  it('compara as três imagens, aplica a preferência positiva e mantém a versão anterior', async () => {
    const analysis = evaluation('experiment');
    const comparisonResult = comparison('prefer_candidate', 'confirmed', 'similar');
    const evaluate = vi.fn()
      .mockResolvedValueOnce(analysis)
      .mockResolvedValueOnce(comparisonResult);
    const generate = vi.fn().mockImplementation(async (_prompt: string, id: string, intent: string) => generatedResult(id, intent));
    const recordGenerationFailure = vi.fn();
    const recordComparison = vi.fn().mockResolvedValue(comparedMemory('eval-analysis', analysis.evaluation.aestheticIntent!, 'prefer_candidate'));
    const apply = vi.fn().mockResolvedValue(appliedMemory('eval-analysis', analysis.evaluation.aestheticIntent!));
    const sequence: string[] = [];
    const reflect = vi.fn(async () => { sequence.push('reflection'); });
    await expect(runLocalMirrorAutonomy({
      evaluate,
      generate: async (...args) => { sequence.push('flux'); return generate(...args); },
      recordGenerationFailure,
      recordComparison: async (...args) => { sequence.push('record-decision'); return recordComparison(...args); },
      apply: async (...args) => { sequence.push('apply'); return apply(...args); },
      reflect,
      generationPrompt: (text) => `prompt:${text}`,
    })).resolves.toBe('candidate_applied');
    expect(sequence).toEqual(['reflection', 'flux', 'record-decision', 'apply']);
    expect(evaluate).toHaveBeenNthCalledWith(1, 'analysis', undefined, undefined);
    expect(evaluate).toHaveBeenNthCalledWith(2, 'comparison', 'candidate');
    expect(generate).toHaveBeenCalledWith(
      'prompt:SIMULADO: testar luz azul suave com elementos digitais registrados.',
      'eval-analysis',
      'SIMULADO: testar luz azul suave com elementos digitais registrados.',
    );
    expect(recordGenerationFailure).not.toHaveBeenCalled();
    expect(recordComparison).toHaveBeenCalledWith('eval-analysis', 'eval-comparison');
    expect(apply).toHaveBeenCalledWith('candidate', 'current');
  });

  it('registra manter atual para comparação inconclusiva ou contraditória', async () => {
    const analysis = evaluation('experiment');
    const recordComparison = vi.fn().mockResolvedValue(
      comparedMemory('eval-analysis', analysis.evaluation.aestheticIntent!, 'maintain_current'),
    );
    const evaluate = vi.fn()
      .mockResolvedValueOnce(analysis)
      .mockResolvedValueOnce(comparison('prefer_candidate', 'not_confirmed', 'candidate_better'));
    await expect(runLocalMirrorAutonomy({
      evaluate,
      generate: vi.fn().mockResolvedValue(generatedResult('eval-analysis', analysis.evaluation.aestheticIntent!)),
      recordGenerationFailure: vi.fn(),
      recordComparison,
      apply: vi.fn(),
      generationPrompt: (intent) => intent,
    })).resolves.toBe('current_maintained');
    expect(recordComparison).toHaveBeenCalledWith('eval-analysis', 'eval-comparison');
  });

  it('preserva o atual quando Qwen é inconclusivo ou a identidade contradiz a preferência', async () => {
    const apply = vi.fn();
    for (const comparisonResult of [
      comparison('inconclusive', 'not_confirmed', 'inconclusive'),
      comparison('prefer_candidate', 'not_confirmed', 'candidate_better'),
      comparison('prefer_candidate', 'confirmed', 'current_better'),
    ]) {
      const analysis = evaluation('experiment');
      const recordComparison = vi.fn().mockResolvedValue(
        comparedMemory('eval-analysis', analysis.evaluation.aestheticIntent!, 'maintain_current'),
      );
      await expect(runLocalMirrorAutonomy({
        evaluate: vi.fn()
          .mockResolvedValueOnce(analysis)
          .mockResolvedValueOnce(comparisonResult),
        generate: vi.fn().mockResolvedValue(generatedResult('eval-analysis', analysis.evaluation.aestheticIntent!)),
        recordGenerationFailure: vi.fn(),
        recordComparison,
        apply,
        generationPrompt: (intent) => intent,
      })).resolves.toBe('current_maintained');
      expect(recordComparison).toHaveBeenCalledWith('eval-analysis', 'eval-comparison');
      expect(apply).not.toHaveBeenCalled();
    }
  });

  it('não marca geração como falha quando a comparação Qwen não conclui', async () => {
    const analysis = evaluation('experiment');
    const recordGenerationFailure = vi.fn();
    await expect(runLocalMirrorAutonomy({
      evaluate: vi.fn()
        .mockResolvedValueOnce(analysis)
        .mockRejectedValueOnce(new Error('SIMULADO: Qwen indisponível durante comparação')),
      generate: vi.fn().mockResolvedValue(generatedResult('eval-analysis', analysis.evaluation.aestheticIntent!)),
      recordGenerationFailure,
      recordComparison: vi.fn(),
      apply: vi.fn(),
      generationPrompt: (intent) => intent,
    })).rejects.toThrow('Qwen indisponível durante comparação');
    expect(recordGenerationFailure).not.toHaveBeenCalled();
  });

  it('não gera nem registra falha quando não existe intenção concreta', async () => {
    const analysis = evaluation('experiment');
    analysis.evaluation.aestheticIntent = null;
    const generate = vi.fn();
    const recordGenerationFailure = vi.fn();
    await expect(runLocalMirrorAutonomy({
      evaluate: vi.fn().mockResolvedValue(analysis), generate, recordGenerationFailure,
      recordComparison: vi.fn(),
      apply: vi.fn(),
      generationPrompt: (text) => text,
    })).resolves.toBe('no_concrete_intent');
    expect(generate).not.toHaveBeenCalled();
    expect(recordGenerationFailure).not.toHaveBeenCalled();
  });

  it('registra falha de FLUX e não trata a proposta como gerada', async () => {
    const analysis = evaluation('experiment');
    const generate = vi.fn().mockRejectedValue(new Error('SIMULADO: falha controlada do FLUX'));
    const recordGenerationFailure = vi.fn().mockResolvedValue(undefined);
    await expect(runLocalMirrorAutonomy({
      evaluate: vi.fn().mockResolvedValue(analysis), generate, recordGenerationFailure,
      recordComparison: vi.fn(),
      apply: vi.fn(),
      generationPrompt: (text) => text,
    })).resolves.toBe('generation_failed');
    expect(recordGenerationFailure).toHaveBeenCalledWith(
      'eval-analysis',
      analysis.evaluation.aestheticIntent,
      'SIMULADO: falha controlada do FLUX',
    );
  });

  it('propaga quando não foi possível persistir a falha da geração', async () => {
    const recordGenerationFailure = vi.fn().mockRejectedValue(new Error('memória indisponível'));
    await expect(runLocalMirrorAutonomy({
      evaluate: vi.fn().mockResolvedValue(evaluation('experiment')),
      generate: vi.fn().mockRejectedValue(new Error('FLUX indisponível')),
      recordGenerationFailure,
      recordComparison: vi.fn(),
      apply: vi.fn(),
      generationPrompt: (text) => text,
    })).rejects.toThrow('memória indisponível');
  });
});
