// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

import { PROJECT_ASSET_PATH_USE_EVENT, PROJECT_ASSET_REUSE_EVENT, projectAssetScopeKey, projectAssets, queueProjectAssetForReuse, queueProjectAssetPathForUse, resolveOutgoingAssets } from './project-assets';

const projectAsset = {
  assetId: 'a'.repeat(64), profileId: 'project' as const, projectId: 'f'.repeat(64), filename: 'sun.png', mime: 'image/png',
  size: 4, sha256: 'a'.repeat(64), addedAt: 1, available: true, fileAvailable: true, referenceCount: 0, exports: [],
};

afterEach(() => {
  invokeMock.mockReset();
  vi.restoreAllMocks();
  window.removeEventListener(PROJECT_ASSET_REUSE_EVENT, vi.fn());
});

describe('biblioteca de assets por escopo', () => {
  it('coalesce listagens simultâneas, reutiliza o snapshot curto e invalida após mutação', async () => {
    const scope = { directory: 'C:/cache/site', personal: false };
    const imported = { ...projectAsset, filename: 'moon.png' };
    let currentAssets = [projectAsset];
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'project_assets_list') return currentAssets;
      if (command === 'project_asset_import') { currentAssets = [imported]; return imported; }
      throw new Error(`unexpected command ${command}`);
    });

    try {
      const first = await Promise.all([projectAssets.list(scope), projectAssets.list(scope)]);
      expect(first).toEqual([[projectAsset], [projectAsset]]);
      expect(invokeMock.mock.calls.filter(([command]) => command === 'project_assets_list')).toHaveLength(1);
      await projectAssets.list(scope);
      expect(invokeMock.mock.calls.filter(([command]) => command === 'project_assets_list')).toHaveLength(1);

      await projectAssets.add(scope, { id: 'upload', filename: 'moon.png', mime: 'image/png', size: 4, dataUrl: 'data:image/png;base64,AAAA', role: null, usage: 'exact_asset' });
      await expect(projectAssets.list(scope)).resolves.toEqual([imported]);
      expect(invokeMock.mock.calls.filter(([command]) => command === 'project_assets_list')).toHaveLength(2);
    } finally {
      projectAssets.invalidateListCache(scope);
    }
  });

  it('encaminha listar, importar, ler e remoção lógica ao contrato nativo do escopo do Projeto', async () => {
    const image = { id: 'attachment', filename: 'sun.png', mime: 'image/png', size: 4, dataUrl: 'data:image/png;base64,AAAA', role: null, usage: 'exact_asset' as const };
    const imported = { assetId: 'a'.repeat(64), profileId: 'project' as const, projectId: 'project-hash', filename: image.filename, mime: image.mime, size: image.size, sha256: 'a'.repeat(64), addedAt: 1, available: true, fileAvailable: true, referenceCount: 0, exports: [] };
    invokeMock.mockResolvedValueOnce([imported]).mockResolvedValueOnce(imported).mockResolvedValueOnce({ asset: imported, dataUrl: image.dataUrl }).mockResolvedValueOnce({ ...imported, available: false });
    const scope = { directory: 'C:/work/site', personal: false };

    await expect(projectAssets.list(scope)).resolves.toEqual([imported]);
    await expect(projectAssets.add(scope, image)).resolves.toEqual(imported);
    await expect(projectAssets.read(scope, imported.assetId)).resolves.toMatchObject({ asset: imported });
    await expect(projectAssets.remove(scope, imported.assetId)).resolves.toMatchObject({ available: false });
    expect(invokeMock.mock.calls.map(([command]) => command)).toEqual([
      'project_assets_list', 'project_asset_import', 'project_asset_read', 'project_asset_remove',
    ]);
  });

  it('separa scope do Projeto e pessoal e marca a reutilização com seu contexto', () => {
    const projectScope = { directory: 'C:/work/site', personal: false };
    const personalScope = { directory: '', personal: true };
    const attachment = { id: 'asset-id', filename: 'sun.png', mime: 'image/png', size: 4, dataUrl: 'data:image/png;base64,AAAA', role: null, assetId: 'a'.repeat(64), assetProfileId: 'project' as const, assetProjectId: 'hash', assetScope: projectAssetScopeKey(projectScope) };
    const received: Event[] = [];
    const listener = (event: Event) => received.push(event);
    window.addEventListener(PROJECT_ASSET_REUSE_EVENT, listener);
    queueProjectAssetForReuse(projectScope, attachment);
    window.removeEventListener(PROJECT_ASSET_REUSE_EVENT, listener);

    expect(projectAssetScopeKey(projectScope)).not.toBe(projectAssetScopeKey(personalScope));
    expect(received).toHaveLength(1);
    expect(projectAssets.isReuseEvent(received[0]!)).toBe(true);
    expect((received[0] as CustomEvent).detail).toMatchObject({ personal: false, attachment: { assetId: 'a'.repeat(64), assetScope: projectAssetScopeKey(projectScope) } });
  });

  it('importa e relê o asset exato antes do envio, mas deixa Atual/Objetivo apenas como referências', async () => {
    const scope = { directory: 'C:/work/site', personal: false };
    const simple = { id: 'upload', filename: 'sun.png', mime: 'image/png', size: 4, dataUrl: 'data:image/png;base64,AAAA', role: null, usage: 'exact_asset' as const };
    const changed = vi.fn();
    const unsubscribe = projectAssets.subscribe(scope, changed);
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'project_asset_import') return { ...projectAsset, filename: simple.filename, size: simple.size };
      if (command === 'project_asset_read') return { asset: projectAsset, dataUrl: simple.dataUrl };
      throw new Error(`unexpected command ${command}`);
    });

    const [exact] = await resolveOutgoingAssets(scope, [simple]);
    unsubscribe();
    expect(invokeMock.mock.calls.map(([command]) => command)).toEqual(['project_asset_import', 'project_asset_read']);
    expect(changed).toHaveBeenCalledOnce();
    expect(exact).toMatchObject({ assetId: projectAsset.assetId, assetProfileId: 'project', assetProjectId: projectAsset.projectId, usage: 'exact_asset' });

    invokeMock.mockClear();
    const comparison = { ...simple, id: 'current', role: 'current' as const, usage: 'visual_reference' as const };
    const [reference] = await resolveOutgoingAssets(scope, [comparison]);
    expect(invokeMock).not.toHaveBeenCalled();
    expect(reference).toEqual(comparison);
  });

  it('relê pelo SHA-256 um asset existente selecionado como referência visual genérica', async () => {
    const scope = { directory: 'C:/work/site', personal: false };
    const reference = {
      id: projectAsset.assetId, filename: projectAsset.filename, mime: projectAsset.mime, size: projectAsset.size,
      dataUrl: 'data:image/png;base64,AAAA', role: 'reference' as const, usage: 'visual_reference' as const,
      assetId: projectAsset.assetId, assetProfileId: 'project' as const, assetProjectId: projectAsset.projectId,
      assetScope: projectAssetScopeKey(scope),
    };
    invokeMock.mockResolvedValue({ asset: projectAsset, dataUrl: 'data:image/png;base64,AAAA' });

    const [resolved] = await resolveOutgoingAssets(scope, [reference]);

    expect(invokeMock).toHaveBeenCalledOnce();
    expect(invokeMock).toHaveBeenCalledWith('project_asset_read', { directory: scope.directory, assetId: projectAsset.assetId });
    expect(resolved).toMatchObject({ role: 'reference', usage: 'visual_reference', assetId: projectAsset.assetId, dataUrl: 'data:image/png;base64,AAAA' });
  });

  it('solicita a disponibilização do original na worktree pelo caminho padrão nativo', async () => {
    const result = { assetId: projectAsset.assetId, sha256: projectAsset.assetId, path: 'C:/repo-worktrees/feature/src/assets/sun.png', relativePath: 'src/assets/sun.png' };
    invokeMock.mockResolvedValue(result);
    const scope = { directory: 'C:/repo', personal: false };

    await expect(projectAssets.exportToWorktree(scope, 'C:/repo-worktrees/feature', projectAsset.assetId, null)).resolves.toEqual(result);

    expect(invokeMock).toHaveBeenCalledWith('project_asset_export_to_worktree', {
      assetDirectory: 'C:/repo', worktreeDirectory: 'C:/repo-worktrees/feature', assetId: projectAsset.assetId, relativePath: null,
    });
  });

  it('só envia ao rascunho o caminho absoluto verificado dentro da worktree e o SHA correspondente', () => {
    const scope = { directory: 'C:/repo', personal: false };
    const received: Event[] = [];
    const listener = (event: Event) => received.push(event);
    window.addEventListener(PROJECT_ASSET_PATH_USE_EVENT, listener);
    queueProjectAssetPathForUse(scope, 'C:/repo-worktrees/feature', 'track.wav', {
      assetId: 'b'.repeat(64), sha256: 'b'.repeat(64),
      path: 'C:/repo-worktrees/feature/public/audio/track.wav', relativePath: 'public/audio/track.wav',
    });
    window.removeEventListener(PROJECT_ASSET_PATH_USE_EVENT, listener);

    expect(received).toHaveLength(1);
    expect((received[0] as CustomEvent).detail).toMatchObject({
      projectId: projectAssetScopeKey(scope), worktreeDirectory: 'C:/repo-worktrees/feature',
      filename: 'track.wav', assetId: 'b'.repeat(64), sha256: 'b'.repeat(64),
      absolutePath: 'C:/repo-worktrees/feature/public/audio/track.wav', relativePath: 'public/audio/track.wav',
    });
    expect(() => queueProjectAssetPathForUse(scope, 'C:/repo-worktrees/feature', 'track.wav', {
      assetId: 'b'.repeat(64), sha256: 'b'.repeat(64), path: 'C:/repo-worktrees/other/track.wav', relativePath: 'public/audio/track.wav',
    })).toThrow(/worktree/);
    expect(() => queueProjectAssetPathForUse(scope, 'C:/repo-worktrees/feature', 'track.wav', {
      assetId: 'b'.repeat(64), sha256: 'c'.repeat(64), path: 'C:/repo-worktrees/feature/track.wav', relativePath: '../track.wav',
    })).toThrow(/SHA-256|worktree/);
  });

  it('lista imagens da worktree ativa e importa a cópia selecionada por caminho e SHA exatos', async () => {
    const image = { path: 'C:/repo-worktrees/feature/src/assets/one.png', relativePath: 'src/assets/one.png', filename: 'one.png', mime: 'image/png', category: 'images' as const, size: 4, sha256: 'b'.repeat(64) };
    const imageFile = { image, dataUrl: 'data:image/png;base64,AAAA' };
    const imported = { ...projectAsset, assetId: image.sha256, sha256: image.sha256, filename: image.filename, size: image.size };
    invokeMock.mockResolvedValueOnce([image]).mockResolvedValueOnce(imageFile).mockResolvedValueOnce({ asset: imported, dataUrl: imageFile.dataUrl });
    const scope = { directory: 'C:/repo', personal: false };

    await expect(projectAssets.listWorktreeImages('C:/repo-worktrees/feature')).resolves.toEqual({ assets: [image], errors: [] });
    await expect(projectAssets.readWorktreeImage('C:/repo-worktrees/feature', image.relativePath, image.sha256)).resolves.toEqual(imageFile);
    await expect(projectAssets.importWorktreeImage(scope, 'C:/repo-worktrees/feature', image.relativePath, image.sha256))
      .resolves.toMatchObject({ asset: imported, dataUrl: 'data:image/png;base64,AAAA' });

    expect(invokeMock).toHaveBeenNthCalledWith(1, 'project_worktree_images', { worktreeDirectory: 'C:/repo-worktrees/feature' });
    expect(invokeMock).toHaveBeenNthCalledWith(3, 'project_asset_import_from_worktree', {
      assetDirectory: 'C:/repo', worktreeDirectory: 'C:/repo-worktrees/feature', relativePath: image.relativePath, sha256: image.sha256,
    });
    expect(invokeMock).toHaveBeenNthCalledWith(2, 'project_worktree_image_read', { worktreeDirectory: 'C:/repo-worktrees/feature', relativePath: image.relativePath, sha256: image.sha256 });
  });

  it('normaliza caminhos canônicos estendidos do Windows e conserva apenas caminhos dentro da worktree', async () => {
    const valid = { path: '\\\\?\\C:\\repo\\src\\assets\\logo.png', relativePath: 'src/assets/logo.png', filename: 'logo.png', mime: 'image/png', category: 'images', size: 4, sha256: 'b'.repeat(64) };
    const outside = { ...valid, path: '\\\\?\\C:\\repo-foreign\\src\\assets\\outside.png', relativePath: 'src/assets/outside.png', filename: 'outside.png', sha256: 'c'.repeat(64) };
    invokeMock.mockResolvedValueOnce({ assets: [outside, valid], errors: [] });

    const inventory = await projectAssets.listWorktreeImages('C:/repo');

    expect(inventory.assets).toEqual([valid]);
    expect(inventory.errors).toHaveLength(1);
    expect(inventory.errors[0]).toContain('\\\\?\\C:\\repo-foreign\\src\\assets\\outside.png');
    expect(inventory.errors[0]).toContain('fora da worktree selecionada');
  });

});
