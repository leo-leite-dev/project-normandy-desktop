import { describe, expect, it } from 'vitest';
import { modelSelectionFromHistory } from './opencode';

describe('normalização da seleção de modelo restaurada do histórico OpenCode', () => {
  it('trata a variante default do histórico como ausência de variante explícita', () => {
    expect(modelSelectionFromHistory({ providerID: 'normandy-mock', modelID: 'phase3-mock', variant: 'default' }))
      .toEqual({ providerID: 'normandy-mock', modelID: 'phase3-mock' });
  });

  it('preserva uma variante nomeada explicitamente armazenada', () => {
    expect(modelSelectionFromHistory({ providerID: 'normandy-mock', modelID: 'phase3-mock', variant: 'high' }))
      .toEqual({ providerID: 'normandy-mock', modelID: 'phase3-mock', variant: 'high' });
  });

  it('rejeita metadados históricos sem provider ou model válidos', () => {
    expect(modelSelectionFromHistory({ providerID: 'normandy-mock', modelID: '' })).toBeNull();
    expect(modelSelectionFromHistory(null)).toBeNull();
  });
});
