// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MobileBridgeControl } from './MobileBridgeControl';

const mobileBridge = vi.hoisted(() => ({
  status: vi.fn(),
  start: vi.fn(),
  refreshPairing: vi.fn(),
  cancelPairing: vi.fn(),
  stop: vi.fn(),
  revokeDevice: vi.fn(),
  setContext: vi.fn(),
  claimPendingMessage: vi.fn(),
  completeMessage: vi.fn(),
  messageStatus: vi.fn(),
}));
const pairEvent = vi.hoisted(() => ({
  callback: null as null | ((event: { payload: unknown }) => void),
}));
const messageEvent = vi.hoisted(() => ({
  callback: null as null | ((event: { payload: unknown }) => void),
}));
const submitPrompt = vi.hoisted(() => vi.fn());

vi.mock('../services/mobile-bridge', () => ({
  MOBILE_BRIDGE_PAIRED_EVENT: 'normandy:mobile-bridge-paired',
  MOBILE_BRIDGE_MESSAGE_EVENT: 'normandy:mobile-bridge-message',
  mobileBridge,
  mobileBridgeErrorMessage: (reason: unknown) => reason instanceof Error ? reason.message : String(reason),
  mobileReceiptTarget: (target: {
    instance: 'project' | 'personal';
    projectId: string | null;
    worktreeId: string | null;
    sessionId: string | null;
    modelProviderId: string | null;
    modelId: string | null;
    modelVariant: string | null;
  }) => ({
    instance: target.instance,
    projectId: target.projectId,
    worktreeId: target.worktreeId,
    sessionId: target.sessionId,
    modelProviderId: target.modelProviderId,
    modelId: target.modelId,
    modelVariant: target.modelVariant,
  }),
  parsePairedMobileDevice: (value: unknown) => {
    if (typeof value !== 'object' || value === null || !('deviceId' in value) || !('expiresAtUnixMs' in value)) {
      throw new Error('invalid paired device');
    }
    return { deviceId: value.deviceId as string, expiresAtUnixMs: value.expiresAtUnixMs as number };
  },
  parseMobileBridgeMessageEvent: (value: unknown) => {
    if (typeof value !== 'string' || !/^[a-f0-9-]{36}$/i.test(value)) throw new Error('invalid message event');
    return value;
  },
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (event: string, callback: (event: { payload: unknown }) => void) => {
    if (event === 'normandy:mobile-bridge-paired') pairEvent.callback = callback;
    if (event === 'normandy:mobile-bridge-message') messageEvent.callback = callback;
    return vi.fn();
  }),
}));

const activeContext = {
  instance: 'project' as const,
  projectId: 'a'.repeat(36),
  worktreeId: 'b'.repeat(36),
  sessionId: 'ses_test_01',
  directory: 'C:\\private\\project',
  projectLabel: 'Projeto teste',
  worktreeLabel: 'main',
  sessionTitle: 'Sessão ativa',
  modelProviderId: 'fixture-provider',
  modelId: 'fixture-model',
  modelVariant: null,
  modelLabel: 'fixture-provider/fixture-model',
  connected: true,
  sending: false,
  targetReady: true,
  providerReady: true,
  blockedReason: null,
};

function renderControl(nativeAvailable = true) {
  return render(<MobileBridgeControl nativeAvailable={nativeAvailable} activeContext={activeContext} onSendPrompt={submitPrompt} />);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  pairEvent.callback = null;
  messageEvent.callback = null;
});

describe('MobileBridgeControl', () => {
  beforeEach(() => submitPrompt.mockReset());

  it('loads current state and starts/stops the local bridge on request', async () => {
    mobileBridge.setContext.mockResolvedValue(1);
    mobileBridge.claimPendingMessage.mockResolvedValue(null);
    mobileBridge.stop.mockResolvedValue(undefined);
    mobileBridge.status.mockResolvedValue({ running: false, endpoint: null, pairingExpiresAtUnixMs: null, pairedDevices: [] });
    mobileBridge.start.mockResolvedValue({ running: true, endpoint: 'http://127.0.0.1:41731', pairingQrDataUrl: null, pairingExpiresAtUnixMs: null, pairedDevices: [] });
    mobileBridge.refreshPairing.mockResolvedValue({ pairingQrDataUrl: 'data:image/png;base64,aGVsbG8=', pairingExpiresAtUnixMs: Date.now() + 60_000 });
    mobileBridge.stop.mockResolvedValue(undefined);
    const user = userEvent.setup();

    renderControl();

    const startButton = await screen.findByRole('button', { name: 'Iniciar gateway móvel' });
    expect(mobileBridge.status).toHaveBeenCalledTimes(1);
    await user.click(startButton);
    expect(await screen.findByRole('dialog', { name: 'Parear celular' })).toBeTruthy();
    expect(screen.queryByRole('img', { name: 'QR Code de pareamento temporário' })).toBeNull();
    expect(screen.getByText('Gateway ativo. Gere um QR temporário somente quando for parear um novo dispositivo.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /Gerar QR temporário/ }));
    expect(await screen.findByRole('img', { name: 'QR Code de pareamento temporário' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Parar e revogar todos' }));
    await waitFor(() => expect(mobileBridge.stop).toHaveBeenCalledTimes(1));
    expect(screen.getByText('Desligado')).toBeTruthy();
  });

  it('shows recoverable IPC errors without claiming the bridge started', async () => {
    mobileBridge.setContext.mockResolvedValue(1);
    mobileBridge.claimPendingMessage.mockResolvedValue(null);
    mobileBridge.status.mockResolvedValue({ running: false, endpoint: null, pairingExpiresAtUnixMs: null, pairedDevices: [] });
    const startupError = 'O Tailscale recusou a operação solicitada: serve: failed to configure HTTPS\nPermission denied while updating the local Serve configuration.';
    mobileBridge.start.mockRejectedValue(new Error(startupError));
    const user = userEvent.setup();

    renderControl();
    await user.click(await screen.findByRole('button', { name: 'Iniciar gateway móvel' }));

    const alert = await screen.findByRole('alert');
    expect(alert.querySelector('pre')?.textContent).toBe(startupError);
    expect(alert.querySelector('pre')?.getAttribute('title')).toBeNull();
    expect(screen.getByRole('button', { name: 'Iniciar gateway móvel' })).toBeTruthy();
  });

  it('surfaces a failed automatic QA start and leaves a manual server retry available', async () => {
    mobileBridge.setContext.mockResolvedValue(1);
    mobileBridge.claimPendingMessage.mockResolvedValue(null);
    const startupError = 'O Tailscale ainda não está conectado.';
    mobileBridge.status.mockResolvedValue({
      running: false,
      endpoint: null,
      pairingExpiresAtUnixMs: null,
      pairedDevices: [],
      startupError,
    });

    renderControl();

    const alert = await screen.findByRole('alert');
    expect(alert.querySelector('pre')?.textContent).toBe(startupError);
    expect(screen.getByRole('button', { name: 'Iniciar gateway móvel' })).toBeTruthy();
    expect(mobileBridge.start).not.toHaveBeenCalled();
  });

  it('starts the gateway even when OpenCode context synchronization fails', async () => {
    mobileBridge.setContext.mockRejectedValue(new Error('context unavailable'));
    mobileBridge.claimPendingMessage.mockResolvedValue(null);
    mobileBridge.status.mockResolvedValue({ running: false, endpoint: null, pairingExpiresAtUnixMs: null, pairedDevices: [] });
    mobileBridge.start.mockResolvedValue({ running: true, endpoint: 'http://127.0.0.1:41731', pairingQrDataUrl: null, pairingExpiresAtUnixMs: null, pairedDevices: [] });
    const user = userEvent.setup();

    renderControl();
    await user.click(await screen.findByRole('button', { name: 'Iniciar gateway móvel' }));

    expect(mobileBridge.start).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('dialog', { name: 'Parear celular' })).toBeTruthy();
  });

  it('invalidates the pending bootstrap when the user closes the QR', async () => {
    mobileBridge.setContext.mockResolvedValue(1);
    mobileBridge.claimPendingMessage.mockResolvedValue(null);
    mobileBridge.status.mockResolvedValue({ running: false, endpoint: null, pairingExpiresAtUnixMs: null, pairedDevices: [] });
    mobileBridge.start.mockResolvedValue({ running: true, endpoint: 'http://127.0.0.1:41731', pairingQrDataUrl: null, pairingExpiresAtUnixMs: null, pairedDevices: [] });
    mobileBridge.refreshPairing.mockResolvedValue({ pairingQrDataUrl: 'data:image/png;base64,aGVsbG8=', pairingExpiresAtUnixMs: Date.now() + 60_000 });
    mobileBridge.cancelPairing.mockResolvedValue(true);
    const user = userEvent.setup();

    renderControl();
    await user.click(await screen.findByRole('button', { name: 'Iniciar gateway móvel' }));
    await user.click(await screen.findByRole('button', { name: /Gerar QR temporário/ }));
    await user.click(await screen.findByRole('button', { name: 'Fechar QR de pareamento' }));

    await waitFor(() => expect(mobileBridge.cancelPairing).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog', { name: 'Parear celular' })).toBeNull();
    expect(screen.getByText('Local ativo')).toBeTruthy();
  });

  it('refreshes pairing state and lets the desktop revoke a paired device', async () => {
    mobileBridge.setContext.mockResolvedValue(1);
    mobileBridge.claimPendingMessage.mockResolvedValue(null);
    const deviceId = 'A'.repeat(22);
    mobileBridge.status
      .mockResolvedValue({ running: true, endpoint: 'http://127.0.0.1:41731', pairingExpiresAtUnixMs: null, pairedDevices: [] })
      .mockResolvedValueOnce({ running: false, endpoint: null, pairingExpiresAtUnixMs: null, pairedDevices: [] })
      .mockResolvedValueOnce({ running: true, endpoint: 'http://127.0.0.1:41731', pairingExpiresAtUnixMs: null, pairedDevices: [{ deviceId, expiresAtUnixMs: Date.now() + 60_000 }] });
    mobileBridge.start.mockResolvedValue({ running: true, endpoint: 'http://127.0.0.1:41731', pairingQrDataUrl: null, pairingExpiresAtUnixMs: null, pairedDevices: [] });
    mobileBridge.refreshPairing.mockResolvedValue({ pairingQrDataUrl: 'data:image/png;base64,aGVsbG8=', pairingExpiresAtUnixMs: Date.now() + 60_000 });
    mobileBridge.revokeDevice.mockResolvedValue(true);
    const user = userEvent.setup();

    renderControl();
    await user.click(await screen.findByRole('button', { name: 'Iniciar gateway móvel' }));
    await user.click(await screen.findByRole('button', { name: /Gerar QR temporário/ }));
    await user.click(screen.getByRole('button', { name: 'Verificar pareamento' }));
    expect(await screen.findByText('Celular pareado')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Revogar' }));
    await waitFor(() => expect(mobileBridge.revokeDevice).toHaveBeenCalledWith(deviceId));
  });

  it('automatically hides the QR and shows the paired device on the native event', async () => {
    mobileBridge.setContext.mockResolvedValue(1);
    mobileBridge.claimPendingMessage.mockResolvedValue(null);
    const deviceId = 'B'.repeat(22);
    mobileBridge.status.mockResolvedValue({ running: false, endpoint: null, pairingExpiresAtUnixMs: null, pairedDevices: [] });
    mobileBridge.start.mockResolvedValue({ running: true, endpoint: 'http://127.0.0.1:41731', pairingQrDataUrl: null, pairingExpiresAtUnixMs: null, pairedDevices: [] });
    mobileBridge.refreshPairing.mockResolvedValue({ pairingQrDataUrl: 'data:image/png;base64,aGVsbG8=', pairingExpiresAtUnixMs: Date.now() + 60_000 });
    const user = userEvent.setup();

    renderControl();
    await user.click(await screen.findByRole('button', { name: 'Iniciar gateway móvel' }));
    expect(screen.queryByRole('img', { name: 'QR Code de pareamento temporário' })).toBeNull();
    await user.click(await screen.findByRole('button', { name: /Gerar QR temporário/ }));
    expect(await screen.findByRole('img', { name: 'QR Code de pareamento temporário' })).toBeTruthy();
    await waitFor(() => expect(pairEvent.callback).not.toBeNull());

    await act(async () => pairEvent.callback?.({ payload: { deviceId, expiresAtUnixMs: Date.now() + 60_000 } }));

    expect(screen.queryByRole('img', { name: 'QR Code de pareamento temporário' })).toBeNull();
    expect(screen.getByText('Celular pareado')).toBeTruthy();
    expect(mobileBridge.status).toHaveBeenCalledTimes(1);
  });

  it('regenerates a QR after the previous invitation expires', async () => {
    mobileBridge.setContext.mockResolvedValue(1);
    mobileBridge.claimPendingMessage.mockResolvedValue(null);
    mobileBridge.status
      .mockResolvedValue({ running: true, endpoint: 'http://127.0.0.1:41731', pairingExpiresAtUnixMs: null, pairedDevices: [] })
      .mockResolvedValueOnce({ running: false, endpoint: null, pairingExpiresAtUnixMs: null, pairedDevices: [] });
    mobileBridge.start.mockResolvedValue({ running: true, endpoint: 'http://127.0.0.1:41731', pairingQrDataUrl: null, pairingExpiresAtUnixMs: null, pairedDevices: [] });
    mobileBridge.refreshPairing.mockResolvedValue({ pairingQrDataUrl: 'data:image/png;base64,bmV3', pairingExpiresAtUnixMs: Date.now() + 60_000 });
    const user = userEvent.setup();

    renderControl();
    await user.click(await screen.findByRole('button', { name: 'Iniciar gateway móvel' }));
    expect(await screen.findByText('Gateway ativo. Gere um QR temporário somente quando for parear um novo dispositivo.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /Gerar QR temporário/ }));

    expect(await screen.findByRole('img', { name: 'QR Code de pareamento temporário' })).toBeTruthy();
    expect(mobileBridge.refreshPairing).toHaveBeenCalledTimes(1);
  });

  it('generates another QR while keeping the already paired device connected', async () => {
    mobileBridge.claimPendingMessage.mockResolvedValue(null);
    const deviceId = 'C'.repeat(22);
    const pairedDevices = [{ deviceId, expiresAtUnixMs: Date.now() + 60_000 }];
    mobileBridge.status.mockResolvedValue({ running: true, endpoint: 'http://127.0.0.1:41731', pairingExpiresAtUnixMs: null, pairedDevices });
    mobileBridge.refreshPairing.mockResolvedValue({ pairingQrDataUrl: 'data:image/png;base64,bmV3', pairingExpiresAtUnixMs: Date.now() + 60_000 });
    mobileBridge.cancelPairing.mockResolvedValue(true);
    const user = userEvent.setup();

    renderControl();
    await user.click(await screen.findByRole('button', { name: 'Abrir pareamento do gateway móvel' }));
    expect(await screen.findByText('Celular pareado')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: /Gerar QR temporário/ }));

    expect(await screen.findByRole('img', { name: 'QR Code de pareamento temporário' })).toBeTruthy();
    expect(screen.getByText('Celular pareado')).toBeTruthy();
    expect(mobileBridge.refreshPairing).toHaveBeenCalledTimes(1);
    expect(mobileBridge.revokeDevice).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Fechar QR de pareamento' }));
    await waitFor(() => expect(mobileBridge.cancelPairing).toHaveBeenCalledTimes(1));
    expect(mobileBridge.revokeDevice).not.toHaveBeenCalled();
  });

  it('opens a restored gateway with two devices and explains why no new QR is available', async () => {
    mobileBridge.claimPendingMessage.mockResolvedValue(null);
    const pairedDevices = [
      { deviceId: 'D'.repeat(22), expiresAtUnixMs: Date.now() + 60_000 },
      { deviceId: 'E'.repeat(22), expiresAtUnixMs: Date.now() + 60_000 },
    ];
    mobileBridge.status.mockResolvedValue({ running: false, endpoint: null, pairingExpiresAtUnixMs: null, pairedDevices });
    mobileBridge.start.mockResolvedValue({
      running: true,
      endpoint: 'http://127.0.0.1:41731',
      pairingQrDataUrl: null,
      pairingExpiresAtUnixMs: null,
      pairedDevices,
    });
    const user = userEvent.setup();

    renderControl();
    await user.click(await screen.findByRole('button', { name: 'Iniciar gateway móvel' }));

    expect(await screen.findByRole('dialog', { name: 'Parear celular' })).toBeTruthy();
    expect(screen.getAllByText(/Celular pareado/)).toHaveLength(2);
    expect(screen.getByText(/Limite de celulares pareados atingido/)).toBeTruthy();
    expect(screen.queryByRole('img', { name: 'QR Code de pareamento temporário' })).toBeNull();
  });

  it('dispatches one claimed mobile prompt through the active Desktop callback and acknowledges acceptance', async () => {
    const requestId = 'b3df25a0-fc30-4f77-a9ad-a19629f0cae2';
    const target = {
      contextRevision: 7,
      instance: 'project' as const,
      projectId: activeContext.projectId,
      worktreeId: activeContext.worktreeId,
      sessionId: activeContext.sessionId,
      projectLabel: activeContext.projectLabel,
      worktreeLabel: activeContext.worktreeLabel,
      sessionTitle: activeContext.sessionTitle,
      modelProviderId: activeContext.modelProviderId,
      modelId: activeContext.modelId,
      modelVariant: activeContext.modelVariant,
      modelLabel: activeContext.modelLabel,
      canSubmit: true,
      blockedReason: null,
    };
    mobileBridge.status.mockResolvedValue({ running: true, endpoint: 'http://127.0.0.1:41731', pairingExpiresAtUnixMs: null, pairedDevices: [] });
    mobileBridge.refreshPairing.mockResolvedValue({ pairingQrDataUrl: 'data:image/png;base64,aGVsbG8=', pairingExpiresAtUnixMs: Date.now() + 60_000 });
    mobileBridge.setContext.mockResolvedValue(7);
    mobileBridge.claimPendingMessage.mockResolvedValueOnce(null).mockResolvedValueOnce({
      requestId,
      contextRevision: 7,
      text: 'prompt fixture',
      target,
    }).mockResolvedValue(null);
    mobileBridge.completeMessage.mockResolvedValue(true);
    mobileBridge.messageStatus.mockResolvedValue({
      requestId,
      status: 'completed',
      error: null,
      contextRevision: 7,
      target: {
        instance: 'project',
        projectId: activeContext.projectId,
        worktreeId: activeContext.worktreeId,
        sessionId: activeContext.sessionId,
        modelProviderId: activeContext.modelProviderId,
        modelId: activeContext.modelId,
        modelVariant: activeContext.modelVariant,
      },
      openCodeRequestId: 'msg_open_code_fixture',
    });
    submitPrompt.mockImplementationOnce(async (_requestId, _text, _target, onSubmitted, onOutcome) => {
      onSubmitted();
      onOutcome({ status: 'completed', openCodeRequestId: 'msg_open_code_fixture' });
      return true;
    });

    renderControl();
    await waitFor(() => expect(messageEvent.callback).not.toBeNull());
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Abrir pareamento do gateway móvel' }));
    expect(await screen.findByRole('dialog', { name: 'Parear celular' })).toBeTruthy();
    await waitFor(() => expect(mobileBridge.claimPendingMessage).toHaveBeenCalledTimes(1));
    await act(async () => {
      messageEvent.callback?.({ payload: requestId });
      messageEvent.callback?.({ payload: requestId });
    });

    await waitFor(() => expect(submitPrompt).toHaveBeenCalledWith(requestId, 'prompt fixture', target, expect.any(Function), expect.any(Function)));
    await waitFor(() => expect(mobileBridge.completeMessage).toHaveBeenCalledWith(requestId, 'completed', null, 'msg_open_code_fixture'));
    expect(mobileBridge.messageStatus).toHaveBeenCalledWith(requestId, {
      instance: 'project',
      projectId: activeContext.projectId,
      worktreeId: activeContext.worktreeId,
      sessionId: activeContext.sessionId,
      modelProviderId: activeContext.modelProviderId,
      modelId: activeContext.modelId,
      modelVariant: activeContext.modelVariant,
    });
    expect(screen.getByText(/Último envio · Resposta concluída/)).toBeTruthy();
    expect(screen.getByText('msg_open_code_fixture')).toBeTruthy();
    expect(submitPrompt).toHaveBeenCalledTimes(1);
    expect(mobileBridge.claimPendingMessage).toHaveBeenCalledTimes(3);

    mobileBridge.messageStatus.mockResolvedValueOnce(null);
    await user.click(screen.getByRole('button', { name: 'Consultar estado' }));
    await waitFor(() => expect(screen.queryByText(/Último envio ·/)).toBeNull());
    await waitFor(() => expect(screen.getAllByRole('alert').some((alert) =>
      alert.textContent?.includes('gateway não encontrou esse recibo'))).toBe(true));
  });

  it('authorizes a catalog-selected mobile target independently of the Desktop active session', async () => {
    const requestId = 'acb3ec4d-1f2a-4fb8-8c3b-7342f78cc991';
    const target = {
      contextRevision: 2,
      instance: 'project' as const,
      projectId: 'c'.repeat(36),
      worktreeId: 'd'.repeat(36),
      sessionId: 'ses_mobile_selected',
      projectLabel: 'Projeto selecionado no celular',
      worktreeLabel: 'feature/chat',
      sessionTitle: 'Conversa mobile',
      modelProviderId: 'fixture-provider',
      modelId: 'fixture-model',
      modelVariant: null,
      modelLabel: 'fixture-provider/fixture-model',
      canSubmit: true,
      blockedReason: null,
    };
    const validateTarget = vi.fn(async () => true);
    mobileBridge.status.mockResolvedValue({ running: true, endpoint: 'http://127.0.0.1:41731', pairingExpiresAtUnixMs: null, pairedDevices: [] });
    mobileBridge.setContext.mockResolvedValue(1);
    mobileBridge.claimPendingMessage.mockResolvedValueOnce(null).mockResolvedValueOnce({
      requestId, contextRevision: 2, text: 'mensagem no destino independente', target,
    }).mockResolvedValue(null);
    mobileBridge.completeMessage.mockResolvedValue(true);
    mobileBridge.messageStatus.mockResolvedValue({
      requestId, status: 'completed', error: null, contextRevision: 2,
      target: {
        instance: 'project', projectId: target.projectId, worktreeId: target.worktreeId,
        sessionId: target.sessionId, modelProviderId: target.modelProviderId,
        modelId: target.modelId, modelVariant: target.modelVariant,
      },
      openCodeRequestId: 'msg_mobile_selected',
    });
    submitPrompt.mockImplementationOnce(async (_id, _text, _target, onSubmitted, onOutcome) => {
      onSubmitted();
      onOutcome({ status: 'completed', openCodeRequestId: 'msg_mobile_selected' });
      return true;
    });

    render(<MobileBridgeControl
      nativeAvailable
      activeContext={activeContext}
      validateTarget={validateTarget}
      onSendPrompt={submitPrompt}
    />);
    await waitFor(() => expect(messageEvent.callback).not.toBeNull());
    await act(async () => { messageEvent.callback?.({ payload: requestId }); });

    await waitFor(() => expect(submitPrompt).toHaveBeenCalledWith(
      requestId,
      'mensagem no destino independente',
      target,
      expect.any(Function),
      expect.any(Function),
    ));
    expect(validateTarget).toHaveBeenCalledWith(target);
    await waitFor(() => expect(mobileBridge.completeMessage).toHaveBeenCalledWith(requestId, 'completed', null, 'msg_mobile_selected'));
    expect(mobileBridge.messageStatus).toHaveBeenCalledWith(requestId, {
      instance: 'project', projectId: target.projectId, worktreeId: target.worktreeId,
      sessionId: target.sessionId, modelProviderId: target.modelProviderId,
      modelId: target.modelId, modelVariant: target.modelVariant,
    });
  });

  it('rejects a queued mobile prompt when its context revision is stale', async () => {
    const requestId = 'c3df25a0-fc30-4f77-a9ad-a19629f0cae3';
    const target = {
      contextRevision: 8,
      instance: 'project' as const,
      projectId: activeContext.projectId,
      worktreeId: activeContext.worktreeId,
      sessionId: activeContext.sessionId,
      projectLabel: activeContext.projectLabel,
      worktreeLabel: activeContext.worktreeLabel,
      sessionTitle: activeContext.sessionTitle,
      modelProviderId: activeContext.modelProviderId,
      modelId: activeContext.modelId,
      modelVariant: activeContext.modelVariant,
      modelLabel: activeContext.modelLabel,
      canSubmit: true,
      blockedReason: null,
    };
    mobileBridge.status.mockResolvedValue({ running: true, endpoint: 'http://127.0.0.1:41731', pairingExpiresAtUnixMs: null, pairedDevices: [] });
    mobileBridge.setContext.mockResolvedValue(7);
    mobileBridge.claimPendingMessage.mockResolvedValueOnce(null).mockResolvedValueOnce({
      requestId,
      contextRevision: 8,
      text: 'do-not-route-to-another-session',
      target,
    }).mockResolvedValue(null);
    mobileBridge.completeMessage.mockResolvedValue(true);
    mobileBridge.messageStatus.mockResolvedValue({
      requestId,
      status: 'failed',
      error: 'O projeto, a sessão ou o modelo mudou.',
      contextRevision: 8,
      target: {
        instance: 'project',
        projectId: activeContext.projectId,
        worktreeId: activeContext.worktreeId,
        sessionId: activeContext.sessionId,
        modelProviderId: activeContext.modelProviderId,
        modelId: activeContext.modelId,
        modelVariant: activeContext.modelVariant,
      },
      openCodeRequestId: null,
    });

    renderControl();
    await waitFor(() => expect(messageEvent.callback).not.toBeNull());
    await waitFor(() => expect(mobileBridge.claimPendingMessage).toHaveBeenCalledTimes(1));
    await act(async () => messageEvent.callback?.({ payload: requestId }));

    await waitFor(() => expect(mobileBridge.completeMessage).toHaveBeenCalledWith(requestId, 'failed', 'contextChanged', null));
    expect(mobileBridge.messageStatus).toHaveBeenCalledWith(requestId, {
      instance: 'project',
      projectId: activeContext.projectId,
      worktreeId: activeContext.worktreeId,
      sessionId: activeContext.sessionId,
      modelProviderId: activeContext.modelProviderId,
      modelId: activeContext.modelId,
      modelVariant: activeContext.modelVariant,
    });
    expect(submitPrompt).not.toHaveBeenCalled();
  });

  it('surfaces a receipt whose terminal status conflicts with the OpenCode result', async () => {
    const requestId = 'a4f6484d-9fa7-42d4-8ada-a02b96386d6a';
    const openCodeRequestId = 'msg_open_code_conflict';
    const target = {
      contextRevision: 7,
      instance: 'project' as const,
      projectId: activeContext.projectId,
      worktreeId: activeContext.worktreeId,
      sessionId: activeContext.sessionId,
      projectLabel: activeContext.projectLabel,
      worktreeLabel: activeContext.worktreeLabel,
      sessionTitle: activeContext.sessionTitle,
      modelProviderId: activeContext.modelProviderId,
      modelId: activeContext.modelId,
      modelVariant: activeContext.modelVariant,
      modelLabel: activeContext.modelLabel,
      canSubmit: true,
      blockedReason: null,
    };
    mobileBridge.status.mockResolvedValue({ running: true, endpoint: 'http://127.0.0.1:41731', pairingExpiresAtUnixMs: null, pairedDevices: [] });
    mobileBridge.setContext.mockResolvedValue(7);
    mobileBridge.claimPendingMessage.mockResolvedValueOnce(null).mockResolvedValueOnce({
      requestId,
      contextRevision: 7,
      text: 'prompt fixture',
      target,
    }).mockResolvedValue(null);
    mobileBridge.completeMessage.mockResolvedValue(true);
    mobileBridge.messageStatus.mockResolvedValue({
      requestId,
      status: 'noResponse',
      error: 'receipt fixture mismatch',
      contextRevision: 7,
      target: {
        instance: 'project',
        projectId: activeContext.projectId,
        worktreeId: activeContext.worktreeId,
        sessionId: activeContext.sessionId,
        modelProviderId: activeContext.modelProviderId,
        modelId: activeContext.modelId,
        modelVariant: activeContext.modelVariant,
      },
      openCodeRequestId,
    });
    submitPrompt.mockImplementationOnce(async (_id, _text, _target, onSubmitted, onOutcome) => {
      onSubmitted();
      onOutcome({ status: 'completed', openCodeRequestId });
      return true;
    });

    renderControl();
    await waitFor(() => expect(messageEvent.callback).not.toBeNull());
    await waitFor(() => expect(mobileBridge.claimPendingMessage).toHaveBeenCalledTimes(1));
    await act(async () => messageEvent.callback?.({ payload: requestId }));

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('não corresponde ao RequestId, resultado ou resposta OpenCode');
    expect(mobileBridge.completeMessage).toHaveBeenCalledWith(requestId, 'completed', null, openCodeRequestId);
    expect(submitPrompt).toHaveBeenCalledTimes(1);
  });

  it.each([
    { requestId: 'd3df25a0-fc30-4f77-a9ad-a19629f0cae4', outcome: { status: 'noResponse' as const } },
    { requestId: 'e3df25a0-fc30-4f77-a9ad-a19629f0cae5', outcome: { status: 'failed' as const, errorCode: 'noCredits' as const } },
  ])('records the terminal $outcome.status result under its original RequestId', async ({ requestId, outcome }) => {
    const target = {
      contextRevision: 7,
      instance: 'project' as const,
      projectId: activeContext.projectId,
      worktreeId: activeContext.worktreeId,
      sessionId: activeContext.sessionId,
      projectLabel: activeContext.projectLabel,
      worktreeLabel: activeContext.worktreeLabel,
      sessionTitle: activeContext.sessionTitle,
      modelProviderId: activeContext.modelProviderId,
      modelId: activeContext.modelId,
      modelVariant: activeContext.modelVariant,
      modelLabel: activeContext.modelLabel,
      canSubmit: true,
      blockedReason: null,
    };
    mobileBridge.status.mockResolvedValue({ running: true, endpoint: 'http://127.0.0.1:41731', pairingExpiresAtUnixMs: null, pairedDevices: [] });
    mobileBridge.setContext.mockResolvedValue(7);
    mobileBridge.claimPendingMessage.mockResolvedValueOnce(null).mockResolvedValueOnce({
      requestId,
      contextRevision: 7,
      text: 'prompt fixture',
      target,
    }).mockResolvedValue(null);
    mobileBridge.completeMessage.mockResolvedValue(true);
    mobileBridge.messageStatus.mockResolvedValue({
      requestId,
      status: outcome.status,
      error: null,
      contextRevision: 7,
      target: {
        instance: 'project',
        projectId: activeContext.projectId,
        worktreeId: activeContext.worktreeId,
        sessionId: activeContext.sessionId,
        modelProviderId: activeContext.modelProviderId,
        modelId: activeContext.modelId,
        modelVariant: activeContext.modelVariant,
      },
      openCodeRequestId: null,
    });
    submitPrompt.mockImplementationOnce(async (_id, _text, _target, onSubmitted, reportOutcome) => {
      onSubmitted();
      reportOutcome(outcome);
      return true;
    });

    renderControl();
    await waitFor(() => expect(messageEvent.callback).not.toBeNull());
    await waitFor(() => expect(mobileBridge.claimPendingMessage).toHaveBeenCalledTimes(1));
    await act(async () => messageEvent.callback?.({ payload: requestId }));

    await waitFor(() => expect(mobileBridge.completeMessage).toHaveBeenCalledWith(
      requestId,
      outcome.status,
      outcome.errorCode ?? null,
      'openCodeRequestId' in outcome ? outcome.openCodeRequestId ?? null : null,
    ));
    expect(submitPrompt).toHaveBeenCalledTimes(1);
  });

  it('renders nothing and performs no IPC in web preview', () => {
    const { container } = renderControl(false);
    expect(container.childElementCount).toBe(0);
    expect(mobileBridge.status).not.toHaveBeenCalled();
  });
});
