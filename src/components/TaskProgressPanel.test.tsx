// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { TaskProgressPanel } from './TaskProgressPanel';
import { ExecutionPresentationContext } from './WorkspaceSectionContext';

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
