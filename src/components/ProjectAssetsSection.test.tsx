// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

import { ProjectAssetsSection } from './ProjectAssetsSection';
import { PROJECT_ASSET_PATH_USE_EVENT, PROJECT_ASSET_REUSE_EVENT, projectAssetScopeKey, resolveOutgoingAssets } from '../services/project-assets';
import { clearProjectLocalhostSelection, rememberProjectLocalhostSelection } from '../services/project-environment';

const asset = {
  assetId: 'a'.repeat(64), profileId: 'project' as const, projectId: 'f'.repeat(64), filename: 'sun.png',
  mime: 'image/png', size: 10, sha256: 'a'.repeat(64), addedAt: 100, available: true, fileAvailable: true, referenceCount: 0, exports: [],
};

function pngFile(): File {
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
  const file = new File([bytes], 'sun.png', { type: 'image/png' });
  Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.slice().buffer });
  return file;
}

describe('Assets do Projeto', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'project_asset_import') return asset;
      if (command === 'project_assets_list') return [asset];
      if (command === 'project_worktree_images') return [];
      if (command === 'project_worktree_image_read') return { image: { path: 'C:/work/image.png', relativePath: 'image.png', filename: 'image.png', mime: 'image/png', category: 'images', size: 10, sha256: asset.sha256 }, dataUrl: 'data:image/png;base64,iVBORw0KGgo=' };
      return { asset, dataUrl: 'data:image/png;base64,iVBORw0KGgo=' };
    });
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); clearProjectLocalhostSelection('C:/repo-worktrees/feature'); });

  it('importa PNG pela biblioteca privada do projeto e exibe nome, integridade e status', async () => {
    render(<ProjectAssetsSection directory="C:/work/youdj" personal={false} nativeAvailable />);
    const input = screen.getByLabelText('Selecionar arquivos para Assets do Projeto');
    fireEvent.change(input, { target: { files: [pngFile()] } });

    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('project_asset_import', expect.objectContaining({ directory: 'C:/work/youdj' })));
    expect(await screen.findByText('sun.png')).toBeTruthy();
    expect(screen.getByText(/Disponível · SHA-256 verificado ao abrir/)).toBeTruthy();
    expect(screen.getByText(`SHA-256 · ${'a'.repeat(12)}…`)).toBeTruthy();
  });

  it('expande e atualiza a pasta imediatamente quando um Anexo simples é importado pelo fluxo de envio', async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'project_asset_import') return asset;
      if (command === 'project_asset_read') return { asset, dataUrl: 'data:image/png;base64,iVBORw0KGgo=' };
      if (command === 'project_assets_list') return [asset];
      if (command === 'project_worktree_images') return [];
      throw new Error(`unexpected command ${command}`);
    });
    const scope = { directory: 'C:/work/youdj', personal: false };
    render(<ProjectAssetsSection directory={scope.directory} personal={false} nativeAvailable />);
    const attachment = { id: 'simple-upload', filename: 'sun.png', mime: 'image/png', size: 10, dataUrl: 'data:image/png;base64,iVBORw0KGgo=', role: null, usage: 'exact_asset' as const };
    await resolveOutgoingAssets(scope, [attachment]);

    await waitFor(() => expect(document.querySelector('.project-assets__folder-toggle')?.getAttribute('aria-expanded')).toBe('true'));
    expect(await screen.findByText('sun.png')).toBeTruthy();
    expect(invokeMock).toHaveBeenCalledWith('project_asset_import', expect.objectContaining({ directory: scope.directory }));
  });

  it('mantém reutilização e bloqueia exclusão completa se não há worktree confirmada', async () => {
    render(<ProjectAssetsSection directory="C:/work/youdj" personal={false} nativeAvailable />);
    const folder = document.querySelector('.project-assets__folder-toggle')!;
    fireEvent.click(folder);
    expect(folder.getAttribute('aria-expanded')).toBe('true');
    await screen.findByText('sun.png');
    expect(screen.getByText('0 vínculo(s) histórico(s)')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Usar' })).toHaveProperty('disabled', false);
    expect(screen.getByRole('button', { name: 'Excluir completamente sun.png' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Excluir completamente sun.png' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(invokeMock).not.toHaveBeenCalledWith('project_asset_remove', expect.anything());
    const reused = new Promise<Event>((resolve) => window.addEventListener(PROJECT_ASSET_REUSE_EVENT, resolve, { once: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Usar' }));
    const event = await reused as CustomEvent;
    expect(event.detail).toMatchObject({
      projectId: projectAssetScopeKey({ directory: 'C:/work/youdj', personal: false }),
      attachment: { assetId: asset.assetId, assetScope: projectAssetScopeKey({ directory: 'C:/work/youdj', personal: false }) },
    });
  });

  it('lista imagens da worktree ativa, agrupa duplicatas por SHA e importa exatamente a escolhida', async () => {
    const otherHash = 'b'.repeat(64);
    const otherAsset = { ...asset, assetId: otherHash, sha256: otherHash, filename: 'other.png' };
    const images = [
      { path: 'C:/repo-worktrees/feature/src/assets/sun.png', relativePath: 'src/assets/sun.png', filename: 'sun.png', mime: 'image/png', category: 'images', size: 10, sha256: asset.sha256 },
      { path: 'C:/repo-worktrees/feature/public/sun-copy.png', relativePath: 'public/sun-copy.png', filename: 'sun-copy.png', mime: 'image/png', category: 'images', size: 10, sha256: asset.sha256 },
      { path: 'C:/repo-worktrees/feature/src/assets/other.png', relativePath: 'src/assets/other.png', filename: 'other.png', mime: 'image/png', category: 'images', size: 10, sha256: otherHash },
      { path: 'C:/repo-worktrees/feature/public/other-copy.png', relativePath: 'public/other-copy.png', filename: 'other-copy.png', mime: 'image/png', category: 'images', size: 10, sha256: otherHash },
    ];
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'project_assets_list') return [asset];
      if (command === 'project_worktree_images') return images;
      if (command === 'project_worktree_image_read') return { image: images[2], dataUrl: 'data:image/png;base64,BBBB' };
      if (command === 'project_asset_import_from_worktree') return { asset: otherAsset, dataUrl: 'data:image/png;base64,BBBB' };
      if (command === 'project_asset_read') return { asset, dataUrl: 'data:image/png;base64,AAAA' };
      throw new Error(`unexpected command ${command}`);
    });
    render(<ProjectAssetsSection directory="C:/repo" personal={false} nativeAvailable worktreeDirectory="C:/repo-worktrees/feature" />);
    fireEvent.click(document.querySelector('.project-assets__folder-toggle')!);

    expect(await screen.findByText(/src\/assets\/sun\.png/)).toBeTruthy();
    expect(screen.getByText(/public\/sun-copy\.png/)).toBeTruthy();
    expect(screen.getAllByText('other.png')).toHaveLength(1);
    expect(screen.getByText(/public\/other-copy\.png/)).toBeTruthy();
    expect(screen.queryByText('Arquivos já existentes na worktree ativa')).toBeNull();
    expect(screen.getByText('Biblioteca · Worktree')).toBeTruthy();
    expect(screen.getByText('Worktree · 2 locais')).toBeTruthy();
    expect(document.querySelector('.project-assets__folder > summary')?.textContent).toContain('src/assets');
    expect(invokeMock).toHaveBeenCalledWith('project_worktree_images', { worktreeDirectory: 'C:/repo-worktrees/feature' });

    const reused = new Promise<Event>((resolve) => window.addEventListener(PROJECT_ASSET_REUSE_EVENT, resolve, { once: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Importar other.png para a biblioteca e usar' }));
    const event = await reused as CustomEvent;
    expect(invokeMock).toHaveBeenCalledWith('project_asset_import_from_worktree', {
      assetDirectory: 'C:/repo', worktreeDirectory: 'C:/repo-worktrees/feature', relativePath: 'src/assets/other.png', sha256: otherHash,
    });
    expect(event.detail).toMatchObject({ targetWorkMode: 'visual', attachment: { assetId: otherHash, assetProjectId: 'f'.repeat(64), dataUrl: 'data:image/png;base64,BBBB' } });
  });

  it('pesquisa o catálogo e usa o caminho original verificado sem importar para Assets', async () => {
    const indexed = { path: 'C:/repo/sprites/hero.png', relativePath: 'sprites/hero.png', filename: 'hero.png', mime: 'image/png', category: 'images', size: 10, sha256: '9'.repeat(64) };
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'project_assets_list') return [];
      if (command === 'project_worktree_images') return [indexed];
      if (command === 'project_worktree_image_read') return { image: indexed, dataUrl: 'data:image/png;base64,AAAA' };
      throw new Error(`unexpected command ${command}`);
    });
    render(<ProjectAssetsSection directory="C:/repo" personal={false} nativeAvailable worktreeDirectory="C:/repo" defaultExpanded />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Pesquisar assets do projeto' }), { target: { value: 'sprites/hero' } });
    expect(await screen.findByText('hero.png')).toBeTruthy();
    const pathUse = new Promise<Event>((resolve) => window.addEventListener(PROJECT_ASSET_PATH_USE_EVENT, resolve, { once: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Usar' }));
    const event = await pathUse as CustomEvent;
    expect(event.detail).toMatchObject({ absolutePath: indexed.path, relativePath: indexed.relativePath, sha256: indexed.sha256 });
    expect(invokeMock).toHaveBeenCalledWith('project_worktree_image_read', { worktreeDirectory: 'C:/repo', relativePath: indexed.relativePath, sha256: indexed.sha256 });
    expect(invokeMock).not.toHaveBeenCalledWith('project_asset_import_from_worktree', expect.anything());
  });

  it('importa e usa uma imagem e um WAV distintos somente da worktree ativa, por caminho e SHA-256', async () => {
    const imageHash = '1'.repeat(64);
    const audioHash = '2'.repeat(64);
    const image = { path: 'C:/repo-worktrees/feature/src/assets/logo.png', relativePath: 'src/assets/logo.png', filename: 'logo.png', mime: 'image/png', category: 'images' as const, size: 12, sha256: imageHash };
    const audio = { path: 'C:/repo-worktrees/feature/public/audio/track.wav', relativePath: 'public/audio/track.wav', filename: 'track.wav', mime: 'audio/wav', category: 'audio' as const, size: 16, sha256: audioHash };
    const dataByHash: Record<string, string> = {
      [imageHash]: 'data:image/png;base64,iVBORw0KGgo=',
      [audioHash]: 'data:audio/wav;base64,UklGRgAAAABXQVZF',
    };
    const stored: Array<typeof asset> = [];
    invokeMock.mockImplementation(async (command: string, args: { relativePath?: string; sha256?: string } = {}) => {
      if (command === 'project_assets_list') return stored;
      if (command === 'project_worktree_images') return [image, audio];
      if (command === 'project_worktree_image_read') {
        const selected = [image, audio].find((item) => item.relativePath === args.relativePath && item.sha256 === args.sha256);
        if (!selected) throw new Error('caminho/hash não selecionados');
        return { image: selected, dataUrl: dataByHash[selected.sha256] };
      }
      if (command === 'project_asset_import_from_worktree') {
        const selected = [image, audio].find((item) => item.relativePath === args.relativePath && item.sha256 === args.sha256);
        if (!selected) throw new Error('importação não corresponde ao conteúdo selecionado');
        const imported = {
          assetId: selected.sha256, profileId: 'project' as const, projectId: 'f'.repeat(64), filename: selected.filename,
          mime: selected.mime, size: selected.size, sha256: selected.sha256, addedAt: 1, available: true,
          fileAvailable: true, referenceCount: 0, exports: [],
        };
        stored.push(imported);
        return { asset: imported, dataUrl: dataByHash[selected.sha256] };
      }
      throw new Error(`unexpected command ${command}`);
    });
    render(<ProjectAssetsSection directory="C:/repo" personal={false} nativeAvailable worktreeDirectory="C:/repo-worktrees/feature" />);
    fireEvent.click(document.querySelector('.project-assets__folder-toggle')!);

    const imageRow = (await screen.findByText('logo.png')).closest('li')!;
    const imageReuse = new Promise<Event>((resolve) => window.addEventListener(PROJECT_ASSET_REUSE_EVENT, resolve, { once: true }));
    fireEvent.click(within(imageRow).getByRole('button', { name: 'Importar logo.png para a biblioteca e usar' }));
    const imageEvent = await imageReuse as CustomEvent;
    expect(invokeMock).toHaveBeenCalledWith('project_asset_import_from_worktree', {
      assetDirectory: 'C:/repo', worktreeDirectory: 'C:/repo-worktrees/feature', relativePath: image.relativePath, sha256: imageHash,
    });
    expect(imageEvent.detail).toMatchObject({ targetWorkMode: 'visual', attachment: { assetId: imageHash, mime: 'image/png', role: 'reference', usage: 'visual_reference' } });

    fireEvent.change(screen.getByRole('combobox', { name: 'Filtrar assets por tipo' }), { target: { value: 'audio' } });
    const audioRow = (await screen.findByText('track.wav')).closest('li')!;
    const audioReuse = new Promise<Event>((resolve) => window.addEventListener(PROJECT_ASSET_REUSE_EVENT, resolve, { once: true }));
    fireEvent.click(within(audioRow).getByRole('button', { name: 'Importar track.wav para a biblioteca e usar' }));
    const audioEvent = await audioReuse as CustomEvent;
    expect(invokeMock).toHaveBeenCalledWith('project_asset_import_from_worktree', {
      assetDirectory: 'C:/repo', worktreeDirectory: 'C:/repo-worktrees/feature', relativePath: audio.relativePath, sha256: audioHash,
    });
    expect(audioEvent.detail).toMatchObject({
      projectId: projectAssetScopeKey({ directory: 'C:/repo', personal: false }),
      attachment: { assetId: audioHash, mime: 'audio/wav', role: null, usage: 'exact_asset', assetScope: projectAssetScopeKey({ directory: 'C:/repo', personal: false }) },
    });
    expect(audioEvent.detail.attachment.dataUrl).toBe(dataByHash[audioHash]);
  });

  it('seleciona a imagem exata entre arquivos de mesmo nome e mantém acesso pelo conteúdo de Assets', async () => {
    const firstHash = '3'.repeat(64);
    const selectedHash = '4'.repeat(64);
    const first = { path: 'C:/repo/src/assets/logo.png', relativePath: 'src/assets/logo.png', filename: 'logo.png', mime: 'image/png', category: 'images' as const, size: 10, sha256: firstHash };
    const selected = { path: 'C:/repo/public/logo.png', relativePath: 'public/logo.png', filename: 'logo.png', mime: 'image/png', category: 'images' as const, size: 11, sha256: selectedHash };
    const selectedAsset = { ...asset, assetId: selectedHash, sha256: selectedHash, filename: 'logo.png', size: 11 };
    invokeMock.mockImplementation(async (command: string, args: { relativePath?: string; sha256?: string } = {}) => {
      if (command === 'project_assets_list') return [asset];
      if (command === 'project_worktree_images') return [first, selected];
      if (command === 'project_worktree_image_read') {
        if (args.relativePath !== selected.relativePath || args.sha256 !== selectedHash) throw new Error('arquivo diferente do selecionado');
        return { image: selected, dataUrl: 'data:image/png;base64,SELECTED' };
      }
      if (command === 'project_asset_import_from_worktree') {
        if (args.relativePath !== selected.relativePath || args.sha256 !== selectedHash) throw new Error('arquivo diferente do selecionado');
        return { asset: selectedAsset, dataUrl: 'data:image/png;base64,SELECTED' };
      }
      throw new Error(`unexpected command ${command}`);
    });
    render(<ProjectAssetsSection directory="C:/repo" personal={false} nativeAvailable worktreeDirectory="C:/repo" defaultExpanded />);

    const rows = await screen.findAllByText('logo.png');
    const worktreeRow = rows.map((item) => item.closest('li')).find((row) => row?.textContent?.includes('public/logo.png'))!;
    const reuse = new Promise<Event>((resolve) => window.addEventListener(PROJECT_ASSET_REUSE_EVENT, resolve, { once: true }));
    fireEvent.click(within(worktreeRow).getByRole('button', { name: 'Importar logo.png para a biblioteca e usar' }));
    const event = await reuse as CustomEvent;

    expect(invokeMock).toHaveBeenCalledWith('project_asset_import_from_worktree', {
      assetDirectory: 'C:/repo', worktreeDirectory: 'C:/repo', relativePath: 'public/logo.png', sha256: selectedHash,
    });
    expect(event.detail.attachment).toMatchObject({ assetId: selectedHash, filename: 'logo.png', dataUrl: 'data:image/png;base64,SELECTED', role: 'reference', usage: 'visual_reference' });
    expect(event.detail.attachment.assetId).not.toBe(firstHash);
  });

  it('mantém assets válidos visíveis quando o inventário rejeita um caminho externo e informa o arquivo', async () => {
    const valid = { path: '\\\\?\\C:\\repo\\public\\assets\\valid.png', relativePath: 'public/assets/valid.png', filename: 'valid.png', mime: 'image/png', category: 'images', size: 10, sha256: '5'.repeat(64) };
    const outside = { ...valid, path: '\\\\?\\C:\\outside\\invalid.png', relativePath: 'public/assets/invalid.png', filename: 'invalid.png', sha256: '6'.repeat(64) };
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'project_assets_list') return [];
      if (command === 'project_worktree_images') return { assets: [outside, valid], errors: [] };
      throw new Error(`unexpected command ${command}`);
    });
    render(<ProjectAssetsSection directory="C:/repo" personal={false} nativeAvailable worktreeDirectory="C:/repo" defaultExpanded />);

    expect(await screen.findByText('valid.png')).toBeTruthy();
    const warning = await screen.findByRole('alert');
    expect(warning.textContent).toContain('invalid.png');
    expect(warning.textContent).toContain('fora da worktree selecionada');
    expect(screen.getByText('valid.png').closest('li')?.textContent).toContain('Imagens');
  });

  it('mostra prévia local com controles para áudio original de Assets', async () => {
    const audioAsset = { ...asset, filename: 'track.wav', mime: 'audio/wav', size: 16, sha256: 'e'.repeat(64), assetId: 'e'.repeat(64) };
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:verified-local-audio');
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'project_assets_list') return [audioAsset];
      if (command === 'project_worktree_images') return [];
      if (command === 'project_asset_read') return { asset: audioAsset, dataUrl: 'data:audio/wav;base64,UklGRgAAAABXQVZF' };
      throw new Error(`unexpected command ${command}`);
    });
    const view = render(<ProjectAssetsSection directory="C:/repo" personal={false} nativeAvailable />);
    fireEvent.click(document.querySelector('.project-assets__folder-toggle')!);
    fireEvent.change(screen.getByRole('combobox', { name: 'Filtrar assets por tipo' }), { target: { value: 'audio' } });
    const row = (await screen.findByText('track.wav')).closest('li')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Informações de track.wav' }));

    const player = await screen.findByRole('dialog', { name: 'Informações de track.wav' });
    await waitFor(() => expect(player.querySelector('audio')?.getAttribute('src')).toBe('blob:verified-local-audio'));
    expect(player.querySelector('audio')?.hasAttribute('controls')).toBe(true);
    expect(createObjectURL).toHaveBeenCalledOnce();
    view.unmount();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:verified-local-audio');
  });

  it('atualiza o inventário quando muda a worktree ativa', async () => {
    invokeMock.mockImplementation(async (command: string, args?: { worktreeDirectory?: string }) => {
      if (command === 'project_assets_list') return [asset];
      if (command === 'project_worktree_images') {
        const worktree = args?.worktreeDirectory ?? '';
        const filename = worktree.endsWith('feature-a') ? 'a.png' : 'b.png';
        return [{ path: `${worktree}/src/assets/${filename}`, relativePath: `src/assets/${filename}`, filename, mime: 'image/png', category: 'images', size: 10, sha256: filename === 'a.png' ? 'c'.repeat(64) : 'd'.repeat(64) }];
      }
      if (command === 'project_worktree_image_read') return { image: { path: 'C:/image.png', relativePath: 'image.png', filename: 'image.png', mime: 'image/png', category: 'images', size: 10, sha256: 'c'.repeat(64) }, dataUrl: 'data:image/png;base64,AAAA' };
      throw new Error(`unexpected command ${command}`);
    });
    const view = render(<ProjectAssetsSection directory="C:/repo" personal={false} nativeAvailable worktreeDirectory="C:/repo-worktrees/feature-a" />);
    fireEvent.click(document.querySelector('.project-assets__folder-toggle')!);
    expect(await screen.findByText('a.png')).toBeTruthy();

    view.rerender(<ProjectAssetsSection directory="C:/repo" personal={false} nativeAvailable worktreeDirectory="C:/repo-worktrees/feature-b" />);

    expect(await screen.findByText('b.png')).toBeTruthy();
    expect(screen.queryByText('a.png')).toBeNull();
  });

  it('copia o original para um caminho escolhido somente após confirmação explícita', async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'project_assets_list') return [asset];
      if (command === 'project_asset_read') return { asset, dataUrl: 'data:image/png;base64,iVBORw0KGgo=' };
      if (command === 'project_asset_export_to_worktree') return { assetId: asset.assetId, sha256: asset.sha256, path: 'C:/repo-worktrees/feature/src/assets/sun.png', relativePath: 'src/assets/sun.png' };
      if (command === 'project_worktree_images') return [];
      throw new Error(`unexpected command ${command}`);
    });
    vi.spyOn(window, 'prompt').mockReturnValue('src/assets/sun.png');
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<ProjectAssetsSection directory="C:/repo" personal={false} nativeAvailable worktreeDirectory="C:/repo-worktrees/feature" />);
    fireEvent.click(document.querySelector('.project-assets__folder-toggle')!);
    await screen.findByText('sun.png');

    fireEvent.click(screen.getByRole('button', { name: 'Copiar sun.png para a worktree' }));

    expect(await screen.findByText(/Original copiado e verificado/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Usar caminho no próximo pedido' })).toBeTruthy();
    expect(invokeMock).toHaveBeenCalledWith('project_asset_export_to_worktree', {
      assetDirectory: 'C:/repo', worktreeDirectory: 'C:/repo-worktrees/feature', assetId: asset.assetId, relativePath: 'src/assets/sun.png',
    });
    expect(window.prompt).toHaveBeenCalledOnce();
    expect(window.confirm).toHaveBeenCalledOnce();
    const pathUse = new Promise<Event>((resolve) => window.addEventListener(PROJECT_ASSET_PATH_USE_EVENT, resolve, { once: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Usar caminho no próximo pedido' }));
    const pathEvent = await pathUse as CustomEvent;
    expect(pathEvent.detail).toMatchObject({
      worktreeDirectory: 'C:/repo-worktrees/feature', relativePath: 'src/assets/sun.png',
      assetId: asset.assetId, sha256: asset.sha256, absolutePath: 'C:/repo-worktrees/feature/src/assets/sun.png',
    });
  });

  it('mostra o plano, pede confirmação única e atualiza Assets/localhost após exclusão completa', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const plan = {
      planToken: 'plan-token', assetId: asset.assetId, filename: asset.filename, sha256: asset.sha256,
      worktreePath: 'C:/repo-worktrees/feature', historicalReferenceCount: 2,
      files: [
        { path: 'src/assets/sun.png', action: 'remove-worktree-copy', sha256Before: asset.sha256, sha256After: null, size: asset.size, referenceCount: 0 },
        { path: 'src/styles/hero.css', action: 'edit-css', sha256Before: 'b'.repeat(64), sha256After: 'c'.repeat(64), size: 120, referenceCount: 1 },
        { path: 'src/components/Hero.tsx', action: 'edit-source', sha256Before: 'd'.repeat(64), sha256After: 'e'.repeat(64), size: 220, referenceCount: 2 },
        { path: `Assets do Projeto/project-hash/${asset.assetId}.blob`, action: 'remove-library-original', sha256Before: asset.sha256, sha256After: null, size: asset.size, referenceCount: 0 },
      ],
      references: [
        { path: 'src/styles/hero.css', line: 18, kind: 'background-image', text: `background-image: url('../assets/${asset.filename}');` },
        { path: 'src/components/Hero.tsx', line: 1, kind: 'static-image-import', text: `import hero from '../assets/${asset.filename}';` },
        { path: 'src/components/Hero.tsx', line: 2, kind: 'image-element-src', text: '<img src={hero} alt="hero" />' },
      ],
      blockers: [], notes: [], canExecute: true,
    };
    rememberProjectLocalhostSelection('C:/repo-worktrees/feature', {
      state: 'connected', url: 'http://127.0.0.1:4173/', worktreePath: 'C:/repo-worktrees/feature',
      scriptName: null, verifiedForWorktree: true, httpStatus: 200, error: null,
    });
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'project_assets_list') return [asset];
      if (command === 'project_worktree_images') return [];
      if (command === 'project_asset_deletion_plan') return plan;
      if (command === 'project_asset_delete_everywhere') return {
        assetId: asset.assetId, sha256: asset.sha256, removedFiles: ['src/assets/sun.png'],
        editedFiles: ['src/styles/hero.css', 'src/components/Hero.tsx'], worktreePath: 'C:/repo-worktrees/feature', recoveryCleanupPending: false,
      };
      if (command === 'project_localhost_open') return undefined;
      throw new Error(`unexpected command ${command}`);
    });
    render(<ProjectAssetsSection directory="C:/repo" personal={false} nativeAvailable worktreeDirectory="C:/repo-worktrees/feature" />);
    fireEvent.click(document.querySelector('.project-assets__folder-toggle')!);
    await screen.findByText('sun.png');

    fireEvent.click(screen.getByRole('button', { name: 'Excluir completamente sun.png' }));

    expect(await screen.findByRole('dialog', { name: 'Revisar exclusão completa' })).toBeTruthy();
    expect(screen.getByText('src/assets/sun.png')).toBeTruthy();
    expect(screen.getByText('src/styles/hero.css')).toBeTruthy();
    expect(screen.getByText('src/components/Hero.tsx')).toBeTruthy();
    expect(screen.getByText('Remover import e elemento de imagem estáticos')).toBeTruthy();
    expect(invokeMock).not.toHaveBeenCalledWith('project_asset_delete_everywhere', expect.anything());

    fireEvent.click(screen.getByRole('button', { name: 'Confirmar exclusão completa' }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('project_asset_delete_everywhere', {
      assetDirectory: 'C:/repo', worktreeDirectory: 'C:/repo-worktrees/feature', assetId: asset.assetId, planToken: 'plan-token',
    }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('project_localhost_open', { url: 'http://127.0.0.1:4173/' }));
    expect(invokeMock.mock.calls.filter(([command]) => command === 'project_localhost_open')).toHaveLength(1);
    expect(invokeMock.mock.calls.filter(([command]) => command === 'project_assets_list')).toHaveLength(2);
    expect(invokeMock.mock.calls.filter(([command]) => command === 'project_asset_deletion_plan')).toHaveLength(1);
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(screen.getByText('Localhost verificado aberto após a exclusão.')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Abrir localhost novamente' }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('project_localhost_open', { url: 'http://127.0.0.1:4173/' }));
    expect(invokeMock.mock.calls.filter(([command]) => command === 'project_localhost_open')).toHaveLength(2);
  });

  it('bloqueia exclusão completa quando a análise encontra referências não removíveis com segurança', async () => {
    const plan = {
      planToken: 'blocked-plan', assetId: asset.assetId, filename: asset.filename, sha256: asset.sha256,
      worktreePath: 'C:/repo-worktrees/feature', historicalReferenceCount: 0,
      files: [{ path: 'src/hero.tsx', action: 'remove-worktree-copy', sha256Before: asset.sha256, sha256After: null, size: asset.size, referenceCount: 1 }],
      references: [{ path: 'src/hero.tsx', line: 4, kind: 'literal-reference', text: `import hero from './${asset.filename}'` }],
      blockers: ['A transformação automática segura não foi comprovada.'], notes: [], canExecute: false,
    };
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'project_assets_list') return [asset];
      if (command === 'project_worktree_images') return [];
      if (command === 'project_asset_deletion_plan') return plan;
      throw new Error(`unexpected command ${command}`);
    });
    render(<ProjectAssetsSection directory="C:/repo" personal={false} nativeAvailable worktreeDirectory="C:/repo-worktrees/feature" />);
    fireEvent.click(document.querySelector('.project-assets__folder-toggle')!);
    await screen.findByText('sun.png');
    fireEvent.click(screen.getByRole('button', { name: 'Excluir completamente sun.png' }));

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Confirmar exclusão completa' }) as HTMLButtonElement).disabled).toBe(true);
    expect(invokeMock).not.toHaveBeenCalledWith('project_asset_delete_everywhere', expect.anything());
  });
});
