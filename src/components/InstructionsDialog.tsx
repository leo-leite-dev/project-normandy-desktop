import { useEffect, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { LoaderCircle, RotateCcw, Save, X } from 'lucide-react';
import { openCode } from '../services/opencode';

interface Props { directory?: string; personal?: boolean; previewContent?: string; onClose: () => void; }

export function InstructionsDialog({ directory, personal = false, previewContent, onClose }: Props) {
  const [saved, setSaved] = useState('');
  const [draft, setDraft] = useState('');
  const [exists, setExists] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = draft !== saved;

  useEffect(() => {
    let active = true;
    if (previewContent !== undefined) {
      setSaved(previewContent); setDraft(previewContent); setExists(true); setLoaded(true);
      return () => { active = false; };
    }
    void (personal ? openCode.readPersonalInstructions() : openCode.readProjectInstructions(directory ?? ''))
      .then((content) => { if (active) { setSaved(content ?? ''); setDraft(content ?? ''); setExists(content !== null); } })
      .catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : String(reason)); })
      .finally(() => { if (active) setLoaded(true); });
    return () => { active = false; };
  }, [directory, personal, previewContent]);

  async function importFile() {
    const selected = await open({ multiple: false, title: 'Importar instruções Markdown', filters: [{ name: 'Markdown', extensions: ['md'] }] });
    if (typeof selected !== 'string') return;
    setBusy(true); setError(null);
    try {
      const imported = await openCode.readSelectedInstructionFile(selected);
      if (exists && !window.confirm('Substituir o conteúdo atual pelas instruções importadas? Alterações não salvas serão descartadas.')) return;
      setDraft(imported);
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }

  async function save() {
    if (!personal && !exists && !window.confirm('Criar AGENTS.md neste projeto? O OpenCode aplicará estas instruções a novas sessões.')) return;
    setBusy(true); setError(null);
    try {
      if (personal) await openCode.savePersonalInstructions(draft);
      else await openCode.saveProjectInstructions(directory ?? '', draft);
      setSaved(draft); setExists(true);
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }

  return <div className="dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !dirty) onClose(); }}>
    <section className="settings-dialog instructions-dialog" role="dialog" aria-modal="true" aria-labelledby="instructions-title">
      <header><div><span className="eyebrow">{personal ? 'CONVERSA LIVRE' : 'INSTRUÇÕES DO PROJETO'}</span><h2 id="instructions-title">{personal ? 'Personalidade da Normandy' : 'Instruções da IA'}</h2></div><button className="icon-button" onClick={() => { if (!dirty || window.confirm('Descartar alterações não salvas?')) onClose(); }} aria-label="Fechar instruções"><X size={17} /></button></header>
      <p className="instructions-path">{personal ? 'Arquivo local privado da Normandy Desktop (PERSONALITY.md)' : `${directory}\\AGENTS.md`}</p>
      <p className="provider-settings__notice">{personal ? 'Usada exclusivamente no perfil pessoal. Salvar reinicia a instância isolada; crie uma nova sessão para iniciar com as instruções atualizadas.' : 'Arquivo oficial AGENTS.md no projeto selecionado. Alterações podem exigir uma nova sessão para surtir efeito.'}</p>
      {!loaded ? <p className="provider-settings__empty"><LoaderCircle className="spin" size={16} /> Carregando arquivo…</p> : <textarea className="instructions-editor" aria-label="Conteúdo das instruções" value={draft} onChange={(event) => setDraft(event.target.value)} placeholder={personal ? 'Defina aqui a personalidade para o modo Conversa livre…' : exists ? '' : 'O projeto ainda não possui AGENTS.md. Escreva instruções ou importe um arquivo.'} disabled={busy} spellCheck />}
      {error && <p className="inline-error" role="alert">{error}</p>}
      {dirty && <p className="instructions-dirty" role="status">Alterações não salvas</p>}
      <div className="settings-dialog__actions"><button type="button" className="secondary-button" onClick={() => setDraft(saved)} disabled={!dirty || busy || previewContent !== undefined}><RotateCcw size={14} /> Restaurar</button><button type="button" className="secondary-button" onClick={() => void importFile()} disabled={!loaded || busy || previewContent !== undefined}>Importar .md</button><button type="button" className="primary-button" onClick={() => void save()} disabled={!loaded || !dirty || busy || previewContent !== undefined}><Save size={14} /> {busy ? 'Salvando…' : 'Salvar'}</button></div>
    </section>
  </div>;
}
