// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { VisualQaPanel } from './VisualQaPanel';

const qaApi = vi.hoisted(() => ({
  visualQaWindows: vi.fn(), visualQaAuthorizeWindow: vi.fn(), visualQaCapture: vi.fn(), visualQaRevokeWindow: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../services/opencode', () => ({ openCode: qaApi }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

it('autoriza uma janela selecionada, captura e mostra a imagem recebida', async () => {
  qaApi.visualQaWindows.mockResolvedValue([{ id: 'abc', processId: 42, title: 'Navegador de teste' }]);
  qaApi.visualQaAuthorizeWindow.mockImplementation(async (_directory: string, _session: string | null, target: { id: string; processId: number; title: string }) => target);
  qaApi.visualQaCapture.mockResolvedValue({ title: 'Navegador de teste', width: 800, height: 600, capturedAt: 1, dataUrl: 'data:image/bmp;base64,Qk0=' });
  render(<VisualQaPanel directory="C:\project" sessionId="session-1" nativeAvailable />);

  fireEvent.click(screen.getByRole('button', { name: 'Atualizar janelas' }));
  await screen.findByRole('option', { name: 'Navegador de teste' });
  fireEvent.change(screen.getByLabelText('Janela disponível'), { target: { value: 'abc' } });
  await waitFor(() => expect(qaApi.visualQaRevokeWindow).toHaveBeenCalled());
  fireEvent.click(screen.getByRole('button', { name: 'Autorizar janela' }));
  await screen.findByText('Autorizada:');
  fireEvent.click(screen.getByRole('button', { name: 'Capturar agora' }));
  const image = await screen.findByRole('img', { name: 'Captura real da janela Navegador de teste' });
  expect(image.getAttribute('src')).toBe('data:image/bmp;base64,Qk0=');
  expect(qaApi.visualQaCapture).toHaveBeenCalledWith('C:\\project', 'session-1');
});

it('não inicia captura sem janela autorizada e informa janela indisponível em erro de identidade', async () => {
  qaApi.visualQaWindows.mockResolvedValue([{ id: 'abc', processId: 42, title: 'Navegador de teste' }]);
  qaApi.visualQaAuthorizeWindow.mockImplementation(async (_directory: string, _session: string | null, target: { id: string; processId: number; title: string }) => target);
  qaApi.visualQaCapture.mockRejectedValue(new Error('A janela autorizada não está mais disponível.'));
  render(<VisualQaPanel directory="C:\project" sessionId={null} nativeAvailable />);
  expect(screen.queryByRole('button', { name: 'Capturar agora' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Atualizar janelas' }));
  await screen.findByRole('option', { name: 'Navegador de teste' });
  fireEvent.change(screen.getByLabelText('Janela disponível'), { target: { value: 'abc' } });
  await waitFor(() => expect(qaApi.visualQaRevokeWindow).toHaveBeenCalled());
  fireEvent.click(screen.getByRole('button', { name: 'Autorizar janela' }));
  await screen.findByText('Autorizada:');
  fireEvent.click(screen.getByRole('button', { name: 'Capturar agora' }));
  expect((await screen.findByRole('status')).textContent).toContain('Janela indisponível');
  expect(qaApi.visualQaCapture).toHaveBeenCalledTimes(1);
});
