import { describe, expect, it } from 'vitest';
import { appendAssistantDelta, dedupeRuntimeEvents, finalizeAssistantMessage } from './conversation';
import type { ChatMessage, OpenCodeRuntimeEvent } from '../types';

const delta = (eventId: string, textDelta: string): OpenCodeRuntimeEvent => ({
  sessionId: 'ses_fixture', eventId, eventType: 'session.next.text.delta',
  assistantMessageId: 'msg_fixture', textPartId: 'prt_fixture', textDelta,
});

describe('transcrição progressiva de conversa', () => {
  it('acumula deltas na mensagem certa e reconcilia o resultado final sem duplicar', () => {
    const first = appendAssistantDelta([], delta('evt_1', 'Resposta '), '12:00');
    const partial = appendAssistantDelta(first, delta('evt_2', 'parcial'), '12:00');
    expect(partial).toHaveLength(1);
    expect(partial[0]?.text).toBe('Resposta parcial');
    expect(partial[0]?.streaming).toBe(true);

    const final = finalizeAssistantMessage(partial, 'msg_fixture', 'Resposta final integral.', '12:01');
    expect(final).toHaveLength(1);
    expect(final[0]?.text).toBe('Resposta final integral.');
    expect(final[0]?.streaming).toBeUndefined();
    expect(final[0]?.final).toBe(true);
  });

  it('deduplica eventos repetidos após reconexão SSE', () => {
    const remember = dedupeRuntimeEvents(8);
    expect(remember('evt_repeat')).toBe(true);
    // Reconexão e replay do mesmo evento.
    expect(remember('evt_repeat')).toBe(false);
    expect(remember('evt_next')).toBe(true);
  });

  it('não finaliza uma resposta vazia nem mistura mensagem de outra sessão', () => {
    const conversation: ChatMessage[] = [{ id: 'msg_user', role: 'user', text: 'Pergunta', time: '12:00' }];
    expect(finalizeAssistantMessage(conversation, undefined, '  ', '12:00')).toBe(conversation);
    expect(appendAssistantDelta(conversation, { ...delta('evt_other', 'não misturar'), sessionId: 'ses_other' }, '12:00', 'ses_fixture')).toBe(conversation);
  });
});
