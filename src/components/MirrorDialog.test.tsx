// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MirrorDialog } from './MirrorDialog';
import type { LocalMirrorEvaluation, MirrorImageGenerator, MirrorImageGeneratorCatalog, MirrorMemory } from '../types';

const dialogOpen = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: dialogOpen }));

const portraitUrl = 'data:image/png;base64,iVBORw0KGgo=';
const memory: MirrorMemory = {
  schemaVersion: 1,
  currentPortrait: { versionId: 'portrait-current', source: 'snapshot', reference: 'snapshots/portrait-current.png', filename: 'retrato-atual.png', mime: 'image/png', mirrored: true },
  portraitHistory: [{ versionId: 'official-normandy-avatar-v1', source: 'official', reference: 'official:normandy-avatar.png', filename: 'normandy-avatar.png', mime: 'image/png', mirrored: false }],
  autonomyEnabled: false,
  history: [{
    id: 'mir-previous', portraitVersionId: 'official-normandy-avatar-v1', snapshotReference: 'snapshots/mir-previous.png',
    description: 'Cabelo azul', impression: 'Visual sereno', aestheticPreferences: 'A luz', changesToTry: 'Uma franja',
    reflection: 'Reflexão antiga real', observedAt: 1_799_000_000_000, sessionId: 'ses_mirror', userMessageId: 'msg_user_old', assistantMessageId: 'msg_assistant_old',
  }],
  lastObservation: {
    id: 'mir-current', portraitVersionId: 'portrait-current', snapshotReference: 'snapshots/mir-current.png',
    description: 'Cabelo castanho', impression: 'Visual diferente', aestheticPreferences: 'O contraste', changesToTry: 'Experimentaria outro corte',
    reflection: 'Última reflexão real', observedAt: 1_799_100_000_000, sessionId: 'ses_mirror', userMessageId: 'msg_user_new', assistantMessageId: 'msg_assistant_new',
  },
};

const baseProps = {
  memory,
  currentPortraitDataUrl: portraitUrl,
  loading: false,
  loadError: null,
  automationNotice: null,
  canCancel: false,
  canAnalyzeImage: true,
  imageGenerators: [{ providerId: 'nvidia', modelId: 'qwen/qwen-image-edit', providerName: 'NVIDIA', modelName: 'Qwen Image Edit' }] satisfies MirrorImageGenerator[],
  imageGeneratorCatalog: {
    generators: [], nvidiaConnected: true, nvidiaImageModelCount: 1,
    qwen: { returned: true, enabled: true, acceptsText: true, acceptsImage: true, outputsImage: true, costStatus: 'zero', selectable: true, blockers: [] },
  } satisfies MirrorImageGeneratorCatalog,
  imageGeneratorCatalogError: null,
  localGeneratorStatus: { configured: false, executablePath: null, message: 'Selecione o executável local FLUX.2 Klein.' },
  localVisionStatus: { configured: false, executablePath: null, message: 'Selecione llama-mtmd-cli.exe.' },
  onReflect: vi.fn().mockResolvedValue(undefined),
  onSetAutonomy: vi.fn().mockResolvedValue(undefined),
  onSetLocalAutonomy: vi.fn().mockResolvedValue(undefined),
  onSetLocalAutonomySchedule: vi.fn().mockResolvedValue(undefined),
  onSelectLocalGenerator: vi.fn().mockResolvedValue({ configured: true, executablePath: 'C:\\fixtures\\flux\\bin\\sd-cli.exe', message: 'Pronto.' }),
  onSelectLocalVisionModel: vi.fn().mockResolvedValue({ configured: true, executablePath: 'C:\\fixtures\\qwen\\runtime\\llama-mtmd-cli.exe', message: 'Qwen pronto.' }),
  onEvaluateLocalVision: vi.fn().mockResolvedValue({ evaluation: { id: 'local-eval-1', kind: 'analysis', portraitVersionId: 'portrait-current', comparedPortraitVersionId: null, response: 'Observação real do mock UI', recommendation: 'maintain_current', evaluatedAt: 1_799_200_000_000, modelId: 'Qwen3-VL-2B-Instruct-Q4_K_M', elapsedMs: 2345, vulkanDevice: 'Vulkan0 Fixture GPU', gpuLayers: '29/29', modelMemory: 'VRAM model 1 GiB', personalityContextUsed: true, aestheticPreferencesUsed: false, warnings: [] }, mirror: { memory, currentPortraitDataUrl: portraitUrl } }),
  canCreatePersonalReflection: false,
  onCreatePersonalReflection: vi.fn().mockResolvedValue(undefined),
  onGenerateLocal: vi.fn().mockResolvedValue({ operationId: 'local-op-1', elapsedMs: 1234, generated: { filename: 'edit.png', mime: 'image/png', dataUrl: portraitUrl }, mirror: { memory, currentPortraitDataUrl: portraitUrl } }),
  onPreviewPortrait: vi.fn().mockResolvedValue({ filename: 'novo.png', mime: 'image/png', size: 10, dataUrl: portraitUrl }),
  onSavePortrait: vi.fn().mockResolvedValue(undefined),
  onLoadPortraitVersion: vi.fn().mockResolvedValue({ filename: 'antigo.png', mime: 'image/png', dataUrl: portraitUrl }),
  onCancel: vi.fn().mockResolvedValue(undefined),
  onRestorePortrait: vi.fn().mockResolvedValue(undefined),
  onRetry: vi.fn(),
  onClose: vi.fn(),
};

describe('Espelho da Normandy', () => {
  beforeEach(() => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.open = true; } });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.open = false; } });
  });

  it('mantém recursos locais manuais e desativa somente a autonomia estética no Desktop 2', () => {
    render(<MirrorDialog {...baseProps} enableAestheticAutonomy={false} />);

    expect(screen.getByRole('region', { name: 'Geração local manual' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Avaliação visual local Qwen3-VL' })).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: 'Autonomia local Qwen e FLUX' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'Autonomia estética' })).toBeNull();
    expect(screen.getByText(/fluxos automáticos de autonomia estética estão desativados/)).toBeTruthy();
  });

  it('expõe intervalo e limite configuráveis para a iniciativa local e salva a combinação escolhida', async () => {
    const onSetSchedule = vi.fn().mockResolvedValue(undefined);
    render(<MirrorDialog {...baseProps} memory={{ ...memory, localAutonomyIntervalMinutes: 60, localAutonomyMaxAttempts: 3 }} onSetLocalAutonomySchedule={onSetSchedule} />);

    fireEvent.change(screen.getByRole('combobox', { name: 'Intervalo entre reflexões espontâneas' }), { target: { value: '120' } });
    await waitFor(() => expect(onSetSchedule).toHaveBeenCalledWith(120, 3));
    fireEvent.change(screen.getByRole('combobox', { name: 'Limite de tentativas por sessão aberta' }), { target: { value: '5' } });
    await waitFor(() => expect(onSetSchedule).toHaveBeenCalledWith(60, 5));
    expect((screen.getByRole('checkbox', { name: 'Autonomia local Qwen e FLUX' }) as HTMLInputElement).checked).toBe(false);
  });

  it('separa o relatório visual do Qwen da reflexão pessoal e permite registrá-la com o modelo pessoal', async () => {
    const evaluation: LocalMirrorEvaluation = {
      id: 'local-eval-current', kind: 'analysis', portraitVersionId: 'portrait-current', comparedPortraitVersionId: null,
      response: 'Recomendação: MANTER ATUAL', visualEvidence: 'Cabelo azul e iluminação ciano observados.', recommendation: 'maintain_current', identityPreservation: null,
      photorealisticStyle: null, evaluatedAt: 1_799_200_000_000, modelId: 'Qwen3-VL-2B-Instruct-Q4_K_M',
      elapsedMs: 900, vulkanDevice: 'Vulkan0', gpuLayers: '29/29', modelMemory: null,
      personalityContextUsed: false, aestheticPreferencesUsed: false, warnings: [],
    };
    const onCreatePersonalReflection = vi.fn().mockResolvedValue(undefined);
    render(<MirrorDialog
      {...baseProps}
      memory={{ ...memory, localEvaluations: [evaluation] }}
      canCreatePersonalReflection
      onCreatePersonalReflection={onCreatePersonalReflection}
    />);

    expect(screen.getByText('Avaliação do Qwen · Manter atual')).toBeTruthy();
    expect(screen.getByText('Evidência visual registrada pelo Qwen')).toBeTruthy();
    expect(screen.getByText('Cabelo azul e iluminação ciano observados.')).toBeTruthy();
    expect(screen.getByText('Recomendação: MANTER ATUAL')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Formular reflexão estética' }));
    await waitFor(() => expect(onCreatePersonalReflection).toHaveBeenCalledWith('local-eval-current'));
    expect(baseProps.onGenerateLocal).not.toHaveBeenCalled();
    expect(baseProps.onSetLocalAutonomy).not.toHaveBeenCalled();
  });

  it('apresenta uma reflexão pessoal registrada separadamente do relatório do Qwen', () => {
    const evaluation: LocalMirrorEvaluation = {
      id: 'local-eval-current', kind: 'comparison', portraitVersionId: 'portrait-current', comparedPortraitVersionId: 'portrait-candidate',
      response: 'Preferência: MANTER ATUAL', visualEvidence: 'A proposta mantém a franja e altera o fundo.', recommendation: 'maintain_current', identityPreservation: 'confirmed',
      photorealisticStyle: 'confirmed', evaluatedAt: 1_799_200_000_000, modelId: 'Qwen3-VL-2B-Instruct-Q4_K_M',
      elapsedMs: 900, vulkanDevice: 'Vulkan0', gpuLayers: '29/29', modelMemory: null,
      personalityContextUsed: true, aestheticPreferencesUsed: false, warnings: [],
      personalReflection: {
        text: 'A avaliação registrada favorece manter esta aparência; por enquanto, prefiro conservar o retrato atual.',
        recordedAt: 1_799_200_000_100, sessionId: 'ses_personal', userMessageId: 'msg_reflection_user', assistantMessageId: 'msg_reflection_assistant',
      },
    };
    render(<MirrorDialog {...baseProps} memory={{
      ...memory,
      localEvaluations: [evaluation],
      aestheticPreferences: [
        { id: 'aesthetic-pref-old', characteristic: 'iluminação', preference: 'luz intensa', justification: 'Preferência anterior.', origin: 'personal_reflection', maturity: 'provisional', recordedAt: 1_799_100_000_100, sourceEvaluationId: 'local-eval-older', sourceSessionId: 'ses_personal', sourceUserMessageId: 'msg_old_user', sourceAssistantMessageId: 'msg_old_assistant' },
        { id: 'aesthetic-pref-fixture', characteristic: 'iluminação', preference: 'luz suave', justification: 'A avaliação observou contraste forte e minha reflexão prefere suavizá-lo.', origin: 'personal_reflection', maturity: 'provisional', recordedAt: 1_799_200_000_100, sourceEvaluationId: evaluation.id, sourceSessionId: 'ses_personal', sourceUserMessageId: 'msg_reflection_user', sourceAssistantMessageId: 'msg_reflection_assistant' },
      ],
      aestheticPreferenceEvolutions: [{
        id: 'aesthetic-evolution-fixture', previousPreferenceId: 'aesthetic-pref-old',
        previousCharacteristic: 'iluminação', previousPreference: 'luz intensa', action: 'revise',
        newEvaluation: 'agora prefiro luz suave', newCharacteristic: 'iluminação', newPreference: 'luz suave',
        newPreferenceId: 'aesthetic-pref-fixture', reason: 'A luz intensa distraía da composição.',
        evidence: 'O Qwen registrou iluminação irregular na avaliação recente.', maturity: 'provisional',
        origin: 'personal_reflection', recordedAt: 1_799_200_000_100, sourceEvaluationId: evaluation.id,
        sourceSessionId: 'ses_personal', sourceUserMessageId: 'msg_reflection_user',
        sourceAssistantMessageId: 'msg_reflection_assistant',
      }],
    }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ver reflexões' }));
    expect(screen.getByText('Preferência: MANTER ATUAL')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Reflexão pessoal da Normandy' })).toBeTruthy();
    expect(screen.getByText(evaluation.personalReflection!.text)).toBeTruthy();
    expect(screen.getByText('A proposta mantém a franja e altera o fundo.')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Preferências estéticas registradas nesta reflexão' })).toBeTruthy();
    expect(screen.getByText('iluminação:')).toBeTruthy();
    expect(screen.getByText(/Preferência provisória · originada de reflexão pessoal real/)).toBeTruthy();
    expect(screen.getByText(/não registra aplicação de imagem/)).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Evoluções de preferências estéticas' })).toBeTruthy();
    const evolutionPanel = screen.getByRole('region', { name: 'Evoluções de preferências estéticas' });
    expect(evolutionPanel.textContent).toContain('Antes: iluminação: luz intensa');
    expect(evolutionPanel.textContent).toContain('revisei: agora prefiro luz suave');
    expect(evolutionPanel.textContent).toContain('Motivo: A luz intensa distraía da composição.');
    expect(screen.queryByRole('button', { name: 'Formular reflexão estética' })).toBeNull();
  });

  it('identifica o experimento como proposta e mantém o retrato oficial/atual sem aplicação', () => {
    const evaluation: LocalMirrorEvaluation = {
      id: 'local-eval-experiment', kind: 'analysis', portraitVersionId: 'portrait-current', comparedPortraitVersionId: null,
      response: 'Recomendação estética: EXPERIMENTAR', aestheticIntent: 'Testar luz azul suave com os elementos digitais observados.',
      syntheticValidationIntent: 'SIMULADO: testar luz azul suave; não é uma preferência real.',
      recommendation: 'experiment', evaluatedAt: 1_799_200_000_000, modelId: 'Qwen3-VL-2B-Instruct-Q4_K_M',
      elapsedMs: 900, vulkanDevice: 'Vulkan0', gpuLayers: '29/29', modelMemory: null,
      personalityContextUsed: false, aestheticPreferencesUsed: true, warnings: [],
      personalReflection: {
        text: 'Reflexão registrada vinculada ao experimento.', recordedAt: 1_799_200_000_100,
        sessionId: 'ses_personal', userMessageId: 'msg_reflection_user', assistantMessageId: 'msg_reflection_assistant',
      },
      aestheticExperiment: {
        status: 'generated', aestheticIntent: 'Testar luz azul suave com os elementos digitais observados.',
        candidateVersionId: 'portrait-experiment', failureReason: null, recordedAt: 1_799_200_000_200,
      },
    };
    render(<MirrorDialog {...baseProps} memory={{
      ...memory,
      localEvaluations: [evaluation],
      portraitHistory: [...memory.portraitHistory, {
        versionId: 'portrait-experiment', source: 'snapshot', reference: 'snapshots/portrait-experiment.png',
        filename: 'Proposta experimental local', mime: 'image/png', mirrored: false,
        origin: 'generated-not-selected', changedAt: 1_799_200_000_200,
        changeReason: 'Experimento B3.1; proposta não aplicada. Intenção vinculada à avaliação Qwen.',
        generatorProviderId: 'local', generatorModelId: 'flux.2-klein-4b',
      }],
    }} />);

    expect(screen.getByText('retrato-atual.png')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ver reflexões' }));
    expect(screen.getByRole('region', { name: 'Experimento estético autônomo' }).textContent)
      .toContain('proposta aguardando comparação');
    expect(screen.getByRole('region', { name: 'Alvo sintético de validação' }).textContent)
      .toContain('não é uma preferência real');
    expect(screen.getByText('Testar luz azul suave com os elementos digitais observados.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Versões' }));
    expect(screen.getByText('Experimento estético · proposta não aplicada')).toBeTruthy();
    expect(screen.getByText(/Experimento B3.1; proposta não aplicada/)).toBeTruthy();
    expect(baseProps.onRestorePortrait).not.toHaveBeenCalled();
  });

  it('exibe a decisão comparativa e sua justificativa sem aplicar a proposta', () => {
    const evaluation: LocalMirrorEvaluation = {
      id: 'local-eval-compared-experiment', kind: 'analysis', portraitVersionId: 'portrait-current',
      comparedPortraitVersionId: null, response: 'Recomendação: EXPERIMENTAR',
      aestheticIntent: 'Testar luz azul suave.', recommendation: 'experiment',
      evaluatedAt: 1_799_200_000_000, modelId: 'Qwen3-VL-2B-Instruct-Q4_K_M', elapsedMs: 900,
      vulkanDevice: 'Vulkan0', gpuLayers: '29/29', modelMemory: null, personalityContextUsed: false,
      aestheticPreferencesUsed: true, warnings: [],
      aestheticExperiment: {
        status: 'compared', aestheticIntent: 'Testar luz azul suave.', candidateVersionId: 'portrait-experiment',
        failureReason: null, recordedAt: 1_799_200_000_200, comparisonEvaluationId: 'local-eval-comparison',
        decision: 'maintain_current',
        justification: 'SIMULADO: identidade facial não confirmada independentemente da preferência estética.',
      },
    };
    render(<MirrorDialog {...baseProps} memory={{
      ...memory,
      localEvaluations: [evaluation],
      portraitHistory: [...memory.portraitHistory, {
        versionId: 'portrait-experiment', source: 'snapshot', reference: 'snapshots/portrait-experiment.png',
        filename: 'Proposta experimental local', mime: 'image/png', mirrored: false,
        origin: 'generated-not-selected', changedAt: 1_799_200_000_200,
        changeReason: 'Experimento B3.1; proposta não aplicada.',
        generatorProviderId: 'local', generatorModelId: 'flux.2-klein-4b',
      }],
    }} />);

    fireEvent.click(screen.getByRole('button', { name: 'Ver reflexões' }));
    const experimentPanel = screen.getByRole('region', { name: 'Experimento estético autônomo' });
    expect(experimentPanel.textContent).toContain('Decisão estética · manter retrato atual');
    expect(experimentPanel.textContent).toContain('local-eval-comparison');
    expect(experimentPanel.textContent).toContain('identidade facial não confirmada');
    fireEvent.click(screen.getByRole('button', { name: 'Espelho' }));
    expect(screen.getByText('retrato-atual.png')).toBeTruthy();
    expect(baseProps.onRestorePortrait).not.toHaveBeenCalled();
  });

  it('mostra aplicação preservada no histórico e permite solicitar restauração explícita', async () => {
    const evaluation: LocalMirrorEvaluation = {
      id: 'local-eval-applied-experiment', kind: 'analysis', portraitVersionId: 'official-normandy-avatar-v1',
      comparedPortraitVersionId: null, response: 'Recomendação: EXPERIMENTAR',
      aestheticIntent: 'Testar luz azul suave.', recommendation: 'experiment',
      evaluatedAt: 1_799_200_000_000, modelId: 'Qwen3-VL-2B-Instruct-Q4_K_M', elapsedMs: 900,
      vulkanDevice: 'Vulkan0', gpuLayers: '29/29', modelMemory: null, personalityContextUsed: false,
      aestheticPreferencesUsed: true, warnings: [],
      aestheticExperiment: {
        status: 'applied', aestheticIntent: 'Testar luz azul suave.', candidateVersionId: 'portrait-experiment',
        failureReason: null, recordedAt: 1_799_200_000_200, comparisonEvaluationId: 'local-eval-comparison',
        decision: 'prefer_candidate', justification: 'SIMULADO: critérios confirmados.',
        appliedVersionId: 'portrait-experiment', previousPortraitVersionId: 'official-normandy-avatar-v1',
        appliedAt: 1_799_200_000_300, revertedAt: null, restoredPortraitVersionId: null,
      },
    };
    const appliedMemory: MirrorMemory = {
      ...memory,
      currentPortrait: {
        versionId: 'portrait-experiment', source: 'snapshot', reference: 'snapshots/portrait-experiment.png',
        filename: 'retrato-aplicado.png', mime: 'image/png', mirrored: true,
        origin: 'autonomous', generatorProviderId: 'local', generatorModelId: 'flux.2-klein-4b',
        changeReason: 'SIMULADO: aplicação com snapshot anterior no histórico.',
      },
      portraitHistory: [memory.portraitHistory[0]!],
      localEvaluations: [evaluation],
    };
    render(<MirrorDialog {...baseProps} memory={appliedMemory} />);

    expect(screen.getByText('retrato-aplicado.png')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ver reflexões' }));
    const experimentPanel = screen.getByRole('region', { name: 'Experimento estético autônomo' });
    expect(experimentPanel.textContent).toContain('Aplicação autônoma concluída');
    expect(experimentPanel.textContent).toContain('Versão anterior preservada: official-normandy-avatar-v1');
    fireEvent.click(screen.getByRole('button', { name: 'Versões' }));
    expect(screen.getByRole('button', { name: 'Restaurar versão' })).toBeTruthy();
    expect(baseProps.onRestorePortrait).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar versão' }));
    await waitFor(() => expect(baseProps.onRestorePortrait).toHaveBeenCalledWith('official-normandy-avatar-v1'));
  });

  afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

  it('mostra a última descrição e só solicita a análise após ação explícita', async () => {
    const onReflect = vi.fn().mockResolvedValue(undefined);
    render(<MirrorDialog {...baseProps} onReflect={onReflect} />);
    expect(screen.getByAltText('Reflexo horizontal do retrato atual da Normandy')).toBeTruthy();
    expect(screen.getByText('Cabelo castanho')).toBeTruthy();
    expect(onReflect).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Olhar no espelho/ }));
    await waitFor(() => expect(onReflect).toHaveBeenCalledWith(portraitUrl, 'portrait-current'));
  });

  it('exibe o histórico real e compara com o snapshot anterior', async () => {
    render(<MirrorDialog {...baseProps} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ver reflexões' }));
    expect(screen.getByText('Reflexão antiga real')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Comparar visuais' }));
    await waitFor(() => expect(baseProps.onLoadPortraitVersion).toHaveBeenCalledWith('official-normandy-avatar-v1'));
    expect(screen.getByAltText('Retrato atual espelhado')).toBeTruthy();
    expect(screen.getByAltText('Retrato anterior espelhado')).toBeTruthy();
  });

  it('não inicia análise quando o modelo não confirma entrada de imagem', () => {
    render(<MirrorDialog {...baseProps} canAnalyzeImage={false} />);
    expect((screen.getByRole('button', { name: /Olhar no espelho/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/nenhuma análise será simulada/)).toBeTruthy();
  });

  it('pré-visualiza um retrato escolhido e só o persiste após confirmação explícita', async () => {
    dialogOpen.mockResolvedValue('C:\\Fotos\\novo-retrato.jpg');
    const onSavePortrait = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 24, height: 30, close: vi.fn() }));
    const canvasContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext') as unknown as { mockReturnValue: (value: CanvasRenderingContext2D) => void };
    canvasContextSpy.mockReturnValue({
      translate: vi.fn(), scale: vi.fn(), drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,bWlycm9yZWQ=');
    render(<MirrorDialog {...baseProps} onSavePortrait={onSavePortrait} onPreviewPortrait={vi.fn().mockResolvedValue({
      filename: 'novo-retrato.jpg', mime: 'image/jpeg', size: 12, dataUrl: portraitUrl,
    })} />);
    fireEvent.click(screen.getByRole('button', { name: /Alterar retrato/ }));
    await waitFor(() => expect(screen.getByText('Prévia: novo-retrato.jpg')).toBeTruthy());
    expect(onSavePortrait).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar retrato' }));
    await waitFor(() => expect(onSavePortrait).toHaveBeenCalledWith({
      filename: 'novo-retrato.jpg', mime: 'image/png', dataUrl: 'data:image/png;base64,bWlycm9yZWQ=', size: 8,
    }));
  });

  it('requires explicit zero-cost authorization before enabling persistent autonomy', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const onSetAutonomy = vi.fn().mockResolvedValue(undefined);
    render(<MirrorDialog {...baseProps} onSetAutonomy={onSetAutonomy} />);
    fireEvent.change(screen.getByLabelText('Gerador permitido'), { target: { value: 'nvidia/qwen/qwen-image-edit' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Autonomia estética' }));
    await waitFor(() => expect(onSetAutonomy).toHaveBeenCalledWith(true, baseProps.imageGenerators[0]));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('O catálogo OpenCode reporta custo zero'));
  });

  it('exposes an independent local autonomy opt-in gated by both validated local runtimes', async () => {
    const onSetLocalAutonomy = vi.fn().mockResolvedValue(undefined);
    render(<MirrorDialog {...baseProps} localGeneratorStatus={{ configured: true, executablePath: 'D:\\Flux\\sd-cli.exe', message: 'FLUX pronto.' }} localVisionStatus={{ configured: true, executablePath: 'D:\\Qwen\\llama-mtmd-cli.exe', message: 'Qwen pronto.' }} onSetLocalAutonomy={onSetLocalAutonomy} />);
    expect(onSetLocalAutonomy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Autonomia local Qwen e FLUX' }));
    await waitFor(() => expect(onSetLocalAutonomy).toHaveBeenCalledWith(true));
    expect(baseProps.onSetAutonomy).not.toHaveBeenCalled();
  });

  it('uses the catalog zero-cost warning and exposes old portrait restoration', async () => {
    const onRestorePortrait = vi.fn().mockResolvedValue(undefined);
    render(<MirrorDialog {...baseProps} onRestorePortrait={onRestorePortrait} />);
    expect(screen.getByText(/custo reportado não verifica termos ou cobranças externas/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Versões' }));
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar versão' }));
    await waitFor(() => expect(onRestorePortrait).toHaveBeenCalledWith('official-normandy-avatar-v1'));
  });

  it('disables autonomy when no catalog-confirmed image generator is available', () => {
    render(<MirrorDialog {...baseProps} imageGenerators={[]} />);
    expect((screen.getByRole('checkbox', { name: 'Autonomia estética' }) as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText(/Sem gerador NVIDIA que satisfaça os requisitos confirmados/)).toBeTruthy();
  });

  it('shows catalog-based Qwen eligibility without claiming generation succeeded', () => {
    render(<MirrorDialog {...baseProps} imageGenerators={[]} imageGeneratorCatalog={{
      generators: [], nvidiaConnected: true, nvidiaImageModelCount: 1,
      qwen: { returned: true, enabled: true, acceptsText: true, acceptsImage: true, outputsImage: true, costStatus: 'nonzero', selectable: false, blockers: ['zero_cost_not_confirmed'] },
    }} />);
    fireEvent.click(screen.getByText('Diagnóstico do catálogo de imagens'));
    expect(screen.getByText(/Qwen Image Edit retornado: sim/)).toBeTruthy();
    expect(screen.getByText(/custo não-zero; o modelo não pode ser selecionado/)).toBeTruthy();
  });

  it('runs FLUX only after explicit local selection and presents an unselected preview', async () => {
    const onGenerateLocal = vi.fn().mockResolvedValue({ operationId: 'local-op-1', elapsedMs: 2345, generated: { filename: 'edit.png', mime: 'image/png', dataUrl: portraitUrl }, mirror: { memory, currentPortraitDataUrl: portraitUrl } });
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 24, height: 30, close: vi.fn() }));
    const canvasContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext') as unknown as { mockReturnValue: (value: CanvasRenderingContext2D) => void };
    canvasContextSpy.mockReturnValue({ translate: vi.fn(), scale: vi.fn(), drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(portraitUrl);
    render(<MirrorDialog {...baseProps} localGeneratorStatus={{ configured: true, executablePath: 'C:\\fixtures\\flux\\bin\\sd-cli.exe', message: 'FLUX.2 Klein 4B local pronto.' }} onGenerateLocal={onGenerateLocal} />);
    expect(onGenerateLocal).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('combobox', { name: 'Gerador manual do Espelho' }), { target: { value: 'flux.2-klein-4b' } });
    fireEvent.click(screen.getByRole('button', { name: /Gerar prévia local/ }));
    await waitFor(() => expect(onGenerateLocal).toHaveBeenCalledWith(expect.stringMatching(/^local-/), expect.stringContaining('Transforme o cenário')));
    expect(await screen.findByAltText('Prévia gerada localmente pelo FLUX.2 Klein 4B')).toBeTruthy();
    expect(screen.getByText(/proposta local não aplicada/)).toBeTruthy();
    expect(screen.getByText(/2\.3 s/)).toBeTruthy();
    expect(baseProps.onSetAutonomy).not.toHaveBeenCalled();
  });

  it('does not enable local generation until a validated executable is configured', () => {
    render(<MirrorDialog {...baseProps} />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Gerador manual do Espelho' }), { target: { value: 'flux.2-klein-4b' } });
    expect((screen.getByRole('button', { name: /Gerar prévia local/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('requests a real local portrait analysis and displays its recommendation without applying it', async () => {
    const onEvaluateLocalVision = vi.fn().mockResolvedValue({ evaluation: { id: 'local-eval-test', kind: 'analysis', portraitVersionId: 'portrait-current', comparedPortraitVersionId: null, response: 'Os olhos e a franja são azuis.\nRecomendação: MANTER ATUAL', recommendation: 'maintain_current', evaluatedAt: 1_799_200_000_000, modelId: 'Qwen3-VL-2B-Instruct-Q4_K_M', elapsedMs: 2345, vulkanDevice: 'Vulkan0 Fixture GPU', gpuLayers: '29/29', modelMemory: 'VRAM model 1 GiB', personalityContextUsed: true, aestheticPreferencesUsed: false, technicalQuality: { imageMeasurements: { widthPixels: 2048, heightPixels: 1536, pixelCount: 3_145_728, fileSizeBytes: 321_000 }, qwenAssessment: { sharpness: 'soft', blur: 'possible', lighting: 'uneven', artifacts: 'inconclusive', visualNote: 'Nitidez suavizada e luz irregular aparentes.' } }, physicalAppearance: { features: [{ feature: 'eyes', certainty: 'visible', observation: 'olhos azuis' }, { feature: 'eyebrows', certainty: 'visible', observation: 'sobrancelhas arqueadas' }, { feature: 'bangs', certainty: 'not_visible', observation: '' }], styleEvidence: 'Detalhes digitais azuis no cenário.' }, warnings: [] }, mirror: { memory: { ...memory, currentPortrait: { ...memory.currentPortrait, filename: 'retrato-atual-preservado.png' } }, currentPortraitDataUrl: portraitUrl } });
    render(<MirrorDialog {...baseProps} localVisionStatus={{ configured: true, executablePath: 'C:\\fixtures\\qwen\\runtime\\llama-mtmd-cli.exe', message: 'Qwen pronto.' }} onEvaluateLocalVision={onEvaluateLocalVision} />);
    fireEvent.click(screen.getByRole('button', { name: 'Analisar retrato local' }));
    await waitFor(() => expect(onEvaluateLocalVision).toHaveBeenCalledWith('analysis', undefined));
    expect(await screen.findByText(/Os olhos e a franja são azuis/)).toBeTruthy();
    expect(screen.getByText(/Avaliação do Qwen · Manter atual/)).toBeTruthy();
    expect(screen.getByText(/Esta recomendação não altera o retrato/)).toBeTruthy();
    expect(screen.getByText(/Medição objetiva do arquivo original: 2\.048 × 1\.536 px/)).toBeTruthy();
    expect(screen.getByText(/Avaliação visual subjetiva do Qwen/)).toBeTruthy();
    expect(screen.getByText(/não representam preferência estética/)).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Traços físicos e estilo observados pelo Qwen' })).toBeTruthy();
    expect(screen.getByText('sobrancelhas arqueadas')).toBeTruthy();
    expect(screen.getByText('não visível nesta imagem')).toBeTruthy();
    expect(screen.getByText(/Estilo visível:/)).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Autonomia estética' })).toBeTruthy();
    expect(baseProps.onSetAutonomy).not.toHaveBeenCalled();
  });

  it('exposes the Tauri DEV reflection-only validation action without invoking image generation', async () => {
    const onRunSpontaneousReflectionTest = vi.fn().mockResolvedValue(undefined);
    render(<MirrorDialog
      {...baseProps}
      localVisionStatus={{ configured: true, executablePath: 'C:\\fixtures\\qwen\\runtime\\llama-mtmd-cli.exe', message: 'Qwen pronto.' }}
      onRunSpontaneousReflectionTest={onRunSpontaneousReflectionTest}
    />);
    fireEvent.click(screen.getByRole('button', { name: 'Executar uma reflexão espontânea · sem FLUX' }));
    await waitFor(() => expect(onRunSpontaneousReflectionTest).toHaveBeenCalledOnce());
    expect(baseProps.onGenerateLocal).not.toHaveBeenCalled();
    expect(baseProps.onSavePortrait).not.toHaveBeenCalled();
  });

  it('compares only the selected local snapshot and does not select or apply it', async () => {
    const onEvaluateLocalVision = vi.fn().mockResolvedValue({ evaluation: { id: 'local-eval-compare', kind: 'comparison', portraitVersionId: 'portrait-current', comparedPortraitVersionId: 'official-normandy-avatar-v1', response: 'O fundo mudou; a pose parece semelhante.\nRecomendação: INCONCLUSIVO', recommendation: 'inconclusive', evaluatedAt: 1_799_200_000_000, modelId: 'Qwen3-VL-2B-Instruct-Q4_K_M', elapsedMs: 4000, vulkanDevice: 'Vulkan0 Fixture GPU', gpuLayers: '29/29', modelMemory: 'VRAM model 1 GiB', personalityContextUsed: false, aestheticPreferencesUsed: false, warnings: [] }, mirror: { memory, currentPortraitDataUrl: portraitUrl } });
    render(<MirrorDialog {...baseProps} localVisionStatus={{ configured: true, executablePath: 'D:\\llama-mtmd-cli.exe', message: 'Qwen pronto.' }} onEvaluateLocalVision={onEvaluateLocalVision} />);
    fireEvent.click(screen.getByRole('button', { name: 'Comparar visuais' }));
    await waitFor(() => expect(baseProps.onLoadPortraitVersion).toHaveBeenCalledWith('official-normandy-avatar-v1'));
    fireEvent.click(screen.getByRole('button', { name: /Avaliar com Qwen3-VL local/ }));
    await waitFor(() => expect(onEvaluateLocalVision).toHaveBeenCalledWith('comparison', 'official-normandy-avatar-v1'));
    expect(await screen.findByText(/O fundo mudou; a pose parece semelhante/)).toBeTruthy();
    expect(screen.getByText(/Observação do Qwen · Inconclusivo/)).toBeTruthy();
    expect(baseProps.onRestorePortrait).not.toHaveBeenCalled();
    expect(baseProps.onSetAutonomy).not.toHaveBeenCalled();
  });
});
