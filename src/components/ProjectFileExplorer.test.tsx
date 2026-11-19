// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const filesMock = vi.hoisted(() => vi.fn());
vi.mock('../services/project-environment', () => ({
  projectEnvironment: { files: filesMock },
}));

import { ProjectFileExplorer } from './ProjectFileExplorer';

describe('explorador de arquivos do projeto', () => {
  beforeEach(() => {
    filesMock.mockReset();
    filesMock.mockImplementation(async (_directory: string, relativeDirectory: string) => relativeDirectory === 'src'
      ? { relativeDirectory: 'src', entries: [{ name: 'App.tsx', relativePath: 'src/App.tsx', kind: 'file', size: 120 }] }
      : { relativeDirectory: '', entries: [
          { name: 'src', relativePath: 'src', kind: 'directory', size: 0 },
          { name: 'README.md', relativePath: 'README.md', kind: 'file', size: 100 },
          { name: 'link-out', relativePath: 'link-out', kind: 'symlink', size: 0 },
        ] });
  });

  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('lista entradas retornadas pelo serviço e navega entre diretórios reais', async () => {
    render(<ProjectFileExplorer directory="C:/repo" nativeAvailable personal={false} onOpenProject={vi.fn()} />);

    expect(await screen.findByRole('button', { name: /README\.md/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Abrir pasta src' })).toBeTruthy();
    expect((screen.getByRole('button', { name: /link-out/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir pasta src' }));
    expect(await screen.findByRole('button', { name: /App\.tsx/ })).toBeTruthy();
    expect(filesMock).toHaveBeenLastCalledWith('C:/repo', 'src');
  });

  it('filtra apenas entradas listadas e não inventa arquivos quando nenhum projeto está selecionado', async () => {
    render(<ProjectFileExplorer directory="C:/repo" nativeAvailable personal={false} onOpenProject={vi.fn()} />);
    await screen.findByText('README.md');
    fireEvent.change(screen.getByRole('textbox', { name: 'Pesquisar arquivos do projeto' }), { target: { value: 'src' } });
    expect(screen.getByRole('button', { name: 'Abrir pasta src' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /README\.md/ })).toBeNull();

    cleanup();
    render(<ProjectFileExplorer directory="" nativeAvailable personal={false} onOpenProject={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('Selecione um projeto para navegar pelos arquivos reais.')).toBeTruthy());
    expect(filesMock).not.toHaveBeenCalledWith('', '');
  });
});
