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
