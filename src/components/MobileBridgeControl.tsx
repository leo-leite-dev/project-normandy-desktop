import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { listen } from '@tauri-apps/api/event';
import { AlertCircle, LoaderCircle, QrCode, RefreshCw, ShieldCheck, Smartphone, X } from 'lucide-react';
import { MOBILE_BRIDGE_MESSAGE_EVENT, MOBILE_BRIDGE_PAIRED_EVENT, mobileBridge, mobileBridgeErrorMessage, mobileReceiptTarget, parseMobileBridgeMessageEvent, parsePairedMobileDevice, type MobileBridgeContextInput, type MobileBridgeContextSnapshot, type MobileBridgeRequestReceipt, type MobileBridgeSendOutcome } from '../services/mobile-bridge';
import '../styles/mobile-bridge.scss';

interface Props {
  nativeAvailable: boolean;
  activeContext: MobileBridgeContextInput;
  modelCatalogDiagnostic?: string | null;
  validateTarget?: (target: MobileBridgeContextSnapshot) => Promise<boolean>;
  onSendPrompt: (
    requestId: string,
    text: string,
    target: MobileBridgeContextSnapshot,
    onSubmitted: () => void,
    onOutcome: (outcome: MobileBridgeSendOutcome) => void,
  ) => Promise<boolean>;
}

function mobileTargetMatchesContext(target: MobileBridgeContextSnapshot, context: MobileBridgeContextInput): boolean {
  return target.instance === context.instance
    && target.projectId === context.projectId
    && target.worktreeId === context.worktreeId
    && target.sessionId === context.sessionId
    && target.projectLabel === context.projectLabel
    && target.worktreeLabel === context.worktreeLabel
    && target.sessionTitle === context.sessionTitle
    && target.modelProviderId === context.modelProviderId
    && target.modelId === context.modelId
    && target.modelVariant === context.modelVariant
    && target.modelLabel === context.modelLabel;
}

function mobileReceiptStatusLabel(status: MobileBridgeRequestReceipt['status']): string {
  switch (status) {
    case 'queued': return 'Na fila';
    case 'dispatched': return 'Processando no Desktop';
    case 'completed': return 'Resposta concluída';
    case 'noResponse': return 'Concluída sem resposta textual';
    case 'failed': return 'Falha';
    case 'unconfirmed': return 'Estado não confirmado';
  }
}

export function MobileBridgeControl({ nativeAvailable, activeContext, modelCatalogDiagnostic = null, validateTarget, onSendPrompt }: Props) {
  const [running, setRunning] = useState(false);
  const [loading, setLoading] = useState(nativeAvailable);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pairingOpen, setPairingOpen] = useState(false);
  const [pairingQrDataUrl, setPairingQrDataUrl] = useState<string | null>(null);
  const [pairingExpiresAt, setPairingExpiresAt] = useState<number | null>(null);
  const [pairedDevices, setPairedDevices] = useState<Awaited<ReturnType<typeof mobileBridge.status>>['pairedDevices']>([]);
  const [now, setNow] = useState(Date.now());
  const [mobileRequestInFlight, setMobileRequestInFlight] = useState(false);
  const [lastReceipt, setLastReceipt] = useState<MobileBridgeRequestReceipt | null>(null);
  const [receiptBusy, setReceiptBusy] = useState(false);
  const activeContextRef = useRef(activeContext);
  const contextSignature = JSON.stringify(activeContext);
  const contextSignatureRef = useRef(contextSignature);
  const registeredContextSignatureRef = useRef<string | null>(null);
  const registeredContextRevisionRef = useRef<number | null>(null);
  const contextSyncQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const mobileHandlerRef = useRef({ context: activeContext, validateTarget, onSendPrompt });
  const drainingMobileRequestsRef = useRef(false);
  const pendingMobileDrainRef = useRef(false);
  activeContextRef.current = activeContext;
  contextSignatureRef.current = contextSignature;
  mobileHandlerRef.current = { context: activeContext, validateTarget, onSendPrompt };

  const syncContext = async (context: MobileBridgeContextInput, signature: string): Promise<number> => {
    const pending = contextSyncQueueRef.current
      .catch(() => undefined)
      .then(() => mobileBridge.setContext(context));
    contextSyncQueueRef.current = pending.then(() => undefined, () => undefined);
    const revision = await pending;
    if (contextSignatureRef.current === signature) {
      registeredContextSignatureRef.current = signature;
      registeredContextRevisionRef.current = revision;
    }
    return revision;
  };

  const syncLatestContext = async (): Promise<number> => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const context = activeContextRef.current;
      const signature = contextSignatureRef.current;
      const revision = await syncContext(context, signature);
      if (signature === contextSignatureRef.current) return revision;
    }
    throw new Error('O contexto ativo mudou durante a sincronização. Tente novamente.');
  };

  const completeAndReadReceipt = async (
    requestId: string,
    contextRevision: number,
    target: MobileBridgeContextSnapshot,
    outcome: MobileBridgeSendOutcome,
  ): Promise<void> => {
    const saved = await mobileBridge.completeMessage(
      requestId,
      outcome.status,
      outcome.errorCode ?? null,
      outcome.openCodeRequestId ?? null,
    );
    if (!saved) {
      setLastReceipt(null);
      setError('O Desktop não confirmou a atualização do recibo móvel.');
      return;
    }
    const receipt = await mobileBridge.messageStatus(requestId, mobileReceiptTarget(target));
    if (!receipt) {
      setLastReceipt(null);
      setError('O recibo deste RequestId não pôde ser consultado no gateway ativo.');
      return;
    }
    setLastReceipt(receipt);
    if (receipt.requestId !== requestId
      || receipt.contextRevision !== contextRevision
      || receipt.status !== outcome.status
      || (outcome.openCodeRequestId && receipt.openCodeRequestId !== outcome.openCodeRequestId)) {
      setError('O recibo retornado não corresponde ao RequestId, resultado ou resposta OpenCode deste envio.');
    }
  };

  const refreshLastReceipt = async () => {
    if (!lastReceipt || !running) return;
    setReceiptBusy(true);
    setError(null);
    try {
      const receipt = await mobileBridge.messageStatus(lastReceipt.requestId, lastReceipt.target);
      if (!receipt) {
        setLastReceipt(null);
        throw new Error('O gateway não encontrou esse recibo para o alvo registrado.');
      }
      setLastReceipt(receipt);
    } catch (reason) {
      setError(mobileBridgeErrorMessage(reason));
    } finally {
      setReceiptBusy(false);
    }
  };

  const drainMobileRequests = async () => {
    if (!nativeAvailable) return;
    pendingMobileDrainRef.current = true;
    if (drainingMobileRequestsRef.current) return;
    drainingMobileRequestsRef.current = true;
    try {
      while (pendingMobileDrainRef.current) {
        pendingMobileDrainRef.current = false;
        await contextSyncQueueRef.current.catch(() => undefined);
        const request = await mobileBridge.claimPendingMessage();
        if (!request) continue;
        const current = mobileHandlerRef.current;
        const signature = JSON.stringify(current.context);
        const matchesDesktopContext = mobileTargetMatchesContext(request.target, current.context);
        let targetAuthorized = matchesDesktopContext
          && registeredContextSignatureRef.current === signature
          && registeredContextRevisionRef.current === request.contextRevision;
        if (!targetAuthorized && current.validateTarget) {
          try {
            targetAuthorized = await current.validateTarget(request.target);
          } catch {
            targetAuthorized = false;
          }
        }
        if (request.target.contextRevision !== request.contextRevision
          || !request.target.canSubmit || !targetAuthorized) {
          const outcome: MobileBridgeSendOutcome = { status: 'failed', errorCode: 'contextChanged' };
          await completeAndReadReceipt(request.requestId, request.contextRevision, request.target, outcome).catch((reason: unknown) => {
            setError(mobileBridgeErrorMessage(reason));
          });
          continue;
        }

        let openCodeAccepted = false;
        let outcome: MobileBridgeSendOutcome | null = null;
        const acknowledge = () => {
          openCodeAccepted = true;
        };
        const reportOutcome = (result: MobileBridgeSendOutcome) => {
          if (outcome === null) outcome = result;
        };

        setMobileRequestInFlight(true);
        try {
          await current.onSendPrompt(request.requestId, request.text, request.target, acknowledge, reportOutcome);
          const finalOutcome = outcome ?? {
            status: openCodeAccepted ? 'unconfirmed' as const : 'failed' as const,
            ...(openCodeAccepted ? {} : { errorCode: 'generationFailed' as const }),
          };
          await completeAndReadReceipt(request.requestId, request.contextRevision, request.target, finalOutcome);
        } catch {
          const fallbackOutcome = outcome ?? (openCodeAccepted
            ? { status: 'unconfirmed' as const }
            : { status: 'failed' as const, errorCode: 'generationFailed' as const });
          await completeAndReadReceipt(request.requestId, request.contextRevision, request.target, fallbackOutcome).catch((reason: unknown) => {
            setError(mobileBridgeErrorMessage(reason));
          });
        } finally {
          setMobileRequestInFlight(false);
        }
      }
    } catch (reason) {
      setError(mobileBridgeErrorMessage(reason));
    } finally {
      drainingMobileRequestsRef.current = false;
      if (pendingMobileDrainRef.current) void drainMobileRequestsRef.current();
    }
  };
  const drainMobileRequestsRef = useRef(drainMobileRequests);
  drainMobileRequestsRef.current = drainMobileRequests;

  useEffect(() => {
    if (!nativeAvailable) return;
    let active = true;
    void mobileBridge.status()
      .then((status) => {
        if (active) {
          setRunning(status.running);
          setPairedDevices(status.pairedDevices);
          setPairingExpiresAt(status.pairingExpiresAtUnixMs);
          setError(status.startupError ?? null);
        }
      })
      .catch((reason: unknown) => {
        if (active) setError(mobileBridgeErrorMessage(reason));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [nativeAvailable]);

  useEffect(() => {
    if (!nativeAvailable) return;
    registeredContextSignatureRef.current = null;
    registeredContextRevisionRef.current = null;
    void syncLatestContext().catch((reason: unknown) => {
      setError(mobileBridgeErrorMessage(reason));
    });
  }, [nativeAvailable, contextSignature]);

  useEffect(() => {
    if (!nativeAvailable) return;
    let active = true;
    let unlisten: (() => void) | null = null;
    void listen<unknown>(MOBILE_BRIDGE_PAIRED_EVENT, (event) => {
      if (!active) return;
      try {
        const device = parsePairedMobileDevice(event.payload);
        setPairedDevices((current) => current.some((item) => item.deviceId === device.deviceId)
          ? current
          : [...current, device].slice(0, 2));
        setPairingQrDataUrl(null);
        setPairingExpiresAt(null);
        setPairingOpen(true);
        setError(null);
      } catch (reason) {
        setError(mobileBridgeErrorMessage(reason));
      }
    }).then((stopListening) => {
      if (active) unlisten = stopListening;
      else stopListening();
    }).catch((reason: unknown) => {
      if (active) setError(mobileBridgeErrorMessage(reason));
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [nativeAvailable]);

  useEffect(() => {
    if (!nativeAvailable) return;
    let active = true;
    let unlisten: (() => void) | null = null;
    void listen<unknown>(MOBILE_BRIDGE_MESSAGE_EVENT, ({ payload }) => {
      if (!active) return;
      try {
        parseMobileBridgeMessageEvent(payload);
        void drainMobileRequestsRef.current();
      } catch (reason) {
        setError(mobileBridgeErrorMessage(reason));
      }
    }).then((stopListening) => {
      if (active) {
        unlisten = stopListening;
        void drainMobileRequestsRef.current();
      } else {
        stopListening();
      }
    }).catch((reason: unknown) => {
      if (active) setError(mobileBridgeErrorMessage(reason));
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [nativeAvailable]);

  useEffect(() => {
    if (!pairingOpen || !pairingExpiresAt) return;
    const timer = window.setInterval(() => {
      const currentTime = Date.now();
      setNow(currentTime);
      if (currentTime >= pairingExpiresAt) {
        setPairingQrDataUrl(null);
        window.clearInterval(timer);
      }
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [pairingOpen, pairingExpiresAt]);

  useEffect(() => {
    if (!error) return;
    const timeout = window.setTimeout(() => setError(null), 10_000);
    return () => window.clearTimeout(timeout);
  }, [error]);

  if (!nativeAvailable) return null;

  const toggleBridge = async () => {
    if (running) {
      setPairingOpen(true);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const status = await mobileBridge.start();
      setRunning(status.running);
      setPairingQrDataUrl(null);
      setPairingExpiresAt(null);
      setPairedDevices(status.pairedDevices);
      setError(status.startupError ?? null);
      setPairingOpen(true);
    } catch (reason) {
      setError(mobileBridgeErrorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  const refreshPairing = async () => {
    setBusy(true);
    setError(null);
    try {
      if (!running) throw new Error('Inicie o gateway e o Tailscale Serve antes de renovar o convite.');
      const invitation = await mobileBridge.refreshPairing();
      setPairingQrDataUrl(invitation.pairingQrDataUrl);
      setPairingExpiresAt(invitation.pairingExpiresAtUnixMs);
    } catch (reason) {
      setError(mobileBridgeErrorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  const refreshStatus = async () => {
    setBusy(true);
    setError(null);
    try {
      const status = await mobileBridge.status();
      setRunning(status.running);
      setPairedDevices(status.pairedDevices);
      setPairingExpiresAt(status.pairingExpiresAtUnixMs);
    } catch (reason) {
      setError(mobileBridgeErrorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  const stopBridge = async () => {
    setBusy(true);
    setError(null);
    try {
      await mobileBridge.stop();
      setRunning(false);
      setPairedDevices([]);
      setPairingQrDataUrl(null);
      setPairingExpiresAt(null);
      setPairingOpen(false);
    } catch (reason) {
      setError(mobileBridgeErrorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  const closePairing = async () => {
    const hasPendingInvitation = pairingQrDataUrl !== null;
    setPairingOpen(false);
    setPairingQrDataUrl(null);
    if (!running || !hasPendingInvitation) return;
    await mobileBridge.cancelPairing().catch((reason: unknown) => {
      setError(mobileBridgeErrorMessage(reason));
    });
  };

  const revokeDevice = async (deviceId: string) => {
    setBusy(true);
    setError(null);
    try {
      await mobileBridge.revokeDevice(deviceId);
      await refreshStatus();
    } catch (reason) {
      setError(mobileBridgeErrorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  const label = loading
    ? 'Verificando gateway local'
    : busy
      ? running ? 'Parando gateway local' : 'Iniciando gateway local'
      : running
        ? 'Gateway local e Tailscale Serve ativos'
        : 'Gateway local desligado';
  const ActionIcon = loading || busy ? LoaderCircle : running ? QrCode : Smartphone;
  const secondsRemaining = pairingExpiresAt === null
    ? 0
    : Math.max(0, Math.ceil((pairingExpiresAt - now) / 1_000));

  return (
    <>
    <div className={`mobile-bridge-control${running ? ' mobile-bridge-control--active' : ''}${error ? ' mobile-bridge-control--error' : ''}`}>
      <button
        type="button"
        className="mobile-bridge-control__toggle"
        aria-label={running ? 'Abrir pareamento do gateway móvel' : 'Iniciar gateway móvel'}
        aria-pressed={running}
        aria-busy={loading || busy}
        title={`${label}. Gateway HTTP restrito a 127.0.0.1; HTTPS Tailscale apenas para dispositivos autorizados.`}
        disabled={loading || busy}
        onClick={() => void toggleBridge()}
      >
        <ActionIcon size={15} className={loading || busy ? 'mobile-bridge-control__spinner' : ''} />
        <span className="mobile-bridge-control__label">Celular</span>
        <span className="mobile-bridge-control__state">{loading ? 'Verificando' : running ? 'Local ativo' : 'Desligado'}</span>
        <span className="mobile-bridge-control__dot" aria-hidden="true" />
      </button>
      {modelCatalogDiagnostic && <p className="mobile-bridge-model-catalog-status" role="status">{modelCatalogDiagnostic}</p>}
      {error && (
        <section className="mobile-bridge-error-toast" role="alert" aria-labelledby="mobile-bridge-error-title" aria-live="assertive">
          <div className="mobile-bridge-error-toast__heading">
            <AlertCircle size={15} aria-hidden="true" />
            <strong id="mobile-bridge-error-title">Falha no Mobile Bridge</strong>
            <button type="button" aria-label="Dispensar erro do gateway móvel" onClick={() => setError(null)}>
              <X size={14} aria-hidden="true" />
            </button>
          </div>
          <pre>{error}</pre>
        </section>
      )}
      <span className="sr-only" role="status" aria-live="polite">{label}</span>
    </div>
    {pairingOpen && createPortal(
      <div className="mobile-bridge-pairing-backdrop" role="presentation">
          <section className="mobile-bridge-pairing" role="dialog" aria-modal="true" aria-labelledby="mobile-bridge-pairing-title">
            <header className="mobile-bridge-pairing__header">
              <div>
                <span className="eyebrow">TAILSCALE · HTTPS</span>
                <h2 id="mobile-bridge-pairing-title">Parear celular</h2>
              </div>
              <button type="button" className="icon-button" aria-label="Fechar QR de pareamento" onClick={() => void closePairing()}>
                <X size={16} />
              </button>
            </header>
            <p className="mobile-bridge-pairing__notice"><ShieldCheck size={15} /> Gateway restrito: mensagens e aprovações do Orchestrator autenticadas. OpenCode permanece em loopback.</p>
            {pairedDevices.length > 0 && (
              <div className="mobile-bridge-pairing__devices" aria-live="polite">
                {pairedDevices.map((device, index) => (
                  <div className="mobile-bridge-pairing__device" key={device.deviceId}>
                    <span><i />Celular pareado {pairedDevices.length > 1 ? index + 1 : ''}<small>Expira {new Date(device.expiresAtUnixMs).toLocaleString()}</small></span>
                    <button type="button" className="secondary-button" disabled={busy || mobileRequestInFlight} onClick={() => void revokeDevice(device.deviceId)}>Revogar</button>
                  </div>
                ))}
              </div>
            )}
            {pairingQrDataUrl && secondsRemaining > 0 ? (
              <div className="mobile-bridge-pairing__invitation">
                <img src={pairingQrDataUrl} alt="QR Code de pareamento temporário" />
                <p>Escaneie somente no celular autorizado. Este convite expira em <strong>{secondsRemaining}s</strong> e só pode ser usado uma vez.</p>
              </div>
            ) : pairedDevices.length >= 2 ? (
              <p className="mobile-bridge-pairing__expired" role="status">Limite de celulares pareados atingido. Revogue um dispositivo para gerar outro QR.</p>
            ) : pairedDevices.length === 0 ? (
              <p className="mobile-bridge-pairing__expired" role="status">Gateway ativo. Gere um QR temporário somente quando for parear um novo dispositivo.</p>
            ) : null}
            {lastReceipt
              && lastReceipt.target.instance === activeContext.instance
              && lastReceipt.target.projectId === activeContext.projectId
              && lastReceipt.target.worktreeId === activeContext.worktreeId
              && lastReceipt.target.sessionId === activeContext.sessionId && (
              <section className="mobile-bridge-pairing__receipt" aria-label="Último recibo móvel">
                <div className="mobile-bridge-pairing__receipt-heading">
                  <strong>Último envio · {mobileReceiptStatusLabel(lastReceipt.status)}</strong>
                  <button type="button" className="secondary-button" disabled={receiptBusy || !running} onClick={() => void refreshLastReceipt()}>
                    {receiptBusy ? 'Consultando…' : 'Consultar estado'}
                  </button>
                </div>
                <dl>
                  <div><dt>RequestId / OperationId</dt><dd><code>{lastReceipt.requestId}</code></dd></div>
                  <div><dt>Sessão</dt><dd><code>{lastReceipt.target.sessionId}</code></dd></div>
                  <div><dt>Modelo</dt><dd>{lastReceipt.target.modelProviderId}/{lastReceipt.target.modelId}{lastReceipt.target.modelVariant ? ` · ${lastReceipt.target.modelVariant}` : ''}</dd></div>
                  {lastReceipt.openCodeRequestId && <div><dt>RequestId OpenCode</dt><dd><code>{lastReceipt.openCodeRequestId}</code></dd></div>}
                  {lastReceipt.error && <div className="mobile-bridge-pairing__receipt-error" role="status"><dt>Detalhe</dt><dd>{lastReceipt.error}</dd></div>}
                </dl>
              </section>
            )}
            <div className="mobile-bridge-pairing__actions">
              <button type="button" className="secondary-button" disabled={busy} onClick={() => void refreshPairing()}>
                <RefreshCw size={14} /> Gerar QR temporário
              </button>
              <button type="button" className="secondary-button" disabled={busy} onClick={() => void refreshStatus()}>
                Verificar pareamento
              </button>
              <button type="button" className="danger-button" disabled={busy || mobileRequestInFlight} onClick={() => void stopBridge()}>
                Parar e revogar todos
              </button>
            </div>
          </section>
      </div>,
      document.body,
    )}
    </>
  );
}
