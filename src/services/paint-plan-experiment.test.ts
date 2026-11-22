import { beforeEach, describe, expect, it, vi } from 'vitest';

const openCodeMocks = vi.hoisted(() => ({
  createSession: vi.fn(),
  personalCreateSession: vi.fn(),
  send: vi.fn(),
  personalSend: vi.fn(),
}));

vi.mock('./opencode', () => ({ openCode: openCodeMocks }));

import { paintPlanExperimentArtifactsAvailableLocally, runPaintPlanExperiment, validatePaintPlanJson } from './paint-plan-experiment';

const realPlanFixtures = import.meta.glob<string>(
  '/references/normandy-5b-ai-paint/staging/run-21-plan-geometry-binding/input/paint-plan-output.json',
  { eager: true, query: '?raw', import: 'default' },
);
const realPaintPlanText = realPlanFixtures['/references/normandy-5b-ai-paint/staging/run-21-plan-geometry-binding/input/paint-plan-output.json'] ?? null;
const artifactBackedIt = paintPlanExperimentArtifactsAvailableLocally() ? it : it.skip;

const validPlan = {
  schemaVersion: 'normandy.paint-plan.v1',
  planStatus: 'insufficient_information',
  sourcePrompt: 'Pinte a carroceria de preto.',
  summary: 'O pedido não identifica uma geometria atual.',
  componentPlans: [],
  referencesUsed: [],
  preservationPolicy: {
    geometry: 'preserve',
    unidentifiedSurfaceRegions: 'preserve',
    logosAndText: 'preserve_unless_explicitly_requested',
    existingDetails: [],
  },
  confirmationRequests: [],
  globalUncertainties: ['Nenhuma imagem ou geometria foi fornecida.'],
  requiresHumanApproval: true,
  paintAuthorization: 'not_authorized',
};

function sendResponse(sessionId: string, text: string) {
  return {
    info: { id: 'msg_assistant_real', parentID: 'msg_user_real', sessionID: sessionId },
    parts: [{ type: 'text', text }],
  };
}

describe('experimento de plano de pintura 5B.2.1C', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    openCodeMocks.personalCreateSession.mockResolvedValue({ id: 'ses_paint_dedicated' });
    openCodeMocks.createSession.mockResolvedValue({ id: 'ses_project_dedicated' });
    openCodeMocks.personalSend.mockImplementation((_sessionId: string, _text: string, _model: unknown, _attachments: unknown[],) => Promise.resolve(sendResponse('ses_paint_dedicated', JSON.stringify(validPlan))));
    openCodeMocks.send.mockImplementation((_directory: string, _sessionId: string, _text: string, _model: unknown, _attachments: unknown[],) => Promise.resolve(sendResponse('ses_project_dedicated', JSON.stringify(validPlan))));
  });

  artifactBackedIt('cria uma sessão pessoal dedicada e envia somente com o modelo explicitamente selecionado', async () => {
    const selectedModel = { providerID: 'opencode', modelID: 'hy4-flash-free', variant: 'fast' };
    const onSessionCreated = vi.fn();
    const result = await runPaintPlanExperiment(true, '', selectedModel, onSessionCreated);

    expect(openCodeMocks.personalCreateSession).toHaveBeenCalledOnce();
    expect(openCodeMocks.personalSend).toHaveBeenCalledOnce();
    expect(openCodeMocks.personalSend).toHaveBeenCalledWith('ses_paint_dedicated', expect.stringContaining('SCHEMA JSON DE SAÍDA'), selectedModel, [], null, null, false);
    expect(openCodeMocks.personalSend.mock.calls[0]?.[1]).toContain('Não invoque a ferramenta question/Forms');
    expect(openCodeMocks.createSession).not.toHaveBeenCalled();
    expect(openCodeMocks.send).not.toHaveBeenCalled();
    expect(onSessionCreated).toHaveBeenCalledWith({ id: 'ses_paint_dedicated' });
    expect(result).toMatchObject({ sessionId: 'ses_paint_dedicated', providerId: 'opencode', modelId: 'hy4-flash-free', variant: 'fast', validation: { valid: true } });
  });

  artifactBackedIt('mantém a sessão do projeto isolada e recusa resposta associada a outra sessão', async () => {
    openCodeMocks.send.mockResolvedValueOnce(sendResponse('ses_other', JSON.stringify(validPlan)));
    const onSessionCreated = vi.fn();

    await expect(runPaintPlanExperiment(false, 'C:\\fixture\\project', { providerID: 'provider', modelID: 'model' }, onSessionCreated))
      .rejects.toThrow('sessão diferente');
    expect(openCodeMocks.createSession).toHaveBeenCalledWith('C:\\fixture\\project');
    expect(openCodeMocks.send).toHaveBeenCalledWith('C:\\fixture\\project', 'ses_project_dedicated', expect.any(String), { providerID: 'provider', modelID: 'model' }, [], null);
    expect(openCodeMocks.personalCreateSession).not.toHaveBeenCalled();
    expect(onSessionCreated).toHaveBeenCalledWith({ id: 'ses_project_dedicated' });
  });

  artifactBackedIt('encaminha OpenAI, modelo e variante selecionados sem fallback e preserva o erro de compatibilidade', async () => {
    const selectedModel = { providerID: 'openai', modelID: 'gpt-5.5', variant: 'codex' };
    const apiError = new Error("The 'gpt-5.5' model is not supported when using Codex with a ChatGPT account.");
    openCodeMocks.personalSend.mockRejectedValueOnce(apiError);

    await expect(runPaintPlanExperiment(true, '', selectedModel, vi.fn())).rejects.toBe(apiError);

    expect(openCodeMocks.personalSend).toHaveBeenCalledWith('ses_paint_dedicated', expect.any(String), selectedModel, [], null, null, false);
    expect(openCodeMocks.createSession).not.toHaveBeenCalled();
    expect(openCodeMocks.send).not.toHaveBeenCalled();
  });

  artifactBackedIt('valida o documento completo contra o schema e rejeita JSON inválido ou campos extras', () => {
    expect(validatePaintPlanJson(JSON.stringify(validPlan))).toMatchObject({ valid: true, errors: [] });
    expect(validatePaintPlanJson('{')).toMatchObject({ valid: false });
    expect(validatePaintPlanJson(JSON.stringify({ ...validPlan, paintAuthorization: 'authorized' }))).toMatchObject({ valid: false });
    expect(validatePaintPlanJson(JSON.stringify({ ...validPlan, extra: true })).errors.join(' ')).toContain('propriedade adicional');
  });

  it.skipIf(realPaintPlanText === null)('preserva e valida a resposta 5B.2.1C fornecida para o vínculo geométrico', () => {
    if (realPaintPlanText === null) return;
    expect(validatePaintPlanJson(realPaintPlanText)).toMatchObject({ valid: true, errors: [] });
    const plan = JSON.parse(realPaintPlanText) as { componentPlans: Array<{ componentId: string }>; preservationPolicy: { existingDetails: string[] }; paintAuthorization: string };
    expect(plan.componentPlans.map((component) => component.componentId)).toEqual(['carroceria', 'motor', 'pneus', 'rodas', 'vidros']);
    expect(plan.preservationPolicy.existingDetails).toContain('Preservar os faróis e não aplicar neles pintura da carroceria.');
    expect(plan.paintAuthorization).toBe('not_authorized');
  });

  it.skipIf(paintPlanExperimentArtifactsAvailableLocally())('bloqueia o envio quando os artefatos originais não estão disponíveis', async () => {
    await expect(runPaintPlanExperiment(true, '', { providerID: 'provider', modelID: 'model' }, vi.fn()))
      .rejects.toThrow('Os artefatos originais do experimento 5B.2.1C estão ausentes ou inválidos');
    expect(openCodeMocks.personalCreateSession).not.toHaveBeenCalled();
    expect(openCodeMocks.personalSend).not.toHaveBeenCalled();
  });
});
