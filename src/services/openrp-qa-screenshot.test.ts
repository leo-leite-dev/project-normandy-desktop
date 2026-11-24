import { describe, expect, it, vi } from 'vitest';
import { OPENRP_QA_SCREENSHOT_PROMPT, requireOpenRpScreenshotResponse, sendCapturedOpenRpScreenshot } from './openrp-qa-screenshot';

function pngFixture(): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  bytes.set([73, 72, 68, 82], 12);
  return bytes;
}

describe('sendCapturedOpenRpScreenshot', () => {
  it('encaminha os bytes PNG capturados como anexo e só resolve após resposta confirmada', async () => {
    let finishSend: (() => void) | undefined;
    const send = vi.fn((_prompt: string, _attachment: unknown) => new Promise<void>((resolve) => {
      finishSend = resolve;
    }));
    let settled = false;
    const pending = sendCapturedOpenRpScreenshot(pngFixture(), send).then(() => { settled = true; });

    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(finishSend).toBeTypeOf('function');
    expect(send).toHaveBeenCalledWith(OPENRP_QA_SCREENSHOT_PROMPT, expect.objectContaining({
      filename: expect.stringMatching(/^openrp-gameplay-\d+\.png$/),
      mime: 'image/png',
      role: 'reference',
      usage: 'visual_reference',
      dataUrl: expect.stringMatching(/^data:image\/png;base64,/),
    }));
    expect(settled).toBe(false);

    finishSend?.();
    await pending;
    expect(settled).toBe(true);
  });

  it('preserva a causa específica reportada pelo fluxo OpenCode', async () => {
    await expect(sendCapturedOpenRpScreenshot(pngFixture(), vi.fn().mockRejectedValue(new Error('O modelo selecionado não confirma suporte à entrada image.'))))
      .rejects.toThrow('O modelo selecionado não confirma suporte à entrada image.');
  });

  it('rejeita bytes que não sejam PNG antes de encaminhar ao modelo', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    await expect(sendCapturedOpenRpScreenshot(new Uint8Array(24), send)).rejects.toThrow('não contém um PNG válido');
    expect(send).not.toHaveBeenCalled();
  });

  it('preserva a falha concreta e diferencia aceitação de resposta final', () => {
    expect(() => requireOpenRpScreenshotResponse('ses_expected', false, 'O modelo selecionado não confirma suporte à entrada image.', null))
      .toThrow('O modelo selecionado não confirma suporte à entrada image.');
    expect(() => requireOpenRpScreenshotResponse('ses_expected', true, null, null))
      .toThrow('aceitou a solicitação, mas não retornou uma resposta final');
    expect(() => requireOpenRpScreenshotResponse('ses_expected', true, null, { sessionId: 'ses_other', text: 'Resposta.' }))
      .toThrow('em outra sessão');
    expect(() => requireOpenRpScreenshotResponse('ses_expected', true, null, { sessionId: 'ses_expected', text: '  ' }))
      .toThrow('sem texto de análise');
    expect(() => requireOpenRpScreenshotResponse('ses_expected', true, null, { sessionId: 'ses_expected', text: 'Resposta.' }))
      .not.toThrow();
  });
});
