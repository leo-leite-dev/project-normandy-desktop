import { Check, ChevronDown, Circle, CircleDashed, CircleX, LoaderCircle, ListTodo } from 'lucide-react';
import { useContext, useState } from 'react';
import type { ConnectionState, SessionExecutionStatus, TaskProgressSnapshot, TaskProgressStatus } from '../types';
import { executionStatusLabel } from '../services/opencode-events';
import { ActivityTaskLabelContext } from './ActivityPanel';
import { ExecutionPresentationContext, WorkspaceSectionContext } from './WorkspaceSectionContext';
import { MAX_AUTOMATIC_CONTINUATION_TURNS, readTaskContinuationAuthorization, TASK_CONTINUATION_AUTHORIZATION_EVENT, taskContinuationBlocked, type TaskContinuationScope } from '../services/task-continuation';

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
  const taskContinuationPreview = import.meta.env.DEV && new URLSearchParams(window.location.search).get('visual-test') === 'task-continuation';
  const contextualTaskLabel = useContext(ActivityTaskLabelContext);
  const executionPresentation = useContext(ExecutionPresentationContext);
  const workspaceSection = useContext(WorkspaceSectionContext);
  const [, setAuthorizationRevision] = useState(0);
  const displayedStatus = executionPresentation.status ?? executionStatus;
  const completed = progress.steps.filter((step) => step.status === 'completed').length;
  const percentage = progress.steps.length > 0 ? Math.round(completed / progress.steps.length * 100) : null;
  const sourceLabel = progress.source === 'todowrite' || progress.source === 'todowrite_draft'
    ? 'Checklist reportada pelo OpenCode'
      : progress.source === 'message' ? 'Plano extraído da solicitação'
      : progress.source === 'combined' ? 'Plano reconciliado com eventos OpenCode'
        : progress.source === 'generic' ? 'Acompanhamento da execução' : null;
  const taskId = progress.taskId ?? progress.requestId;
  const workspace = workspaceSection?.workspaceContext;
  const continuationScope: TaskContinuationScope | null = taskId && sessionId && workspace
    ? { instance: workspace.instance, projectId: workspace.projectId, worktreeId: workspace.worktreeId, sessionId, taskId }
    : null;
  const continuationAuthorization = continuationScope ? readTaskContinuationAuthorization(continuationScope) : null;
  const taskIncomplete = progress.steps.some((step) => step.status !== 'completed'
    || Boolean(step.subtasks?.some((subtask) => subtask.status !== 'completed')));
  const continuationBlocked = taskContinuationBlocked(progress.steps)
    || Boolean(progress.terminalOutcome && !['succeeded', 'failed'].includes(progress.terminalOutcome));
  const displayedStatusLabel = displayedStatus === 'completed' && taskIncomplete
    ? 'Turno encerrado · tarefa incompleta'
    : executionStatusLabel(displayedStatus);

  function toggleAutomaticContinuation(): void {
    if (!continuationScope || !taskId || !sessionId) return;
    window.dispatchEvent(new CustomEvent(TASK_CONTINUATION_AUTHORIZATION_EVENT, {
      detail: { sessionId, taskId, enabled: continuationAuthorization === null },
    }));
    setAuthorizationRevision((revision) => revision + 1);
  }

  return <section className="panel task-progress-panel" aria-label="Tarefas">
    <header className="task-progress-panel__header">
      <div><h2><ListTodo size={15} /> Tasks</h2>{sessionId && (taskLabel ?? contextualTaskLabel) && <small title={taskLabel ?? contextualTaskLabel ?? undefined}>{taskLabel ?? contextualTaskLabel}</small>}</div>
      <span className={`task-progress-panel__state task-progress-panel__state--${displayedStatus}`} role="status">
        {displayedStatus === 'running' || displayedStatus === 'running_tool' || displayedStatus === 'testing' || displayedStatus === 'processing'
          ? <LoaderCircle size={11} className="spin" /> : <i />}
        {connection === 'connected' || connection === 'web_preview' ? displayedStatusLabel : 'OpenCode desconectado'}
      </span>
      <button type="button" className="panel-collapse-button" aria-expanded={!collapsed} aria-label={collapsed ? 'Expandir Tasks' : 'Minimizar Tasks'} onClick={() => setCollapsed((value) => !value)}><ChevronDown size={14} /></button>
    </header>
    {!collapsed && <>
    {percentage !== null && <div className="task-progress-panel__progress">
      <div><span>{sourceLabel ?? 'Progresso observado'}</span><strong>{completed}/{progress.steps.length} · {percentage}%</strong></div>
      <div className="task-progress-panel__meter" role="progressbar" aria-label="Progresso das tarefas" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percentage}><span style={{ width: `${percentage}%` }} /></div>
    </div>}
    <div className="task-progress-panel__body">
      {taskContinuationPreview && <p className="task-progress-panel__preview-note">PRÉVIA VISUAL — checklist e checkpoint sintéticos; nenhuma execução OpenCode foi realizada.</p>}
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
    {progress.steps.length > 0 && taskIncomplete && <div className="task-progress-panel__continuation">
      <p>{continuationBlocked
        ? 'Continuação automática bloqueada: a etapa está interrompida, cancelada, não confirmada ou ainda em execução. O checkpoint permanece disponível.'
        : continuationAuthorization
          ? `Continuação automática autorizada · ${Math.max(0, continuationAuthorization.maxTurns - continuationAuthorization.terminalRequestIds.length)} de ${MAX_AUTOMATIC_CONTINUATION_TURNS} turnos restantes.`
          : 'A tarefa está incompleta. Autorize até três continuações automáticas para esta sessão e worktree.'}</p>
      {continuationScope && (continuationAuthorization || !continuationBlocked)
        && <button type="button" className="secondary-button" onClick={toggleAutomaticContinuation}>
          {continuationAuthorization ? 'Desativar continuação automática' : 'Autorizar até 3 continuações'}
        </button>}
    </div>}
    </>}
  </section>;
}
