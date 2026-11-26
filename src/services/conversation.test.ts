import { describe, expect, it } from 'vitest';
import { appendAssistantDelta, associateLatestUserMessageWithRequest, assistantResponseFromHistory, createSingleFlightGate, dedupeChatMessages, dedupeRuntimeEvents, finalizeAssistantMessage, preservePartialAssistantMessages, reconcileConversationHistory } from './conversation';
import type { ChatMessage, OpenCodeRuntimeEvent } from '../types';

const delta = (eventId: string, textDelta: string): OpenCodeRuntimeEvent => ({
  sessionId: 'ses_fixture', eventId, eventType: 'session.next.text.delta',
  assistantMessageId: 'msg_fixture', textPartId: 'prt_fixture', textDelta,
});

describe('transcrição progressiva de conversa', () => {
  it('recupera somente resposta textual do turno concluído, sessão e RequestId correspondentes', () => {
    const history = [
      { info: { id: 'user_request', sessionID: 'ses_expected', role: 'user' }, parts: [] },
      { info: { id: 'assistant_match', sessionID: 'ses_expected', parentID: 'user_grouped', role: 'assistant', time: { created: 20 } }, parts: [{ type: 'text', text: 'Análise da captura.' }] },
      { info: { id: 'idle_match', sessionID: 'ses_expected', role: 'idle', outcome: 'succeeded', requestIDs: ['user_request', 'user_grouped'] }, parts: [] },
      { info: { id: 'user_later', sessionID: 'ses_expected', role: 'user' }, parts: [] },
      { info: { id: 'assistant_later', sessionID: 'ses_expected', parentID: 'user_later', role: 'assistant' }, parts: [{ type: 'text', text: 'Outra resposta.' }] },
      { info: { id: 'idle_later', sessionID: 'ses_expected', role: 'idle', outcome: 'succeeded', requestIDs: ['user_later'] }, parts: [] },
    ];

    expect(assistantResponseFromHistory(history, 'ses_expected', 'user_request')).toMatchObject({
      id: 'assistant_match', sessionId: 'ses_expected', requestId: 'user_request', text: 'Análise da captura.', final: true,
    });
    expect(assistantResponseFromHistory(history, 'ses_wrong', 'user_request')).toBeNull();
    expect(assistantResponseFromHistory(history, 'ses_expected', 'user_later')).toMatchObject({ id: 'assistant_later', text: 'Outra resposta.' });
    expect(assistantResponseFromHistory(history, 'ses_expected', 'missing_request')).toBeNull();
  });

  it('não recupera resposta sem terminal correspondente, sem texto ou de outra sessão', () => {
    const user = { info: { id: 'user_request', sessionID: 'ses_expected', role: 'user' }, parts: [] };
    const assistant = { info: { id: 'assistant_match', sessionID: 'ses_expected', parentID: 'user_request', role: 'assistant' }, parts: [{ type: 'text', text: 'Análise.' }] };
    expect(assistantResponseFromHistory([user, assistant], 'ses_expected', 'user_request')).toBeNull();
    expect(assistantResponseFromHistory([
      user,
      { ...assistant, parts: [{ type: 'text', text: '  ' }] },
      { info: { id: 'idle_match', sessionID: 'ses_expected', role: 'idle', outcome: 'succeeded', requestIDs: ['user_request'] }, parts: [] },
    ], 'ses_expected', 'user_request')).toBeNull();
    expect(assistantResponseFromHistory([
      user,
      { ...assistant, info: { ...assistant.info, sessionID: 'ses_wrong' } },
      { info: { id: 'idle_match', sessionID: 'ses_expected', role: 'idle', outcome: 'succeeded', requestIDs: ['user_request'] }, parts: [] },
    ], 'ses_expected', 'user_request')).toBeNull();
  });

  it('bloqueia dois envios simultâneos e libera o slot após a resposta do OpenCode', () => {
    const gate = createSingleFlightGate();
    const releaseFirst = gate.acquire();
    expect(releaseFirst).toBeTypeOf('function');
    expect(gate.acquire()).toBeNull();
    releaseFirst?.();
    const releaseFollowUp = gate.acquire();
    expect(releaseFollowUp).toBeTypeOf('function');
    releaseFollowUp?.();
  });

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

  it('deduplica apenas mensagens com o mesmo ID estável e conserva mensagens legítimas de texto igual', () => {
    const messages: ChatMessage[] = [
      { id: 'request-1', sessionId: 'ses_fixture', role: 'user', text: 'Repetir esta instrução', time: '12:00', timestamp: 1 },
      { id: 'request-1', sessionId: 'ses_fixture', role: 'user', text: 'Repetir esta instrução', time: '12:00', timestamp: 1, requestId: 'request-1' },
      { id: 'request-2', sessionId: 'ses_fixture', role: 'user', text: 'Repetir esta instrução', time: '12:01', timestamp: 2 },
    ];

    const deduplicated = dedupeChatMessages(messages);

    expect(deduplicated).toHaveLength(2);
    expect(deduplicated.map((message) => message.id)).toEqual(['request-1', 'request-2']);
    expect(deduplicated[0]).toMatchObject({ requestId: 'request-1', timestamp: 1 });
  });

  it('correlaciona a mensagem otimista ao ID aceito e não a duplica ao reconciliar o histórico', () => {
    const optimistic = [{ id: 'local-message', sessionId: 'ses_visual', role: 'user' as const, text: 'Ajuste o card', time: '10:00' }];
    const accepted = associateLatestUserMessageWithRequest(optimistic, 'msg_user_accepted', 1_735_000_000_000);
    const recovered = [{ id: 'msg_user_accepted', sessionId: 'ses_visual', role: 'user' as const, text: 'Ajuste o card\n[Normandy Desktop] contexto interno', time: '10:00', requestId: 'msg_user_accepted', timestamp: 1_735_000_000_000 }];

    expect(accepted).toHaveLength(1);
    expect(accepted[0]).toMatchObject({ id: 'msg_user_accepted', requestId: 'msg_user_accepted' });
    expect(reconcileConversationHistory(accepted, recovered)).toHaveLength(1);
    expect(reconcileConversationHistory(accepted, recovered)[0]?.text).toBe('Ajuste o card');
  });

  it('reconcilia a mensagem otimista já presente com a mensagem oficial que chegou primeiro', () => {
    const current: ChatMessage[] = [
      { id: 'local-message', sessionId: 'ses_fixture', role: 'user', text: 'Enviar uma vez', time: '12:00' },
      { id: 'msg_accepted', sessionId: 'ses_fixture', role: 'user', text: 'Enviar uma vez\n[Normandy Desktop] instrução interna', time: '12:00' },
    ];

    const accepted = associateLatestUserMessageWithRequest(current, 'msg_accepted', 1_735_000_000_000);

    expect(accepted).toHaveLength(1);
    expect(accepted[0]).toMatchObject({ id: 'msg_accepted', requestId: 'msg_accepted', text: 'Enviar uma vez' });
  });

  it('preserva uma mensagem aceita quando o histórico consultado ainda não a contém', () => {
    const accepted = associateLatestUserMessageWithRequest([{
      id: 'local-message', sessionId: 'ses_visual', role: 'user', text: 'Ajuste a tela', time: '10:00',
      attachments: [{ id: 'asset-target', filename: 'objetivo.png', mime: 'image/png', size: 4, dataUrl: 'data:image/png;base64,AAAA', role: 'reference', assetId: 'a'.repeat(64), usage: 'visual_reference' }],
    }], 'msg_user_accepted');

    const recovered = reconcileConversationHistory(accepted, []);
    expect(recovered).toHaveLength(1);
    expect(recovered[0]).toMatchObject({ id: 'msg_user_accepted', requestId: 'msg_user_accepted', text: 'Ajuste a tela' });
    expect(recovered[0]?.attachments?.[0]?.assetId).toBe('a'.repeat(64));
  });

  it('reconcilia o histórico oficial após reconexão sem duplicar e sem regredir delta mais recente', () => {
    const current: ChatMessage[] = [
      { id: 'user_1', sessionId: 'ses_fixture', requestId: 'user_1', role: 'user', text: 'Pergunta', time: '12:00', timestamp: 1 },
      { id: 'assistant_1', sessionId: 'ses_fixture', requestId: 'user_1', role: 'assistant', text: 'Resposta parcial mais nova', time: '12:01', streaming: true },
    ];
    const recovered: ChatMessage[] = [
      { id: 'user_1', sessionId: 'ses_fixture', requestId: 'user_1', role: 'user', text: 'Pergunta', time: '12:00', timestamp: 1, final: true },
      { id: 'assistant_1', sessionId: 'ses_fixture', requestId: 'user_1', role: 'assistant', text: 'Resposta parcial', time: '12:01', streaming: true },
    ];
    const reconciled = reconcileConversationHistory(current, recovered);
    expect(reconciled).toHaveLength(2);
    expect(reconciled.find((message) => message.id === 'assistant_1')?.text).toBe('Resposta parcial mais nova');
  });

  it('aceita finalização oficial ao reconciliar histórico e não deixa um snapshot truncado apagar texto já visto', () => {
    const live: ChatMessage[] = [{
      id: 'assistant_turn', sessionId: 'ses_fixture', requestId: 'user_turn', role: 'assistant',
      text: 'Resposta integral observada pelo SSE.', time: '12:01', streaming: false, final: true,
    }];
    const official: ChatMessage[] = [{
      id: 'assistant_turn', sessionId: 'ses_fixture', requestId: 'user_turn', role: 'assistant',
      text: 'Resposta integral observada', time: '12:01', final: true,
    }];
    const recovered = reconcileConversationHistory(live, official);
    expect(recovered).toHaveLength(1);
    expect(recovered[0]?.text).toBe('Resposta integral observada pelo SSE.');
    expect(recovered[0]?.final).toBe(true);
  });

  it('não finaliza uma resposta vazia nem mistura mensagem de outra sessão', () => {
    const conversation: ChatMessage[] = [{ id: 'msg_user', role: 'user', text: 'Pergunta', time: '12:00' }];
    expect(finalizeAssistantMessage(conversation, undefined, '  ', '12:00')).toBe(conversation);
    expect(appendAssistantDelta(conversation, { ...delta('evt_other', 'não misturar'), sessionId: 'ses_other' }, '12:00', 'ses_fixture')).toBe(conversation);
  });

  it('preserva conteúdo parcial da Normandy após interrupção, sem marcá-lo como resposta final', () => {
    const partial = appendAssistantDelta([], delta('evt_partial', 'Resultado parcial útil.'), '12:00');
    const preserved = preservePartialAssistantMessages(partial);
    expect(preserved[0]?.text).toBe('Resultado parcial útil.');
    expect(preserved[0]?.streaming).toBe(false);
    expect(preserved[0]?.final).toBe(false);
  });
});
