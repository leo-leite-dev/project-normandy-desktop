// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('three', async (loadOriginal) => {
  const actual = await loadOriginal<typeof import('three')>();
  return { ...actual, WebGLRenderer: class {
    setPixelRatio() {}
    setSize() {}
    render() {}
    dispose() {}
    forceContextLoss() {}
  } };
});

import { Studio3DMaterialLibrary } from './Studio3DMaterialLibrary';
import { listStudio3DMaterials } from '../services/studio3d-materials';

describe('interface da biblioteca PBR', () => {
  const onApply = vi.fn();
  beforeEach(() => { localStorage.clear(); onApply.mockReset(); });
  afterEach(() => cleanup());

  it('mostra presets em esferas Three.js, permite editar/salvar e restaurar', async () => {
    render(<Studio3DMaterialLibrary onApply={onApply} />);
    const neon = await screen.findByRole('button', { name: /Neon/ });
    fireEvent.click(neon);
    expect(onApply).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'Neon', emissive: '#b315dc' }));
    fireEvent.change(within(screen.getByLabelText('Editar material PBR')).getByRole('slider', { name: 'Metallic' }), { target: { value: '0.42' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar material' }));
    expect(await screen.findByText('Material salvo nesta biblioteca local.')).toBeTruthy();
    expect(listStudio3DMaterials()).toHaveLength(5);
    fireEvent.click(screen.getByRole('button', { name: 'Pré-visualizar modelo inteiro' }));
    expect(onApply).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'Neon', emissive: '#b315dc', metallic: 0.42 }));
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar prévia global' }));
    expect(onApply).toHaveBeenLastCalledWith(null);
    expect(screen.getAllByLabelText(/Prévia 3D de/).length).toBeGreaterThanOrEqual(5);
  });

  it('aplica o material escolhido somente à região selecionada e mantém desfazer/restaurar temporários', async () => {
    const onApplyToSelection = vi.fn().mockReturnValue(12);
    const onUndoRegionMaterial = vi.fn().mockReturnValue(true);
    const onRestoreRegionMaterials = vi.fn().mockReturnValue(12);
    render(<Studio3DMaterialLibrary onApply={onApply} regionSelection={{
      selectedFaceCount: 12, assignedFaceCount: 4, canUndoRegionMaterial: true,
      selectionMode: 'select',
    }} onApplyToSelection={onApplyToSelection} onUndoRegionMaterial={onUndoRegionMaterial}
    onRestoreRegionMaterials={onRestoreRegionMaterials} />);

    fireEvent.click(await screen.findByRole('button', { name: /Borracha/ }));
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar às faces selecionadas' }));
    expect(onApplyToSelection).toHaveBeenCalledWith(expect.objectContaining({ name: 'Borracha', metallic: 0, roughness: 0.88 }));
    expect(await screen.findByText(/aplicado temporariamente a 12 faces selecionadas/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Desfazer aplicação' }));
    expect(onUndoRegionMaterial).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar materiais originais' }));
    expect(onRestoreRegionMaterials).toHaveBeenCalledOnce();
    expect(await screen.findByText(/12 faces voltaram aos materiais originais/)).toBeTruthy();
  });
});
