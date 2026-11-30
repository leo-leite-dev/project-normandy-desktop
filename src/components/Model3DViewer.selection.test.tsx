// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const testHarness = vi.hoisted(() => ({
  parse: vi.fn(),
  render: vi.fn(),
  disposeRenderer: vi.fn(),
  loseRendererContext: vi.fn(),
  cancelFrame: vi.fn(),
  frames: [] as FrameRequestCallback[],
}));

vi.mock('three', async (importOriginal) => {
  const three = await importOriginal<typeof import('three')>();
  return {
    ...three,
    WebGLRenderer: class {
      domElement: HTMLCanvasElement;
      constructor(options: { canvas: HTMLCanvasElement }) { this.domElement = options.canvas; }
      setPixelRatio() {}
      setClearColor() {}
      setSize() {}
      render = testHarness.render;
      dispose = testHarness.disposeRenderer;
      forceContextLoss = testHarness.loseRendererContext;
    },
  };
});
vi.mock('three/addons/loaders/GLTFLoader.js', () => ({
  GLTFLoader: class { parse = testHarness.parse; },
}));
vi.mock('three/addons/controls/OrbitControls.js', async () => {
  const { Vector3 } = await import('three');
  return { OrbitControls: class {
    camera: { lookAt: (target: unknown) => void; updateMatrixWorld: (force?: boolean) => void };
    target = new Vector3();
    enabled = true;
    constructor(camera: { lookAt: (target: unknown) => void; updateMatrixWorld: (force?: boolean) => void }) { this.camera = camera; }
    update() { this.camera.lookAt(this.target); this.camera.updateMatrixWorld(true); }
    dispose() {}
  } };
});

import { BoxGeometry, Group, Mesh, MeshBasicMaterial } from 'three';
import { createRef } from 'react';
import { Model3DViewer, type Model3DViewerHandle } from './Model3DViewer';
import type { Studio3DMaterial } from '../services/studio3d-materials';

const header = new Uint8Array(12);
header.set([0x67, 0x6c, 0x54, 0x46]);
new DataView(header.buffer).setUint32(8, 12, true);
const model = {
  filename: 'selection-fixture.glb',
  mime: 'model/gltf-binary',
  dataUrl: `data:model/gltf-binary;base64,${btoa(String.fromCharCode(...header))}`,
};
let sourceMesh: Mesh | null = null;

function loadFixture(): void {
  testHarness.parse.mockImplementation((_data: ArrayBuffer, _path: string, onLoad: (gltf: { scene: Group; animations: [] }) => void) => {
    const scene = new Group();
    sourceMesh = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    scene.add(sourceMesh);
    onLoad({ scene, animations: [] });
  });
}

async function pointAtCanvasCenter(canvas: HTMLCanvasElement): Promise<void> {
  Object.defineProperty(canvas, 'getBoundingClientRect', { configurable: true, value: () => ({
    x: 0, y: 0, left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300, toJSON: () => ({}),
  }) });
  fireEvent.pointerDown(canvas, { button: 0, pointerId: 1, clientX: 200, clientY: 150 });
  fireEvent.pointerUp(canvas, { button: 0, pointerId: 1, clientX: 200, clientY: 150 });
}

describe('seleção manual no visualizador Three.js', () => {
  beforeEach(() => {
    testHarness.parse.mockReset();
    testHarness.render.mockReset();
    testHarness.disposeRenderer.mockReset();
    testHarness.loseRendererContext.mockReset();
    testHarness.cancelFrame.mockReset();
    testHarness.frames = [];
    sourceMesh = null;
    vi.stubGlobal('PointerEvent', class extends MouseEvent {
      pointerId: number;
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 1;
      }
    });
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      testHarness.frames.push(callback);
      return testHarness.frames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', testHarness.cancelFrame);
    loadFixture();
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it('alterna navegação e seleção, adiciona faces, remove, desfaz e limpa', async () => {
    const onInspection = vi.fn();
    const onError = vi.fn();
    const { rerender } = render(<Model3DViewer model={model} faceSelectionEnabled onInspection={onInspection} onError={onError} />);
    const canvas = screen.getByLabelText('Modelo 3D; arraste para girar e use a roda do mouse para aproximar') as HTMLCanvasElement;
    const selectButton = await screen.findByRole('button', { name: 'Selecionar faces' });
    expect(screen.getByRole('button', { name: 'Navegar' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(selectButton);
    await screen.findByRole('slider', { name: 'Tamanho do pincel de faces' });
    await waitFor(() => expect(screen.getByRole('region', { name: `Visualizador 3D de ${model.filename}` }).getAttribute('data-face-selection-index')).toBe('ready'));
    await act(async () => { testHarness.frames.at(-1)?.(0); });
    await pointAtCanvasCenter(canvas);
    await waitFor(() => expect(screen.getByRole('status', { name: 'Faces selecionadas' }).textContent).toMatch(/[1-9]\d* faces selecionadas/));

    fireEvent.click(screen.getByRole('button', { name: 'Desfazer seleção de faces' }));
    await waitFor(() => expect(screen.getByText('0 faces selecionadas')).toBeTruthy());
    await pointAtCanvasCenter(canvas);
    fireEvent.click(screen.getByRole('button', { name: 'Remover' }));
    await pointAtCanvasCenter(canvas);
    await waitFor(() => expect(screen.getByText('0 faces selecionadas')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: 'Adicionar' }));
    await pointAtCanvasCenter(canvas);
    await waitFor(() => expect(screen.getByText(/[1-9]\d* faces selecionadas/)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Limpar seleção de faces' }));
    await waitFor(() => expect(screen.getByText('0 faces selecionadas')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Desfazer seleção de faces' }));
    await waitFor(() => expect(screen.getByText(/[1-9]\d* faces selecionadas/)).toBeTruthy());
    rerender(<Model3DViewer model={{ ...model, filename: 'selection-version-2.glb' }} faceSelectionEnabled onInspection={onInspection} onError={onError} />);
    await screen.findByRole('region', { name: 'Visualizador 3D de selection-version-2.glb' });
    await waitFor(() => expect(screen.getByText('0 faces selecionadas')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Navegar' }));
    expect(screen.queryByRole('slider', { name: 'Tamanho do pincel de faces' })).toBeNull();
  });

  it('aplica PBR somente às faces selecionadas, troca, desfaz e restaura a região original', async () => {
    const viewerRef = createRef<Model3DViewerHandle>();
    const onRegionSelectionState = vi.fn();
    const onInspection = vi.fn();
    const onError = vi.fn();
    const firstMaterial: Studio3DMaterial = {
      id: 'region-metal', name: 'Metal regional', baseColor: '#a8b4c1', metallic: 1, roughness: 0.38, emissive: '#000000', updatedAt: 1,
    };
    const secondMaterial: Studio3DMaterial = {
      id: 'region-rubber', name: 'Borracha regional', baseColor: '#171b20', metallic: 0, roughness: 0.88, emissive: '#000000', updatedAt: 2,
    };
    render(<Model3DViewer ref={viewerRef} model={model} faceSelectionEnabled onFaceSelectionState={onRegionSelectionState} onInspection={onInspection} onError={onError} />);
    const canvas = screen.getByLabelText('Modelo 3D; arraste para girar e use a roda do mouse para aproximar') as HTMLCanvasElement;
    fireEvent.click(await screen.findByRole('button', { name: 'Selecionar faces' }));
    await waitFor(() => expect(screen.getByRole('region', { name: `Visualizador 3D de ${model.filename}` }).getAttribute('data-face-selection-index')).toBe('ready'));
    await act(async () => { testHarness.frames.at(-1)?.(0); });
    await pointAtCanvasCenter(canvas);
    const selectedCountLabel = await screen.findByRole('status', { name: 'Faces selecionadas' });
    await waitFor(() => expect(selectedCountLabel.textContent).toMatch(/[1-9]\d* faces selecionadas/));
    const selectedCount = Number(selectedCountLabel.textContent?.split(' ')[0]);
    const originalMesh = sourceMesh;
    if (!originalMesh) throw new Error('O GLB fixture não criou mesh selecionável.');
    const originalGeometry = originalMesh.geometry;
    const originalMaterial = originalMesh.material;

    expect(viewerRef.current?.applyMaterialToSelectedFaces(firstMaterial)).toBe(selectedCount);
    await waitFor(() => expect(onRegionSelectionState).toHaveBeenLastCalledWith({
      selectionMode: 'select', selectedFaceCount: selectedCount, assignedFaceCount: selectedCount, canUndoRegionMaterial: true,
    }));
    expect(originalMesh.geometry).toBe(originalGeometry);
    expect(originalMesh.material).toBe(originalMaterial);
    let regionOverlay = originalMesh.children.find((child) => child.name === 'NormandyRegionMaterialOverlay') as Mesh | undefined;
    expect(regionOverlay?.material).toMatchObject({ metalness: 1, roughness: 0.38 });
    expect(regionOverlay?.geometry.drawRange.count).toBe(selectedCount * 3);

    expect(viewerRef.current?.applyMaterialToSelectedFaces(secondMaterial)).toBe(selectedCount);
    regionOverlay = originalMesh.children.find((child) => child.name === 'NormandyRegionMaterialOverlay') as Mesh | undefined;
    expect(regionOverlay?.material).toMatchObject({ metalness: 0, roughness: 0.88 });
    expect(viewerRef.current?.undoRegionMaterial()).toBe(true);
    regionOverlay = originalMesh.children.find((child) => child.name === 'NormandyRegionMaterialOverlay') as Mesh | undefined;
    expect(regionOverlay?.material).toMatchObject({ metalness: 1, roughness: 0.38 });

    expect(viewerRef.current?.restoreRegionMaterials()).toBe(selectedCount);
    expect(originalMesh.children.some((child) => child.name === 'NormandyRegionMaterialOverlay')).toBe(false);
    await waitFor(() => expect(onRegionSelectionState).toHaveBeenLastCalledWith({
      selectionMode: 'select', selectedFaceCount: selectedCount, assignedFaceCount: 0, canUndoRegionMaterial: true,
    }));
    expect(viewerRef.current?.undoRegionMaterial()).toBe(true);
    expect(originalMesh.children.some((child) => child.name === 'NormandyRegionMaterialOverlay')).toBe(true);
    expect(onInspection).toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(null);
  });

  it('não mostra o modo de seleção fora da aba Materiais', () => {
    render(<Model3DViewer model={model} faceSelectionEnabled={false} onInspection={vi.fn()} onError={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Selecionar faces' })).toBeNull();
  });

  it('cancela o loop e libera renderer/contexto WebGL no unmount', async () => {
    const onInspection = vi.fn();
    const onError = vi.fn();
    const { unmount } = render(<Model3DViewer model={model} onInspection={onInspection} onError={onError} />);
    await waitFor(() => expect(testHarness.render).toHaveBeenCalled());

    unmount();

    expect(testHarness.cancelFrame).toHaveBeenCalled();
    expect(testHarness.disposeRenderer).toHaveBeenCalledOnce();
    expect(testHarness.loseRendererContext).toHaveBeenCalledOnce();
  });
});
