import { useState } from 'react';
import { inspectRegisteredProjectServers, type RegisteredProjectServersInspection } from '../services/project-server-inspector';

interface Props {
  nativeAvailable: boolean;
}

function portLabel(candidate: { url: string; port: number; httpStatus: number }): string {
  return `${candidate.url} · HTTP ${candidate.httpStatus}`;
}

function currentLoopbackOrigin(): string | null {
  try {
    const url = new URL(window.location.origin);
    return ['http:', 'https:'].includes(url.protocol)
      && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname.toLocaleLowerCase())
      ? url.origin
      : null;
  } catch { return null; }
}

export function RegisteredProjectServersInspector({ nativeAvailable }: Props) {
  const [inspection, setInspection] = useState<RegisteredProjectServersInspection | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function inspect() {
    if (!nativeAvailable || busy) return;
    setBusy(true);
    setError(null);
    try {
      setInspection(await inspectRegisteredProjectServers(currentLoopbackOrigin()));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível consultar os projetos registrados.');
    } finally {
      setBusy(false);
    }
  }

  return <details className="project-server-inspector">
    <summary>Inspecionar servidores dos projetos registrados</summary>
    <p className="project-environment__muted">Consulta o registro sem gravá-lo e envia sondas HTTP GET aos listeners para identificar páginas frontend. Não seleciona URLs, nem inicia ou encerra servidores.</p>
    <button type="button" className="secondary-button" disabled={!nativeAvailable || busy} onClick={() => void inspect()}>
      {busy ? 'Inspecionando…' : inspection ? 'Atualizar inspeção' : 'Inspecionar agora'}
    </button>
    {!nativeAvailable && <small className="project-environment__muted">Disponível somente no aplicativo Tauri.</small>}
    {error && <p className="project-environment__error" role="alert">{error}</p>}
    {inspection && <div className="project-server-inspector__results" aria-live="polite">
      <small>{inspection.projects.length} projeto(s) consultado(s) no registro local.</small>
      {inspection.projects.length === 0 && <p className="project-environment__muted">Nenhum projeto registrado.</p>}
      {inspection.projects.map((project) => <section className="project-server-inspector__project" key={project.projectId} aria-label={`Servidores de ${project.projectName}`}>
        <header><strong>{project.projectName}</strong>{project.selected && <span className="project-environment__chip">selecionado</span>}</header>
        {project.worktreeDirectory && <code className="project-environment__path" title={project.worktreeDirectory}>{project.worktreeDirectory}</code>}
        {project.error && <small className="project-environment__error" role="status">Inspeção inconclusiva: {project.error}</small>}
        {!project.error && project.frontends.length === 0 && <small className="project-environment__muted">Nenhum frontend associado confirmado nesta worktree.</small>}
        {project.frontends.map((candidate) => <code className="project-server-inspector__server" key={candidate.port} title={`Origem do processo associada a esta worktree · HTTP ${candidate.httpStatus}`}>
          {portLabel(candidate)} · associado
        </code>)}
      </section>)}
      {inspection.unassociated.length > 0 && <section className="project-server-inspector__project" aria-label="Servidores sem associação confirmada">
        <header><strong>Servidores sem associação confirmada</strong></header>
        <small className="project-environment__muted">Nenhuma worktree registrada confirmou a origem. Projetos cuja inspeção falhou podem limitar esta conclusão.</small>
        {inspection.unassociated.map((candidate) => <code className="project-server-inspector__server" key={candidate.port} title={`Sem associação confirmada · HTTP ${candidate.httpStatus}`}>
          {portLabel(candidate)} · não associado
        </code>)}
      </section>}
      {inspection.unassociated.length === 0 && <small className="project-environment__muted">Nenhum listener frontend sem associação foi encontrado.</small>}
    </div>}
  </details>;
}
