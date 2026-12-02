// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Studio3DMechanicalPreparation } from './Studio3DMechanicalPreparation';
import type { Studio3DComponentDefinition, Studio3DGeometryNodeBinding, Studio3DMechanicalProfile } from '../types';

const assetId = 'a'.repeat(64);
const nodes: Studio3DGeometryNodeBinding[] = [
  { id: 'node:root', assetId, name: 'Scene', parentNodeId: null, assignable: false, center: null, bounds: null },
  { id: 'node:root/0', assetId, name: 'body', parentNodeId: 'node:root', assignable: true, center: [0, 1, 0], bounds: { min: [-1, 0.5, -0.3], max: [1, 1.5, 0.3] } },
  { id: 'node:root/1', assetId, name: 'wheel.front_left', parentNodeId: 'node:root', assignable: true, center: [0.5, 0.5, 0.6], bounds: { min: [0.1, 0.1, 0.5], max: [0.9, 0.9, 0.7] } },
];
const components: Studio3DComponentDefinition[] = [
  { id: 'body.main', name: 'Carroceria', componentType: 'body', parentComponentId: null, geometryNodeIds: ['node:root/0'], materialIds: [], coordinateSpace: 'parent_local', geometryOrigin: [0, 1, 0], geometryOriginSpace: 'model_local', position: [0, 1, 0], orientationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1], pivotSpace: 'component_local', pivot: [0, 0, 0], motionType: 'fixed', movementAxisSpace: 'component_local', movementAxis: null },
  { id: 'wheel.front_left', name: 'Roda dianteira esquerda', componentType: 'wheel', parentComponentId: 'body.main', geometryNodeIds: ['node:root/1'], materialIds: [], coordinateSpace: 'parent_local', geometryOrigin: [0.5, 0.5, 0.6], geometryOriginSpace: 'model_local', position: [0.5, -0.5, 0.6], orientationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1], pivotSpace: 'component_local', pivot: [0, 0, 0], motionType: 'rotation', movementAxisSpace: 'component_local', movementAxis: [0, 0, 1] },
];
const profile: Studio3DMechanicalProfile = {
  schemaVersion: 1, profileId: 'vehicle.fixture', name: 'Perfil fixture', version: '1.0',
  coordinateSystem: { frame: 'glb_model_local', units: 'm', upAxis: 'Y', forwardAxis: 'X' },
  vehicleBounds: { min: [-1, 0.1, -0.3], max: [1, 1.5, 0.7], tolerance: [0.01, 0.01, 0.01] },
  requiredClearance: 0.02,
  wheelMounts: [{ id: 'mount.front_left', name: 'Dianteira esquerda', wheelCenter: [0.5, 0.5, 0.6], axleAxis: [0, 0, 1], suspensionAxis: [0, -1, 0], compressionTravel: 0.1, extensionTravel: 0.2, centerTolerance: 0.01, pivotTolerance: 0.01, axisToleranceDegrees: 1 }],
};

describe('associação read-only ao perfil mecânico', () => {
  it('associa roda e mostra bounds/curso sem alterar o arquivo externo', async () => {
    const onSave = vi.fn();
    const originalText = JSON.stringify(profile);
    const file = new File([originalText], 'vehicle-profile.json', { type: 'application/json' });
    Object.defineProperty(file, 'arrayBuffer', {
      value: async () => new TextEncoder().encode(originalText).buffer,
    });
    render(<Studio3DMechanicalPreparation assetId={assetId} components={components} nodes={nodes} onSave={onSave} />);

    fireEvent.change(screen.getByLabelText('Selecionar perfil mecânico externo'), { target: { files: [file] } });
    expect(await screen.findByText(/Perfil fixture · v1.0/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Ponto de montagem para Roda dianteira esquerda'), { target: { value: 'mount.front_left' } });

    expect(await screen.findByText('Compatível dentro dos limites do perfil')).toBeTruthy();
    expect(screen.getByText(/Nenhuma sobreposição AABB foi encontrada no curso contínuo/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Salvar associações' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    expect(onSave.mock.calls[0]?.[0]).toMatchObject({
      profileId: 'vehicle.fixture',
      profileName: 'Perfil fixture',
      profileVersion: '1.0',
      wheelMountAssignments: { 'wheel.front_left': 'mount.front_left' },
    });
    expect(new TextDecoder().decode(await file.arrayBuffer())).toBe(originalText);
  });
});
