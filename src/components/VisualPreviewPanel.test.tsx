// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VisualPreviewRecord } from '../types';
import { VisualPreviewPanel } from './VisualPreviewPanel';
import { VISUAL_PREVIEW_ANALYSIS_EVENT, type VisualPreviewAnalysisRequest } from '../services/project-visual-analysis';
import { VISUAL_PREVIEW_SCREENSHOT_RETRY_EVENT, type VisualPreviewScreenshotRetryRequest } from '../services/visual-preview';

const preview: VisualPreviewRecord = {
  previewId: 'vp-test-preview',
  projectId: 'project',
  directory: 'C:/project',
  sessionId: 'session',
  contextSessionId: 'visual-task-test',
  responseText: 'A prévia foi preparada sem tocar no projeto aberto.',
  changes: [{ path: 'src/App.tsx', kind: 'modified', before: 'antes', after: 'depois' }],
  changesError: null,
  generatedAt: 1_735_000_000_000,
  screenshotDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
  screenshotKind: 'real',
  applied: false,
};

describe('painel de prévia visual', () => {
  afterEach(() => cleanup());

  it('exibe comparação, abre tela cheia, permite ajustes e aplicação', () => {
    const onApply = vi.fn().mockResolvedValue(undefined);
    const onAdjust = vi.fn();
    const onClose = vi.fn();
    render(<VisualPreviewPanel preview={preview} history={[preview]} busy={false} canApply onApply={onApply} onAdjust={onAdjust} onClose={onClose} />);

    expect(screen.getByRole('heading', { name: /Prévia visual/ })).toBeTruthy();
    expect(screen.getByText('src/App.tsx')).toBeTruthy();
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Ampliar screenshot real' }));
    expect(screen.getByRole('button', { name: 'Fechar tela cheia' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Pedir ajustes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar mudanças' }));
    fireEvent.click(screen.getByRole('button', { name: 'Fechar prévia visual' }));

    expect(onAdjust).toHaveBeenCalledOnce();
    expect(onApply).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('explica quando a aplicação de uma imagem selecionada não foi comprovada e bloqueia aplicar', () => {
    const partial = { ...preview, changesError: 'A imagem player.png não aparece nos arquivos de código alterados.' };
    render(<VisualPreviewPanel preview={partial} history={[partial]} busy={false} canApply={false} onApply={vi.fn()} onAdjust={vi.fn()} onClose={vi.fn()} />);

    expect(screen.getByRole('alert').textContent).toContain('Aplicação das imagens não comprovada');
    expect(screen.getByText(/player\.png não aparece/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Aplicar mudanças' })).toHaveProperty('disabled', true);
  });

  it('não exibe fallback e informa falha de renderização com diagnóstico sem habilitar aprovação', () => {
    const failedPreview = { ...preview, screenshotDataUrl: '', screenshotKind: 'unavailable' as const, screenshotError: 'Overlay de erro vite-error-overlay presente na página. import missing component.' };
    render(<VisualPreviewPanel preview={failedPreview} history={[failedPreview]} busy={false} canApply={false} onApply={vi.fn()} onAdjust={vi.fn()} onClose={vi.fn()} />);

    expect(screen.getByText('Falha ao renderizar prévia')).toBeTruthy();
    expect(screen.getByText(/vite-error-overlay presente/)).toBeTruthy();
    expect(screen.queryByRole('img', { name: /Screenshot real/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Aplicar mudanças' })).toHaveProperty('disabled', true);
  });

  it('reexecuta apenas a captura usando a rota digitada e mantém controles de tarefa independentes', async () => {
    const retryable: VisualPreviewRecord = {
      ...preview, screenshotDataUrl: '', screenshotKind: 'unavailable', screenshotError: 'Falha ao iniciar o servidor de prévia.',
      screenshotRoute: null, screenshotRetryAvailable: true,
    };
    let retryRequest: VisualPreviewScreenshotRetryRequest | null = null;
    const listener = (event: Event) => {
      event.preventDefault();
      retryRequest = (event as CustomEvent<VisualPreviewScreenshotRetryRequest>).detail;
      retryRequest.resolve({ ...retryable, screenshotDataUrl: 'data:image/png;base64,iVBORw0KGgo=', screenshotKind: 'real', screenshotError: null });
    };
    const onAdjust = vi.fn();
    const onApply = vi.fn();
    const onClose = vi.fn();
    window.addEventListener(VISUAL_PREVIEW_SCREENSHOT_RETRY_EVENT, listener);
    render(<VisualPreviewPanel preview={retryable} history={[retryable]} busy={false} canApply={false} onApply={onApply} onAdjust={onAdjust} onClose={onClose} />);

    const route = screen.getByRole('textbox', { name: 'Rota da screenshot' });
    fireEvent.change(route, { target: { value: '/conta/painel' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tentar screenshot novamente' }));
    await waitFor(() => expect(retryRequest).not.toBeNull());
    expect(retryRequest).toMatchObject({ previewId: retryable.previewId, route: '/conta/painel', interactiveAuth: false });
    fireEvent.click(screen.getByRole('button', { name: 'Pedir ajustes' }));
    expect(onAdjust).toHaveBeenCalledOnce();
    expect(onApply).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    window.removeEventListener(VISUAL_PREVIEW_SCREENSHOT_RETRY_EVENT, listener);
  });

  it('explica o estado ocupado, revalida retry e mantém ajustes acessíveis sem liberar aprovação', async () => {
    const retryable = { ...preview, screenshotDataUrl: '', screenshotKind: 'unavailable' as const, screenshotRoute: '/conta', screenshotRetryAvailable: true };
    const onAdjust = vi.fn();
    const onClose = vi.fn();
    let request: VisualPreviewScreenshotRetryRequest | null = null;
    const listener = (event: Event) => {
      event.preventDefault();
      request = (event as CustomEvent<VisualPreviewScreenshotRetryRequest>).detail;
      request.reject(new Error('O agente ainda está ativo.'));
    };
    window.addEventListener(VISUAL_PREVIEW_SCREENSHOT_RETRY_EVENT, listener);
    render(<VisualPreviewPanel preview={retryable} history={[retryable]} busy canApply={false} onApply={vi.fn()} onAdjust={onAdjust} onClose={onClose} />);

    const reason = screen.getByRole('status');
    expect(reason.textContent).toContain('Há uma operação ativa');
    expect(screen.getByRole('button', { name: 'Tentar screenshot novamente' })).toHaveProperty('disabled', false);
    expect(screen.getByRole('button', { name: 'Pedir ajustes' })).toHaveProperty('disabled', false);
    expect(screen.getByRole('button', { name: 'Aplicar mudanças' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Fechar prévia visual' })).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('button', { name: 'Pedir ajustes' }));
    expect(onAdjust).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Tentar screenshot novamente' }));
    expect(await screen.findByText('O agente ainda está ativo.')).toBeTruthy();
    expect(request).toMatchObject({ previewId: retryable.previewId, route: '/conta', interactiveAuth: false });
    expect(onClose).not.toHaveBeenCalled();
    window.removeEventListener(VISUAL_PREVIEW_SCREENSHOT_RETRY_EVENT, listener);
  });

  it('exibe contagem indisponível em vez de reportar zero quando o snapshot falhou', () => {
    const snapshotUnavailable: VisualPreviewRecord = {
      ...preview, changes: [], changesStatus: 'unavailable', changesError: 'Snapshot final não pôde ser lido.',
    };
    render(<VisualPreviewPanel preview={snapshotUnavailable} history={[snapshotUnavailable]} busy={false} canApply={false} onApply={vi.fn()} onAdjust={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText('Contagem indisponível')).toBeTruthy();
    expect(screen.getByText('Snapshot final não pôde ser lido.')).toBeTruthy();
  });

  it('compara lado a lado referências originais múltiplas e a screenshot real do localhost', () => {
    const withReference: VisualPreviewRecord = {
      ...preview,
      referenceAttachments: [
        { id: 'reference-1', filename: 'objetivo.png', mime: 'image/png', size: 4, dataUrl: 'data:image/png;base64,AAAA', role: 'reference', usage: 'visual_reference', referenceLabel: 'Layout geral' },
        { id: 'reference-2', filename: 'menu.png', mime: 'image/png', size: 4, dataUrl: 'data:image/png;base64,BBBB', role: 'reference', usage: 'visual_reference', referenceLabel: 'Menu' },
      ],
    };
    render(<VisualPreviewPanel preview={withReference} history={[withReference]} busy={false} canApply onApply={vi.fn()} onAdjust={vi.fn()} onClose={vi.fn()} />);

    expect(screen.getByRole('img', { name: 'Referência original · Layout geral: objetivo.png' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Referência original · Menu: menu.png' })).toBeTruthy();
    expect(screen.getByText('Referência original · Layout geral · objetivo.png')).toBeTruthy();
    expect(screen.getByText('Referência original · Menu · menu.png')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Screenshot real da página modificada no staging' })).toBeTruthy();
    expect(screen.getByText(/Resultado real no localhost/)).toBeTruthy();
  });

  it('encaminha apenas a screenshot real para o analisador do contexto de projeto', async () => {
    const analysis = {
      schemaVersion: 1, analysisId: 'visual-screenshot-test', projectId: 'a'.repeat(64), sessionId: 'ses_fixture', requestId: 'visual-screenshot-test', sourceKind: 'screenshot' as const,
      sources: [{ filename: 'screenshot.png', mime: 'image/png', size: 10, sha256: 'b'.repeat(64), role: null }], response: 'Observações comprováveis: tela de acesso.', modelId: 'Qwen3-VL-2B-Instruct-Q4_K_M', elapsedMs: 12, vulkanDevice: 'Vulkan0', gpuLayers: '29/29', modelMemory: null, warnings: [], visionEvidence: 'mtmd batch encoding done in 42 ms', createdAt: 1, promptSha256: 'c'.repeat(64), deliveryMessageIds: [], deliveryEvidence: [],
    };
    const listener = (event: Event) => {
      event.preventDefault();
      (event as CustomEvent<VisualPreviewAnalysisRequest>).detail.resolve(analysis);
    };
    window.addEventListener(VISUAL_PREVIEW_ANALYSIS_EVENT, listener);
    render(<VisualPreviewPanel preview={preview} history={[preview]} busy={false} canApply={false} onApply={vi.fn()} onAdjust={vi.fn()} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Analisar screenshot local' }));
    expect(await screen.findByText(analysis.response)).toBeTruthy();
    window.removeEventListener(VISUAL_PREVIEW_ANALYSIS_EVENT, listener);
  });

  it('repete somente a screenshot na rota escolhida e oferece autenticação interativa legítima', async () => {
    const retryable: VisualPreviewRecord = {
      ...preview, screenshotDataUrl: '', screenshotKind: 'unavailable', screenshotError: 'AUTH_REQUIRED: login necessário',
      screenshotRoute: '/conta', screenshotRetryAvailable: true, screenshotAuthRequired: true,
    };
    let retryRequest: VisualPreviewScreenshotRetryRequest | null = null;
    const listener = (event: Event) => {
      event.preventDefault();
      retryRequest = (event as CustomEvent<VisualPreviewScreenshotRetryRequest>).detail;
      retryRequest.resolve({ ...retryable, screenshotDataUrl: 'data:image/png;base64,iVBORw0KGgo=', screenshotKind: 'real', screenshotError: null, screenshotRetryAvailable: false, screenshotAuthRequired: false });
    };
    window.addEventListener(VISUAL_PREVIEW_SCREENSHOT_RETRY_EVENT, listener);
    render(<VisualPreviewPanel preview={retryable} history={[retryable]} busy={false} canApply={false} onApply={vi.fn()} onAdjust={vi.fn()} onClose={vi.fn()} />);

    expect((screen.getByLabelText('Rota da screenshot') as HTMLInputElement).value).toBe('/conta');
    fireEvent.click(screen.getByRole('button', { name: 'Autenticar e capturar' }));
    await waitFor(() => expect(retryRequest).not.toBeNull());
    expect(retryRequest).toMatchObject({ previewId: retryable.previewId, route: '/conta', interactiveAuth: true });
    expect(screen.queryByRole('button', { name: 'Enviar mensagem' })).toBeNull();
    window.removeEventListener(VISUAL_PREVIEW_SCREENSHOT_RETRY_EVENT, listener);
  });

  it('reenvia somente a captura pela rota digitada e mantém a ação de ajustes funcional', async () => {
    const failed = { ...preview, screenshotDataUrl: '', screenshotKind: 'unavailable' as const, screenshotError: 'Falha no servidor de prévia.', screenshotRetryAvailable: true };
    let request: VisualPreviewScreenshotRetryRequest | null = null;
    let updated: VisualPreviewRecord | null = null;
    const listener = (event: Event) => {
      event.preventDefault();
      request = (event as CustomEvent<VisualPreviewScreenshotRetryRequest>).detail;
      const result: VisualPreviewRecord = { ...failed, screenshotDataUrl: 'data:image/png;base64,iVBORw0KGgo=', screenshotKind: 'real', screenshotError: null, screenshotRetryAvailable: false };
      updated = result;
      request.resolve(result);
    };
    const onAdjust = vi.fn();
    window.addEventListener(VISUAL_PREVIEW_SCREENSHOT_RETRY_EVENT, listener);
    const view = render(<VisualPreviewPanel preview={failed} history={[failed]} busy={false} canApply={false} onApply={vi.fn()} onAdjust={onAdjust} onClose={vi.fn()} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Rota da screenshot' }), { target: { value: '/conta/objetivo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tentar screenshot novamente' }));
    await waitFor(() => expect(request).not.toBeNull());
    expect(request).toMatchObject({ previewId: failed.previewId, route: '/conta/objetivo', interactiveAuth: false });
    view.rerender(<VisualPreviewPanel preview={updated!} history={[updated!]} busy={false} canApply onApply={vi.fn()} onAdjust={onAdjust} onClose={vi.fn()} />);
    expect(screen.getByRole('img', { name: 'Screenshot real da página modificada no staging' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Pedir ajustes' }));
    expect(onAdjust).toHaveBeenCalledOnce();
    window.removeEventListener(VISUAL_PREVIEW_SCREENSHOT_RETRY_EVENT, listener);
  });

  it('mostra falha acessível se o pedido de retry não encontra o listener Tauri', async () => {
    const failed = { ...preview, screenshotDataUrl: '', screenshotKind: 'unavailable' as const, screenshotRetryAvailable: true, screenshotRoute: '/dashboard' };
    render(<VisualPreviewPanel preview={failed} history={[failed]} busy={false} canApply={false} onApply={vi.fn()} onAdjust={vi.fn()} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Tentar screenshot novamente' }));
    expect(await screen.findByText('A captura novamente requer a prévia do projeto aberta.')).toBeTruthy();
    expect((screen.getByRole('textbox', { name: 'Rota da screenshot' }) as HTMLInputElement).value).toBe('/dashboard');
  });

});
