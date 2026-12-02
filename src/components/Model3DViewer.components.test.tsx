// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({ parse: vi.fn(), render: vi.fn(), frames: [] as FrameRequestCallback[] }));
vi.mock('three', async (importOriginal) => {
  const actual = await importOriginal<typeof import('three')>();
  return { ...actual, WebGLRenderer: class {
    domElement: HTMLCanvasElement;
    constructor(options: { canvas: HTMLCanvasElement }) { this.domElement = options.canvas; }
    setPixelRatio() {} setClearColor() {} setSize() {} render = harness.render; dispose() {}
  } };
});
vi.mock('three/addons/loaders/GLTFLoader.js', () => ({ GLTFLoader: class { parse = harness.parse; } }));
vi.mock('three/addons/controls/OrbitControls.js', async () => {
  const { Vector3 } = await import('three');
  return { OrbitControls: class {
    target = new Vector3();
    constructor(_camera: unknown, _canvas: HTMLCanvasElement) {}
    update() {} dispose() {}
  } };
});

import { BoxGeometry, Group, Mesh, MeshBasicMaterial, Quaternion } from 'three';
import { Model3DViewer } from './Model3DViewer';
import { createStudio3DComponentDefinition, inspectStudio3DGeometryNodes } from '../services/studio3d-components';
import { createStudio3DItem, linkStudio3DModelFile, listStudio3DItems, setStudio3DModelComponents } from '../services/studio3d-library';
import type { Studio3DComponentDefinition, Studio3DGeometryNodeBinding } from '../types';

const header = new Uint8Array(12);
header.set([0x67, 0x6c, 0x54, 0x46]);
new DataView(header.buffer).setUint32(8, 12, true);
const vehicleAssetId = 'f'.repeat(64);
const model = { filename: 'five-part-car.glb', mime: 'model/gltf-binary', dataUrl: `data:model/gltf-binary;base64,${btoa(String.fromCharCode(...header))}`, assetId: vehicleAssetId };
const partNames = ['body.main', 'wheel.front_left', 'wheel.front_right', 'wheel.rear_left', 'wheel.rear_right'] as const;
let fixture: { scene: Group; parts: Map<string, Mesh> };

function makeVehicleFixture() {
  const scene = new Group();
  const material = new MeshBasicMaterial();
  const body = new Mesh(new BoxGeometry(4, 1, 2), material);
  body.name = 'body.main';
  body.position.set(0, 0.8, 0);
  scene.add(body);
  const parts = new Map<string, Mesh>([[body.name, body]]);
  const wheelPositions = [[1.2, 0.3, 1.1], [1.2, 0.3, -1.1], [-1.2, 0.3, 1.1], [-1.2, 0.3, -1.1]] as const;
  partNames.slice(1).forEach((name, index) => {
    const wheel = new Mesh(new BoxGeometry(0.8, 0.8, 0.4), material);
    wheel.name = name;
    const position = wheelPositions[index]!;
    wheel.position.set(position[0], position[1], position[2]);
    scene.add(wheel);
    parts.set(name, wheel);
  });
  return { scene, parts };
}

function definitionsFor(scene: Group): Studio3DComponentDefinition[] {
  const inventory = inspectStudio3DGeometryNodes(scene, vehicleAssetId);
  const findNode = (name: string): Studio3DGeometryNodeBinding & { center: [number, number, number] } => {
    const node = inventory.bindings.find((candidate) => candidate.name === name && candidate.assignable);
    if (!node?.center) throw new Error(`Fixture GLB não tem o nó ${name}.`);
    return { ...node, center: node.center };
  };
  const bodyNode = findNode('body.main');
  const definitions = [createStudio3DComponentDefinition({
    id: 'body.main', name: 'Carroceria', componentType: 'body', geometryNodeId: bodyNode.id,
    parentComponentId: null, nodeCenter: bodyNode.center, currentComponents: [],
  })];
  for (const name of partNames.slice(1)) {
    const node = findNode(name);
    definitions.push(createStudio3DComponentDefinition({
      id: name, name, componentType: 'wheel', geometryNodeId: node.id,
      parentComponentId: 'body.main', nodeCenter: node.center, currentComponents: definitions,
    }));
  }
  return definitions;
}

function worldMatrix(mesh: Mesh): number[] {
  mesh.updateWorldMatrix(true, false);
  return [...mesh.matrixWorld.elements];
}

describe('montagem editável no viewer GLB', () => {
  beforeEach(() => {
    fixture = makeVehicleFixture();
    harness.parse.mockReset();
    harness.render.mockReset();
    harness.frames = [];
    harness.parse.mockImplementation((_bytes: ArrayBuffer, _path: string, onLoad: (gltf: { scene: Group; animations: [] }) => void) => {
      onLoad({ scene: fixture.scene, animations: [] });
    });
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { harness.frames.push(callback); return harness.frames.length; });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
  });
  afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); });

  it('associa cinco nós GLB e altera só a roda selecionada, mantendo carroceria e as outras rodas', async () => {
    const definitions = definitionsFor(fixture.scene);
    const onSceneNodes = vi.fn();
    const onError = vi.fn();
    const onComponentBindingError = vi.fn();
    const onInspection = vi.fn();
    const firstViewer = render(<Model3DViewer model={model} componentDefinitions={definitions}
      onSceneNodes={onSceneNodes} onComponentBindingError={onComponentBindingError} onInspection={onInspection} onError={onError} />);
    await waitFor(() => expect(onSceneNodes).toHaveBeenCalledWith(expect.arrayContaining(partNames.map((name) => expect.objectContaining({ name, assignable: true })))));
    await waitFor(() => expect(onInspection).toHaveBeenCalled());
    await waitFor(() => expect(fixture.parts.get('wheel.front_left')?.parent?.name).toBe('NormandyContent:wheel.front_left'));
    const originalMatrices = new Map([...fixture.parts].map(([name, mesh]) => [name, worldMatrix(mesh)]));
    for (const [name, mesh] of fixture.parts) {
      const initial = worldMatrix(mesh);
      initial.forEach((value, index) => expect(value).toBeCloseTo(originalMatrices.get(name)![index]!, 7));
    }

    const halfAngle = Math.PI / 8;
    const rotation = new Quaternion(0, Math.sin(halfAngle), 0, Math.cos(halfAngle));
    const moved = definitions.map((component) => component.id === 'wheel.front_left' ? {
      ...component,
      position: [component.position[0] + 0.25, component.position[1], component.position[2]] as [number, number, number],
    } : component);
    firstViewer.rerender(<Model3DViewer model={model} componentDefinitions={moved}
      onSceneNodes={onSceneNodes} onComponentBindingError={onComponentBindingError} onInspection={onInspection} onError={onError} />);
    await waitFor(() => expect(worldMatrix(fixture.parts.get('wheel.front_left')!)).not.toEqual(originalMatrices.get('wheel.front_left')));
    const movedWheelMatrix = worldMatrix(fixture.parts.get('wheel.front_left')!);
    for (const name of ['body.main', 'wheel.front_right', 'wheel.rear_left', 'wheel.rear_right']) {
      worldMatrix(fixture.parts.get(name)! ).forEach((value, index) => expect(value, `translação isolada ${name} matrix[${index}]`).toBeCloseTo(originalMatrices.get(name)![index]!, 7));
    }

    const edited = moved.map((component) => component.id === 'wheel.front_left' ? {
      ...component,
      orientationQuaternion: [rotation.x, rotation.y, rotation.z, rotation.w] as [number, number, number, number],
      scale: [1.1, 1, 1] as [number, number, number],
      pivot: [0.1, 0, 0] as [number, number, number],
    } : component);
    firstViewer.rerender(<Model3DViewer model={model} componentDefinitions={edited}
      onSceneNodes={onSceneNodes} onComponentBindingError={onComponentBindingError} onInspection={onInspection} onError={onError} />);
    await waitFor(() => expect(worldMatrix(fixture.parts.get('wheel.front_left')!)).not.toEqual(movedWheelMatrix));
    expect(onComponentBindingError).toHaveBeenLastCalledWith(null);
    for (const name of ['body.main', 'wheel.front_right', 'wheel.rear_left', 'wheel.rear_right']) {
      worldMatrix(fixture.parts.get(name)! ).forEach((value, index) => expect(value, `${name} matrix[${index}]`).toBeCloseTo(originalMatrices.get(name)![index]!, 7));
    }

    const item = createStudio3DItem({ name: 'Modelo de teste com cinco peças', type: 'vehicle', purpose: 'rigging' });
    const assetId = vehicleAssetId;
    linkStudio3DModelFile(item.id, assetId, 'imported');
    const loadedNodes = onSceneNodes.mock.calls.at(-1)?.[0] as Studio3DGeometryNodeBinding[] | undefined;
    if (!loadedNodes) throw new Error('O viewer não informou os nós reais do GLB.');
    setStudio3DModelComponents(item.id, assetId, edited, loadedNodes);
    const reopenedDefinitions = listStudio3DItems()[0]?.modelComponents?.[assetId];
    expect(reopenedDefinitions).toEqual(edited);
    const savedWheelMatrix = worldMatrix(fixture.parts.get('wheel.front_left')!);
    firstViewer.unmount();

    fixture = makeVehicleFixture();
    const reopenedViewer = render(<Model3DViewer model={model} componentDefinitions={reopenedDefinitions!}
      onSceneNodes={onSceneNodes} onComponentBindingError={onComponentBindingError} onInspection={onInspection} onError={onError} />);
    await waitFor(() => expect(fixture.parts.get('wheel.front_left')?.parent?.name).toBe('NormandyContent:wheel.front_left'));
    worldMatrix(fixture.parts.get('wheel.front_left')!).forEach((value, index) => expect(value).toBeCloseTo(savedWheelMatrix[index]!, 7));
    for (const name of ['body.main', 'wheel.front_right', 'wheel.rear_left', 'wheel.rear_right']) {
      worldMatrix(fixture.parts.get(name)! ).forEach((value, index) => expect(value, `reabertura ${name} matrix[${index}]`).toBeCloseTo(originalMatrices.get(name)![index]!, 7));
    }
    await act(async () => { harness.frames.at(-1)?.(0); });
    reopenedViewer.unmount();
  });
});
