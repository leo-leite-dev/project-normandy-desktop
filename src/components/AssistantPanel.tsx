import { ChevronDown, Sparkles } from 'lucide-react';
import { useState } from 'react';
import avatarUrl from '../../references/normandy-avatar.png';

export function AssistantPanel({ personalMode = false, personalPortraitUrl }: { personalMode?: boolean; personalPortraitUrl?: string | null }) {
  const [collapsed, setCollapsed] = useState(false);
  return (
    <section className={`assistant-card${collapsed ? ' assistant-card--collapsed' : ''}`} aria-label="Normandy">
      <button type="button" className="assistant-card__collapse" aria-expanded={!collapsed} aria-label={collapsed ? 'Expandir painel Normandy' : 'Minimizar painel Normandy'} onClick={() => setCollapsed((value) => !value)}><span>Normandy</span><ChevronDown size={14} /></button>
      {!collapsed && <>
      <img
        className="assistant-card__portrait"
        src={personalMode && personalPortraitUrl ? personalPortraitUrl : avatarUrl}
        alt={personalMode && personalPortraitUrl ? 'Retrato pessoal espelhado da Normandy' : 'Avatar oficial da Normandy, com cabelo azul luminoso'}
      />
      <div className="assistant-card__shade" />
      <div className="assistant-card__top"><span className="brand-mark"><Sparkles size={14} /></span><span className="eyebrow">SUA PARCEIRA DE DESENVOLVIMENTO</span></div>
      <div className="assistant-card__caption"><span className="eyebrow">NORMANDY DESKTOP</span><h1>Vamos criar<br />algo incrível.</h1><p>Suas ideias, com inteligência e cuidado.</p></div>
      <span className="assistant-card__status"><i /> PRONTA PARA AJUDAR</span>
      </>}
    </section>
  );
}
