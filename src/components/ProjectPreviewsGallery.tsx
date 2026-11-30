import { BrainCircuit, Camera, FolderOpen, Image, LoaderCircle, Maximize2, RefreshCw, Search, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { ProjectPreviewImage, ProjectPreviewImagesListing } from '../types';
import { normalizedDirectory, projectEnvironment } from '../services/project-environment';
import { requestProjectScreenshotAnalysis } from '../services/project-screenshot-analysis';

function displaySize(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 ** 2) return `${(size / 1024).toFixed(1)} KiB`;
  return `${(size / 1024 ** 2).toFixed(1)} MiB`;
}

function displayDate(timestamp: number): string {
  if (!timestamp) return 'Data de modificação indisponível';
  return new Date(timestamp).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

function ProjectPreviewCard({ worktreeDirectory, image, scrollRoot, onOpen }: {
  worktreeDirectory: string;
  image: ProjectPreviewImage;
  scrollRoot: HTMLDivElement | null;
  onOpen: (image: ProjectPreviewImage, dataUrl: string) => void;
}) {
  const cardRef = useRef<HTMLElement>(null);
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const element = cardRef.current;
    if (!element) return;
    let current = true;
    let started = false;
    const read = async () => {
      if (started) return;
      started = true;
      setLoading(true);
      setError(null);
      try {
        const source = await projectEnvironment.readPreviewsUiImage(worktreeDirectory, image);
        if (current) setDataUrl(source);
      } catch (reason) {
        if (current) setError(reason instanceof Error ? reason.message : 'Não foi possível ler esta screenshot. Atualize a galeria para tentar novamente.');
      } finally {
        if (current) setLoading(false);
      }
    };
    if (typeof IntersectionObserver === 'undefined') {
      void read();
      return () => { current = false; };
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect();
        void read();
      }
    }, { root: scrollRoot, rootMargin: '100px' });
    observer.observe(element);
    return () => { current = false; observer.disconnect(); };
  }, [image.filename, image.mime, image.modifiedAt, image.relativePath, image.size, scrollRoot, worktreeDirectory]);

  return <article ref={cardRef} className="project-previews-gallery__card">
    <button type="button" className="project-previews-gallery__thumbnail" aria-label={`Ampliar ${image.filename}`} disabled={!dataUrl} onClick={() => { if (dataUrl) onOpen(image, dataUrl); }}>
      {dataUrl ? <img src={dataUrl} alt={`Prévia de ${image.filename}`} loading="lazy" />
        : loading ? <LoaderCircle size={17} className="spin" aria-label={`Carregando ${image.filename}`} />
          : error ? <span className="project-previews-gallery__image-error" title={error}><Image size={18} /><small>Falha ao ler</small></span>
            : <Image size={18} />}
      {dataUrl && <Maximize2 size={13} aria-hidden="true" />}
    </button>
    <div className="project-previews-gallery__info">
      <strong title={image.filename}>{image.filename}</strong>
      <small>{displaySize(image.size)} · {displayDate(image.modifiedAt)}</small>
      <code title={image.relativePath}>{image.relativePath}</code>
      {error && <small className="project-previews-gallery__error" role="alert">{error}</small>}
    </div>
  </article>;
}

export function ProjectPreviewsGallery({ directory, nativeAvailable, personal, backgroundEnabled = true }: {
  directory: string;
  nativeAvailable: boolean;
  personal: boolean;
  backgroundEnabled?: boolean;
}) {
  const [listing, setListing] = useState<ProjectPreviewImagesListing | null>(null);
  const [activeWorktree, setActiveWorktree] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<{ image: ProjectPreviewImage; dataUrl: string } | null>(null);
  const [folderError, setFolderError] = useState<string | null>(null);
  const [captureFormOpen, setCaptureFormOpen] = useState(false);
  const [captureUrl, setCaptureUrl] = useState('');
  const [captureRoute, setCaptureRoute] = useState('/');
  const [captureViewportOnly, setCaptureViewportOnly] = useState(true);
  const [captureInteractive, setCaptureInteractive] = useState(false);
  const [captureBusy, setCaptureBusy] = useState(false);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [captureSuccess, setCaptureSuccess] = useState<string | null>(null);
  const [analysisBusy, setAnalysisBusy] = useState(false);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [analysisSuccess, setAnalysisSuccess] = useState<string | null>(null);
  const scrollRootRef = useRef<HTMLDivElement>(null);
  const requestId = useRef(0);
  const refreshInProgress = useRef(false);

  const refresh = useCallback(async (showLoading: boolean) => {
    if (!nativeAvailable || personal || !directory || refreshInProgress.current) return;
    refreshInProgress.current = true;
    const request = ++requestId.current;
    if (showLoading) setLoading(true);
    else setRefreshing(true);
    setError(null);
    try {
      const snapshot = await projectEnvironment.worktrees(directory);
      const current = snapshot.worktrees.find((worktree) => worktree.current);
      if (!current) throw new Error('A worktree ativa do projeto não foi identificada.');
      const next = await projectEnvironment.previewsUiImages(current.path);
      if (request !== requestId.current) return;
      setActiveWorktree(current.path);
      setListing(next);
      setSelected((value) => {
        if (!value) return null;
        const updated = next.images.find((image) => image.relativePath === value.image.relativePath
          && image.size === value.image.size && image.modifiedAt === value.image.modifiedAt);
        return updated ? { ...value, image: updated } : null;
      });
    } catch (reason) {
      if (request === requestId.current) setError(reason instanceof Error ? reason.message : 'Não foi possível atualizar previews-ui.');
    } finally {
      if (request === requestId.current) {
        setLoading(false);
        setRefreshing(false);
        refreshInProgress.current = false;
      }
    }
  }, [directory, nativeAvailable, personal]);

  useEffect(() => {
    setListing(null);
    setActiveWorktree(null);
    setSelected(null);
    setQuery('');
    setError(null);
    if (!backgroundEnabled || !nativeAvailable || personal || !directory) return;
    void refresh(true);
    const timer = window.setInterval(() => { void refresh(false); }, 10_000);
    return () => {
      requestId.current += 1;
      refreshInProgress.current = false;
      window.clearInterval(timer);
    };
  }, [backgroundEnabled, directory, nativeAvailable, personal, refresh]);

  useEffect(() => {
    if (!backgroundEnabled || personal || !directory) return;
    const listener = (event: Event) => {
      const updatedDirectory = (event as CustomEvent<unknown>).detail;
      if (typeof updatedDirectory !== 'string') return;
      if (normalizedDirectory(updatedDirectory) === normalizedDirectory(directory)
        || (activeWorktree && normalizedDirectory(updatedDirectory) === normalizedDirectory(activeWorktree))) {
        void refresh(true);
      }
    };
    window.addEventListener('normandy:project-screenshots-updated', listener);
    return () => window.removeEventListener('normandy:project-screenshots-updated', listener);
  }, [activeWorktree, backgroundEnabled, directory, personal, refresh]);

  useEffect(() => {
    if (!selected) return;
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setSelected(null); };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [selected]);

  const visibleImages = useMemo(() => {
    const filter = query.trim().toLocaleLowerCase();
    return (listing?.images ?? []).filter((image) => !filter || image.filename.toLocaleLowerCase().includes(filter));
  }, [listing, query]);

  async function openFolder() {
    if (!activeWorktree || !listing?.exists) return;
    setFolderError(null);
    try { await projectEnvironment.openPreviewsUiFolder(activeWorktree); }
    catch (reason) { setFolderError(reason instanceof Error ? reason.message : 'Não foi possível abrir previews-ui no Windows.'); }
  }

  async function captureManual(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeWorktree || captureBusy || !captureUrl.trim()) return;
    setCaptureBusy(true);
    setCaptureError(null);
    setCaptureSuccess(null);
    try {
      const filename = await projectEnvironment.captureManualScreenshot(
        activeWorktree,
        captureUrl.trim(),
        captureRoute.trim() || '/',
        captureViewportOnly,
        captureInteractive,
      );
      setCaptureSuccess(`Screenshot real salva na biblioteca compartilhada: ${filename}`);
      window.dispatchEvent(new CustomEvent('normandy:project-screenshots-updated', { detail: activeWorktree }));
    } catch (reason) {
      setCaptureError(reason instanceof Error ? reason.message : 'Não foi possível capturar esta página local.');
    } finally {
      setCaptureBusy(false);
    }
  }

  async function analyzeSelectedScreenshot() {
    if (!selected || analysisBusy) return;
    setAnalysisBusy(true);
    setAnalysisError(null);
    setAnalysisSuccess(null);
    try {
      await requestProjectScreenshotAnalysis(selected.image, selected.dataUrl);
      setAnalysisSuccess('Relatório da análise foi disponibilizado no chat para revisão.');
    } catch (reason) {
      setAnalysisError(reason instanceof Error ? reason.message : 'Não foi possível analisar esta screenshot.');
    } finally {
      setAnalysisBusy(false);
    }
  }

  return <section className="project-previews-gallery" aria-label="Previews e screenshots do projeto">
    <header className="project-previews-gallery__header">
      <div><Image size={15} /><strong>Previews / Screenshots</strong><small>{listing?.exists ? `${listing.images.length} imagem(ns)` : 'Biblioteca compartilhada'}</small></div>
      <div className="project-previews-gallery__actions">
        <button type="button" className="icon-button" aria-label="Capturar screenshot local" title="Capturar página ou jogo localhost" disabled={!nativeAvailable || personal || !activeWorktree || loading || refreshing || captureBusy} onClick={() => { setCaptureFormOpen((value) => !value); setCaptureError(null); setCaptureSuccess(null); }}>
          <Camera size={14} />
        </button>
        <button type="button" className="icon-button" aria-label="Atualizar Previews / Screenshots" title="Atualizar galeria" disabled={!nativeAvailable || personal || !directory || loading || refreshing} onClick={() => void refresh(true)}>
          <RefreshCw size={13} className={loading || refreshing ? 'spin' : undefined} />
        </button>
        <button type="button" className="icon-button" aria-label="Abrir biblioteca de screenshots no Windows" title="Abrir biblioteca no Windows" disabled={!nativeAvailable || personal || !activeWorktree || !listing?.exists} onClick={() => void openFolder()}>
          <FolderOpen size={14} />
        </button>
      </div>
    </header>
    {captureFormOpen && <form className="project-previews-gallery__capture" onSubmit={(event) => void captureManual(event)}>
      <strong>Captura real de página ou jogo local</strong>
      <label>URL localhost<input aria-label="URL localhost para captura" value={captureUrl} onChange={(event) => setCaptureUrl(event.currentTarget.value)} placeholder="http://127.0.0.1:porta" maxLength={2_048} required disabled={captureBusy} /></label>
      <label>Rota<input aria-label="Rota local para captura" value={captureRoute} onChange={(event) => setCaptureRoute(event.currentTarget.value)} placeholder="/" maxLength={2_048} disabled={captureBusy} /></label>
      <label className="project-previews-gallery__capture-option"><input type="checkbox" checked={captureViewportOnly} onChange={(event) => setCaptureViewportOnly(event.currentTarget.checked)} disabled={captureBusy} /> Somente área visível (recomendado para jogos/canvas)</label>
      <label className="project-previews-gallery__capture-option"><input type="checkbox" checked={captureInteractive} onChange={(event) => setCaptureInteractive(event.currentTarget.checked)} disabled={captureBusy} /> Abrir navegador visível para autenticar/confirmar manualmente</label>
      <small>Usa Playwright com Chromium ou Edge. A captura fica na biblioteca local compartilhada entre projetos e worktrees; credenciais não são lidas nem salvas.</small>
      {captureError && <p className="project-previews-gallery__error" role="alert">{captureError}</p>}
      {captureSuccess && <p className="project-previews-gallery__success" role="status">{captureSuccess}</p>}
      <div><button type="submit" className="secondary-button" disabled={captureBusy || !activeWorktree || !captureUrl.trim()}>{captureBusy ? <><LoaderCircle size={13} className="spin" /> Capturando…</> : <><Camera size={13} /> Capturar</>}</button><button type="button" className="secondary-button" disabled={captureBusy} onClick={() => setCaptureFormOpen(false)}>Fechar</button></div>
    </form>}
    <div className="project-previews-gallery__search"><Search size={12} /><input aria-label="Pesquisar previews pelo nome" value={query} onChange={(event) => setQuery(event.currentTarget.value)} placeholder="Pesquisar pelo nome do arquivo" disabled={!listing?.exists} /></div>
    <div ref={scrollRootRef} className="project-previews-gallery__body" aria-busy={loading}>
      {!nativeAvailable && <p className="project-previews-gallery__state">A biblioteca de screenshots está disponível no aplicativo desktop.</p>}
      {nativeAvailable && personal && <p className="project-previews-gallery__state">Abra o perfil Projeto para consultar a biblioteca compartilhada e as previews do projeto.</p>}
      {nativeAvailable && !personal && !directory && <p className="project-previews-gallery__state">Selecione um projeto para consultar a biblioteca compartilhada.</p>}
      {nativeAvailable && !personal && directory && loading && !listing && <p className="project-previews-gallery__state" role="status"><LoaderCircle size={13} className="spin" /> Carregando biblioteca de screenshots…</p>}
      {error && <p className="project-previews-gallery__error" role="alert">{error}</p>}
      {nativeAvailable && !personal && directory && !loading && !error && listing && !listing.exists && <p className="project-previews-gallery__state">Ainda não há imagens na biblioteca compartilhada nem em <code>previews-ui</code> desta worktree.</p>}
      {nativeAvailable && !personal && directory && !loading && !error && listing?.exists && listing.images.length === 0 && <p className="project-previews-gallery__state">A biblioteca existe, mas ainda não contém imagens PNG, JPEG ou WebP.</p>}
      {nativeAvailable && !personal && listing?.exists && listing.images.length > 0 && visibleImages.length === 0 && <p className="project-previews-gallery__state">Nenhum nome de arquivo corresponde à pesquisa.</p>}
      {listing?.warnings.map((warning) => <p className="project-previews-gallery__warning" role="status" key={warning}>{warning}</p>)}
      {listing?.exists && visibleImages.length > 0 && <div className="project-previews-gallery__grid">
        {visibleImages.map((image) => <ProjectPreviewCard key={`${image.relativePath}:${image.size}:${image.modifiedAt}`} worktreeDirectory={activeWorktree ?? ''} image={image} scrollRoot={scrollRootRef.current} onOpen={(selectedImage, dataUrl) => setSelected({ image: selectedImage, dataUrl })} />)}
      </div>}
      {folderError && <p className="project-previews-gallery__error" role="alert">{folderError}</p>}
    </div>
    <footer className="project-previews-gallery__footer">
      <span>{listing?.directory ?? 'Somente leitura · screenshots originais preservadas'}</span>
      <small>Atualiza automaticamente a cada 10 segundos; também é possível atualizar manualmente.</small>
    </footer>
    {selected && <div className="project-previews-gallery__backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelected(null); }}>
      <section className="project-previews-gallery__dialog" role="dialog" aria-modal="true" aria-label={`Screenshot ${selected.image.filename}`}>
        <header><div><strong>{selected.image.filename}</strong><small>{displaySize(selected.image.size)} · {displayDate(selected.image.modifiedAt)}</small></div><button type="button" className="icon-button" aria-label="Fechar screenshot ampliada" onClick={() => setSelected(null)}><X size={16} /></button></header>
        <img src={selected.dataUrl} alt={`Screenshot ampliada ${selected.image.filename}`} />
        <footer><code title={selected.image.relativePath}>{selected.image.relativePath}</code><span>{selected.image.mime} · somente leitura</span>{nativeAvailable && !personal && <button type="button" className="secondary-button" disabled={analysisBusy} onClick={() => void analyzeSelectedScreenshot()}>{analysisBusy ? <><LoaderCircle size={13} className="spin" /> Analisando…</> : <><BrainCircuit size={13} /> Analisar com modelo selecionado</>}</button>}</footer>
        {analysisError && <p className="project-previews-gallery__error" role="alert">{analysisError}</p>}
        {analysisSuccess && <p className="project-previews-gallery__success" role="status">{analysisSuccess}</p>}
      </section>
    </div>}
  </section>;
}
