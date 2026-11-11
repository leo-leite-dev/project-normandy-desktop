import { describe, expect, it, vi } from 'vitest';
import type { LocalMirrorVisionRunResult, MirrorMemory } from '../types';
import { runLocalMirrorAutonomy } from './local-mirror-autonomy';

const memory: MirrorMemory = {
  schemaVersion: 1,
  currentPortrait: { versionId: 'current', source: 'snapshot', reference: 'snapshots/current.png', filename: 'current.png', mime: 'image/png', mirrored: false },
  portraitHistory: [{ versionId: 'candidate', source: 'snapshot', reference: 'snapshots/candidate.png', filename: 'candidate.png', mime: 'image/png', mirrored: false, origin: 'generated-not-selected', generatorProviderId: 'local', generatorModelId: 'flux.2-klein-4b' }],
  autonomyEnabled: false,
  localAutonomyEnabled: true,
  lastObservation: null,
  history: [],
};

function evaluation(
  kind: 'analysis' | 'comparison',
  recommendation: LocalMirrorVisionRunResult['evaluation']['recommendation'],
  identityPreservation: LocalMirrorVisionRunResult['evaluation']['identityPreservation'] = 'confirmed',
  photorealisticStyle: LocalMirrorVisionRunResult['evaluation']['photorealisticStyle'] = 'confirmed',
): LocalMirrorVisionRunResult {
  return { evaluation: { id: `eval-${kind}`, kind, portraitVersionId: 'current', comparedPortraitVersionId: kind === 'comparison' ? 'candidate' : null, response: 'SIMULADO: resultado fixture; nenhum Qwen/Vulkan foi executado.', recommendation, identityPreservation, photorealisticStyle, evaluatedAt: 1, modelId: 'Qwen3-VL-2B-Instruct-Q4_K_M', elapsedMs: 0, vulkanDevice: 'SIMULADO — sem Vulkan', gpuLayers: null, modelMemory: null, personalityContextUsed: false, aestheticPreferencesUsed: false, warnings: ['SIMULADO: fixture controlada, não é uma avaliação real do Qwen.'] }, mirror: { memory, currentPortraitDataUrl: 'data:image/png;base64,AA==' } };
}

describe('autonomia local do Espelho', () => {
  it('mantém o retrato sem iniciar FLUX quando Qwen recomenda manter', async () => {
    const evaluate = vi.fn().mockResolvedValue(evaluation('analysis', 'maintain_current'));
    const generate = vi.fn();
    const apply = vi.fn();
    await expect(runLocalMirrorAutonomy({ currentVersionId: 'current', evaluate, generate, apply, generationPrompt: (text) => text })).resolves.toBe('maintained');
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(generate).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
  });

  it('simula análise, geração, comparação positiva e aplicação sem chamar Qwen ou FLUX reais', async () => {
    const sequence: string[] = [];
    const evaluate = vi.fn(async (kind: 'analysis' | 'comparison') => {
      sequence.push(`qwen-${kind}`);
      return kind === 'analysis' ? evaluation(kind, 'experiment') : evaluation(kind, 'prefer_candidate');
    });
    const generate = vi.fn(async () => { sequence.push('flux'); return { mirror: { memory } }; });
    const apply = vi.fn(async () => { sequence.push('apply'); });
    await expect(runLocalMirrorAutonomy({ currentVersionId: 'current', evaluate, generate, apply, generationPrompt: (text) => `safe:${text}` })).resolves.toBe('candidate_applied');
    expect(sequence).toEqual(['qwen-analysis', 'flux', 'qwen-comparison', 'apply']);
    expect(evaluate).toHaveBeenNthCalledWith(2, 'comparison', 'candidate');
    expect(apply).toHaveBeenCalledWith('candidate', 'current');
  });

  it('preserva a proposta sem aplicar se a comparação rejeita ou não decide', async () => {
    const evaluate = vi.fn().mockResolvedValueOnce(evaluation('analysis', 'experiment')).mockResolvedValueOnce(evaluation('comparison', 'inconclusive'));
    const apply = vi.fn();
    await expect(runLocalMirrorAutonomy({ currentVersionId: 'current', evaluate, generate: async () => ({ mirror: { memory } }), apply, generationPrompt: (text) => text })).resolves.toBe('candidate_rejected');
    expect(apply).not.toHaveBeenCalled();
  });

  it('nunca aplica quando o Qwen não confirma identidade facial ou fotorrealismo', async () => {
    for (const [identity, style] of [['undetermined', 'confirmed'], ['confirmed', 'not_confirmed'], [null, 'confirmed']] as const) {
      const evaluate = vi.fn()
        .mockResolvedValueOnce(evaluation('analysis', 'experiment'))
        .mockResolvedValueOnce(evaluation('comparison', 'prefer_candidate', identity, style));
      const apply = vi.fn();
      await expect(runLocalMirrorAutonomy({ currentVersionId: 'current', evaluate, generate: async () => ({ mirror: { memory } }), apply, generationPrompt: (text) => text })).resolves.toBe('identity_unconfirmed');
      expect(apply).not.toHaveBeenCalled();
    }
  });
});
