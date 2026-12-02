// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { markdownRender } = vi.hoisted(() => ({
  markdownRender: vi.fn(),
}));

vi.mock('react-markdown', () => ({
  default: ({ children }: { children: string }) => {
    markdownRender(children);
    return <div>{children}</div>;
  },
}));
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false, invoke: vi.fn() }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }));
vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({ writeText: vi.fn() }));

import { ChatPanel } from './ChatPanel';

const history = Array.from({ length: 40 }, (_, index) => ({
  id: `history-${index}`,
  role: index % 2 ? 'assistant' as const : 'user' as const,
  text: `Mensagem histórica ${index} **com markdown**`,
  time: '12:00',
}));

const props = {
  messages: history,
  connection: 'connected' as const,
  sending: false,
  canCancel: false,
  error: null,
  onSend: vi.fn().mockResolvedValue(true),
  onCancel: vi.fn().mockResolvedValue(undefined),
  demoLabel: null,
  openReportOnMount: false,
  providers: [],
  selectedModel: null,
  onSelectModel: vi.fn(),
  executionLabel: 'Normandy pronta',
  executionStatus: 'idle' as const,
  freeMode: false,
  canPrepareContinuation: false,
  onPrepareContinuation: vi.fn().mockResolvedValue(false),
};

describe('desempenho do compositor com histórico estável', () => {
  beforeEach(() => {
    markdownRender.mockClear();
    HTMLElement.prototype.scrollTo = vi.fn();
  });
  afterEach(() => cleanup());

  it('não reprocessa o histórico Markdown ao digitar no rascunho', async () => {
    const user = userEvent.setup();
    const view = render(<ChatPanel {...props} />);
    markdownRender.mockClear();

    await user.type(screen.getByRole('textbox', { name: 'Mensagem' }), 'a');

    expect(markdownRender).not.toHaveBeenCalled();

    view.rerender(<ChatPanel {...props} messages={[
      { ...history[0]!, text: 'Resposta que avançou no streaming' },
      ...history.slice(1),
    ]} />);
    expect(markdownRender).toHaveBeenCalledTimes(1);
  });

  it('não reprocessa mensagens inalteradas quando o contexto do card muda', () => {
    const view = render(<ChatPanel {...props} assetDirectory="C:/repo-a" />);
    markdownRender.mockClear();

    view.rerender(<ChatPanel {...props} assetDirectory="C:/repo-b" />);

    expect(markdownRender).not.toHaveBeenCalled();
  });
});
