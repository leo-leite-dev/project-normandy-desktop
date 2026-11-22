import { describe, expect, it } from 'vitest';
import { legacyProjectDirectoryCandidates, type ProjectRegistrySnapshot } from './project-registry';

describe('compatibilidade dos caminhos legados de projeto', () => {
  it('retém caminho atual, aliases e worktrees sem duplicar a mesma pasta', () => {
    const snapshot: ProjectRegistrySnapshot = {
      schemaVersion: 1,
      projects: [{
        id: 'project-id', name: 'Projeto', directory: 'C:\\Projetos\\Atual',
        alternateDirectories: ['C:\\Projetos\\Antigo', 'c:/projetos/atual'],
        worktrees: [
          { id: 'tree-current', directory: 'C:\\Projetos\\Atual', gitCommonDirectory: null, selectedSessionId: 'ses_current' },
          { id: 'tree-feature', directory: 'C:\\Projetos\\feature', gitCommonDirectory: 'C:\\Projetos\\.git', selectedSessionId: null },
        ],
        selectedWorktreeId: 'tree-current', metadata: {}, createdAt: 1, updatedAt: 1,
      }],
      openProjectIds: ['project-id'],
      openProjectTabs: [{ projectId: 'project-id', worktreeId: 'tree-current' }],
      selectedProjectId: 'project-id', selectedWorktreeId: 'tree-current',
      availability: [{ projectId: 'project-id', available: true, moved: false, directory: 'C:\\Projetos\\Atual' }],
    };

    expect(legacyProjectDirectoryCandidates(snapshot, 'project-id')).toEqual([
      'C:\\Projetos\\Atual', 'C:\\Projetos\\Antigo', 'C:\\Projetos\\feature',
    ]);
    expect(legacyProjectDirectoryCandidates(snapshot, 'missing')).toEqual([]);
  });
});
