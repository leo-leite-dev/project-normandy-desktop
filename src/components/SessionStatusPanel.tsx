import { Activity, Bot, ChevronDown, FolderClosed, MessageSquare, Radio, Workflow } from 'lucide-react';
import type { ConnectionState, SessionExecutionStatus } from '../types';
import { executionStatusLabel } from '../services/opencode-events';
import { ExecutionPresentationContext } from './WorkspaceSectionContext';
import { useContext, useState } from 'react';

const connectionLabel: Record<ConnectionState, string> = {
  checking: 'Conectando', connected: 'Conectado', disconnected: 'Desconectado', error: 'Falha', web_preview: 'Prévia web',
};

export function SessionStatusPanel({ project, worktree, session, model, mode, connection, version, executionStatus, messageCount }: {
  project: string;
  worktree: string;
  session: string | null;
  model: string | null;
  mode: string;
  connection: ConnectionState;
  version: string | null;
  executionStatus: SessionExecutionStatus;
  messageCount: number;
}) {
  const presentation = useContext(ExecutionPresentationContext);
  const [collapsed, setCollapsed] = useState(false);
  const displayedStatus = presentation.status ?? executionStatus;
  const active = connection === 'connected' && !['idle', 'completed', 'failed', 'cancelled', 'interrupted'].includes(displayedStatus);
  const rows = [
    { label: 'Model', value: model ?? 'Nenhum modelo selecionado', icon: Bot },
    { label: 'OpenCode', value: `${connectionLabel[connection]}${version ? ` · ${version}` : ''}`, icon: Radio, live: connection === 'connected' },
    { label: 'Project', value: project || 'Nenhum projeto', icon: FolderClosed, detail: worktree && worktree !== project ? `Worktree · ${worktree}` : undefined },
    { label: 'Session', value: session ?? 'Nenhuma sessão selecionada', icon: MessageSquare },
    { label: 'Mode', value: mode, icon: Workflow },
    { label: 'Messages', value: messageCount.toLocaleString('pt-BR'), icon: Activity },
  ];

  return <section className={`panel session-status-panel${collapsed ? ' session-status-panel--collapsed' : ''}`} aria-label="Session Status">
     <header className="session-status-panel__header"><div><Activity size={15} /><h2>Session Status</h2></div><span className={`session-status-panel__badge${active ? ' session-status-panel__badge--active' : ''}`}><i />{connection === 'connected' ? executionStatusLabel(displayedStatus) : connectionLabel[connection]}</span><button type="button" className="panel-collapse-button" aria-expanded={!collapsed} aria-label={collapsed ? 'Expandir Session Status' : 'Minimizar Session Status'} onClick={() => setCollapsed((value) => !value)}><ChevronDown size={14} /></button></header>
    {!collapsed && <dl className="session-status-panel__rows">{rows.map(({ label, value, icon: Icon, live, detail }) => <div className="session-status-panel__row" key={label}>
      <dt><Icon size={13} />{label}</dt>
      <dd title={value}><span className={live ? 'session-status-panel__live' : undefined}>{live && <i />}{value}</span>{detail && <small title={detail}>{detail}</small>}</dd>
    </div>)}</dl>}
  </section>;
}
