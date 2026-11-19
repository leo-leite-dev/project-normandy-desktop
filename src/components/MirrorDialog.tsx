import { useEffect, useMemo, useRef, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { BrainCircuit, ImagePlus, LoaderCircle, ScanEye, WandSparkles, X } from 'lucide-react';
import { open } from '@tauri-apps/plugin-dialog';
import type { LocalMirrorEvaluation, LocalMirrorGenerationProgress, LocalMirrorGenerationResult, LocalMirrorGeneratorStatus, LocalMirrorVisionProgress, LocalMirrorVisionRunResult, LocalMirrorVisionStatus, MirrorImageGenerator, MirrorImageGeneratorCatalog, MirrorImagePreview, MirrorImageResult, MirrorMemory } from '../types';
import { mirrorImageDataUrl } from '../services/personal-mirror';
import {
  DEFAULT_LOCAL_MIRROR_AUTONOMY_INTERVAL_MINUTES,
  DEFAULT_LOCAL_MIRROR_AUTONOMY_MAX_ATTEMPTS,
  LOCAL_MIRROR_AUTONOMY_ATTEMPT_OPTIONS,
  LOCAL_MIRROR_AUTONOMY_INTERVAL_OPTIONS_MINUTES,
} from '../services/local-mirror-autonomy-scheduler';

interface PendingPortrait {
  filename: string;
  mime: string;
  dataUrl: string;
  size: number;
}

interface Props {
  memory: MirrorMemory | null;
  currentPortraitDataUrl: string | null;
  loading: boolean;
  loadError: string | null;
  automationNotice: string | null;
  canCancel: boolean;
  canAnalyzeImage: boolean;
  imageGenerators: MirrorImageGenerator[];
  imageGeneratorCatalog: MirrorImageGeneratorCatalog | null;
  imageGeneratorCatalogError: string | null;
  localGeneratorStatus: LocalMirrorGeneratorStatus;
  localVisionStatus: LocalMirrorVisionStatus;
  enableAestheticAutonomy?: boolean;
  onReflect: (portraitDataUrl: string, portraitVersionId: string) => Promise<void>;
  onSetAutonomy: (enabled: boolean, generator?: MirrorImageGenerator | null) => Promise<void>;
  onSetLocalAutonomy: (enabled: boolean) => Promise<void>;
  onSetLocalAutonomySchedule: (intervalMinutes: number, maxAttempts: number) => Promise<void>;
  onSelectLocalGenerator: (executablePath: string) => Promise<LocalMirrorGeneratorStatus>;
  onSelectLocalVisionModel: (executablePath: string) => Promise<LocalMirrorVisionStatus>;
  onEvaluateLocalVision: (kind: 'analysis' | 'comparison', comparedPortraitVersionId?: string) => Promise<LocalMirrorVisionRunResult>;
  onRunSpontaneousReflectionTest?: () => Promise<void>;
  canCreatePersonalReflection: boolean;
  onCreatePersonalReflection: (evaluationId: string) => Promise<void>;
  onGenerateLocal: (operationId: string, prompt: string) => Promise<LocalMirrorGenerationResult>;
  onPreviewPortrait: (path: string) => Promise<MirrorImagePreview>;
  onSavePortrait: (portrait: PendingPortrait) => Promise<void>;
  onLoadPortraitVersion: (versionId: string) => Promise<MirrorImageResult>;
  onCancel: () => Promise<void>;
  onRestorePortrait: (versionId: string) => Promise<void>;
  onRetry: () => void;
  onClose: () => void;
}

type Panel = 'mirror' | 'history' | 'compare' | 'versions';

function observationDate(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return 'Data desconhecida';
  return new Date(timestamp).toLocaleString('pt-BR', { dateStyle: 'medium', timeStyle: 'short' });
}

function localRecommendationLabel(recommendation: LocalMirrorEvaluation['recommendation']): string {
  switch (recommendation) {
    case 'maintain_current': return 'Manter atual';
    case 'prefer_candidate': return 'Preferir proposta';
    case 'experiment': return 'Experimentar';
    case 'inconclusive': return 'Inconclusivo';
    default: return 'Sem recomendação explícita';
  }
}

function confirmationLabel(status: LocalMirrorEvaluation['identityPreservation'] | LocalMirrorEvaluation['photorealisticStyle']): string {
  if (status === 'confirmed') return 'Confirmada pelo Qwen';
  if (status === 'not_confirmed') return 'Não confirmada pelo Qwen';
  return 'Sem confirmação do Qwen';
}

function sharpnessLabel(value: NonNullable<LocalMirrorEvaluation['technicalQuality']>['qwenAssessment']['sharpness']): string {
  switch (value) {
    case 'clear': return 'nítida';
    case 'soft': return 'suave ou pouco nítida';
    case 'inconclusive': return 'inconclusiva';
  }
}

function blurLabel(value: NonNullable<LocalMirrorEvaluation['technicalQuality']>['qwenAssessment']['blur']): string {
  switch (value) {
    case 'not_observed': return 'não observado';
    case 'possible': return 'possível';
    case 'pronounced': return 'aparente';
    case 'inconclusive': return 'inconclusivo';
  }
}

function lightingLabel(value: NonNullable<LocalMirrorEvaluation['technicalQuality']>['qwenAssessment']['lighting']): string {
  switch (value) {
    case 'balanced': return 'equilibrada';
    case 'underexposed': return 'possivelmente subexposta';
    case 'overexposed': return 'possivelmente superexposta';
    case 'uneven': return 'irregular';
    case 'inconclusive': return 'inconclusiva';
  }
}

function artifactsLabel(value: NonNullable<LocalMirrorEvaluation['technicalQuality']>['qwenAssessment']['artifacts']): string {
  switch (value) {
    case 'not_observed': return 'não observados';
    case 'possible': return 'possíveis';
    case 'visible': return 'visíveis';
    case 'inconclusive': return 'inconclusivos';
  }
}

function TechnicalQualityPanel({ evaluation }: { evaluation: LocalMirrorEvaluation }) {
  const quality = evaluation.technicalQuality;
  if (!quality) return null;
  const measurements = quality.imageMeasurements;
  const assessment = quality.qwenAssessment;
  return <section className="mirror-dialog__local-evaluation" aria-label="Diagnóstico de qualidade técnica da imagem">
    <strong>Qualidade técnica — medições e avaliação visual separadas</strong>
    <p>Medição objetiva do arquivo original: {measurements.widthPixels.toLocaleString('pt-BR')} × {measurements.heightPixels.toLocaleString('pt-BR')} px ({measurements.pixelCount.toLocaleString('pt-BR')} pixels), {measurements.fileSizeBytes.toLocaleString('pt-BR')} bytes.</p>
    <small>A resolução e o tamanho vêm dos bytes originais do retrato, não de uma estimativa do modelo.</small>
    <p>Avaliação visual subjetiva do Qwen: nitidez {sharpnessLabel(assessment.sharpness)}; desfoque {blurLabel(assessment.blur)}; iluminação {lightingLabel(assessment.lighting)}; artefatos {artifactsLabel(assessment.artifacts)}.</p>
    {assessment.visualNote && <p>{assessment.visualNote}</p>}
    <small>Essas avaliações visuais podem ser inconclusivas e não representam preferência estética nem decisão de gerar ou aplicar imagem.</small>
  </section>;
}

function physicalFeatureLabel(feature: NonNullable<LocalMirrorEvaluation['physicalAppearance']>['features'][number]['feature']): string {
  switch (feature) {
    case 'face': return 'Rosto';
    case 'eyes': return 'Olhos';
    case 'eyebrows': return 'Sobrancelhas';
    case 'nose': return 'Nariz';
    case 'lips': return 'Lábios';
    case 'hair': return 'Cabelo';
    case 'bangs': return 'Franja';
    case 'makeup': return 'Maquiagem';
  }
}

function PhysicalAppearancePanel({ evaluation }: { evaluation: LocalMirrorEvaluation }) {
  const appearance = evaluation.physicalAppearance;
  if (!appearance) return null;
  return <section className="mirror-dialog__local-evaluation" aria-label="Traços físicos e estilo observados pelo Qwen">
    <strong>Observação visual · traços físicos</strong>
    <ul>{appearance.features.map((item) => <li key={item.feature}>
      <b>{physicalFeatureLabel(item.feature)}:</b> {item.certainty === 'not_visible'
        ? 'não visível nesta imagem'
        : item.certainty === 'inconclusive'
          ? 'inconclusivo nesta imagem'
          : <>{item.observation} {item.certainty === 'uncertain' && <em>(incerto)</em>}</>}
    </li>)}</ul>
    {appearance.styleEvidence && <p><strong>Estilo visível:</strong> {appearance.styleEvidence}</p>}
    <small>São observações visuais do Qwen, não preferências pessoais nem identificação biométrica. Traços incertos não são tratados como fatos.</small>
  </section>;
}

function preferenceEvolutionLabel(action: NonNullable<MirrorMemory['aestheticPreferenceEvolutions']>[number]['action']): string {
  switch (action) {
    case 'strengthen': return 'fortaleci';
    case 'revise': return 'revisei';
    case 'replace': return 'substituí';
    case 'abandon': return 'abandonei';
  }
}

function PersonalReflectionPanel({ evaluation, preferences, evolutions, latest, available, busy, onCreate }: { evaluation: LocalMirrorEvaluation; preferences: NonNullable<MirrorMemory['aestheticPreferences']>; evolutions: NonNullable<MirrorMemory['aestheticPreferenceEvolutions']>; latest: boolean; available: boolean; busy: boolean; onCreate: (evaluationId: string) => void }) {
  return <div className="mirror-dialog__personal-reflection">
    <PhysicalAppearancePanel evaluation={evaluation} />
    <TechnicalQualityPanel evaluation={evaluation} />
    {evaluation.syntheticValidationIntent && <section className="mirror-dialog__local-evaluation" aria-label="Alvo sintético de validação">
      <strong>SIMULADO · alvo de teste</strong>
      <p>{evaluation.syntheticValidationIntent}</p>
      <small>Este contexto não é uma preferência real, decisão espontânea nem evidência visual da Normandy. O Qwen decidiu independentemente; manter ou ficar inconclusiva era permitido.</small>
    </section>}
    {evaluation.aestheticExperiment && <section className="mirror-dialog__local-evaluation" aria-label="Experimento estético autônomo">
      <strong>{evaluation.aestheticExperiment.status === 'generated'
        ? 'Experimento estético · proposta aguardando comparação'
        : evaluation.aestheticExperiment.status === 'failed'
          ? 'Experimento estético · geração falhou'
          : evaluation.aestheticExperiment.status === 'applied'
            ? 'Aplicação autônoma concluída · versão anterior preservada'
            : evaluation.aestheticExperiment.status === 'reverted'
              ? 'Aplicação revertida · versão anterior restaurada'
              : evaluation.aestheticExperiment.decision === 'prefer_candidate'
                ? 'Decisão estética · prefiro a proposta (não aplicada)'
                : 'Decisão estética · manter retrato atual'}</strong>
      <p><b>Intenção usada:</b> {evaluation.aestheticExperiment.aestheticIntent}</p>
      {evaluation.aestheticExperiment.candidateVersionId && <p><b>Proposta no histórico:</b> {evaluation.aestheticExperiment.candidateVersionId}</p>}
      {evaluation.aestheticExperiment.failureReason && <p role="status"><b>Falha registrada:</b> {evaluation.aestheticExperiment.failureReason}</p>}
      {evaluation.aestheticExperiment.comparisonEvaluationId && <p><b>Avaliação comparativa:</b> {evaluation.aestheticExperiment.comparisonEvaluationId}</p>}
      {evaluation.aestheticExperiment.justification && <p><b>Justificativa:</b> {evaluation.aestheticExperiment.justification}</p>}
      {evaluation.aestheticExperiment.appliedAt && <p><b>Aplicado em:</b> {observationDate(evaluation.aestheticExperiment.appliedAt)}</p>}
      {evaluation.aestheticExperiment.previousPortraitVersionId && <p><b>Versão anterior preservada:</b> {evaluation.aestheticExperiment.previousPortraitVersionId}</p>}
      {evaluation.aestheticExperiment.revertedAt && <p><b>Revertido em:</b> {observationDate(evaluation.aestheticExperiment.revertedAt)}</p>}
      {evaluation.aestheticExperiment.restoredPortraitVersionId && <p><b>Versão restaurada:</b> {evaluation.aestheticExperiment.restoredPortraitVersionId}</p>}
      <small>Vinculado à avaliação Qwen e à reflexão pessoal registrada, quando disponível. A identidade facial foi avaliada separadamente da preferência estética. Aplicação e reversão ficam registradas no histórico.</small>
    </section>}
    {preferences.length > 0 && <section className="mirror-dialog__local-evaluation" aria-label="Preferências estéticas registradas nesta reflexão">
      <strong>Preferências pessoais registradas nesta reflexão</strong>
      {preferences.map((preference) => <div key={preference.id}>
        <p><b>{preference.characteristic}:</b> {preference.preference}</p>
        <small>{preference.justification}</small>
        <small>{preference.maturity === 'consolidated' ? 'Preferência consolidada' : 'Preferência provisória'} · originada de reflexão pessoal real. Isto não registra aplicação de imagem.</small>
      </div>)}
    </section>}
    {evolutions.length > 0 && <section className="mirror-dialog__local-evaluation" aria-label="Evoluções de preferências estéticas">
      <strong>Como minhas preferências evoluíram</strong>
      {evolutions.map((evolution) => <div key={evolution.id}>
        <p><b>Antes:</b> {evolution.previousCharacteristic}: {evolution.previousPreference}. <b>Nesta reflexão, {preferenceEvolutionLabel(evolution.action)}:</b> {evolution.newEvaluation}</p>
        {evolution.newPreference && evolution.newCharacteristic && <p><b>Preferência atual:</b> {evolution.newCharacteristic}: {evolution.newPreference}</p>}
        {evolution.action === 'abandon' && <p>Não mantenho mais essa preferência como orientação atual.</p>}
        <small><b>Motivo:</b> {evolution.reason}</small>
        <small><b>Evidência:</b> {evolution.evidence}</small>
        <small>{evolution.maturity === 'consolidated' ? 'Consolidada' : 'Provisória'} · registrada nesta reflexão; nenhuma aplicação de imagem está implícita.</small>
      </div>)}
    </section>}
    {evaluation.visualEvidence && <section className="mirror-dialog__local-evaluation" aria-label="Evidência visual registrada pelo Qwen">
      <strong>Evidência visual registrada pelo Qwen</strong>
      <p>{evaluation.visualEvidence}</p>
    </section>}
    {evaluation.personalReflection ? <section className="mirror-dialog__local-evaluation" aria-label="Reflexão pessoal da Normandy">
      <strong>Minha reflexão estética</strong>
      <p>{evaluation.personalReflection.text}</p>
      <small>Formulada depois da avaliação registrada no Espelho.</small>
    </section> : latest ? <div className="mirror-dialog__local-evaluation-actions">
      <button type="button" className="secondary-button" onClick={() => onCreate(evaluation.id)} disabled={!available || busy}>
        {busy ? 'Formulando reflexão…' : 'Formular reflexão estética'}
      </button>
      <small>{available
        ? 'Usa o modelo de conversa pessoal selecionado e pode consumir sua cota; envia texto, sem anexar imagens.'
        : 'Para registrar uma reflexão, selecione um modelo pessoal de texto configurado. Nenhum fallback é escolhido automaticamente.'}</small>
    </div> : null}
  </div>;
}

export function MirrorDialog({ memory, currentPortraitDataUrl, loading, loadError, automationNotice, canCancel, canAnalyzeImage, imageGenerators, imageGeneratorCatalog, imageGeneratorCatalogError, localGeneratorStatus, localVisionStatus, enableAestheticAutonomy = true, onReflect, onSetAutonomy, onSetLocalAutonomy, onSetLocalAutonomySchedule, onSelectLocalGenerator, onSelectLocalVisionModel, onEvaluateLocalVision, onRunSpontaneousReflectionTest, canCreatePersonalReflection, onCreatePersonalReflection, onGenerateLocal, onPreviewPortrait, onSavePortrait, onLoadPortraitVersion, onCancel, onRestorePortrait, onRetry, onClose }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [panel, setPanel] = useState<Panel>('mirror');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingPortrait, setPendingPortrait] = useState<PendingPortrait | null>(null);
  const [compareId, setCompareId] = useState('');
  const [compareImage, setCompareImage] = useState<string | null>(null);
  const [autonomyBusy, setAutonomyBusy] = useState(false);
  const [generatorKey, setGeneratorKey] = useState('');
  const [restoringVersion, setRestoringVersion] = useState<string | null>(null);
  const [localGeneratorChoice, setLocalGeneratorChoice] = useState('');
  const [localPrompt, setLocalPrompt] = useState('Transforme o cenário em um ambiente futurista com iluminação azul e ciano. Preserve ao máximo o rosto, olhos, cabelo, expressão, pose e proporções do retrato de referência.');
  const [localGenerationRunning, setLocalGenerationRunning] = useState(false);
  const [localGenerationOperationId, setLocalGenerationOperationId] = useState<string | null>(null);
  const [localGenerationProgress, setLocalGenerationProgress] = useState<LocalMirrorGenerationProgress | null>(null);
  const [localGeneratedPreview, setLocalGeneratedPreview] = useState<MirrorImageResult | null>(null);
  const [localGeneratedElapsedMs, setLocalGeneratedElapsedMs] = useState<number | null>(null);
  const [localGeneratedRuntimeInfo, setLocalGeneratedRuntimeInfo] = useState<string | null>(null);
  const [localGeneratorBusy, setLocalGeneratorBusy] = useState(false);
  const [localVisionBusy, setLocalVisionBusy] = useState(false);
  const [localVisionOperationId, setLocalVisionOperationId] = useState<string | null>(null);
  const [localVisionProgress, setLocalVisionProgress] = useState<LocalMirrorVisionProgress | null>(null);
  const [localVisionResult, setLocalVisionResult] = useState<LocalMirrorEvaluation | null>(null);
  const [personalReflectionBusyId, setPersonalReflectionBusyId] = useState<string | null>(null);
  const observations = useMemo(() => memory ? [
    ...memory.history,
    ...(memory.lastObservation ? [memory.lastObservation] : []),
  ].sort((left, right) => left.observedAt - right.observedAt) : [], [memory?.history, memory?.lastObservation]);
  const previousPortraitVersions = memory?.portraitHistory.filter((portrait) => portrait.versionId !== memory.currentPortrait.versionId) ?? [];

  useEffect(() => {
    const chosen = imageGenerators.find((generator) => generator.providerId === memory?.autonomyGeneratorProviderId && generator.modelId === memory?.autonomyGeneratorModelId);
    setGeneratorKey(chosen ? `${chosen.providerId}/${chosen.modelId}` : '');
  }, [memory?.autonomyGeneratorProviderId, memory?.autonomyGeneratorModelId, imageGenerators]);

  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    void listen<LocalMirrorGenerationProgress>('personal-mirror-generation-progress', ({ payload }) => {
      if (payload.operationId === localGenerationOperationId) setLocalGenerationProgress(payload);
    }).then((stop) => {
      if (active) unlisten = stop;
      else stop();
    }).catch(() => undefined);
    return () => { active = false; unlisten?.(); };
  }, [localGenerationOperationId]);

  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    void listen<LocalMirrorVisionProgress>('personal-mirror-vision-progress', ({ payload }) => {
      if (payload.operationId === localVisionOperationId) setLocalVisionProgress(payload);
    }).then((stop) => {
      if (active) unlisten = stop;
      else stop();
    }).catch(() => undefined);
    return () => { active = false; unlisten?.(); };
  }, [localVisionOperationId]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    return () => { if (dialog.open) dialog.close(); };
  }, []);

  useEffect(() => {
    if (panel !== 'compare') return;
    if (!previousPortraitVersions.some((item) => item.versionId === compareId)) {
      setCompareId(previousPortraitVersions[0]?.versionId ?? '');
      setCompareImage(null);
    }
  }, [panel, previousPortraitVersions, compareId]);

  useEffect(() => {
    if (panel !== 'compare' || !compareId) return;
    let active = true;
    setCompareImage(null);
    void onLoadPortraitVersion(compareId)
      .then((image) => { if (active) setCompareImage(image.dataUrl); })
      .catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { active = false; };
  }, [panel, compareId, onLoadPortraitVersion]);

  async function setAutonomy(enabled: boolean) {
    const generator = imageGenerators.find((item) => `${item.providerId}/${item.modelId}` === generatorKey);
    if (enabled && !generator) { setError('Escolha explicitamente o gerador de imagem que a autonomia poderá usar.'); return; }
    if (enabled && !window.confirm(`Autorizar autonomia para ${generator!.providerName} · ${generator!.modelName}? O catálogo OpenCode reporta custo zero; a Normandy não consegue verificar eventuais cobranças ou termos externos do provedor.`)) return;
    setAutonomyBusy(true); setError(null);
    try { await onSetAutonomy(enabled, enabled ? generator : null); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setAutonomyBusy(false); }
  }

  async function selectLocalGenerator() {
    setError(null);
    try {
      const selected = await open({
        multiple: false,
        title: 'Selecionar sd-cli.exe do ambiente FLUX.2 Klein local',
        filters: [{ name: 'sd-cli Windows', extensions: ['exe'] }],
      });
      if (typeof selected !== 'string') return;
      setLocalGeneratorBusy(true);
      const status = await onSelectLocalGenerator(selected);
      setLocalGeneratorChoice(status.configured ? 'flux.2-klein-4b' : '');
      if (!status.configured) setError(status.message);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setLocalGeneratorBusy(false); }
  }

  async function selectLocalVisionModel() {
    setError(null);
    try {
      const selected = await open({
        multiple: false,
        title: 'Selecionar llama-mtmd-cli.exe do ambiente Qwen3-VL local',
        filters: [{ name: 'llama-mtmd-cli Windows', extensions: ['exe'] }],
      });
      if (typeof selected !== 'string') return;
      setLocalGeneratorBusy(true);
      const status = await onSelectLocalVisionModel(selected);
      if (!status.configured) setError(status.message);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setLocalGeneratorBusy(false); }
  }

  async function updateLocalAutonomySchedule(intervalMinutes: number, maxAttempts: number) {
    setAutonomyBusy(true);
    setError(null);
    try {
      await onSetLocalAutonomySchedule(intervalMinutes, maxAttempts);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setAutonomyBusy(false);
    }
  }

  async function evaluateWithLocalVision(kind: 'analysis' | 'comparison', comparedPortraitVersionId?: string) {
    if (!memory || !localVisionStatus.configured || (kind === 'comparison' && !comparedPortraitVersionId)) return;
    const operationId = `vision-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`}`;
    setLocalVisionBusy(true);
    setLocalVisionOperationId(operationId);
    setLocalVisionProgress({ operationId, stage: 'queued', message: kind === 'analysis' ? 'Preparando a análise local do retrato…' : 'Preparando a comparação visual local…' });
    setError(null);
    try {
      const result = await onEvaluateLocalVision(kind, comparedPortraitVersionId);
      setLocalVisionResult(result.evaluation);
      setLocalVisionProgress({ operationId, stage: 'completed', message: `Qwen3-VL concluiu em ${(result.evaluation.elapsedMs / 1000).toFixed(1)} s; recomendação textual: ${result.evaluation.recommendation}. Nenhuma versão foi aplicada.` });
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      setLocalVisionProgress({ operationId, stage: 'failed', message });
      setError(message);
    } finally { setLocalVisionBusy(false); }
  }

  async function createPersonalReflection(evaluation: LocalMirrorEvaluation) {
    if (!canCreatePersonalReflection || !evaluation.id) return;
    setPersonalReflectionBusyId(evaluation.id);
    setError(null);
    try {
      await onCreatePersonalReflection(evaluation.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setPersonalReflectionBusyId(null);
    }
  }

  const inferenceBusy = busy || localGenerationRunning || localVisionBusy || personalReflectionBusyId !== null;
  const latestLocalEvaluationId = memory?.localEvaluations?.at(-1)?.id;
  const isLatestEvaluation = (evaluation: LocalMirrorEvaluation) => evaluation.id === latestLocalEvaluationId;
  const currentLocalAnalysis = localVisionResult?.kind === 'analysis'
    && localVisionResult.portraitVersionId === memory?.currentPortrait.versionId
    ? localVisionResult
    : [...(memory?.localEvaluations ?? [])].reverse().find((item) => item.kind === 'analysis' && item.portraitVersionId === memory?.currentPortrait.versionId);
  const currentLocalComparison = localVisionResult?.kind === 'comparison'
    && localVisionResult.portraitVersionId === memory?.currentPortrait.versionId
    && localVisionResult.comparedPortraitVersionId === compareId
    ? localVisionResult
    : [...(memory?.localEvaluations ?? [])].reverse().find((item) => item.kind === 'comparison' && item.portraitVersionId === memory?.currentPortrait.versionId && item.comparedPortraitVersionId === compareId);

  async function generateLocalPreview() {
    if (!memory || localGeneratorChoice !== 'flux.2-klein-4b' || !localGeneratorStatus.configured) return;
    const operationId = `local-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`}`;
    setBusy(true);
    setLocalGenerationRunning(true);
    setLocalGenerationOperationId(operationId);
    setLocalGenerationProgress({ operationId, stage: 'queued', message: 'Validando retrato e ambiente local…', completed: null, total: null });
    setLocalGeneratedPreview(null);
    setLocalGeneratedElapsedMs(null);
    setLocalGeneratedRuntimeInfo(null);
    setError(null);
    try {
      const result = await onGenerateLocal(operationId, localPrompt);
      setLocalGeneratedPreview(result.generated);
      setLocalGeneratedElapsedMs(result.elapsedMs);
      setLocalGeneratedRuntimeInfo([result.vulkanDevice, result.parameterMemory].filter((value): value is string => Boolean(value)).join(' · ') || 'Backend solicitado: Vulkan0; métricas adicionais do driver indisponíveis.');
      setLocalGenerationProgress({ operationId, stage: 'completed', message: 'Prévia local salva como versão não escolhida; o retrato atual permanece igual.', completed: 1, total: 1 });
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      setLocalGenerationProgress({ operationId, stage: 'failed', message, completed: null, total: null });
      setError(message);
    } finally {
      setBusy(false);
      setLocalGenerationRunning(false);
    }
  }

  async function restorePortrait(versionId: string) {
    setRestoringVersion(versionId); setError(null);
    try { await onRestorePortrait(versionId); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setRestoringVersion(null); }
  }

  async function look() {
    if (!memory || !currentPortraitDataUrl) return;
    setBusy(true); setError(null);
    try { await onReflect(currentPortraitDataUrl, memory.currentPortrait.versionId); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }

  async function choosePortrait() {
    setError(null);
    try {
      const selected = await open({
        multiple: false,
        title: 'Selecionar retrato pessoal da Normandy',
        filters: [{ name: 'Imagens', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
      });
      if (typeof selected !== 'string') return;
      setBusy(true);
      const imported = await onPreviewPortrait(selected);
      const mirrored = await mirrorImageDataUrl(imported.dataUrl);
      const comma = mirrored.indexOf(',');
      const base64 = mirrored.slice(comma + 1);
      const size = Math.floor(base64.length * 3 / 4) - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);
      setPendingPortrait({ filename: imported.filename, mime: 'image/png', dataUrl: mirrored, size });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setBusy(false); }
  }

  async function confirmPortrait() {
    if (!pendingPortrait) return;
    setBusy(true); setError(null);
    try {
      await onSavePortrait(pendingPortrait);
      setPendingPortrait(null);
      setPanel('mirror');
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }

  const displayedPortrait = pendingPortrait?.dataUrl ?? currentPortraitDataUrl;
  const latest = memory?.lastObservation;
  const qwenDiagnostic = imageGeneratorCatalog?.qwen;
  const qwenBlockerText = qwenDiagnostic?.blockers.map((blocker) => {
    switch (blocker) {
      case 'nvidia_not_connected': return 'A integração NVIDIA não tem conexão ativa neste perfil.';
      case 'not_returned_by_image_endpoint': return 'O endpoint não retornou qwen/qwen-image-edit. A lista contém apenas modelos de imagem disponíveis; a ausência não permite distinguir registry ausente, modelo desabilitado ou configuração efetiva.';
      case 'not_enabled': return 'O catálogo retornou o modelo como desabilitado.';
      case 'text_input_not_confirmed': return 'Entrada de texto não confirmada pelo catálogo.';
      case 'image_input_not_confirmed': return 'Entrada de imagem não confirmada pelo catálogo.';
      case 'image_output_not_confirmed': return 'Saída de imagem não confirmada pelo catálogo.';
      case 'zero_cost_not_confirmed': return qwenDiagnostic.costStatus === 'nonzero'
        ? 'O catálogo informa custo não-zero; o modelo não pode ser selecionado.'
        : 'O catálogo não confirma custo zero; o modelo não pode ser selecionado.';
      default: return 'O catálogo não confirmou um requisito de elegibilidade.';
    }
  }) ?? [];

  return (
    <dialog
      ref={dialogRef}
      className="mirror-dialog"
      aria-labelledby="mirror-title"
      onCancel={(event) => { event.preventDefault(); if (!inferenceBusy && !localGeneratorBusy) onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget && !inferenceBusy && !localGeneratorBusy) onClose(); }}
    >
      <div className="mirror-dialog__content">
        <header className="mirror-dialog__header">
          <div><span className="eyebrow">CONVERSA LIVRE · MEMÓRIA PESSOAL</span><h2 id="mirror-title">Espelho da Normandy</h2></div>
          <button type="button" className="icon-button" onClick={onClose} disabled={inferenceBusy || localGeneratorBusy} aria-label="Fechar Espelho"><X size={17} /></button>
        </header>

        <nav className="mirror-dialog__nav" aria-label="Painéis do Espelho">
          <button type="button" className={panel === 'mirror' ? 'mirror-dialog__tab mirror-dialog__tab--active' : 'mirror-dialog__tab'} onClick={() => setPanel('mirror')}>Espelho</button>
          <button type="button" className={panel === 'history' ? 'mirror-dialog__tab mirror-dialog__tab--active' : 'mirror-dialog__tab'} onClick={() => setPanel('history')}>Ver reflexões</button>
          <button type="button" className={panel === 'compare' ? 'mirror-dialog__tab mirror-dialog__tab--active' : 'mirror-dialog__tab'} onClick={() => setPanel('compare')}>Comparar visuais</button>
          <button type="button" className={panel === 'versions' ? 'mirror-dialog__tab mirror-dialog__tab--active' : 'mirror-dialog__tab'} onClick={() => setPanel('versions')}>Versões</button>
        </nav>

        {loading && <p className="mirror-dialog__empty" role="status"><LoaderCircle className="spin" size={16} /> Carregando retrato e memória privada…</p>}
        {loadError && <div className="mirror-dialog__error" role="alert"><p>{loadError}</p><button type="button" className="secondary-button" onClick={onRetry}>Tentar novamente</button></div>}
        {automationNotice && <p className="mirror-dialog__notice" role="status">{automationNotice}</p>}

        {!loading && memory && panel === 'mirror' && <section className="mirror-dialog__local-generator" aria-label="Geração local manual">
          <div className="mirror-dialog__local-heading"><div><strong>Gerador local · execução manual</strong><small>FLUX.2 Klein 4B · stable-diffusion.cpp · Vulkan</small></div><span className={localGeneratorStatus.configured ? 'mirror-dialog__local-status mirror-dialog__local-status--ready' : 'mirror-dialog__local-status'}>{localGeneratorStatus.configured ? 'PRONTO' : 'NÃO CONFIGURADO'}</span></div>
          <p>{localGeneratorStatus.message}</p>
          {localGeneratorStatus.executablePath && <code className="mirror-dialog__local-path">{localGeneratorStatus.executablePath}</code>}
          <div className="mirror-dialog__local-controls">
            <label><span>Gerador manual</span><select aria-label="Gerador manual do Espelho" value={localGeneratorChoice} disabled={inferenceBusy || localGeneratorBusy} onChange={(event) => setLocalGeneratorChoice(event.currentTarget.value)}><option value="">Selecione um gerador local</option><option value="flux.2-klein-4b" disabled={!localGeneratorStatus.configured}>FLUX.2 Klein 4B · Vulkan local</option></select></label>
            <button type="button" className="secondary-button" onClick={() => void selectLocalGenerator()} disabled={inferenceBusy || localGeneratorBusy}>{localGeneratorBusy ? <><LoaderCircle className="spin" size={14} /> Validando…</> : 'Selecionar sd-cli.exe'}</button>
          </div>
          <label className="mirror-dialog__local-prompt"><span>Instrução de edição</span><textarea value={localPrompt} maxLength={4096} disabled={inferenceBusy || localGeneratorBusy} onChange={(event) => setLocalPrompt(event.currentTarget.value)} rows={3} /></label>
          <div className="mirror-dialog__actions"><button type="button" className="primary-button" onClick={() => void generateLocalPreview()} disabled={inferenceBusy || localGeneratorBusy || !localGeneratorStatus.configured || localGeneratorChoice !== 'flux.2-klein-4b' || !localPrompt.trim() || !currentPortraitDataUrl}>{localGenerationRunning ? <><LoaderCircle className="spin" size={15} /> Gerando localmente…</> : <><WandSparkles size={14} /> Gerar prévia local</>}</button></div>
          {localGenerationProgress && <div className="mirror-dialog__local-progress" role="status" aria-live="polite"><LoaderCircle className={localGenerationRunning ? 'spin' : ''} size={14} /><span>{localGenerationProgress.message}{localGenerationProgress.completed !== null && localGenerationProgress.total ? ` · ${localGenerationProgress.completed}/${localGenerationProgress.total}` : ''}</span>{localGenerationRunning && localGenerationProgress.completed !== null && localGenerationProgress.total ? <progress max={localGenerationProgress.total} value={localGenerationProgress.completed} aria-label="Progresso real do FLUX local" /> : null}</div>}
          {localGeneratedPreview && <div className="mirror-dialog__local-preview"><div className="mirror-dialog__last-seen"><strong>Comparação visual · proposta local não aplicada</strong><span>{localGeneratedElapsedMs === null ? '' : `${(localGeneratedElapsedMs / 1000).toFixed(1)} s`}</span></div><div className="mirror-dialog__local-preview-grid"><figure><img src={currentPortraitDataUrl ?? ''} alt="Retrato atual preservado" /><figcaption>Retrato atual · não alterado</figcaption></figure><figure><img className="mirror-dialog__local-preview-image--mirrored" src={localGeneratedPreview.dataUrl} alt="Prévia gerada localmente pelo FLUX.2 Klein 4B" /><figcaption>Prévia FLUX.2 Klein 4B · arquivada como não escolhida</figcaption></figure></div><p>{localGeneratedRuntimeInfo}</p><p>A prévia foi salva em Versões e pode ser comparada. O retrato atual não foi substituído; a autonomia estética não foi usada.</p><button type="button" className="secondary-button" onClick={() => { setPanel('versions'); }} disabled={inferenceBusy}>Abrir versões do retrato</button></div>}
        </section>}

        {!loading && memory && panel === 'mirror' && <section className="mirror-dialog__local-generator" aria-label="Avaliação visual local Qwen3-VL">
          <div className="mirror-dialog__local-heading"><div><strong>Visão local · Qwen3-VL 2B</strong><small>llama.cpp · Vulkan · análise e comparação textuais</small></div><span className={localVisionStatus.configured ? 'mirror-dialog__local-status mirror-dialog__local-status--ready' : 'mirror-dialog__local-status'}>{localVisionStatus.configured ? 'PRONTO' : 'NÃO CONFIGURADO'}</span></div>
          <p>{localVisionStatus.message}</p>
          {localVisionStatus.executablePath && <code className="mirror-dialog__local-path">{localVisionStatus.executablePath}</code>}
          <div className="mirror-dialog__local-controls">
            <button type="button" className="secondary-button" onClick={() => void selectLocalVisionModel()} disabled={inferenceBusy || localGeneratorBusy}>{localGeneratorBusy ? <><LoaderCircle className="spin" size={14} /> Validando…</> : 'Selecionar llama-mtmd-cli.exe'}</button>
            <button type="button" className="primary-button" onClick={() => void evaluateWithLocalVision('analysis')} disabled={inferenceBusy || localGeneratorBusy || !localVisionStatus.configured || !currentPortraitDataUrl}><BrainCircuit size={14} /> Analisar retrato local</button>
            {onRunSpontaneousReflectionTest && <button type="button" className="secondary-button" title="Uma única análise Qwen e reflexão com o modelo pessoal OAuth; sem FLUX, comparação ou aplicação. Atalho: Ctrl+Alt+Shift+R." onClick={() => void onRunSpontaneousReflectionTest().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)))} disabled={inferenceBusy || localGeneratorBusy || !localVisionStatus.configured || !currentPortraitDataUrl}>Executar uma reflexão espontânea · sem FLUX</button>}
          </div>
          {localVisionProgress && <div className="mirror-dialog__local-progress" role="status" aria-live="polite"><LoaderCircle className={localVisionBusy ? 'spin' : ''} size={14} /><span>{localVisionProgress.message}</span></div>}
          {currentLocalAnalysis && <article className="mirror-dialog__local-evaluation"><div className="mirror-dialog__last-seen"><strong>Avaliação do Qwen · {localRecommendationLabel(currentLocalAnalysis.recommendation)}</strong><time>{observationDate(currentLocalAnalysis.evaluatedAt)}</time></div><p>{currentLocalAnalysis.response}</p><small>{currentLocalAnalysis.vulkanDevice} · {currentLocalAnalysis.modelId} · {(currentLocalAnalysis.elapsedMs / 1000).toFixed(1)} s</small>{currentLocalAnalysis.gpuLayers && <small>Offload: {currentLocalAnalysis.gpuLayers}</small>}{currentLocalAnalysis.modelMemory && <small>Memória: {currentLocalAnalysis.modelMemory}</small>}<small>{currentLocalAnalysis.personalityContextUsed ? 'PERSONALITY.md foi incluída nesta avaliação.' : 'PERSONALITY.md estava vazia ou ausente nesta avaliação.'} {currentLocalAnalysis.aestheticPreferencesUsed ? 'Preferências estéticas registradas foram incluídas.' : 'Nenhuma preferência estética estava registrada para esta versão.'} Esta recomendação não altera o retrato.</small>{currentLocalAnalysis.warnings.length > 0 && <small className="mirror-dialog__local-warning">Aviso do runtime: {currentLocalAnalysis.warnings.join(' ')}</small>}</article>}
          {currentLocalAnalysis && <PersonalReflectionPanel evaluation={currentLocalAnalysis} preferences={(memory.aestheticPreferences ?? []).filter((preference) => preference.sourceEvaluationId === currentLocalAnalysis.id)} evolutions={(memory.aestheticPreferenceEvolutions ?? []).filter((evolution) => evolution.sourceEvaluationId === currentLocalAnalysis.id)} latest={isLatestEvaluation(currentLocalAnalysis)} available={canCreatePersonalReflection} busy={personalReflectionBusyId === currentLocalAnalysis.id} onCreate={() => void createPersonalReflection(currentLocalAnalysis)} />}
        </section>}

        {!loading && memory && panel === 'mirror' && <section className="mirror-dialog__autonomy" aria-label="Autonomia estética">
          {!enableAestheticAutonomy && <p className="mirror-dialog__notice" role="note">Os fluxos automáticos de autonomia estética estão desativados nesta versão. A observação, a análise local e a geração manual continuam disponíveis.</p>}
          {enableAestheticAutonomy && <>
            <label>
              <span><strong>Autonomia local · Qwen + FLUX</strong><small>{memory.localAutonomyEnabled ? 'Ativada · sem geradores remotos' : 'Desativada'}</small></span>
              <input type="checkbox" checked={memory.localAutonomyEnabled ?? false} disabled={inferenceBusy || localGeneratorBusy || autonomyBusy || (!memory.localAutonomyEnabled && (!localGeneratorStatus.configured || !localVisionStatus.configured))} onChange={async (event) => { setAutonomyBusy(true); setError(null); try { await onSetLocalAutonomy(event.currentTarget.checked); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); } finally { setAutonomyBusy(false); } }} aria-label="Autonomia local Qwen e FLUX" />
            </label>
            {memory.localAutonomyEnabled && <p>Enquanto ativa, a autonomia analisa o retrato e a memória estética local após o intervalo escolhido, somente na Conversa livre e enquanto esta janela estiver aberta. Qwen3-VL pode decidir manter ou propor um experimento fundamentado. Só com intenção concreta, FLUX recebe o retrato oficial como âncora facial e o atual como referência de composição. A proposta é registrada no histórico, vinculada à avaliação/reflexão e nunca substitui automaticamente o retrato. Qwen compara âncora, retrato atual e proposta, registrando preferência, identidade, fotorrealismo e qualidade visual. A decisão fica registrada sem aplicar a proposta.</p>}
          <label><span><strong>Autonomia estética</strong><small>{memory.autonomyEnabled ? 'Ativada' : 'Desativada'}</small></span><input type="checkbox" checked={memory.autonomyEnabled} disabled={inferenceBusy || localGeneratorBusy || autonomyBusy || (!memory.autonomyEnabled && (!imageGenerators.length || !generatorKey))} onChange={(event) => void setAutonomy(event.currentTarget.checked)} aria-label="Autonomia estética" /></label>
          {imageGenerators.length > 0 && <label className="mirror-dialog__generator"><span><strong>Gerador permitido</strong><small>Seleção explícita do perfil pessoal</small></span><select value={generatorKey} disabled={inferenceBusy || localGeneratorBusy || autonomyBusy || memory.autonomyEnabled} onChange={(event) => setGeneratorKey(event.target.value)} aria-label="Gerador permitido"><option value="">Escolha um gerador</option>{imageGenerators.map((generator) => <option key={`${generator.providerId}/${generator.modelId}`} value={`${generator.providerId}/${generator.modelId}`}>{generator.providerName} · {generator.modelName}</option>)}</select></label>}</>}
          <p>{imageGenerators.length > 0 ? `Geradores reportados a custo zero pelo catálogo OpenCode: ${imageGenerators.map((item) => `${item.providerName} · ${item.modelName}`).join(', ')}. A Normandy só usa um deles após ativação e decisão real de experimentar. O custo reportado não verifica termos ou cobranças externas ao OpenCode.` : 'Sem gerador NVIDIA que satisfaça os requisitos confirmados pelo catálogo pessoal. Nenhum fallback para modelo pago é usado.'}</p>
          {imageGeneratorCatalog && <details className="mirror-dialog__generator-diagnostic">
            <summary>Diagnóstico do catálogo de imagens</summary>
            <p>Consulta real autenticada ao endpoint pessoal <code>/api/model?types=image</code>. NVIDIA conectada: {imageGeneratorCatalog.nvidiaConnected ? 'sim' : 'não'}. Modelos de imagem NVIDIA retornados: {imageGeneratorCatalog.nvidiaImageModelCount}.</p>
            <p>Qwen Image Edit retornado: {qwenDiagnostic?.returned ? 'sim' : 'não'}; habilitado: {qwenDiagnostic?.enabled === null || qwenDiagnostic?.enabled === undefined ? 'não informado' : qwenDiagnostic.enabled ? 'sim' : 'não'}; entrada texto: {qwenDiagnostic?.acceptsText === null || qwenDiagnostic?.acceptsText === undefined ? 'não informada' : qwenDiagnostic.acceptsText ? 'sim' : 'não'}; entrada imagem: {qwenDiagnostic?.acceptsImage === null || qwenDiagnostic?.acceptsImage === undefined ? 'não informada' : qwenDiagnostic.acceptsImage ? 'sim' : 'não'}; saída imagem: {qwenDiagnostic?.outputsImage === null || qwenDiagnostic?.outputsImage === undefined ? 'não informada' : qwenDiagnostic.outputsImage ? 'sim' : 'não'}; custo: {qwenDiagnostic?.costStatus === 'zero' ? '0 confirmado' : qwenDiagnostic?.costStatus === 'nonzero' ? 'não-zero' : 'não informado'}.</p>
            <p>{qwenDiagnostic?.selectable ? 'Qwen pode ser selecionado como gerador.' : qwenBlockerText.join(' ')}</p>
          </details>}
          {imageGeneratorCatalogError && <p className="mirror-dialog__error" role="status">{imageGeneratorCatalogError}</p>}
          {enableAestheticAutonomy && <div className="mirror-dialog__local-autonomy-schedule" aria-label="Agenda da iniciativa espontânea">
            <label><span>Intervalo entre reflexões espontâneas</span><select aria-label="Intervalo entre reflexões espontâneas" value={memory.localAutonomyIntervalMinutes ?? DEFAULT_LOCAL_MIRROR_AUTONOMY_INTERVAL_MINUTES} disabled={inferenceBusy || localGeneratorBusy || autonomyBusy} onChange={(event) => void updateLocalAutonomySchedule(Number(event.currentTarget.value), memory.localAutonomyMaxAttempts ?? DEFAULT_LOCAL_MIRROR_AUTONOMY_MAX_ATTEMPTS)}>{LOCAL_MIRROR_AUTONOMY_INTERVAL_OPTIONS_MINUTES.map((minutes) => <option key={minutes} value={minutes}>{minutes < 60 ? `${minutes} minutos` : `${minutes / 60} h`}</option>)}</select></label>
            <label><span>Limite de tentativas por sessão aberta</span><select aria-label="Limite de tentativas por sessão aberta" value={memory.localAutonomyMaxAttempts ?? DEFAULT_LOCAL_MIRROR_AUTONOMY_MAX_ATTEMPTS} disabled={inferenceBusy || localGeneratorBusy || autonomyBusy} onChange={(event) => void updateLocalAutonomySchedule(memory.localAutonomyIntervalMinutes ?? DEFAULT_LOCAL_MIRROR_AUTONOMY_INTERVAL_MINUTES, Number(event.currentTarget.value))}>{LOCAL_MIRROR_AUTONOMY_ATTEMPT_OPTIONS.map((attempts) => <option key={attempts} value={attempts}>{attempts} {attempts === 1 ? 'tentativa' : 'tentativas'}</option>)}</select></label>
            <small>Inicia após o intervalo escolhido somente na Conversa livre enquanto esta janela estiver aberta. O limite reinicia ao reabrir o aplicativo.</small>
          </div>}
        </section>}

        {!loading && memory && currentPortraitDataUrl && panel === 'mirror' && <div className="mirror-dialog__main">
          <div className="mirror-dialog__portrait-wrap">
            <img className="mirror-dialog__portrait" src={displayedPortrait ?? ''} alt="Reflexo horizontal do retrato atual da Normandy" />
            <span className="mirror-dialog__caption">{pendingPortrait ? `Prévia: ${pendingPortrait.filename}` : memory.currentPortrait.filename}</span>
          </div>
          <div className="mirror-dialog__reflection">
            {pendingPortrait ? <><h3>Prévia do novo retrato</h3><p>O retrato anterior e as observações já registradas serão preservados.</p></> : latest ? <>
              <div className="mirror-dialog__last-seen"><span>{latest.portraitVersionId === memory.currentPortrait.versionId ? 'Última observação do retrato atual' : 'Última observação · versão anterior'}</span><time>{observationDate(latest.observedAt)}</time></div>
              <h3>Autodescrição</h3><p>{latest.description || 'A resposta não separou uma descrição visual em um trecho próprio.'}</p>
              <h3>Última reflexão estética</h3><p className="mirror-dialog__reflection-text">{latest.reflection}</p>
            </> : <><h3>Ainda não olhei no espelho</h3><p>A imagem só será analisada quando você iniciar a observação. Nenhuma reflexão foi criada automaticamente.</p></>}
          </div>
        </div>}

        {!loading && memory && panel === 'history' && <div className="mirror-dialog__history">
          {observations.length === 0 && (memory.localEvaluations?.length ?? 0) === 0 ? <p className="mirror-dialog__empty">Ainda não há reflexões registradas. As observações aparecerão aqui somente após uma resposta real do modelo.</p> : observations.map((item) => <article className="mirror-dialog__history-item" key={item.id}>
            <div className="mirror-dialog__last-seen"><span>{item.portraitVersionId === memory.currentPortrait.versionId ? 'Retrato atual' : 'Versão anterior'}</span><time>{observationDate(item.observedAt)}</time></div>
            <h3>O que vejo</h3><p>{item.description || 'Sem descrição separada.'}</p>
            <h3>Reflexão</h3><p>{item.reflection}</p>
          </article>)}
          {(memory.localEvaluations ?? []).slice().sort((left, right) => left.evaluatedAt - right.evaluatedAt).map((evaluation) => <article className="mirror-dialog__history-item mirror-dialog__local-evaluation" key={evaluation.id}>
            <div className="mirror-dialog__last-seen"><span>{evaluation.kind === 'analysis' ? 'Avaliação local do Qwen' : 'Comparação avaliada pelo Qwen'} · {localRecommendationLabel(evaluation.recommendation)}</span><time>{observationDate(evaluation.evaluatedAt)}</time></div>
            <p>{evaluation.response}</p>
            <small>{evaluation.vulkanDevice} · {evaluation.modelId} · {(evaluation.elapsedMs / 1000).toFixed(1)} s · {evaluation.aestheticExperiment?.status === 'applied' ? 'proposta aplicada' : evaluation.aestheticExperiment?.status === 'reverted' ? 'proposta aplicada e posteriormente revertida' : 'proposta não aplicada'}</small>
            {evaluation.kind === 'comparison' && <small>Identidade visual: {confirmationLabel(evaluation.identityPreservation)} · Fotorrealismo: {confirmationLabel(evaluation.photorealisticStyle)}</small>}
            {evaluation.modelMemory && <small>Memória: {evaluation.modelMemory}</small>}
            {evaluation.warnings.length > 0 && <small className="mirror-dialog__local-warning">Aviso: {evaluation.warnings.join(' ')}</small>}
            <PersonalReflectionPanel evaluation={evaluation} preferences={(memory.aestheticPreferences ?? []).filter((preference) => preference.sourceEvaluationId === evaluation.id)} evolutions={(memory.aestheticPreferenceEvolutions ?? []).filter((evolution) => evolution.sourceEvaluationId === evaluation.id)} latest={isLatestEvaluation(evaluation)} available={canCreatePersonalReflection} busy={personalReflectionBusyId === evaluation.id} onCreate={() => void createPersonalReflection(evaluation)} />
          </article>)}
        </div>}

        {!loading && memory && panel === 'compare' && <div className="mirror-dialog__compare">
          {previousPortraitVersions.length === 0 ? <p className="mirror-dialog__empty">Ainda não há uma versão anterior do retrato para comparar.</p> : <>
            <label htmlFor="mirror-compare-version">Comparar com versão anterior</label>
            <select id="mirror-compare-version" value={compareId} onChange={(event) => setCompareId(event.target.value)}>{previousPortraitVersions.map((item) => <option key={item.versionId} value={item.versionId}>{item.origin ?? 'Retrato anterior'} · {observationDate(item.changedAt ?? 0)} · {item.versionId}</option>)}</select>
            {compareId && <div className="mirror-dialog__compare-grid">
              <article><h3>Atual · reflexo</h3>{currentPortraitDataUrl && <img src={currentPortraitDataUrl} alt="Retrato atual espelhado" />}{latest?.portraitVersionId === memory.currentPortrait.versionId ? <p>{latest.reflection}</p> : <p>Esta versão ainda não foi observada.</p>}</article>
              <article><h3>Versão anterior</h3>{compareImage ? <img src={compareImage} alt="Retrato anterior espelhado" /> : <div className="mirror-dialog__image-loading"><LoaderCircle className="spin" size={18} /> Carregando snapshot…</div>}{(() => { const observed = [...observations].reverse().find((item) => item.portraitVersionId === compareId); return <p>{observed?.reflection ?? 'Esta versão ainda não tem uma reflexão registrada.'}</p>; })()}</article>
            </div>}
            {currentLocalComparison && <p className="mirror-dialog__notice" role="note">A comparação é uma avaliação textual. A Etapa B3.2 registra a decisão do experimento, mas não aplica a proposta.</p>}
            {compareId && <div className="mirror-dialog__local-evaluation-actions"><button type="button" className="primary-button" onClick={() => void evaluateWithLocalVision('comparison', compareId)} disabled={inferenceBusy || !localVisionStatus.configured}>{localVisionBusy ? <><LoaderCircle className="spin" size={14} /> Comparando localmente…</> : <><BrainCircuit size={14} /> Avaliar com Qwen3-VL local</>}</button>{localVisionProgress && <p role="status" aria-live="polite">{localVisionProgress.message}</p>}{currentLocalComparison && <article className="mirror-dialog__local-evaluation"><div className="mirror-dialog__last-seen"><strong>Observação do Qwen · {localRecommendationLabel(currentLocalComparison.recommendation)}</strong><time>{observationDate(currentLocalComparison.evaluatedAt)}</time></div><p>{currentLocalComparison.response}</p><small>{currentLocalComparison.vulkanDevice} · {currentLocalComparison.modelId} · {(currentLocalComparison.elapsedMs / 1000).toFixed(1)} s</small>{currentLocalComparison.gpuLayers && <small>Offload: {currentLocalComparison.gpuLayers}</small>}{currentLocalComparison.modelMemory && <small>Memória: {currentLocalComparison.modelMemory}</small>}<small>Identidade visual: {confirmationLabel(currentLocalComparison.identityPreservation)} · Fotorrealismo: {confirmationLabel(currentLocalComparison.photorealisticStyle)}</small><small>Esta recomendação é textual; somente uma comparação que prefira a proposta e confirme identidade e fotorrealismo permite aplicação automática.</small>{currentLocalComparison.warnings.length > 0 && <small className="mirror-dialog__local-warning">Aviso: {currentLocalComparison.warnings.join(' ')}</small>}<PersonalReflectionPanel evaluation={currentLocalComparison} preferences={(memory.aestheticPreferences ?? []).filter((preference) => preference.sourceEvaluationId === currentLocalComparison.id)} evolutions={(memory.aestheticPreferenceEvolutions ?? []).filter((evolution) => evolution.sourceEvaluationId === currentLocalComparison.id)} latest={isLatestEvaluation(currentLocalComparison)} available={canCreatePersonalReflection} busy={personalReflectionBusyId === currentLocalComparison.id} onCreate={() => void createPersonalReflection(currentLocalComparison)} /></article>}</div>}
          </>}
        </div>}

        {!loading && memory && panel === 'versions' && <div className="mirror-dialog__versions">
          {memory.portraitHistory.length === 0 ? <p className="mirror-dialog__empty">Ainda não há versões anteriores. O retrato oficial atual permanece preservado.</p> : [...memory.portraitHistory].sort((left, right) => (right.changedAt ?? 0) - (left.changedAt ?? 0)).map((version) => <article className="mirror-dialog__version" key={`${version.versionId}-${version.origin}`}>
            <div><strong>{version.origin === 'autonomous' ? 'Aplicado pela autonomia · reversível' : (memory.localEvaluations ?? []).some((evaluation) => evaluation.aestheticExperiment?.candidateVersionId === version.versionId) ? 'Experimento estético · proposta não aplicada' : version.origin === 'generated-not-selected' ? 'Gerado, não escolhido' : version.origin === 'restored' ? 'Versão restaurada' : version.origin === 'user-selected' ? 'Selecionado pelo usuário' : 'Versão anterior'}</strong><time>{observationDate(version.changedAt ?? 0)}</time><small>{version.generatorProviderId && version.generatorModelId ? `${version.generatorProviderId}/${version.generatorModelId}` : version.versionId}</small><p>{version.changeReason || 'Sem justificativa registrada.'}</p></div>
            <button type="button" className="secondary-button" disabled={inferenceBusy || restoringVersion === version.versionId} onClick={() => void restorePortrait(version.versionId)}>{restoringVersion === version.versionId ? 'Restaurando…' : 'Restaurar versão'}</button>
          </article>)}
        </div>}

        {error && <p className="mirror-dialog__error" role="alert">{error}</p>}
        {memory && !canAnalyzeImage && !memory.localAutonomyEnabled && panel === 'mirror' && !pendingPortrait && <p className="mirror-dialog__notice" role="status">O modelo pessoal selecionado precisa confirmar entrada de imagem e saída de texto. Escolha explicitamente um modelo visual nas opções do chat; nenhuma análise será simulada.</p>}
        {pendingPortrait && <div className="mirror-dialog__actions"><button type="button" className="secondary-button" onClick={() => setPendingPortrait(null)} disabled={inferenceBusy}>Cancelar prévia</button><button type="button" className="primary-button" onClick={() => void confirmPortrait()} disabled={inferenceBusy}>{busy ? 'Salvando…' : 'Confirmar retrato'}</button></div>}
        {!pendingPortrait && panel === 'mirror' && <div className="mirror-dialog__actions">
          <button type="button" className="secondary-button" onClick={() => void choosePortrait()} disabled={inferenceBusy || loading || !memory}><ImagePlus size={14} /> Alterar retrato</button>
          <button type="button" className="primary-button" onClick={() => void look()} disabled={inferenceBusy || loading || !memory || !currentPortraitDataUrl || (!(memory.localAutonomyEnabled && localVisionStatus.configured && localGeneratorStatus.configured) && !canAnalyzeImage)}>{busy ? <><LoaderCircle className="spin" size={15} /> Observando…</> : <><ScanEye size={15} /> Olhar no espelho</>}</button>
        </div>}
        {busy && !localGenerationRunning && !localVisionBusy && canCancel && <div className="mirror-dialog__actions"><button type="button" className="secondary-button" onClick={() => void onCancel()}>Cancelar observação</button></div>}
      </div>
    </dialog>
  );
}
