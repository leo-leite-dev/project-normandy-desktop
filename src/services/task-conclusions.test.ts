import { describe, expect, it } from 'vitest';
import type { OpenCodeRuntimeEvent, SessionActivity } from '../types';
import { isProgrammingConclusion, preserveCapturedTaskChanges, taskChangeRequestIdsFromHistory, taskChangeRequiresVisualCapture, taskConclusionStatus, taskConclusionsFromHistory } from './task-conclusions';

const user = (id: string, sessionId = 'ses_one', created = 1_000) => ({
  info: { id, sessionID: sessionId, role: 'user', time: { created } },
  parts: [{ type: 'text', text: 'Faça a tarefa e verifique.' }],
});

const assistant = (id: string, parentID: string, text: string, sessionId = 'ses_one', created = 2_000) => ({
  info: { id, sessionID: sessionId, parentID, role: 'assistant', time: { created } },
  parts: [{ type: 'text', text }],
});

const idle = (id: string, requestIDs: string[], outcome: string, sessionId = 'ses_one', created = 3_000, error?: string) => ({
  info: {
    id, sessionID: sessionId, parentID: requestIDs.at(-1), requestIDs,
    role: 'idle', outcome, time: { created }, ...(error ? { error: { message: error } } : {}),
  },
  parts: [],
});

function toolActivity(overrides: Partial<SessionActivity> = {}): SessionActivity {
  return {
    id: 'tool:call_read', sessionId: 'ses_one', assistantMessageId: 'msg_assistant_one',
    kind: 'tool', title: 'Lendo arquivo', status: 'completed', timestamp: 2_100,
    tool: 'read', filePath: 'src/App.tsx', detail: 'Arquivo lido.', ...overrides,
  };
}

describe('conclusões derivadas do histórico OpenCode', () => {
  it('reconstrói conclusão normal com relatório original e operação associada ao turno', () => {
    const conclusions = taskConclusionsFromHistory([
      user('msg_user_one'),
      assistant('msg_assistant_one', 'msg_user_one', '# Implementação finalizada\n\nTypecheck passou.'),
      idle('msg_idle_one', ['msg_user_one'], 'succeeded'),
    ], [toolActivity()], 'ses_one');

    expect(conclusions).toHaveLength(1);
    expect(conclusions[0]?.status).toBe('completed');
    expect(conclusions[0]?.title).toBe('Implementação finalizada');
    expect(conclusions[0]?.responseOriginal).toContain('Typecheck passou.');
    expect(conclusions[0]?.responseMessageId).toBe('msg_assistant_one');
    expect(conclusions[0]?.operations).toHaveLength(1);
  });

  it('marca como incompleta quando o turno terminou mas ainda falta concluir uma etapa da checklist', () => {
    const progress = {
      since: 1_000, updatedAt: 8_000, terminalOutcome: 'succeeded' as const,
      steps: [
        ...Array.from({ length: 5 }, (_, index) => ({ content: `Etapa ${index + 1}`, status: 'completed' as const })),
        { content: 'Etapa 6', status: 'pending' as const },
      ],
    };
    expect(taskConclusionStatus('succeeded', progress)).toBe('incomplete');
    expect(taskConclusionStatus('succeeded', progress, [{
      projectId: 'project', sessionId: 'ses_one', requestId: 'user_one', stepIndex: 5,
      stepContent: 'Etapa 6', completedAt: 9_000,
    }])).toBe('completed');
    expect(taskConclusionStatus('succeeded', progress, [{
      projectId: 'project', sessionId: 'ses_one', requestId: 'user_one', stepIndex: 5,
      stepContent: 'Conteúdo que não corresponde', completedAt: 9_000,
    }])).toBe('incomplete');
  });

  it('classifica falha parcial somente com evidência de operações concluídas', () => {
    const messages = [user('msg_user_one'), assistant('msg_assistant_one', 'msg_user_one', 'O comando falhou após ler os arquivos.'), idle('msg_idle_one', ['msg_user_one'], 'failed', 'ses_one', 3_000, 'Process returned non-zero')];
    expect(taskConclusionsFromHistory(messages, [toolActivity()], 'ses_one')[0]?.status).toBe('partially_completed');
    expect(taskConclusionsFromHistory(messages, [], 'ses_one')[0]?.status).toBe('failed');
  });

  it('mostra falha/interrupção e parcialidade a partir do resultado terminal e da checklist real', () => {
    const failedWithPartialSteps = {
      since: 1_000, updatedAt: 2_000, terminalOutcome: 'failed' as const,
      steps: [
        { content: 'Etapa concluída', status: 'completed' as const },
        { content: 'Etapa que falhou', status: 'failed' as const },
        { content: 'Etapa futura', status: 'pending' as const },
      ],
    };
    const interruptedWithoutCompletion = {
      since: 1_000, updatedAt: 2_000, terminalOutcome: 'interrupted' as const,
      steps: [{ content: 'Etapa interrompida', status: 'interrupted' as const }],
    };
    expect(taskConclusionStatus('failed', failedWithPartialSteps)).toBe('partially_completed');
    expect(taskConclusionStatus('failed', { ...failedWithPartialSteps, steps: failedWithPartialSteps.steps.slice(1) })).toBe('failed');
    expect(taskConclusionStatus('interrupted', interruptedWithoutCompletion)).toBe('interrupted');
    expect(taskConclusionStatus('interrupted', { ...interruptedWithoutCompletion, steps: [
      { content: 'Concluída', status: 'completed' as const },
      ...interruptedWithoutCompletion.steps,
    ] })).toBe('partially_completed');
    expect(taskConclusionStatus('failed', { ...failedWithPartialSteps, steps: failedWithPartialSteps.steps.map((step) => ({ ...step, status: 'completed' as const })) })).toBe('partially_completed');
    expect(taskConclusionStatus('cancelled', interruptedWithoutCompletion)).toBe('paused');
  });

  it('classifica execução interrompida e mantém resposta original ausente sem inventar uma', () => {
    const messages = [user('msg_user_one'), idle('msg_idle_one', ['msg_user_one'], 'interrupted')];
    const conclusion = taskConclusionsFromHistory(messages, [], 'ses_one')[0];
    expect(conclusion?.status).toBe('interrupted');
    expect(conclusion?.responseOriginal).toBe('');
  });

  it('reconstrói conclusões ordenadas, associa resultados à resposta e elimina duplicatas', () => {
    const messages = [
      user('msg_user_old', 'ses_one', 1_000),
      assistant('msg_assistant_old', 'msg_user_old', 'Primeira resposta real.', 'ses_one', 2_000),
      idle('msg_idle_old', ['msg_user_old'], 'succeeded', 'ses_one', 3_000),
      user('msg_user_new', 'ses_one', 4_000),
      assistant('msg_assistant_new', 'msg_user_new', 'Segunda resposta real.', 'ses_one', 5_000),
      idle('msg_idle_new', ['msg_user_new'], 'succeeded', 'ses_one', 6_000),
      idle('msg_idle_new', ['msg_user_new'], 'succeeded', 'ses_one', 6_000),
    ];
    const operations = [toolActivity({ id: 'old-tool', assistantMessageId: 'msg_assistant_old' })];
    const conclusions = taskConclusionsFromHistory(messages, operations, 'ses_one');
    expect(conclusions.map((item) => item.id)).toEqual(['msg_idle_new', 'msg_idle_old']);
    expect(conclusions[1]?.operations.map((item) => item.id)).toEqual(['old-tool']);
    expect(conclusions[0]?.operations).toEqual([]);
  });

  it('trata falha da requisição sem report ou operações como falha, sem atribuir o prompt ao relatório', () => {
    const conclusion = taskConclusionsFromHistory([
      user('msg_user_failed'),
      idle('msg_idle_failed', ['msg_user_failed'], 'failed', 'ses_one', 3_000, 'Provider timeout'),
    ], [], 'ses_one')[0];
    expect(conclusion?.status).toBe('failed');
    expect(conclusion?.title).toBe('Execução falhou');
    expect(conclusion?.responseOriginal).toBe('');
    expect(conclusion?.executionError).toBe('Provider timeout');
  });

  it('não mistura sessões e não usa o prompt do usuário como resposta', () => {
    const conclusions = taskConclusionsFromHistory([
      user('msg_user_one'),
      user('msg_user_other', 'ses_other'),
      idle('msg_idle_other', ['msg_user_other'], 'succeeded', 'ses_other'),
    ], [toolActivity({ sessionId: 'ses_other' })], 'ses_one');
    expect(conclusions).toHaveLength(0);
  });

  it('não cria conclusão sem marcador final real no histórico', () => {
    const conclusions = taskConclusionsFromHistory([
      user('msg_user_one'),
      assistant('msg_assistant_one', 'msg_user_one', 'Resposta parcial.'),
    ], [toolActivity()], 'ses_one');
    expect(conclusions).toEqual([]);
  });

  it('vincula apenas diffs persistidos pelos IDs de requisição e sessão do histórico', () => {
    const history = [user('msg_user_one'), assistant('msg_assistant_one', 'msg_user_one', 'Concluído.'), idle('msg_idle_one', ['msg_user_one'], 'succeeded')];
    const records = [
      { projectId: 'project-one', sessionId: 'ses_one', requestId: 'msg_user_one', changes: [{ path: 'src/a.ts', kind: 'modified' as const, before: 'old', after: 'new' }] },
      { projectId: 'project-one', sessionId: 'ses_other', requestId: 'msg_user_one', changes: [{ path: 'wrong-session.ts', kind: 'added' as const, before: null, after: 'wrong' }] },
      { projectId: 'project-one', sessionId: 'ses_one', requestId: 'msg_user_other', changes: [{ path: 'wrong-request.ts', kind: 'added' as const, before: null, after: 'wrong' }] },
    ];
    expect(taskChangeRequestIdsFromHistory(history, 'ses_one')).toEqual(['msg_user_one']);
    expect(taskConclusionsFromHistory(history, [], 'ses_one', records)[0]?.changes).toEqual([records[0]?.changes[0]]);
    expect(taskConclusionsFromHistory(history, [], 'ses_one', records)[0]?.changesCapture).toEqual({ status: 'captured' });
  });

  it('associa estado e motivo da captura somente à requisição correspondente', () => {
    const history = [user('msg_user_one'), assistant('msg_assistant_one', 'msg_user_one', 'Pronto.'), idle('msg_idle_one', ['msg_user_one'], 'succeeded')];
    const conclusion = taskConclusionsFromHistory(history, [], 'ses_one', [], [], [], 'Falha IPC de leitura')[0];
    expect(conclusion?.changesCapture).toEqual({ status: 'unavailable', reason: 'Falha IPC de leitura' });
  });

  it('não perde diffs já carregados quando um refresh terminal temporário retorna vazio e isola o projeto', () => {
    const captured = {
      id: 'idle_one', projectScope: 'C:/project-a', sessionId: 'ses_one', requestId: 'msg_one', requestIds: ['msg_one'], timestamp: 3_000,
      status: 'completed' as const, outcome: 'succeeded' as const, title: 'Capturada', responseOriginal: 'Ok.', operations: [],
      changes: [{ path: 'src/a.ts', kind: 'modified' as const, before: 'before', after: 'after' }],
      changesCapture: { status: 'captured' as const },
    };
    const refreshed = { ...captured, changes: undefined, changesCapture: { status: 'unavailable' as const, reason: 'Registro ainda não ficou visível no refresh.' } };
    const preserved = preserveCapturedTaskChanges([refreshed], [captured], 'C:/project-a');
    expect(preserved[0]?.changes).toEqual(captured.changes);
    expect(preserved[0]?.changesCapture).toEqual({ status: 'captured' });
    const differentProject = preserveCapturedTaskChanges([refreshed], [captured], 'C:/project-b');
    expect(differentProject[0]?.changes).toBeUndefined();
  });

  it('arquiva a checklist final apenas na conclusão da requisição e preserva falha parcial', () => {
    const requestId = 'msg_user_one';
    const history = [
      user(requestId, 'ses_one', 1_000),
      assistant('msg_assistant_one', requestId, 'Resultado com **Markdown**.'),
      idle('msg_idle_one', [requestId], 'failed', 'ses_one', 9_000),
    ];
    const snapshot: OpenCodeRuntimeEvent = {
      sessionId: 'ses_one', eventId: 'todo:final', eventType: 'message.part.updated', eventTimestamp: 8_000,
      taskProgressRequestId: requestId, taskProgressMode: 'committed', taskProgress: [
        { content: 'Etapa feita', status: 'completed' },
        { content: 'Etapa interrompida', status: 'executing' },
        { content: 'Etapa futura', status: 'pending' },
      ],
    };
    const stale: OpenCodeRuntimeEvent = { ...snapshot, eventId: 'todo:stale', taskProgressRequestId: 'old_request', eventTimestamp: 8_500, taskProgress: [{ content: 'Checklist velha', status: 'completed' }] };
    const [conclusion] = taskConclusionsFromHistory(history, [], 'ses_one', [], [stale, snapshot]);
    expect(conclusion).toMatchObject({ id: 'msg_idle_one', sessionId: 'ses_one', requestId, requestIds: [requestId], durationMs: 8_000 });
    expect(conclusion?.responseOriginal).toBe('Resultado com **Markdown**.');
    expect(conclusion?.taskProgress?.steps.map((step) => step.status)).toEqual(['completed', 'failed', 'pending']);
    expect(conclusion?.taskProgress?.terminalUpdatedAt).toBe(9_000);
    expect(conclusion?.taskProgress?.steps.some((step) => step.content === 'Checklist velha')).toBe(false);
  });

  it('reatacha conclusões manuais apenas à sessão e requisição exatas, sem alterar o snapshot todowrite', () => {
    const requestId = 'msg_manual';
    const history = [user(requestId), assistant('assistant_manual', requestId, 'Feito.'), idle('idle_manual', [requestId], 'succeeded')];
    const snapshot: OpenCodeRuntimeEvent = {
      sessionId: 'ses_one', eventId: 'manual:todo', eventType: 'message.part.updated', eventTimestamp: 2_500,
      taskProgressRequestId: requestId, taskProgressMode: 'committed', taskProgress: [
        { content: 'Alterar src/App.tsx', status: 'pending' },
        { content: 'Executar testes', status: 'completed' },
      ],
    };
    const manual = [
      { projectId: 'project-one', sessionId: 'ses_one', requestId, stepIndex: 0, stepContent: 'Alterar src/App.tsx', completedAt: 3_000, observation: 'Validado', evidenceUrl: 'https://example.test/run/1' },
      { projectId: 'project-one', sessionId: 'ses_other', requestId, stepIndex: 0, stepContent: 'Outra sessão', completedAt: 3_000 },
      { projectId: 'project-one', sessionId: 'ses_one', requestId: 'other_request', stepIndex: 1, stepContent: 'Outra requisição', completedAt: 3_000 },
    ];
    const conclusion = taskConclusionsFromHistory(history, [toolActivity({ assistantMessageId: 'assistant_manual' })], 'ses_one', [], [snapshot], manual)[0]!;
    expect(conclusion.manualCompletions).toEqual([manual[0]]);
    expect(conclusion.taskProgress?.steps[0]?.status).toBe('pending');
    expect(isProgrammingConclusion(conclusion)).toBe(true);
  });

  it('restringe a conclusão manual a checklists de desenvolvimento', () => {
    const [conclusion] = taskConclusionsFromHistory([
      user('msg_non_code'), assistant('assistant_non_code', 'msg_non_code', 'Resumo.'), idle('idle_non_code', ['msg_non_code'], 'succeeded'),
    ], [], 'ses_one', [], [{
      sessionId: 'ses_one', eventId: 'non-code-todo', eventType: 'message.part.updated', eventTimestamp: 2_500,
      taskProgressRequestId: 'msg_non_code', taskProgressMode: 'committed', taskProgress: [{ content: 'Resumir a leitura', status: 'pending' }],
    }]);
    expect(isProgrammingConclusion(conclusion!)).toBe(false);
  });

  it('detecta alterações visuais em UI, modelos, texturas, cenários e animações sem capturar mudanças técnicas', () => {
    const pathsThatRequireCapture = [
      'src/components/Button.tsx',
      'styles/theme.scss',
      'public/images/logo.svg',
      'Assets/Models/vehicle.glb',
      'assets/props/chair.fbx',
      'Game/Models/character.blend',
      'Assets/Textures/terrain.dds',
      'assets/materials/normal.ktx2',
      'Assets/Scenes/World.tscn',
      'Assets/Levels/level.umap',
      'Content/Materials/Blue.uasset',
      'Content/Materials/Blue.mat',
      'content/scenarios/intro.json',
      'Assets/Animations/walk.bvh',
      'client/UI/HudController.lua',
      'src/renderer/LightingSystem.rs',
      'Assets/Shaders/water.hlsl',
    ];
    for (const path of pathsThatRequireCapture) {
      expect(taskChangeRequiresVisualCapture({ captureStatus: 'captured', changes: [{ path, kind: 'modified' }] }), path).toBe(true);
    }

    const technicalPaths = [
      'src/services/workspace.ts',
      'README.md',
      'package.json',
      'vite.config.ts',
      'src/app/api/health.ts',
      'src/app/services/themeLoader.ts',
      'src/components/Button.test.tsx',
      'src/components/Button.tsx.map',
      'tests/fixtures/models/vehicle.glb',
      'Content/BuildTools/BuildPipeline.uasset',
      'assets/audio/collection.tres',
    ];
    for (const path of technicalPaths) {
      expect(taskChangeRequiresVisualCapture({ captureStatus: 'captured', changes: [{ path, kind: 'modified' }] }), path).toBe(false);
    }
    expect(taskChangeRequiresVisualCapture({ captureStatus: 'unavailable', changes: [
      { path: 'src/App.tsx', kind: 'modified' },
    ] })).toBe(false);
  });

  it('reconstrói checklists independentes para cada conclusão ao reabrir a sessão', () => {
    const history = [
      user('request_old', 'ses_one', 1_000), assistant('assistant_old', 'request_old', 'Antiga.', 'ses_one', 2_000), idle('idle_old', ['request_old'], 'succeeded', 'ses_one', 3_000),
      user('request_new', 'ses_one', 4_000), assistant('assistant_new', 'request_new', 'Nova.', 'ses_one', 5_000), idle('idle_new', ['request_new'], 'interrupted', 'ses_one', 6_000),
    ];
    const progressEvents: OpenCodeRuntimeEvent[] = [
      { sessionId: 'ses_one', eventId: 'old:todo', eventType: 'message.part.updated', eventTimestamp: 2_500, taskProgressRequestId: 'request_old', taskProgressMode: 'committed', taskProgress: [{ content: 'Etapa histórica', status: 'completed' }] },
      { sessionId: 'ses_one', eventId: 'new:todo', eventType: 'message.part.updated', eventTimestamp: 5_500, taskProgressRequestId: 'request_new', taskProgressMode: 'committed', taskProgress: [{ content: 'Etapa interrompida', status: 'executing' }, { content: 'Etapa futura', status: 'pending' }] },
    ];
    const conclusions = taskConclusionsFromHistory(history, [], 'ses_one', [], progressEvents);
    expect(conclusions.map((item) => item.requestIds[0])).toEqual(['request_new', 'request_old']);
    expect(conclusions[0]?.taskProgress?.steps.map((step) => step.status)).toEqual(['interrupted', 'pending']);
    expect(conclusions[1]?.taskProgress?.steps.map((step) => step.status)).toEqual(['completed']);
    expect(taskConclusionsFromHistory(history, [], 'ses_other', [], progressEvents)).toEqual([]);
  });

  it('prioriza o parentID oficial da conclusão quando requestIDs lista múltiplos IDs', () => {
    const history = [
      user('user_legal_review', 'ses_youdj_legal', 1_000),
      assistant('assistant_legal_review', 'user_legal_review', 'Revisão dos documentos legais concluída.', 'ses_youdj_legal', 8_000),
      user('user_followup', 'ses_youdj_legal', 9_000),
      assistant('assistant_followup', 'user_followup', 'Resposta de outra requisição.', 'ses_youdj_legal', 10_000),
      { info: { id: 'idle_legal', sessionID: 'ses_youdj_legal', role: 'idle', outcome: 'succeeded', parentID: 'user_legal_review', requestIDs: ['user_legal_review', 'user_followup'], time: { created: 11_000 } }, parts: [] },
    ];
    const progressEvents: OpenCodeRuntimeEvent[] = [
      { sessionId: 'ses_youdj_legal', eventId: 'todo_legal', eventType: 'message.part.updated', eventTimestamp: 7_000, taskProgressRequestId: 'user_legal_review', taskProgressMode: 'committed', taskProgress: [{ content: 'Revisar termos legais', status: 'completed' }, { content: 'Conferir política de privacidade', status: 'completed' }] },
      { sessionId: 'ses_youdj_legal', eventId: 'todo_followup', eventType: 'message.part.updated', eventTimestamp: 10_500, taskProgressRequestId: 'user_followup', taskProgressMode: 'committed', taskProgress: [{ content: 'Checklist de acompanhamento', status: 'completed' }] },
    ];
    const [conclusion] = taskConclusionsFromHistory(history, [], 'ses_youdj_legal', [], progressEvents);
    expect(conclusion).toMatchObject({
      requestId: 'user_legal_review', responseMessageId: 'assistant_legal_review',
      responseOriginal: 'Revisão dos documentos legais concluída.',
    });
    expect(conclusion?.taskProgress?.requestId).toBe('user_legal_review');
    expect(conclusion?.taskProgress?.steps.map((step) => step.content)).toEqual([
      'Revisar termos legais', 'Conferir política de privacidade',
    ]);
  });
});
