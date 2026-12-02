// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Studio3DComponentEditor } from './Studio3DComponentEditor';
import type { Studio3DComponentDefinition, Studio3DGeometryNodeBinding } from '../types';

const nodes: Studio3DGeometryNodeBinding[] = [
  { id: 'node:root', assetId: 'a'.repeat(64), name: 'Scene', parentNodeId: null, assignable: false, center: null },
  { id: 'node:root/0', assetId: 'a'.repeat(64), name: 'body.main', parentNodeId: 'node:root', assignable: true, center: [0.5, 0, 0] },
  { id: 'node:root/1', assetId: 'a'.repeat(64), name: 'wheel.front_left', parentNodeId: 'node:root', assignable: true, center: [1, 0, 1] },
];

function EditorHarness({ onSaved }: { onSaved: (definitions: readonly Studio3DComponentDefinition[]) => void }) {
  const [components, setComponents] = useState<Studio3DComponentDefinition[]>([]);
  const [saved, setSaved] = useState<Studio3DComponentDefinition[]>([]);
  return <Studio3DComponentEditor assetId={'a'.repeat(64)} nodes={nodes} components={components} savedComponents={saved}
    onChange={setComponents} onSave={() => { setSaved(components); onSaved(components); }} />;
}

describe('editor de hierarquia de componentes GLB', () => {
  it('cria peças ligadas a nós reais, permite transform local/pivô/eixo e salva o rascunho', async () => {
    const onSaved = vi.fn();
    render(<EditorHarness onSaved={onSaved} />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Nó GLB disponível' }), { target: { value: 'node:root/0' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Nome do novo componente' }), { target: { value: 'Carroceria' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Tipo do novo componente' }), { target: { value: 'body' } });
    fireEvent.click(screen.getByRole('button', { name: 'Criar componente' }));
    await screen.findByRole('button', { name: /Carroceria/ });

    fireEvent.change(screen.getByRole('combobox', { name: 'Nó GLB disponível' }), { target: { value: 'node:root/1' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Nome do novo componente' }), { target: { value: 'Roda dianteira esquerda' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Tipo do novo componente' }), { target: { value: 'wheel' } });
    const parentSelect = screen.getByRole('combobox', { name: 'Pai do novo componente' }) as HTMLSelectElement;
    fireEvent.change(parentSelect, { target: { value: parentSelect.options[1]?.value } });
    fireEvent.click(screen.getByRole('button', { name: 'Criar componente' }));
    await screen.findByRole('button', { name: /Roda dianteira esquerda/ });
    fireEvent.click(screen.getByRole('button', { name: /Roda dianteira esquerda/ }));
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Origem / posição local ao pai X' }), { target: { value: '1.25' } });
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Escala local Y' }), { target: { value: '1.1' } });
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Pivô no espaço local do componente X' }), { target: { value: '0.05' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Tipo de movimento do componente' }), { target: { value: 'rotation' } });
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Eixo no espaço local do componente X' }), { target: { value: '0' } });
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Eixo no espaço local do componente Y' }), { target: { value: '1' } });

    fireEvent.click(screen.getByRole('button', { name: 'Salvar estrutura' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    const saved = onSaved.mock.calls[0]?.[0] as Studio3DComponentDefinition[];
    expect(saved).toHaveLength(2);
    expect(saved.map((component) => component.geometryNodeIds)).toEqual([['node:root/0'], ['node:root/1']]);
    expect(saved[1]).toMatchObject({
      parentComponentId: saved[0]?.id,
      position: [1.25, 0, 1],
      geometryOrigin: [1, 0, 1],
      scale: [1, 1.1, 1],
      pivot: [0.05, 0, 0],
      motionType: 'rotation',
      movementAxis: [0, 1, 0],
      coordinateSpace: 'parent_local',
      geometryOriginSpace: 'model_local',
      pivotSpace: 'component_local',
      movementAxisSpace: 'component_local',
    });
  });
});
