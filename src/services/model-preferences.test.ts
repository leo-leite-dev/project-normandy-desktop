import { describe, expect, it } from 'vitest';
import { projectDefaultModel, resolveProjectModelPreference, sameModelSelection } from './model-preferences';

describe('modelo padrão global de projetos', () => {
  it('não inventa uma escolha de modelo quando o workspace ainda não tem preferência', () => {
    expect(projectDefaultModel(null)).toBeNull();
  });

  it('preserva uma escolha explícita do workspace', () => {
    const explicit = { providerID: 'openai', modelID: 'gpt-5.5', variant: 'high' };
    expect(projectDefaultModel(explicit)).toEqual(explicit);
    expect(projectDefaultModel(explicit)).not.toBe(explicit);
    expect(sameModelSelection(projectDefaultModel(explicit), explicit)).toBe(true);
    expect(sameModelSelection({ ...explicit, variant: 'low' }, explicit)).toBe(false);
  });

  it('mantém uma preferência configurada e recupera uma inválida pelo default configurado', () => {
    const configuredProviders = [
      { id: 'openai', models: { 'gpt-5.5': {}, 'gpt-5.5-codex': {} } },
    ];
    const validPreference = { providerID: 'openai', modelID: 'gpt-5.5', variant: 'high' };
    const configuredDefault = { providerID: 'openai', modelID: 'gpt-5.5-codex', variant: 'fast' };

    expect(resolveProjectModelPreference(validPreference, configuredDefault, configuredProviders)).toEqual(validPreference);
    expect(resolveProjectModelPreference({ providerID: 'openai', modelID: 'gpt-6-luna', variant: 'medium' }, configuredDefault, configuredProviders)).toEqual({ providerID: 'openai', modelID: 'gpt-5.5-codex' });
    expect(resolveProjectModelPreference(null, null, configuredProviders)).toBeNull();
  });
});
