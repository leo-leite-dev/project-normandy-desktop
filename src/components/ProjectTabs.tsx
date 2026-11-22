import { useState } from 'react';
import { FolderOpen, Plus, X } from 'lucide-react';
import type { ProjectAvailability, ProjectRecord, ProjectRegistrySnapshot, ProjectTabRef, ProjectWindowContext } from '../services/project-registry';
import type { OperationReference } from '../services/workspace-state';

interface Props {
  snapshot: ProjectRegistrySnapshot | null;
  windowContext: ProjectWindowContext;
  busy: boolean;
  error: string | null;
  onAdd: () => void;
  onCreateWorktree: (projectId: string, baseWorktreeId: string) => void;
  onOpen: (projectId: string, worktreeId: string) => void;
  onSelect: (projectId: string, worktreeId: string) => void;
  onClose: (projectId: string, worktreeId: string) => void;
  onReassociate: (projectId: string) => void;
  operationStatuses?: Readonly<Record<string, OperationReference['status']>>;
  preview?: boolean;
}

function availabilityFor(snapshot: ProjectRegistrySnapshot, project: ProjectRecord): ProjectAvailability {
  return snapshot.availability.find((item) => item.projectId === project.id)
    ?? { projectId: project.id, available: false, moved: false, directory: project.directory };
}

function worktreeFor(project: ProjectRecord, worktreeId: string) {
  return project.worktrees.find((worktree) => worktree.id === worktreeId);
}

function worktreeLabel(project: ProjectRecord, worktreeId: string): string {
  const directory = worktreeFor(project, worktreeId)?.directory ?? project.directory;
  return directory.split(/[\\/]/).filter(Boolean).at(-1) ?? project.name;
}

function tabDisplayName(project: ProjectRecord, tab: ProjectTabRef, sameProjectTabs: number): string {
  return sameProjectTabs > 1 ? `${project.name} · ${worktreeLabel(project, tab.worktreeId)}` : project.name;
}

export function ProjectTabs({ snapshot, windowContext, busy, error, onAdd, onCreateWorktree, onOpen, onSelect, onClose, onReassociate, operationStatuses = {}, preview = false }: Props) {
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const openedTabs = snapshot?.openProjectTabs.flatMap((tab) => {
    const project = snapshot.projects.find((item) => item.id === tab.projectId);
    return project ? [{ tab, project }] : [];
  }) ?? [];
  const projectTabCounts = new Map<string, number>();
  for (const { tab } of openedTabs) projectTabCounts.set(tab.projectId, (projectTabCounts.get(tab.projectId) ?? 0) + 1);
  const closedProjects = snapshot?.projects.filter((project) => !openedTabs.some(({ tab }) => tab.projectId === project.id)) ?? [];

  return (
    <section className="project-tabs" aria-label="Projetos">
      {preview && <span className="project-tabs__preview">PRÉVIA VISUAL · projetos sintéticos</span>}
      <div className="project-tabs__strip" role="tablist" aria-label="Projetos abertos">
        {openedTabs.map(({ tab, project }) => {
          const selected = windowContext.visibleProjectId === project.id && windowContext.visibleWorktreeId === tab.worktreeId;
          const tabName = tabDisplayName(project, tab, projectTabCounts.get(project.id) ?? 1);
          const availability = snapshot ? availabilityFor(snapshot, project) : null;
          const operationStatus = operationStatuses[project.id];
          const statusLabel = operationStatus === 'preparing' || operationStatus === 'running' || operationStatus === 'cancelling' || operationStatus === 'unconfirmed'
            ? operationStatus === 'unconfirmed' ? 'Estado não confirmado' : 'Executando'
            : operationStatus === 'completed' ? 'Concluído'
              : operationStatus === 'failed' ? 'Falhou'
                : operationStatus === 'interrupted' ? 'Interrompido'
                  : operationStatus === 'cancelled' ? 'Cancelado' : null;
          return (
            <div className={`project-tab${selected ? ' project-tab--selected' : ''}${availability?.available ? '' : ' project-tab--unavailable'}${statusLabel ? ` project-tab--${operationStatus}` : ''}`} key={`${project.id}:${tab.worktreeId}`}>
              <button type="button" role="tab" aria-selected={selected} aria-controls="project-workspace" title={worktreeFor(project, tab.worktreeId)?.directory ?? project.directory} disabled={busy || !availability?.available} onClick={() => onSelect(project.id, tab.worktreeId)}>
                <span className="project-tab__status" aria-hidden="true" />
                <span className="project-tab__name">{tabName}</span>
                {statusLabel && <span className="project-tab__operation" role="status">{statusLabel}</span>}
                {!availability?.available && <span className="project-tab__warning">Indisponível</span>}
              </button>
              <button className="project-tab__close" type="button" aria-label={`Fechar aba ${tabName}`} title="Fechar aba (mantém o projeto cadastrado)" disabled={busy} onClick={() => onClose(project.id, tab.worktreeId)}><X size={14} /></button>
            </div>
          );
        })}
        <button type="button" className="project-tabs__add" onClick={() => setAddOpen((open) => !open)} disabled={busy} aria-label="Adicionar aba" title="Adicionar worktree ou projeto" aria-expanded={addOpen} aria-controls="project-worktree-picker"><Plus size={17} /></button>
        <button type="button" className={`project-tabs__catalog${catalogOpen ? ' project-tabs__catalog--open' : ''}`} onClick={() => setCatalogOpen((open) => !open)} aria-expanded={catalogOpen} aria-controls="project-catalog"><FolderOpen size={15} /><span>Projetos</span>{snapshot && <small>{snapshot.projects.length}</small>}</button>
      </div>
      {addOpen && <div className="project-worktree-picker" id="project-worktree-picker" role="dialog" aria-label="Adicionar aba de worktree">
        <strong>Nova aba de trabalho</strong>
        {snapshot?.selectedProjectId && snapshot.selectedWorktreeId ? (() => {
          const activeProject = snapshot.projects.find((item) => item.id === snapshot.selectedProjectId);
          const baseWorktreeId = snapshot.selectedWorktreeId;
          if (!activeProject) return null;
          const available = activeProject.worktrees.filter((tree) => tree.id !== baseWorktreeId);
          return <>
            <span className="project-worktree-picker__label">Worktrees disponíveis em {activeProject.name}</span>
            {available.length ? <ul>{available.map((tree) => <li key={tree.id}><span title={tree.directory}>{worktreeLabel(activeProject, tree.id)}</span><button type="button" className="secondary-button" disabled={busy} onClick={() => { onSelect(activeProject.id, tree.id); setAddOpen(false); }}>Abrir aba</button></li>)}</ul> : <p>Nenhuma outra worktree cadastrada.</p>}
            <button type="button" className="secondary-button" disabled={busy} onClick={() => { onCreateWorktree(activeProject.id, baseWorktreeId); setAddOpen(false); }}>Criar worktree automaticamente</button>
            <small>A nova branch parte do HEAD atual; alterações locais não são copiadas.</small>
          </>;
        })() : <p>Abra um projeto para selecionar ou criar uma worktree.</p>}
        <button type="button" className="project-worktree-picker__folder" disabled={busy} onClick={() => { onAdd(); setAddOpen(false); }}>Adicionar pasta de projeto…</button>
      </div>}
      {catalogOpen && <div className="project-catalog" id="project-catalog" aria-label="Catálogo de projetos">
        <div className="project-catalog__heading"><div><span className="eyebrow">CATÁLOGO LOCAL</span><strong>Projetos cadastrados</strong></div><button className="secondary-button" type="button" onClick={onAdd} disabled={busy}><Plus size={14} /> Adicionar pasta</button></div>
        {!snapshot || snapshot.projects.length === 0
          ? <p className="project-catalog__empty">Nenhum projeto cadastrado. Selecione uma pasta para iniciar.</p>
          : <ul>{snapshot.projects.map((project) => {
            const availability = availabilityFor(snapshot, project);
            const worktreeId = project.selectedWorktreeId;
            const isOpen = openedTabs.some(({ tab }) => tab.projectId === project.id && tab.worktreeId === worktreeId);
            return <li key={project.id}>
              <div className="project-catalog__identity"><strong>{project.name}</strong><span title={availability.directory}>{availability.available ? availability.moved ? `Localizado em ${availability.directory}` : availability.directory : 'Pasta não encontrada'}</span></div>
              {availability.available
                 ? <button className="secondary-button" type="button" disabled={busy} onClick={() => { onOpen(project.id, worktreeId); setCatalogOpen(false); }}>{isOpen ? 'Selecionar' : 'Abrir'}</button>
                : <button className="secondary-button" type="button" disabled={busy} onClick={() => onReassociate(project.id)}>Reassociar</button>}
            </li>;
          })}</ul>}
      </div>}
      {error && <p className="project-tabs__error" role="alert">{error}</p>}
      {snapshot && closedProjects.length > 0 && !catalogOpen && <span className="project-tabs__hint">{closedProjects.length} projeto{closedProjects.length === 1 ? '' : 's'} cadastrado{closedProjects.length === 1 ? '' : 's'} disponível{closedProjects.length === 1 ? '' : 'is'} no catálogo</span>}
    </section>
  );
}
