import { afterEach, expect, it, vi } from 'vitest';

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

import { openCode } from './opencode';

afterEach(() => invokeMock.mockReset());

function snapshot(sessionId: string) {
  return {
    messages: [{ info: { sessionID: sessionId }, parts: [] }],
    activityHistory: [{ sessionId, eventId: `evt_${sessionId}`, eventType: 'message.part.updated' }],
    pendingForms: [],
    sessionActive: false,
  };
}

it('coalesces concurrent reads only for the same Windows worktree and session', async () => {
  let resolveFirst!: (value: unknown) => void;
  invokeMock.mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }));
  invokeMock.mockResolvedValueOnce(snapshot('ses_other'));

  const first = openCode.workspaceSessionSnapshot('C:/Projects/Shop/', 'ses_one');
  const sameSession = openCode.workspaceSessionSnapshot('c:\\projects\\shop', 'ses_one');
  const otherSession = openCode.workspaceSessionSnapshot('C:/Projects/Shop', 'ses_other');

  expect(invokeMock).toHaveBeenCalledTimes(2);
  expect(first).toBe(sameSession);
  expect(invokeMock).toHaveBeenNthCalledWith(1, 'opencode_auto_workspace_session_snapshot', {
    directory: 'C:/Projects/Shop/', sessionId: 'ses_one',
  });
  resolveFirst(snapshot('ses_one'));
  await expect(Promise.all([first, sameSession, otherSession])).resolves.toMatchObject([
    { activityHistory: [{ sessionId: 'ses_one' }], pendingForms: [], sessionActive: false },
    { activityHistory: [{ sessionId: 'ses_one' }], pendingForms: [], sessionActive: false },
    { activityHistory: [{ sessionId: 'ses_other' }] },
  ]);

  invokeMock.mockResolvedValueOnce(snapshot('ses_one'));
  await openCode.workspaceSessionSnapshot('C:/Projects/Shop', 'ses_one');
  expect(invokeMock).toHaveBeenCalledTimes(3);
});

it('rejects snapshots whose activity events belong to another session', async () => {
  invokeMock.mockResolvedValueOnce(snapshot('ses_other'));
  await expect(openCode.workspaceSessionSnapshot('C:/Projects/Shop', 'ses_expected'))
    .rejects.toThrow('não passou pela validação');
});

it('does not share a session snapshot across different worktrees', async () => {
  invokeMock.mockResolvedValue(snapshot('ses_shared'));
  const first = openCode.workspaceSessionSnapshot('C:/Projects/Shop', 'ses_shared');
  const second = openCode.workspaceSessionSnapshot('C:/Projects/Shop-worktree', 'ses_shared');

  expect(invokeMock).toHaveBeenCalledTimes(2);
  await Promise.all([first, second]);
});
