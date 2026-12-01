import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn());

vi.mock('@tauri-apps/api/core', () => ({ invoke }));

import {
  mobileBridge,
  mobileModelSelectionFromTarget,
  mobileOpenCodeOutcome,
  mobileOpenCodeOutcomeFromHistory,
  mobileOutcomeAfterSendError,
  mobileRequestErrorCode,
  mobileResponseMatchesModel,
  parseMobileBridgeContext,
  parseMobileBridgeDesktopMessage,
  parseMobileBridgeMessageEvent,
  parseOrchestratorApprovalCard,
} from './mobile-bridge';

describe('mobileBridge service', () => {
  beforeEach(() => invoke.mockReset());

  it('validates an orchestrator approval card before displaying its decision controls', () => {
    const card = parseOrchestratorApprovalCard({
      approvalId: '11111111-1111-4111-8111-111111111111',
      runId: '22222222-2222-4222-8222-222222222222',
      stageId: 'stage_1', stageTitle: 'Etapa 1', kind: 'callLimit', summary: 'Progresso fixture.',
      callsUsed: 5, elapsedMs: 5000,
    });
    expect(card.kind).toBe('callLimit');
    expect(() => parseOrchestratorApprovalCard({ ...card, runId: 'invalid' })).toThrow(/não passou na validação/);
  });

  it('accepts only a loopback endpoint when the gateway is active', async () => {
    invoke.mockResolvedValueOnce({
      running: true,
      endpoint: 'http://127.0.0.1:41731',
      pairingExpiresAtUnixMs: null,
      pairedDevices: [],
    });

    await expect(mobileBridge.status()).resolves.toEqual({
      running: true,
      endpoint: 'http://127.0.0.1:41731',
      pairingExpiresAtUnixMs: null,
      pairedDevices: [],
    });
  });

  it('rejects a non-loopback endpoint from IPC', async () => {
    invoke.mockResolvedValueOnce({ running: true, endpoint: 'http://192.168.1.10:41731', pairingExpiresAtUnixMs: null, pairedDevices: [] });

    await expect(mobileBridge.status()).rejects.toThrow('fora do loopback local');
  });

  it('accepts bounded QA startup diagnostics without leaking into endpoint state', async () => {
    invoke.mockResolvedValueOnce({
      running: false,
      endpoint: null,
      pairingExpiresAtUnixMs: null,
      pairedDevices: [],
      startupError: 'O Tailscale ainda não está conectado.',
    });
    await expect(mobileBridge.status()).resolves.toMatchObject({
      running: false,
      startupError: 'O Tailscale ainda não está conectado.',
    });

    invoke.mockResolvedValueOnce({
      running: false,
      endpoint: null,
      pairingExpiresAtUnixMs: null,
      pairedDevices: [],
      startupError: 'x'.repeat(2_001),
    });
    await expect(mobileBridge.status()).rejects.toThrow('diagnóstico de inicialização');
  });

  it('starts the local gateway without creating a temporary QR invitation', async () => {
    invoke.mockResolvedValueOnce({
      endpoint: 'http://127.0.0.1:41731',
      pairingQrDataUrl: null,
      pairingExpiresAtUnixMs: null,
      pairedDevices: [],
    });

    await expect(mobileBridge.start()).resolves.toEqual({
      running: true,
      endpoint: 'http://127.0.0.1:41731',
      pairingExpiresAtUnixMs: null,
      pairingQrDataUrl: null,
      pairedDevices: [],
    });
    expect(invoke).toHaveBeenCalledWith('mobile_bridge_start');
  });

  it('starts the gateway without an invitation when both persisted device slots are occupied', async () => {
    const pairedDevices = [
      { deviceId: 'A'.repeat(22), expiresAtUnixMs: 1_900_000_000_000 },
      { deviceId: 'B'.repeat(22), expiresAtUnixMs: 1_900_000_000_000 },
    ];
    invoke.mockResolvedValueOnce({
      endpoint: 'http://127.0.0.1:41731',
      pairingQrDataUrl: null,
      pairingExpiresAtUnixMs: null,
      pairedDevices,
    });

    await expect(mobileBridge.start()).resolves.toEqual({
      running: true,
      endpoint: 'http://127.0.0.1:41731',
      pairingQrDataUrl: null,
      pairingExpiresAtUnixMs: null,
      pairedDevices,
    });
  });

  it('accepts regenerated invitations using the native refresh contract', async () => {
    invoke.mockResolvedValueOnce({
      pairingQrDataUrl: 'data:image/png;base64,aGVsbG8=',
      pairingExpiresAtUnixMs: 1_900_000_000_000,
    });

    await expect(mobileBridge.refreshPairing()).resolves.toEqual({
      pairingQrDataUrl: 'data:image/png;base64,aGVsbG8=',
      pairingExpiresAtUnixMs: 1_900_000_000_000,
    });
    expect(invoke).toHaveBeenCalledWith('mobile_bridge_pairing_refresh');
  });

  it('registers only the active context through native IPC and keeps paths out of mobile context responses', async () => {
    invoke.mockResolvedValueOnce(4);
    await expect(mobileBridge.setContext({
      instance: 'project',
      projectId: 'project-opaque',
      worktreeId: 'worktree-opaque',
      sessionId: 'ses_active',
      directory: 'D:\\Private\\Project',
      projectLabel: 'Projeto',
      worktreeLabel: 'main',
      sessionTitle: 'Conversa ativa',
      modelProviderId: 'provider',
      modelId: 'model',
      modelVariant: null,
      modelLabel: 'provider/model',
      connected: true,
      sending: false,
      targetReady: true,
      providerReady: true,
      blockedReason: null,
    })).resolves.toBe(4);
    expect(invoke).toHaveBeenCalledWith('mobile_bridge_context_set', expect.objectContaining({
      context: expect.objectContaining({ projectId: 'project-opaque', sessionId: 'ses_active' }),
    }));

    const response = parseMobileBridgeContext({
      contextRevision: 4,
      instance: 'project',
      projectId: 'project-opaque',
      worktreeId: 'worktree-opaque',
      sessionId: 'ses_active',
      projectLabel: 'Projeto',
      worktreeLabel: 'main',
      sessionTitle: 'Conversa ativa',
      modelProviderId: 'provider',
      modelId: 'model',
      modelVariant: null,
      modelLabel: 'provider/model',
      canSubmit: true,
      blockedReason: null,
    });
    expect(response).not.toHaveProperty('directory');
  });

  it('validates a queued mobile request before dispatching it to the desktop', () => {
    const requestId = 'b3df25a0-fc30-4f77-a9ad-a19629f0cae2';
    const context = {
      contextRevision: 7,
      instance: 'project',
      projectId: 'project-opaque',
      worktreeId: 'worktree-opaque',
      sessionId: 'ses_active',
      projectLabel: 'Projeto',
      worktreeLabel: 'main',
      sessionTitle: 'Conversa ativa',
      modelProviderId: 'provider',
      modelId: 'model',
      modelVariant: null,
      modelLabel: 'provider/model',
      canSubmit: true,
      blockedReason: null,
    } as const;
    const request = parseMobileBridgeDesktopMessage({
      requestId,
      contextRevision: 7,
      text: 'prompt de teste',
      target: context,
    });
    expect(request).toMatchObject({ requestId, contextRevision: 7, text: 'prompt de teste', target: { sessionId: 'ses_active' } });
    expect(parseMobileBridgeMessageEvent(requestId)).toBe(requestId);
    expect(() => parseMobileBridgeDesktopMessage({ ...request, target: { ...context, contextRevision: 8 } })).toThrow('não corresponde ao contexto ativo');
    expect(() => parseMobileBridgeMessageEvent('not-an-id')).toThrow('identificador inválido');
  });

  it('uses the exact model and variant carried by the validated mobile target', () => {
    const target = {
      modelProviderId: 'opencode',
      modelId: 'gemini-4-neon',
      modelVariant: 'high',
    };

    const selected = mobileModelSelectionFromTarget(target);

    expect(selected).toEqual({ providerID: 'opencode', modelID: 'gemini-4-neon', variant: 'high' });
    expect(mobileResponseMatchesModel({ providerID: 'opencode', modelID: 'gemini-4-neon', variant: 'high' }, selected!)).toBe(true);
    expect(mobileResponseMatchesModel({ providerID: 'openai', modelID: 'gpt-6-luna', variant: 'medium' }, selected!)).toBe(false);
    expect(mobileModelSelectionFromTarget({ ...target, modelProviderId: null })).toBeNull();
    const defaultVariant = mobileModelSelectionFromTarget({ ...target, modelVariant: null });
    expect(defaultVariant).toEqual({ providerID: 'opencode', modelID: 'gemini-4-neon' });
    expect(mobileResponseMatchesModel({ providerID: 'opencode', modelID: 'gemini-4-neon', variant: 'server-default' }, defaultVariant!)).toBe(true);
  });

  it('maps provider quota errors to safe mobile error codes without forwarding raw details', () => {
    expect(mobileRequestErrorCode('insufficient_quota: secret-token-should-not-leak')).toBe('noCredits');
    expect(mobileRequestErrorCode('401 invalid API key')).toBe('providerAuth');
    expect(mobileRequestErrorCode('unknown OpenCode failure')).toBe('generationFailed');
  });

  it('maps the actual OpenCode result to noResponse, completed, or modelMismatch', () => {
    const requested = { providerID: 'openai', modelID: 'gpt-6-luna', variant: 'medium' };
    expect(mobileOpenCodeOutcome({ publicText: '', hasAttachments: false, model: null, openCodeRequestId: 'msg_no_text' }, requested))
      .toEqual({ status: 'noResponse', openCodeRequestId: 'msg_no_text' });
    expect(mobileOpenCodeOutcome({
      publicText: 'Resposta fixture', hasAttachments: false,
      model: { providerID: 'openai', modelID: 'gpt-6-luna', variant: 'medium' },
      openCodeRequestId: 'msg_completed',
    }, requested)).toEqual({ status: 'completed', openCodeRequestId: 'msg_completed' });
    expect(mobileOpenCodeOutcome({
      publicText: 'Resposta fixture', hasAttachments: false,
      model: { providerID: 'opencode', modelID: 'gemini-4-neon' },
      openCodeRequestId: 'msg_wrong_model',
    }, requested)).toEqual({ status: 'failed', errorCode: 'modelMismatch', openCodeRequestId: 'msg_wrong_model' });
  });

  it('recovers a mobile outcome only from the assistant response attached to the exact OpenCode RequestId', () => {
    const requestId = 'msg_open_code_fixture';
    const requested = { providerID: 'openai', modelID: 'gpt-6-luna', variant: 'medium' };
    const history = [
      { info: { id: requestId, role: 'user' }, parts: [{ type: 'text', text: 'Oi' }] },
      {
        info: {
          id: 'msg_assistant_intermediate',
          parentID: requestId,
          role: 'assistant',
          model: { providerID: 'openai', modelID: 'gpt-6-luna', variant: 'medium' },
        },
        parts: [],
        attachments: [],
      },
      {
        info: {
          id: 'msg_assistant_fixture',
          parentID: requestId,
          role: 'assistant',
          model: { providerID: 'openai', modelID: 'gpt-6-luna', variant: 'medium' },
        },
        parts: [{ type: 'text', text: 'Oi! 👋' }],
        attachments: [],
      },
      { info: { id: 'msg_unrelated', parentID: 'msg_other_request', role: 'assistant' }, parts: [{ type: 'text', text: 'Não associar' }] },
    ];

    expect(mobileOpenCodeOutcomeFromHistory(history, requestId, requested)).toEqual({
      status: 'completed',
      openCodeRequestId: requestId,
    });
    expect(mobileOpenCodeOutcomeFromHistory(history, 'msg_missing', requested)).toBeNull();
    expect(mobileOpenCodeOutcomeFromHistory([{
      info: { id: 'msg_wrong_model', parentID: requestId, role: 'assistant', model: { providerID: 'other', modelID: 'model' } },
      parts: [{ type: 'text', text: 'Não aceitar modelo divergente' }],
      attachments: [],
    }], requestId, requested)).toEqual({
      status: 'failed',
      errorCode: 'modelMismatch',
      openCodeRequestId: requestId,
    });
  });

  it('does not turn a history-confirmed OpenCode success into a mobile failure after a later Desktop error', () => {
    const historyResponse = { status: 'completed' as const, openCodeRequestId: 'msg_history_confirmed' };
    expect(mobileOutcomeAfterSendError({
      noPublicResponse: false,
      historyOutcome: 'succeeded',
      historyResponse,
      requestAccepted: true,
      backendSessionStillActive: false,
      errorCode: 'desktopBlocked',
      openCodeRequestId: 'msg_history_confirmed',
    })).toEqual(historyResponse);
    expect(mobileOutcomeAfterSendError({
      noPublicResponse: true,
      historyOutcome: 'succeeded',
      historyResponse,
      requestAccepted: true,
      backendSessionStillActive: false,
      errorCode: 'desktopBlocked',
      openCodeRequestId: 'msg_history_confirmed',
    })).toEqual(historyResponse);
    expect(mobileOutcomeAfterSendError({
      noPublicResponse: false,
      historyOutcome: 'succeeded',
      historyResponse: null,
      requestAccepted: true,
      backendSessionStillActive: false,
      errorCode: 'desktopBlocked',
      openCodeRequestId: 'msg_history_confirmed',
    })).toEqual({ status: 'unconfirmed', openCodeRequestId: 'msg_history_confirmed' });
    expect(mobileOutcomeAfterSendError({
      noPublicResponse: false,
      historyOutcome: 'failed',
      historyResponse: null,
      requestAccepted: true,
      backendSessionStillActive: false,
      errorCode: 'desktopBlocked',
      openCodeRequestId: 'msg_failed',
    })).toEqual({ status: 'failed', errorCode: 'desktopBlocked', openCodeRequestId: 'msg_failed' });
  });

  it('completes a gateway request receipt without sending the prompt from the service', async () => {
    invoke.mockResolvedValueOnce(true);
    await expect(mobileBridge.completeMessage(
      'b3df25a0-fc30-4f77-a9ad-a19629f0cae2',
      'completed',
      null,
      'msg_user_fixture',
    )).resolves.toBe(true);
    expect(invoke).toHaveBeenCalledWith('mobile_bridge_message_complete', {
      requestId: 'b3df25a0-fc30-4f77-a9ad-a19629f0cae2',
      status: 'completed',
      errorCode: null,
      openCodeRequestId: 'msg_user_fixture',
    });
  });

  it('queries a receipt only for the exact RequestId and target session', async () => {
    const requestId = 'b3df25a0-fc30-4f77-a9ad-a19629f0cae2';
    const target = {
      instance: 'project' as const,
      projectId: 'project-opaque',
      worktreeId: 'worktree-opaque',
      sessionId: 'ses_active',
      modelProviderId: 'openai',
      modelId: 'gpt-6-luna',
      modelVariant: 'medium',
    };
    invoke.mockResolvedValueOnce({
      requestId,
      status: 'completed',
      error: null,
      contextRevision: 9,
      target,
      openCodeRequestId: 'msg_user_fixture',
    });

    await expect(mobileBridge.messageStatus(requestId, target)).resolves.toMatchObject({
      requestId,
      status: 'completed',
      target,
      openCodeRequestId: 'msg_user_fixture',
    });
    expect(invoke).toHaveBeenCalledWith('mobile_bridge_message_status', { requestId, target });

    invoke.mockResolvedValueOnce({
      requestId,
      status: 'completed',
      error: null,
      contextRevision: 9,
      target: { ...target, sessionId: 'ses_other' },
      openCodeRequestId: 'msg_user_fixture',
    });
    await expect(mobileBridge.messageStatus(requestId, target)).rejects.toThrow('outro envio ou contexto');
  });

  it('validates device identifiers and revokes by opaque id', async () => {
    invoke.mockResolvedValueOnce({ running: true, endpoint: 'http://127.0.0.1:41731', pairingExpiresAtUnixMs: null, pairedDevices: [{ deviceId: 'A'.repeat(22), expiresAtUnixMs: 1_900_000_000_000 }] });
    await expect(mobileBridge.status()).resolves.toMatchObject({ pairedDevices: [{ deviceId: 'A'.repeat(22) }] });
    invoke.mockResolvedValueOnce(true);
    await expect(mobileBridge.revokeDevice('A'.repeat(22))).resolves.toBe(true);
    expect(invoke).toHaveBeenCalledWith('mobile_bridge_device_revoke', { deviceId: 'A'.repeat(22) });
  });
});
