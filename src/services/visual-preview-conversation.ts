import type { ChatAttachment, ChatMessage, VisualPreviewConversation } from '../types';
import { chatMessagesFromHistory } from './conversation';
import { projectAssetScopeKey, resolveOutgoingAssets } from './project-assets';

export type VisualPreviewAttachmentResolver = (directory: string, attachments: ChatAttachment[]) => Promise<ChatAttachment[]>;

export async function visualPreviewMessagesFromHistory(
  conversations: readonly VisualPreviewConversation[],
  resolveAttachments: VisualPreviewAttachmentResolver = (directory, attachments) => resolveOutgoingAssets({ directory, personal: false }, attachments),
): Promise<ChatMessage[]> {
  const recovered: ChatMessage[] = [];
  for (const conversation of conversations) {
    const sessionId = conversation.conversationSessionId;
    const nativeMessages = chatMessagesFromHistory(conversation.messages, sessionId, conversation.active === false);
    const nativeUser = nativeMessages.find((message) => message.role === 'user' && message.id === conversation.requestId);
    const attachmentMetadata: ChatAttachment[] = conversation.attachments.map((attachment) => ({
      id: attachment.id,
      filename: attachment.filename,
      mime: attachment.mime,
      size: attachment.size,
      dataUrl: attachment.dataUrl ?? '',
      role: attachment.role,
      usage: attachment.usage ?? undefined,
      ...(attachment.referenceLabel ? { referenceLabel: attachment.referenceLabel } : {}),
      ...(attachment.assetId ? {
        assetId: attachment.assetId,
        assetProfileId: 'project' as const,
        ...(conversation.assetProjectId ? { assetProjectId: conversation.assetProjectId } : {}),
        assetScope: projectAssetScopeKey({ directory: conversation.assetDirectory, personal: false }),
      } : {}),
    }));
    let attachments = nativeUser?.attachments?.length ? nativeUser.attachments : attachmentMetadata;
    if (attachmentMetadata.some((attachment) => attachment.assetId && !attachment.dataUrl)) {
      try { attachments = await resolveAttachments(conversation.assetDirectory, attachmentMetadata); }
      catch { attachments = attachmentMetadata; }
    }
    const timestamp = conversation.acceptedAt;
    recovered.push({
      ...(nativeUser ?? {}),
      id: conversation.requestId,
      sessionId,
      requestId: conversation.requestId,
      role: 'user',
      text: conversation.requestText,
      attachments,
      workMode: 'visual',
      timestamp: nativeUser?.timestamp ?? timestamp,
      time: nativeUser?.time ?? new Date(timestamp).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
      final: true,
      streaming: false,
      deliveryState: conversation.state === 'failed' || conversation.state === 'interrupted'
        ? 'failed'
        : conversation.state === 'completed' || (conversation.active === false && Boolean(conversation.responseText))
          ? 'completed'
          : 'accepted',
    });

    const nativeAssistant = [...nativeMessages].reverse().find((message) => message.role === 'assistant' && message.requestId === conversation.requestId);
    if (conversation.active && nativeAssistant) {
      recovered.push({ ...nativeAssistant, sessionId, requestId: conversation.requestId, workMode: 'visual' });
    } else if (conversation.responseText?.trim()) {
      recovered.push({
        id: conversation.assistantMessageId ?? nativeAssistant?.id ?? `visual-preview-reply-${conversation.previewId}`,
        sessionId,
        requestId: conversation.requestId,
        role: 'assistant',
        text: conversation.responseText,
        time: nativeAssistant?.time ?? new Date(conversation.completedAt ?? timestamp).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
        timestamp: conversation.completedAt ?? nativeAssistant?.timestamp ?? timestamp,
        workMode: 'visual',
        final: true,
        streaming: false,
      });
    } else if (nativeAssistant) {
      recovered.push({ ...nativeAssistant, sessionId, requestId: conversation.requestId, workMode: 'visual' });
    }
  }
  return recovered.sort((left, right) => (left.timestamp ?? 0) - (right.timestamp ?? 0));
}
