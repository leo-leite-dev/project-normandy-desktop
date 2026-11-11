import { describe, expect, it, vi } from 'vitest';
import type { ChatAttachment, VisualPreviewConversation } from '../types';
import { visualPreviewMessagesFromHistory } from './visual-preview-conversation';

const conversation = (overrides: Partial<VisualPreviewConversation> = {}): VisualPreviewConversation => ({
  previewId: 'vp-accepted',
  submissionId: 'visual-submit-accepted',
  projectId: 'project-id',
  sourceSessionId: 'ses-chat',
  conversationSessionId: 'ses-chat',
  executionSessionId: 'ses-staging',
  executionDirectory: 'C:/local/visual-previews/.vp-accepted-staging',
  assetDirectory: 'C:/project',
  assetProjectId: 'project-assets-id',
  requestId: 'msg-user-accepted',
  assistantMessageId: 'msg-assistant-accepted',
  contextSessionId: 'visual-task-context',
  requestText: 'Ajuste a tela ao OBJETIVO.',
  attachments: [{
    id: 'asset-objective', filename: 'objetivo.png', mime: 'image/png', size: 4,
    role: 'reference', assetId: 'a'.repeat(64), usage: 'visual_reference', referenceLabel: 'OBJETIVO', dataUrl: null,
  }],
  acceptedAt: 1_700_000_000_000,
  completedAt: null,
  state: 'accepted',
  active: true,
  previewReady: false,
  responseText: null,
  messages: [
    { info: { id: 'msg-user-accepted', role: 'user', sessionID: 'ses-staging', time: { created: 1_700_000_000_000 } }, parts: [{ type: 'text', text: 'prompt processado no staging' }], attachments: [] },
    { info: { id: 'msg-assistant-accepted', role: 'assistant', parentID: 'msg-user-accepted', sessionID: 'ses-staging', time: { created: 1_700_000_000_100 } }, parts: [{ type: 'text', text: 'Estou ajustando o layout' }] },
  ],
  activities: [],
  error: null,
  assetLinkError: null,
  ...overrides,
});

describe('histórico de conversas Mudar visual', () => {
  it('recupera prompt aceito, imagem OBJETIVO e resposta parcial sem duplicar a tarefa', async () => {
    const resolveAssets = vi.fn(async (_directory: string, attachments: ChatAttachment[]) => attachments.map((attachment) => ({
      ...attachment,
      dataUrl: 'data:image/png;base64,AAAA',
      role: attachment.role,
      ...(attachment.usage ? { usage: attachment.usage } : {}),
      ...(attachment.assetId ? { assetId: attachment.assetId } : {}),
    })));

    const messages = await visualPreviewMessagesFromHistory([conversation()], resolveAssets);
    expect(resolveAssets).toHaveBeenCalledTimes(1);
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({
      id: 'msg-user-accepted', requestId: 'msg-user-accepted', sessionId: 'ses-chat',
      text: 'Ajuste a tela ao OBJETIVO.', deliveryState: 'accepted', workMode: 'visual',
      attachments: [{ assetId: 'a'.repeat(64), referenceLabel: 'OBJETIVO', dataUrl: 'data:image/png;base64,AAAA' }],
    });
    expect(messages[1]).toMatchObject({ id: 'msg-assistant-accepted', text: 'Estou ajustando o layout', streaming: true, final: false });
  });

  it('restaura a resposta pública terminal com o ID oficial do assistente', async () => {
    const messages = await visualPreviewMessagesFromHistory([conversation({
      state: 'completed', active: false, previewReady: true,
      responseText: 'A resposta concluída foi preservada.', completedAt: 1_700_000_001_000,
    })], async (_directory, attachments) => attachments.map((attachment) => ({ ...attachment, dataUrl: 'data:image/png;base64,AAAA' })));

    expect(messages).toHaveLength(2);
    expect(messages[1]).toMatchObject({
      id: 'msg-assistant-accepted', requestId: 'msg-user-accepted',
      text: 'A resposta concluída foi preservada.', final: true, streaming: false,
    });
  });

  it('reconstrói uma conversa Mudar visual iniciada sem sessão prévia pela sessão OpenCode criada no staging', async () => {
    const [user] = await visualPreviewMessagesFromHistory([conversation({
      sourceSessionId: null,
      conversationSessionId: 'ses-staging',
      state: 'accepted',
      active: true,
      messages: [],
    })], async (_directory, attachments) => attachments.map((attachment) => ({ ...attachment, dataUrl: 'data:image/png;base64,AAAA' })));

    expect(user).toMatchObject({
      id: 'msg-user-accepted', sessionId: 'ses-staging', requestId: 'msg-user-accepted',
      text: 'Ajuste a tela ao OBJETIVO.', deliveryState: 'accepted',
    });
  });
});
