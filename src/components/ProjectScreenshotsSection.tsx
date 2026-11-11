import { ChevronDown, ExternalLink, Image, LoaderCircle, Maximize2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { openCode, type ProjectScreenshot } from '../services/opencode';
import { projectEnvironment } from '../services/project-environment';

export function ProjectScreenshotsSection({ directory, nativeAvailable }: { directory: string; nativeAvailable: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const [items, setItems] = useState<ProjectScreenshot[]>([]);
  const [selected, setSelected] = useState<ProjectScreenshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const refresh = (event: Event) => {
      if ((event as CustomEvent<string>).detail === directory) setRefreshKey((value) => value + 1);
    };
    window.addEventListener('normandy:project-screenshots-updated', refresh);
    return () => window.removeEventListener('normandy:project-screenshots-updated', refresh);
  }, [directory]);

  useEffect(() => {
    setItems([]);
    setSelected(null);
    if (!expanded || !nativeAvailable || !directory) return;
    let current = true;
    setLoading(true);
    setError(null);
    void projectEnvironment.worktrees(directory).then((snapshot) => {
      const activeWorktree = snapshot.worktrees.find((worktree) => worktree.current);
      if (!activeWorktree) throw new Error('A worktree ativa não foi identificada.');
      return openCode.projectScreenshots(activeWorktree.path);
    }).then((next) => {
      if (current) setItems(next);
    }).catch((reason: unknown) => {
      if (current) setError(reason instanceof Error ? reason.message : 'Não foi possível carregar as comparações.');
    }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [directory, expanded, nativeAvailable, refreshKey]);

  return <section className="project-screenshots" aria-label="Screenshots do projeto">
    <button type="button" className="project-screenshots__toggle" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
      <Image size={14} /><strong>Screenshots</strong><small>{items.length} comparação(ões)</small>
      <ChevronDown size={13} className={expanded ? 'project-screenshots__chevron project-screenshots__chevron--open' : 'project-screenshots__chevron'} />
    </button>
    {expanded && <div className="project-screenshots__body">
      {!nativeAvailable && <p>As comparações ficam disponíveis no aplicativo desktop.</p>}
      {nativeAvailable && loading && <p role="status"><LoaderCircle size={13} className="spin" /> Carregando…</p>}
      {error && <p role="alert" className="project-screenshots__error">{error}</p>}
      {nativeAvailable && !loading && !error && items.length === 0 && <p>Nenhuma comparação salva em <code>.normandy/screenshots/</code>.</p>}
      {items.map((item) => <button type="button" className="project-screenshots__item" key={`${item.page}/${item.name}`} onClick={() => setSelected(item)}>
        <img src={item.dataUrl} alt={`Comparação antes e depois · ${item.page} · ${item.createdAt}`} />
        <span><strong>{item.page}</strong><small>{item.createdAt}</small></span><Maximize2 size={13} />
      </button>)}
    </div>}
    {selected && <div className="project-screenshots__backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelected(null); }}>
      <section className="project-screenshots__dialog" role="dialog" aria-modal="true" aria-label={`Comparação ${selected.page} ${selected.createdAt}`}>
        <header><div><strong>{selected.page}</strong><small>{selected.createdAt}</small></div><button type="button" className="icon-button" aria-label="Fechar comparação" onClick={() => setSelected(null)}><X size={16} /></button></header>
        <img src={selected.dataUrl} alt={`ANTES | DEPOIS · ${selected.page}`} />
        <footer><code>.normandy/screenshots/{selected.page}/{selected.name}</code><button type="button" className="secondary-button" onClick={() => window.open(selected.dataUrl, '_blank', 'noopener,noreferrer')}><ExternalLink size={13} /> Abrir</button></footer>
      </section>
    </div>}
  </section>;
}
