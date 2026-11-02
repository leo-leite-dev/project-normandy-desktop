// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  readProjectInstructions: vi.fn(), saveProjectInstructions: vi.fn(), readPersonalInstructions: vi.fn(),
  savePersonalInstructions: vi.fn(), readSelectedInstructionFile: vi.fn(), open: vi.fn(),
}));
vi.mock('../services/opencode', () => ({ openCode: mocks }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: mocks.open }));
import { InstructionsDialog } from './InstructionsDialog';

afterEach(() => { cleanup(); vi.clearAllMocks(); });

it('loads, edits and saves only the selected project instructions, then marks new-session requirement', async () => {
  mocks.readProjectInstructions.mockResolvedValue('# Regras existentes\n');
  mocks.saveProjectInstructions.mockResolvedValue(undefined);
  render(<InstructionsDialog directory={'C:\\fixture\\project'} onClose={vi.fn()} />);
  const editor = await screen.findByRole('textbox', { name: 'Conteúdo das instruções' });
  expect((editor as HTMLTextAreaElement).value).toBe('# Regras existentes\n');
  fireEvent.change(editor, { target: { value: '# Regras atualizadas\n' } });
  fireEvent.click(screen.getByRole('button', { name: /Salvar/ }));
  await waitFor(() => expect(mocks.saveProjectInstructions).toHaveBeenCalledWith('C:\\fixture\\project', '# Regras atualizadas\n'));
  expect(screen.getByText(/nova sessão para surtir efeito/)).toBeTruthy();
});

it('keeps imported personality independent and requires confirmation before replacing it', async () => {
  mocks.readPersonalInstructions.mockResolvedValue('# Personalidade guardada\n');
  mocks.readSelectedInstructionFile.mockResolvedValue('# Conteúdo importado\n');
  mocks.open.mockResolvedValue('C:\\fixture\\PERSONALITY.md');
  vi.spyOn(window, 'confirm').mockReturnValue(false);
  render(<InstructionsDialog personal onClose={vi.fn()} />);
  const editor = await screen.findByRole('textbox', { name: 'Conteúdo das instruções' });
  fireEvent.click(screen.getByRole('button', { name: 'Importar .md' }));
  await waitFor(() => expect(window.confirm).toHaveBeenCalled());
  expect((editor as HTMLTextAreaElement).value).toBe('# Personalidade guardada\n');
  expect(mocks.saveProjectInstructions).not.toHaveBeenCalled();
  expect(mocks.savePersonalInstructions).not.toHaveBeenCalled();
});

it('restores unsaved project edits without writing to disk', async () => {
  mocks.readProjectInstructions.mockResolvedValue('# Original\n');
  render(<InstructionsDialog directory={'C:\\fixture\\other-project'} onClose={vi.fn()} />);
  const editor = await screen.findByRole('textbox', { name: 'Conteúdo das instruções' });
  fireEvent.change(editor, { target: { value: '# Rascunho\n' } });
  fireEvent.click(screen.getByRole('button', { name: /Restaurar/ }));
  expect((editor as HTMLTextAreaElement).value).toBe('# Original\n');
  expect(mocks.saveProjectInstructions).not.toHaveBeenCalled();
});
