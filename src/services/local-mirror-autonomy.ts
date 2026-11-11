import type { LocalMirrorVisionRunResult, MirrorMemory } from '../types';

export type LocalMirrorOutcome = 'maintained' | 'undetermined' | 'identity_unconfirmed' | 'candidate_rejected' | 'candidate_applied';

interface Dependencies {
  currentVersionId: string;
  evaluate: (kind: 'analysis' | 'comparison', candidateId?: string) => Promise<LocalMirrorVisionRunResult>;
  generate: (prompt: string) => Promise<{ mirror: { memory: MirrorMemory } }>;
  apply: (candidateId: string, baselineVersionId: string) => Promise<void>;
  generationPrompt: (analysis: string) => string;
}

export async function runLocalMirrorAutonomy(dependencies: Dependencies): Promise<LocalMirrorOutcome> {
  const analysis = await dependencies.evaluate('analysis');
  if (analysis.evaluation.recommendation === 'maintain_current') return 'maintained';
  if (analysis.evaluation.recommendation !== 'experiment') return 'undetermined';

  const generated = await dependencies.generate(dependencies.generationPrompt(analysis.evaluation.response.slice(0, 1200)));
  const candidateId = [...generated.mirror.memory.portraitHistory].reverse().find((portrait) =>
    portrait.origin === 'generated-not-selected'
      && portrait.generatorProviderId === 'local'
      && portrait.generatorModelId === 'flux.2-klein-4b',
  )?.versionId;
  if (!candidateId) throw new Error('FLUX concluiu sem registrar uma proposta identificável; o retrato atual foi preservado.');

  const comparison = await dependencies.evaluate('comparison', candidateId);
  if (comparison.evaluation.identityPreservation !== 'confirmed'
    || comparison.evaluation.photorealisticStyle !== 'confirmed') return 'identity_unconfirmed';
  if (comparison.evaluation.recommendation !== 'prefer_candidate') return 'candidate_rejected';
  await dependencies.apply(candidateId, dependencies.currentVersionId);
  return 'candidate_applied';
}
