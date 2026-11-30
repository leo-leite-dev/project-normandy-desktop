// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock, isTauri: () => true }));

import { ProjectPreviewsGallery } from './ProjectPreviewsGallery';

const projectDirectory = 'C:/repo-worktrees/feature';
const worktrees = {
  repositoryRoot: 'C:/repo', selectedDirectory: projectDirectory, projectRelativePath: '',
  worktrees: [{ path: projectDirectory, projectDirectory, projectDirectoryAvailable: true, branch: 'feature',
    head: 'a'.repeat(40), current: true, detached: false, dirty: false, changedFiles: 0, locked: false, prunable: false }],
};

function preview(filename: string, modifiedAt: number) {
  return { filename, relativePath: `previews-ui/${filename}`, mime: 'image/png' as const, size: 10, modifiedAt };
}

afterEach(() => cleanup());
beforeEach(() => invokeMock.mockReset());

it('lista, ordena, pesquisa, amplia imagens e abre a biblioteca compartilhada', async () => {
  const older = preview('captura-antiga.png', 1_700_000_000_000);
  const newer = preview('captura-recente.png', 1_800_000_000_000);
  const unexpectedCommands: unknown[] = [];
  invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    if (command === 'project_worktrees') return worktrees;
    if (command === 'project_previews_ui_list') return { directory: `${projectDirectory}/previews-ui`, exists: true, images: [older, newer], warnings: [] };
    if (command === 'project_previews_ui_image_read') return { dataUrl: 'data:image/png;base64,iVBORw0KGgo=' };
    if (command === 'project_previews_ui_open_folder') return undefined;
    if (command === undefined) return undefined;
    unexpectedCommands.push([command, args]);
    return undefined;
  });

  const view = render(<ProjectPreviewsGallery directory={projectDirectory} nativeAvailable personal={false} />);
  const newerName = await screen.findByText('captura-recente.png');
  await screen.findByText('captura-antiga.png');
  const cards = [...view.container.querySelectorAll<HTMLElement>('.project-previews-gallery__card')];
  expect(cards.map((card) => card.querySelector('strong')?.textContent)).toEqual(['captura-recente.png', 'captura-antiga.png']);
  expect(within(cards[0]!).getByText(/10 B ·/)).toBeTruthy();

  fireEvent.change(screen.getByRole('textbox', { name: 'Pesquisar previews pelo nome' }), { target: { value: 'antiga' } });
  expect(screen.queryByText('captura-recente.png')).toBeNull();
  expect(screen.getByText('captura-antiga.png')).toBeTruthy();
  fireEvent.change(screen.getByRole('textbox', { name: 'Pesquisar previews pelo nome' }), { target: { value: '' } });

  const recentCard = view.container.querySelector<HTMLElement>('.project-previews-gallery__card')!;
  await waitFor(() => expect((within(recentCard).getByRole('button', { name: 'Ampliar captura-recente.png' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(within(recentCard).getByRole('button', { name: 'Ampliar captura-recente.png' }));
  const dialog = screen.getByRole('dialog', { name: 'Screenshot captura-recente.png' });
  expect(within(dialog).getByText('previews-ui/captura-recente.png')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Fechar screenshot ampliada' }));

  fireEvent.click(screen.getByRole('button', { name: 'Abrir biblioteca de screenshots no Windows' }));
  await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('project_previews_ui_open_folder', { worktreeDirectory: projectDirectory }));
  expect(invokeMock).toHaveBeenCalledWith('project_previews_ui_image_read', {
    worktreeDirectory: projectDirectory, relativePath: newer.relativePath, expectedSize: newer.size, expectedModifiedAt: newer.modifiedAt,
  });
  expect(unexpectedCommands).toEqual([]);
  expect(newerName.textContent).toBe('captura-recente.png');
});

it('atualiza sem reiniciar e diferencia a pasta ausente da vazia', async () => {
  let listing = { directory: `${projectDirectory}/previews-ui`, exists: false, images: [] as ReturnType<typeof preview>[], warnings: [] as string[] };
  invokeMock.mockImplementation(async (command: string) => {
    if (command === 'project_worktrees') return worktrees;
    if (command === 'project_previews_ui_list') return listing;
    if (command === undefined) return undefined;
    throw new Error(`Comando inesperado ${command}`);
  });
  const view = render(<ProjectPreviewsGallery directory={projectDirectory} nativeAvailable personal={false} />);
  await waitFor(() => expect(screen.getByText((_, element) => element?.classList.contains('project-previews-gallery__state') === true).textContent).toContain('Ainda não há imagens'));

  listing = { ...listing, exists: true };
  fireEvent.click(screen.getByRole('button', { name: 'Atualizar Previews / Screenshots' }));
  expect(await screen.findByText(/ainda não contém imagens/)).toBeTruthy();
  listing = { ...listing, images: [preview('nova.png', 1_800_000_000_000)] };
  fireEvent.click(screen.getByRole('button', { name: 'Atualizar Previews / Screenshots' }));
  expect(await screen.findByText('nova.png')).toBeTruthy();
  expect(invokeMock.mock.calls.filter(([command]) => command === 'project_previews_ui_list').length).toBeGreaterThanOrEqual(3);
  view.unmount();
});

it('suspende o polling e o listener de screenshots quando a galeria sai da rota ativa', async () => {
  invokeMock.mockImplementation(async (command: string) => {
    if (command === 'project_worktrees') return worktrees;
    if (command === 'project_previews_ui_list') return { directory: `${projectDirectory}/previews-ui`, exists: true, images: [], warnings: [] };
    if (command === undefined) return undefined;
    throw new Error(`Comando inesperado ${command}`);
  });
  const setIntervalSpy = vi.spyOn(window, 'setInterval');
  const clearIntervalSpy = vi.spyOn(window, 'clearInterval');
  const view = render(<ProjectPreviewsGallery directory={projectDirectory} nativeAvailable personal={false} backgroundEnabled />);
  await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('project_previews_ui_list', { worktreeDirectory: projectDirectory }));
  const pollingTimer = setIntervalSpy.mock.results.find((result) => result.type === 'return')?.value;
  expect(pollingTimer).toBeDefined();
  const priorListCalls = invokeMock.mock.calls.filter(([command]) => command === 'project_previews_ui_list').length;

  view.rerender(<ProjectPreviewsGallery directory={projectDirectory} nativeAvailable personal={false} backgroundEnabled={false} />);
  expect(clearIntervalSpy).toHaveBeenCalledWith(pollingTimer);
  window.dispatchEvent(new CustomEvent('normandy:project-screenshots-updated', { detail: projectDirectory }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(invokeMock.mock.calls.filter(([command]) => command === 'project_previews_ui_list')).toHaveLength(priorListCalls);
  expect(view.container.querySelector('.project-previews-gallery')).toBeTruthy();
});

it('atualiza a galeria pelo evento da captura e mostra screenshots armazenadas na pasta do projeto', async () => {
  const image = {
    filename: 'grand-casino-facade.png', relativePath: 'screenshots/casino/grand-casino-facade.png',
    mime: 'image/png' as const, size: 2_096_374, modifiedAt: 1_800_000_000_000,
  };
  let captured = false;
  invokeMock.mockImplementation(async (command: string) => {
    if (command === 'project_worktrees') return worktrees;
    if (command === 'project_previews_ui_list') return {
      directory: 'Biblioteca global · screenshots e previews-ui da worktree ativa',
      exists: captured, images: captured ? [image] : [], warnings: [],
    };
    if (command === undefined) return undefined;
    throw new Error(`Comando inesperado ${command}`);
  });

  render(<ProjectPreviewsGallery directory={projectDirectory} nativeAvailable personal={false} />);
  await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('project_previews_ui_list', { worktreeDirectory: projectDirectory }));
  await waitFor(() => expect(screen.getByText(/Ainda não há imagens/)).toBeTruthy());
  captured = true;
  window.dispatchEvent(new CustomEvent('normandy:project-screenshots-updated', { detail: projectDirectory }));

  expect(await screen.findByText(image.filename)).toBeTruthy();
  expect(screen.getByText(image.relativePath)).toBeTruthy();
});

it('salva na biblioteca compartilhada uma captura real da página localhost selecionada', async () => {
  let captured = false;
  invokeMock.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    if (command === 'project_worktrees') return worktrees;
    if (command === 'project_previews_ui_list') return {
      directory: 'Biblioteca global de screenshots · previews-ui da worktree ativa', exists: captured,
      images: captured ? [{
        filename: 'sample-project-manual-1.png', relativePath: 'global-screenshots/sample-project-manual-1.png',
        mime: 'image/png', size: 10, modifiedAt: 1_800_000_000_000,
      }] : [], warnings: [],
    };
    if (command === 'project_screenshot_capture_manual') { captured = true; return 'sample-project-manual-1.png'; }
    if (command === 'project_previews_ui_image_read') return { dataUrl: 'data:image/png;base64,iVBORw0KGgo=' };
    if (command === undefined) return undefined;
    throw new Error(`Comando inesperado ${command} ${JSON.stringify(args)}`);
  });

  render(<ProjectPreviewsGallery directory={projectDirectory} nativeAvailable personal={false} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Capturar screenshot local' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'URL localhost para captura' }), { target: { value: 'http://127.0.0.1:8787' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Rota local para captura' }), { target: { value: '/casino' } });
  fireEvent.click(screen.getByRole('button', { name: 'Capturar' }));

  expect(await screen.findByText(/Screenshot real salva na biblioteca compartilhada: sample-project-manual-1\.png/)).toBeTruthy();
  expect(await screen.findByText('sample-project-manual-1.png')).toBeTruthy();
  expect(invokeMock).toHaveBeenCalledWith('project_screenshot_capture_manual', {
    worktreeDirectory: projectDirectory, url: 'http://127.0.0.1:8787', route: '/casino',
    viewportOnly: true, interactiveAuth: false, settleMs: 1_200,
  });
  expect(invokeMock).toHaveBeenCalledWith('project_previews_ui_image_read', {
    worktreeDirectory: projectDirectory, relativePath: 'global-screenshots/sample-project-manual-1.png',
    expectedSize: 10, expectedModifiedAt: 1_800_000_000_000,
  });
});

it('não consulta arquivos do projeto no perfil pessoal', () => {
  render(<ProjectPreviewsGallery directory="" nativeAvailable personal />);
  expect(screen.getByText(/Abra o perfil Projeto/)).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Atualizar Previews / Screenshots' }) as HTMLButtonElement).disabled).toBe(true);
  expect(invokeMock).not.toHaveBeenCalled();
});
