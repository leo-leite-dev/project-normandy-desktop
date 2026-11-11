// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { TaskProgressPanel } from './TaskProgressPanel';

afterEach(() => cleanup());

it('mantém inerte o ponto de integração do painel de progresso removido', () => {
  const { container } = render(<TaskProgressPanel
    progress={{ steps: [{ content: 'Checklist real preservada no domínio', status: 'executing' }], since: 1_000, updatedAt: 2_000 }}
    executionStatus="running_tool"
    sessionId="ses_live"
    connection="connected"
  />);
  expect(container.firstChild).toBeNull();
  expect(container.querySelector('[role="progressbar"]')).toBeNull();
  expect(container.textContent).toBe('');
});
