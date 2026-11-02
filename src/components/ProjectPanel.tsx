import { useMemo, useState } from 'react';
import { Ellipsis, FileText, Folder, FolderOpen, Plus, ScanEye, Search } from 'lucide-react';
import type { OpenCodeSession } from '../types';

interface Props {
  project: string;
  sessions: OpenCodeSession[];
  activeSession: string | null;
  nativeAvailable: boolean;
  onPick: () => void;
  onSelectSession: (id: string) => void;
  onRenameSession: (id: string, title: string) => Promise<void>;
  onDeleteSession: (id: string) => Promise<void>;
  isSessionRunning: (id: string) => boolean;
  onOpenInstructions: () => void;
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

export function ProjectPanel({ project, sessions, activeSession, nativeAvailable, onPick, onSelectSession, onRenameSession, onDeleteSession, isSessionRunning, onOpenInstructions, personal = false, onNewSession, onOpenMirror }: Props) {
  const [hiddenByProject, setHiddenByProject] = useState<Record<string, string[]>>({});
  const [showHidden, setShowHidden] = useState(false);
  const [query, setQuery] = useState('');
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [busySession, setBusySession] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const hidden = useMemo(() => new Set(hiddenByProject[project] ?? [...readHiddenSessions(project)]), [hiddenByProject, project]);
  const matching = sessions.filter((session) => session.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const visibleSessions = matching.filter((session) => hidden.has(session.id) === showHidden);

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
    <section className="panel project-panel">
      <div className="panel-heading"><div><span className="eyebrow">{personal ? 'ESPAÇO PESSOAL' : 'CONTEXTO'}</span><h2><FolderOpen size={16} /> {personal ? 'Conversa livre' : 'Projeto'}</h2></div><button className="icon-button" onClick={personal ? onNewSession : onPick} disabled={!nativeAvailable} title={personal ? 'Criar nova sessão pessoal' : 'Selecionar pasta do projeto'} aria-label={personal ? 'Criar nova sessão pessoal' : 'Selecionar projeto'}><Plus size={17} /></button></div>
      <button className="project-select" onClick={onPick} disabled={!nativeAvailable}><Folder size={17} /><span>{project || 'Selecionar um projeto'}</span><span className="project-select__action">Alterar</span></button>
      {project && <button type="button" className="instructions-open-button" onClick={onOpenInstructions}><FileText size={14} /> {personal ? 'Personalidade da Normandy' : 'Instruções da IA'} <span>{personal ? 'PERSONALITY.md' : 'AGENTS.md'}</span></button>}
      {personal && <button type="button" className="instructions-open-button mirror-open-button" onClick={onOpenMirror}><ScanEye size={14} /> Espelho <span>MEMÓRIA PESSOAL</span></button>}
      <div className="section-label"><span>{personal ? 'Sessões pessoais' : 'Sessões recentes'}</span><Search size={14} /></div>
      {project && <div className="session-tools"><input aria-label="Pesquisar sessões" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Pesquisar sessões…" /><button type="button" className={showHidden ? 'session-hidden-toggle session-hidden-toggle--active' : 'session-hidden-toggle'} onClick={() => setShowHidden((value) => !value)}>{showHidden ? 'Ver recentes' : 'Visualizar sessões ocultas'}</button></div>}
      {visibleSessions.length ? <ul className="session-list">{visibleSessions.map((session) => {
        const running = isSessionRunning(session.id);
        return <li key={session.id} className="session-row"><button className={activeSession === session.id ? 'session-item session-item--active' : 'session-item'} onClick={() => onSelectSession(session.id)} title={session.title} disabled={busySession === session.id}><span className="session-dot" />{session.title}{running && <small className="session-running-label">Em execução</small>}</button><button type="button" className="session-menu-button" aria-label={`Ações da sessão ${session.title}`} aria-expanded={openMenu === session.id} onClick={() => { setActionError(null); setOpenMenu((current) => current === session.id ? null : session.id); }}><Ellipsis size={17} /></button>{openMenu === session.id && <div className="session-menu" role="menu"><button role="menuitem" type="button" disabled={running || busySession === session.id} onClick={() => void rename(session)}>Renomear</button><button role="menuitem" type="button" onClick={() => toggleHidden(session.id)}>{hidden.has(session.id) ? 'Restaurar aos recentes' : 'Ocultar'}</button><button role="menuitem" type="button" className="session-menu__danger" disabled={running || busySession === session.id} onClick={() => void remove(session)}>Excluir permanentemente</button></div>}</li>;
      })}</ul> : <p className="empty-hint">{showHidden ? (personal ? 'Nenhuma sessão pessoal oculta.' : 'Nenhuma sessão oculta para este projeto.') : project ? (personal ? 'Nenhuma sessão pessoal encontrada.' : 'Nenhuma sessão encontrada para este projeto.') : 'Selecione uma pasta para consultar as sessões.'}</p>}
      {actionError && <p className="inline-error" role="alert">{actionError}</p>}
      <p className="project-note">{personal ? 'As sessões ficam no perfil OpenCode pessoal, separado dos projetos.' : 'As sessões são consultadas no servidor OpenCode selecionado. Nenhum conteúdo fictício é exibido.'}</p>
    </section>
  );
}
