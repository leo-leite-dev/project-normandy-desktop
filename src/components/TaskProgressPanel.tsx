import { Check, ChevronDown, Circle, CircleDashed, CircleX, LoaderCircle, ListTodo } from 'lucide-react';
import { useContext, useState } from 'react';
import type { ConnectionState, SessionExecutionStatus, TaskProgressSnapshot, TaskProgressStatus } from '../types';
import { executionStatusLabel } from '../services/opencode-events';
import { ActivityTaskLabelContext } from './ActivityPanel';
import { ExecutionPresentationContext } from './WorkspaceSectionContext';

interface Props {
  progress: TaskProgressSnapshot;
  executionStatus: SessionExecutionStatus;
  sessionId: string | null;
  connection: ConnectionState;
  taskLabel?: string | null;
}

const statusLabel: Record<TaskProgressStatus, string> = {
  pending: 'Planejada',
  executing: 'Executando',
  completed: 'Concluída',
  failed: 'Falhou',
  interrupted: 'Interrompida',
  cancelled: 'Cancelada',
  unconfirmed: 'Sem confirmação',
};

function stepIcon(status: TaskProgressStatus) {
  if (status === 'completed') return <Check size={13} />;
  if (status === 'executing') return <LoaderCircle size={13} className="spin" />;
  if (status === 'failed' || status === 'interrupted' || status === 'cancelled') return <CircleX size={13} />;
  if (status === 'unconfirmed') return <CircleDashed size={13} />;
  return <Circle size={13} />;
}

export function TaskProgressPanel({ progress, executionStatus, sessionId, connection, taskLabel }: Props) {
  const [collapsed, setCollapsed] = useState(false);
  const contextualTaskLabel = useContext(ActivityTaskLabelContext);
  const executionPresentation = useContext(ExecutionPresentationContext);
  const displayedStatus = executionPresentation.status ?? executionStatus;
  const completed = progress.steps.filter((step) => step.status === 'completed').length;
  const percentage = progress.steps.length > 0 ? Math.round(completed / progress.steps.length * 100) : null;
  const sourceLabel = progress.source === 'todowrite' || progress.source === 'todowrite_draft'
    ? 'Checklist reportada pelo OpenCode'
    : progress.source === 'message' ? 'Plano extraído da solicitação'
      : progress.source === 'combined' ? 'Plano reconciliado com eventos OpenCode'
        : progress.source === 'generic' ? 'Acompanhamento da execução' : null;

  return <section className="panel task-progress-panel" aria-label="Tarefas">
    <header className="task-progress-panel__header">
      <div><h2><ListTodo size={15} /> Tasks</h2>{sessionId && (taskLabel ?? contextualTaskLabel) && <small title={taskLabel ?? contextualTaskLabel ?? undefined}>{taskLabel ?? contextualTaskLabel}</small>}</div>
      <span className={`task-progress-panel__state task-progress-panel__state--${displayedStatus}`} role="status">
        {displayedStatus === 'running' || displayedStatus === 'running_tool' || displayedStatus === 'testing' || displayedStatus === 'processing'
          ? <LoaderCircle size={11} className="spin" /> : <i />}
        {connection === 'connected' ? executionStatusLabel(displayedStatus) : 'OpenCode desconectado'}
      </span>
      <button type="button" className="panel-collapse-button" aria-expanded={!collapsed} aria-label={collapsed ? 'Expandir Tasks' : 'Minimizar Tasks'} onClick={() => setCollapsed((value) => !value)}><ChevronDown size={14} /></button>
    </header>
    {!collapsed && <>
    {percentage !== null && <div className="task-progress-panel__progress">
      <div><span>{sourceLabel ?? 'Progresso observado'}</span><strong>{completed}/{progress.steps.length} · {percentage}%</strong></div>
      <div className="task-progress-panel__meter" role="progressbar" aria-label="Progresso das tarefas" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percentage}><span style={{ width: `${percentage}%` }} /></div>
    </div>}
    <div className="task-progress-panel__body">
      {!sessionId
        ? <p className="task-progress-panel__empty">Selecione uma sessão para ver o progresso registrado.</p>
        : progress.steps.length === 0
          ? <p className="task-progress-panel__empty">Nenhuma checklist estruturada foi registrada nesta sessão. Estados de execução aparecem conforme o OpenCode os emite.</p>
          : <ol className="task-progress-panel__steps">{progress.steps.map((step, index) => <li className={`task-progress-panel__step task-progress-panel__step--${step.status}`} key={`${index}:${step.content}`}>
            <span className="task-progress-panel__step-icon">{stepIcon(step.status)}</span>
            <div><strong>{step.content}</strong><small>{statusLabel[step.status]}</small>
              {step.subtasks && step.subtasks.length > 0 && <ul>{step.subtasks.map((subtask, subtaskIndex) => <li key={`${subtaskIndex}:${subtask.content}`}><span>{stepIcon(subtask.status)}</span><span>{subtask.content}</span><small>{statusLabel[subtask.status]}</small></li>)}</ul>}
            </div>
          </li>)}</ol>}
    </div>
    {progress.updatedAt && <footer className="task-progress-panel__footer">Atualizado {new Date(progress.updatedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })} · estado derivado de eventos/histórico OpenCode</footer>}
    </>}
  </section>;
}
