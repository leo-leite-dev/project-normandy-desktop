import { describe, expect, it } from 'vitest';
import { personalProvidersWithConfiguredModels, zeroCostImageGenerators } from './opencode';

describe('catálogo de modelos pessoais', () => {
  it('não usa modelos globais do provider quando a configuração pessoal não os lista', () => {
    const providers = personalProvidersWithConfiguredModels({
      connected: ['openai', 'vercel'],
      all: [
        { id: 'openai', name: 'OpenAI', models: { 'gpt-6-luna': { id: 'gpt-6-luna' } } },
        { id: 'vercel', name: 'Vercel', models: { 'openai/gpt-6-luna-fast': { id: 'openai/gpt-6-luna-fast' } } },
        { id: 'opencode-go', name: 'OpenCode Go', models: { 'gpt-6-luna': { id: 'gpt-6-luna' } } },
      ],
    }, {
      providers: [{ id: 'openai', models: { 'gpt-6-luna': { id: 'gpt-6-luna' } } }],
    });

    expect(providers.find((provider) => provider.id === 'openai')?.models).toHaveProperty('gpt-6-luna');
    expect(providers.find((provider) => provider.id === 'vercel')?.models).toEqual({});
    expect(providers.find((provider) => provider.id === 'opencode-go')?.models).toEqual({});
  });

  it('mantém OpenAI selecionável para autenticação mesmo sem conexão nem modelos configurados', () => {
    const providers = personalProvidersWithConfiguredModels({
      connected: ['nvidia'],
      all: [
        { id: 'openai', name: 'OpenAI', models: {} },
        { id: 'nvidia', name: 'NVIDIA', models: {} },
      ],
    }, { providers: [] });
    expect(providers.map((provider) => provider.id)).toContain('openai');
    expect(providers.find((provider) => provider.id === 'openai')?.models).toEqual({});
  });

  it('só marca como gerador autônomo um modelo NVIDIA conectado/configurado com input e output visual e custo zero', () => {
    const catalog = personalProvidersWithConfiguredModels({
      connected: ['nvidia', 'openai'],
      all: [
        { id: 'nvidia', name: 'NVIDIA', models: {
          'qwen-image-edit': { id: 'qwen-image-edit', name: 'Qwen Image Edit', modalities: { input: ['text', 'image'], output: ['image'] }, cost: { input: 0, output: 0 } },
          'qwen-image': { id: 'qwen-image', name: 'Qwen Image', modalities: { input: ['text'], output: ['image'] }, cost: { input: 0, output: 0 } },
        } },
        { id: 'openai', name: 'OpenAI', models: {
          'gpt-image': { id: 'gpt-image', modalities: { input: ['text', 'image'], output: ['image'] }, cost: { input: 5, output: 30 } },
        } },
      ],
    }, {
      providers: [
        { id: 'nvidia', models: {
          'qwen-image-edit': { id: 'qwen-image-edit', capabilities: { input: { text: true, image: true } } },
          'qwen-image': { id: 'qwen-image', capabilities: { input: { text: true, image: false } } },
        } },
        { id: 'openai', models: { 'gpt-image': { id: 'gpt-image', capabilities: { input: { text: true, image: true } } } } },
      ],
    });

    expect(zeroCostImageGenerators(catalog, ['nvidia', 'openai'])).toEqual([
      { providerID: 'nvidia', modelID: 'qwen-image-edit', providerName: 'NVIDIA', modelName: 'Qwen Image Edit' },
    ]);
  });

  it('não oferece modelo image-only do registry que não esteja na configuração efetiva do perfil', () => {
    const catalog = personalProvidersWithConfiguredModels({
      connected: ['nvidia'],
      all: [{ id: 'nvidia', name: 'NVIDIA', models: {
        'qwen/qwen-image-edit': { id: 'qwen/qwen-image-edit', name: 'Qwen Image Edit', modalities: { input: ['text', 'image'], output: ['image'] }, cost: { input: 0, output: 0 } },
      } }],
    }, { providers: [] });

    expect(zeroCostImageGenerators(catalog, ['nvidia'])).toEqual([]);
  });
});
