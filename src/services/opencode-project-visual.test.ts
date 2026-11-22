import { afterEach, expect, it, vi } from 'vitest';

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

import { openCode } from './opencode';

afterEach(() => invokeMock.mockReset());

it('expõe projectVisualAnalyses e a encaminha para o comando de listagem por projeto e sessão', async () => {
  invokeMock.mockResolvedValue([]);
  expect(typeof openCode.projectVisualAnalyses).toBe('function');
  await openCode.projectVisualAnalyses('C:/work/site', 'ses_project');
  expect(invokeMock).toHaveBeenCalledWith('project_visual_analysis_list', { directory: 'C:/work/site', sessionId: 'ses_project' });
});

it('encaminha provider, modelo e variante selecionados à análise visual do projeto', async () => {
  invokeMock.mockResolvedValue({});
  const model = { providerID: 'openai', modelID: 'gpt-5.5', variant: 'high' };
  await openCode.runProjectVisualAnalysis('C:/work/site', 'ses_project', 'visual-1', 'attachments', [], model);
  expect(invokeMock).toHaveBeenCalledWith('project_visual_analysis_run', {
    directory: 'C:/work/site', sessionId: 'ses_project', analysisId: 'visual-1', sourceKind: 'attachments', attachments: [],
    providerId: 'openai', modelId: 'gpt-5.5', variant: 'high',
  });
  await openCode.projectVisualAnalysis('C:/work/site', 'ses_project', 'visual-1');
  expect(invokeMock).toHaveBeenLastCalledWith('project_visual_analysis_get', { directory: 'C:/work/site', sessionId: 'ses_project', analysisId: 'visual-1' });
});

it('encaminha inventário e associações visuais com o contexto completo selecionado', async () => {
  invokeMock.mockResolvedValue({});
  await openCode.projectSourceIndex('project-1', 'worktree-1', 'ses_project', 'C:/work/site');
  expect(invokeMock).toHaveBeenNthCalledWith(1, 'project_source_index', {
    projectId: 'project-1', worktreeId: 'worktree-1', sessionId: 'ses_project', directory: 'C:/work/site',
  });
  await openCode.projectVisualCodeAssociations(
    'project-1', 'worktree-1', 'ses_project', 'visual-1', 'C:/work/site',
  );
  expect(invokeMock).toHaveBeenNthCalledWith(2, 'project_visual_code_associations', {
    projectId: 'project-1', worktreeId: 'worktree-1', sessionId: 'ses_project',
    analysisId: 'visual-1', directory: 'C:/work/site',
  });
  await openCode.projectVisualCodeAssociationHistory(
    'project-1', 'worktree-1', 'ses_project', 'C:/work/site',
  );
  expect(invokeMock).toHaveBeenNthCalledWith(3, 'project_visual_code_associations_list', {
    projectId: 'project-1', worktreeId: 'worktree-1', sessionId: 'ses_project', directory: 'C:/work/site',
  });
  await openCode.projectVisualCodeAssociationsRendered(
    'project-1', 'worktree-1', 'ses_project', 'visual-1', 'C:/work/site', '/dashboard',
  );
  expect(invokeMock).toHaveBeenNthCalledWith(4, 'project_visual_code_associations_rendered', {
    projectId: 'project-1', worktreeId: 'worktree-1', sessionId: 'ses_project',
    analysisId: 'visual-1', directory: 'C:/work/site', route: '/dashboard',
  });
});

it('recupera diagnóstico rejeitado e revalida mapa editado apenas localmente', async () => {
  invokeMock.mockResolvedValue({});
  await openCode.rejectedProjectVisualAnalysis('C:/work/site', 'ses_project', 'visual-rejected');
  expect(invokeMock).toHaveBeenNthCalledWith(1, 'project_visual_analysis_rejected_get', {
    directory: 'C:/work/site', sessionId: 'ses_project', analysisId: 'visual-rejected',
  });
  await openCode.rejectedProjectVisualAnalyses('C:/work/site', 'ses_project');
  expect(invokeMock).toHaveBeenNthCalledWith(2, 'project_visual_analysis_rejected_list', {
    directory: 'C:/work/site', sessionId: 'ses_project',
  });
  await openCode.replayRejectedProjectVisualAnalysis(
    'C:/work/site', 'ses_project', 'visual-rejected', '{"schemaVersion":2}',
  );
  expect(invokeMock).toHaveBeenNthCalledWith(3, 'project_visual_analysis_replay_rejected', {
    directory: 'C:/work/site', sessionId: 'ses_project', analysisId: 'visual-rejected', correctedJson: '{"schemaVersion":2}',
  });
});
