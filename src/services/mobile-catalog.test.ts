import { describe, expect, it } from 'vitest';
import { buildMobileCatalogModelOptions, buildMobileCatalogTargets, diagnoseMobileModelCatalog } from './mobile-catalog';
import type { ProviderCatalogSnapshot } from './opencode';

const providers: ProviderCatalogSnapshot = {
  catalog: {
    all: [{ id: 'openai', models: { 'gpt-test': { id: 'gpt-test', capabilities: { input: { text: true }, output: { text: true } }, variants: { default: {} } } } }],
    connected: ['openai'],
  },
  configured: { providers: [] },
  authMethods: {},
  accounts: {},
};

describe('buildMobileCatalogTargets', () => {
  it('publishes project/worktree records plus only real sessions, independent of slot session state', () => {
    const targets = buildMobileCatalogTargets([
      {
        projectId: 'project-task', worktreeId: 'worktree-task', directory: 'C:\\Projects\\task',
        projectLabel: 'normandy-task-continuation', worktreeLabel: 'feature/task',
        sessions: [{ id: 'ses_task_1', title: 'Continuação' }], modelBySession: {}, defaultModel: null, providers, providerCatalogFailed: false,
      },
      {
        projectId: 'project-riff', worktreeId: 'worktree-riff', directory: 'C:\\Projects\\riff',
        projectLabel: 'RIFFSHOT-RACING-V2', worktreeLabel: 'main',
        sessions: [{ id: 'ses_riff_1', title: 'Corrida' }], modelBySession: {}, defaultModel: null, providers, providerCatalogFailed: false,
      },
    ]);

    expect(targets.map(({ projectId, worktreeId, sessionId }) => [projectId, worktreeId, sessionId])).toEqual([
      ['project-task', 'worktree-task', null],
      ['project-task', 'worktree-task', 'ses_task_1'],
      ['project-riff', 'worktree-riff', null],
      ['project-riff', 'worktree-riff', 'ses_riff_1'],
    ]);
    expect(targets.every((target) => target.sessionId === null || target.sessionId.startsWith('ses_'))).toBe(true);
  });

  it('keeps real sessions selectable without a model and marks model readiness only when verified', () => {
    const targets = buildMobileCatalogTargets([{
      projectId: 'project-a', worktreeId: 'worktree-a', directory: 'C:\\Projects\\a',
      projectLabel: 'Projeto A', worktreeLabel: 'main',
      sessions: [{ id: 'ses_without_model', title: 'Sem modelo' }, { id: 'ses_with_model', title: 'Com modelo' }],
      modelBySession: { ses_with_model: { providerID: 'openai', modelID: 'gpt-test', variant: 'default' } },
      defaultModel: null, providers, providerCatalogFailed: false,
    }]);

    expect(targets[0]).toMatchObject({ sessionId: null, sessionTitle: null, modelLabel: null, providerReady: false });
    expect(targets[1]).toMatchObject({ sessionId: 'ses_without_model', modelLabel: null, providerReady: false });
    expect(targets[2]).toMatchObject({ sessionId: 'ses_with_model', modelVariant: null, modelLabel: 'openai/gpt-test', providerReady: true });
  });

  it('keeps real targets publishable when OpenCode titles contain control characters or long Unicode text', () => {
    const targets = buildMobileCatalogTargets([{
      projectId: 'project-a', worktreeId: 'worktree-a', directory: 'C:\\Projects\\a',
      projectLabel: 'Projeto\n' + '🏁'.repeat(60), worktreeLabel: 'main',
      sessions: [{ id: 'ses_real_title', title: '\n' + '🏎️'.repeat(60) }],
      modelBySession: {}, defaultModel: null, providers, providerCatalogFailed: false,
    }]);

    expect(targets[0]?.sessionId).toBeNull();
    expect(targets[1]?.sessionId).toBe('ses_real_title');
    expect(targets[1]?.sessionTitle).not.toMatch(/[\u0000-\u001f\u007f]/);
    expect(new TextEncoder().encode(targets[1]?.sessionTitle ?? '').length).toBeLessThanOrEqual(160);
    expect(new TextEncoder().encode(targets[0]?.projectLabel ?? '').length).toBeLessThanOrEqual(160);
  });
});

describe('buildMobileCatalogModelOptions', () => {
  it('publishes only connected text-capable models scoped to each worktree and keeps explicit variants', () => {
    const modelOptions = buildMobileCatalogModelOptions([{
      projectId: 'project-a', worktreeId: 'worktree-a', directory: 'C:\\Projects\\a',
      projectLabel: 'Projeto A', worktreeLabel: 'main', sessions: [], modelBySession: {}, defaultModel: null,
      providers: {
        ...providers,
        catalog: {
          connected: ['openai'],
          all: [{ id: 'openai', name: 'OpenAI', models: {
            'gpt-chat': { id: 'gpt-chat', name: 'GPT Chat', capabilities: { input: { text: true }, output: { text: true } }, variants: { default: {}, high: {} } },
            'image-only': { id: 'image-only', capabilities: { input: { image: true } }, variants: {} },
            'text-no-output': { id: 'text-no-output', capabilities: { input: { text: true }, output: { text: false } }, variants: {} },
            'text-output-unknown': { id: 'text-output-unknown', capabilities: { input: { text: true } }, variants: {} },
          } }, { id: 'not-connected', models: { 'other-model': { id: 'other-model', capabilities: { input: { text: true } } } } }],
        },
      },
      providerCatalogFailed: false,
    }]);

    expect(modelOptions).toEqual([{
      projectId: 'project-a', worktreeId: 'worktree-a', providerId: 'openai', providerLabel: 'OpenAI',
      modelId: 'gpt-chat', modelLabel: 'GPT Chat', variants: ['high'],
    }]);
  });
});

describe('diagnoseMobileModelCatalog', () => {
  const worktree = {
    projectId: 'project-qa', worktreeId: 'worktree-mobile', directory: 'C:\\Projects\\Normandy-Mobile-Android',
    projectLabel: 'normandy-task-continuation', worktreeLabel: 'Normandy-Mobile-Android',
    sessions: [], modelBySession: {}, defaultModel: null,
  };

  it('does not conflate an authenticated catalog query failure with an empty connected-provider list', () => {
    const failed = diagnoseMobileModelCatalog({ ...worktree, providers: null, providerCatalogFailed: true }, []);
    expect(failed.state).toBe('provider_query_failed');

    const noProvider = diagnoseMobileModelCatalog({
      ...worktree,
      providers: { ...providers, catalog: { ...providers.catalog, connected: [] } },
      providerCatalogFailed: false,
    }, []);
    expect(noProvider.state).toBe('no_connected_provider');

    const noTextModel = diagnoseMobileModelCatalog({
      ...worktree,
      providers: { ...providers, catalog: { ...providers.catalog, all: [], connected: ['openai'] } },
      providerCatalogFailed: false,
    }, []);
    expect(noTextModel.state).toBe('no_connected_text_model');
  });

  it('reports GPT-6 Luna Medium only when present in the connected worktree model options', () => {
    const diagnostic = diagnoseMobileModelCatalog({ ...worktree, providers, providerCatalogFailed: false }, [{
      projectId: worktree.projectId, worktreeId: worktree.worktreeId, providerId: 'catalog-provider',
      providerLabel: 'Catalog provider', modelId: 'catalog-model', modelLabel: 'GPT-6 Luna', variants: ['medium'],
    }]);
    expect(diagnostic).toEqual({
      projectLabel: worktree.projectLabel,
      worktreeLabel: worktree.worktreeLabel,
      state: 'models_available',
      connectedProviderCount: 1,
      connectedTextModelCount: 1,
      gpt6LunaMediumAvailable: true,
    });
  });
});
