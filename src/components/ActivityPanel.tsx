import { CheckCircle2, ChevronDown, ChevronRight, CircleDashed, CircleX, Clock3, FileText, ListTodo, LoaderCircle, ShieldAlert, Terminal } from 'lucide-react';
import { useState } from 'react';
import type { SessionActivity, SessionExecutionStatus } from '../types';

interface Props {
  activities: SessionActivity[];
  status: SessionExecutionStatus;
  activeSessionId: string | null;
  permissionBusyId: string | null;
  onPermissionResponse: (permissionId: string, response: 'once' | 'reject') => Promise<void>;
}

const statusLabel: Record<SessionActivity['status'], string> = {
  waiting: 'Aguardando',
  running: 'Executando',
  completed: 'Concluído',
  failed: 'Falhou',
  cancelled: 'Cancelado',
  awaiting_authorization: 'Aguardando autorização',
};

const executionLabel: Record<SessionExecutionStatus, string> = {
  idle: 'Sem operação em andamento',
  preparing: 'Preparando solicitação',
  waiting_model: 'Aguardando resposta do modelo',
  running_tool: 'Executando ferramenta',
  testing: 'Executando operações',
  awaiting_authorization: 'Aguardando autorização',
  processing: 'Processando resultados',
  cancelling: 'Solicitando interrupção',
  completed: 'Tarefa concluída',
  failed: 'Execução interrompida',
  cancelled: 'Execução interrompida',
  reconnecting: 'Reconectando ao fluxo de atividades',
};

function ActivityStatusIcon({ status }: { status: SessionActivity['status'] }) {
  if (status === 'completed') return <CheckCircle2 size={15} className="activity-item__status-icon activity-item__status-icon--done" />;
  if (status === 'failed' || status === 'cancelled') return <CircleX size={15} className="activity-item__status-icon activity-item__status-icon--failed" />;
  if (status === 'awaiting_authorization') return <ShieldAlert size={15} className="activity-item__status-icon activity-item__status-icon--permission" />;
  if (status === 'running') return <LoaderCircle size={15} className="activity-item__status-icon spin" />;
  return <CircleDashed size={15} className="activity-item__status-icon" />;
}

export function ActivityPanel({ activities, status, activeSessionId, permissionBusyId, onPermissionResponse }: Props) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [permissionError, setPermissionError] = useState<string | null>(null);

  async function respond(permissionId: string, response: 'once' | 'reject') {
    setPermissionError(null);
    try { await onPermissionResponse(permissionId, response); }
    catch (reason) { setPermissionError(reason instanceof Error ? reason.message : 'Não foi possível responder à autorização.'); }
  }

  return (
    <section className="panel activity-panel" aria-label="Atividades da sessão">
      <div className="panel-heading"><div><span className="eyebrow">OPERAÇÕES REAIS</span><h2><ListTodo size={16} /> Atividades</h2></div><span className={`activity-live activity-live--${status}`}>{status === 'running_tool' || status === 'testing' || status === 'processing' ? <LoaderCircle size={11} className="spin" /> : <i />}{executionLabel[status]}</span></div>
      {!activeSessionId && <div className="activity-empty"><div className="activity-empty__icon"><Clock3 size={19} /></div><div><strong>Aguardando sessão</strong><p>Selecione um projeto e envie uma mensagem para acompanhar as operações do OpenCode.</p></div></div>}
      {activeSessionId && activities.length === 0 && <div className="activity-empty"><div className="activity-empty__icon"><Clock3 size={19} /></div><div><strong>{status === 'idle' || status === 'completed' ? 'Nenhuma atividade registrada' : executionLabel[status]}</strong><p>{status === 'reconnecting' ? 'A Normandy está tentando restabelecer o fluxo de eventos.' : 'As atividades aparecerão quando o OpenCode emitir operações para esta sessão.'}</p></div></div>}
      {activities.length > 0 && <ol className="activity-timeline">{activities.map((activity) => {
        const isExpanded = expanded === activity.id;
        const Icon = activity.kind === 'shell' || activity.kind === 'command' ? Terminal : activity.kind === 'permission' ? ShieldAlert : FileText;
        const time = new Date(activity.timestamp).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        return <li className={`activity-item activity-item--${activity.status}`} key={activity.id}>
          <div className="activity-item__rail"><ActivityStatusIcon status={activity.status} /></div>
          <div className="activity-item__content">
            <button type="button" className="activity-item__toggle" aria-expanded={isExpanded} onClick={() => setExpanded(isExpanded ? null : activity.id)}>
              <span className="activity-item__icon"><Icon size={14} /></span><span className="activity-item__summary"><strong>{activity.title}</strong><small>{activity.tool ? `${activity.tool} · ` : ''}{time}</small></span><span className={`activity-item__badge activity-item__badge--${activity.status}`}>{statusLabel[activity.status]}</span>{isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </button>
            {isExpanded && <div className="activity-item__details">
              {activity.filePath && <p><span>Arquivo</span><code>{activity.filePath}</code></p>}
              {activity.command && <p><span>Comando</span><code>{activity.command}</code></p>}
              {activity.permission && <p><span>Permissão</span><code>{activity.permission}</code></p>}
              {activity.patterns && activity.patterns.length > 0 && <p><span>Escopo</span><code>{activity.patterns.join(', ')}</code></p>}
              {activity.detail && <pre>{activity.detail}</pre>}
              {activity.status === 'awaiting_authorization' && activity.permissionId && <div className="activity-item__permission-actions"><button type="button" className="primary-button" disabled={permissionBusyId === activity.permissionId} onClick={() => void respond(activity.permissionId!, 'once')}>{permissionBusyId === activity.permissionId ? 'Enviando…' : 'Aprovar uma vez'}</button><button type="button" className="secondary-button" disabled={permissionBusyId === activity.permissionId} onClick={() => void respond(activity.permissionId!, 'reject')}>Recusar</button></div>}
            </div>}
          </div>
        </li>;
      })}</ol>}
      {permissionError && <p className="inline-error" role="alert">{permissionError}</p>}
      <div className="activity-footer"><Clock3 size={13} /><span>{activeSessionId ? `${activities.length} atividade(s) desta sessão` : 'Eventos reais fornecidos pelo OpenCode'}</span></div>
    </section>
  );
}
