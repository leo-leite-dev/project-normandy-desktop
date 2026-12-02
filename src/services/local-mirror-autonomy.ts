import type { LocalMirrorVisionRunResult, MirrorMemory } from '../types';

export type LocalMirrorOutcome = 'maintained' | 'undetermined' | 'no_concrete_intent' | 'candidate_applied' | 'current_maintained' | 'generation_failed' | 'reflection_only_completed' | 'reflection_only_pending';

interface Dependencies {
  evaluate: (kind: 'analysis' | 'comparison', candidateVersionId?: string, syntheticValidationIntent?: string) => Promise<LocalMirrorVisionRunResult>;
  generate: (prompt: string, evaluationId: string, aestheticIntent: string) => Promise<{ mirror: { memory: MirrorMemory } }>;
  recordGenerationFailure: (evaluationId: string, aestheticIntent: string, failureReason: string) => Promise<void>;
  recordComparison: (experimentEvaluationId: string, comparisonEvaluationId: string) => Promise<MirrorMemory>;
  apply: (candidateVersionId: string, baselineVersionId: string) => Promise<MirrorMemory>;
  generationPrompt: (aestheticIntent: string) => string;
  syntheticValidationIntent?: string;
  reflect?: (analysis: LocalMirrorVisionRunResult) => Promise<void>;
  reflectionOnly?: boolean;
}

export async function runLocalMirrorAutonomy(dependencies: Dependencies): Promise<LocalMirrorOutcome> {
  const analysis = await dependencies.evaluate('analysis', undefined, dependencies.syntheticValidationIntent);
  let reflectionCompleted = false;
  if (dependencies.reflect) {
    try {
      await dependencies.reflect(analysis);
      reflectionCompleted = true;
    } catch {
      // Keep the Qwen evaluation independent from optional personal reflection.
    }
  }
  if (dependencies.reflectionOnly) {
    return reflectionCompleted ? 'reflection_only_completed' : 'reflection_only_pending';
  }
  if (analysis.evaluation.recommendation === 'maintain_current') return 'maintained';
  if (analysis.evaluation.recommendation !== 'experiment') return 'undetermined';
  const aestheticIntent = analysis.evaluation.aestheticIntent?.trim();
  if (!aestheticIntent) return 'no_concrete_intent';

  let generated: { mirror: { memory: MirrorMemory } };
  try {
    generated = await dependencies.generate(
      dependencies.generationPrompt(aestheticIntent.slice(0, 600)),
      analysis.evaluation.id,
      aestheticIntent.slice(0, 600),
    );
  } catch (reason) {
    const failureReason = reason instanceof Error ? reason.message : String(reason);
    await dependencies.recordGenerationFailure(
      analysis.evaluation.id,
      aestheticIntent.slice(0, 600),
      failureReason,
    );
    return 'generation_failed';
  }

  const experiment = generated.mirror.memory.localEvaluations
    ?.find((evaluation) => evaluation.id === analysis.evaluation.id)
    ?.aestheticExperiment;
  const candidate = experiment?.candidateVersionId
    ? generated.mirror.memory.portraitHistory.find((portrait) => portrait.versionId === experiment.candidateVersionId)
    : undefined;
  if (experiment?.status !== 'generated'
    || !candidate
    || candidate.origin !== 'generated-not-selected'
    || candidate.generatorProviderId !== 'local'
    || candidate.generatorModelId !== 'flux.2-klein-4b') {
    throw new Error('FLUX concluiu sem registrar a proposta experimental vinculada; o retrato atual foi preservado.');
  }

  const comparison = await dependencies.evaluate('comparison', candidate.versionId);
  if (comparison.evaluation.kind !== 'comparison'
    || comparison.evaluation.portraitVersionId !== analysis.evaluation.portraitVersionId
    || comparison.evaluation.comparedPortraitVersionId !== candidate.versionId) {
    throw new Error('A avaliação Qwen não corresponde ao retrato atual e à proposta deste experimento; nenhuma imagem foi aplicada.');
  }
  const decidedMemory = await dependencies.recordComparison(analysis.evaluation.id, comparison.evaluation.id);
  const decision = decidedMemory.localEvaluations
    ?.find((evaluation) => evaluation.id === analysis.evaluation.id)
    ?.aestheticExperiment?.decision;
  if (decision === 'prefer_candidate') {
    const appliedMemory = await dependencies.apply(candidate.versionId, analysis.evaluation.portraitVersionId);
    const appliedExperiment = appliedMemory.localEvaluations
      ?.find((evaluation) => evaluation.id === analysis.evaluation.id)
      ?.aestheticExperiment;
    if (appliedMemory.currentPortrait.versionId !== candidate.versionId
      || appliedExperiment?.status !== 'applied'
      || appliedExperiment.appliedVersionId !== candidate.versionId) {
      throw new Error('A aplicação não foi confirmada no histórico do Espelho; a decisão e a proposta foram preservadas.');
    }
    return 'candidate_applied';
  }
  if (decision === 'maintain_current') return 'current_maintained';
  throw new Error('A comparação foi registrada sem uma decisão estética válida; o retrato atual permanece preservado.');
}
