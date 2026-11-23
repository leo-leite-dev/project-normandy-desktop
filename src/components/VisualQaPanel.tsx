import { useEffect, useState } from 'react';
import { Camera, RefreshCw, ShieldOff } from 'lucide-react';
import { openCode, type VisualQaCapture, type VisualQaWindow } from '../services/opencode';

type CaptureState = 'idle' | 'capturing' | 'success' | 'error' | 'unavailable';

export function VisualQaPanel({ directory, sessionId, nativeAvailable }: { directory: string; sessionId: string | null; nativeAvailable: boolean }) {
  const [windows, setWindows] = useState<VisualQaWindow[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [authorized, setAuthorized] = useState<VisualQaWindow | null>(null);
  const [capture, setCapture] = useState<VisualQaCapture | null>(null);
  const [state, setState] = useState<CaptureState>('idle');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => () => { void openCode.visualQaRevokeWindow().catch(() => undefined); }, [directory, sessionId]);

  async function refreshWindows() {
    setBusy(true); setError(null);
    try { setWindows(await openCode.visualQaWindows()); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }

  async function chooseWindow(id: string) {
    setSelectedId(id); setAuthorized(null); setCapture(null); setState('idle'); setError(null); setBusy(true);
    try { await openCode.visualQaRevokeWindow(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }

  async function authorize() {
    const target = windows.find((item) => item.id === selectedId);
    if (!target || !directory || !nativeAvailable) return;
    setBusy(true); setError(null); setCapture(null); setState('idle');
    try { setAuthorized(await openCode.visualQaAuthorizeWindow(directory, sessionId, target)); }
    catch (reason) { setAuthorized(null); setError(reason instanceof Error ? reason.message : String(reason)); setState('unavailable'); }
    finally { setBusy(false); }
  }

  async function captureNow() {
    if (!authorized) return;
    setBusy(true); setError(null); setState('capturing');
    try { setCapture(await openCode.visualQaCapture(directory, sessionId)); setState('success'); }
    catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      setError(message); setCapture(null);
      const unavailable = /janela.*(disponível|minimizad)|identidade.*mudou|título.*mudou/i.test(message);
      setState(unavailable ? 'unavailable' : 'error');
      if (unavailable) {
        setAuthorized(null);
        await openCode.visualQaRevokeWindow().catch(() => undefined);
      }
    } finally { setBusy(false); }
  }

  async function stop() {
    setBusy(true);
    try { await openCode.visualQaRevokeWindow(); setAuthorized(null); setCapture(null); setState('idle'); setError(null); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); setState('error'); }
    finally { setBusy(false); }
  }

  const stateText: Record<CaptureState, string> = { idle: 'Inativa', capturing: 'Capturando…', success: 'Captura real concluída', error: 'Falha na captura', unavailable: 'Janela indisponível' };
  return <section className="visual-qa panel" aria-labelledby="visual-qa-title">
    <header className="visual-qa__heading"><div><span className="eyebrow">CAPTURA AUTORIZADA · SEM IA</span><h1 id="visual-qa-title">QA Visual</h1></div><span className={`visual-qa__state visual-qa__state--${state}`} role="status">{stateText[state]}</span></header>
    <p className="visual-qa__context">Projeto/worktree: <strong>{directory || 'Nenhum projeto selecionado'}</strong>{sessionId && <> · Sessão: <strong>{sessionId}</strong></>}</p>
    {!nativeAvailable && <p role="alert" className="visual-qa__message">A captura de janelas reais requer a Normandy Desktop no Windows.</p>}
    {nativeAvailable && !directory && <p role="alert" className="visual-qa__message">Selecione um projeto antes de autorizar uma janela.</p>}
    <div className="visual-qa__controls">
      <button type="button" className="secondary-button" onClick={() => void refreshWindows()} disabled={busy || !nativeAvailable}><RefreshCw size={15} /> Atualizar janelas</button>
      <label htmlFor="visual-qa-window">Janela disponível</label>
      <select id="visual-qa-window" value={selectedId} onChange={(event) => void chooseWindow(event.target.value)} disabled={busy || !nativeAvailable || !directory}>
        <option value="">Selecione uma janela…</option>{windows.map((item) => <option key={`${item.id}:${item.processId}`} value={item.id}>{item.title}</option>)}
      </select>
      {!authorized ? <button type="button" onClick={() => void authorize()} disabled={busy || !selectedId || !directory || !nativeAvailable}>Autorizar janela</button> : <>
        <span className="visual-qa__authorized">Autorizada: <strong>{authorized.title}</strong></span>
        <button type="button" onClick={() => void captureNow()} disabled={busy}><Camera size={15} /> Capturar agora</button>
        <button type="button" className="secondary-button" onClick={() => void stop()} disabled={busy}><ShieldOff size={15} /> Interromper sessão</button>
      </>}
    </div>
    {error && <p className="visual-qa__message" role="alert">{error}</p>}
    {capture && <figure className="visual-qa__preview"><img src={capture.dataUrl} alt={`Captura real da janela ${capture.title}`} /><figcaption>{capture.title} · {capture.width} × {capture.height} · {new Date(capture.capturedAt).toLocaleTimeString()}</figcaption></figure>}
    {!capture && state === 'idle' && <p className="visual-qa__empty">Nenhuma captura. Autorize uma janela e solicite uma captura pontual. Não há monitoramento contínuo nesta fase.</p>}
  </section>;
}
