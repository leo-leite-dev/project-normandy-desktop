// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { TaskProgressPanel } from './TaskProgressPanel';
import { ExecutionPresentationContext, WorkspaceSectionContext } from './WorkspaceSectionContext';
import { TASK_CONTINUATION_AUTHORIZATION_EVENT } from '../services/task-continuation';

afterEach(() => cleanup());

it('apresenta progresso estruturado real da sessão sem inventar tarefas', () => {
  render(<TaskProgressPanel
    progress={{ steps: [
      { content: 'Dependências instaladas', status: 'completed' },
      { content: 'Implementar a página de login', status: 'executing' },
    ], since: 1_000, updatedAt: 2_000, source: 'todowrite' }}
    executionStatus="running_tool"
    sessionId="ses_live"
    connection="connected"
  />);
  expect(screen.getByRole('heading', { name: 'Tasks' })).toBeTruthy();
  expect(screen.getByText('Dependências instaladas')).toBeTruthy();
  expect(screen.getByText('Implementar a página de login')).toBeTruthy();
  expect(screen.getByRole('progressbar', { name: 'Progresso das tarefas' }).getAttribute('aria-valuenow')).toBe('50');
  expect(screen.queryByText(/tarefa fictícia/i)).toBeNull();
});

it('prefere o terminal confirmado pelo coordenador ao status local atrasado', () => {
  render(<ExecutionPresentationContext.Provider value={{ status: 'completed', error: null }}>
    <TaskProgressPanel
      progress={{ steps: [], since: 0, updatedAt: null }}
      executionStatus="failed"
      sessionId="ses_confirmed"
      connection="connected"
    />
  </ExecutionPresentationContext.Provider>);

  expect(screen.getByRole('status').textContent).toContain('Tarefa concluída');
  expect(screen.getByRole('status').textContent).not.toContain('Falha na execução');
});

it('distingue turno encerrado de tarefa incompleta', () => {
  render(<ExecutionPresentationContext.Provider value={{ status: 'completed', error: null }}>
    <TaskProgressPanel
      progress={{ taskId: 'task-a', steps: [{ content: 'Testes direcionados', status: 'pending' }], since: 1_000, updatedAt: 2_000, terminalOutcome: 'succeeded' }}
      executionStatus="completed" sessionId="ses_a" connection="connected"
    />
  </ExecutionPresentationContext.Provider>);
  expect(screen.getByRole('status').textContent).toContain('Turno encerrado · tarefa incompleta');
});

it('emite autorização de continuação vinculada à sessão, projeto e worktree visíveis', () => {
  let detail: unknown;
  const listener = (event: Event) => { detail = (event as CustomEvent).detail; };
  window.addEventListener(TASK_CONTINUATION_AUTHORIZATION_EVENT, listener);
  render(<WorkspaceSectionContext.Provider value={{
    section: 'chat', workspaceContext: { instance: 'project', projectId: 'project-a', worktreeId: 'tree-a', directory: 'C:\\project-a' },
    mirror: null, portraitUrl: null, mirrorLoading: false, mirrorError: null, personalConnection: 'disconnected',
    navigate: () => undefined, refreshMirror: () => undefined, openMirrorControls: () => undefined,
  }}>
    <TaskProgressPanel progress={{ taskId: 'task-a', steps: [{ content: 'Concluir', status: 'pending' }], since: 1_000, updatedAt: 2_000 }}
      executionStatus="completed" sessionId="ses-a" connection="connected" />
  </WorkspaceSectionContext.Provider>);
  fireEvent.click(screen.getByRole('button', { name: 'Autorizar até 3 continuações' }));
  expect(detail).toEqual({ sessionId: 'ses-a', taskId: 'task-a', enabled: true });
  window.removeEventListener(TASK_CONTINUATION_AUTHORIZATION_EVENT, listener);
});
