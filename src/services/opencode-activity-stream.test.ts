// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACTIVITY_STREAM_RECONNECT_EVENT, requestActivityStreamReconnect, type ActivityStreamReconnectRequest } from './opencode';

describe('reconexão do fluxo OpenCode', () => {
  afterEach(() => {
    if (listener) window.removeEventListener(ACTIVITY_STREAM_RECONNECT_EVENT, listener);
    listener = undefined;
  });

  let listener: EventListener | undefined;

  it('solicita reconexão apenas para a sessão ativa e aguarda a confirmação do watcher', async () => {
    const reconnect = vi.fn(async () => undefined);
    listener = ((event: CustomEvent<ActivityStreamReconnectRequest>) => {
      if (event.detail.sessionId !== 'ses_active') return;
      event.preventDefault();
      void reconnect().then(() => event.detail.complete(), (reason: unknown) => event.detail.complete(new Error(String(reason))));
    }) as EventListener;
    window.addEventListener(ACTIVITY_STREAM_RECONNECT_EVENT, listener);

    await expect(requestActivityStreamReconnect('ses_active')).resolves.toBeUndefined();
    expect(reconnect).toHaveBeenCalledTimes(1);
  });

  it('informa indisponibilidade sem reenviar uma tarefa quando não há listener de sessão', async () => {
    listener = (() => undefined) as EventListener;
    window.addEventListener(ACTIVITY_STREAM_RECONNECT_EVENT, listener);
    await expect(requestActivityStreamReconnect('ses_inactive')).rejects.toThrow('Não há uma sessão ativa para reconectar.');
  });
});
