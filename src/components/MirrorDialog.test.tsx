// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MirrorDialog } from './MirrorDialog';
import type { MirrorImageGenerator, MirrorMemory } from '../types';

const dialogOpen = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: dialogOpen }));

const portraitUrl = 'data:image/png;base64,iVBORw0KGgo=';
const memory: MirrorMemory = {
  schemaVersion: 1,
  currentPortrait: { versionId: 'portrait-current', source: 'snapshot', reference: 'snapshots/portrait-current.png', filename: 'retrato-atual.png', mime: 'image/png', mirrored: true },
  portraitHistory: [{ versionId: 'official-normandy-avatar-v1', source: 'official', reference: 'official:normandy-avatar.png', filename: 'normandy-avatar.png', mime: 'image/png', mirrored: false }],
  autonomyEnabled: false,
  history: [{
    id: 'mir-previous', portraitVersionId: 'official-normandy-avatar-v1', snapshotReference: 'snapshots/mir-previous.png',
    description: 'Cabelo azul', impression: 'Visual sereno', aestheticPreferences: 'A luz', changesToTry: 'Uma franja',
    reflection: 'Reflexão antiga real', observedAt: 1_799_000_000_000, sessionId: 'ses_mirror', userMessageId: 'msg_user_old', assistantMessageId: 'msg_assistant_old',
  }],
  lastObservation: {
    id: 'mir-current', portraitVersionId: 'portrait-current', snapshotReference: 'snapshots/mir-current.png',
    description: 'Cabelo castanho', impression: 'Visual diferente', aestheticPreferences: 'O contraste', changesToTry: 'Experimentaria outro corte',
    reflection: 'Última reflexão real', observedAt: 1_799_100_000_000, sessionId: 'ses_mirror', userMessageId: 'msg_user_new', assistantMessageId: 'msg_assistant_new',
  },
};

const baseProps = {
  memory,
  currentPortraitDataUrl: portraitUrl,
  loading: false,
  loadError: null,
  automationNotice: null,
  canCancel: false,
  canAnalyzeImage: true,
  imageGenerators: [{ providerId: 'nvidia', modelId: 'qwen/qwen-image-edit', providerName: 'NVIDIA', modelName: 'Qwen Image Edit' }] satisfies MirrorImageGenerator[],
  onReflect: vi.fn().mockResolvedValue(undefined),
  onSetAutonomy: vi.fn().mockResolvedValue(undefined),
  onPreviewPortrait: vi.fn().mockResolvedValue({ filename: 'novo.png', mime: 'image/png', size: 10, dataUrl: portraitUrl }),
  onSavePortrait: vi.fn().mockResolvedValue(undefined),
  onLoadPortraitVersion: vi.fn().mockResolvedValue({ filename: 'antigo.png', mime: 'image/png', dataUrl: portraitUrl }),
  onCancel: vi.fn().mockResolvedValue(undefined),
  onRestorePortrait: vi.fn().mockResolvedValue(undefined),
  onRetry: vi.fn(),
  onClose: vi.fn(),
};

describe('Espelho da Normandy', () => {
  beforeEach(() => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.open = true; } });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.open = false; } });
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

  it('mostra a última descrição e só solicita a análise após ação explícita', async () => {
    const onReflect = vi.fn().mockResolvedValue(undefined);
    render(<MirrorDialog {...baseProps} onReflect={onReflect} />);
    expect(screen.getByAltText('Reflexo horizontal do retrato atual da Normandy')).toBeTruthy();
    expect(screen.getByText('Cabelo castanho')).toBeTruthy();
    expect(onReflect).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Olhar no espelho/ }));
    await waitFor(() => expect(onReflect).toHaveBeenCalledWith(portraitUrl, 'portrait-current'));
  });

  it('exibe o histórico real e compara com o snapshot anterior', async () => {
    render(<MirrorDialog {...baseProps} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ver reflexões' }));
    expect(screen.getByText('Reflexão antiga real')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Comparar visuais' }));
    await waitFor(() => expect(baseProps.onLoadPortraitVersion).toHaveBeenCalledWith('official-normandy-avatar-v1'));
    expect(screen.getByAltText('Retrato atual espelhado')).toBeTruthy();
    expect(screen.getByAltText('Retrato anterior espelhado')).toBeTruthy();
  });

  it('não inicia análise quando o modelo não confirma entrada de imagem', () => {
    render(<MirrorDialog {...baseProps} canAnalyzeImage={false} />);
    expect((screen.getByRole('button', { name: /Olhar no espelho/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/nenhuma análise será simulada/)).toBeTruthy();
  });

  it('pré-visualiza um retrato escolhido e só o persiste após confirmação explícita', async () => {
    dialogOpen.mockResolvedValue('C:\\Fotos\\novo-retrato.jpg');
    const onSavePortrait = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 24, height: 30, close: vi.fn() }));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      translate: vi.fn(), scale: vi.fn(), drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,bWlycm9yZWQ=');
    render(<MirrorDialog {...baseProps} onSavePortrait={onSavePortrait} onPreviewPortrait={vi.fn().mockResolvedValue({
      filename: 'novo-retrato.jpg', mime: 'image/jpeg', size: 12, dataUrl: portraitUrl,
    })} />);
    fireEvent.click(screen.getByRole('button', { name: /Alterar retrato/ }));
    await waitFor(() => expect(screen.getByText('Prévia: novo-retrato.jpg')).toBeTruthy());
    expect(onSavePortrait).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar retrato' }));
    await waitFor(() => expect(onSavePortrait).toHaveBeenCalledWith({
      filename: 'novo-retrato.jpg', mime: 'image/png', dataUrl: 'data:image/png;base64,bWlycm9yZWQ=', size: 8,
    }));
  });

  it('requires explicit zero-cost authorization before enabling persistent autonomy', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const onSetAutonomy = vi.fn().mockResolvedValue(undefined);
    render(<MirrorDialog {...baseProps} onSetAutonomy={onSetAutonomy} />);
    fireEvent.change(screen.getByLabelText('Gerador permitido'), { target: { value: 'nvidia/qwen/qwen-image-edit' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Autonomia estética' }));
    await waitFor(() => expect(onSetAutonomy).toHaveBeenCalledWith(true, baseProps.imageGenerators[0]));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('O catálogo OpenCode reporta custo zero'));
  });

  it('uses the catalog zero-cost warning and exposes old portrait restoration', async () => {
    const onRestorePortrait = vi.fn().mockResolvedValue(undefined);
    render(<MirrorDialog {...baseProps} onRestorePortrait={onRestorePortrait} />);
    expect(screen.getByText(/custo reportado não verifica termos ou cobranças externas/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Versões' }));
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar versão' }));
    await waitFor(() => expect(onRestorePortrait).toHaveBeenCalledWith('official-normandy-avatar-v1'));
  });

  it('disables autonomy when no catalog-confirmed image generator is available', () => {
    render(<MirrorDialog {...baseProps} imageGenerators={[]} />);
    expect((screen.getByRole('checkbox', { name: 'Autonomia estética' }) as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText(/Sem gerador NVIDIA autenticado/)).toBeTruthy();
  });
});
