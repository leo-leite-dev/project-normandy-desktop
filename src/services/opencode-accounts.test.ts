import { afterEach, expect, it, vi } from 'vitest';

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

import { openCode } from './opencode';

afterEach(() => invokeMock.mockReset());

it('mantém ativação e remoção de credenciais isoladas entre Projeto e Conversa livre', async () => {
  invokeMock.mockResolvedValue(undefined);
  await openCode.activateAccount('openai', 'cred_project', null);
  await openCode.personalActivateAccount('openai', 'cred_personal');
  await openCode.removeAccount('openai', 'cred_project', 'C:/project');
  await openCode.personalRemoveAccount('openai', 'cred_personal');

  expect(invokeMock.mock.calls).toEqual([
    ['opencode_auto_activate_account', { providerId: 'openai', credentialId: 'cred_project', directory: null }],
    ['opencode_personal_activate_account', { providerId: 'openai', credentialId: 'cred_personal' }],
    ['opencode_auto_remove_account', { providerId: 'openai', credentialId: 'cred_project', directory: 'C:/project' }],
    ['opencode_personal_remove_account', { providerId: 'openai', credentialId: 'cred_personal' }],
  ]);
});
