import { ChevronDown, ChevronLeft, File, FileCode2, FileJson, FileText, Folder, FolderOpen, Link2, RefreshCw, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectFileEntry, ProjectFileListing } from '../types';
import { projectEnvironment } from '../services/project-environment';

function displayPathTail(path: string): string {
  return path.split(/[\\/]+/).filter(Boolean).at(-1) ?? path;
}

function readableSize(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 ** 2) return `${(size / 1024).toFixed(1)} KiB`;
  if (size < 1024 ** 3) return `${(size / 1024 ** 2).toFixed(1)} MiB`;
  return `${(size / 1024 ** 3).toFixed(1)} GiB`;
}

function fileIcon(entry: ProjectFileEntry) {
  if (entry.kind === 'directory') return <Folder size={14} />;
  if (entry.kind === 'symlink') return <Link2 size={14} />;
  const extension = entry.name.split('.').at(-1)?.toLowerCase();
  if (['ts', 'tsx', 'js', 'jsx', 'rs', 'py', 'go', 'css', 'scss', 'html'].includes(extension ?? '')) return <FileCode2 size={14} />;
  if (['json', 'jsonc', 'toml', 'yaml', 'yml'].includes(extension ?? '')) return <FileJson size={14} />;
  if (['md', 'mdx', 'txt'].includes(extension ?? '')) return <FileText size={14} />;
  return <File size={14} />;
}

export function ProjectFileExplorer({ directory, nativeAvailable, personal, onOpenProject }: {
  directory: string;
  nativeAvailable: boolean;
  personal: boolean;
  onOpenProject: () => void;
}) {
  const [relativeDirectory, setRelativeDirectory] = useState('');
  const [listing, setListing] = useState<ProjectFileListing | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const requestId = useRef(0);

  useEffect(() => {
    setRelativeDirectory('');
    setListing(null);
    setSelectedPath(null);
    setQuery('');
  }, [directory]);

  useEffect(() => {
    if (!nativeAvailable || personal || !directory) {
      setListing(null);
      setError(null);
      return;
    }
    const request = ++requestId.current;
    setLoading(true);
    setError(null);
    void projectEnvironment.files(directory, relativeDirectory).then((next) => {
      if (request !== requestId.current) return;
      setListing(next);
      setSelectedPath((current) => current && next.entries.some((entry) => entry.relativePath === current) ? current : null);
    }).catch((reason: unknown) => {
      if (request !== requestId.current) return;
      setListing(null);
      setError(reason instanceof Error ? reason.message : 'Não foi possível listar esta pasta do projeto.');
    }).finally(() => {
      if (request === requestId.current) setLoading(false);
    });
    return () => { requestId.current += 1; };
  }, [directory, nativeAvailable, personal, refreshNonce, relativeDirectory]);

  const visibleEntries = useMemo(() => listing?.entries.filter((entry) =>
    entry.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())) ?? [], [listing, query]);
  const breadcrumbs = relativeDirectory.split('/').filter(Boolean);

  function navigateTo(path: string) {
    setRelativeDirectory(path);
    setSelectedPath(null);
  }

  return <section className="project-file-explorer" aria-label="Arquivos do Projeto">
    <header className="project-file-explorer__header">
      <div><FolderOpen size={15} /><strong>Project Files</strong></div>
      <button type="button" className="icon-button" aria-label="Atualizar arquivos do projeto" title="Atualizar" disabled={loading || !directory || !nativeAvailable || personal} onClick={() => setRefreshNonce((value) => value + 1)}>
        <RefreshCw size={13} className={loading ? 'spin' : undefined} />
      </button>
    </header>
    <div className="project-file-explorer__root" title={directory || undefined}>
      <Folder size={13} /><strong>{personal ? 'Conversa livre' : directory ? displayPathTail(directory) : 'Nenhum projeto selecionado'}</strong>
    </div>
    {directory && !personal && <div className="project-file-explorer__toolbar">
      <label><Search size={12} /><input aria-label="Pesquisar arquivos do projeto" value={query} onChange={(event) => setQuery(event.currentTarget.value)} placeholder="Pesquisar arquivos" /></label>
      <button type="button" className="icon-button" aria-label="Voltar uma pasta" disabled={!relativeDirectory || loading} onClick={() => navigateTo(breadcrumbs.slice(0, -1).join('/'))}><ChevronLeft size={14} /></button>
    </div>}
    {relativeDirectory && <nav className="project-file-explorer__breadcrumbs" aria-label="Caminho atual dos arquivos">
      <button type="button" onClick={() => navigateTo('')}>{displayPathTail(directory)}</button>
      {breadcrumbs.map((part, index) => <span key={`${index}:${part}`}><ChevronDown size={11} className="project-file-explorer__crumb-chevron" /><button type="button" onClick={() => navigateTo(breadcrumbs.slice(0, index + 1).join('/'))}>{part}</button></span>)}
    </nav>}
    <div className="project-file-explorer__list" role="group" aria-label="Entradas reais da pasta do projeto" aria-busy={loading}>
      {!nativeAvailable && <p className="project-file-explorer__empty">A navegação de arquivos exige a janela Normandy Desktop.</p>}
      {personal && <div className="project-file-explorer__empty"><p>O perfil pessoal não expõe arquivos de projeto.</p><button type="button" className="secondary-button" onClick={onOpenProject}>Abrir Projeto</button></div>}
      {!personal && !directory && <div className="project-file-explorer__empty"><p>Selecione um projeto para navegar pelos arquivos reais.</p><button type="button" className="secondary-button" disabled={!nativeAvailable} onClick={onOpenProject}>Selecionar Projeto</button></div>}
      {!personal && directory && loading && <p className="project-file-explorer__empty"><RefreshCw size={13} className="spin" /> Lendo entradas desta pasta…</p>}
      {!personal && directory && !loading && error && <div className="project-file-explorer__empty"><p role="alert">{error}</p><button type="button" className="secondary-button" onClick={() => setRefreshNonce((value) => value + 1)}>Tentar novamente</button></div>}
      {!personal && directory && !loading && !error && visibleEntries.map((entry) => entry.kind === 'directory'
        ? <button type="button" aria-label={`Abrir pasta ${entry.name}`} className="project-file-explorer__entry project-file-explorer__entry--directory" key={entry.relativePath} onClick={() => navigateTo(entry.relativePath)} title={entry.relativePath}>
            {fileIcon(entry)}<span>{entry.name}</span><ChevronDown size={12} className="project-file-explorer__open-chevron" />
          </button>
        : <button type="button" className={`project-file-explorer__entry${entry.kind === 'symlink' ? ' project-file-explorer__entry--symlink' : ''}${selectedPath === entry.relativePath ? ' project-file-explorer__entry--selected' : ''}`} key={entry.relativePath} aria-pressed={selectedPath === entry.relativePath} disabled={entry.kind === 'symlink'} onClick={() => setSelectedPath(entry.relativePath)} title={entry.kind === 'symlink' ? 'Link simbólico não seguido' : entry.relativePath}>
            {fileIcon(entry)}<span>{entry.name}</span><small>{entry.kind === 'symlink' ? 'link ignorado' : readableSize(entry.size)}</small>
          </button>)}
      {!personal && directory && !loading && !error && visibleEntries.length === 0 && <p className="project-file-explorer__empty">{query ? 'Nenhuma entrada corresponde à pesquisa.' : 'Esta pasta não contém entradas exibíveis.'}</p>}
    </div>
    <footer className="project-file-explorer__footer">
      {selectedPath ? <><span>Selecionado</span><code title={selectedPath}>{selectedPath}</code></> : <span>{listing ? `${visibleEntries.length} entrada(s) · somente leitura` : 'Inventário nativo · somente leitura'}</span>}
    </footer>
  </section>;
}
