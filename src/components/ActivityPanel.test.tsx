// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ActivityPanel, ActivityTaskLabelContext } from './ActivityPanel';
import { TaskOperationNavigationContext, WorkspaceSectionContext } from './WorkspaceSectionContext';
import type { SessionActivity, SessionExecutionStatus } from '../types';
import type { OperationReference } from '../services/workspace-state';
import { taskConclusionsFromHistory } from '../services/task-conclusions';
import { ACTIVITY_STREAM_RECONNECT_EVENT, type ActivityStreamReconnectRequest } from '../services/opencode';

const pendingPermission: SessionActivity = {
  id: 'permission:per_fixture',
  sessionId: 'ses_fixture',
  kind: 'permission',
  title: 'Aguardando autorização',
  status: 'awaiting_authorization',
  timestamp: 1_700_000_000_000,
  permissionId: 'per_fixture',
  permission: 'shell',
  patterns: ['npm run typecheck'],
};

describe('painel de atividades reais', () => {
  afterEach(() => cleanup());

  const chatWorkspaceContext = {
    section: 'chat' as const,
    mirror: null,
    portraitUrl: null,
    mirrorLoading: false,
    mirrorError: null,
    personalConnection: 'connected' as const,
    navigate: vi.fn(),
    refreshMirror: vi.fn(),
    openMirrorControls: vi.fn(),
  };

  function dashboardPanel(sessionId: string, activities: SessionActivity[], status: SessionExecutionStatus) {
    return <WorkspaceSectionContext.Provider value={chatWorkspaceContext}>
      <TaskOperationNavigationContext.Provider value={{ operations: [], selectedOperationId: null, onSelectOperation: vi.fn() }}>
      <div className="workspace workspace--dashboard">
        <ActivityPanel activities={activities} conclusions={[]} status={status} activeSessionId={sessionId}
          permissionBusyId={null} onPermissionResponse={vi.fn()} connection="connected"
          streamConnection="connected" lastEvent={null} technicalError={null} />
      </div>
      </TaskOperationNavigationContext.Provider>
    </WorkspaceSectionContext.Provider>;
  }

  it('shows one selectable work tab per active operation beside Logs / Terminal', () => {
    const first: OperationReference = {
      operationId: 'operation-a', instanceId: 'instance-a', kind: 'chat', requestId: 'request-a',
      projectId: 'project-a', worktreeId: 'tree-a', sessionId: 'session-a', instance: 'project', directory: 'C:\\Projects\\A',
      providerId: null, modelId: null, variant: null, agentId: null, status: 'running', monitoringReady: true,
      progress: null, lastEventTimestamp: null, startedAt: 1, finishedAt: null, error: null, result: null,
    };
    const second: OperationReference = {
      ...first, operationId: 'operation-b', projectId: 'project-b', worktreeId: 'tree-b', sessionId: 'session-b',
      directory: 'C:\\Projects\\B', startedAt: 2,
    };
    const onSelectOperation = vi.fn();
    render(<WorkspaceSectionContext.Provider value={chatWorkspaceContext}>
      <TaskOperationNavigationContext.Provider value={{ operations: [first, second], selectedOperationId: 'operation-a', onSelectOperation }}>
        <ActivityPanel activities={[]} conclusions={[]} status="running" activeSessionId="session-a" permissionBusyId={null}
          onPermissionResponse={vi.fn()} connection="connected" streamConnection="connected" lastEvent={null} technicalError={null} />
      </TaskOperationNavigationContext.Provider>
    </WorkspaceSectionContext.Provider>);

    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(2);
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true');
    expect(tabs[1]?.getAttribute('aria-selected')).toBe('false');
    fireEvent.click(tabs[1]!);
    expect(onSelectOperation).toHaveBeenCalledWith('operation-b');
  });

  it('recolhe só a apresentação, mantém o estado atual e recebe atualizações ao trocar de sessão', () => {
    const nextActivity: SessionActivity = {
      ...pendingPermission, id: 'tool:session_b', sessionId: 'ses_session_b', title: 'Operação da sessão B',
      status: 'running', permissionId: undefined, permission: undefined, patterns: [],
    };
    const view = render(dashboardPanel('ses_fixture', [pendingPermission], 'awaiting_authorization'));
    const workspace = view.container.querySelector('.workspace--dashboard') as HTMLElement;
    fireEvent.click(screen.getByRole('button', { name: 'Recolher Logs / Terminal' }));

    expect(screen.getByRole('button', { name: 'Expandir Logs / Terminal' }).getAttribute('aria-expanded')).toBe('false');
    expect(view.container.querySelector('.activity-panel__dashboard-heading .activity-live')?.textContent).toContain('Aguardando autorização');
    expect((view.container.querySelector('.activity-panel__expanded-content') as HTMLElement).hidden).toBe(true);
    expect(view.container.querySelector('.activity-item__summary strong')?.textContent).toBe('Aguardando autorização');
    expect(workspace.style.getPropertyValue('--chat-dashboard-logs-row-height')).toBe('auto');
    expect(workspace.classList.contains('workspace--dashboard-logs-collapsed')).toBe(true);

    view.rerender(dashboardPanel('ses_session_b', [nextActivity], 'running_tool'));
    expect(screen.getByRole('button', { name: 'Expandir Logs / Terminal' }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByText('Executando ferramenta')).toBeTruthy();
    expect(view.container.querySelector('.activity-item__summary strong')?.textContent).toBe('Operação da sessão B');
    view.rerender(dashboardPanel('ses_fixture', [pendingPermission], 'awaiting_authorization'));
    expect(screen.getByRole('button', { name: 'Expandir Logs / Terminal' })).toBeTruthy();
  });

  it('prioriza a pergunta Forms no mobile sem impedir a expansão manual dos logs', () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 430 });
    try {
      const question: SessionActivity = {
        id: 'form:frm_mobile', sessionId: 'ses_fixture', kind: 'tool', title: 'Pergunta pendente',
        status: 'waiting', timestamp: 1_700_000_000_000, tool: 'question', formId: 'frm_mobile',
      };
      const view = render(dashboardPanel('ses_fixture', [question], 'awaiting_input'));
      const workspace = view.container.querySelector('.workspace--dashboard') as HTMLElement;

      expect(screen.getByRole('button', { name: 'Expandir Logs / Terminal' }).getAttribute('aria-expanded')).toBe('false');
      expect(workspace.classList.contains('workspace--dashboard-logs-collapsed')).toBe(true);

      fireEvent.click(screen.getByRole('button', { name: 'Expandir Logs / Terminal' }));
      expect(screen.getByRole('button', { name: 'Recolher Logs / Terminal' }).getAttribute('aria-expanded')).toBe('true');
      view.unmount();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
    }
  });

  it('redimensiona pela alça acessível e mantém a altura ao alternar sessões e recolher', () => {
    const view = render(dashboardPanel('ses_fixture', [], 'idle'));
    const workspace = view.container.querySelector('.workspace--dashboard') as HTMLElement;
    const handle = screen.getByRole('separator', { name: 'Redimensionar altura de Logs / Terminal' });
    const initialHeight = Number(handle.getAttribute('aria-valuenow'));
    fireEvent.keyDown(handle, { key: 'ArrowDown' });
    const resizedHeight = Number(screen.getByRole('separator', { name: 'Redimensionar altura de Logs / Terminal' }).getAttribute('aria-valuenow'));
    expect(resizedHeight).toBeLessThan(initialHeight);
    expect(workspace.style.getPropertyValue('--chat-dashboard-logs-row-height')).toBe(`${resizedHeight}px`);
    const resizeHandle = screen.getByRole('separator', { name: 'Redimensionar altura de Logs / Terminal' });
    const pointerEvent = (type: string, clientY: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperties(event, { pointerId: { value: 7 }, clientY: { value: clientY } });
      return event;
    };
    fireEvent(resizeHandle, pointerEvent('pointerdown', 200));
    fireEvent(window, pointerEvent('pointermove', 180));
    fireEvent(window, pointerEvent('pointerup', 180));
    const draggedHeight = Number(screen.getByRole('separator', { name: 'Redimensionar altura de Logs / Terminal' }).getAttribute('aria-valuenow'));
    expect(draggedHeight).toBeGreaterThan(resizedHeight);

    view.rerender(dashboardPanel('ses_session_b', [], 'idle'));
    expect(screen.getByRole('separator', { name: 'Redimensionar altura de Logs / Terminal' }).getAttribute('aria-valuenow')).toBe(String(draggedHeight));
    fireEvent.click(screen.getByRole('button', { name: 'Recolher Logs / Terminal' }));
    expect(workspace.style.getPropertyValue('--chat-dashboard-logs-row-height')).toBe('auto');
    fireEvent.click(screen.getByRole('button', { name: 'Expandir Logs / Terminal' }));
    expect(workspace.style.getPropertyValue('--chat-dashboard-logs-row-height')).toBe(`${draggedHeight}px`);
    expect(workspace.classList.contains('workspace--dashboard-logs-collapsed')).toBe(false);
  });

  it('limita o resize à altura disponível em janelas baixas', () => {
    const originalWidth = window.innerWidth;
    const originalHeight = window.innerHeight;
    try {
      for (const [width, expectedMax] of [[1480, 177], [900, 152]] as const) {
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
        Object.defineProperty(window, 'innerHeight', { configurable: true, value: 600 });
        const view = render(dashboardPanel('ses_fixture', [], 'idle'));
        const workspace = view.container.querySelector('.workspace--dashboard') as HTMLElement;
        Object.defineProperty(workspace, 'clientHeight', { configurable: true, value: 532 });
        workspace.style.padding = '10px';
        workspace.style.rowGap = '10px';
        const handle = screen.getByRole('separator', { name: 'Redimensionar altura de Logs / Terminal' });
        fireEvent.keyDown(handle, { key: 'ArrowUp' });
        const resizedHandle = screen.getByRole('separator', { name: 'Redimensionar altura de Logs / Terminal' });
        const maxHeight = Number(resizedHandle.getAttribute('aria-valuemax'));
        expect(maxHeight).toBe(expectedMax);
        expect(Number(resizedHandle.getAttribute('aria-valuenow'))).toBe(maxHeight);
        expect(workspace.style.getPropertyValue('--chat-dashboard-logs-row-height')).toBe(`${maxHeight}px`);
        view.unmount();
      }
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalHeight });
    }
  });

  it('expande detalhes de autorização e envia escolha explícita uma vez', async () => {
    const onPermissionResponse = vi.fn().mockResolvedValue(undefined);
    render(<ActivityPanel activities={[pendingPermission]} conclusions={[]} status="awaiting_authorization" activeSessionId="ses_fixture" permissionBusyId={null} onPermissionResponse={onPermissionResponse} connection="connected" streamConnection="connected" lastEvent={{ eventType: 'session.tool.called', timestamp: 1_700_000_001_000 }} technicalError={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Detalhes da atividade Aguardando autorização' }));
    expect(screen.getByText('npm run typecheck')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Aprovar uma vez' }));
    await waitFor(() => expect(onPermissionResponse).toHaveBeenCalledWith('per_fixture', 'once'));
  });

  it('exibe os argumentos da ferramenta question e explica a limitação do OpenCode sem aprovar nada', () => {
    const question: SessionActivity = {
      id: 'tool:call_question', sessionId: 'ses_question', kind: 'tool',
      title: 'Pergunta do agente · ferramenta iniciada', status: 'running', timestamp: 1_700_000_000_000,
      tool: 'question', detail: '{\n  "questions": [{ "question": "Qual tela prefere?", "options": [{ "label": "Compacta" }, { "label": "Ampla" }] }]\n}',
    };
    render(<ActivityPanel activities={[question]} conclusions={[]} status="running_tool" activeSessionId="ses_question" permissionBusyId={null} onPermissionResponse={vi.fn()} connection="connected" streamConnection="connected" lastEvent={null} technicalError={null} />);
    expect(screen.getByText(/não possui um formulário Forms associado/)).toBeTruthy();
    expect(screen.getByText(/Qual tela prefere\?/)).toBeTruthy();
    expect(screen.getByText(/Compacta/)).toBeTruthy();
    expect(screen.getByText(/Ampla/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Responder pergunta/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Aprovar uma vez' })).toBeNull();
  });

  it('mostra conteúdo e opções recebidos da ferramenta question sem apresentar resposta não suportada', () => {
    const question: SessionActivity = {
      id: 'tool:call_question', sessionId: 'ses_question', kind: 'tool',
      title: 'Pergunta do agente · ferramenta iniciada', status: 'running', timestamp: 1_700_000_000_000,
      tool: 'question', detail: '{\n  "questions": [{ "question": "Qual tela prefere?", "options": [{ "label": "Compacta" }, { "label": "Ampla" }] }]\n}',
    };
    render(<ActivityPanel activities={[question]} conclusions={[]} status="running_tool" activeSessionId="ses_question" permissionBusyId={null} onPermissionResponse={vi.fn()} connection="connected" streamConnection="connected" lastEvent={null} technicalError={null} />);

    expect(screen.getByText(/não possui um formulário Forms associado/)).toBeTruthy();
    expect(screen.getByText(/Qual tela prefere\?/)).toBeTruthy();
    expect(screen.getByText(/Compacta/)).toBeTruthy();
    expect(screen.getByText(/Ampla/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Responder pergunta/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Aprovar uma vez' })).toBeNull();
  });

  it('mostra vazio quando não há sessão e nunca cria atividade fictícia', () => {
    const { container } = render(<ActivityPanel activities={[]} conclusions={[]} status="idle" activeSessionId={null} permissionBusyId={null} onPermissionResponse={vi.fn()} connection="disconnected" streamConnection="unknown" lastEvent={null} technicalError={null} />);
    expect(screen.getByText('Aguardando sessão')).toBeTruthy();
    expect(container.querySelectorAll('li')).toHaveLength(0);
  });

  it('exibe lixeira somente em atividades não concluídas e remove apenas da lista da sessão', async () => {
    const unfinished: SessionActivity = { ...pendingPermission, id: 'tool:failed', title: 'Operação interrompida', status: 'failed' };
    const completed: SessionActivity = { ...pendingPermission, id: 'tool:completed', title: 'Operação concluída', status: 'completed' };
    const props = {
      activities: [unfinished, completed], conclusions: [], status: 'failed' as const, activeSessionId: 'ses_fixture', permissionBusyId: null,
      onPermissionResponse: vi.fn(), onDismissActivity: vi.fn().mockResolvedValue(undefined),
      connection: 'connected' as const, streamConnection: 'connected' as const, lastEvent: null, technicalError: null,
    };
    const view = render(<ActivityPanel {...props} />);
    expect(screen.getByRole('button', { name: 'Remover atividade Operação interrompida da lista' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remover atividade Operação concluída da lista' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Remover atividade Operação interrompida da lista' }));
    await waitFor(() => expect(props.onDismissActivity).toHaveBeenCalledWith(unfinished));
    view.rerender(<ActivityPanel {...props} dismissals={[{
      projectId: 'project-a', sessionId: 'ses_fixture', recordKind: 'activity', recordId: unfinished.id, dismissedAt: 10,
    }]} />);
    expect(screen.queryByText('Operação interrompida')).toBeNull();
    expect(screen.getByText('Operação concluída')).toBeTruthy();
    expect(screen.getByText('1 atividade(s) visível(is) desta sessão')).toBeTruthy();

    cleanup();
    render(<ActivityPanel {...props} dismissals={[{
      projectId: 'project-a', sessionId: 'ses_fixture', recordKind: 'activity', recordId: unfinished.id, dismissedAt: 10,
    }]} />);
    expect(screen.queryByText('Operação interrompida')).toBeNull();

    const sameIdInOtherSession = { ...unfinished, sessionId: 'ses_other' };
    cleanup();
    render(<ActivityPanel {...props} activities={[sameIdInOtherSession, completed]} activeSessionId="ses_other" dismissals={[{
      projectId: 'project-a', sessionId: 'ses_fixture', recordKind: 'activity', recordId: unfinished.id, dismissedAt: 10,
    }]} />);
    expect(screen.getByText('Operação interrompida')).toBeTruthy();
  });

  it('mantém a checklist atual fora das conclusões até o OpenCode registrar o encerramento', () => {
    render(<ActivityPanel activities={[]} conclusions={[]} status="running_tool" activeSessionId="ses_live_steps" permissionBusyId={null} onPermissionResponse={vi.fn()} connection="connected" streamConnection="connected" lastEvent={null} technicalError={null} />);
    expect(screen.getByText(/As conclusões aparecerão após o OpenCode registrar o fim da execução/)).toBeTruthy();
    expect(screen.queryByText('Execução atual · etapas ao vivo')).toBeNull();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('mostra conexão, último evento e detalhe técnico separado do chat', () => {
    render(<ActivityPanel activities={[]} conclusions={[]} status="interrupted" activeSessionId="ses_fixture" permissionBusyId={null} onPermissionResponse={vi.fn()} connection="connected" streamConnection="reconnecting" lastEvent={{ eventType: 'session.execution.interrupted', timestamp: 1_700_000_001_000 }} technicalError="A espera do OpenCode foi encerrada." />);
    expect(screen.getByText('Servidor conectado')).toBeTruthy();
    expect(screen.getByText('Reconectando eventos ao vivo')).toBeTruthy();
    expect(screen.getByText(/session.execution.interrupted/)).toBeTruthy();
    fireEvent.click(screen.getByText('Detalhes técnicos da falha'));
    expect(screen.getByText('A espera do OpenCode foi encerrada.')).toBeTruthy();
  });

  it('mostra a tarefa e a ferramenta ao vivo e permite reconectar sem reenviar a solicitação', async () => {
    const onReconnect = vi.fn().mockResolvedValue(undefined);
    const liveOperation: SessionActivity = {
      ...pendingPermission,
      id: 'tool:read-live',
      kind: 'tool',
      title: 'Lendo arquivo',
      status: 'running',
      tool: 'read',
      filePath: 'src/App.tsx',
    };
    render(<ActivityTaskLabelContext.Provider value="Atualizar a tela de login">
      <ActivityPanel activities={[liveOperation]} conclusions={[]} status="running_tool" activeSessionId="ses_fixture" permissionBusyId={null} onPermissionResponse={vi.fn()} onReconnect={onReconnect} connection="connected" streamConnection="reconnecting" lastEvent={null} technicalError={null} />
    </ActivityTaskLabelContext.Provider>);

    expect(screen.getByText('Atualizar a tela de login')).toBeTruthy();
    expect(screen.getByText('Lendo arquivo · src/App.tsx')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Reconectar/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Reconectar/ }));
    await waitFor(() => expect(onReconnect).toHaveBeenCalledTimes(1));
  });

  it('exibe falha recuperável quando a reconexão não é confirmada', async () => {
    const onReconnect = vi.fn().mockRejectedValue(new Error('O fluxo não conectou dentro do prazo.'));
    render(<ActivityPanel activities={[]} conclusions={[]} status="running" activeSessionId="ses_fixture" permissionBusyId={null} onPermissionResponse={vi.fn()} onReconnect={onReconnect} connection="connected" streamConnection="reconnecting" lastEvent={null} technicalError={null} />);
    fireEvent.click(screen.getByRole('button', { name: /Reconectar/ }));
    expect((await screen.findByRole('alert')).textContent).toContain('O fluxo não conectou dentro do prazo.');
    expect(onReconnect).toHaveBeenCalledTimes(1);
  });

  it('encaminha a reconexão SSE pelo evento da janela quando não há callback injetado', async () => {
    let requestedSessionId: string | null = null;
    const listener = (event: Event) => {
      const request = (event as CustomEvent<ActivityStreamReconnectRequest>).detail;
      requestedSessionId = request.sessionId;
      event.preventDefault();
      request.complete();
    };
    window.addEventListener(ACTIVITY_STREAM_RECONNECT_EVENT, listener);
    try {
      render(<ActivityPanel activities={[]} conclusions={[]} status="running" activeSessionId="ses_fixture" permissionBusyId={null} onPermissionResponse={vi.fn()} connection="connected" streamConnection="reconnecting" lastEvent={null} technicalError={null} />);
      fireEvent.click(screen.getByRole('button', { name: /Reconectar/ }));
      await waitFor(() => expect(requestedSessionId).toBe('ses_fixture'));
      await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    } finally {
      window.removeEventListener(ACTIVITY_STREAM_RECONNECT_EVENT, listener);
    }
  });

  it('atualiza para concluído sem remontar o painel quando chegam eventos terminais', () => {
    const running = { ...pendingPermission, id: 'tool:finish', title: 'Executando teste', status: 'running' as const };
    const { rerender } = render(<ActivityPanel activities={[running]} conclusions={[]} status="running_tool" activeSessionId="ses_fixture" permissionBusyId={null} onPermissionResponse={vi.fn()} connection="connected" streamConnection="connected" lastEvent={null} technicalError={null} />);
    expect(screen.getByText('Executando ferramenta')).toBeTruthy();

    const completed = { ...running, status: 'completed' as const, detail: 'Testes concluídos.' };
    rerender(<ActivityPanel activities={[completed]} conclusions={[]} status="completed" activeSessionId="ses_fixture" permissionBusyId={null} onPermissionResponse={vi.fn()} connection="connected" streamConnection="connected" lastEvent={{ eventType: 'session.idle', timestamp: Date.now() }} technicalError={null} />);
    expect(screen.getAllByText('Tarefa concluída')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Detalhes da atividade Executando teste' }));
    expect(screen.getByText('Testes concluídos.')).toBeTruthy();
  });

  it('prioriza operações ao vivo e mantém conclusões históricas acessíveis', () => {
    const { container } = render(<ActivityPanel activities={[pendingPermission]} conclusions={[{
      id: 'msg_idle_1', sessionId: 'ses_fixture', requestId: 'user_fixture', requestIds: ['user_fixture'], timestamp: 1_700_000_000_000,
      status: 'partially_completed', outcome: 'failed', title: 'Atualização parcial',
      responseMessageId: 'msg_assistant_1', responseOriginal: 'Relatório original real da Normandy.',
      operations: [{ id: 'tool:1', title: 'Criando arquivo', status: 'completed', timestamp: 1_700_000_000_000, tool: 'write', filePath: 'src/App.tsx', detail: 'Arquivo criado.' }],
    }]} status="failed" activeSessionId="ses_fixture" permissionBusyId={null} onPermissionResponse={vi.fn()} connection="connected" streamConnection="connected" lastEvent={null} technicalError={null} />);
    expect(screen.getByRole('heading', { name: 'Atividades' })).toBeTruthy();
    expect(screen.queryByText('OPERAÇÕES REAIS')).toBeNull();
    expect(screen.getByText('Conclusões das tarefas')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Abrir conclusão Atualização parcial' }));
    expect(screen.getByText('Relatório original real da Normandy.')).toBeTruthy();
    expect(screen.queryByText('Arquivo criado.')).toBeNull();
    expect(screen.getByText('Operações OpenCode')).toBeTruthy();
    const technicalDetails = container.querySelector('.activity-technical-operations');
    expect(technicalDetails?.hasAttribute('open')).toBe(true);
    expect(screen.getByRole('button', { name: 'Detalhes da atividade Aguardando autorização' })).toBeTruthy();
  });

  it('mostra lixeira somente em conclusões não concluídas e remove o cartão sem apagar o concluído', async () => {
    const pendingConclusion = {
      id: 'idle-pending-delete', sessionId: 'ses_delete', requestId: 'user_pending', requestIds: ['user_pending'], timestamp: 3_000,
      status: 'pending' as const, outcome: 'succeeded' as const, title: 'Conclusão pendente', responseOriginal: '', operations: [],
    };
    const completedConclusion = {
      id: 'idle-completed-keep', sessionId: 'ses_delete', requestId: 'user_completed', requestIds: ['user_completed'], timestamp: 2_000,
      status: 'completed' as const, outcome: 'succeeded' as const, title: 'Conclusão concluída', responseOriginal: 'Tudo concluído.', operations: [],
    };
    const props = {
      activities: [], conclusions: [pendingConclusion, completedConclusion], status: 'completed' as const, activeSessionId: 'ses_delete', permissionBusyId: null,
      onPermissionResponse: vi.fn(), onDismissConclusion: vi.fn().mockResolvedValue(undefined),
      connection: 'connected' as const, streamConnection: 'connected' as const, lastEvent: null, technicalError: null,
    };
    const view = render(<ActivityPanel {...props} />);
    expect(screen.getByRole('button', { name: 'Excluir atividade Conclusão pendente da lista' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Excluir atividade Conclusão concluída da lista' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Excluir atividade Conclusão pendente da lista' }));
    await waitFor(() => expect(props.onDismissConclusion).toHaveBeenCalledWith(pendingConclusion));
    view.rerender(<ActivityPanel {...props} dismissals={[{
      projectId: 'project-a', sessionId: 'ses_delete', recordKind: 'conclusion', recordId: pendingConclusion.id, dismissedAt: 11,
    }]} />);
    expect(screen.queryByText('Conclusão pendente')).toBeNull();
    expect(screen.getByText('Conclusão concluída')).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Conclusões das tarefas/ }).querySelector('span')?.textContent).toBe('1');

    const sameIdForOtherSession = { ...pendingConclusion, sessionId: 'ses_other' };
    view.rerender(<ActivityPanel {...props} conclusions={[sameIdForOtherSession]} activeSessionId="ses_other" />);
    expect(screen.getByText('Conclusão pendente')).toBeTruthy();
  });

  it('exibe abas Resultado e Etapas com estados reais, barra geral e atualização automática', () => {
    const conclusion = {
      id: 'idle-steps', sessionId: 'ses_fixture', requestId: 'user-steps', requestIds: ['user-steps'], timestamp: 9_000,
      status: 'partially_completed' as const, outcome: 'failed' as const, title: 'Execução parcial',
      responseOriginal: '# Resposta original\n\nResultado **preservado**.', durationMs: 8_000,
      taskProgress: {
        since: 1_000, requestStartedAt: 1_000, requestId: 'user-steps', updatedAt: 8_000, terminalOutcome: 'failed' as const,
        steps: [
          { content: 'Etapa concluída', status: 'completed' as const },
          { content: 'Etapa que falhou', status: 'failed' as const },
          { content: 'Etapa pendente', status: 'pending' as const },
        ],
      },
      operations: [],
    };
    const view = render(<ActivityPanel activities={[]} conclusions={[conclusion]} status="failed" activeSessionId="ses_fixture" permissionBusyId={null} onPermissionResponse={vi.fn()} connection="connected" streamConnection="connected" lastEvent={null} technicalError={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir conclusão Execução parcial' }));
    expect(screen.getByRole('tab', { name: 'Resultado' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('preservado')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Etapas' }));
    expect(screen.getByText('Etapa concluída')).toBeTruthy();
    expect(screen.getByText('Etapa que falhou')).toBeTruthy();
    expect(screen.getByText('Etapa pendente')).toBeTruthy();
    expect(screen.getByText('Concluída')).toBeTruthy();
    expect(screen.getByText('Falhou')).toBeTruthy();
    expect(screen.getByText('Planejada')).toBeTruthy();
    expect(screen.getByText('Duração: 8 s')).toBeTruthy();
    expect(screen.getByText('1 de 3 concluídas — 33%')).toBeTruthy();
    expect(screen.getAllByRole('progressbar')).toHaveLength(1);
    view.rerender(<ActivityPanel activities={[]} conclusions={[{
      ...conclusion,
      taskProgress: { ...conclusion.taskProgress!, steps: [
        { content: 'Etapa concluída', status: 'completed' },
        { content: 'Etapa que falhou', status: 'completed' },
        { content: 'Etapa pendente', status: 'executing' },
      ] },
    }]} status="failed" activeSessionId="ses_fixture" permissionBusyId={null} onPermissionResponse={vi.fn()} connection="connected" streamConnection="connected" lastEvent={null} technicalError={null} />);
    expect(screen.getByText('2 de 3 concluídas — 67%')).toBeTruthy();
    expect(screen.getByText('Executando')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ver alterações' })).toBeTruthy();
  });

  it('permite concluir e desfazer manualmente somente com encerramento confirmado da própria requisição', async () => {
    const conclusion = {
      id: 'idle-manual', sessionId: 'ses_manual', requestId: 'user_manual', requestIds: ['user_manual'], timestamp: 9_000,
      status: 'pending' as const, outcome: 'failed' as const, title: 'Tarefa de desenvolvimento', responseOriginal: '', operations: [
        { id: 'tool-edit', title: 'Editar arquivo', status: 'completed' as const, timestamp: 4_000, tool: 'edit', filePath: 'src/App.tsx' },
      ],
      taskProgress: {
        since: 1_000, requestStartedAt: 1_000, requestId: 'user_manual', updatedAt: 8_000,
        terminalOutcome: 'failed' as const, source: 'todowrite' as const,
        steps: [
          { content: 'Editar src/App.tsx', status: 'completed' as const },
          { content: 'Executar testes', status: 'pending' as const },
        ],
      },
    };
    const save = vi.fn().mockResolvedValue(undefined);
    const remove = vi.fn().mockResolvedValue(undefined);
    const props = {
      activities: [], conclusions: [conclusion], status: 'running' as const, activeSessionId: 'ses_manual', permissionBusyId: null,
      onPermissionResponse: vi.fn(), onSaveManualCompletion: save, onRemoveManualCompletion: remove,
      connection: 'connected' as const, streamConnection: 'connected' as const, lastEvent: null, technicalError: null,
    };
    const view = render(<ActivityPanel {...props} />);
    expect(screen.getByText('Pendente')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Abrir conclusão Tarefa de desenvolvimento' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Etapas' }));
    expect(screen.getByText('1 de 2 concluídas — 50%')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Opções da etapa Executar testes' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Concluída manualmente' }));
    expect(screen.getByRole('dialog', { name: 'Confirmar conclusão manual' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Observação (opcional)'), { target: { value: 'Testes executados localmente.' } });
    fireEvent.change(screen.getByLabelText('Link de evidência (opcional)'), { target: { value: 'https://example.test/run/9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar concluída manualmente' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(conclusion, 1, 'Testes executados localmente.', 'https://example.test/run/9'));

    const manualCompletion = { projectId: 'project-a', sessionId: 'ses_manual', requestId: 'user_manual', stepIndex: 1, stepContent: 'Executar testes', completedAt: 10_000, observation: 'Testes executados localmente.', evidenceUrl: 'https://example.test/run/9' };
    const updatedConclusion = { ...conclusion, status: 'completed' as const, manualCompletions: [manualCompletion] };
    view.rerender(<ActivityPanel {...props} conclusions={[updatedConclusion]} />);
    expect(screen.getByText('2 de 2 concluídas — 100%')).toBeTruthy();
    expect(screen.getAllByText('Concluída manualmente')).toHaveLength(2);
    expect(screen.getByText('Testes executados localmente.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Opções da etapa Executar testes' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Desfazer conclusão manual' }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith(updatedConclusion, manualCompletion));
  });

  it('não usa o estado global da sessão para habilitar o menu sem terminal da requisição', () => {
    const conclusion = {
      id: 'idle-no-terminal', sessionId: 'ses_no_terminal', requestId: 'user_no_terminal', requestIds: ['user_no_terminal'], timestamp: 9_000,
      status: 'completed' as const, outcome: 'succeeded' as const, title: 'Tarefa de desenvolvimento', responseOriginal: '',
      operations: [{ id: 'tool-edit', title: 'Editar arquivo', status: 'completed' as const, timestamp: 4_000, tool: 'edit', filePath: 'src/App.tsx' }],
      taskProgress: { since: 1_000, requestId: 'user_no_terminal', updatedAt: 8_000, source: 'todowrite' as const, steps: [{ content: 'Executar testes', status: 'pending' as const }] },
    };
    render(<ActivityPanel activities={[]} conclusions={[conclusion]} status="completed" activeSessionId="ses_no_terminal" permissionBusyId={null} onPermissionResponse={vi.fn()} onSaveManualCompletion={vi.fn()} onRemoveManualCompletion={vi.fn()} connection="connected" streamConnection="connected" lastEvent={null} technicalError={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir conclusão Tarefa de desenvolvimento' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Etapas' }));
    expect(screen.queryByRole('button', { name: 'Opções da etapa Executar testes' })).toBeNull();
  });

  it('mantém acesso aos registros técnicos mesmo sem conclusão associada', () => {
    const { container } = render(<ActivityPanel activities={[pendingPermission]} conclusions={[]} status="idle" activeSessionId="ses_fixture" permissionBusyId={null} onPermissionResponse={vi.fn()} connection="connected" streamConnection="connected" lastEvent={null} technicalError={null} />);
    expect(screen.getByText(/As conclusões aparecerão após/)).toBeTruthy();
    const technicalDetails = container.querySelector('.activity-technical-operations');
    expect(technicalDetails?.hasAttribute('open')).toBe(true);
    expect(technicalDetails?.hasAttribute('open')).toBe(true);
    expect(screen.getByRole('button', { name: 'Detalhes da atividade Aguardando autorização' })).toBeTruthy();
  });

  it('abre o diff histórico, troca o arquivo sem fechar e informa quando o histórico falta', () => {
    const conclusion = {
      id: 'idle-changes', sessionId: 'ses_fixture', requestId: 'user_changes', requestIds: ['user_changes'], timestamp: 1_700_000_000_000,
      status: 'completed' as const, outcome: 'succeeded' as const, title: 'Mudanças capturadas',
      responseOriginal: 'Resposta original preservada.', operations: [],
      changes: [
        { path: 'src/main.ts', kind: 'modified' as const, before: 'const count = 1;\nkeep();', after: 'const count = 2;\nkeep();' },
        { path: 'docs/new.md', kind: 'added' as const, before: null, after: '# Novo arquivo' },
      ],
    };
    render(<ActivityPanel activities={[]} conclusions={[conclusion]} status="completed" activeSessionId="ses_fixture" permissionBusyId={null} onPermissionResponse={vi.fn()} connection="connected" streamConnection="connected" lastEvent={null} technicalError={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir conclusão Mudanças capturadas' }));
    expect(screen.getByText('Resposta original preservada.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ver alterações' }));
    expect(screen.getByRole('dialog', { name: /Alterações da tarefa/ })).toBeTruthy();
    expect(screen.getByText('const count = 1;')).toBeTruthy();
    expect(screen.getByText('const count = 2;')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /new.md/ }));
    expect(screen.getByText('# Novo arquivo')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Fechar alterações' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    cleanup();
    render(<ActivityPanel activities={[]} conclusions={[{ ...conclusion, id: 'old', changes: undefined }]} status="completed" activeSessionId="ses_fixture" permissionBusyId={null} onPermissionResponse={vi.fn()} connection="connected" streamConnection="connected" lastEvent={null} technicalError={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir conclusão Mudanças capturadas' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ver alterações' }));
    expect(screen.getByText(/Não existe registro de captura associado a esta requisição/)).toBeTruthy();
  });

  it('leva um registro de captura da requisição até o modal com os diffs reais', () => {
    const requestId = 'msg_user_fixture';
    const sessionId = 'ses_fixture';
    const history = [
      { info: { id: requestId, sessionID: sessionId, role: 'user', time: { created: 1_000 } }, parts: [{ type: 'text', text: 'Altere os arquivos temporários' }] },
      { info: { id: 'msg_assistant_fixture', sessionID: sessionId, role: 'assistant', parentID: requestId }, parts: [{ type: 'text', text: 'Arquivos alterados.' }] },
      { info: { id: 'msg_idle_fixture', sessionID: sessionId, role: 'idle', outcome: 'succeeded', requestIDs: [requestId], time: { created: 3_000 } }, parts: [] },
    ];
    const capturedConclusion = taskConclusionsFromHistory(history, [], sessionId, [{
      projectId: 'project-fixture', sessionId, requestId,
      captureStatus: 'captured',
      changes: [
        { path: 'tracked-preexisting.ts', kind: 'modified', before: 'preexisting change\n', after: 'changed by this request\npreexisting change\n' },
        { path: 'new-file.ts', kind: 'added', before: null, after: 'new file\n' },
      ],
    }])[0]!;
    render(<ActivityPanel activities={[]} conclusions={[capturedConclusion]} status="completed" activeSessionId={sessionId} permissionBusyId={null} onPermissionResponse={vi.fn()} connection="connected" streamConnection="connected" lastEvent={null} technicalError={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir conclusão Arquivos alterados.' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ver alterações' }));
    expect(screen.getByRole('dialog', { name: /Alterações da tarefa/ })).toBeTruthy();
    expect(screen.getByText('2 arquivos')).toBeTruthy();
    expect(screen.getAllByText('tracked-preexisting.ts')).toHaveLength(4);
    expect(screen.getByText('changed by this request')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /new-file.ts/ }));
    expect(screen.getByText('new file')).toBeTruthy();
  });

  it('mostra o motivo específico quando o snapshot não foi capturado', () => {
    const conclusion = {
      id: 'idle-no-snapshot', sessionId: 'ses_no_snapshot', requestId: 'user_no_snapshot', requestIds: ['user_no_snapshot'], timestamp: 3_000,
      status: 'completed' as const, outcome: 'succeeded' as const, title: 'Tarefa sem snapshot', responseOriginal: 'Pronto.', operations: [],
      changes: [], changesCapture: { status: 'unavailable' as const, reason: 'Snapshot inicial não pôde ser capturado: a pasta src não pôde ser lida.' },
    };
    render(<ActivityPanel activities={[]} conclusions={[conclusion]} status="completed" activeSessionId="ses_no_snapshot" permissionBusyId={null} onPermissionResponse={vi.fn()} connection="connected" streamConnection="connected" lastEvent={null} technicalError={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir conclusão Tarefa sem snapshot' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ver alterações' }));
    expect(screen.getByText('Snapshot inicial não pôde ser capturado: a pasta src não pôde ser lida.')).toBeTruthy();
  });

  it('distingue captura concluída sem diferenças de falha de captura', () => {
    const conclusion = {
      id: 'idle-no-changes', sessionId: 'ses_no_changes', requestId: 'user_no_changes', requestIds: ['user_no_changes'], timestamp: 3_000,
      status: 'completed' as const, outcome: 'succeeded' as const, title: 'Tarefa sem alterações elegíveis', responseOriginal: 'Pronto.', operations: [],
      changes: [], changesCapture: { status: 'noChanges' as const, reason: 'Nenhuma diferença elegível foi detectada entre os snapshots inicial e final.' },
    };
    render(<ActivityPanel activities={[]} conclusions={[conclusion]} status="completed" activeSessionId="ses_no_changes" permissionBusyId={null} onPermissionResponse={vi.fn()} connection="connected" streamConnection="connected" lastEvent={null} technicalError={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir conclusão Tarefa sem alterações elegíveis' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ver alterações' }));
    expect(screen.getByText('Nenhuma diferença elegível foi detectada entre os snapshots inicial e final.')).toBeTruthy();
  });

  it('exibe no modal os dados recuperados e vinculados ao ID de requisição da conclusão', () => {
    const history = [
      { info: { id: 'user-request', sessionID: 'ses_fixture', role: 'user', time: { created: 1_000 } }, parts: [{ type: 'text', text: 'Altere o arquivo' }] },
      { info: { id: 'assistant-response', sessionID: 'ses_fixture', role: 'assistant', parentID: 'user-request' }, parts: [{ type: 'text', text: 'Pronto' }] },
      { info: { id: 'idle-request', sessionID: 'ses_fixture', role: 'idle', outcome: 'succeeded', requestIDs: ['user-request'] }, parts: [] },
    ];
    const conclusion = taskConclusionsFromHistory(history, [], 'ses_fixture', [{
      projectId: 'project-hash', sessionId: 'ses_fixture', requestId: 'user-request',
      changes: [{ path: 'src/real.ts', kind: 'modified', before: 'const value = 1;', after: 'const value = 2;' }],
    }]);
    render(<ActivityPanel activities={[]} conclusions={conclusion} status="completed" activeSessionId="ses_fixture" permissionBusyId={null} onPermissionResponse={vi.fn()} connection="connected" streamConnection="connected" lastEvent={null} technicalError={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir conclusão Pronto' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ver alterações' }));
    expect(screen.getByText('const value = 1;')).toBeTruthy();
    expect(screen.getByText('const value = 2;')).toBeTruthy();
  });
});
