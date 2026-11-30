// @vitest-environment jsdom
import { BoxGeometry, Group, Mesh, MeshStandardMaterial } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rendererMock = vi.hoisted(() => ({ render: vi.fn(), dispose: vi.fn(), forceContextLoss: vi.fn() }));
const parseMock = vi.hoisted(() => vi.fn());

vi.mock('three', async (importOriginal) => {
  const three = await importOriginal<typeof import('three')>();
  return {
    ...three,
    WebGLRenderer: class {
      domElement = { toDataURL: () => 'data:image/png;base64,preview' };
      setPixelRatio() {}
       setSize() {}
       setClearColor() {}
       render = rendererMock.render;
       dispose = rendererMock.dispose;
       forceContextLoss = rendererMock.forceContextLoss;
    },
  };
});
vi.mock('three/addons/loaders/GLTFLoader.js', () => ({
  GLTFLoader: class { parseAsync = parseMock; },
}));

import { getStudio3DThumbnail, renderStudio3DThumbnail, retainStudio3DThumbnailRenderer } from './studio3d-thumbnails';

describe('miniaturas GLB do Estúdio 3D', () => {
  beforeEach(() => {
    rendererMock.render.mockClear();
    rendererMock.dispose.mockClear();
    rendererMock.forceContextLoss.mockClear();
    parseMock.mockReset();
  });
  afterEach(() => vi.restoreAllMocks());

  it('serializa renderizações, deduplica chamadas simultâneas e reutiliza o PNG em cache', async () => {
    const scene = new Group();
    scene.add(new Mesh(new BoxGeometry(1, 2, 1), new MeshStandardMaterial()));
    parseMock.mockResolvedValue({ scene });
    const bytes = new ArrayBuffer(8);
    const releaseFirst = retainStudio3DThumbnailRenderer();
    const releaseSecond = retainStudio3DThumbnailRenderer();
    const first = renderStudio3DThumbnail('a'.repeat(64), bytes);
    const duplicate = renderStudio3DThumbnail('a'.repeat(64), bytes);

    expect(duplicate).toBe(first);
    await expect(first).resolves.toBe('data:image/png;base64,preview');
    await expect(renderStudio3DThumbnail('a'.repeat(64), bytes)).resolves.toBe('data:image/png;base64,preview');
    expect(getStudio3DThumbnail('a'.repeat(64))).toBe('data:image/png;base64,preview');
    expect(parseMock).toHaveBeenCalledTimes(1);
    expect(rendererMock.render).toHaveBeenCalledTimes(1);
    await releaseFirst();
    expect(rendererMock.dispose).not.toHaveBeenCalled();
    await releaseSecond();
    expect(rendererMock.dispose).toHaveBeenCalledOnce();
    expect(rendererMock.forceContextLoss).toHaveBeenCalledOnce();
  });

  it('recusa GLB sem geometria visível e deixa novas chamadas recuperáveis', async () => {
    parseMock.mockResolvedValueOnce({ scene: new Group() });
    await expect(renderStudio3DThumbnail('b'.repeat(64), new ArrayBuffer(8))).rejects.toThrow(/geometria visível/);
    expect(getStudio3DThumbnail('b'.repeat(64))).toBeNull();
  });

  it('limita o cache a 12 miniaturas recentes', async () => {
    parseMock.mockImplementation(async () => {
      const scene = new Group();
      scene.add(new Mesh(new BoxGeometry(), new MeshStandardMaterial()));
      return { scene };
    });
    const release = retainStudio3DThumbnailRenderer();
    const ids = Array.from({ length: 13 }, (_, index) => index.toString(16).padStart(64, '0'));
    for (const assetId of ids) await renderStudio3DThumbnail(assetId, new ArrayBuffer(8));
    expect(getStudio3DThumbnail(ids[0]!)).toBeNull();
    expect(getStudio3DThumbnail(ids.at(-1)!)).toBe('data:image/png;base64,preview');
    await release();
  });
});
