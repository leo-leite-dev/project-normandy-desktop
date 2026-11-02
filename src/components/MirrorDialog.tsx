import { useEffect, useMemo, useRef, useState } from 'react';
import { ImagePlus, LoaderCircle, ScanEye, X } from 'lucide-react';
import { open } from '@tauri-apps/plugin-dialog';
import type { MirrorImageGenerator, MirrorImagePreview, MirrorImageResult, MirrorMemory } from '../types';
import { mirrorImageDataUrl } from '../services/personal-mirror';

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
  onReflect: (portraitDataUrl: string, portraitVersionId: string) => Promise<void>;
  onSetAutonomy: (enabled: boolean, generator?: MirrorImageGenerator | null) => Promise<void>;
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

export function MirrorDialog({ memory, currentPortraitDataUrl, loading, loadError, automationNotice, canCancel, canAnalyzeImage, imageGenerators, onReflect, onSetAutonomy, onPreviewPortrait, onSavePortrait, onLoadPortraitVersion, onCancel, onRestorePortrait, onRetry, onClose }: Props) {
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

  return (
    <dialog
      ref={dialogRef}
      className="mirror-dialog"
      aria-labelledby="mirror-title"
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}
    >
      <div className="mirror-dialog__content">
        <header className="mirror-dialog__header">
          <div><span className="eyebrow">CONVERSA LIVRE · MEMÓRIA PESSOAL</span><h2 id="mirror-title">Espelho da Normandy</h2></div>
          <button type="button" className="icon-button" onClick={onClose} disabled={busy} aria-label="Fechar Espelho"><X size={17} /></button>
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

        {!loading && memory && panel === 'mirror' && <section className="mirror-dialog__autonomy" aria-label="Autonomia estética">
          <label><span><strong>Autonomia estética</strong><small>{memory.autonomyEnabled ? 'Ativada' : 'Desativada'}</small></span><input type="checkbox" checked={memory.autonomyEnabled} disabled={busy || autonomyBusy || (!memory.autonomyEnabled && (!imageGenerators.length || !generatorKey))} onChange={(event) => void setAutonomy(event.currentTarget.checked)} aria-label="Autonomia estética" /></label>
          {imageGenerators.length > 0 && <label className="mirror-dialog__generator"><span><strong>Gerador permitido</strong><small>Seleção explícita do perfil pessoal</small></span><select value={generatorKey} disabled={busy || autonomyBusy || memory.autonomyEnabled} onChange={(event) => setGeneratorKey(event.target.value)} aria-label="Gerador permitido"><option value="">Escolha um gerador</option>{imageGenerators.map((generator) => <option key={`${generator.providerId}/${generator.modelId}`} value={`${generator.providerId}/${generator.modelId}`}>{generator.providerName} · {generator.modelName}</option>)}</select></label>}
          <p>{imageGenerators.length > 0 ? `Geradores reportados a custo zero pelo catálogo OpenCode: ${imageGenerators.map((item) => `${item.providerName} · ${item.modelName}`).join(', ')}. A Normandy só usa um deles após ativação e decisão real de experimentar. O custo reportado não verifica termos ou cobranças externas ao OpenCode.` : 'Sem gerador NVIDIA autenticado, configurado, visual e marcado com custo zero no catálogo pessoal. Conecte-o manualmente nas Configurações; a Normandy não fará login nem usará modelos com custo listado.'}</p>
          {memory.autonomyLastAttemptAt && <p>{Date.now() - memory.autonomyLastAttemptAt < 24 * 60 * 60 * 1000 ? `Próxima tentativa automática após ${observationDate(memory.autonomyLastAttemptAt + 24 * 60 * 60 * 1000)}.` : `Última tentativa automática: ${observationDate(memory.autonomyLastAttemptAt)}.`}</p>}
          {memory.autonomyLastAttemptAt && <p>{Date.now() - memory.autonomyLastAttemptAt < 24 * 60 * 60 * 1000 ? `Próxima experiência automática após ${observationDate(memory.autonomyLastAttemptAt + 24 * 60 * 60 * 1000)}.` : `Última tentativa estética: ${observationDate(memory.autonomyLastAttemptAt)}.`}</p>}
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
          {observations.length === 0 ? <p className="mirror-dialog__empty">Ainda não há reflexões registradas. As observações aparecerão aqui somente após uma resposta real do modelo.</p> : observations.map((item) => <article className="mirror-dialog__history-item" key={item.id}>
            <div className="mirror-dialog__last-seen"><span>{item.portraitVersionId === memory.currentPortrait.versionId ? 'Retrato atual' : 'Versão anterior'}</span><time>{observationDate(item.observedAt)}</time></div>
            <h3>O que vejo</h3><p>{item.description || 'Sem descrição separada.'}</p>
            <h3>Reflexão</h3><p>{item.reflection}</p>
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
          </>}
        </div>}

        {!loading && memory && panel === 'versions' && <div className="mirror-dialog__versions">
          {memory.portraitHistory.length === 0 ? <p className="mirror-dialog__empty">Ainda não há versões anteriores. O retrato oficial atual permanece preservado.</p> : [...memory.portraitHistory].sort((left, right) => (right.changedAt ?? 0) - (left.changedAt ?? 0)).map((version) => <article className="mirror-dialog__version" key={`${version.versionId}-${version.origin}`}>
            <div><strong>{version.origin === 'autonomous' ? 'Gerado e escolhido pela Normandy' : version.origin === 'generated-not-selected' ? 'Gerado, não escolhido' : version.origin === 'restored' ? 'Versão restaurada' : version.origin === 'user-selected' ? 'Selecionado pelo usuário' : 'Versão anterior'}</strong><time>{observationDate(version.changedAt ?? 0)}</time><small>{version.generatorProviderId && version.generatorModelId ? `${version.generatorProviderId}/${version.generatorModelId}` : version.versionId}</small><p>{version.changeReason || 'Sem justificativa registrada.'}</p></div>
            <button type="button" className="secondary-button" disabled={busy || restoringVersion === version.versionId} onClick={() => void restorePortrait(version.versionId)}>{restoringVersion === version.versionId ? 'Restaurando…' : 'Restaurar versão'}</button>
          </article>)}
        </div>}

        {error && <p className="mirror-dialog__error" role="alert">{error}</p>}
        {memory && !canAnalyzeImage && panel === 'mirror' && !pendingPortrait && <p className="mirror-dialog__notice" role="status">O modelo pessoal selecionado precisa confirmar entrada de imagem e saída de texto. Escolha explicitamente um modelo visual nas opções do chat; nenhuma análise será simulada.</p>}
        {pendingPortrait && <div className="mirror-dialog__actions"><button type="button" className="secondary-button" onClick={() => setPendingPortrait(null)} disabled={busy}>Cancelar prévia</button><button type="button" className="primary-button" onClick={() => void confirmPortrait()} disabled={busy}>{busy ? 'Salvando…' : 'Confirmar retrato'}</button></div>}
        {!pendingPortrait && panel === 'mirror' && <div className="mirror-dialog__actions">
          <button type="button" className="secondary-button" onClick={() => void choosePortrait()} disabled={busy || loading || !memory}><ImagePlus size={14} /> Alterar retrato</button>
          <button type="button" className="primary-button" onClick={() => void look()} disabled={busy || loading || !memory || !currentPortraitDataUrl || !canAnalyzeImage}>{busy ? <><LoaderCircle className="spin" size={15} /> Observando…</> : <><ScanEye size={15} /> Olhar no espelho</>}</button>
        </div>}
        {busy && canCancel && <div className="mirror-dialog__actions"><button type="button" className="secondary-button" onClick={() => void onCancel()}>Cancelar observação</button></div>}
      </div>
    </dialog>
  );
}
