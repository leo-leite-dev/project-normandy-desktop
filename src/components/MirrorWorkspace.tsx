import { Activity, RefreshCw, ScanEye, ShieldCheck, Sparkles } from 'lucide-react';
import type { MirrorReadResult } from '../types';

interface Props {
  mirror: MirrorReadResult | null;
  portraitUrl: string | null;
  loading: boolean;
  error: string | null;
  personalConnection: string;
  onRefresh: () => void;
  onOpenControls: () => void;
}

export function MirrorWorkspace({ mirror, portraitUrl, loading, error, personalConnection, onRefresh, onOpenControls }: Props) {
  const memory = mirror?.memory;
  return <section className="mirror-workspace" aria-label="Espelho Vivo">
    <header className="section-workspace__header"><div><span className="workspace-kicker">PERFIL PESSOAL</span><h1><ScanEye size={21} /> Espelho Vivo</h1><p>Memória e retrato locais do perfil pessoal, separados dos projetos.</p></div><button type="button" className="secondary-button" disabled={loading} onClick={onRefresh}><RefreshCw size={14} /> Atualizar</button></header>
    {error && <p className="inline-error" role="alert">{error}</p>}
    <div className="mirror-workspace__grid">
      <section className="mirror-workspace__portrait"><div className="mirror-workspace__image">{portraitUrl ? <img src={portraitUrl} alt="Retrato atual do Espelho Vivo" /> : <span><Sparkles size={42} /></span>}{loading && <i className="spin" aria-label="Carregando retrato" />}</div><div><span className="workspace-kicker">RETRATO ATUAL</span><strong>{memory?.currentPortrait.filename ?? (loading ? 'Carregando…' : 'Retrato indisponível')}</strong><small>{memory?.currentPortrait.origin === 'official' ? 'Imagem oficial mantida como âncora' : 'Versão selecionada pelo usuário'}</small></div></section>
      <section className="mirror-workspace__summary"><h2><Activity size={16} /> Estado local</h2><div className="mirror-workspace__stats"><div><strong>{memory?.portraitHistory.length ?? 0}</strong><small>versões anteriores</small></div><div><strong>{memory?.history.length ?? 0}</strong><small>observações</small></div><div><strong className={personalConnection === 'connected' ? 'mirror-workspace__online' : ''}>{personalConnection === 'connected' ? 'Conectado' : 'Indisponível'}</strong><small>OpenCode pessoal</small></div></div><p><ShieldCheck size={14} /> Retrato, memória e autenticações permanecem no perfil pessoal local.</p><button type="button" className="primary-button" disabled={loading || personalConnection !== 'connected'} onClick={onOpenControls}><Sparkles size={14} /> Abrir controles do Espelho Vivo</button></section>
    </div>
    <p className="mirror-workspace__note">A autonomia estética e as ferramentas existentes continuam no painel Espelho. Esta área não inicia inferência nem altera o retrato.</p>
  </section>;
}
