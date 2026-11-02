import type { ChatMessage, OpenCodeRuntimeEvent } from '../types';

export function appendAssistantDelta(
  messages: ChatMessage[],
  event: OpenCodeRuntimeEvent,
  time: string,
  expectedSessionId?: string,
): ChatMessage[] {
  if (!event.assistantMessageId || !event.textDelta || (expectedSessionId && event.sessionId !== expectedSessionId)) return messages;
  const index = messages.findIndex((message) => message.id === event.assistantMessageId);
  if (index >= 0) {
    const updated = [...messages];
    const previous = updated[index]!;
    updated[index] = { ...previous, text: previous.text + event.textDelta, time, streaming: true, final: false };
    return updated;
  }
  return [...messages, { id: event.assistantMessageId, role: 'assistant', text: event.textDelta, time, streaming: true }];
}

export function finalizeAssistantMessage(
  messages: ChatMessage[],
  assistantMessageId: string | undefined,
  finalText: string,
  time: string,
): ChatMessage[] {
  if (!finalText.trim()) return messages;
  const index = assistantMessageId
    ? messages.findIndex((message) => message.id === assistantMessageId)
    : -1;
  const targetIndex = index >= 0 ? index : messages.findIndex((message) => message.role === 'assistant' && message.streaming);
  const finalMessage: ChatMessage = {
    id: assistantMessageId ?? (targetIndex >= 0 ? messages[targetIndex]!.id : crypto.randomUUID()),
    role: 'assistant',
    text: finalText,
    time,
    final: true,
  };
  if (targetIndex < 0) return [...messages, finalMessage];
  const updated = [...messages];
  updated[targetIndex] = finalMessage;
  return updated;
}

export function dedupeRuntimeEvents(limit = 4_096): (eventId: string) => boolean {
  const seen = new Set<string>();
  const order: string[] = [];
  return (eventId) => {
    if (!eventId || seen.has(eventId)) return false;
    seen.add(eventId);
    order.push(eventId);
    if (order.length > limit) {
      const oldest = order.shift();
      if (oldest) seen.delete(oldest);
    }
    return true;
  };
}
