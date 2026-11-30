import { lazy, Suspense, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { ChevronDown, Ellipsis, FileText, Folder, FolderOpen, Plus, ScanEye, Search } from 'lucide-react';
import type { OpenCodeSession, OpenCodeSessionDisplayState } from '../types';
import type { InstructionContextStatus } from '../types';
import { InstructionStatusIndicator } from './InstructionStatusIndicator';
import { WorkspaceSectionContext } from './WorkspaceSectionContext';
import { projectEnvironment, projectAssetDirectoryFor, rememberProjectAssetDirectory } from '../services/project-environment';

const LazyProjectAssetsSection = lazy(() => import('./ProjectAssetsSection').then((module) => ({ default: module.ProjectAssetsSection })));
const LazyProjectEnvironmentSection = lazy(() => import('./ProjectEnvironmentSection').then((module) => ({ default: module.ProjectEnvironmentSection })));
const LazyProjectScreenshotsSection = lazy(() => import('./ProjectScreenshotsSection').then((module) => ({ default: module.ProjectScreenshotsSection })));
const LazyProjectPreviewsGallery = lazy(() => import('./ProjectPreviewsGallery').then((module) => ({ default: module.ProjectPreviewsGallery })));
const LazyMirrorWorkspace = lazy(() => import('./MirrorWorkspace').then((module) => ({ default: module.MirrorWorkspace })));
const LazyStudio3DLibraryPanel = lazy(() => import('./Studio3DLibraryPanel').then((module) => ({ default: module.Studio3DLibraryPanel })));

export type ProjectPanelView = 'all' | 'context' | 'project' | 'sessions' | 'assets' | 'models3d' | 'mirror' | 'settings';

interface Props {
  view?: ProjectPanelView;
  project: string;
  sessions: OpenCodeSession[];
  activeSession: string | null;
  nativeAvailable: boolean;
  onPick: () => void;
  onSelectSession: (id: string) => void;
  onRenameSession: (id: string, title: string) => Promise<void>;
  onDeleteSession: (id: string) => Promise<void>;
  isSessionRunning: (id: string) => boolean;
  getSessionDisplayStatus: (id: string) => OpenCodeSessionDisplayState;
  onOpenInstructions: () => void;
  instructionStatus?: InstructionContextStatus | null;
  onRefreshInstructionStatus: () => Promise<void>;
  finishStageBlocked?: boolean;
  personal?: boolean;
  onNewSession?: () => void;
  onOpenMirror?: () => void;
}

function hiddenStorageKey(project: string) { return `normandy:hidden-sessions:${project}`; }

function readHiddenSessions(project: string): Set<string> {
  if (!project) return new Set();
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(hiddenStorageKey(project)) ?? '[]');
    return Array.isArray(stored) ? new Set(stored.filter((id): id is string => typeof id === 'string')) : new Set();
  } catch { return new Set(); }
}

export function ProjectPanel({ view: requestedView, project, sessions, activeSession, nativeAvailable, onPick, onSelectSession, onRenameSession, onDeleteSession, isSessionRunning, getSessionDisplayStatus, onOpenInstructions, instructionStatus = null, onRefreshInstructionStatus, finishStageBlocked = false, personal = false, onNewSession, onOpenMirror }: Props) {
  const workspaceContext = useContext(WorkspaceSectionContext);
  const contextualView: ProjectPanelView | undefined = workspaceContext?.section === 'chat' || workspaceContext?.section === 'visualqa' ? 'context'
    : workspaceContext?.section;
  const view: ProjectPanelView = requestedView ?? contextualView ?? 'all';
  const [hiddenByProject, setHiddenByProject] = useState<Record<string, string[]>>({});
  const [assetDirectory, setAssetDirectory] = useState('');
  const [assetDirectoryFor, setAssetDirectoryFor] = useState('');
  const [showHidden, setShowHidden] = useState(false);
  const [query, setQuery] = useState('');
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [contextCollapsed, setContextCollapsed] = useState(false);
  const [previewsCollapsed, setPreviewsCollapsed] = useState(false);
  const [busySession, setBusySession] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  useEffect(() => { setAssetDirectory(''); setAssetDirectoryFor(''); }, [project]);
  const receiveRepositoryRoot = useCallback((activeDirectory: string, repositoryRoot: string) => {
    if (activeDirectory !== project) return;
    setAssetDirectory(repositoryRoot);
    setAssetDirectoryFor(activeDirectory);
    rememberProjectAssetDirectory(activeDirectory, repositoryRoot);
  }, [project]);
  useEffect(() => {
    if (!['assets', 'project'].includes(view) || personal || !project || assetDirectoryFor === project) return;
    let active = true;
    const cached = projectAssetDirectoryFor(project);
    if (cached) {
      setAssetDirectory(cached);
      setAssetDirectoryFor(project);
      return;
    }
    void projectEnvironment.worktrees(project).then((snapshot) => {
      if (active) receiveRepositoryRoot(project, snapshot.repositoryRoot);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [assetDirectoryFor, personal, project, receiveRepositoryRoot, view]);
  const hidden = useMemo(() => new Set(hiddenByProject[project] ?? [...readHiddenSessions(project)]), [hiddenByProject, project]);
  const matching = sessions.filter((session) => session.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const visibleSessions = matching.filter((session) => hidden.has(session.id) === showHidden);
  const showProject = view === 'all' || view === 'project';
  const showAssets = view === 'all' || view === 'assets';
  const showSessions = view === 'all' || view === 'sessions';
  const showEnvironment = view === 'context' || (view === 'all' && showProject && !personal);

  function toggleHidden(sessionId: string) {
    const next = new Set(hidden);
    if (next.has(sessionId)) next.delete(sessionId); else next.add(sessionId);
    const values = [...next];
    try { localStorage.setItem(hiddenStorageKey(project), JSON.stringify(values)); }
    catch { setActionError('Não foi possível salvar a preferência de ocultação neste dispositivo.'); return; }
    setHiddenByProject((current) => ({ ...current, [project]: values }));
    setOpenMenu(null);
  }

  async function rename(session: OpenCodeSession) {
    const title = window.prompt('Novo título da sessão:', session.title);
    if (title === null) return;
    setBusySession(session.id); setActionError(null); setOpenMenu(null);
    try { await onRenameSession(session.id, title); }
    catch (error) { setActionError(error instanceof Error ? error.message : String(error)); }
    finally { setBusySession(null); }
  }

  async function remove(session: OpenCodeSession) {
    const confirmed = window.confirm(personal ? `Excluir permanentemente a sessão pessoal “${session.title}”?\n\nO histórico pessoal será removido. Essa ação não pode ser desfeita.` : `Excluir permanentemente “${session.title}”?\n\nO histórico será removido do OpenCode usado também pelo VS Code. Essa ação não pode ser desfeita. Arquivos do projeto não serão excluídos.`);
    if (!confirmed) return;
    setBusySession(session.id); setActionError(null); setOpenMenu(null);
    try { await onDeleteSession(session.id); }
    catch (error) { setActionError(error instanceof Error ? error.message : String(error)); }
    finally { setBusySession(null); }
  }

  return (
    <>
    <section className={`panel project-panel project-panel--${view}`}>
      {view === 'context' && <header className="project-panel__drawer-heading"><strong>Servidor / Worktree</strong><button type="button" className="panel-collapse-button" aria-expanded={!contextCollapsed} aria-label={contextCollapsed ? 'Expandir gaveta Servidor / Worktree' : 'Minimizar gaveta Servidor / Worktree'} onClick={() => setContextCollapsed((value) => !value)}><ChevronDown size={14} /></button></header>}
      {(!contextCollapsed || view !== 'context') && <div className={view === 'context' ? 'project-panel__drawer-content' : undefined}>
      {view !== 'context' && view !== 'models3d' && <div className="panel-heading"><div><span className="eyebrow">{personal ? 'ESPAÇO PESSOAL' : view === 'assets' ? 'BIBLIOTECA' : view === 'sessions' ? 'HISTÓRICO' : view === 'mirror' ? 'PERFIL PESSOAL' : view === 'settings' ? 'PREFERÊNCIAS LOCAIS' : 'CONTEXTO'}</span><h2><FolderOpen size={16} /> {personal ? 'Conversa livre' : view === 'assets' ? 'Assets do Projeto' : view === 'sessions' ? 'Sessões' : view === 'mirror' ? 'Espelho Vivo' : view === 'settings' ? 'Configurações' : 'Projeto'}</h2></div>{showProject && <button className="icon-button" onClick={onPick} disabled={!nativeAvailable} title="Selecionar pasta do projeto" aria-label="Selecionar projeto"><Plus size={17} /></button>}{showSessions && <button className="icon-button" onClick={personal ? onNewSession : onPick} disabled={!nativeAvailable} title={personal ? 'Criar nova sessão pessoal' : 'Selecionar pasta do projeto'} aria-label={personal ? 'Criar nova sessão pessoal' : 'Selecionar projeto'}><Plus size={17} /></button>}</div>}
      {view === 'context' && (personal || !project) && <div className="project-panel__context"><span className="eyebrow">{personal ? 'PERFIL PESSOAL' : 'PROJETO ATIVO'}</span><strong title={project}>{personal ? 'Conversa livre' : project || 'Nenhum projeto selecionado'}</strong>{!personal && <button type="button" className="secondary-button" disabled={!nativeAvailable} onClick={onPick}>Abrir ou trocar projeto</button>}</div>}
      {showEnvironment && <Suspense fallback={<p role="status">Carregando ambiente do projeto…</p>}><LazyProjectEnvironmentSection activeDirectory={personal ? '' : project} nativeAvailable={nativeAvailable} compact={view === 'context'} finishStageBlocked={finishStageBlocked || sessions.some((session) => isSessionRunning(session.id))} onRepositoryRootChanged={receiveRepositoryRoot} /></Suspense>}
      {view === 'mirror' && workspaceContext && <Suspense fallback={<p role="status">Carregando Espelho Vivo…</p>}><LazyMirrorWorkspace mirror={workspaceContext.mirror} portraitUrl={workspaceContext.portraitUrl} loading={workspaceContext.mirrorLoading} error={workspaceContext.mirrorError} personalConnection={workspaceContext.personalConnection} onRefresh={workspaceContext.refreshMirror} onOpenControls={workspaceContext.openMirrorControls} /></Suspense>}
      {view === 'settings' && <div className="project-panel__context"><span className="eyebrow">CONFIGURAÇÕES LOCAIS</span><strong>OpenCode e preferências do Normandy</strong><p>Provedores, modelos, contas e planejamento são configurados pelo OpenCode e pelos controles existentes.</p></div>}
      {view === 'models3d' && <Suspense fallback={<p role="status">Carregando biblioteca 3D…</p>}><LazyStudio3DLibraryPanel activeProjectDirectory={personal ? '' : project} nativeAvailable={nativeAvailable} /></Suspense>}
      {showProject && <>
        <button className="project-select" onClick={onPick} disabled={!nativeAvailable}><Folder size={17} /><span>{project || 'Selecionar um projeto'}</span><span className="project-select__action">Abrir / alterar</span></button>
        {project && <div className="project-panel__instructions"><button type="button" className="instructions-open-button" onClick={onOpenInstructions}><FileText size={14} /> {personal ? 'Personalidade da Normandy' : 'Instruções da IA'} <span>{personal ? 'PERSONALITY.md' : 'AGENTS.md'}</span></button><InstructionStatusIndicator status={instructionStatus} personal={personal} nativeAvailable={nativeAvailable} onRetry={onRefreshInstructionStatus} /></div>}
        {!personal && project && view === 'project' && (assetDirectoryFor === project
          ? <Suspense fallback={<p role="status">Carregando Assets…</p>}><LazyProjectAssetsSection key={view} directory={assetDirectory} personal={false} nativeAvailable={nativeAvailable} worktreeDirectory={project} defaultExpanded /></Suspense>
          : <p className="project-assets__empty" role="status">Resolvendo a raiz estável dos Assets para a worktree ativa…</p>)}
        {!personal && project && <Suspense fallback={<p role="status">Carregando capturas…</p>}><LazyProjectScreenshotsSection directory={project} nativeAvailable={nativeAvailable} /></Suspense>}
        {personal && view === 'all' && <button type="button" className="instructions-open-button mirror-open-button" onClick={onOpenMirror}><ScanEye size={14} /> Espelho <span>MEMÓRIA PESSOAL</span></button>}
      </>}
      {showAssets && (personal
        ? <Suspense fallback={<p role="status">Carregando Assets…</p>}><LazyProjectAssetsSection directory={project} personal nativeAvailable={nativeAvailable} /></Suspense>
        : assetDirectoryFor === project
          ? <Suspense fallback={<p role="status">Carregando Assets…</p>}><LazyProjectAssetsSection key={view} directory={assetDirectory} personal={false} nativeAvailable={nativeAvailable} worktreeDirectory={project} defaultExpanded={view === 'assets'} /></Suspense>
          : project ? <p className="project-assets__empty" role="status">Resolvendo a raiz estável dos Assets para a worktree ativa…</p> : <p className="project-assets__empty">Selecione um projeto para consultar Assets.</p>)}
      {showSessions && <>
        <div className="section-label"><span>{personal ? 'Sessões pessoais' : 'Sessões recentes'}</span><Search size={14} /></div>
        {project && <div className="session-tools"><input aria-label="Pesquisar sessões" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Pesquisar sessões…" /><button type="button" className={showHidden ? 'session-hidden-toggle session-hidden-toggle--active' : 'session-hidden-toggle'} onClick={() => setShowHidden((value) => !value)}>{showHidden ? 'Ver recentes' : 'Visualizar sessões ocultas'}</button></div>}
      {visibleSessions.length ? <ul className={showHidden ? 'session-list session-list--hidden' : 'session-list'}>{visibleSessions.map((session) => {
        const state = getSessionDisplayStatus(session.id);
        const mutationLocked = isSessionRunning(session.id) || busySession === session.id;
        const stateLabel: Record<OpenCodeSessionDisplayState, string> = {
          queued: 'Na fila', preparing: 'Preparando envio', checking_session: 'Verificando sessão',
          running: 'Em execução', waiting_model: 'Aguardando modelo', running_tool: 'Executando ferramenta',
           testing: 'Executando teste', awaiting_authorization: 'Aguardando permissão', awaiting_input: 'Aguardando resposta', processing: 'Processando resultados',
          cancelling: 'Solicitando interrupção', reconnecting: 'Reconectando', completed: 'Última tarefa concluída',
          failed: 'Última tarefa falhou', interrupted: 'Última tarefa interrompida', cancelled: 'Última tarefa cancelada',
          idle: 'Sessão aberta · sem execução', unknown: 'Estado desconhecido',
        };
        return <li key={session.id} className="session-row"><button className={activeSession === session.id ? 'session-item session-item--active' : 'session-item'} onClick={() => onSelectSession(session.id)} title={session.title} disabled={busySession === session.id}><span className="session-dot" />{session.title}<small className={`session-state-label session-state-label--${state}`}>{stateLabel[state]}</small></button><button type="button" className="session-menu-button" aria-label={`Ações da sessão ${session.title}`} aria-expanded={openMenu === session.id} onClick={() => { setActionError(null); setOpenMenu((current) => current === session.id ? null : session.id); }}><Ellipsis size={17} /></button>{openMenu === session.id && <div className="session-menu" role="menu"><button role="menuitem" type="button" disabled={mutationLocked} onClick={() => void rename(session)}>Renomear</button><button role="menuitem" type="button" onClick={() => toggleHidden(session.id)}>{hidden.has(session.id) ? 'Restaurar aos recentes' : 'Ocultar'}</button><button role="menuitem" type="button" className="session-menu__danger" disabled={mutationLocked} onClick={() => void remove(session)}>Excluir permanentemente</button></div>}</li>;
      })}</ul> : <p className="empty-hint">{showHidden ? (personal ? 'Nenhuma sessão pessoal oculta.' : 'Nenhuma sessão oculta para este projeto.') : project ? (personal ? 'Nenhuma sessão pessoal encontrada.' : 'Nenhuma sessão encontrada para este projeto.') : 'Selecione uma pasta para consultar as sessões.'}</p>}
      {actionError && <p className="inline-error" role="alert">{actionError}</p>}
      <p className="project-note">{personal ? 'As sessões ficam no perfil OpenCode pessoal, separado dos projetos.' : 'As sessões são consultadas no servidor OpenCode selecionado. Nenhum conteúdo fictício é exibido.'}</p>
      </>}
      </div>}
    </section>
    {view === 'context' && <section className={`panel project-previews-drawer${previewsCollapsed ? ' project-previews-drawer--collapsed' : ''}`} aria-label="Previews / Screenshots">
      <header className="project-panel__drawer-heading"><strong>Previews / Screenshots</strong><button type="button" className="panel-collapse-button" aria-expanded={!previewsCollapsed} aria-label={previewsCollapsed ? 'Expandir gaveta Previews / Screenshots' : 'Minimizar gaveta Previews / Screenshots'} onClick={() => setPreviewsCollapsed((value) => !value)}><ChevronDown size={14} /></button></header>
      {!previewsCollapsed && <Suspense fallback={<p role="status">Carregando Previews / Screenshots…</p>}><LazyProjectPreviewsGallery directory={personal ? '' : project} nativeAvailable={nativeAvailable} personal={personal} backgroundEnabled={!personal && !['models3d', 'mirror', 'settings'].includes(view)} /></Suspense>}
    </section>}
    </>
  );
}
