import { describe, expect, it, vi } from 'vitest';
import { instructionAgentEvidenceFromHistory, parseInstructionContextStatus, withInstructionStatusTimeout } from './instruction-context';

describe('validação do estado de instruções nativo', () => {
  it('recupera agente e requisição da resposta OpenCode associada à sessão, sem misturar turnos anteriores', () => {
    const evidence = instructionAgentEvidenceFromHistory([
      { info: { id: 'user_old', sessionID: 'ses_one', role: 'user', time: { created: 1_000 } } },
      { info: { id: 'assistant_old', sessionID: 'ses_one', role: 'assistant', parentID: 'user_old', agent: 'plan' } },
      { info: { id: 'user_current', sessionID: 'ses_one', role: 'user', time: { created: 2_000 } } },
      { info: { id: 'assistant_other', sessionID: 'ses_two', role: 'assistant', parentID: 'user_current', agent: 'wrong' } },
      { info: { id: 'assistant_current', sessionID: 'ses_one', role: 'assistant', parentID: 'user_current', agent: 'build' } },
      { info: { id: 'user_failed', sessionID: 'ses_one', role: 'user', time: { created: 3_000 } } },
    ], 'ses_one');
    expect(evidence).toEqual({ sessionId: 'ses_one', agentId: 'build', agentMessageId: 'assistant_current', agentRequestId: 'user_current', lastRequestAt: 3_000 });
  });

  it('preserva sessão, agente real e escopos de arquivos sem alegar confirmação', () => {
    const status = parseInstructionContextStatus({
      state: 'unconfirmed', personal: false, selectedDirectory: 'C:\\work\\app',
      workingDirectory: 'C:\\work\\app\\packages\\web', sessionId: 'ses_1', agentId: 'build',
      agentSource: 'assistant message', agentMessageId: 'msg_assistant', agentRequestId: 'msg_user',
      lastRequestAt: 1_000, checkedAt: 2_000,
      files: [{ path: 'C:\\work\\app\\AGENTS.md', origin: 'ancestor', appliesToSessionDirectory: true, sizeBytes: 72, modifiedAt: 500, changedAfterLastRequest: false }],
      confirmationSource: 'The API does not expose this evidence.', problems: [],
    });
    expect(status.state).toBe('unconfirmed');
    expect(status.agentId).toBe('build');
    expect(status.files[0]?.appliesToSessionDirectory).toBe(true);
  });

  it('rejeita status malformado e metadados de arquivo fora do contrato', () => {
    expect(() => parseInstructionContextStatus({ state: 'confirmed' })).toThrow(/estado de instruções/);
    expect(() => parseInstructionContextStatus({
      state: 'unconfirmed', personal: false, selectedDirectory: 'C:\\work', workingDirectory: null,
      sessionId: null, agentId: null, agentSource: null, agentMessageId: null, agentRequestId: null,
      lastRequestAt: null, checkedAt: 1, files: [{ path: 'C:\\work\\AGENTS.md', sizeBytes: -1 }],
      confirmationSource: 'none', problems: [],
    })).toThrow(/arquivo de instruções/);
  });

  it('encerra uma chamada IPC pendente com timeout em vez de deixar o indicador carregando', async () => {
    vi.useFakeTimers();
    const pending = new Promise<never>(() => undefined);
    const result = withInstructionStatusTimeout(pending, 40);
    const assertion = expect(result).rejects.toThrow('excedeu o tempo limite');
    await vi.advanceTimersByTimeAsync(41);
    await assertion;
    vi.useRealTimers();
  });
});
