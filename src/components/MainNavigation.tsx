import { Box, FolderKanban, History, MessageCircle, ScanEye, Settings2, ScanSearch } from 'lucide-react';
import type { WorkspaceSection } from './WorkspaceSectionContext';
export type { WorkspaceSection } from './WorkspaceSectionContext';

interface Props {
  activeSection: WorkspaceSection;
  onNavigate: (section: WorkspaceSection) => void;
}

const entries = [
  { id: 'chat', label: 'Chat', icon: MessageCircle },
  { id: 'project', label: 'Projeto', icon: FolderKanban },
  { id: 'sessions', label: 'Sessões', icon: History },
  { id: 'models3d', label: 'Modelos 3D', icon: Box },
  { id: 'mirror', label: 'Espelho Vivo', icon: ScanEye },
  { id: 'visualqa', label: 'QA Visual', icon: ScanSearch },
  { id: 'settings', label: 'Configurações', icon: Settings2 },
] as const;

export function MainNavigation({ activeSection, onNavigate }: Props) {
  return <nav className="main-navigation" aria-label="Navegação principal">
    {entries.map(({ id, label, icon: Icon }) => <button
      key={id}
      type="button"
      className={`main-navigation__item${activeSection === id ? ' main-navigation__item--active' : ''}`}
      aria-current={activeSection === id ? 'page' : undefined}
      onClick={() => onNavigate(id)}
    ><Icon size={18} /><span>{label}</span></button>)}
    <div className="main-navigation__spacer" />
    <div className="main-navigation__local"><i /><span>LOCAL</span><small>API OpenCode</small></div>
  </nav>;
}
