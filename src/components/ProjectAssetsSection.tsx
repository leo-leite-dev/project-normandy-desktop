import { AudioLines, Box, ChevronDown, Copy, Database, FileArchive, FilePlus, FileText, FolderClosed, FolderOpen, ImagePlus, LoaderCircle, RefreshCw, Trash2, Video, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import type { ChatAttachment, ProjectAsset, ProjectAssetCategoryId, ProjectAssetDeletionPlan, ProjectAssetDeletionResult, ProjectAssetExportResult, ProjectAssetFile, ProjectWorktreeImage } from '../types';
import { attachmentDisplaySize, MAX_ATTACHMENT_TOTAL_BYTES } from '../services/attachments';
import { PROJECT_ASSET_CATEGORIES, prepareProjectAssetFiles, projectAssetAttachmentLimit, projectAssetCategoryForMime, projectAssetCategoryLabel, projectAssetFileAccept } from '../services/asset-files';
import { projectAssetScopeKey, projectAssets, queueProjectAssetForReuse, queueProjectAssetPathForUse, type ProjectAssetScope } from '../services/project-assets';
import { projectEnvironment, projectLocalhostSelectionFor, publishProjectWorktreeSwitchOperationLock } from '../services/project-environment';

interface Props {
  directory: string;
  personal: boolean;
  nativeAvailable: boolean;
  worktreeDirectory?: string;
  defaultExpanded?: boolean;
}

interface AssetPreview {
  filename: string;
  mime: string;
  size: number;
  sha256: string;
  dataUrl: string;
  relativePath?: string;
  origin: 'library' | 'worktree';
  metadataOnly?: boolean;
}

function assetPreviewLimit(mime: string): number {
  if (mime.startsWith('image/')) return 5 * 1024 * 1024;
  if (mime.startsWith('audio/') || mime.startsWith('video/')) return MAX_ATTACHMENT_TOTAL_BYTES;
  if (mime.startsWith('text/') || ['application/json', 'application/xml', 'application/toml', 'application/sql', 'application/rtf', 'model/gltf+json'].includes(mime)) return 512 * 1024;
  return 0;
}

function textFromDataUrl(dataUrl: string): string {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return '';
  const encoded = dataUrl.slice(comma + 1);
  const previewEncodedLength = Math.min(encoded.length, Math.ceil(64 * 1024 / 3) * 4);
  const decoded = atob(encoded.slice(0, previewEncodedLength - (previewEncodedLength % 4)));
  const bytes = Uint8Array.from(decoded, (character) => character.charCodeAt(0));
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes).slice(0, 64 * 1024);
  return encoded.length > previewEncodedLength ? `${text}\n\n… prévia limitada a 64 KiB …` : text;
}

function assetCategoryIcon(category: ProjectAssetCategoryId) {
  if (category === 'images') return <ImagePlus size={17} />;
  if (category === 'audio') return <AudioLines size={17} />;
  if (category === 'video') return <Video size={17} />;
  if (category === 'models') return <Box size={17} />;
  if (category === 'documents') return <FileText size={17} />;
  if (category === 'data') return <Database size={17} />;
  return <FileArchive size={17} />;
}

function mediaObjectUrl(preview: AssetPreview): string | null {
  if (!preview.mime.startsWith('audio/') && !preview.mime.startsWith('video/')) return null;
  if (typeof URL.createObjectURL !== 'function' || typeof URL.revokeObjectURL !== 'function') return null;
  const base64 = preview.dataUrl.slice(preview.dataUrl.indexOf(',') + 1);
  const decoded = atob(base64);
  const bytes = Uint8Array.from(decoded, (character) => character.charCodeAt(0));
  return URL.createObjectURL(new Blob([bytes], { type: preview.mime }));
}

function ProjectAssetTile({ asset, read, onOpen, onReuse, onExport, worktreePaths, exportBusy, completeDelete, onRemove }: {
  asset: ProjectAsset;
  read: (assetId: string) => Promise<ProjectAssetFile>;
  onOpen: (preview: AssetPreview) => void;
  onReuse: (file: ProjectAssetFile) => void;
  onExport?: () => void;
  worktreePaths: string[];
  exportBusy: boolean;
  completeDelete: boolean;
  onRemove: (asset: ProjectAsset) => void;
}) {
  const thumbnailRef = useRef<HTMLDivElement>(null);
  const [thumbnail, setThumbnail] = useState<string | null>(null);
  const [thumbnailError, setThumbnailError] = useState(false);
  const isImage = asset.mime.startsWith('image/');
  const category = projectAssetCategoryForMime(asset.mime, asset.filename);
  const canAttach = asset.size <= Math.min(MAX_ATTACHMENT_TOTAL_BYTES, projectAssetAttachmentLimit(asset.filename));

  useEffect(() => {
    if (!isImage || !asset.fileAvailable) return;
    let current = true;
    const load = async () => {
      try {
        const file = await read(asset.assetId);
        if (current) setThumbnail(file.dataUrl);
      } catch { if (current) setThumbnailError(true); }
    };
    const element = thumbnailRef.current;
    if (!element || typeof IntersectionObserver === 'undefined') {
      void load();
      return () => { current = false; };
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect();
        void load();
      }
    }, { rootMargin: '60px' });
    observer.observe(element);
    return () => { current = false; observer.disconnect(); };
  }, [asset.assetId, asset.fileAvailable, isImage, read]);

  async function openFile() {
    if (asset.size > assetPreviewLimit(asset.mime)) {
      onOpen({ filename: asset.filename, mime: asset.mime, size: asset.size, sha256: asset.sha256, dataUrl: '', origin: 'library', metadataOnly: true });
      return;
    }
    try {
      const file = await read(asset.assetId);
      onOpen({ filename: file.asset.filename, mime: file.asset.mime, size: file.asset.size, sha256: file.asset.sha256, dataUrl: file.dataUrl, origin: 'library' });
    }
    catch { setThumbnailError(true); }
  }

  async function reuseFile() {
    try { onReuse(await read(asset.assetId)); }
    catch { setThumbnailError(true); }
  }

  return <li className={`project-assets__item${asset.fileAvailable ? '' : ' project-assets__item--unavailable'}`}>
    <div ref={thumbnailRef} className="project-assets__thumbnail">
      {thumbnail && isImage ? <button type="button" onClick={() => void openFile()} aria-label={`Visualizar ${asset.filename}`}><img src={thumbnail} alt={`Miniatura de ${asset.filename}`} loading="lazy" /></button> : assetCategoryIcon(category)}
    </div>
    <div className="project-assets__info">
      <strong title={asset.filename}>{asset.filename}</strong>
      <small>{projectAssetCategoryLabel(category)} · {asset.mime} · {attachmentDisplaySize(asset.size)}</small>
      <small title={`SHA-256 completo: ${asset.sha256}`}>SHA-256 · {asset.sha256.slice(0, 12)}…</small>
      <small className={asset.fileAvailable ? 'project-assets__availability' : 'project-assets__availability project-assets__availability--missing'}>{asset.fileAvailable ? 'Disponível · SHA-256 verificado ao abrir' : 'Arquivo original indisponível'}</small>
      {thumbnailError && <small className="project-assets__error" role="status">Falha ao ler ou verificar o arquivo original.</small>}
      <small>{asset.referenceCount} vínculo(s) histórico(s)</small>
      <small>Origem: biblioteca privada Assets do Projeto</small>
      {worktreePaths.map((path) => <small key={path} title={path}>Também na worktree ativa · <code>{path}</code></small>)}
    </div>
    <div className="project-assets__actions">
      <button type="button" className="icon-button project-assets__info-button" disabled={!asset.fileAvailable || exportBusy} aria-label={`Informações de ${asset.filename}`} title="Ver informações e prévia disponível" onClick={() => void openFile()}><FileText size={13} /></button>
      <button type="button" className="secondary-button" disabled={!asset.fileAvailable || !canAttach || exportBusy} title={canAttach ? 'Anexar o original ao próximo pedido' : 'Este arquivo excede o limite de anexos; copie-o para a worktree e use o caminho verificado'} onClick={() => void reuseFile()}>Usar</button>
      {onExport && <button type="button" className="icon-button" disabled={!asset.fileAvailable || exportBusy} aria-label={`Copiar ${asset.filename} para a worktree`} title="Copiar bytes originais para a worktree ativa sem sobrescrever arquivos" onClick={onExport}><Copy size={13} /></button>}
      <button type="button" className="icon-button" disabled={exportBusy} aria-label={completeDelete ? `Excluir completamente ${asset.filename}` : `Remover ${asset.filename} da biblioteca`} title={completeDelete ? 'Revisar cópias e referências antes da exclusão completa' : 'Remover da biblioteca'} onClick={() => onRemove(asset)}><Trash2 size={14} /></button>
    </div>
  </li>;
}

function WorktreeImageTile({ image, worktreeDirectory, paths, onUse, onOpen, busy }: {
  image: ProjectWorktreeImage;
  worktreeDirectory: string;
  paths: string[];
  onUse: () => void;
  onOpen: () => void;
  busy: boolean;
}) {
  const thumbnailRef = useRef<HTMLDivElement>(null);
  const [thumbnail, setThumbnail] = useState<string | null>(null);
  const [thumbnailError, setThumbnailError] = useState(false);
  const category = projectAssetCategoryForMime(image.mime, image.filename);
  const isImage = category === 'images';
  useEffect(() => {
    if (!isImage) return;
    let current = true;
    const load = async () => {
      try {
        const file = await projectAssets.readWorktreeImage(worktreeDirectory, image.relativePath, image.sha256);
        if (current) setThumbnail(file.dataUrl);
      } catch { if (current) setThumbnailError(true); }
    };
    const element = thumbnailRef.current;
    if (!element || typeof IntersectionObserver === 'undefined') {
      void load();
      return () => { current = false; };
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) { observer.disconnect(); void load(); }
    }, { rootMargin: '40px' });
    observer.observe(element);
    return () => { current = false; observer.disconnect(); };
  }, [image.relativePath, image.sha256, isImage, worktreeDirectory]);
  async function openFile() {
    onOpen();
  }
  return <li className="project-assets__item">
    <div ref={thumbnailRef} className="project-assets__thumbnail">{thumbnail && isImage ? <button type="button" onClick={() => void openFile()} aria-label={`Visualizar ${image.filename}`}><img src={thumbnail} alt={`Miniatura de ${image.filename}`} loading="lazy" /></button> : assetCategoryIcon(category)}</div>
    <div className="project-assets__info"><strong title={image.filename}>{image.filename}</strong><small>{projectAssetCategoryLabel(category)} · {image.mime} · {attachmentDisplaySize(image.size)}</small><small title={`SHA-256 completo: ${image.sha256}`}>SHA-256 · {image.sha256.slice(0, 12)}…</small><small>Origem: arquivo da worktree ativa · conteúdo verificado antes de usar</small>{paths.map((path) => <small key={path}><code>{path}</code></small>)}{thumbnailError && <small className="project-assets__error">Prévia não carregada; a seleção ainda será revalidada por SHA-256.</small>}</div>
    <div className="project-assets__actions"><button type="button" className="secondary-button" disabled={busy} onClick={() => void openFile()} aria-label={`Informações de ${image.filename}`} title="Ler o original e validar o SHA-256 antes da prévia">Informações</button><button type="button" className="secondary-button" disabled={busy} onClick={onUse}>Adicionar ao Assets e usar</button></div>
  </li>;
}

function AssetMedia({ preview }: { preview: AssetPreview }) {
  const [source, setSource] = useState<string | null>(null);
  useEffect(() => {
    const objectUrl = mediaObjectUrl(preview);
    setSource(objectUrl);
    return () => { if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [preview.dataUrl, preview.mime]);
  if (preview.mime.startsWith('audio/')) return source ? <audio className="asset-preview-media" controls preload="none" src={source}>Seu navegador não oferece prévia para este áudio.</audio> : <p className="asset-preview__metadata">Prévia de áudio indisponível neste navegador.</p>;
  if (preview.mime.startsWith('video/')) return source ? <video className="asset-preview-media" controls preload="none" src={source}>Seu navegador não oferece prévia para este vídeo.</video> : <p className="asset-preview__metadata">Prévia de vídeo indisponível neste navegador.</p>;
  return null;
}

export function ProjectAssetsSection({ directory, personal, nativeAvailable, worktreeDirectory = '', defaultExpanded = false }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const currentScopeRef = useRef('');
  const scope: ProjectAssetScope = { directory, personal };
  const scopeKey = projectAssetScopeKey(scope);
  const deletionLockId = `asset-deletion:${scopeKey}`;
  const deletionLockHeld = useRef(false);
  const suppressAssetChangeRefresh = useRef(false);
  const canManage = nativeAvailable && (personal || directory.length > 0);
  const verifiedLocalhostUrl = worktreeDirectory ? projectLocalhostSelectionFor(worktreeDirectory) : null;
  const refreshKey = `${scopeKey}|${worktreeDirectory.toLocaleLowerCase()}`;
  currentScopeRef.current = refreshKey;
  const [assets, setAssets] = useState<ProjectAsset[]>([]);
  const [worktreeAssets, setWorktreeAssets] = useState<ProjectWorktreeImage[]>([]);
  const [worktreeAssetError, setWorktreeAssetError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState('Salvando asset…');
  const [exportedAsset, setExportedAsset] = useState<{ filename: string; result: ProjectAssetExportResult; worktreeDirectory: string } | null>(null);
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<AssetPreview | null>(null);
  const [deletionPlan, setDeletionPlan] = useState<ProjectAssetDeletionPlan | null>(null);
  const [completedDeletion, setCompletedDeletion] = useState<ProjectAssetDeletionResult | null>(null);
  const [localhostOpenError, setLocalhostOpenError] = useState<string | null>(null);
  const read = useCallback((assetId: string) => projectAssets.read(scope, assetId), [directory, personal]);
  const distinctWorktreeAssets = [...worktreeAssets.reduce((grouped, image) => {
    if (!grouped.has(image.sha256)) grouped.set(image.sha256, image);
    return grouped;
  }, new Map<string, ProjectWorktreeImage>()).values()]
    .filter((image) => !assets.some((asset) => asset.sha256 === image.sha256 && asset.fileAvailable));
  const assetsByCategory = new Map(PROJECT_ASSET_CATEGORIES.map((category) => [
    category.id,
    assets.filter((asset) => projectAssetCategoryForMime(asset.mime, asset.filename) === category.id),
  ]));
  const worktreeAssetsByCategory = new Map(PROJECT_ASSET_CATEGORIES.map((category) => [
    category.id,
    distinctWorktreeAssets.filter((asset) => asset.category === category.id),
  ]));
  const [openCategories, setOpenCategories] = useState<Record<ProjectAssetCategoryId, boolean>>({
    images: true, audio: false, video: false, models: false, documents: false, data: false, other: false,
  });

  function setDeletionLock(locked: boolean) {
    if (deletionLockHeld.current === locked) return;
    deletionLockHeld.current = locked;
    publishProjectWorktreeSwitchOperationLock(deletionLockId, locked);
  }

  const refresh = useCallback(async () => {
    if (!canManage) { setAssets([]); setWorktreeAssets([]); return; }
    const requestScope = refreshKey;
    setLoading(true);
    setError(null);
    setWorktreeAssetError(null);
    const [library, worktree] = await Promise.allSettled([
      projectAssets.list(scope),
      !personal && worktreeDirectory ? projectAssets.listWorktreeImages(worktreeDirectory) : Promise.resolve({ assets: [], errors: [] }),
    ]);
    if (currentScopeRef.current === requestScope) {
      if (library.status === 'fulfilled') setAssets(library.value);
      else setError(library.reason instanceof Error ? library.reason.message : String(library.reason));
      if (worktree.status === 'fulfilled') {
        setWorktreeAssets(worktree.value.assets);
        setWorktreeAssetError(worktree.value.errors.length
          ? worktree.value.errors.slice(0, 5).join('\n') + (worktree.value.errors.length > 5 ? `\n… e mais ${worktree.value.errors.length - 5} problema(s).` : '')
          : null);
      }
      else setWorktreeAssetError(worktree.reason instanceof Error ? worktree.reason.message : String(worktree.reason));
      setLoading(false);
    }
  }, [canManage, directory, personal, refreshKey, worktreeDirectory]);

  useEffect(() => {
    setAssets([]);
    setWorktreeAssets([]);
    setWorktreeAssetError(null);
    setPreview(null);
    setDeletionPlan(null);
    setCompletedDeletion(null);
    setExportedAsset(null);
    setDeletionLock(false);
    void refresh();
    return projectAssets.subscribe(scope, () => {
      if (suppressAssetChangeRefresh.current) return;
      setExpanded(true);
      void refresh();
    });
  }, [directory, personal, worktreeDirectory, refresh]);

  useEffect(() => { if (defaultExpanded) setExpanded(true); }, [defaultExpanded, directory, worktreeDirectory]);

  useEffect(() => () => {
    if (deletionLockHeld.current) publishProjectWorktreeSwitchOperationLock(deletionLockId, false);
  }, [deletionLockId]);

  async function addFiles(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.currentTarget.value = '';
    if (!files.length) return;
    setExpanded(true);
    setBusy(true); setBusyLabel('Salvando asset…'); setError(null);
    suppressAssetChangeRefresh.current = true;
    try {
      const prepared = await prepareProjectAssetFiles(files);
      setOpenCategories((current) => {
        const next = { ...current };
        for (const attachment of prepared) next[projectAssetCategoryForMime(attachment.mime, attachment.filename)] = true;
        return next;
      });
      for (const attachment of prepared) await projectAssets.add(scope, attachment);
      await refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); await refresh(); }
    finally { suppressAssetChangeRefresh.current = false; setBusy(false); }
  }

  async function remove(asset: ProjectAsset) {
    if (!personal && asset.mime.startsWith('image/')) {
      if (!worktreeDirectory) {
        setError('A worktree ativa não está disponível; a exclusão completa foi bloqueada e nada foi removido.');
        return;
      }
      setDeletionLock(true);
      setBusy(true); setBusyLabel('Analisando worktree e referências…'); setError(null); setDeletionPlan(null);
      try {
        const plan = await projectAssets.planDeletion(scope, worktreeDirectory, asset.assetId);
        setDeletionPlan(plan);
      } catch (reason) {
        setDeletionLock(false);
        setError(reason instanceof Error ? reason.message : String(reason));
      } finally { setBusy(false); }
      return;
    }
    const accepted = window.confirm(`Remover “${asset.filename}” da biblioteca ativa? O original será preservado se houver vínculos históricos.`);
    if (!accepted) return;
    setBusy(true); setBusyLabel('Removendo da biblioteca…'); setError(null);
    try { await projectAssets.remove(scope, asset.assetId); await refresh(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }

  async function confirmCompleteDeletion() {
    if (!deletionPlan || !deletionPlan.canExecute || personal || !worktreeDirectory) return;
    setBusy(true); setBusyLabel('Revalidando plano e limpando arquivo(s)…'); setError(null);
    setLocalhostOpenError(null);
    suppressAssetChangeRefresh.current = true;
    try {
      const result = await projectAssets.deleteEverywhere(scope, worktreeDirectory, deletionPlan.assetId, deletionPlan.planToken);
      setDeletionPlan(null);
      setCompletedDeletion(result);
      setAssets((current) => current.filter((asset) => asset.assetId !== result.assetId));
       setWorktreeAssets((current) => current.filter((image) => image.sha256 !== result.sha256));
       setPreview(null);
      setBusyLabel('Atualizando Assets e localhost…');
      await refresh();
      if (result.recoveryCleanupPending) setError('A exclusão foi concluída, mas os backups transacionais ainda precisam de limpeza automática. Reabra Assets para recuperá-los.');
      if (verifiedLocalhostUrl?.verifiedForWorktree && verifiedLocalhostUrl.url) {
        try { await projectEnvironment.openLocalhost(verifiedLocalhostUrl.url); }
        catch (reason) { setLocalhostOpenError(reason instanceof Error ? reason.message : String(reason)); }
      }
    } catch (reason) {
      setDeletionPlan(null);
      setError(reason instanceof Error ? reason.message : String(reason));
      await refresh();
    } finally { suppressAssetChangeRefresh.current = false; setDeletionLock(false); setBusy(false); }
  }

  async function exportAsset(asset: ProjectAsset) {
    if (personal || !worktreeDirectory) return;
    const category = projectAssetCategoryForMime(asset.mime, asset.filename);
    const categoryDirectory: Record<ProjectAssetCategoryId, string> = {
      images: 'src/assets', audio: 'src/assets/audio', video: 'src/assets/video', models: 'src/assets/models',
      documents: 'src/assets/documents', data: 'src/assets/data', other: 'src/assets/other',
    };
    const relativePath = window.prompt(
      `Caminho relativo na worktree para o original ${asset.filename}. O arquivo será criado somente se o destino ainda não existir.`,
      `${categoryDirectory[category]}/${asset.filename}`,
    );
    if (!relativePath?.trim()) return;
    if (!window.confirm(`Copiar o original de Assets do Projeto para “${relativePath.trim()}” na worktree ativa? Arquivos existentes não serão sobrescritos.`)) return;
    setBusy(true); setBusyLabel('Copiando original para a worktree…'); setError(null); setExportedAsset(null);
    try {
      const saved = await projectAssets.exportToWorktree(scope, worktreeDirectory, asset.assetId, relativePath.trim());
      setExportedAsset({ filename: asset.filename, result: saved, worktreeDirectory });
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível copiar o original para a worktree.');
    } finally { setBusy(false); }
  }

  async function reuseWorktreeImage(image: ProjectWorktreeImage) {
    if (personal || !worktreeDirectory) return;
    setBusy(true); setBusyLabel('Verificando original da worktree…'); setError(null);
    suppressAssetChangeRefresh.current = true;
    try {
      const file = await projectAssets.importWorktreeImage(scope, worktreeDirectory, image.relativePath, image.sha256);
      setOpenCategories((current) => ({ ...current, [projectAssetCategoryForMime(file.asset.mime, file.asset.filename)]: true }));
      if (!file.dataUrl || file.asset.size > Math.min(MAX_ATTACHMENT_TOTAL_BYTES, projectAssetAttachmentLimit(file.asset.filename))) {
        await refresh();
        setError(`${file.asset.filename} foi importado e seu SHA-256 foi conferido. Ele excede o limite de anexo; copie-o para a worktree para enviar o caminho verificado ao OpenCode.`);
        return;
      }
      const visualImage = file.asset.mime.startsWith('image/');
      queueProjectAssetForReuse(scope, {
        id: file.asset.assetId, filename: file.asset.filename, mime: file.asset.mime, size: file.asset.size,
        dataUrl: file.dataUrl, role: visualImage ? 'reference' : null, usage: visualImage ? 'visual_reference' : 'exact_asset',
        ...(visualImage ? { visualAssetIntent: 'visual_reference' as const } : {}),
        assetId: file.asset.assetId, assetProfileId: file.asset.profileId, assetProjectId: file.asset.projectId,
        assetScope: scopeKey,
      }, visualImage ? 'visual' : undefined);
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível importar o arquivo exato da worktree.');
    } finally { suppressAssetChangeRefresh.current = false; setBusy(false); }
  }

  function useAsset(file: ProjectAssetFile) {
    const attachment: ChatAttachment = {
      id: file.asset.assetId,
      filename: file.asset.filename,
      mime: file.asset.mime,
      size: file.asset.size,
      dataUrl: file.dataUrl,
      role: null,
      usage: 'exact_asset',
      assetId: file.asset.assetId,
      assetProfileId: file.asset.profileId,
      assetProjectId: file.asset.projectId,
      assetScope: scopeKey,
    };
    queueProjectAssetForReuse(scope, attachment);
  }

  function openAssetPreview(file: AssetPreview) {
    setPreview(file);
  }

async function openWorktreeAssetPreview(asset: ProjectWorktreeImage) {
    if (!worktreeDirectory) return;
    if (asset.size > assetPreviewLimit(asset.mime)) {
      setPreview({ filename: asset.filename, mime: asset.mime, size: asset.size, sha256: asset.sha256, dataUrl: '', relativePath: asset.relativePath, origin: 'worktree', metadataOnly: true });
      return;
    }
    try {
      const file = await projectAssets.readWorktreeImage(worktreeDirectory, asset.relativePath, asset.sha256);
      setPreview({ filename: file.image.filename, mime: file.image.mime, size: file.image.size, sha256: file.image.sha256, dataUrl: file.dataUrl, relativePath: file.image.relativePath, origin: 'worktree' });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível abrir os dados verificados do asset.');
    }
  }

  function useExportedPath() {
    if (!exportedAsset) return;
    try {
      queueProjectAssetPathForUse(scope, exportedAsset.worktreeDirectory, exportedAsset.filename, exportedAsset.result);
      setError(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'O caminho do asset não pôde ser preparado para o pedido.');
    }
  }

  return <section className="project-assets" aria-label={personal ? 'Assets pessoais' : 'Assets do Projeto'}>
    <header className="project-assets__heading">
      <button type="button" className="project-assets__folder-toggle" aria-expanded={expanded} aria-controls="project-assets-content" onClick={() => setExpanded((open) => !open)}>
        {expanded ? <FolderOpen size={15} /> : <FolderClosed size={15} />}
        <span><strong>{personal ? 'Assets pessoais' : 'Assets do Projeto'}</strong><small>{assets.length} arquivo(s) na biblioteca · {worktreeAssets.length} na worktree ativa</small></span>
        <ChevronDown size={13} className={expanded ? 'project-assets__chevron project-assets__chevron--open' : 'project-assets__chevron'} />
      </button>
      <div className="project-assets__toolbar">
        <button type="button" className="icon-button" aria-label="Adicionar asset à biblioteca" disabled={busy || !canManage} onClick={() => { setExpanded(true); inputRef.current?.click(); }}><FilePlus size={15} /></button>
        <button type="button" className="icon-button" aria-label="Atualizar Assets do Projeto" disabled={loading || busy || !canManage} onClick={() => void refresh()}><RefreshCw size={14} /></button>
      </div>
    </header>
    {!personal && <small className="project-assets__scope-note">Biblioteca privada da Normandy; os originais só são copiados à worktree quando você escolhe. Limites: imagens 5 MiB, áudio 32 MiB, vídeo 64 MiB, modelos 3D 32 MiB, PDF 16 MiB, documentos/dados 8 MiB, outros 10 MiB; até 64 MiB por importação.</small>}
    <input ref={inputRef} className="attachment-file-input" type="file" accept={projectAssetFileAccept()} multiple aria-label="Selecionar arquivos para Assets do Projeto" onChange={(event) => void addFiles(event)} />
    {expanded && <div id="project-assets-content" className="project-assets__content">
      {!nativeAvailable && <p className="project-assets__empty">A biblioteca local fica disponível no aplicativo desktop.</p>}
      {nativeAvailable && !canManage && <p className="project-assets__empty">Selecione um projeto para abrir sua biblioteca de assets.</p>}
      {canManage && loading && assets.length === 0 && <p className="project-assets__empty" role="status"><LoaderCircle size={13} className="spin" /> Carregando biblioteca…</p>}
      {canManage && !loading && assets.length === 0 && <p className="project-assets__empty">Nenhum asset salvo. Importe arquivos aqui ou use um anexo simples no chat.</p>}
      {PROJECT_ASSET_CATEGORIES.map((category) => {
        const categoryAssets = assetsByCategory.get(category.id) ?? [];
        const categoryWorktreeAssets = worktreeAssetsByCategory.get(category.id) ?? [];
        const count = categoryAssets.length + (personal ? 0 : categoryWorktreeAssets.length);
        return <details className="project-assets__category" key={category.id} open={openCategories[category.id]} onToggle={(event) => {
          const open = event.currentTarget.open;
          setOpenCategories((current) => current[category.id] === open ? current : { ...current, [category.id]: open });
        }}>
          <summary><span>{assetCategoryIcon(category.id)}<strong>{category.label}</strong></span><small>{count}</small><ChevronDown size={12} /></summary>
          {categoryAssets.length > 0 && <ul className="project-assets__list">{categoryAssets.map((asset) => <ProjectAssetTile key={asset.assetId} asset={asset} read={read} onOpen={openAssetPreview} onReuse={useAsset} onExport={!personal && worktreeDirectory ? () => void exportAsset(asset) : undefined} worktreePaths={worktreeAssets.filter((item) => item.sha256 === asset.sha256).map((item) => item.relativePath)} exportBusy={busy} completeDelete={!personal && asset.mime.startsWith('image/')} onRemove={(item) => void remove(item)} />)}</ul>}
          {!personal && worktreeDirectory && categoryWorktreeAssets.length > 0 && <div className="project-assets__worktree" aria-label={`${category.label} da worktree ativa`}>
            <strong>Arquivos já existentes na worktree ativa</strong>
            <ul className="project-assets__list">{categoryWorktreeAssets.map((asset) => {
              const paths = worktreeAssets.filter((item) => item.sha256 === asset.sha256).map((item) => item.relativePath);
              return <WorktreeImageTile key={asset.sha256} image={asset} worktreeDirectory={worktreeDirectory} paths={paths} onOpen={() => void openWorktreeAssetPreview(asset)} onUse={() => void reuseWorktreeImage(asset)} busy={busy} />;
            })}</ul>
          </div>}
          {count === 0 && <p className="project-assets__empty">Nenhum arquivo nesta categoria.</p>}
        </details>;
      })}
      {!personal && worktreeDirectory && <small className="project-assets__inventory-note">Worktree ativa: <code>{worktreeDirectory}</code> · até 20.000 entradas e 256 MiB de leitura por inventário; symlinks, diretórios ocultos e gerados são ignorados.</small>}
      {worktreeAssetError && <p className="project-assets__error" role="alert">Aviso no inventário da worktree ativa: {worktreeAssetError}</p>}
      {exportedAsset && <div className="project-assets__export-result" role="status"><span>Original copiado e verificado · SHA-256 <code>{exportedAsset.result.sha256.slice(0, 16)}…</code> · <code>{exportedAsset.result.relativePath}</code></span><button type="button" className="secondary-button" disabled={busy} onClick={useExportedPath}>Usar caminho no próximo pedido</button></div>}
      {completedDeletion && <div className="asset-deletion-result" role="status"><div><strong>Exclusão completa concluída</strong><small>{completedDeletion.sha256} · {completedDeletion.removedFiles.length} arquivo(s) removido(s) · {completedDeletion.editedFiles.length} arquivo(s) de CSS/código atualizado(s)</small></div><ul>{[...completedDeletion.editedFiles.map((path) => `CSS/código · ${path}`), ...completedDeletion.removedFiles.map((path) => `Removido · ${path}`)].map((path) => <li key={path}><code>{path}</code></li>)}</ul>{verifiedLocalhostUrl?.verifiedForWorktree && verifiedLocalhostUrl.url ? <><small>{localhostOpenError ? `A exclusão foi concluída, mas o localhost não pôde ser aberto: ${localhostOpenError}` : 'Localhost verificado aberto após a exclusão.'}</small><button type="button" className="secondary-button" disabled={busy} onClick={() => { const url = verifiedLocalhostUrl.url; if (url) void projectEnvironment.openLocalhost(url).catch((reason: unknown) => setLocalhostOpenError(reason instanceof Error ? reason.message : String(reason))); }}>Abrir localhost novamente</button></> : <small>Nenhum localhost verificado para esta worktree. Conecte-o em Ambiente do Projeto para conferir a página.</small>}{completedDeletion.recoveryCleanupPending && <small role="alert">A cópia de recuperação da transação ainda está pendente; reabra Assets para concluir a limpeza com segurança.</small>}</div>}
      {error && <p className="project-assets__error" role="alert">{error}</p>}
       {busy && <p className="project-assets__busy" role="status">{busyLabel}</p>}
    </div>}
    {expanded && preview && <div className="asset-preview-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setPreview(null); }}>
      <section className="asset-preview-dialog" role="dialog" aria-modal="true" aria-label={`Informações de ${preview.filename}`}>
        <header><div><strong>{preview.filename}</strong><small>{preview.sha256}</small></div><button type="button" className="icon-button" aria-label="Fechar asset" onClick={() => setPreview(null)}><X size={16} /></button></header>
        {preview.metadataOnly ? <p className="asset-preview__metadata">Prévia de bytes não carregada para limitar o uso de memória. {preview.origin === 'worktree' ? 'O SHA-256 veio do inventário; Importar relê e revalida o original antes de selecionar.' : 'O SHA-256 será revalidado ao usar ou copiar o original.'}</p>
          : preview.mime.startsWith('image/') ? <img src={preview.dataUrl} alt={preview.filename} />
            : preview.mime.startsWith('audio/') || preview.mime.startsWith('video/') ? <AssetMedia preview={preview} />
              : preview.dataUrl && (preview.mime.startsWith('text/') || ['application/json', 'application/xml', 'application/toml', 'application/sql', 'model/gltf+json', 'application/rtf'].includes(preview.mime))
                ? <pre>{textFromDataUrl(preview.dataUrl)}</pre>
                : <p className="asset-preview__metadata">O conteúdo não é exibido como texto ou mídia executável. O original permanece intacto.</p>}
        <footer><span>{projectAssetCategoryLabel(projectAssetCategoryForMime(preview.mime, preview.filename))} · {preview.mime} · {attachmentDisplaySize(preview.size)} · {preview.origin === 'worktree' ? preview.relativePath : 'Biblioteca privada'}</span></footer>
      </section>
    </div>}
    {expanded && deletionPlan && <div className="asset-preview-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) { setDeletionPlan(null); setDeletionLock(false); } }}>
      <section className="asset-deletion-dialog" role="dialog" aria-modal="true" aria-labelledby="asset-deletion-title">
        <header><div><strong id="asset-deletion-title">Revisar exclusão completa</strong><small>{deletionPlan.filename} · SHA-256 {deletionPlan.sha256}</small></div><button type="button" className="icon-button" aria-label="Cancelar exclusão" disabled={busy} onClick={() => { setDeletionPlan(null); setDeletionLock(false); }}><X size={16} /></button></header>
        <p className="asset-deletion-dialog__notice">Nenhum arquivo foi alterado. Confira todos os caminhos antes de confirmar. Cópias em outras worktrees e o histórico de conversas OpenCode não serão modificados.</p>
        <div className="asset-deletion-dialog__files" role="region" aria-label="Arquivos afetados pela exclusão">
          <strong>{deletionPlan.files.length} arquivo(s) afetado(s)</strong>
           {deletionPlan.files.length > 0 ? <ul>{deletionPlan.files.map((file) => <li key={`${file.action}:${file.path}`}><code>{file.path}</code><span>{file.action === 'edit-css' ? 'Editar CSS para remover aplicação' : file.action === 'edit-source' ? 'Remover import e elemento de imagem estáticos' : file.action === 'remove-worktree-copy' ? 'Remover cópia com SHA-256 idêntico' : 'Remover original da biblioteca'}</span></li>)}</ul> : <p>Nenhum arquivo foi identificado.</p>}
        </div>
        {deletionPlan.references.length > 0 && <div className="asset-deletion-dialog__files" role="region" aria-label="Referências encontradas">
          <strong>{deletionPlan.references.length} referência(s) encontrada(s)</strong>
          <ul>{deletionPlan.references.map((reference, index) => <li key={`${reference.path}:${reference.line}:${index}`}><code>{reference.path}:{reference.line}</code><span>{reference.kind} · {reference.text}</span></li>)}</ul>
        </div>}
        {deletionPlan.historicalReferenceCount > 0 && <p className="asset-deletion-dialog__notice">Há {deletionPlan.historicalReferenceCount} vínculo(s) histórico(s) no índice de Assets. O histórico de mensagens OpenCode será preservado e não será editado.</p>}
        {deletionPlan.notes.map((note) => <p className="asset-deletion-dialog__notice" key={note}>{note}</p>)}
        {deletionPlan.blockers.length > 0 && <div className="asset-deletion-dialog__blockers" role="alert"><strong>Exclusão bloqueada: limpeza completa não comprovada</strong><ul>{deletionPlan.blockers.map((blocker) => <li key={blocker}>{blocker}</li>)}</ul></div>}
        <footer><button type="button" className="secondary-button" disabled={busy} onClick={() => { setDeletionPlan(null); setDeletionLock(false); }}>Cancelar</button><button type="button" className="danger-button" disabled={busy || !deletionPlan.canExecute} onClick={() => void confirmCompleteDeletion()}>{busy ? 'Verificando e excluindo…' : 'Confirmar exclusão completa'}</button></footer>
      </section>
    </div>}
  </section>;
}
