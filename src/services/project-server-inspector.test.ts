import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectLocalhostCandidate } from '../types';
import type { ProjectRegistrySnapshot } from './project-registry';

const { getRegistry, getCandidates } = vi.hoisted(() => ({ getRegistry: vi.fn(), getCandidates: vi.fn() }));

vi.mock('./project-registry', () => ({ projectRegistry: { get: getRegistry } }));
vi.mock('./project-environment', () => ({ projectEnvironment: { localhostCandidates: getCandidates } }));

import { inspectRegisteredProjectServers } from './project-server-inspector';

const registry: ProjectRegistrySnapshot = {
  schemaVersion: 1,
  projects: [
    { id: 'project-a', name: 'Projeto A', directory: 'C:/a', alternateDirectories: [], worktrees: [{ id: 'worktree-a', directory: 'C:/a', gitCommonDirectory: null, selectedSessionId: null }], selectedWorktreeId: 'worktree-a', metadata: {}, createdAt: 1, updatedAt: 1 },
    { id: 'project-b', name: 'Projeto B', directory: 'C:/b', alternateDirectories: [], worktrees: [{ id: 'worktree-b', directory: 'C:/b', gitCommonDirectory: null, selectedSessionId: null }], selectedWorktreeId: 'worktree-b', metadata: {}, createdAt: 2, updatedAt: 2 },
  ],
  openProjectIds: ['project-a', 'project-b'],
  openProjectTabs: [
    { projectId: 'project-a', worktreeId: 'worktree-a' },
    { projectId: 'project-b', worktreeId: 'worktree-b' },
  ],
  selectedProjectId: 'project-b',
  selectedWorktreeId: 'worktree-b',
  availability: [
    { projectId: 'project-a', available: true, moved: false, directory: 'C:/a' },
    { projectId: 'project-b', available: true, moved: false, directory: 'C:/b' },
  ],
};

const candidate = (port: number, verifiedForWorktree: boolean): ProjectLocalhostCandidate => ({
  url: `http://127.0.0.1:${port}/`, port, httpStatus: 200, verifiedForWorktree,
});

describe('inspectRegisteredProjectServers', () => {
  beforeEach(() => {
    getRegistry.mockReset().mockResolvedValue(registry);
    getCandidates.mockReset();
  });

  it('separa servidores associados por worktree dos listeners sem associação e só consulta o registro', async () => {
    getCandidates.mockImplementation(async (directory: string) => directory === 'C:/a'
      ? [candidate(5100, true), candidate(5200, false), candidate(5300, false)]
      : [candidate(5200, true), candidate(5300, false)]);

    const result = await inspectRegisteredProjectServers('http://127.0.0.1:1424');

    expect(result.projects.map((project) => [project.projectName, project.worktreeDirectory, project.frontends.map(({ port }) => port)])).toEqual([
      ['Projeto A', 'C:/a', [5100]],
      ['Projeto B', 'C:/b', [5200]],
    ]);
    expect(result.projects[1]?.selected).toBe(true);
    expect(result.unassociated.map(({ port }) => port)).toEqual([5300]);
    expect(getRegistry).toHaveBeenCalledOnce();
    expect(getCandidates).toHaveBeenCalledTimes(2);
    expect(getCandidates).toHaveBeenCalledWith('C:/a', 'http://127.0.0.1:1424');
    expect(getCandidates).toHaveBeenCalledWith('C:/b', 'http://127.0.0.1:1424');
  });

  it('preserva o resultado parcial e informa falha por projeto sem encerrar a inspeção', async () => {
    getCandidates.mockImplementation(async (directory: string) => {
      if (directory === 'C:/a') throw new Error('worktree indisponível');
      return [candidate(5300, false)];
    });

    const result = await inspectRegisteredProjectServers(null);

    expect(result.projects[0]?.error).toBe('worktree indisponível');
    expect(result.projects[1]?.error).toBeNull();
    expect(result.unassociated.map(({ port }) => port)).toEqual([5300]);
  });
});
