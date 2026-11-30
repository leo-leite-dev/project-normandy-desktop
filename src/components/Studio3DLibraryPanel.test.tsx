// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectAsset } from '../types';

const { listAssetsMock, purgePersonalModelMock, forgetThumbnailMock } = vi.hoisted(() => ({
  listAssetsMock: vi.fn(), purgePersonalModelMock: vi.fn(), forgetThumbnailMock: vi.fn(),
}));
vi.mock('../services/project-assets', () => ({ projectAssets: {
  list: listAssetsMock, deleteUnreferencedPersonalModel: purgePersonalModelMock, subscribe: vi.fn(() => () => {}),
} }));
vi.mock('./Studio3DModelThumbnail', () => ({ Studio3DModelThumbnail: () => <span aria-hidden="true" /> }));
vi.mock('../services/studio3d-thumbnails', () => ({ forgetStudio3DThumbnail: forgetThumbnailMock }));

import { Studio3DLibraryPanel } from './Studio3DLibraryPanel';
import {
  associateStudio3DItemWithProject, createStudio3DItem, linkStudio3DModelFile, linkStudio3DReference, listStudio3DItems,
} from '../services/studio3d-library';

const referenceId = 'c'.repeat(64);
const sharedModelId = 'd'.repeat(64);
const exclusiveModelId = 'e'.repeat(64);
const projectId = 'f'.repeat(64);

function asset(assetId: string, filename: string, mime: string): ProjectAsset {
  return {
    assetId, profileId: 'personal', projectId, filename, mime, size: 20, sha256: assetId, addedAt: Date.now(),
    available: true, fileAvailable: true, referenceCount: 0, exports: [],
  };
}

const referenceAsset = asset(referenceId, 'original-reference.png', 'image/png');
const sharedModelAsset = asset(sharedModelId, 'shared.glb', 'model/gltf-binary');
const exclusiveModelAsset = asset(exclusiveModelId, 'exclusive.glb', 'model/gltf-binary');

describe('ações da biblioteca Meus modelos', () => {
  beforeEach(() => {
    localStorage.clear();
    listAssetsMock.mockReset().mockResolvedValue([referenceAsset, sharedModelAsset, exclusiveModelAsset]);
    purgePersonalModelMock.mockReset().mockImplementation(async (_scope: unknown, assetId: string) => ({
      ...(assetId === exclusiveModelId ? exclusiveModelAsset : sharedModelAsset), available: false, fileAvailable: false,
    }));
    forgetThumbnailMock.mockReset();
  });
  afterEach(() => { cleanup(); localStorage.clear(); });

  it('não consulta Assets pessoais quando nenhum item da biblioteca tem vínculos', async () => {
    render(<Studio3DLibraryPanel activeProjectDirectory="" nativeAvailable />);

    expect(await screen.findByText('Crie um item para iniciar sua biblioteca.')).toBeTruthy();
    expect(listAssetsMock).not.toHaveBeenCalled();
  });

  it('cancela a confirmação sem remover o registro nem solicitar exclusão de arquivos', async () => {
    const item = createStudio3DItem({ name: 'Modelo Alfa', type: 'object', purpose: 'static' });
    linkStudio3DReference(item.id, referenceId);
    linkStudio3DModelFile(item.id, exclusiveModelId, 'generated');
    const { container } = render(<Studio3DLibraryPanel activeProjectDirectory="" nativeAvailable />);

    await screen.findByText('Modelo Alfa');
    fireEvent.click(actionTrigger(container, 'Modelo Alfa'));
    fireEvent.click(within(openActionsMenu(container)).getByRole('menuitem', { name: 'Excluir definitivamente' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Excluir modelo da biblioteca?' });
    expect(dialog.textContent).toContain('Modelo Alfa');
    expect(dialog.textContent).toContain('exclusive.glb');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));

    expect(listStudio3DItems().map(({ id }) => id)).toEqual([item.id]);
    expect(purgePersonalModelMock).not.toHaveBeenCalled();
  });

  it('após confirmação remove o modelo, mas mantém GLB compartilhado e imagem original', async () => {
    const first = createStudio3DItem({ name: 'Modelo Alfa', type: 'object', purpose: 'static' });
    const second = createStudio3DItem({ name: 'Modelo Beta', type: 'object', purpose: 'static' });
    linkStudio3DReference(first.id, referenceId);
    linkStudio3DModelFile(first.id, exclusiveModelId, 'generated');
    linkStudio3DModelFile(first.id, sharedModelId, 'imported');
    linkStudio3DModelFile(second.id, sharedModelId, 'generated');
    const { container } = render(<Studio3DLibraryPanel activeProjectDirectory="" nativeAvailable />);

    await screen.findByText('Modelo Alfa');
    fireEvent.click(actionTrigger(container, 'Modelo Alfa'));
    fireEvent.click(within(openActionsMenu(container)).getByRole('menuitem', { name: 'Excluir definitivamente' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Excluir modelo da biblioteca?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Excluir definitivamente' }));

    await waitFor(() => expect(listStudio3DItems().map(({ id }) => id)).toEqual([second.id]));
    expect(purgePersonalModelMock).toHaveBeenCalledTimes(1);
    expect(purgePersonalModelMock).toHaveBeenCalledWith({ directory: '', personal: true }, exclusiveModelId);
    expect(purgePersonalModelMock).not.toHaveBeenCalledWith(expect.anything(), sharedModelId);
    expect(purgePersonalModelMock).not.toHaveBeenCalledWith(expect.anything(), referenceId);
    expect(forgetThumbnailMock).toHaveBeenCalledWith(exclusiveModelId);
    expect(await screen.findByText(/Modelo Alfa.*1 arquivo\(s\) exclusivo\(s\) removido\(s\); 1 versão\(ões\).*preservadas/)).toBeTruthy();
    expect(listStudio3DItems()[0]?.modelFiles).toEqual([{ assetId: sharedModelId, source: 'generated' }]);
  });

  it('remove apenas a associação do projeto pelo menu, sem purgar Assets', async () => {
    const item = createStudio3DItem({ name: 'Modelo vinculado', type: 'vehicle', purpose: 'static' });
    linkStudio3DModelFile(item.id, sharedModelId, 'generated');
    associateStudio3DItemWithProject(item.id, 'C:/workspace/projeto');
    const { container } = render(<Studio3DLibraryPanel activeProjectDirectory="C:/workspace/projeto" nativeAvailable />);

    await screen.findByText('Modelo vinculado');
    fireEvent.click(actionTrigger(container, 'Modelo vinculado'));
    fireEvent.click(within(openActionsMenu(container)).getByRole('menuitem', { name: 'Remover vínculo com projeto' }));

    await waitFor(() => expect(listStudio3DItems()[0]?.projectAssociation).toBeNull());
    expect(listStudio3DItems()[0]?.modelFiles).toEqual([{ assetId: sharedModelId, source: 'generated' }]);
    expect(purgePersonalModelMock).not.toHaveBeenCalled();
  });
});

function actionTrigger(container: HTMLElement, itemName: string): HTMLElement {
  const summary = container.querySelector<HTMLElement>(`summary[aria-label="Ações de ${itemName}"]`);
  if (!summary) throw new Error(`Menu de ações ausente para ${itemName}.`);
  return summary;
}

function openActionsMenu(container: HTMLElement): HTMLElement {
  const menu = container.querySelector<HTMLElement>('.studio3d-library__item-actions[open] [role="menu"]');
  if (!menu) throw new Error('O menu de ações do card não foi aberto.');
  return menu;
}
