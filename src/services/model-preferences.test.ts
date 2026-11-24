import { describe, expect, it } from 'vitest';
import { projectDefaultModel, sameModelSelection } from './model-preferences';

describe('modelo padrão global de projetos', () => {
  it('usa GPT-6 Luna Medium quando o workspace não tem escolha explícita', () => {
    expect(projectDefaultModel(null)).toEqual({ providerID: 'openai', modelID: 'gpt-6-luna', variant: 'medium' });
  });

  it('preserva uma escolha explícita do workspace', () => {
    const explicit = { providerID: 'openai', modelID: 'gpt-5.5', variant: 'high' };
    expect(projectDefaultModel(explicit)).toEqual(explicit);
    expect(projectDefaultModel(explicit)).not.toBe(explicit);
    expect(sameModelSelection(projectDefaultModel(explicit), explicit)).toBe(true);
    expect(sameModelSelection({ ...explicit, variant: 'low' }, explicit)).toBe(false);
  });
});
