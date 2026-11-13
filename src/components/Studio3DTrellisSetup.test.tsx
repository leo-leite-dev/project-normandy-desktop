// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invokeMock = vi.hoisted(() => vi.fn());
const openMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: openMock }));

import { Studio3DTrellisSetup } from './Studio3DTrellisSetup';

const config = {
  resolution: 512, seed: 42, steps: 12, gpuIndex: 0, requireGpu: true, cpuFallbackAllowed: false,
  textureFormat: 'WebP', processEnvironment: { GGML_VK_DISABLE_INTEGER_DOT_PRODUCT: '1' },
};
const absent = {
  status: 'absent', message: 'TRELLIS não configurado.', installationDirectory: 'C:/Local/Normandy/studio3d/engines/trellis',
  modelsDirectory: 'C:/Local/Normandy/studio3d/engines/trellis/versions/q4/models', version: null,
  backend: null, gpuTarget: null, weightsRevision: null, quantization: null, verifiedFiles: 0, totalFiles: 13, configuration: null,
};
const available = {
  ...absent, status: 'available', message: 'Arquivos verificados.', version: 'trellis.cpp v0.8.1', backend: 'Vulkan',
  gpuTarget: 'AMD Radeon RX 6750 XT', weightsRevision: 'a57397bd3d351599d9729fc144b3f87c3f87d65b',
  quantization: 'Q4', verifiedFiles: 13, configuration: config,
};
const invalid = { ...absent, status: 'invalid', message: 'SHA-256 divergente em shape_flow_512.gguf.' };

describe('configuração local TRELLIS.2', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    openMock.mockReset();
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('detecta ausência e registra o runtime/pesos existentes via pasta escolhida', async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'studio3d_trellis_status') return absent;
      if (command === 'studio3d_trellis_configure') return available;
      throw new Error(`unexpected command ${command}`);
    });
    openMock.mockResolvedValue('C:/Users/Sille/AppData/Local/Normandy/Tools/Trellis/experiments/validated');
    render(<Studio3DTrellisSetup nativeAvailable />);

    expect(await screen.findByText('TRELLIS não configurado.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Localizar runtime e pesos existentes' }));

    expect(await screen.findByText('Arquivos verificados.')).toBeTruthy();
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('studio3d_trellis_configure', {
      sourceRoot: 'C:/Users/Sille/AppData/Local/Normandy/Tools/Trellis/experiments/validated',
    }));
    expect(screen.getByText(/Vulkan · Q4 · AMD Radeon RX 6750 XT/)).toBeTruthy();
    expect(screen.getByText(/GGML_VK_DISABLE_INTEGER_DOT_PRODUCT=1/)).toBeTruthy();
    expect(invokeMock.mock.calls.some(([command]) => String(command).includes('generation'))).toBe(false);
  });

  it('exibe motor inválido e permite revalidar sem iniciar geração', async () => {
    invokeMock.mockResolvedValue(invalid);
    render(<Studio3DTrellisSetup nativeAvailable />);

    expect(await screen.findByText('SHA-256 divergente em shape_flow_512.gguf.')).toBeTruthy();
    expect(screen.getByText('CONFIGURAÇÃO INVÁLIDA')).toBeTruthy();
  });

  it('recusa respostas IPC que não declaram o perfil Q4/Vulkan validado', async () => {
    invokeMock.mockResolvedValue({ ...available, gpuTarget: 'Outro adaptador' });
    render(<Studio3DTrellisSetup nativeAvailable />);

    expect((await screen.findByRole('alert')).textContent).toMatch(/não corresponde à validação Q4\/Vulkan registrada/);
  });
});
