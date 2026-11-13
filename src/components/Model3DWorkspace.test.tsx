// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invokeMock = vi.hoisted(() => vi.fn());
const listenerMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));
vi.mock('@tauri-apps/api/event', () => ({ listen: listenerMock }));
vi.mock('./Model3DViewer', () => ({
  Model3DViewer: ({ model }: { model: { filename: string } }) => <div data-testid="model3d-preview">{model.filename}</div>,
}));

import { Model3DWorkspace } from './Model3DWorkspace';
import { createStudio3DItem, linkStudio3DModelFile, linkStudio3DReference, listStudio3DItems } from '../services/studio3d-library';
import type { ProjectAsset } from '../types';

const projectId = 'f'.repeat(64);
const modelAssetId = 'b'.repeat(64);

function file(name: string, mime: string, bytes: Uint8Array): File {
  const result = new File([bytes], name, { type: mime });
  Object.defineProperty(result, 'arrayBuffer', { value: async () => bytes.slice().buffer });
  return result;
}

describe('fluxo base do Estúdio 3D', () => {
  let storedAssets: ProjectAsset[];
  let eventHandlers: Map<string, (event: { payload: unknown }) => void> = new Map();
  beforeEach(() => {
    localStorage.clear();
    storedAssets = [];
    listenerMock.mockReset();
    listenerMock.mockImplementation(async (event: string, handler: (event: { payload: unknown }) => void) => {
      eventHandlers.set(event, handler);
      return vi.fn();
    });
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (command: string, args?: { assetId?: string; attachment?: { filename: string; mime: string; size: number } }) => {
      if (command === 'studio3d_trellis_status') return {
        status: 'absent', message: 'Motor TRELLIS não configurado.', installationDirectory: 'C:/Local/Normandy/studio3d/engines/trellis',
        modelsDirectory: 'C:/Local/Normandy/studio3d/engines/trellis/versions/q4/models', version: null, backend: null,
        gpuTarget: null, weightsRevision: null, quantization: null, verifiedFiles: 0, totalFiles: 13, configuration: null,
      };
      if (command === 'personal_assets_list') return storedAssets;
      if (command === 'personal_asset_import' && args?.attachment) {
        const assetId = args.attachment.filename === 'reference.png' ? 'a'.repeat(64) : modelAssetId;
        const imported: ProjectAsset = {
          assetId, profileId: 'personal', projectId, filename: args.attachment.filename, mime: args.attachment.mime,
          size: args.attachment.size, sha256: assetId, addedAt: Date.now(), available: true, fileAvailable: true,
          referenceCount: 0, exports: [],
        };
        if (!storedAssets.some((asset) => asset.assetId === imported.assetId)) storedAssets.push(imported);
        return imported;
      }
      if (command === 'personal_asset_read') {
        const asset = storedAssets.find((item) => item.assetId === args?.assetId);
        return { asset, dataUrl: 'data:image/png;base64,AAAA' };
      }
      throw new Error(`unexpected command ${command}`);
    });
  });
  afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); });

  it('cria um item genérico sem projeto e importa referências/modelos no armazenamento pessoal existente', async () => {
    render(<Model3DWorkspace projectDirectory="" nativeAvailable />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Nome do item 3D' }), { target: { value: 'Carro de teste' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Tipo do modelo 3D' }), { target: { value: 'vehicle' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Finalidade futura do modelo 3D' }), { target: { value: 'animation' } });
    fireEvent.change(screen.getByLabelText('Selecionar imagens de referência 3D'), { target: { files: [file('reference.png', 'image/png', new Uint8Array([0x89, 0x50, 0x4e, 0x47]))] } });
    fireEvent.change(screen.getByLabelText('Selecionar arquivos de modelo GLB ou GLTF'), { target: { files: [file('vehicle.glb', 'model/gltf-binary', new Uint8Array([1, 2, 3]))] } });
    fireEvent.click(screen.getByRole('button', { name: 'Criar item 3D' }));

    expect(await screen.findByText('Carro de teste')).toBeTruthy();
    expect(await screen.findByText(/Os bytes do modelo não correspondem ao Asset ID\/SHA-256 registrado/)).toBeTruthy();
    expect(screen.getAllByText((_, element) => element?.tagName === 'CODE' && (element.textContent ?? '').includes('Nenhum projeto ativo — criação e biblioteca continuam disponíveis')).length).toBeGreaterThan(0);
    await waitFor(() => expect(storedAssets).toHaveLength(2));
    expect(invokeMock.mock.calls.filter(([command]) => command === 'personal_asset_import')).toHaveLength(2);
    expect(invokeMock).not.toHaveBeenCalledWith('project_asset_import', expect.anything());
    expect(invokeMock).not.toHaveBeenCalledWith('project_asset_export_to_worktree', expect.anything());

    const [item] = listStudio3DItems();
    expect(item).toMatchObject({
      name: 'Carro de teste', type: 'vehicle', purpose: 'animation', status: 'needs_review',
      referenceAssetIds: ['a'.repeat(64)], modelFiles: [{ assetId: modelAssetId, source: 'imported' }],
      projectAssociation: null,
    });
    expect(localStorage.getItem('normandy:studio-3d-library:v1')).not.toContain('data:image');
  });

  it('cria primeiro um registro aguardando referência sem criar projeto ou arquivo', async () => {
    render(<Model3DWorkspace projectDirectory="" nativeAvailable />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Nome do item 3D' }), { target: { value: 'Criatura de conceito' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Tipo do modelo 3D' }), { target: { value: 'creature' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Finalidade futura do modelo 3D' }), { target: { value: 'concept' } });
    fireEvent.click(screen.getByRole('button', { name: 'Criar item 3D' }));

    expect(await screen.findByText('Criatura de conceito')).toBeTruthy();
    expect(listStudio3DItems()[0]).toMatchObject({ type: 'creature', purpose: 'concept', status: 'awaiting_reference', projectAssociation: null });
    expect(invokeMock).not.toHaveBeenCalledWith('personal_asset_import', expect.anything());
  });

  it('inicia geração local pela imagem escolhida e associa somente o GLB confirmado como DirectML', async () => {
    invokeMock.mockImplementation(async (command: string, args?: { itemId?: string; operationId?: string; referenceAssetId?: string; assetId?: string; attachment?: { filename: string; mime: string; size: number } }) => {
      if (command === 'studio3d_trellis_status') return { status: 'absent', message: 'não configurado', installationDirectory: '', modelsDirectory: '', version: null, backend: null, gpuTarget: null, weightsRevision: null, quantization: null, verifiedFiles: 0, totalFiles: 0, configuration: null };
      if (command === 'personal_assets_list') return storedAssets;
      if (command === 'personal_asset_import' && args?.attachment) {
        const imported: ProjectAsset = {
          assetId: 'a'.repeat(64), profileId: 'personal', projectId, filename: args.attachment.filename, mime: args.attachment.mime,
          size: args.attachment.size, sha256: 'a'.repeat(64), addedAt: Date.now(), available: true, fileAvailable: true, referenceCount: 0, exports: [],
        };
        storedAssets.push(imported);
        return imported;
      }
      if (command === 'studio3d_generation_start') return args?.operationId;
      if (command === 'personal_asset_read') return { asset: storedAssets.find((asset) => asset.assetId === args?.assetId), dataUrl: 'data:image/png;base64,AAAA' };
      throw new Error(`unexpected command ${command}`);
    });
    render(<Model3DWorkspace projectDirectory="" nativeAvailable />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Nome do item 3D' }), { target: { value: 'Cadeira TripoSR' } });
    fireEvent.change(screen.getByLabelText('Selecionar imagens de referência 3D'), { target: { files: [file('reference.png', 'image/png', new Uint8Array([0x89, 0x50, 0x4e, 0x47]))] } });
    fireEvent.click(screen.getByRole('button', { name: 'Criar item 3D' }));
    await screen.findByText('Cadeira TripoSR');
    const generate = await screen.findByRole('button', { name: 'Gerar modelo 3D' });
    await waitFor(() => expect(generate.hasAttribute('disabled')).toBe(false));
    fireEvent.click(generate);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('studio3d_generation_start', {
      operationId: expect.any(String), itemId: expect.any(String), referenceAssetId: 'a'.repeat(64),
      referenceSource: 'original', originalReferenceAssetId: 'a'.repeat(64),
    }));
    const startCall = invokeMock.mock.calls.find(([command]) => command === 'studio3d_generation_start');
    const operationId = startCall?.[1]?.operationId as string;
    eventHandlers.get('normandy:studio3d-generation-progress')?.({ payload: {
      operationId, stage: 'sampling', message: 'Calculando a geometria 3D · 50%', completed: 50, total: 100,
    } });
    expect(await screen.findByText(/Calculando a geometria 3D · 50%/)).toBeTruthy();
    const generatedAssetId = 'c'.repeat(64);
    eventHandlers.get('normandy:studio3d-generation-completed')?.({ payload: {
      operationId, referenceAssetId: 'a'.repeat(64), referenceSource: 'original', originalReferenceAssetId: 'a'.repeat(64),
      itemId: null, associationError: null,
      provider: 'DirectML · AMD Radeon RX 6750 XT', vertices: 42_394, triangles: 84_788,
      asset: { assetId: generatedAssetId, profileId: 'personal', projectId, filename: `studio3d-${operationId}.glb`, mime: 'model/gltf-binary', size: 1024,
        sha256: generatedAssetId, addedAt: Date.now(), available: true, fileAvailable: true, referenceCount: 0, exports: [] },
    } });
    await waitFor(() => expect(listStudio3DItems()[0]).toMatchObject({ status: 'generated', modelFiles: [{
      assetId: generatedAssetId, source: 'generated', primaryReferenceAssetId: 'a'.repeat(64),
      primaryReferenceSource: 'original', primaryReferenceOriginalAssetId: 'a'.repeat(64),
    }] }));
    expect(await screen.findByText(/Prontidão para rigging\/animação não foi validada/)).toBeTruthy();
  });

  it('adiciona e organiza várias imagens no mesmo item com papéis de vista', async () => {
    const item = createStudio3DItem({ name: 'Carro com vistas', type: 'vehicle', purpose: 'concept' });
    invokeMock.mockImplementation(async (command: string, args?: { attachment?: { filename: string; mime: string; size: number } }) => {
      if (command === 'personal_assets_list') return storedAssets;
      if (command === 'personal_asset_import' && args?.attachment) {
        const assetId = args.attachment.filename === 'front.png' ? 'a'.repeat(64) : 'd'.repeat(64);
        const imported: ProjectAsset = {
          assetId, profileId: 'personal', projectId, filename: args.attachment.filename, mime: args.attachment.mime,
          size: args.attachment.size, sha256: assetId, addedAt: Date.now(), available: true, fileAvailable: true, referenceCount: 0, exports: [],
        };
        storedAssets.push(imported);
        return imported;
      }
      if (command === 'personal_asset_read') return { asset: storedAssets[0], dataUrl: 'data:image/png;base64,AAAA' };
      throw new Error(`unexpected command ${command}`);
    });
    render(<Model3DWorkspace projectDirectory="" nativeAvailable />);
    await screen.findByText('Carro com vistas');
    fireEvent.change(screen.getByLabelText('Selecionar vistas complementares'), { target: { files: [
      file('front.png', 'image/png', new Uint8Array([0x89, 0x50, 0x4e, 0x47])),
      file('side.png', 'image/png', new Uint8Array([0x89, 0x50, 0x4e, 0x47])),
    ] } });
    fireEvent.change(screen.getByLabelText('Vista padrão deste lote'), { target: { value: 'side' } });
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar 2 vista(s)' }));
    await waitFor(() => expect(listStudio3DItems()[0]).toMatchObject({
      referenceAssetIds: ['a'.repeat(64), 'd'.repeat(64)],
      referenceViews: { ['a'.repeat(64)]: 'side', ['d'.repeat(64)]: 'side' },
      primaryReferenceAssetId: 'a'.repeat(64),
    }));
    expect(listStudio3DItems()[0]?.id).toBe(item.id);
    expect(invokeMock).not.toHaveBeenCalledWith('project_asset_export_to_worktree', expect.anything());
    expect(await screen.findByText(/Modelado 0.2.0 ainda recebe uma única imagem principal/)).toBeTruthy();
  });

  it('permite mudar e deixa evidente a referência principal escolhida no item', async () => {
    const item = createStudio3DItem({ name: 'Referência principal', type: 'vehicle', purpose: 'static' });
    linkStudio3DReference(item.id, 'a'.repeat(64), 'front');
    linkStudio3DReference(item.id, 'd'.repeat(64), 'side');
    storedAssets.push(
      { assetId: 'a'.repeat(64), profileId: 'personal', projectId, filename: 'front.png', mime: 'image/png', size: 4, sha256: 'a'.repeat(64), addedAt: 1, available: true, fileAvailable: true, referenceCount: 0, exports: [] },
      { assetId: 'd'.repeat(64), profileId: 'personal', projectId, filename: 'side.png', mime: 'image/png', size: 4, sha256: 'd'.repeat(64), addedAt: 2, available: true, fileAvailable: true, referenceCount: 0, exports: [] },
    );
    render(<Model3DWorkspace projectDirectory="" nativeAvailable />);
    const primary = await screen.findByLabelText('Imagem de referência principal');
    fireEvent.change(primary, { target: { value: 'd'.repeat(64) } });

    await waitFor(() => expect(listStudio3DItems().find((candidate) => candidate.id === item.id)?.primaryReferenceAssetId).toBe('d'.repeat(64)));
    expect(await screen.findByText('Principal da geração')).toBeTruthy();
    expect((screen.getByLabelText('Imagem de referência principal') as HTMLSelectElement).value).toBe('d'.repeat(64));
  });

  it('cancela sem rebaixar a qualidade nem remover a versão GLB já salva', async () => {
    const item = createStudio3DItem({ name: 'Modelo já salvo', type: 'vehicle', purpose: 'static' });
    linkStudio3DReference(item.id, 'a'.repeat(64));
    linkStudio3DModelFile(item.id, modelAssetId, 'generated');
    storedAssets.push(
      { assetId: 'a'.repeat(64), profileId: 'personal', projectId, filename: 'reference.png', mime: 'image/png', size: 4, sha256: 'a'.repeat(64), addedAt: 1, available: true, fileAvailable: true, referenceCount: 0, exports: [] },
      { assetId: modelAssetId, profileId: 'personal', projectId, filename: 'saved.glb', mime: 'model/gltf-binary', size: 12, sha256: modelAssetId, addedAt: 2, available: true, fileAvailable: true, referenceCount: 0, exports: [] },
    );
    invokeMock.mockImplementation(async (command: string, args?: { operationId?: string; assetId?: string }) => {
      if (command === 'studio3d_trellis_status') return { status: 'absent', message: 'não configurado', installationDirectory: '', modelsDirectory: '', version: null, backend: null, gpuTarget: null, weightsRevision: null, quantization: null, verifiedFiles: 0, totalFiles: 0, configuration: null };
      if (command === 'personal_assets_list') return storedAssets;
      if (command === 'personal_asset_read') {
        const asset = storedAssets.find((candidate) => candidate.assetId === args?.assetId);
        return { asset, dataUrl: `data:${asset?.mime};base64,AAAA` };
      }
      if (command === 'studio3d_generation_start') return args?.operationId;
      if (command === 'studio3d_generation_cancel') return true;
      if (command === 'studio3d_generation_status') return null;
      throw new Error(`unexpected command ${command}`);
    });
    render(<Model3DWorkspace projectDirectory="" nativeAvailable />);
    await screen.findByText('Modelo já salvo');
    fireEvent.click(screen.getByRole('button', { name: 'Gerar modelo 3D' }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('studio3d_generation_start', expect.objectContaining({ referenceAssetId: 'a'.repeat(64) })));
    const operationId = invokeMock.mock.calls.find(([command]) => command === 'studio3d_generation_start')?.[1]?.operationId as string;
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar geração' }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('studio3d_generation_cancel', { operationId }));
    eventHandlers.get('normandy:studio3d-generation-failed')?.({ payload: { operationId, error: 'Cancelada pelo usuário', cancelled: true } });
    expect(await screen.findByText('Geração cancelada. Nenhum GLB parcial foi registrado.')).toBeTruthy();
    expect(listStudio3DItems()[0]).toMatchObject({ status: 'generated', modelFiles: [{ assetId: modelAssetId, source: 'generated' }] });
    expect(storedAssets.some((asset) => asset.assetId === modelAssetId && asset.fileAvailable)).toBe(true);
    expect(invokeMock).not.toHaveBeenCalledWith('personal_asset_remove', expect.anything());
  });

  it('reabre o visualizador ao alternar itens diferentes que compartilham o mesmo Asset GLB', async () => {
    const first = createStudio3DItem({ name: 'Cadeira importada', type: 'object', purpose: 'static' });
    const second = createStudio3DItem({ name: 'Cadeira gerada', type: 'object', purpose: 'static' });
    linkStudio3DModelFile(first.id, modelAssetId, 'imported');
    linkStudio3DModelFile(second.id, modelAssetId, 'generated');
    storedAssets.push({
      assetId: modelAssetId, profileId: 'personal', projectId, filename: 'shared-chair.glb', mime: 'model/gltf-binary',
      size: 64, sha256: modelAssetId, addedAt: 1, available: true, fileAvailable: true, referenceCount: 0, exports: [],
    });
    invokeMock.mockImplementation(async (command: string, args?: { assetId?: string }) => {
      if (command === 'personal_assets_list') return storedAssets;
      if (command === 'personal_asset_read') {
        const asset = storedAssets.find((item) => item.assetId === args?.assetId);
        return { asset, dataUrl: 'data:model/gltf-binary;base64,AAAA' };
      }
      throw new Error(`unexpected command ${command}`);
    });
    render(<Model3DWorkspace projectDirectory="" nativeAvailable />);
    expect((await screen.findByTestId('model3d-preview')).textContent).toBe('shared-chair.glb');
    window.dispatchEvent(new CustomEvent('normandy:studio-3d-item-select', { detail: second.id }));
    await waitFor(() => expect(listStudio3DItems().find((item) => item.id === second.id)).toBeDefined());
    await waitFor(() => expect(invokeMock.mock.calls.filter(([command]) => command === 'personal_asset_read')).toHaveLength(2));
    expect(screen.getByTestId('model3d-preview').textContent).toBe('shared-chair.glb');
  });

  it('compara lado a lado duas versões GLB lidas e verificadas da biblioteca pessoal', async () => {
    const item = createStudio3DItem({ name: 'Carro para comparar', type: 'vehicle', purpose: 'static' });
    linkStudio3DModelFile(item.id, 'b'.repeat(64), 'generated');
    linkStudio3DModelFile(item.id, 'c'.repeat(64), 'generated');
    storedAssets.push(
      { assetId: 'b'.repeat(64), profileId: 'personal', projectId, filename: 'carro-v1.glb', mime: 'model/gltf-binary', size: 16, sha256: 'b'.repeat(64), addedAt: 1, available: true, fileAvailable: true, referenceCount: 0, exports: [] },
      { assetId: 'c'.repeat(64), profileId: 'personal', projectId, filename: 'carro-v2.glb', mime: 'model/gltf-binary', size: 20, sha256: 'c'.repeat(64), addedAt: 2, available: true, fileAvailable: true, referenceCount: 0, exports: [] },
    );
    invokeMock.mockImplementation(async (command: string, args?: { assetId?: string }) => {
      if (command === 'personal_assets_list') return storedAssets;
      if (command === 'personal_asset_read') {
        const asset = storedAssets.find((candidate) => candidate.assetId === args?.assetId);
        return { asset, dataUrl: `data:${asset?.mime};base64,AAAA` };
      }
      throw new Error(`unexpected command ${command}`);
    });

    render(<Model3DWorkspace projectDirectory="" nativeAvailable />);
    await screen.findByText('carro-v1.glb');
    fireEvent.click(screen.getByRole('button', { name: 'Comparar versões' }));
    const comparison = await screen.findByRole('region', { name: 'Comparação visual entre versões registradas' });
    await waitFor(() => expect(within(comparison).getAllByTestId('model3d-preview')).toHaveLength(2));
    expect(within(comparison).getByText('SELECIONADA · carro-v1.glb')).toBeTruthy();
    expect(within(comparison).getByText('COMPARAÇÃO · carro-v2.glb')).toBeTruthy();
  });
});
