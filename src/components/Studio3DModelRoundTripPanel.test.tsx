// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Studio3DModelRoundTripPanel } from './Studio3DModelRoundTripPanel';

afterEach(() => cleanup());

describe('painel de round-trip GLB', () => {
  it('exige validação P1 compatível para exportar um veículo', () => {
    render(<Studio3DModelRoundTripPanel filename="car.glb" mime="model/gltf-binary" componentCount={5}
      requiresP1Validation p1Saved p1Compatible={false} onExport={vi.fn()} />);
    expect((screen.getByRole('button', { name: 'Exportar + reimportar versão GLB' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Carregue o perfil P1/)).toBeTruthy();
  });

  it('permite executar o round-trip após compatibilidade P1 e identifica saída preservada', () => {
    const onExport = vi.fn();
    render(<Studio3DModelRoundTripPanel filename="car.glb" mime="model/gltf-binary" componentCount={5}
      requiresP1Validation p1Saved p1Compatible onExport={onExport}
      result={{
        status: 'preserved', outputBytes: null, outputAssetId: 'a'.repeat(64), components: [], sceneNodes: [],
        mechanicalPreparation: null, checks: [{ code: 'ok', severity: 'info', message: 'Geometria preservada.' }],
        sourceMeshCount: 5, outputMeshCount: 5, sourceMaterialSignatures: 2, outputMaterialSignatures: 2, maxPositionDelta: 0,
      }} />);
    const button = screen.getByRole('button', { name: 'Exportar + reimportar versão GLB' });
    expect((button as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(button);
    expect(onExport).toHaveBeenCalledOnce();
    expect(screen.getByText(/Round-trip validado; nova versão reimportada/)).toBeTruthy();
    expect(screen.getByText(/PBR|materiais|assinaturas/i)).toBeTruthy();
  });

  it('não oferece saída persistente se o relatório detectou perda', () => {
    render(<Studio3DModelRoundTripPanel filename="car.glb" mime="model/gltf-binary" componentCount={5}
      requiresP1Validation p1Saved p1Compatible onExport={vi.fn()}
      result={{
        status: 'warnings', outputBytes: null, outputAssetId: 'b'.repeat(64), components: [], sceneNodes: [],
        mechanicalPreparation: null, checks: [{ code: 'extension', severity: 'warning', message: 'Extensão opcional perdida.' }],
        sourceMeshCount: 5, outputMeshCount: 5, sourceMaterialSignatures: 2, outputMaterialSignatures: 2, maxPositionDelta: 0,
      }} />);
    expect(screen.getByText(/nenhuma nova versão foi gravada/)).toBeTruthy();
    expect(screen.getByText('Extensão opcional perdida.')).toBeTruthy();
  });
});
