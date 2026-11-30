// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => vi.fn()) }));

import { ProjectPanel } from './ProjectPanel';
import { WorkspaceSectionContext } from './WorkspaceSectionContext';
import { rememberProjectAssetDirectory } from '../services/project-environment';
import { projectAssets } from '../services/project-assets';
import { openCodeSessionDisplayState } from '../services/session-status';
import { createStudio3DItem, linkStudio3DModelFile, linkStudio3DReference, listStudio3DItems } from '../services/studio3d-library';

const savedAsset = {
  assetId: 'a'.repeat(64), profileId: 'project' as const, projectId: 'f'.repeat(64), filename: 'saved.png',
  mime: 'image/png', size: 10, sha256: 'a'.repeat(64), addedAt: 100, available: true,
  fileAvailable: true, referenceCount: 0, exports: [],
};

const contextValue = {
  section: 'assets' as const, mirror: null, portraitUrl: null, mirrorLoading: false, mirrorError: null,
  personalConnection: 'connected' as const, navigate: vi.fn(), refreshMirror: vi.fn(), openMirrorControls: vi.fn(),
};

describe('integração das bibliotecas de Assets no workspace', () => {
  beforeEach(() => {
    localStorage.clear();
    projectAssets.invalidateListCache({ directory: 'C:/repo', personal: false });
    projectAssets.invalidateListCache({ directory: '', personal: true });
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'project_assets_list') return [savedAsset];
      if (command === 'project_worktree_images') return [];
      if (command === 'project_worktrees') return {
        repositoryRoot: 'C:/repo', selectedDirectory: 'C:/repo', projectRelativePath: '',
        worktrees: [{ path: 'C:/repo', projectDirectory: 'C:/repo', branch: 'main', head: 'a'.repeat(40), current: true,
          projectDirectoryAvailable: true, detached: false, dirty: false, changedFiles: 0, locked: false, prunable: false }],
      };
      if (command === 'project_dev_scripts') return { packageDirectory: 'C:/repo', packageManager: 'npm', scripts: [] };
      if (command === 'project_localhost_candidates') return [];
      if (command === 'project_dev_server_status') return { state: 'stopped', url: null, worktreePath: null, scriptName: null, verifiedForWorktree: false, httpStatus: null, error: null };
      throw new Error(`unexpected command ${command}`);
    });
    rememberProjectAssetDirectory('C:/repo', 'C:/repo');
  });
  afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); });

  it('abre a biblioteca privada completa dentro da aba Projeto', async () => {
    const sessions: Array<{ id: string; title: string }> = [];
    render(<WorkspaceSectionContext.Provider value={{ ...contextValue, section: 'project' }}>
      <ProjectPanel project="C:/repo" sessions={sessions} activeSession={null} nativeAvailable onPick={vi.fn()}
        onSelectSession={vi.fn()} onRenameSession={vi.fn()} onDeleteSession={vi.fn()} isSessionRunning={() => false}
        getSessionDisplayStatus={(id) => openCodeSessionDisplayState({ id, title: id })} onOpenInstructions={vi.fn()}
        onRefreshInstructionStatus={vi.fn().mockResolvedValue(undefined)} />
    </WorkspaceSectionContext.Provider>);

    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('project_assets_list', { directory: 'C:/repo' }));
    expect(await screen.findByText('saved.png')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Assets do Projeto' })).toBeTruthy();
    expect(invokeMock).toHaveBeenCalledWith('project_assets_list', { directory: 'C:/repo' });
    expect(invokeMock).toHaveBeenCalledWith('project_worktree_images', { worktreeDirectory: 'C:/repo' });
  });

  it('minimiza e restaura a gaveta Servidor / Worktree sem remover a galeria', async () => {
    render(<WorkspaceSectionContext.Provider value={{ ...contextValue, section: 'chat' }}>
      <ProjectPanel view="context" project="C:/repo" sessions={[]} activeSession={null} nativeAvailable={false} onPick={vi.fn()}
        onSelectSession={vi.fn()} onRenameSession={vi.fn()} onDeleteSession={vi.fn()} isSessionRunning={() => false}
        getSessionDisplayStatus={(id) => openCodeSessionDisplayState({ id, title: id })} onOpenInstructions={vi.fn()}
        onRefreshInstructionStatus={vi.fn().mockResolvedValue(undefined)} />
    </WorkspaceSectionContext.Provider>);

    expect(await screen.findByRole('region', { name: 'Servidor / Worktree' })).toBeTruthy();
    expect(await screen.findByRole('region', { name: 'Previews e screenshots do projeto' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Minimizar gaveta Servidor / Worktree' }));
    expect(screen.queryByRole('region', { name: 'Servidor / Worktree' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Previews e screenshots do projeto' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Minimizar gaveta Previews / Screenshots' }));
    expect(screen.queryByRole('region', { name: 'Previews e screenshots do projeto' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Expandir gaveta Servidor / Worktree' }));
    expect(screen.getByRole('region', { name: 'Servidor / Worktree' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Expandir gaveta Previews / Screenshots' }));
    expect(screen.getByRole('region', { name: 'Previews e screenshots do projeto' })).toBeTruthy();
  });

  it('mantém a biblioteca e os screenshots na aba Projeto sem repetir o Ambiente transferido', async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'project_assets_list') return [savedAsset];
      if (command === 'project_worktree_images') return [];
      if (command === 'project_worktrees') return {
        repositoryRoot: 'C:/repo', selectedDirectory: 'C:/repo', projectRelativePath: '',
        worktrees: [{ path: 'C:/repo', projectDirectory: 'C:/repo', branch: 'main', head: 'a'.repeat(40), current: true,
          projectDirectoryAvailable: true, detached: false, dirty: false, changedFiles: 0, locked: false, prunable: false }],
      };
      if (command === 'project_dev_scripts') return { packageDirectory: 'C:/repo', packageManager: 'npm', scripts: [] };
      if (command === 'project_localhost_candidates') return [];
      if (command === 'project_dev_server_status') return { state: 'stopped', url: null, worktreePath: null, scriptName: null, verifiedForWorktree: false, httpStatus: null, error: null };
      throw new Error(`unexpected command ${command}`);
    });
    const sessions: Array<{ id: string; title: string }> = [];
    render(<WorkspaceSectionContext.Provider value={{ ...contextValue, section: 'project' }}>
      <ProjectPanel project="C:/repo" sessions={sessions} activeSession={null} nativeAvailable onPick={vi.fn()}
        onSelectSession={vi.fn()} onRenameSession={vi.fn()} onDeleteSession={vi.fn()} isSessionRunning={() => false}
        getSessionDisplayStatus={(id) => openCodeSessionDisplayState({ id, title: id })} onOpenInstructions={vi.fn()}
        onRefreshInstructionStatus={vi.fn().mockResolvedValue(undefined)} />
    </WorkspaceSectionContext.Provider>);

    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('project_assets_list', { directory: 'C:/repo' }));
    expect(await screen.findByText('saved.png')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Servidor / Worktree' })).toBeNull();
    const assets = screen.getByRole('region', { name: 'Assets do Projeto' });
    const screenshots = screen.getByRole('region', { name: 'Screenshots do projeto' });
    expect(assets.compareDocumentPosition(screenshots) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(invokeMock).toHaveBeenCalledWith('project_assets_list', { directory: 'C:/repo' });
  });

  it('exibe Servidor / Worktree no espaço da lateral do Chat e remove o explorador de arquivos', async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'project_worktrees') return {
        repositoryRoot: 'C:/repo', selectedDirectory: 'C:/repo', projectRelativePath: '',
        worktrees: [{ path: 'C:/repo', projectDirectory: 'C:/repo', branch: 'main', head: 'a'.repeat(40), current: true,
          projectDirectoryAvailable: true, detached: false, dirty: false, changedFiles: 0, locked: false, prunable: false }],
      };
      if (command === 'project_previews_ui_list') return { directory: 'C:/repo/previews-ui', exists: false, images: [], warnings: [] };
      if (command === 'project_dev_scripts') return { packageDirectory: 'C:/repo', packageManager: 'npm', scripts: [{ name: 'dev', packageManager: 'npm', packageDirectory: 'C:/repo' }] };
      if (command === 'project_localhost_candidates') return [{ url: 'http://127.0.0.1:5173/', port: 5173, httpStatus: 200, verifiedForWorktree: true }];
      if (command === 'project_dev_server_status') return { state: 'stopped', url: null, worktreePath: null, scriptName: null, verifiedForWorktree: false, httpStatus: null, error: null };
      throw new Error(`unexpected command ${command}`);
    });
    const sessions: Array<{ id: string; title: string }> = [];
    render(<WorkspaceSectionContext.Provider value={{ ...contextValue, section: 'chat' }}>
      <ProjectPanel project="C:/repo" sessions={sessions} activeSession={null} nativeAvailable onPick={vi.fn()}
        onSelectSession={vi.fn()} onRenameSession={vi.fn()} onDeleteSession={vi.fn()} isSessionRunning={() => false}
        getSessionDisplayStatus={(id) => openCodeSessionDisplayState({ id, title: id })} onOpenInstructions={vi.fn()}
        onRefreshInstructionStatus={vi.fn().mockResolvedValue(undefined)} />
    </WorkspaceSectionContext.Provider>);

    const environment = await screen.findByRole('region', { name: 'Servidor / Worktree' });
    expect(environment.classList.contains('project-environment--compact')).toBe(true);
    expect(await within(environment).findByText('Projeto principal')).toBeTruthy();
    expect(await within(environment).findByText('Worktree ativa')).toBeTruthy();
    expect(within(environment).getByRole('combobox', { name: 'Selecionar worktree' })).toBeTruthy();
    expect(within(environment).getByRole('button', { name: 'Finalizar etapa' })).toBeTruthy();
    expect(within(environment).getByRole('textbox', { name: 'URL localhost' })).toBeTruthy();
    expect(within(environment).getByRole('button', { name: 'Conectar' })).toBeTruthy();
    expect(await within(environment).findByText(/http:\/\/127\.0\.0\.1:5173/)).toBeTruthy();
    expect(within(environment).getByRole('combobox', { name: 'Script de desenvolvimento' })).toBeTruthy();
    expect(await screen.findByRole('region', { name: 'Previews e screenshots do projeto' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Arquivos do projeto' })).toBeNull();
    expect(document.querySelector('.project-file-explorer')).toBeNull();
    expect(invokeMock).not.toHaveBeenCalledWith('project_file_entries', expect.anything());
  });

  it('importa o GLB selecionado para Assets do Projeto sem remover nem alterar versões pessoais', async () => {
    const firstAssetId = 'dcf563773ad837042cbb81558d2c69438f6bde6c5ffdb162dbfe4751ed357d5f';
    const secondAssetId = '579989aac2cbbd35eb84cb60fdc6542928faa002b8a19325dfc89c197575ccb2';
    const item = createStudio3DItem({ name: 'Carro do Estúdio', type: 'vehicle', purpose: 'rigging' });
    linkStudio3DReference(item.id, '1'.repeat(64));
    linkStudio3DModelFile(item.id, firstAssetId, 'generated');
    linkStudio3DModelFile(item.id, secondAssetId, 'generated');
    const personalReference = { ...savedAsset, profileId: 'personal' as const, filename: 'reference.png', assetId: '1'.repeat(64), sha256: '1'.repeat(64) };
    const firstModel = { ...savedAsset, profileId: 'personal' as const, filename: 'car-v1.glb', mime: 'model/gltf-binary', assetId: firstAssetId, sha256: firstAssetId, size: 8 };
    const secondModel = { ...savedAsset, profileId: 'personal' as const, filename: 'car-v2.glb', mime: 'model/gltf-binary', assetId: secondAssetId, sha256: secondAssetId, size: 8 };
    const firstDataUrl = 'data:model/gltf-binary;base64,Z2xURgIAAAA=';
    let importedProjectAsset = false;
    invokeMock.mockImplementation(async (command: string, args?: { assetId?: string; directory?: string; attachment?: { filename: string; mime: string; size: number; dataUrl: string } }) => {
      if (command === 'personal_assets_list') return [personalReference, firstModel, secondModel];
      if (command === 'personal_asset_read' && args?.assetId === firstAssetId) return { asset: firstModel, dataUrl: firstDataUrl };
      if (command === 'project_assets_list') return [];
      if (command === 'project_asset_import' && args?.attachment) {
        importedProjectAsset = true;
        return { ...firstModel, profileId: 'project', projectId: 'f'.repeat(64), ...args.attachment, assetId: firstAssetId, sha256: firstAssetId, addedAt: 200, available: true, fileAvailable: true, referenceCount: 0, exports: [] };
      }
      throw new Error(`unexpected command ${command}`);
    });
    const sessions: Array<{ id: string; title: string }> = [];
    render(<WorkspaceSectionContext.Provider value={{ ...contextValue, section: 'models3d' }}>
      <ProjectPanel project="C:/repo" sessions={sessions} activeSession={null} nativeAvailable onPick={vi.fn()}
        onSelectSession={vi.fn()} onRenameSession={vi.fn()} onDeleteSession={vi.fn()} isSessionRunning={() => false}
        getSessionDisplayStatus={(id) => openCodeSessionDisplayState({ id, title: id })} onOpenInstructions={vi.fn()}
        onRefreshInstructionStatus={vi.fn().mockResolvedValue(undefined)} />
    </WorkspaceSectionContext.Provider>);

    expect(await screen.findByRole('region', { name: 'Biblioteca do Estúdio 3D' })).toBeTruthy();
    expect(screen.getByText('Referências')).toBeTruthy();
    expect(screen.getAllByText('Meus modelos').length).toBeGreaterThan(0);
    expect(await screen.findByText('Carro do Estúdio')).toBeTruthy();
    expect(await screen.findByText('reference.png')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Versão do modelo Carro do Estúdio'), { target: { value: firstAssetId } });
    expect(screen.getByText((_, element) => element?.tagName === 'SMALL' && (element.textContent ?? '').includes('car-v1.glb'))).toBeTruthy();
    expect(invokeMock).toHaveBeenCalledWith('personal_assets_list');
    expect(invokeMock).not.toHaveBeenCalledWith('project_assets_list', expect.anything());

    const useButton = screen.getByRole('button', { name: 'Usar no projeto' });
    expect((useButton as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(useButton);
    expect(await screen.findByText(/car-v1\.glb está em Assets do Projeto/)).toBeTruthy();
    expect(importedProjectAsset).toBe(true);
    expect(invokeMock).toHaveBeenCalledWith('project_asset_import', {
      directory: 'C:/repo', attachment: expect.objectContaining({ filename: 'car-v1.glb', mime: 'model/gltf-binary', size: 8, dataUrl: firstDataUrl }),
    });
    expect(listStudio3DItems()[0]).toMatchObject({
      id: item.id, projectAssociation: 'C:/repo',
      modelFiles: [{ assetId: firstAssetId }, { assetId: secondAssetId }],
      referenceAssetIds: ['1'.repeat(64)],
    });
    expect([firstModel, secondModel].every((asset) => asset.profileId === 'personal' && asset.fileAvailable)).toBe(true);
    expect(invokeMock).not.toHaveBeenCalledWith('personal_asset_remove', expect.anything());
    expect(invokeMock).not.toHaveBeenCalledWith('project_asset_export_to_worktree', expect.anything());
  });

  it('ao clicar sem projeto ativo, informa como abrir um projeto sem tentar importar o modelo', async () => {
    const modelId = '2'.repeat(64);
    const item = createStudio3DItem({ name: 'Modelo sem projeto', type: 'vehicle', purpose: 'static' });
    linkStudio3DModelFile(item.id, modelId, 'generated');
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'personal_assets_list') return [{ ...savedAsset, profileId: 'personal', filename: 'vehicle.glb', mime: 'model/gltf-binary', assetId: modelId, sha256: modelId }];
      throw new Error(`unexpected command ${command}`);
    });
    const sessions: Array<{ id: string; title: string }> = [];
    render(<WorkspaceSectionContext.Provider value={{ ...contextValue, section: 'models3d' }}>
      <ProjectPanel project="Conversa livre" sessions={sessions} activeSession={null} nativeAvailable personal onPick={vi.fn()}
        onSelectSession={vi.fn()} onRenameSession={vi.fn()} onDeleteSession={vi.fn()} isSessionRunning={() => false}
        getSessionDisplayStatus={(id) => openCodeSessionDisplayState({ id, title: id })} onOpenInstructions={vi.fn()}
        onRefreshInstructionStatus={vi.fn().mockResolvedValue(undefined)} />
    </WorkspaceSectionContext.Provider>);

    fireEvent.click(await screen.findByRole('button', { name: 'Usar no projeto' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Nenhum projeto ativo.*Abra ou selecione um projeto/);
    expect(invokeMock).not.toHaveBeenCalledWith('project_asset_import', expect.anything());
    expect(listStudio3DItems()[0]?.projectAssociation).toBeNull();
  });

  it('mostra falha de importação sem associar o item nem alterar o Asset pessoal', async () => {
    const modelId = 'dcf563773ad837042cbb81558d2c69438f6bde6c5ffdb162dbfe4751ed357d5f';
    const item = createStudio3DItem({ name: 'Carro com falha de importação', type: 'vehicle', purpose: 'static' });
    linkStudio3DModelFile(item.id, modelId, 'generated');
    const personalModel = { ...savedAsset, profileId: 'personal' as const, filename: 'car.glb', mime: 'model/gltf-binary', size: 8, assetId: modelId, sha256: modelId };
    invokeMock.mockImplementation(async (command: string, args?: { assetId?: string }) => {
      if (command === 'personal_assets_list') return [personalModel];
      if (command === 'personal_asset_read' && args?.assetId === modelId) return { asset: personalModel, dataUrl: 'data:model/gltf-binary;base64,Z2xURgIAAAA=' };
      if (command === 'project_assets_list') return [];
      if (command === 'project_asset_import') throw new Error('Falha de armazenamento do projeto.');
      throw new Error(`unexpected command ${command}`);
    });
    const sessions: Array<{ id: string; title: string }> = [];
    render(<WorkspaceSectionContext.Provider value={{ ...contextValue, section: 'models3d' }}>
      <ProjectPanel project="C:/repo" sessions={sessions} activeSession={null} nativeAvailable onPick={vi.fn()}
        onSelectSession={vi.fn()} onRenameSession={vi.fn()} onDeleteSession={vi.fn()} isSessionRunning={() => false}
        getSessionDisplayStatus={(id) => openCodeSessionDisplayState({ id, title: id })} onOpenInstructions={vi.fn()}
        onRefreshInstructionStatus={vi.fn().mockResolvedValue(undefined)} />
    </WorkspaceSectionContext.Provider>);

    fireEvent.click(await screen.findByRole('button', { name: 'Usar no projeto' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Falha de armazenamento do projeto.');
    expect(listStudio3DItems()[0]?.projectAssociation).toBeNull();
    expect(invokeMock).not.toHaveBeenCalledWith('personal_asset_remove', expect.anything());
  });

  it('mantém o índice do Estúdio sem projeto associado até que o fluxo de uso seja solicitado', async () => {
    createStudio3DItem({ name: 'Objeto livre', type: 'object', purpose: 'static' });
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'personal_assets_list') return [];
      throw new Error(`unexpected command ${command}`);
    });
    const sessions: Array<{ id: string; title: string }> = [];
    render(<WorkspaceSectionContext.Provider value={{ ...contextValue, section: 'models3d' }}>
      <ProjectPanel project="Conversa livre" sessions={sessions} activeSession={null} nativeAvailable personal onPick={vi.fn()}
        onSelectSession={vi.fn()} onRenameSession={vi.fn()} onDeleteSession={vi.fn()} isSessionRunning={() => false}
        getSessionDisplayStatus={(id) => openCodeSessionDisplayState({ id, title: id })} onOpenInstructions={vi.fn()}
        onRefreshInstructionStatus={vi.fn().mockResolvedValue(undefined)} />
    </WorkspaceSectionContext.Provider>);

    expect(await screen.findByText('Objeto livre')).toBeTruthy();
    expect(listStudio3DItems()[0]?.projectAssociation).toBeNull();
    expect(invokeMock).not.toHaveBeenCalledWith('personal_assets_list');
    expect(invokeMock).not.toHaveBeenCalledWith('project_assets_list', expect.anything());
  });

  it('mantém o Estúdio 3D disponível em Conversa livre sem projeto e bloqueia o vínculo até haver arquivo 3D', async () => {
    createStudio3DItem({ name: 'Criatura de conceito', type: 'creature', purpose: 'concept' });
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'personal_assets_list') return [];
      throw new Error(`unexpected command ${command}`);
    });
    const sessions: Array<{ id: string; title: string }> = [];
    render(<WorkspaceSectionContext.Provider value={{ ...contextValue, section: 'models3d' }}>
      <ProjectPanel project="Conversa livre" sessions={sessions} activeSession={null} nativeAvailable personal onPick={vi.fn()}
        onSelectSession={vi.fn()} onRenameSession={vi.fn()} onDeleteSession={vi.fn()} isSessionRunning={() => false}
        getSessionDisplayStatus={(id) => openCodeSessionDisplayState({ id, title: id })} onOpenInstructions={vi.fn()}
        onRefreshInstructionStatus={vi.fn().mockResolvedValue(undefined)} />
    </WorkspaceSectionContext.Provider>);

    expect(await screen.findByRole('region', { name: 'Biblioteca do Estúdio 3D' })).toBeTruthy();
    expect(screen.getByText('Sem projeto ativo. Abra ou selecione um projeto no topo antes de importar um GLB da biblioteca.')).toBeTruthy();
    expect(screen.getByText('Criatura de conceito')).toBeTruthy();
    expect(screen.getByText('Aguardando referência')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Usar no projeto' }) as HTMLButtonElement).disabled).toBe(true);
    expect(invokeMock).not.toHaveBeenCalledWith('personal_assets_list');
    expect(invokeMock).not.toHaveBeenCalledWith('project_assets_list', expect.anything());
  });
});
