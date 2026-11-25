// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
import { WorkspaceSectionContext } from './WorkspaceSectionContext';
import { workspaceStateStore, type OperationReference, type WorkspaceContext } from '../services/workspace-state';
import type { ChatMessage, SessionActivity } from '../types';
import type { OpenCodePendingForm } from '../services/opencode-forms';

const testMessages: ChatMessage[] = [
  { id: 'assistant-test-1', role: 'assistant', text: 'Resposta fictícia usada somente no teste visual.', time: '12:00' },
];

const panelProps = { messages: testMessages, connection: 'connected' as const, sending: false, canCancel: false, error: null, onSend: vi.fn(), onCancel: vi.fn().mockResolvedValue(undefined), demoLabel: null, openReportOnMount: false, providers: [], selectedModel: null, onSelectModel: vi.fn(), executionLabel: 'Normandy pronta', executionStatus: 'idle' as const, freeMode: false, canPrepareContinuation: false, onPrepareContinuation: vi.fn().mockResolvedValue(false) };

describe('denúncia de resposta de IA', () => {
  beforeAll(() => {
    HTMLDialogElement.prototype.showModal = function showModal() { this.open = true; };
    HTMLDialogElement.prototype.close = function close() { this.open = false; };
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

  it('abre e fecha por teclado sem remover ou alterar mensagens', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    render(<ChatPanel {...panelProps} onSend={onSend} />);

    expect(screen.queryByRole('dialog')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Denunciar esta resposta da IA' }));
    expect(screen.getByRole('dialog', { name: 'Denunciar resposta de IA' })).toBeTruthy();
    expect(screen.getByText(testMessages[0]!.text)).toBeTruthy();

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText(testMessages[0]!.text)).toBeTruthy();
    expect(openUrlMock).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
  });

  it('não abre nem transmite rascunho automaticamente e omite o conteúdo da resposta por padrão', async () => {
    const user = userEvent.setup();
    render(<ChatPanel {...panelProps} />);
    await user.click(screen.getByRole('button', { name: 'Denunciar esta resposta da IA' }));
    await user.type(screen.getByLabelText('Descreva o problema'), 'A resposta contém informação inadequada.');

    expect(openUrlMock).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Abrir e-mail' }));
    await waitFor(() => expect(openUrlMock).toHaveBeenCalledTimes(1));

    const draftUrl = String(openUrlMock.mock.calls[0]?.[0]);
    const draft = decodeURIComponent(draftUrl);
    expect(draftUrl.startsWith('mailto:sillencex@outlook.com?')).toBe(true);
    expect(draft).toContain('A resposta contém informação inadequada.');
    expect(draft).toContain('conteúdo gerado por IA');
    expect(draft).not.toContain(testMessages[0]!.text);
    expect(screen.getByRole('status').textContent).toContain('não recebe confirmação');
  });

  it('só inclui trecho após consentimento explícito e inserção manual', async () => {
    const user = userEvent.setup();
    render(<ChatPanel {...panelProps} />);
    await user.click(screen.getByRole('button', { name: 'Denunciar esta resposta da IA' }));
    await user.type(screen.getByLabelText('Descreva o problema'), 'O trecho é inadequado.');
    await user.click(screen.getByLabelText('Autorizo incluir um trecho da resposta de IA no e-mail.'));

    const excerpt = screen.getByLabelText('Trecho autorizado (cole manualmente; nada é preenchido automaticamente)') as HTMLTextAreaElement;
    expect(excerpt.value).toBe('');
    await user.type(excerpt, 'Somente este trecho foi selecionado pelo usuário.');
    expect(openUrlMock).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Abrir e-mail' }));
    await waitFor(() => expect(openUrlMock).toHaveBeenCalledTimes(1));
    expect(decodeURIComponent(String(openUrlMock.mock.calls[0]?.[0]))).toContain('Somente este trecho foi selecionado pelo usuário.');
  });

  it('oferece copiar o contato se o Windows não abrir um cliente de e-mail', async () => {
    const user = userEvent.setup();
    openUrlMock.mockRejectedValueOnce(new Error('No mail handler'));
    render(<ChatPanel {...panelProps} />);
    await user.click(screen.getByRole('button', { name: 'Denunciar esta resposta da IA' }));
    await user.type(screen.getByLabelText('Descreva o problema'), 'Relato de teste.');
    await user.click(screen.getByRole('button', { name: 'Abrir e-mail' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Não foi possível abrir um aplicativo de e-mail');
    expect(screen.getByText('sillencex@outlook.com')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Copiar contato' }));
    await waitFor(() => expect(writeTextMock).toHaveBeenCalledWith('sillencex@outlook.com'));
    expect(screen.getByRole('status').textContent).toContain('A Normandy não enviou a denúncia');
  });

  it('não invoca APIs Tauri no preview web e informa a dependência da janela nativa', async () => {
    const user = userEvent.setup();
    isTauriMock.mockReturnValue(false);
    const browserClipboard = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: browserClipboard } });
    render(<ChatPanel messages={testMessages} connection="web_preview" sending={false} canCancel={false} error={null} onSend={vi.fn()} onCancel={vi.fn().mockResolvedValue(undefined)} demoLabel="PRÉVIA ISOLADA: mensagem fictícia" openReportOnMount={false} providers={[]} selectedModel={null} onSelectModel={vi.fn()} executionLabel="Prévia" executionStatus="idle" freeMode={false} canPrepareContinuation={false} onPrepareContinuation={vi.fn().mockResolvedValue(false)} />);

    expect(screen.getByText('PRÉVIA ISOLADA: mensagem fictícia')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Denunciar esta resposta da IA' }));
    await user.type(screen.getByLabelText('Descreva o problema'), 'Relato de prévia.');
    await user.click(screen.getByRole('button', { name: 'Abrir e-mail' }));
    expect((await screen.findByRole('alert')).textContent).toContain('requer a janela nativa');
    expect(openUrlMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Copiar contato' }));
    await waitFor(() => expect(browserClipboard).toHaveBeenCalledWith('sillencex@outlook.com'));
  });

  it('renderiza Markdown completo e copia o relatório final sem truncar', async () => {
    const user = userEvent.setup();
    const report = '# Relatório final\n\n- Alterado `src/App.tsx`\n- Vitest aprovado\n\n```ts\nconst concluido = true;\n```';
    render(<ChatPanel {...panelProps} messages={[{ id: 'final-report', role: 'assistant', text: report, time: '12:01', final: true }]} />);
    expect(screen.getByRole('heading', { name: 'Relatório final' })).toBeTruthy();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByText('const concluido = true;')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Copiar relatório completo' }));
    await waitFor(() => expect(writeTextMock).toHaveBeenCalledWith(report));
    expect(screen.getByRole('button', { name: 'Relatório copiado' })).toBeTruthy();
  });

  it('mostra cancelamento somente durante execução e aciona a sessão ativa', async () => {
    const onCancel = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<ChatPanel {...panelProps} sending canCancel onCancel={onCancel} executionLabel="Executando ferramenta" executionStatus="testing" />);
    await user.click(screen.getByRole('button', { name: 'Cancelar execução' }));
    expect(onCancel).toHaveBeenCalledOnce();
    expect(screen.getAllByText('Executando ferramenta').length).toBeGreaterThan(0);
  });

  it('recalcula o workspace após hidratação e mostra cancelar para a sessão ativa', async () => {
    const onCancel = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    const projectA: WorkspaceContext = {
      instance: 'project', projectId: 'project-a', worktreeId: 'worktree-a', directory: 'C:/repo-a',
    };
    const projectB: WorkspaceContext = {
      instance: 'project', projectId: 'project-b', worktreeId: 'worktree-b', directory: 'C:/repo-b',
    };
    const operationB: OperationReference = {
      operationId: 'operation-b', instanceId: 'instance-b', kind: 'chat', requestId: 'request-b',
      projectId: projectB.projectId, worktreeId: projectB.worktreeId, sessionId: 'session-b',
      instance: 'project', directory: projectB.directory, providerId: null, modelId: null, variant: null,
      agentId: null, status: 'running', monitoringReady: true, progress: null, lastEventTimestamp: null,
      startedAt: 1, finishedAt: null, error: null, result: null,
    };
    const sectionContext = {
      section: 'chat' as const, mirror: null, portraitUrl: null, mirrorLoading: false, mirrorError: null,
      personalConnection: 'disconnected' as const, navigate: vi.fn(), refreshMirror: vi.fn(), openMirrorControls: vi.fn(),
    };
    const props = {
      ...panelProps, messages: [], sending: false, canCancel: false, onCancel,
      activeSessionId: 'session-a', assetDirectory: projectA.directory,
    };
    const view = render(<WorkspaceSectionContext.Provider value={sectionContext}><ChatPanel {...props} /></WorkspaceSectionContext.Provider>);

    workspaceStateStore.patchSession(projectA, 'session-a', {
      sending: true, canCancel: true, executionStatus: 'running',
    });
    workspaceStateStore.upsertOperation(projectB, operationB);
    view.rerender(<WorkspaceSectionContext.Provider value={{ ...sectionContext, workspaceContext: projectA }}><ChatPanel {...props} /></WorkspaceSectionContext.Provider>);

    const cancel = screen.getByRole('button', { name: 'Cancelar execução' });
    expect((cancel as HTMLButtonElement).disabled).toBe(false);
    await user.click(cancel);
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('mostra o indicador animado e a última ação observável da ferramenta no chat', () => {
    const { container } = render(<ChatPanel {...panelProps} sending executionLabel="Executando ferramenta" executionStatus="running_tool" currentActivity={{
      id: 'tool:edit-header', sessionId: 'ses_current', kind: 'tool', title: 'Editando cabeçalho', status: 'running', timestamp: 1_000, filePath: 'src/Header.tsx', tool: 'edit',
    }} />);

    expect(screen.getByRole('status').textContent).toContain('Editando cabeçalho');
    expect(screen.getByText('src/Header.tsx')).toBeTruthy();
    expect(container.querySelector('.typing .spin')).toBeTruthy();
    expect(screen.getByText('Executando ferramenta')).toBeTruthy();
  });
});

describe('perguntas do agente no chat', () => {
  it('exibe pergunta/opções e preserva a resposta no rascunho ao cancelar a execução', async () => {
    const onCancel = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    const activity: SessionActivity = {
      id: 'tool:question_fixture', sessionId: 'ses_question_fixture', kind: 'tool',
      title: 'Pergunta do agente', status: 'running', timestamp: Date.now(), tool: 'question',
      detail: JSON.stringify({ questions: [{ header: 'Layout', question: 'Qual opção prefere?', options: [{ label: 'Compacta', description: 'Menos espaço' }, { label: 'Ampla' }] }] }),
    };
    render(<ChatPanel {...panelProps} messages={[]} sending canCancel onCancel={onCancel} currentActivity={activity} activeSessionId={activity.sessionId} executionStatus="running_tool" />);

    expect(screen.getByText('Qual opção prefere?')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /Compacta/ }));
    const answer = screen.getByRole('textbox', { name: 'Sua resposta' }) as HTMLTextAreaElement;
    expect(answer.value).toContain('Compacta');
    await user.type(answer, ' — com navegação lateral');
    await user.click(screen.getByRole('button', { name: 'Cancelar execução para liberar a resposta' }));

    expect(onCancel).toHaveBeenCalledOnce();
    expect(screen.getByText(/resposta permanece no rascunho/)).toBeTruthy();
    expect((screen.getByRole('textbox', { name: /Mensagem/ }) as HTMLTextAreaElement).value).toContain('Compacta');
  });

  it('responde ao form pela ação dedicada sem reenviar mensagem ao chat', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    const onReplyToQuestionForm = vi.fn().mockResolvedValue(undefined);
    const pendingForm: OpenCodePendingForm = {
      id: 'frm_chat_test', sessionID: 'ses_question_fixture', title: 'Escolha de navegação', state: 'pending',
      fields: [{ key: 'layout', type: 'string', title: 'Qual layout?', required: true, options: [{ value: 'compact', label: 'Compacta' }, { value: 'wide', label: 'Ampla' }] }],
    };
    render(<ChatPanel {...panelProps} messages={[]} sending pendingQuestionForms={[pendingForm]} onSend={onSend} onReplyToQuestionForm={onReplyToQuestionForm} activeSessionId={pendingForm.sessionID} executionStatus="awaiting_input" />);

    expect(screen.getByText('Escolha de navegação')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Compacta' }));
    await user.click(screen.getByRole('button', { name: 'Responder e continuar' }));
    expect(onReplyToQuestionForm).toHaveBeenCalledWith(pendingForm, { layout: 'compact' });
    expect(onSend).not.toHaveBeenCalled();
  });
});
