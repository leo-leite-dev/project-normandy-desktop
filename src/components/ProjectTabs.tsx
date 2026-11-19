import { useState } from 'react';
import { FolderOpen, Plus, X } from 'lucide-react';
import type { ProjectAvailability, ProjectRecord, ProjectRegistrySnapshot, ProjectWindowContext } from '../services/project-registry';
import type { OperationReference } from '../services/workspace-state';

interface Props {
  snapshot: ProjectRegistrySnapshot | null;
  windowContext: ProjectWindowContext;
  busy: boolean;
  error: string | null;
  onAdd: () => void;
  onOpen: (projectId: string) => void;
  onSelect: (projectId: string) => void;
  onClose: (projectId: string) => void;
  onReassociate: (projectId: string) => void;
  operationStatuses?: Readonly<Record<string, OperationReference['status']>>;
  preview?: boolean;
}

function availabilityFor(snapshot: ProjectRegistrySnapshot, project: ProjectRecord): ProjectAvailability {
  return snapshot.availability.find((item) => item.projectId === project.id)
    ?? { projectId: project.id, available: false, moved: false, directory: project.directory };
}

export function ProjectTabs({ snapshot, windowContext, busy, error, onAdd, onOpen, onSelect, onClose, onReassociate, operationStatuses = {}, preview = false }: Props) {
  const [catalogOpen, setCatalogOpen] = useState(false);
  const openedProjects = snapshot?.projects.filter((project) => windowContext.openProjectIds.includes(project.id)) ?? [];
  const closedProjects = snapshot?.projects.filter((project) => !windowContext.openProjectIds.includes(project.id)) ?? [];

  return (
    <section className="project-tabs" aria-label="Projetos">
      {preview && <span className="project-tabs__preview">PRÉVIA VISUAL · projetos sintéticos</span>}
      <div className="project-tabs__strip" role="tablist" aria-label="Projetos abertos">
        {openedProjects.map((project) => {
          const selected = windowContext.visibleProjectId === project.id;
          const availability = snapshot ? availabilityFor(snapshot, project) : null;
          const operationStatus = operationStatuses[project.id];
          const statusLabel = operationStatus === 'preparing' || operationStatus === 'running' || operationStatus === 'cancelling' || operationStatus === 'unconfirmed'
            ? operationStatus === 'unconfirmed' ? 'Estado não confirmado' : 'Executando'
            : operationStatus === 'completed' ? 'Concluído'
              : operationStatus === 'failed' ? 'Falhou'
                : operationStatus === 'interrupted' ? 'Interrompido'
                  : operationStatus === 'cancelled' ? 'Cancelado' : null;
          return (
            <div className={`project-tab${selected ? ' project-tab--selected' : ''}${availability?.available ? '' : ' project-tab--unavailable'}${statusLabel ? ` project-tab--${operationStatus}` : ''}`} key={project.id}>
              <button type="button" role="tab" aria-selected={selected} aria-controls="project-workspace" title={project.directory} disabled={busy || !availability?.available} onClick={() => onSelect(project.id)}>
                <span className="project-tab__status" aria-hidden="true" />
                <span className="project-tab__name">{project.name}</span>
                {statusLabel && <span className="project-tab__operation" role="status">{statusLabel}</span>}
                {!availability?.available && <span className="project-tab__warning">Indisponível</span>}
              </button>
              <button className="project-tab__close" type="button" aria-label={`Fechar aba ${project.name}`} title="Fechar aba (mantém o projeto cadastrado)" disabled={busy} onClick={() => onClose(project.id)}><X size={14} /></button>
            </div>
          );
        })}
        <button type="button" className="project-tabs__add" onClick={onAdd} disabled={busy} aria-label="Adicionar projeto" title="Cadastrar e abrir projeto"><Plus size={17} /></button>
        <button type="button" className={`project-tabs__catalog${catalogOpen ? ' project-tabs__catalog--open' : ''}`} onClick={() => setCatalogOpen((open) => !open)} aria-expanded={catalogOpen} aria-controls="project-catalog"><FolderOpen size={15} /><span>Projetos</span>{snapshot && <small>{snapshot.projects.length}</small>}</button>
      </div>
      {catalogOpen && <div className="project-catalog" id="project-catalog" aria-label="Catálogo de projetos">
        <div className="project-catalog__heading"><div><span className="eyebrow">CATÁLOGO LOCAL</span><strong>Projetos cadastrados</strong></div><button className="secondary-button" type="button" onClick={onAdd} disabled={busy}><Plus size={14} /> Adicionar pasta</button></div>
        {!snapshot || snapshot.projects.length === 0
          ? <p className="project-catalog__empty">Nenhum projeto cadastrado. Selecione uma pasta para iniciar.</p>
          : <ul>{snapshot.projects.map((project) => {
            const availability = availabilityFor(snapshot, project);
            const isOpen = windowContext.openProjectIds.includes(project.id);
            return <li key={project.id}>
              <div className="project-catalog__identity"><strong>{project.name}</strong><span title={availability.directory}>{availability.available ? availability.moved ? `Localizado em ${availability.directory}` : availability.directory : 'Pasta não encontrada'}</span></div>
              {availability.available
                ? <button className="secondary-button" type="button" disabled={busy} onClick={() => { onOpen(project.id); setCatalogOpen(false); }}>{isOpen ? 'Selecionar' : 'Abrir'}</button>
                : <button className="secondary-button" type="button" disabled={busy} onClick={() => onReassociate(project.id)}>Reassociar</button>}
            </li>;
          })}</ul>}
      </div>}
      {error && <p className="project-tabs__error" role="alert">{error}</p>}
      {snapshot && closedProjects.length > 0 && !catalogOpen && <span className="project-tabs__hint">{closedProjects.length} projeto{closedProjects.length === 1 ? '' : 's'} cadastrado{closedProjects.length === 1 ? '' : 's'} disponível{closedProjects.length === 1 ? '' : 'is'} no catálogo</span>}
    </section>
  );
}
