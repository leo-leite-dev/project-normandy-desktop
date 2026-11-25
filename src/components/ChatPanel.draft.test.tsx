// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { openUrlMock, writeTextMock, isTauriMock, invokeMock } = vi.hoisted(() => ({
  openUrlMock: vi.fn<(...args: unknown[]) => Promise<void>>(),
  writeTextMock: vi.fn<(...args: unknown[]) => Promise<void>>(),
  isTauriMock: vi.fn<() => boolean>(),
  invokeMock: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
}));

vi.mock('@tauri-apps/api/core', () => ({ isTauri: isTauriMock, invoke: invokeMock }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: openUrlMock }));
vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({ writeText: writeTextMock }));

import { ChatPanel } from './ChatPanel';
import { workspaceStateStore, type WorkspaceContext } from '../services/workspace-state';
import type { ChatMessage } from '../types';

const testMessages: ChatMessage[] = [
  { id: 'assistant-draft-1', role: 'assistant', text: 'Resposta fictícia usada somente no teste de rascunho.', time: '12:00' },
];

const panelProps = {
  messages: testMessages, connection: 'connected' as const, sending: false, canCancel: false, error: null,
  onSend: vi.fn(), onCancel: vi.fn().mockResolvedValue(undefined), demoLabel: null, openReportOnMount: false,
  providers: [], selectedModel: null, onSelectModel: vi.fn(), executionLabel: 'Normandy pronta',
  executionStatus: 'idle' as const, freeMode: false, canPrepareContinuation: false,
  onPrepareContinuation: vi.fn().mockResolvedValue(false),
};

const context: WorkspaceContext = {
  instance: 'project', projectId: 'project-draft', worktreeId: 'worktree-draft', directory: 'C:/repo-draft',
};

function composerInput(): HTMLTextAreaElement {
  return screen.getByRole('textbox', { name: 'Mensagem' }) as HTMLTextAreaElement;
}

function storedDraft(sessionId: string): string | undefined {
  return workspaceStateStore.get(context).sessionStates[sessionId]?.draft;
}

describe('isolamento de rascunhos por escopo no ChatPanel', () => {
  beforeAll(() => {
    HTMLElement.prototype.scrollTo = vi.fn();
  });

  beforeEach(() => {
    workspaceStateStore.reset();
    openUrlMock.mockReset().mockResolvedValue(undefined);
    writeTextMock.mockReset().mockResolvedValue(undefined);
    isTauriMock.mockReset().mockReturnValue(true);
    invokeMock.mockReset().mockResolvedValue([]);
  });

  afterEach(() => { cleanup(); workspaceStateStore.reset(); });

  it('persiste o rascunho editado na sessão real quando não há chave isolada', async () => {
    const user = userEvent.setup();
    render(<ChatPanel {...panelProps} activeSessionId="ses-real" workspaceContextOverride={context} />);

    await user.type(composerInput(), 'RASCUNHO_DO_CARD');

    await waitFor(() => expect(storedDraft('ses-real')).toBe('RASCUNHO_DO_CARD'));
  });

  it('não regrava o rascunho persistido quando apenas a identidade do contexto muda', async () => {
    const user = userEvent.setup();
    const view = render(<ChatPanel {...panelProps} activeSessionId="ses-identidade" workspaceContextOverride={context} />);

    await user.type(composerInput(), 'RASCUNHO_LOCAL');
    await waitFor(() => expect(storedDraft('ses-identidade')).toBe('RASCUNHO_LOCAL'));

    workspaceStateStore.patchSession(context, 'ses-identidade', { draft: 'RASCUNHO_EXTERNO' });
    view.rerender(
      <ChatPanel
        {...panelProps}
        activeSessionId="ses-identidade"
        workspaceContextOverride={{ ...context }}
      />,
    );

    await waitFor(() => expect(storedDraft('ses-identidade')).toBe('RASCUNHO_EXTERNO'));
    expect(composerInput().value).toBe('RASCUNHO_LOCAL');
  });

  it('grava o rascunho apenas na chave isolada e não toca a sessão real', async () => {
    const user = userEvent.setup();
    render(
      <ChatPanel
        {...panelProps}
        activeSessionId="ses-real"
        draftStoreSessionKey="app-shell:ses-real"
        workspaceContextOverride={context}
      />,
    );

    await user.type(composerInput(), 'TEXTO_DO_PAINEL_OCULTO');

    await waitFor(() => expect(storedDraft('app-shell:ses-real')).toBe('TEXTO_DO_PAINEL_OCULTO'));
    expect(storedDraft('ses-real')).toBeUndefined();
  });

  it('carrega o rascunho da chave isolada em vez da sessão real', () => {
    workspaceStateStore.patchSession(context, 'ses-real', { draft: 'DA_SESSAO_REAL' });
    workspaceStateStore.patchSession(context, 'app-shell:ses-real', { draft: 'DA_CHAVE_ISOLADA' });

    render(
      <ChatPanel
        {...panelProps}
        activeSessionId="ses-real"
        draftStoreSessionKey="app-shell:ses-real"
        workspaceContextOverride={context}
      />,
    );

    expect(composerInput().value).toBe('DA_CHAVE_ISOLADA');
  });
});
