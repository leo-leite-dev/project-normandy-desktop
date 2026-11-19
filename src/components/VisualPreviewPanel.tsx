import { BrainCircuit, Check, FileDiff, LoaderCircle, Maximize2, MessageSquareText, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ProjectVisualAnalysis, VisualPreviewRecord } from '../types';
import { requestVisualPreviewAnalysis } from '../services/project-visual-analysis';
import { requestVisualPreviewScreenshotRetry } from '../services/visual-preview';

interface Props {
  preview: VisualPreviewRecord;
  history: readonly VisualPreviewRecord[];
  busy: boolean;
  canApply: boolean;
  onApply: () => Promise<void>;
  onAdjust: () => void;
  onClose: () => void;
}

function changeLabel(preview: VisualPreviewRecord): string {
  if (preview.changesStatus === 'unavailable' || (!preview.changesStatus && preview.changes.length === 0 && Boolean(preview.changesError))) return 'Contagem indisponível';
  if (preview.changesStatus === 'noChanges') return '0 arquivos alterados';
  const count = preview.changes.length;
  return `${count} ${count === 1 ? 'arquivo alterado' : 'arquivos alterados'}`;
}

export function VisualPreviewPanel({ preview, history, busy, canApply, onApply, onAdjust, onClose }: Props) {
  const referenceAttachments = preview.referenceAttachments ?? [];
  const previewRef = useRef<HTMLElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [analysis, setAnalysis] = useState<ProjectVisualAnalysis | null>(null);
  const [analysisBusy, setAnalysisBusy] = useState(false);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [retryRoute, setRetryRoute] = useState(preview.screenshotRoute ?? '');
  const [retryBusy, setRetryBusy] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const analysisRequest = useRef(0);
  useEffect(() => {
    analysisRequest.current += 1;
    setAnalysis(null);
    setAnalysisError(null);
    setAnalysisBusy(false);
    setRetryRoute(preview.screenshotRoute ?? '');
    setRetryError(null);
  }, [preview.previewId]);

  async function analyzeScreenshot() {
    if (analysisBusy) return;
    if (busy) { setAnalysisError('Aguarde a operação atual da prévia terminar.'); return; }
    if (preview.screenshotKind !== 'real') { setAnalysisError('A análise exige uma screenshot real validada.'); return; }
    const requestId = ++analysisRequest.current;
    setAnalysisBusy(true);
    setAnalysisError(null);
    try {
      const result = await requestVisualPreviewAnalysis(preview);
      if (analysisRequest.current === requestId) setAnalysis(result);
    } catch (reason) {
      if (analysisRequest.current === requestId) setAnalysisError(reason instanceof Error ? reason.message : 'Não foi possível analisar a screenshot localmente.');
    } finally {
      if (analysisRequest.current === requestId) setAnalysisBusy(false);
    }
  }

  async function toggleFullscreen() {
    if (preview.screenshotKind !== 'real' || !preview.screenshotDataUrl) return;
    if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => undefined);
      setFullscreen(false);
      return;
    }
    if (previewRef.current?.requestFullscreen) {
      await previewRef.current.requestFullscreen().catch(() => undefined);
    }
    setFullscreen(true);
  }

  async function retryScreenshot(interactiveAuth: boolean) {
    if (retryBusy) return;
    if (!retryRoute.trim()) { setRetryError('Informe uma rota antes de tentar a captura.'); return; }
    setRetryBusy(true);
    setRetryError(null);
    try {
      const updated = await requestVisualPreviewScreenshotRetry(preview.previewId, retryRoute.trim(), interactiveAuth);
      setRetryRoute(updated.screenshotRoute ?? retryRoute.trim());
      setRetryError(null);
    } catch (reason) {
      setRetryError(reason instanceof Error ? reason.message : 'Não foi possível repetir a screenshot.');
    } finally { setRetryBusy(false); }
  }

  const canRetryScreenshot = preview.screenshotRetryAvailable
    ?? Boolean(preview.screenshotError && preview.changes.length > 0);
  const screenshotZoomAvailable = preview.screenshotKind === 'real' && Boolean(preview.screenshotDataUrl);
  const controlBusy = busy || retryBusy;
  const retryDisabledReason = retryBusy
    ? 'Uma nova captura está em andamento.'
    : !retryRoute.trim() ? 'Informe uma rota local antes de capturar.' : undefined;
  const applyDisabledReason = controlBusy
    ? retryBusy ? 'Aguarde a captura terminar antes de aplicar mudanças.' : 'Aguarde a operação da prévia terminar.'
    : !canApply ? 'Aplicar exige screenshot real válida e alterações verificáveis.' : undefined;
  const controlHintId = 'visual-preview-controls-status';

  return <section ref={previewRef} className={`panel visual-preview${fullscreen ? ' visual-preview--fullscreen' : ''}`} aria-labelledby="visual-preview-title">
    <header className="visual-preview__header">
      <div><span className="eyebrow">APROVAÇÃO NECESSÁRIA</span><h2 id="visual-preview-title"><FileDiff size={16} /> Prévia visual</h2></div>
      <button type="button" className="icon-button" onClick={onClose} disabled={busy || retryBusy} aria-label="Fechar prévia visual" aria-describedby={busy || retryBusy ? controlHintId : undefined} title={busy || retryBusy ? 'Aguarde a operação indicada antes de fechar.' : 'Fechar prévia visual'}><X size={16} /></button>
    </header>
    <div className="visual-preview__body">
      <div className="visual-preview__meta"><span className={canApply ? 'visual-preview__status' : 'visual-preview__status visual-preview__status--blocked'}><i /> {canApply ? 'Aguardando aprovação' : 'Aprovação bloqueada'}</span><span>{changeLabel(preview)}</span></div>
      {referenceAttachments.some((item) => item.mime.startsWith('image/')) && preview.screenshotKind === 'real' && preview.screenshotDataUrl
        ? <div className="visual-preview__comparison" aria-label="Comparação visual entre referência e resultado">
            {referenceAttachments.filter((item) => item.mime.startsWith('image/')).map((item) => <figure key={item.id}><img src={item.dataUrl} alt={`Referência original${item.referenceLabel ? ` · ${item.referenceLabel}` : ''}: ${item.filename}`} /><figcaption>Referência original{item.referenceLabel ? ` · ${item.referenceLabel}` : ''} · {item.filename}</figcaption></figure>)}
             <figure><img src={preview.screenshotDataUrl} alt="Screenshot real da página modificada no staging" /><figcaption>Resultado real no localhost · {preview.screenshotRoute ?? 'rota não registrada'} · versão {history.findIndex((item) => item.previewId === preview.previewId) + 1}</figcaption></figure>
          </div>
        : preview.screenshotKind === 'real' && preview.screenshotDataUrl
         ? <figure className="visual-preview__figure"><button type="button" className="visual-preview__image-button" onClick={() => void toggleFullscreen()} aria-label="Ampliar captura real da prévia"><img src={preview.screenshotDataUrl} alt="Screenshot real da página modificada no staging" /></button><figcaption>Screenshot real da página no staging · {preview.screenshotRoute ?? 'rota não registrada'} · versão {history.findIndex((item) => item.previewId === preview.previewId) + 1}</figcaption></figure>
         : preview.captureInProgress
          ? <div className="visual-preview__capture-error" role="status"><LoaderCircle size={15} className="spin" /><strong>Capturando a versão isolada</strong><span>A resposta do agente já foi preservada; a Normandy está capturando o staging.</span></div>
          : <div className="visual-preview__capture-error" role="alert"><strong>Falha ao renderizar prévia</strong><span>{preview.screenshotError ?? 'Nenhuma captura PNG real foi validada para esta versão.'}</span></div>}
      {canRetryScreenshot && <section className="visual-preview__retry" aria-label="Tentar screenshot novamente">
        <label>Rota localhost da página<input aria-label="Rota da screenshot" value={retryRoute} maxLength={2048} placeholder="/dashboard/login" disabled={retryBusy} onChange={(event) => { setRetryRoute(event.currentTarget.value); setRetryError(null); }} /></label>
        <small>A captura usa somente o staging desta prévia e não reenvia o prompt nem executa novamente a implementação.</small>
        <div className="visual-preview__retry-actions">
          <button type="button" className="secondary-button" disabled={retryBusy || !retryRoute.trim()} aria-describedby={retryDisabledReason ? controlHintId : undefined} title={retryDisabledReason ?? (busy ? 'A Normandy revalidará se existe uma execução ativa antes de repetir somente a captura.' : undefined)} onClick={() => void retryScreenshot(false)}>{retryBusy ? <><LoaderCircle size={13} className="spin" /> Capturando…</> : 'Tentar screenshot novamente'}</button>
          {preview.screenshotAuthRequired && <button type="button" className="secondary-button" disabled={retryBusy || !retryRoute.trim()} aria-describedby={retryDisabledReason ? controlHintId : undefined} title={retryDisabledReason ?? 'Abre um navegador temporário para autenticação direta no projeto. A Normandy não lê nem persiste as credenciais.'} onClick={() => void retryScreenshot(true)}>Autenticar e capturar</button>}
        </div>
        {retryError && <p className="inline-error" role="alert">{retryError}</p>}
      </section>}
      <div className="visual-preview__summary">
        <strong>Pedido isolado do projeto aberto</strong>
        <span>Versão {history.findIndex((item) => item.previewId === preview.previewId) + 1} · {new Date(preview.generatedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })} · Nenhum arquivo real foi alterado</span>
      </div>
      {preview.changes.length > 0 ? <details className="visual-preview__changes" open>
        <summary><span>Comparar antes/depois</span><b>{preview.changes.length}</b></summary>
        <ul>{preview.changes.slice(0, 8).map((change) => <li key={`${change.kind}-${change.path}`}><span className={`visual-preview__change-dot visual-preview__change-dot--${change.kind}`} /> <code>{change.path}</code><small>{change.kind === 'added' ? 'novo' : change.kind === 'removed' ? 'removido' : change.kind === 'renamed' ? `renomeado de ${change.previousPath ?? 'origem'}` : 'modificado'}</small></li>)}</ul>
        {preview.changes.length > 8 && <small className="visual-preview__more">+{preview.changes.length - 8} arquivos não exibidos</small>}
       </details> : <div className="visual-preview__capture-error" role="alert"><strong>Nenhuma alteração verificável</strong><span>{preview.changesError ?? 'O agente não produziu alterações elegíveis no staging. Ajuste o pedido ou envie outra versão; nada pode ser aplicado.'}</span></div>}
      {preview.changes.length > 0 && preview.changesError && <div className="visual-preview__capture-error" role="alert"><strong>Aplicação das imagens não comprovada</strong><span>{preview.changesError}</span></div>}
      {preview.responseText && <details className="visual-preview__agent"><summary>Resposta pública do agente</summary><p>{preview.responseText}</p></details>}
      {analysis && <section className="visual-analysis" aria-label="Análise local da screenshot"><header><div><strong>Análise local · {analysis.modelId}</strong><small>{analysis.analysisId} · {analysis.vulkanDevice} · {(analysis.elapsedMs / 1000).toFixed(1)} s</small><small className="visual-analysis__vision">Visão confirmada: {analysis.visionEvidence ?? 'sem evidência de codificação registrada (análise anterior à verificação)'}</small></div></header><pre>{analysis.response}</pre><small>A screenshot original será anexada ao próximo pedido desta sessão junto com esta análise.</small>{analysis.warnings.map((warning) => <small className="visual-analysis__warning" key={warning}>Aviso do runtime: {warning}</small>)}</section>}
      {analysisError && <div id="visual-preview-analysis-error" className="inline-error" role="alert">{analysisError}</div>}
       {(controlBusy || !canApply || !screenshotZoomAvailable || (canRetryScreenshot && !retryRoute.trim())) && <p id={controlHintId} className="visual-preview__controls-status" role="status" aria-live="polite">{busy && !retryBusy ? 'Há uma operação ativa. Pedir ajustes preserva o rascunho e Tentar screenshot revalida o estado antes de capturar. Aplicar e fechar aguardam a operação.' : retryBusy ? 'Uma captura já está em andamento.' : !canApply ? 'Aplicar mudanças está bloqueado até existir screenshot real válida e alterações verificáveis.' : !screenshotZoomAvailable ? 'Ampliação e análise ficam disponíveis após validar uma screenshot real.' : retryDisabledReason}</p>}
    </div>
    <footer className="visual-preview__actions">
      <button type="button" className="icon-button" onClick={() => void toggleFullscreen()} disabled={!screenshotZoomAvailable} aria-label={fullscreen ? 'Fechar tela cheia' : 'Ampliar screenshot real'} aria-describedby={!screenshotZoomAvailable ? controlHintId : undefined} title={fullscreen ? 'Fechar tela cheia' : screenshotZoomAvailable ? 'Ampliar screenshot real' : 'Ampliação indisponível sem screenshot real validada'}><Maximize2 size={15} /></button>
      <button type="button" className="secondary-button" onClick={() => void analyzeScreenshot()} disabled={analysisBusy || controlBusy || !screenshotZoomAvailable} aria-describedby={analysisError ? 'visual-preview-analysis-error' : controlBusy ? controlHintId : undefined} title={controlBusy ? retryDisabledReason : !screenshotZoomAvailable ? 'Exige uma screenshot real validada.' : undefined}>{analysisBusy ? <LoaderCircle size={14} className="spin" /> : <BrainCircuit size={14} />}{analysisBusy ? 'Analisando…' : analysis ? 'Analisar novamente' : 'Analisar screenshot local'}</button>
      <button type="button" className="secondary-button" onClick={onAdjust} title={busy ? 'O rascunho será preservado e poderá ser enviado quando a operação terminar.' : undefined}><MessageSquareText size={14} /> Pedir ajustes</button>
      <button type="button" className="primary-button" onClick={() => { if (canApply && !controlBusy) void onApply(); }} disabled={controlBusy || !canApply} aria-describedby={controlBusy || !canApply ? controlHintId : undefined} title={applyDisabledReason}><Check size={14} /> {canApply && busy && !retryBusy ? 'Aplicando…' : 'Aplicar mudanças'}</button>
    </footer>
  </section>;
}
