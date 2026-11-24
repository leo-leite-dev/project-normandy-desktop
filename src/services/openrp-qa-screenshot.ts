import type { ChatAttachment } from '../types';
import { prepareAttachments } from './attachments';

export const OPENRP_QA_SCREENSHOT_PROMPT = [
  'Analise visualmente a screenshot real do OpenRP anexada e responda aqui no chat.',
  'Descreva somente o que pode ser observado na imagem e diferencie observações de hipóteses.',
  'Não execute ferramentas, não altere arquivos e não tente controlar o jogo; use apenas a imagem.',
].join('\n\n');

export function requireOpenRpScreenshotResponse(
  expectedSessionId: string,
  sent: boolean,
  failureMessage: string | null,
  response: { sessionId: string; text: string } | null,
): void {
  if (failureMessage) throw new Error(failureMessage);
  if (!sent) {
    throw new Error('O envio foi bloqueado antes de chegar ao OpenCode. Verifique o estado da sessão e as operações ativas antes de tentar novamente.');
  }
  if (!response) {
    throw new Error('O OpenCode aceitou a solicitação, mas não retornou uma resposta final para o chat. Verifique a atividade e o histórico da sessão; a imagem não será reenviada automaticamente.');
  }
  if (response.sessionId !== expectedSessionId) {
    throw new Error('O OpenCode retornou a resposta em outra sessão; ela não foi marcada como análise desta sessão.');
  }
  if (!response.text.trim()) {
    throw new Error('O OpenCode concluiu a solicitação sem texto de análise. Confira a resposta e o estado do provedor/modelo no histórico da sessão.');
  }
}

export async function sendCapturedOpenRpScreenshot(
  bytes: Uint8Array,
  send: (prompt: string, attachment: ChatAttachment) => Promise<void>,
): Promise<void> {
  if (bytes.length < 24 || bytes.length > 4_000_000) {
    throw new Error('O tamanho da screenshot capturada do OpenRP é inválido.');
  }
  const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (!pngSignature.every((byte, index) => bytes[index] === byte)
    || String.fromCharCode(...bytes.subarray(12, 16)) !== 'IHDR') {
    throw new Error('A captura do OpenRP não contém um PNG válido.');
  }

  const filename = `openrp-gameplay-${Date.now()}.png`;
  const [attachment] = await prepareAttachments([new File([bytes], filename, { type: 'image/png' })], 'reference');
  if (!attachment || attachment.mime !== 'image/png') {
    throw new Error('A screenshot do OpenRP não pôde ser preparada como anexo visual.');
  }
  await send(OPENRP_QA_SCREENSHOT_PROMPT, attachment);
}
