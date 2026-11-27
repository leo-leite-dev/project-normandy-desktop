import { afterEach, expect, it, vi } from 'vitest';

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

import { projectRegistry } from './project-registry';

afterEach(() => invokeMock.mockReset());

function registrySnapshot() {
  const root = 'D:/Projects/GTA Cassino';
  const main = { id: 'worktree-main', directory: `${root}/openrp-original`, gitCommonDirectory: `${root}/openrp-original/.git`, selectedSessionId: 'ses-main' };
  const qa = { id: 'worktree-qa', directory: `${root}/openrp-qa`, gitCommonDirectory: `${root}/openrp-original/.git`, selectedSessionId: null };
  return {
    schemaVersion: 1,
    projects: [{
      id: 'project-openrp', name: 'GTA Cassino', directory: root, alternateDirectories: [main.directory],
      worktrees: [main, qa], selectedWorktreeId: main.id, metadata: {}, createdAt: 1, updatedAt: 2,
    }],
    openProjectIds: ['project-openrp'],
    openProjectTabs: [{ projectId: 'project-openrp', worktreeId: main.id }],
    selectedProjectId: 'project-openrp', selectedWorktreeId: main.id,
    availability: [{ projectId: 'project-openrp', available: true, moved: false, directory: main.directory }],
  };
}

it('registers the aggregator as the logical root and reconciles linked worktrees without changing the active tab or session', async () => {
  const snapshot = registrySnapshot();
  invokeMock
    .mockResolvedValueOnce(snapshot)
    .mockResolvedValueOnce(snapshot);

  const result = await projectRegistry.register('D:/Projects/GTA Cassino');

  expect(invokeMock).toHaveBeenNthCalledWith(1, 'project_registry_register', { directory: 'D:/Projects/GTA Cassino' });
  expect(invokeMock).toHaveBeenNthCalledWith(2, 'project_registry_sync_worktrees', { projectId: 'project-openrp' });
  expect(result.projects[0]?.worktrees.map((worktree) => worktree.id)).toEqual(['worktree-main', 'worktree-qa']);
  expect(result.projects[0]?.directory).toBe('D:/Projects/GTA Cassino');
  expect(result.projects[0]?.name).toBe('GTA Cassino');
  expect(result.projects[0]?.worktrees[0]?.selectedSessionId).toBe('ses-main');
  expect(result.projects[0]?.selectedWorktreeId).toBe('worktree-main');
  expect(result.openProjectTabs).toEqual([{ projectId: 'project-openrp', worktreeId: 'worktree-main' }]);
});
