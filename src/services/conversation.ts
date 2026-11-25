import type { ChatMessage, OpenCodeRuntimeEvent } from '../types';
import { restoreHistoricalAttachments } from './attachments';

export function createSingleFlightGate(): { acquire: () => (() => void) | null } {
  let locked = false;
  return {
    acquire: () => {
      if (locked) return null;
      locked = true;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        locked = false;
      };
    },
  };
}

export function chatMessagesFromHistory(history: readonly unknown[], sessionId: string, assumeAssistantCompleted = false): ChatMessage[] {
  return history.flatMap((entry, index): ChatMessage[] => {
    if (!entry || typeof entry !== 'object') return [];
    const message = entry as { info?: { id?: string; parentID?: string; role?: string; time?: { created?: number; completed?: number } }; parts?: Array<{ type?: string; text?: string }>; attachments?: unknown[] };
    const role = message.info?.role;
    const text = message.parts?.filter((part) => part.type === 'text').map((part) => part.text ?? '').join('\n') ?? '';
    if (!text.trim() || (role !== 'user' && role !== 'assistant')) return [];
    const timestamp = typeof message.info?.time?.created === 'number' ? message.info.time.created : undefined;
    const completed = role === 'assistant' && (assumeAssistantCompleted || typeof message.info?.time?.completed === 'number');
    return [{
      id: message.info?.id ?? `${sessionId}-${index}`,
      sessionId,
      role,
      text,
      ...(role === 'user' && message.info?.id ? { requestId: message.info.id } : message.info?.parentID ? { requestId: message.info.parentID } : {}),
      ...(timestamp !== undefined ? { timestamp } : {}),
      attachments: restoreHistoricalAttachments(message.attachments),
      time: timestamp ? new Date(timestamp).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '',
      ...(role === 'assistant' && !completed ? { streaming: true } : {}),
      final: completed || role === 'user',
    }];
  });
}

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
    updated[index] = {
      ...previous,
      sessionId: event.sessionId,
      text: previous.text + event.textDelta,
      time,
      ...(event.eventTimestamp !== undefined ? { timestamp: event.eventTimestamp } : {}),
      ...(event.requestId ?? previous.requestId ? { requestId: event.requestId ?? previous.requestId } : {}),
      streaming: true,
      final: false,
    };
    return updated;
  }
  return [...messages, {
    id: event.assistantMessageId,
    sessionId: event.sessionId,
    role: 'assistant',
    text: event.textDelta,
    time,
    ...(event.eventTimestamp !== undefined ? { timestamp: event.eventTimestamp } : {}),
    ...(event.requestId ? { requestId: event.requestId } : {}),
    streaming: true,
  }];
}

export function associateLatestUserMessageWithRequest(messages: ChatMessage[], requestId: string, timestamp?: number): ChatMessage[] {
  let index = -1;
  for (let candidate = messages.length - 1; candidate >= 0; candidate -= 1) {
    if (messages[candidate]?.role === 'user' && messages[candidate]?.requestId === undefined
      && messages[candidate]?.id !== requestId) {
      index = candidate;
      break;
    }
  }
  if (index < 0) return messages;
  const updated = [...messages];
  const userMessage = updated[index]!;
  const acceptedMessage: ChatMessage = {
    ...userMessage,
    id: requestId,
    requestId,
    ...(timestamp !== undefined ? { timestamp } : {}),
  };
  const existingIndex = updated.findIndex((message, candidate) => candidate !== index
    && message.role === 'user' && (message.id === requestId || message.requestId === requestId));
  if (existingIndex >= 0) {
    const officialMessage = updated[existingIndex]!;
    const mergedMessage: ChatMessage = {
      ...officialMessage,
      ...acceptedMessage,
      attachments: acceptedMessage.attachments?.length ? acceptedMessage.attachments : officialMessage.attachments,
    };
    const insertionIndex = Math.min(index, existingIndex);
    const withoutDuplicates = updated.filter((_, candidate) => candidate !== index && candidate !== existingIndex);
    withoutDuplicates.splice(insertionIndex, 0, mergedMessage);
    return dedupeChatMessages(withoutDuplicates);
  }
  updated[index] = acceptedMessage;
  return updated;
}

export function dedupeChatMessages(messages: readonly ChatMessage[]): ChatMessage[] {
  const indices = new Map<string, number>();
  const result: ChatMessage[] = [];
  for (const message of messages) {
    const existingIndex = indices.get(message.id);
    if (existingIndex === undefined) {
      indices.set(message.id, result.length);
      result.push(message);
      continue;
    }
    const previous = result[existingIndex]!;
    result[existingIndex] = {
      ...previous,
      ...message,
      attachments: message.attachments?.length ? message.attachments : previous.attachments,
    };
  }
  return result;
}

export function reconcileConversationHistory(current: ChatMessage[], recovered: ChatMessage[]): ChatMessage[] {
  const uniqueCurrent = dedupeChatMessages(current);
  const uniqueRecovered = dedupeChatMessages(recovered);
  const currentById = new Map(uniqueCurrent.map((message) => [message.id, message]));
  const recoveredIds = new Set(uniqueRecovered.map((message) => message.id));
  const merged = uniqueRecovered.map((message) => {
    const previous = currentById.get(message.id);
    if (!previous) return message;
    if (previous.role === 'assistant' && previous.text.length > message.text.length && previous.text.startsWith(message.text)) {
      return {
        ...previous,
        ...message,
        text: previous.text,
        ...(message.final ? { streaming: false, final: true } : { streaming: previous.streaming, final: previous.final }),
      };
    }
    if (previous.role === 'assistant' && previous.streaming && message.text.startsWith(previous.text)) {
      return { ...previous, ...message, streaming: !message.final, final: message.final };
    }
    if (previous.role === 'user' && message.role === 'user') {
      return {
        ...message,
        ...previous,
        requestId: message.requestId ?? previous.requestId,
        attachments: previous.attachments?.length ? previous.attachments : message.attachments,
      };
    }
    return { ...previous, ...message, attachments: message.attachments?.length ? message.attachments : previous.attachments };
  });
  const pendingLocalMessages = uniqueCurrent.filter((message) => !recoveredIds.has(message.id)
    && (message.role === 'user' || message.streaming));
  return dedupeChatMessages([...merged, ...pendingLocalMessages])
    .sort((left, right) => (left.timestamp ?? 0) - (right.timestamp ?? 0));
}

export function finalizeAssistantMessage(
  messages: ChatMessage[],
  assistantMessageId: string | undefined,
  finalText: string,
  time: string,
  requestId?: string,
  timestamp?: number,
  sessionId?: string,
): ChatMessage[] {
  if (!finalText.trim()) return messages;
  const index = assistantMessageId
    ? messages.findIndex((message) => message.id === assistantMessageId)
    : -1;
  const targetIndex = index >= 0 ? index : messages.findIndex((message) => message.role === 'assistant' && message.streaming);
  const existing = targetIndex >= 0 ? messages[targetIndex] : undefined;
  const finalMessage: ChatMessage = {
    id: assistantMessageId ?? existing?.id ?? crypto.randomUUID(),
    ...(sessionId ?? existing?.sessionId ? { sessionId: sessionId ?? existing?.sessionId } : {}),
    role: 'assistant',
    text: finalText,
    time,
    ...(timestamp ?? existing?.timestamp ? { timestamp: timestamp ?? existing?.timestamp } : {}),
    ...(requestId ?? existing?.requestId ? { requestId: requestId ?? existing?.requestId } : {}),
    final: true,
  };
  if (targetIndex < 0) return [...messages, finalMessage];
  const updated = [...messages];
  updated[targetIndex] = finalMessage;
  return updated;
}

export function preservePartialAssistantMessages(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((message) => message.streaming
    ? { ...message, streaming: false, final: false }
    : message);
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
