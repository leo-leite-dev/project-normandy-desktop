// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectAsset } from '../types';

const { readMock, decodeMock, getThumbnailMock, renderThumbnailMock, retainRendererMock } = vi.hoisted(() => ({
  readMock: vi.fn(), decodeMock: vi.fn(), getThumbnailMock: vi.fn(() => null), renderThumbnailMock: vi.fn(), retainRendererMock: vi.fn(() => vi.fn().mockResolvedValue(undefined)),
}));
vi.mock('../services/project-assets', () => ({ projectAssets: { read: readMock } }));
vi.mock('../services/studio3d-thumbnails', () => ({
  getStudio3DThumbnail: getThumbnailMock, renderStudio3DThumbnail: renderThumbnailMock, retainStudio3DThumbnailRenderer: retainRendererMock,
}));
vi.mock('../services/model-asset', () => ({ decodeModelAssetDataUrl: decodeMock }));

import { Studio3DModelThumbnail } from './Studio3DModelThumbnail';

const model: ProjectAsset = {
  assetId: 'a'.repeat(64), profileId: 'personal', projectId: 'f'.repeat(64), filename: 'chair.glb',
  mime: 'model/gltf-binary', size: 16, sha256: 'a'.repeat(64), addedAt: 1, available: true,
  fileAvailable: true, referenceCount: 0, exports: [],
};
const reference: ProjectAsset = {
  assetId: 'b'.repeat(64), profileId: 'personal', projectId: 'f'.repeat(64), filename: 'chair.png',
  mime: 'image/png', size: 16, sha256: 'b'.repeat(64), addedAt: 2, available: true,
  fileAvailable: true, referenceCount: 0, exports: [],
};

describe('miniatura real do card do Estúdio 3D', () => {
  beforeEach(() => {
    readMock.mockReset();
    decodeMock.mockReset().mockReturnValue(new ArrayBuffer(16));
    getThumbnailMock.mockReset().mockReturnValue(null);
    renderThumbnailMock.mockReset();
    retainRendererMock.mockReset().mockReturnValue(vi.fn().mockResolvedValue(undefined));
  });
  afterEach(() => cleanup());

  it('lê e renderiza a versão GLB selecionada, validando o Asset antes da prévia', async () => {
    readMock.mockResolvedValue({ asset: model, dataUrl: 'data:model/gltf-binary;base64,AAAA' });
    renderThumbnailMock.mockResolvedValue('data:image/png;base64,thumb');
    render(<Studio3DModelThumbnail modelAsset={model} referenceAsset={reference} />);

    const image = await screen.findByAltText('Miniatura de chair.glb');
    expect(image.getAttribute('src')).toBe('data:image/png;base64,thumb');
    expect(readMock).toHaveBeenCalledWith({ directory: '', personal: true }, model.assetId);
    expect(decodeMock).toHaveBeenCalledWith({ filename: model.filename, mime: model.mime, dataUrl: 'data:model/gltf-binary;base64,AAAA' });
    expect(renderThumbnailMock).toHaveBeenCalledWith(model.assetId, expect.any(ArrayBuffer));
    expect(readMock).toHaveBeenCalledTimes(1);
  });

  it('usa a imagem de referência se o GLB selecionado for inválido', async () => {
    readMock.mockImplementation(async (_scope: unknown, assetId: string) => assetId === model.assetId
      ? { asset: model, dataUrl: 'data:model/gltf-binary;base64,AAAA' }
      : { asset: reference, dataUrl: 'data:image/png;base64,REF' });
    renderThumbnailMock.mockRejectedValue(new Error('GLB sem geometria'));
    render(<Studio3DModelThumbnail modelAsset={model} referenceAsset={reference} />);

    await waitFor(() => expect(screen.getByAltText('Referência chair.png')).toBeTruthy());
    expect(screen.getByAltText('Referência chair.png').getAttribute('src')).toBe('data:image/png;base64,REF');
    expect(readMock).toHaveBeenCalledTimes(2);
  });

  it('mostra placeholder quando não há GLB nem referência de imagem disponível', async () => {
    const missingModel = { ...model, fileAvailable: false };
    const missingReference = { ...reference, fileAvailable: false };
    render(<Studio3DModelThumbnail modelAsset={missingModel} referenceAsset={missingReference} />);
    await waitFor(() => expect(screen.getByLabelText('Miniatura do modelo')).toBeTruthy());
    expect(readMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('usa uma referência disponível sem carregar o renderer GLB quando não há modelo disponível', async () => {
    const missingModel = { ...model, fileAvailable: false };
    readMock.mockResolvedValue({ asset: reference, dataUrl: 'data:image/png;base64,REF' });
    render(<Studio3DModelThumbnail modelAsset={missingModel} referenceAsset={reference} />);

    expect(await screen.findByAltText('Referência chair.png')).toBeTruthy();
    expect(getThumbnailMock).not.toHaveBeenCalled();
    expect(decodeMock).not.toHaveBeenCalled();
    expect(renderThumbnailMock).not.toHaveBeenCalled();
  });
});
