import { Sparkles } from 'lucide-react';
import avatarUrl from '../../references/normandy-avatar.png';

export function AssistantPanel({ personalMode = false, personalPortraitUrl }: { personalMode?: boolean; personalPortraitUrl?: string | null }) {
  return (
    <section className="assistant-card" aria-label="Normandy">
      {personalMode
        ? personalPortraitUrl && <img className="assistant-card__portrait" src={personalPortraitUrl} alt="Retrato pessoal espelhado da Normandy" />
        : <img className="assistant-card__portrait" src={avatarUrl} alt="Avatar oficial da Normandy, com cabelo azul luminoso" />}
      <div className="assistant-card__shade" />
      <div className="assistant-card__top"><span className="brand-mark"><Sparkles size={14} /></span><span className="eyebrow">SUA PARCEIRA DE DESENVOLVIMENTO</span></div>
      <div className="assistant-card__caption"><span className="eyebrow">NORMANDY DESKTOP</span><h1>Vamos criar<br />algo incrível.</h1><p>Suas ideias, com inteligência e cuidado.</p></div>
      <span className="assistant-card__status"><i /> PRONTA PARA AJUDAR</span>
    </section>
  );
}
